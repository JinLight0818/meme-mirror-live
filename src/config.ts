import type { CameraCategory, SignalKey } from "./types";
import signalDefinitions from "./signals.json";

export interface SignalDefinition {
  /** Mongolian phrase used in the "why" line. */
  label: string;
  /** Absolute distance at which similarity reaches 0. */
  tolerance: number;
  /** Default matching weight. Templates may override it. */
  weight: number;
  source: "face" | "hand" | "pose";
  /** Value above which an extracted reference signal is treated as characteristic. */
  characteristic: number;
  /** Signals that only make sense when the body is framed. */
  needsBody?: boolean;
}

/**
 * One dictionary, used by the live detector, the catalog feature extractor and
 * the Python builder. JSON is the source of truth so the three cannot drift.
 */
export const SIGNALS = signalDefinitions as Record<SignalKey, SignalDefinition>;

export const SIGNAL_KEYS = Object.keys(SIGNALS) as SignalKey[];

export const CATEGORY_LABELS: Record<CameraCategory, string> = {
  head: "нүүр",
  hand_face: "гар-нүүр",
  upper_body: "дээд бие",
  full_body: "бүтэн бие",
};

/** Minimum evidence for a result to be shown at all. */
export const DISPLAY_GATE = {
  similarity: 0.56,
  coverage: 0.5,
  quality: 0.4,
  minScore: 52,
} as const;

/**
 * Stability requirements before the visible meme is replaced.
 * A switch needs: top-1 in ≥ minChallengerHits and ≥ minChallengerShare of the
 * last evidenceWindow observations, those hits spanning holdMs, the cooldown
 * since the last switch, and a current-frame margin of minMargin.
 */
export const STABILITY = {
  /** 10 observations: at the fastest 90 ms cadence they span 810 ms, enough for holdMs. */
  evidenceWindow: 10,
  minChallengerHits: 3,
  /** The lowest share the p=0.30 acceptance case needs. 0.6 would make p=0.40 unreachable. */
  minChallengerShare: 0.3,
  /** Chosen as V2 in docs/simple-mirror.md §4 (measured with swap log, fake camera). */
  holdMs: 250,
  minMargin: 5,
  switchCooldownMs: 500,
  strongMargin: 12,
  strongConsecutive: 3,
  strongHoldMs: 240,
  strongCooldownMs: 400,
  clearAfterMs: 900,
  lowConfidenceClearMs: 1600,
} as const;

/**
 * Camera ranking across the verified catalog (personal memes included) and the
 * community pack. A verified meme gets `verifiedBonus` ranking points; a community
 * meme gets none. Ranking points set the order and the stabilizer's switching
 * margins. The score that is shown never changes.
 */
export const RANKING = {
  /**
   * Chosen by measurement, see docs/blended-ranking.md and docs/engine-v2.md. 20 is the smallest
   * grid value at which Merkel-Raute is in the v2 top three on the Merkel video (2 of 2 runs), and v1
   * keeps Merkel-Raute at top-1 there. VITE_RANKING_VERIFIED_BONUS is a build-time override used only
   * to build the measurement variants.
   */
  verifiedBonus: parseEnvInteger(import.meta.env.VITE_RANKING_VERIFIED_BONUS, "VITE_RANKING_VERIFIED_BONUS", 20, 0, 20),
  /** Candidates within this many ranking points of the top are interchangeable. */
  diversityBand: 3,
  /**
   * A meme shown this recently is not preferred again while a band-mate is fresh. 0 turns the
   * rule off; VITE_RANKING_DIVERSITY_WINDOW_MS is a measurement-only build override.
   */
  diversityWindowMs: parseEnvInteger(import.meta.env.VITE_RANKING_DIVERSITY_WINDOW_MS, "VITE_RANKING_DIVERSITY_WINDOW_MS", 30_000, 0, 600_000),
  /** Candidates kept for preload and the no-match list. */
  poolSize: 6,
} as const;

/**
 * Vector matching. reachFloor is the lowest factor a reference keeps when it shares none of the camera's
 * measured dimensions: score is scaled by reachFloor + (1 - reachFloor) * reach, where reach is the
 * reference's shared weight over the camera's measured weight. 1 turns the factor off.
 * VITE_VECTOR_REACH_FLOOR is a build-time measurement setting.
 */
export const VECTOR_MATCH = {
  reachFloor: parseEnvNumber(import.meta.env.VITE_VECTOR_REACH_FLOOR, "VITE_VECTOR_REACH_FLOOR", 0.3, 0, 1),
} as const;

/** A build-time setting: the fallback when unset, otherwise an integer in [min, max] or a build error. */
function parseEnvInteger(raw: string | undefined, name: string, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}, got "${raw}"`);
  }
  return value;
}

/** A build-time setting: the fallback when unset, otherwise a finite number in [min, max] or a build error. */
function parseEnvNumber(raw: string | undefined, name: string, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be a number from ${min} to ${max}, got "${raw}"`);
  }
  return value;
}

/**
 * First-visit transfer of the vision runtime: MediaPipe WASM loader, WASM and
 * the three task models, as gzip on the wire. Measured from GitHub Pages
 * Content-Length on 2026-12-04 (uncompressed on disk: ~32 MB).
 */
export const FIRST_LOAD_MB = 18.5;

/** Mimic mode capture window. */
export const MIMIC = {
  durationMs: 5000,
  countdownMs: 3000,
  minSamples: 4,
  sampleIntervalMs: 220,
  passScore: 58,
} as const;

/** Detection cadence and resolution. The preview stays at native frame rate. */
export const DETECTION = {
  intervalMs: 110,
  minIntervalMs: 90,
  maxIntervalMs: 280,
  handEveryNthFrame: 2,
  maxHandEveryNthFrame: 4,
  /** Cached hand landmarks are dropped after this age (worker and main thread). */
  handMaxAgeMs: 1200,
  /**
   * A frame reuses cached hands only while they are at most this share of
   * handMaxAgeMs old (0.6 × 1200 = 720 ms). Older hands trigger a hand run.
   */
  handRefreshFraction: 0.6,
  inputMaxWidth: 640,
  minInputMaxWidth: 360,
  /** Conservative input ladder used when inference is slower than wall time. */
  inputWidthSteps: [640, 512, 448, 384] as const,
  /** Two-person scene support; one-person search still chooses the largest face. */
  maxPeople: 2,
  slowInferenceMs: 180,
  fastInferenceMs: 85,
  slowFramesBeforeBackoff: 6,
  fastFramesBeforeRecovery: 16,
  backoffCooldownMs: 2500,
} as const;

/**
 * Preview images of the current top candidates are requested before they are
 * shown, so a switch paints from the cache instead of waiting for the network.
 */
export const PRELOAD = {
  topN: 3,
  maxCached: 12,
} as const;

export type CameraEngineVersion = "v1" | "v2";

/** Promote v2 after the paired accuracy and camera gates have run. */
export const DEFAULT_CAMERA_ENGINE: CameraEngineVersion = "v1";

export function cameraEngine(search: string): CameraEngineVersion {
  const requested = new URLSearchParams(search).get("engine");
  return requested === "v2" || requested === "v1" ? requested : DEFAULT_CAMERA_ENGINE;
}

export function cameraStabilityOptions(search: string): { margin?: number; holdMs?: number } {
  const params = new URLSearchParams(search);
  if (!params.has("profile")) return {};
  const read = (key: string, min: number, max: number) => {
    const raw = params.get(key);
    const value = Number(raw);
    return raw && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
  };
  return { margin: read("margin", 0, 20), holdMs: read("holdMs", 0, 500) };
}

export function signalLabel(key: SignalKey): string {
  return SIGNALS[key]?.label ?? key;
}
