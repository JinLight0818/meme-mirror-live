import { SIGNALS } from "../config";
import type { CameraCategory, Observation, QualityMap, SignalKey, SignalMap, TemplateSignalSet } from "../types";

/**
 * Panel features for a personal meme, built with the same rules the public
 * catalog uses (python/build_catalog.py, derive_features). A personal meme scored
 * with different rules would not be comparable with the public rows, so keep this
 * file in step with that function. Signal definitions come from src/signals.json,
 * which both sides read.
 */
export const FACE_SIGNALS: readonly SignalKey[] = ["smile", "mouthOpen", "browRaise", "eyeOpen", "pucker", "frown", "headTilt"];
export const HAND_ZONES: readonly SignalKey[] = ["handCheek", "handMouth", "handChin", "handEar", "handForehead", "handNose"];
export const HAND_OTHER: readonly SignalKey[] = ["pointing", "palmOpen", "handRaised", "handsBothRaised", "handsTogether"];
export const POSE_KEYS: readonly SignalKey[] = [
  "armRaise",
  "lean",
  "shoulderTilt",
  "torsoAngle",
  "handsOnHips",
  "armExtendedSide",
  "handAcrossChest",
  "handToHead",
  "kneeBend",
  "handsOnKnees",
  "legVisible",
  "fullBody",
];
const HAND_FACE_CHECK: readonly SignalKey[] = ["handsTogether", "handsBothRaised", "handRaised", "handToHead"];
const REQUIRED_CANDIDATE_KEYS: readonly SignalKey[] = [...HAND_ZONES, "handsTogether", "handsBothRaised", "fullBody", "torsoAngle"];

/** Catalog defaults: a source without its own coverageMin/similarityMin gets these. */
export const PACK_COVERAGE_MIN = 0.5;
export const PACK_SIMILARITY_MIN = 0.56;

export type DerivationFailure = "too-few-visible-signals" | "hand-face-without-hand-signal" | "full-body-without-legs";
export type DerivationResult = { ok: true; features: TemplateSignalSet } | { ok: false; reason: DerivationFailure };

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** Same as derive_features() for one panel with no manual adjustments. */
export function deriveCatalogFeatures(
  observation: Pick<Observation, "signals" | "quality">,
  categories: CameraCategory[],
): DerivationResult {
  const sig = observation.signals;
  const qual = observation.quality;
  const fullBody = categories.includes("full_body");
  const bodyCategory = categories.includes("upper_body") || fullBody;
  const keep: SignalMap = {};
  const keepQuality: QualityMap = {};
  const keepKey = (key: SignalKey) => {
    keep[key] = round(sig[key] as number, 4);
    keepQuality[key] = round(qual[key] ?? 0, 4);
  };

  for (const key of FACE_SIGNALS) {
    if (sig[key] !== undefined && (qual[key] ?? 0) >= 0.28) keepKey(key);
  }
  for (const key of HAND_ZONES) {
    if (sig[key] !== undefined && (sig[key] as number) >= 0.28 && (qual[key] ?? 0) >= 0.22) keepKey(key);
  }
  for (const key of HAND_OTHER) {
    if (sig[key] !== undefined && (sig[key] as number) >= 0.42 && (qual[key] ?? 0) >= 0.22) keepKey(key);
  }
  if (bodyCategory) {
    for (const key of POSE_KEYS) {
      if (sig[key] === undefined || (qual[key] ?? 0) < 0.28) continue;
      if ((key === "legVisible" || key === "fullBody") && !fullBody) continue;
      keepKey(key);
    }
  }

  const keys = Object.keys(keep) as SignalKey[];
  if (keys.length < 3) return { ok: false, reason: "too-few-visible-signals" };
  if (categories.includes("hand_face") && !keys.some((k) => HAND_ZONES.includes(k) || HAND_FACE_CHECK.includes(k))) {
    return { ok: false, reason: "hand-face-without-hand-signal" };
  }
  if (fullBody && !keys.includes("fullBody") && !keys.includes("legVisible")) {
    return { ok: false, reason: "full-body-without-legs" };
  }

  const weights: SignalMap = {};
  for (const key of keys) weights[key] = round(SIGNALS[key]?.weight ?? 1, 3);

  // Required signals: the two strongest characteristic ones, sorted by weight*value,
  // ties broken by key name in reverse (matches Python's sort(reverse=True) on tuples).
  const candidates: { score: number; key: SignalKey }[] = [];
  for (const key of keys) {
    const value = keep[key] as number;
    const characteristic = SIGNALS[key]?.characteristic ?? 0.5;
    if (REQUIRED_CANDIDATE_KEYS.includes(key) && value >= characteristic) {
      candidates.push({ score: (weights[key] as number) * value, key });
    } else if (FACE_SIGNALS.includes(key) && value >= Math.max(characteristic, 0.5)) {
      candidates.push({ score: (weights[key] as number) * value, key });
    }
  }
  candidates.sort((a, b) => b.score - a.score || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
  const required = candidates.slice(0, 2).map((c) => c.key);

  return {
    ok: true,
    features: {
      signals: keep,
      weights,
      required,
      coverageMin: PACK_COVERAGE_MIN,
      similarityMin: PACK_SIMILARITY_MIN,
      quality: round(Math.max(0, ...keys.map((k) => keepQuality[k] ?? 0)), 4),
    },
  };
}

/** Coarse framing of the photo, same labels the live camera uses. */
export function inferPackCategories(
  observation: Pick<Observation, "facePresent" | "bodyVisible" | "handsInFrame" | "signals">,
): CameraCategory[] {
  if ((observation.signals.fullBody ?? 0) > 0.45 || (observation.signals.legVisible ?? 0) > 0.7) return ["full_body"];
  if (observation.facePresent && observation.handsInFrame > 0) return ["head", "hand_face"];
  if (observation.facePresent) return ["head"];
  if (observation.bodyVisible) return ["upper_body"];
  return ["head"];
}

export type PackPanelResult =
  | { ok: true; categories: CameraCategory[]; features: TemplateSignalSet }
  | { ok: false; reason: DerivationFailure };

/**
 * Picks the framing and features for one photo. When the first framing does not
 * give a usable panel (for example a hand-face photo without a visible hand), the
 * simpler framings are tried in order before the photo is rejected.
 */
export function buildPackPanel(
  observation: Pick<Observation, "facePresent" | "bodyVisible" | "handsInFrame" | "signals" | "quality">,
): PackPanelResult {
  const base = inferPackCategories(observation);
  const attempts: CameraCategory[][] = [base];
  if (base.includes("hand_face")) attempts.push(base.filter((c) => c !== "hand_face"));
  if (observation.bodyVisible) attempts.push(["upper_body"]);
  attempts.push(["head"]);
  let last: DerivationFailure = "too-few-visible-signals";
  for (const categories of attempts) {
    const derived = deriveCatalogFeatures(observation, categories);
    if (derived.ok) return { ok: true, categories, features: derived.features };
    last = derived.reason;
  }
  return { ok: false, reason: last };
}
