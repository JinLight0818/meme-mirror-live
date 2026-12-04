import { DETECTION } from "../config";

export interface DetectionProfile {
  inputMaxWidth: number;
  intervalMs: number;
  reason: string;
}

/** Hand landmarks are stable enough to reuse for one skipped frame. */
export function handCadence(intervalMs: number): number {
  return intervalMs >= DETECTION.maxIntervalMs * 0.75
    ? DETECTION.maxHandEveryNthFrame
    : DETECTION.handEveryNthFrame;
}

/**
 * Run the hand model on this frame? Cadence decides, unless the cached hands
 * have reached the refresh age; then they are re-run regardless of cadence.
 */
export function shouldRunHands(
  frameSeq: number,
  intervalMs: number,
  handsAgeMs = 0,
  handMaxAgeMs = DETECTION.handMaxAgeMs,
): boolean {
  if (handsAgeMs > handMaxAgeMs * DETECTION.handRefreshFraction) return true;
  const cadence = handCadence(intervalMs);
  return (Math.max(1, frameSeq) - 1) % cadence === 0;
}

/** 1 while cached hands are within the refresh age, falling linearly to 0 at handMaxAgeMs. */
export function handFreshness(handsAgeMs: number, handMaxAgeMs = DETECTION.handMaxAgeMs): number {
  const start = handMaxAgeMs * DETECTION.handRefreshFraction;
  if (handsAgeMs <= start) return 1;
  return Math.max(0, Math.min(1, (handMaxAgeMs - handsAgeMs) / (handMaxAgeMs - start)));
}

/** Rolling sample of a timing in ms. The summary uses nearest-rank p95. */
export class RollingStats {
  private values: number[] = [];

  constructor(private readonly capacity = 300) {}

  push(value: number): void {
    this.values.push(value);
    if (this.values.length > this.capacity) this.values.shift();
  }

  reset(): void {
    this.values = [];
  }

  summary(): { n: number; mean: number; p95: number } {
    const n = this.values.length;
    if (!n) return { n: 0, mean: 0, p95: 0 };
    const sorted = [...this.values].sort((a, b) => a - b);
    const mean = this.values.reduce((sum, v) => sum + v, 0) / n;
    return { n, mean, p95: sorted[Math.min(n - 1, Math.ceil(0.95 * n) - 1)] };
  }
}

export interface DetectionProfileInput {
  viewportWidth: number;
  devicePixelRatio?: number;
  lastInferenceMs?: number;
  currentWidth?: number;
  currentInterval?: number;
}

/**
 * Pick a conservative inference profile for the current viewport and measured
 * cost. The preview remains at native video rate; only the detector input and
 * inference cadence change. This is deliberately deterministic and testable.
 */
export function selectDetectionProfile(input: DetectionProfileInput): DetectionProfile {
  const dpr = input.devicePixelRatio ?? 1;
  const last = input.lastInferenceMs ?? 0;
  const width = input.currentWidth ?? (input.viewportWidth <= 700 ? 480 : DETECTION.inputMaxWidth);
  const interval = input.currentInterval ?? DETECTION.intervalMs;

  if (last > 230) {
    return {
      inputMaxWidth: Math.max(360, Math.min(width, 420)),
      intervalMs: Math.min(DETECTION.maxIntervalMs, interval + 30),
      reason: "slow-inference",
    };
  }
  if (last > 140) {
    return {
      inputMaxWidth: Math.max(420, Math.min(width, 480)),
      intervalMs: Math.min(DETECTION.maxIntervalMs, interval + 20),
      reason: "moderate-inference",
    };
  }
  if (last > 0 && last < 65 && interval > DETECTION.minIntervalMs) {
    return {
      inputMaxWidth: Math.min(640, width + 40),
      intervalMs: Math.max(DETECTION.minIntervalMs, interval - 10),
      reason: "headroom",
    };
  }
  if (input.viewportWidth <= 480 || dpr > 2.5) {
    return {
      inputMaxWidth: Math.min(width, 480),
      intervalMs: Math.max(DETECTION.minIntervalMs, interval),
      reason: "small-screen",
    };
  }
  return {
    inputMaxWidth: Math.min(640, Math.max(480, width)),
    intervalMs: Math.max(DETECTION.minIntervalMs, interval),
    reason: "default",
  };
}

/** Apply a bounded cadence from recent inference p95 once enough samples exist. */
export function adaptDetectionProfile(input: DetectionProfileInput, stats: { n: number; p95: number }): DetectionProfile {
  if (stats.n < 20) {
    return {
      inputMaxWidth: input.currentWidth ?? DETECTION.inputMaxWidth,
      intervalMs: input.currentInterval ?? DETECTION.intervalMs,
      reason: "collecting-samples",
    };
  }
  const profile = selectDetectionProfile({ ...input, lastInferenceMs: stats.p95 });
  return {
    ...profile,
    intervalMs: Math.max(DETECTION.minIntervalMs, Math.min(DETECTION.maxIntervalMs, Math.round(stats.p95 * 1.1))),
  };
}
