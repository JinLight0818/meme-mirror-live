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

/** Stability requirements before the visible meme is replaced. */
export const STABILITY = {
  holdMs: 650,
  minMargin: 5,
  switchCooldownMs: 800,
  clearAfterMs: 900,
  lowConfidenceClearMs: 1600,
  /** Points per second deducted from an active match that has fallen out of the candidate list. */
  activeScoreDecayPerSecond: 30,
  /** Support for a challenger decays this fast while another key is on top. */
  challengerDecayRatio: 0.5,
} as const;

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
  handMaxAgeMs: 1200,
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

export function signalLabel(key: SignalKey): string {
  return SIGNALS[key]?.label ?? key;
}
