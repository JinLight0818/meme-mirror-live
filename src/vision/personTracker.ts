/**
 * Ephemeral person tracking for two-person memes.
 *
 * Association uses only geometry: normalized image-space center distance and
 * apparent size ratio. There is no face embedding, no identity, no name and
 * no cross-session storage. IDs are temporary labels ("P1", "P2", …) that let
 * consecutive frames refer to the same anonymous body.
 */

export interface PersonDetection {
  /** Normalized frame coordinates (0..1). */
  center: { x: number; y: number };
  /** Apparent width/height proxy, normalized to frame width. */
  scale: number;
}

export interface TrackedPerson<T extends PersonDetection = PersonDetection> {
  /** Stable only within this tracker session; never an identity. */
  id: string;
  firstSeenAt: number;
  lastSeenAt: number;
  /** Number of matched frames, including the current one. */
  hits: number;
  /** Consecutive frames this track was not matched. */
  misses: number;
  /** Smoothed center used for association. */
  center: { x: number; y: number };
  /** Smoothed scale used for association. */
  scale: number;
  detection: T;
}

export interface PersonTrackerOptions {
  /** Maximum normalized center move between frames. Default 0.16. */
  maxCenterDistance?: number;
  /** Maximum larger/smaller apparent-size ratio. Default 1.75. */
  maxScaleRatio?: number;
  /** Frames a track survives without a detection. Default 5. */
  maxMisses?: number;
  /** Center/scale smoothing, 0 = never move, 1 = replace. Default 0.45. */
  smoothing?: number;
  /** Frame aspect ratio; horizontal distance is multiplied by it. */
  aspect?: number;
}

type InternalTrack<T extends PersonDetection> = TrackedPerson<T>;

const DEFAULTS = {
  maxCenterDistance: 0.16,
  maxScaleRatio: 1.75,
  maxMisses: 5,
  smoothing: 0.45,
  aspect: 1,
} as const;

interface Candidate<T extends PersonDetection> {
  detectionIndex: number;
  track: InternalTrack<T>;
  cost: number;
}

export class PersonTracker<T extends PersonDetection = PersonDetection> {
  private readonly options: Required<PersonTrackerOptions>;
  private tracks: InternalTrack<T>[] = [];
  private nextId = 1;

  constructor(options: PersonTrackerOptions = {}) {
    const maxCenterDistance = options.maxCenterDistance ?? DEFAULTS.maxCenterDistance;
    const maxScaleRatio = options.maxScaleRatio ?? DEFAULTS.maxScaleRatio;
    const maxMisses = options.maxMisses ?? DEFAULTS.maxMisses;
    const smoothing = options.smoothing ?? DEFAULTS.smoothing;
    const aspect = options.aspect ?? DEFAULTS.aspect;
    if (!(maxCenterDistance > 0)) throw new RangeError("maxCenterDistance must be positive.");
    if (!(maxScaleRatio > 1)) throw new RangeError("maxScaleRatio must be greater than one.");
    if (!Number.isInteger(maxMisses) || maxMisses < 0) throw new RangeError("maxMisses must be a non-negative integer.");
    if (!(smoothing >= 0 && smoothing <= 1)) throw new RangeError("smoothing must be within 0..1.");
    this.options = { maxCenterDistance, maxScaleRatio, maxMisses, smoothing, aspect };
  }

  /** Tracks including recently missed ones (kept for `maxMisses` frames). */
  get activeTracks(): TrackedPerson<T>[] {
    return this.tracks.map((track) => this.snapshot(track));
  }

  reset(): void {
    this.tracks = [];
    this.nextId = 1;
  }

  /**
   * Associate one frame's detections and return one track per detection, in
   * the same order as the input. Unmatched detections become new IDs.
   */
  update(detections: T[], now: number, personPresent = true): TrackedPerson<T>[] {
    if (!Number.isFinite(now)) throw new RangeError("Tracker time must be finite.");
    const dets = personPresent
      ? detections.filter(
          (d) =>
            Number.isFinite(d.center.x) &&
            Number.isFinite(d.center.y) &&
            Number.isFinite(d.scale) &&
            d.scale > 0,
        )
      : [];
    const candidates: Candidate<T>[] = [];

    for (let di = 0; di < dets.length; di++) {
      const detection = dets[di];
      for (const track of this.tracks) {
        const dx = (detection.center.x - track.center.x) * this.options.aspect;
        const dy = detection.center.y - track.center.y;
        const distance = Math.hypot(dx, dy);
        if (distance > this.options.maxCenterDistance) continue;
        const big = Math.max(detection.scale, track.scale);
        const small = Math.max(1e-6, Math.min(detection.scale, track.scale));
        const sizeRatio = big / small;
        if (sizeRatio > this.options.maxScaleRatio) continue;
        // Normalize both terms so neither dominates; proximity is primary.
        const cost =
          distance / this.options.maxCenterDistance +
          0.5 * (sizeRatio - 1) / (this.options.maxScaleRatio - 1);
        candidates.push({ detectionIndex: di, track, cost });
      }
    }

    candidates.sort((a, b) => a.cost - b.cost || a.detectionIndex - b.detectionIndex);
    const usedDetections = new Set<number>();
    const usedTracks = new Set<InternalTrack<T>>();
    const assignment = new Map<number, InternalTrack<T>>();
    for (const candidate of candidates) {
      if (usedDetections.has(candidate.detectionIndex)) continue;
      if (usedTracks.has(candidate.track)) continue;
      assignment.set(candidate.detectionIndex, candidate.track);
      usedDetections.add(candidate.detectionIndex);
      usedTracks.add(candidate.track);
    }

    for (const track of this.tracks) {
      if (!usedTracks.has(track)) track.misses += 1;
    }

    const result: TrackedPerson<T>[] = [];
    for (let di = 0; di < dets.length; di++) {
      const detection = dets[di];
      const existing = assignment.get(di);
      if (existing) {
        const s = this.options.smoothing;
        existing.center = {
          x: existing.center.x * (1 - s) + detection.center.x * s,
          y: existing.center.y * (1 - s) + detection.center.y * s,
        };
        existing.scale = existing.scale * (1 - s) + detection.scale * s;
        existing.lastSeenAt = now;
        existing.hits += 1;
        existing.misses = 0;
        existing.detection = detection;
        result.push(this.snapshot(existing));
      } else {
        const track: InternalTrack<T> = {
          id: `P${this.nextId++}`,
          firstSeenAt: now,
          lastSeenAt: now,
          hits: 1,
          misses: 0,
          center: { ...detection.center },
          scale: detection.scale,
          detection,
        };
        this.tracks.push(track);
        result.push(this.snapshot(track));
      }
    }

    this.tracks = this.tracks.filter((track) => track.misses <= this.options.maxMisses);
    return result;
  }

  private snapshot(track: InternalTrack<T>): TrackedPerson<T> {
    return {
      id: track.id,
      firstSeenAt: track.firstSeenAt,
      lastSeenAt: track.lastSeenAt,
      hits: track.hits,
      misses: track.misses,
      center: { ...track.center },
      scale: track.scale,
      detection: track.detection,
    };
  }
}
