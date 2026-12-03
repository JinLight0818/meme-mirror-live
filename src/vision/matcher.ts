import { DISPLAY_GATE, MIMIC, SIGNALS, signalLabel } from "../config";
import type {
  MemeTemplate,
  Observation,
  ScoredPanel,
  ScoredTemplate,
  SearchIndex,
  SearchResult,
  SignalKey,
  SignalMap,
  TemplateSignalSet,
} from "../types";
import { availableSignal, mirrorSignalMap } from "./features";

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

function scorePanel(
  features: TemplateSignalSet,
  observation: Observation,
  mirrored: boolean,
  panelIndex: number,
): ScoredPanel {
  const observed = mirrored ? mirrorSignalMap(observation.signals) : observation.signals;
  const qualities = observation.quality;
  let totalWeight = 0;
  let availableWeight = 0;
  let weightedSimilarity = 0;
  let weightedQuality = 0;
  const missingRequired: SignalKey[] = [];
  const contributions: { key: SignalKey; contribution: number; similarity: number }[] = [];

  const required = new Set(features.required);
  for (const key of Object.keys(features.signals) as SignalKey[]) {
    const reference = features.signals[key];
    if (reference === undefined) continue;
    const weight = features.weights[key] ?? SIGNALS[key]?.weight ?? 1;
    if (weight <= 0) continue;
    totalWeight += weight;
    if (!availableSignal(observed, qualities, key)) {
      if (required.has(key)) missingRequired.push(key);
      continue;
    }
    const value = observed[key] as number;
    const quality = qualities[key] ?? 0;
    const tolerance = SIGNALS[key]?.tolerance ?? 0.4;
    const similarity = clamp(1 - Math.abs(value - reference) / tolerance);
    const evidenceWeight = weight * (0.55 + 0.45 * quality);
    availableWeight += weight;
    weightedSimilarity += similarity * evidenceWeight;
    weightedQuality += quality * evidenceWeight;
    contributions.push({ key, contribution: similarity * evidenceWeight, similarity });
  }

  let actualWeight = 0;
  for (const c of contributions) {
    const key = c.key;
    const weight = features.weights[key] ?? SIGNALS[key]?.weight ?? 1;
    const quality = qualities[key] ?? 0;
    actualWeight += weight * (0.55 + 0.45 * quality);
  }
  const normalisedSimilarity = actualWeight > 0 ? weightedSimilarity / actualWeight : 0;
  const coverage = totalWeight > 0 ? availableWeight / totalWeight : 0;
  const quality = actualWeight > 0 ? weightedQuality / actualWeight : 0;
  const coveragePenalty = missingRequired.length > 0 ? 0.45 : 1;
  const score = clamp(
    normalisedSimilarity * (0.4 + 0.6 * coverage * coveragePenalty) * (0.65 + 0.35 * quality),
  ) * 100;

  contributions.sort((a, b) => b.contribution - a.contribution);

  return {
    panelIndex,
    score,
    similarity: normalisedSimilarity,
    coverage,
    quality,
    missingRequired,
    topSignals: contributions.slice(0, 4),
    mirrored,
  };
}

export function scoreTemplate(template: MemeTemplate, observation: Observation): ScoredTemplate {
  const panels = template.panels.map((panel, i) =>
    [false, true].map((mirrored) => scorePanel(panel.features, observation, mirrored, i)),
  );
  const bestPerPanel = panels.map((variants) => variants.sort((a, b) => b.score - a.score)[0]);
  const best = bestPerPanel.slice().sort((a, b) => b.score - a.score)[0];
  const eligible =
    !!best &&
    best.score >= DISPLAY_GATE.minScore &&
    best.similarity >= DISPLAY_GATE.similarity &&
    best.coverage >= DISPLAY_GATE.coverage &&
    best.quality >= DISPLAY_GATE.quality &&
    best.missingRequired.length === 0;
  return { template, best, panels: bestPerPanel, eligible };
}

export function searchCatalog(index: SearchIndex, observation: Observation, limit = 3): SearchResult[] {
  if (!observation.facePresent && !observation.bodyVisible) return [];
  const scored = index.templates.map((t) => scoreTemplate(t, observation));
  const families = new Set<string>();
  const names = new Set<string>();
  const out: SearchResult[] = [];
  for (const s of scored.sort((a, b) => b.best.score - a.best.score)) {
    if (!s.eligible) continue;
    const key = s.template.family || s.template.name.toLowerCase();
    if (families.has(key) || names.has(s.template.name.toLowerCase())) continue;
    families.add(key);
    names.add(s.template.name.toLowerCase());
    out.push({
      template: s.template,
      panelIndex: s.best.panelIndex,
      score: Math.round(s.best.score),
      similarity: s.best.similarity,
      coverage: s.best.coverage,
      quality: s.best.quality,
      missingRequired: s.best.missingRequired,
      topSignals: s.best.topSignals,
      mirrored: s.best.mirrored,
      reason: explainMatch(s.best),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function debugCandidates(index: SearchIndex, observation: Observation, limit = 8) {
  return index.templates
    .map((t) => scoreTemplate(t, observation))
    .sort((a, b) => b.best.score - a.best.score)
    .slice(0, limit)
    .map((s) => ({
      id: s.template.id,
      name: s.template.name,
      score: Math.round(s.best.score),
      similarity: s.best.similarity,
      coverage: s.best.coverage,
      eligible: s.eligible,
    }));
}

export function explainMatch(panel: ScoredPanel): string {
  const strong = panel.topSignals.filter((s) => s.similarity > 0.66 && s.contribution > 0.2).slice(0, 2);
  if (!strong.length) return "Ерөнхий байрлал ойролцоо байна.";
  return `Яагаад таарсан: ${strong.map((s) => signalLabel(s.key)).join(", ")}.`;
}

function requiredAdvice(key: SignalKey): string {
  switch (key) {
    case "handCheek":
      return "Гараа камертаа бүтнээр харуулаад, долоовор хуруугаа шанаа, хөмсөгний хажууд ойртуулаарай.";
    case "handMouth":
      return "Долоовор хуруугаа амны ойролцоо аваачиж, гарыг бүтнээр харуулаарай.";
    case "handChin":
      return "Гараа эрүүндээ тулгаж, алгаа камерт харагдуулаарай.";
    case "handEar":
      return "Алгаа чихнийхээ ойролцоо бариарай.";
    case "handForehead":
      return "Гараа духан дээрээ тавиарай.";
    case "handsBothRaised":
    case "handRaised":
    case "armRaise":
      return "Хоёр гараа мөрнөөс дээш өргөөд бариарай.";
    case "fullBody":
    case "legVisible":
      return "Камераас арай ухарч, хөлөө бүтнээр харуулаарай.";
    case "headTilt":
      return "Толгойгоо мемитэй ижил зүгт хазайлгаарай.";
    default:
      return "Мемитэй ижил байрлалыг арай тод гаргаарай.";
  }
}

/** One actionable improvement, based on the weakest required signal. */
export function mimicAdvice(template: MemeTemplate, observation: Observation): string {
  const features = template.panels[0]?.features;
  if (!features) return "Дахин оролдоод үзээрэй.";
  const required = features.required.length ? features.required : (Object.keys(features.signals) as SignalKey[]);
  for (const key of required) {
    if (!availableSignal(observation.signals, observation.quality, key)) return requiredAdvice(key);
  }
  // Compare the most heavily weighted signal that is visible.
  let worst: { key: SignalKey; gap: number } | null = null;
  for (const key of Object.keys(features.signals) as SignalKey[]) {
    if (!availableSignal(observation.signals, observation.quality, key)) continue;
    const gap = Math.abs((features.signals[key] as number) - (observation.signals[key] as number));
    if (!worst || gap > worst.gap) worst = { key, gap };
  }
  if (worst && worst.gap > 0.18) {
    switch (worst.key) {
      case "smile":
        return "Инээмсэглэлээ арай тод болгоод, мемитэй ижил хэмжээгээр бариарай.";
      case "mouthOpen":
        return "Амаа мемитэй ижил хэмжээгээр нээгээрэй.";
      case "browRaise":
        return "Хөмсгөө арай өндөр өргөөрэй.";
      case "eyeOpen":
        return "Нүдээ мемитэй ижил хэмжээгээр нээгээрэй.";
      case "headTilt":
        return "Толгойн хазайлтыг мемитэй ижил болгоорой.";
      case "handCheek":
      case "handMouth":
      case "handChin":
      case "handEar":
      case "handForehead":
      case "handNose":
        return requiredAdvice(worst.key);
      default:
        return "Бүтэн биеийн байрлалыг мемитэй ижил болгоорой.";
    }
  }
  return "Сайн байна. Кадрыг арай гэрэлтэй газарт, тогтвортой бариарай.";
}

export type MimicFraming = "head" | "upper" | "full";

export function pickMimicTarget(
  index: SearchIndex,
  recentIds: string[],
  framing: MimicFraming = "head",
  random: () => number = Math.random,
): MemeTemplate | null {
  const all = index.templates.filter((t) => t.modes.includes("mimic") && t.panels.length > 0);
  const fits = (t: MemeTemplate) => {
    const full = t.categories.includes("full_body");
    if (framing === "full") return full;
    if (full) return false;
    if (framing === "head") return t.categories.some((c) => c === "head" || c === "hand_face");
    return t.categories.some((c) => c === "upper_body" || c === "head" || c === "hand_face");
  };
  const pool = all.filter(fits);
  const usable = pool.length ? pool : all;
  const fresh = usable.filter((t) => !recentIds.includes(t.id) && !recentIds.includes(t.family));
  const source = fresh.length ? fresh : usable;
  if (!source.length) return null;
  return source[Math.floor(random() * source.length)] ?? source[0];
}

export function bestFrame(
  template: MemeTemplate,
  frames: { observation: Observation; score: number }[],
): { observation: Observation; score: number; advice: string } | null {
  if (!frames.length) return null;
  const best = frames.reduce((a, b) => (b.score > a.score ? b : a));
  return { ...best, advice: mimicAdvice(template, best.observation) };
}

export const MIMIC_PASS_SCORE = MIMIC.passScore;
