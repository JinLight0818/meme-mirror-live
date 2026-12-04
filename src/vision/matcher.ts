import { DISPLAY_GATE, MIMIC, SIGNALS, signalLabel } from "../config";
import type {
  MemeTemplate,
  Observation,
  PeopleMatch,
  PersonMatch,
  PersonObservation,
  PersonRelation,
  ScoredPanel,
  ScoredTemplate,
  SearchIndex,
  SearchResult,
  SignalEvidence,
  SignalKey,
  SignalMap,
  TemplateSignalSet,
} from "../types";
import {
  LOWER_BODY_SIGNALS,
  assessFraming,
  availableSignal,
  mirrorSignalMap,
  reliableSignal,
  sideLabel,
} from "./features";

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

const HAND_ZONE_KEYS: SignalKey[] = [
  "handCheek",
  "handMouth",
  "handChin",
  "handEar",
  "handForehead",
  "handNose",
];

function toleranceOf(key: SignalKey): number {
  return SIGNALS[key]?.tolerance ?? 0.4;
}

/**
 * Extra-signal penalty (B4). A strong, reliable user signal that the reference
 * does not have used to be ignored, so a raised arm scored the same as no raised
 * arm. Each such signal costs a fixed 5%, capped at 15%. The values were fixed
 * before measuring and are not tuned on the holdout set.
 */
const EXTRA_SIGNAL_STEP = 0.05;
const EXTRA_SIGNAL_CAP = 0.15;
/**
 * Gestures the penalty applies to: hand signals and arm/hand poses. Face
 * expressions and body posture (lean, torso, legs) are not gestures, so a
 * visible smile does not penalise a body-only template.
 */
const GESTURE_SIGNALS: readonly SignalKey[] = [
  "handCheek",
  "handMouth",
  "handChin",
  "handEar",
  "handForehead",
  "handNose",
  "pointing",
  "palmOpen",
  "handRaised",
  "handsBothRaised",
  "handsTogether",
  "armRaise",
  "armExtendedSide",
  "handAcrossChest",
  "handToHead",
  "handsOnHips",
  "handsOnKnees",
];

export function scorePanel(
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
  const evidence: SignalEvidence[] = [];

  // A seated or cropped user has no comparable lower-body geometry. Exclude
  // those signals from coverage instead of scoring them as wrong; required
  // leg/full-body signals are still left in so the display gate can reject a
  // full-body meme. This does not claim to classify posture.
  const framing = assessFraming(observation);
  const ignoreLowerBody = framing.lowerBodyNotApplicable;

  const required = new Set(features.required);
  for (const key of Object.keys(features.signals) as SignalKey[]) {
    const reference = features.signals[key];
    if (reference === undefined) continue;
    const weight = features.weights[key] ?? SIGNALS[key]?.weight ?? 1;
    if (weight <= 0) continue;
    if (ignoreLowerBody && !required.has(key) && (LOWER_BODY_SIGNALS as readonly SignalKey[]).includes(key)) {
      continue;
    }
    totalWeight += weight;
    if (!availableSignal(observed, qualities, key)) {
      if (required.has(key)) missingRequired.push(key);
      evidence.push({
        key,
        reference,
        observed: observed[key] ?? 0,
        similarity: 0,
        difference: 1,
        reliable: false,
        status: "missing",
      });
      continue;
    }
    const value = observed[key] as number;
    const quality = qualities[key] ?? 0;
    const similarity = clamp(1 - Math.abs(value - reference) / toleranceOf(key));
    const evidenceWeight = weight * (0.55 + 0.45 * quality);
    availableWeight += weight;
    weightedSimilarity += similarity * evidenceWeight;
    weightedQuality += quality * evidenceWeight;
    contributions.push({ key, contribution: similarity * evidenceWeight, similarity });
    evidence.push({
      key,
      reference,
      observed: value,
      similarity,
      difference: Math.abs(value - reference),
      reliable: quality >= 0.45,
      status: similarity >= 0.66 ? "match" : "different",
    });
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
  // Strong, reliable signals that the reference does not have (B4). Lower-body
  // signals are skipped when the framing says the legs are not applicable.
  let extraSignals = 0;
  for (const key of Object.keys(observed) as SignalKey[]) {
    if (!GESTURE_SIGNALS.includes(key)) continue;
    if (features.signals[key] !== undefined) continue;
    if (ignoreLowerBody && (LOWER_BODY_SIGNALS as readonly SignalKey[]).includes(key)) continue;
    const value = observed[key];
    const characteristic = SIGNALS[key]?.characteristic;
    if (typeof value !== "number" || characteristic === undefined || value < characteristic) continue;
    if (!reliableSignal(observed, qualities, key)) continue;
    extraSignals++;
  }
  const extraPenalty = 1 - Math.min(EXTRA_SIGNAL_CAP, EXTRA_SIGNAL_STEP * extraSignals);
  const coveragePenalty = missingRequired.length > 0 ? 0.45 : 1;
  // A missing required hand/leg/full-body signal must never produce a strong
  // number that happens to sit just under the display gate. The score stays
  // low, while similarity/coverage/evidence still explain why it failed.
  const requiredPenalty = missingRequired.length > 0 ? 0.55 : 1;
  // A single perfect smile should not outrank a two-signal hand pose that also
  // matches. Give templates with more reference evidence a specificity factor
  // (0.75..1.0), while leaving every score on the same 0..100 scale. This is a
  // ranking prior, not a probability: content/coverage/quality remain visible.
  const specificity = clamp((totalWeight - 1) / 2);
  const specificityFactor = 0.75 + 0.25 * specificity;
  const base = clamp(normalisedSimilarity * (0.4 + 0.6 * coverage * coveragePenalty) * (0.65 + 0.35 * quality));
  const score = clamp(base * specificityFactor) * 100 * requiredPenalty * extraPenalty;

  contributions.sort((a, b) => b.contribution - a.contribution);
  evidence.sort((a, b) => b.similarity - a.similarity);

  return {
    panelIndex,
    score,
    similarity: normalisedSimilarity,
    coverage,
    quality,
    missingRequired,
    topSignals: contributions.slice(0, 4),
    mirrored,
    evidence,
  };
}

export function panelEligible(panel: ScoredPanel): boolean {
  return (
    panel.score >= DISPLAY_GATE.minScore &&
    panel.similarity >= DISPLAY_GATE.similarity &&
    panel.coverage >= DISPLAY_GATE.coverage &&
    panel.quality >= DISPLAY_GATE.quality &&
    panel.missingRequired.length === 0
  );
}

export function panelIdOf(template: MemeTemplate, panelIndex: number): string {
  return template.panels[panelIndex]?.id ?? `${template.id}:${panelIndex}`;
}

export function actorOf(template: MemeTemplate, panelIndex: number): string {
  return template.panels[panelIndex]?.actor ?? "a";
}

export function templateActors(template: MemeTemplate): string[] {
  return [...new Set(template.panels.map((p) => p.actor ?? "a"))];
}

export function orderedTemplatePanels(template: MemeTemplate): { panelIndex: number; step: number }[] {
  const indexed = template.panels.map((p, panelIndex) => ({ panelIndex, step: p.step ?? panelIndex }));
  return indexed.sort((a, b) => a.step - b.step || a.panelIndex - b.panelIndex);
}

function bestVariant(features: TemplateSignalSet, observation: Observation, panelIndex: number): ScoredPanel {
  const plain = scorePanel(features, observation, false, panelIndex);
  const mirrored = scorePanel(features, observation, true, panelIndex);
  return mirrored.score > plain.score ? mirrored : plain;
}

export function scoreTemplate(template: MemeTemplate, observation: Observation): ScoredTemplate {
  const panels = template.panels.map((panel, i) => bestVariant(panel.features, observation, i));
  const best = panels.slice().sort((a, b) => b.score - a.score)[0];
  const multiPerson = (template.personCount ?? 1) > 1 || templateActors(template).length > 1;
  const eligible = !multiPerson && !!best && panelEligible(best);
  return { template, best, panels, eligible };
}

function isSequenceTemplate(template: MemeTemplate): boolean {
  return template.sequenceMode === "ordered-panels" && template.panels.length > 1;
}

function isMultiPersonTemplate(template: MemeTemplate): boolean {
  return (template.personCount ?? 1) > 1 || templateActors(template).length > 1;
}

export function searchCatalog(index: SearchIndex, observation: Observation, limit = 3): SearchResult[] {
  if (!observation.facePresent && !observation.bodyVisible) return [];
  // Ordered sequences need SequenceRecognizer; a single frame must never jump
  // to panel 2 or claim the sequence is complete. Two-person rows need the
  // explicit people API so one person's hand cannot be mixed into another face.
  const scored = index.templates
    .filter((t) => !isSequenceTemplate(t) && !isMultiPersonTemplate(t))
    .map((t) => scoreTemplate(t, observation));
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
      evidence: s.best.evidence,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function debugCandidates(index: SearchIndex, observation: Observation, limit = 8) {
  return index.templates
    .filter((t) => !isSequenceTemplate(t) && !isMultiPersonTemplate(t))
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

/** Reference/live evidence for one panel, using the better mirror direction. */
export function matchEvidence(template: MemeTemplate, observation: Observation, panelIndex = 0): SignalEvidence[] {
  const panel = template.panels[panelIndex];
  if (!panel) return [];
  return bestVariant(panel.features, observation, panelIndex).evidence;
}

export function explainMatch(panel: ScoredPanel): string {
  const strong = panel.topSignals.filter((s) => s.similarity > 0.66 && s.contribution > 0.2).slice(0, 2);
  const missing = panel.missingRequired.map(signalLabel);
  const different = panel.evidence
    .filter((e) => e.status === "different" && e.reliable)
    .sort((a, b) => b.difference - a.difference)
    .slice(0, 1);

  if (strong.length) {
    const why = `Яагаад таарсан: ${strong.map((s) => signalLabel(s.key)).join(", ")}.`;
    if (missing.length) return `${why} Дутуу: ${missing.join(", ")}.`;
    if (different.length) {
      const d = different[0];
      return `${why} Зөрүү: ${signalLabel(d.key)} арай өөр (${d.reference.toFixed(2)} → ${d.observed.toFixed(2)}).`;
    }
    return why;
  }
  if (missing.length) return `Дутуу шинж: ${missing.join(", ")}.`;
  if (different.length) {
    const d = different[0];
    return `Хамгийн ойр шинж: ${signalLabel(d.key)}. Зөрүү: ${d.reference.toFixed(2)} → ${d.observed.toFixed(2)}.`;
  }
  return "Харагдах шинжүүд лавлахтай ойролцоо биш байна.";
}

function requiredAdvice(key: SignalKey): string {
  switch (key) {
    case "handCheek":
      return "Гараа камертаа бүтнээр харуулаад, хуруугаа шанаа, хөмсөгний хажууд ойртуулаарай.";
    case "handMouth":
      return "Долоовор хуруугаа амны ойролцоо аваачиж, гарыг бүтнээр харуулаарай.";
    case "handChin":
      return "Гараа эрүүндээ тулгаж, алгаа камерт харагдуулаарай.";
    case "handEar":
      return "Алгаа чихнийхээ ойролцоо бариарай.";
    case "handForehead":
      return "Гараа духан дээрээ тавиарай.";
    case "handNose":
      return "Хуруугаа хамар дээрээ аваачиж, гараа бүтнээр харуулаарай.";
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

function zoneAdvice(key: SignalKey): string {
  switch (key) {
    case "handCheek":
      return "Гараа шанаа, хөмсөгний хажуу руу арай ойртуулаарай.";
    case "handMouth":
      return "Хуруугаа амны ойролцоо арай ойртуулаарай.";
    case "handChin":
      return "Гараа эрүү рүүгээ арай ойртуулаарай.";
    case "handEar":
      return "Гараа чихнийхээ ойролцоо аваачаарай.";
    case "handForehead":
      return "Гараа духан дээрээ арай ойртуулаарай.";
    case "handNose":
      return "Хуруугаа хамар руугаа арай ойртуулаарай.";
    default:
      return requiredAdvice(key);
  }
}

function observedHandSide(observation: Observation): string {
  const labels = (observation.handLabels ?? []).map((x) => x.toLowerCase());
  const sides = new Set(labels.filter((x) => x === "left" || x === "right"));
  if (sides.size !== 1) return "";
  const raw = [...sides][0] as "left" | "right";
  // handLabels are detector labels for the raw video; the preview mirror is a
  // display concern. Advice names the anatomical side, not screen left/right.
  return sideLabel(raw);
}

function handAdvice(template: MemeTemplate, observation: Observation, key: SignalKey): string {
  const qualities = observation.quality;
  const visibleZones = HAND_ZONE_KEYS.filter((k) => reliableSignal(observation.signals, qualities, k));
  const side = observedHandSide(observation);
  const prefix = side ? `${side} гараа` : "Гараа";

  if (!visibleZones.length) {
    // The hand is not reliable enough to tell which direction to move it.
    return "Гараа камертаа бүтнээр, гэрэлтэй газар харуулаарай.";
  }

  const strongest = visibleZones
    .map((k) => ({ key: k, value: observation.signals[k] ?? 0 }))
    .sort((a, b) => b.value - a.value)[0];
  const target = zoneAdvice(key);
  if (strongest && strongest.key !== key) {
    return `${prefix} ${target.replace(/^Гараа /, "")}`.replace(/\s+/g, " ").trim();
  }
  if (strongest && strongest.value < (template.panels[0]?.features.signals[key] ?? 0.6) - 0.08) {
    return `${prefix} ${target.replace(/^Гараа /, "")}`.replace(/\s+/g, " ").trim();
  }
  return `${prefix} байрлалыг нь бариад, камерт бүтнээр харуулаарай.`;
}

/**
 * One actionable improvement for the expected panel. Hand direction is only
 * suggested when that hand is reliably visible and genuinely differs from the
 * reference; otherwise the advice is to show the hand, not to guess.
 */
export function panelAdvice(template: MemeTemplate, observation: Observation, panelIndex = 0): string {
  const panel = template.panels[panelIndex] ?? template.panels[0];
  if (!panel) return "Дахин оролдоод үзээрэй.";
  const features = panel.features;
  const required = features.required.length ? features.required : (Object.keys(features.signals) as SignalKey[]);

  for (const key of required) {
    if (!availableSignal(observation.signals, observation.quality, key)) return requiredAdvice(key);
  }

  let worst: { key: SignalKey; gap: number; reliable: boolean } | null = null;
  for (const key of Object.keys(features.signals) as SignalKey[]) {
    const reference = features.signals[key];
    if (reference === undefined) continue;
    const reliable = reliableSignal(observation.signals, observation.quality, key);
    if (!reliable) continue;
    const gap = Math.abs(reference - (observation.signals[key] as number)) / toleranceOf(key);
    if (!worst || gap > worst.gap) worst = { key, gap, reliable };
  }
  if (worst && worst.gap > 0.55) {
    if (HAND_ZONE_KEYS.includes(worst.key)) return handAdvice(template, observation, worst.key);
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
      case "armRaise":
      case "handsBothRaised":
      case "handRaised":
        return requiredAdvice(worst.key);
      case "fullBody":
      case "legVisible":
        return requiredAdvice(worst.key);
      default:
        return "Бүтэн биеийн байрлалыг мемитэй ижил болгоорой.";
    }
  }
  return "Сайн байна. Кадрыг арай гэрэлтэй газарт, тогтвортой бариарай.";
}

export function mimicAdvice(template: MemeTemplate, observation: Observation): string {
  return panelAdvice(template, observation, 0);
}

export type MimicFraming = "head" | "upper" | "full";

export function pickMimicTarget(
  index: SearchIndex,
  recentIds: string[],
  framing: MimicFraming = "head",
  random: () => number = Math.random,
): MemeTemplate | null {
  const all = index.templates.filter(
    (t) => t.modes.includes("mimic") && t.panels.length > 0 && !isSequenceTemplate(t) && !isMultiPersonTemplate(t),
  );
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

function roleMatch(template: MemeTemplate, actor: string, person: PersonObservation): PersonMatch {
  const panelIndices = template.panels
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => (p.actor ?? "a") === actor)
    .map(({ i }) => i);
  if (!panelIndices.length) {
    return {
      actor,
      personId: person.id,
      panelIndex: 0,
      score: 0,
      similarity: 0,
      coverage: 0,
      quality: 0,
      eligible: false,
      missingRequired: [],
      reason: "Энэ дүрд лавлах хэсэг байхгүй.",
      mirrored: false,
    };
  }
  let best: ScoredPanel | null = null;
  for (const panelIndex of panelIndices) {
    const panel = bestVariant(template.panels[panelIndex].features, person.observation, panelIndex);
    if (!best || panel.score > best.score) best = panel;
  }
  const panel = best as ScoredPanel;
  return {
    actor,
    personId: person.id,
    panelIndex: panel.panelIndex,
    score: Math.round(panel.score),
    similarity: panel.similarity,
    coverage: panel.coverage,
    quality: panel.quality,
    eligible: panelEligible(panel),
    missingRequired: panel.missingRequired,
    reason: explainMatch(panel),
    mirrored: panel.mirrored,
  };
}

function permutations(n: number, k: number): number[][] {
  const out: number[][] = [];
  const used = new Array(n).fill(false);
  const current: number[] = [];
  const visit = () => {
    if (current.length === k) {
      out.push(current.slice());
      return;
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      used[i] = true;
      current.push(i);
      visit();
      current.pop();
      used[i] = false;
    }
  };
  visit();
  return out;
}

function bodyCenter(person: PersonObservation): { x: number; y: number } {
  const pose = person.observation.raw.poses[0];
  if (pose) {
    const pts = [pose.points[11], pose.points[12], pose.points[23], pose.points[24]].filter(
      (p): p is { x: number; y: number; z: number; visibility?: number } => !!p,
    );
    if (pts.length >= 2) {
      return {
        x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
        y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
      };
    }
  }
  return person.center;
}

function shoulderWidth(person: PersonObservation): number {
  const pose = person.observation.raw.poses[0];
  const s11 = pose?.points[11];
  const s12 = pose?.points[12];
  if (s11 && s12 && (s11.visibility ?? 1) > 0.25 && (s12.visibility ?? 1) > 0.25) {
    return Math.max(1e-6, Math.hypot((s11.x - s12.x) * person.observation.aspect, s11.y - s12.y));
  }
  const face = person.faceBox;
  return Math.max(1e-6, face ? face.w * person.observation.aspect : 0.2);
}

function faceYaw(person: PersonObservation): number {
  const face = person.observation.raw.faces[0];
  if (!face) return 0;
  const left = face.points[33];
  const right = face.points[263];
  const nose = face.points[1];
  if (!left || !right || !nose) return 0;
  const aspect = person.observation.aspect;
  const eyeMid = (left.x + right.x) / 2;
  const width = Math.max(1e-6, Math.abs(right.x - left.x) * aspect);
  return clamp(((nose.x - eyeMid) * aspect) / width / 0.35, -1, 1);
}

function pointingAt(person: PersonObservation, target: { x: number; y: number }): number {
  const aspect = person.observation.aspect;
  let best = 0;
  for (const hand of person.observation.raw.hands) {
    const p = hand.points;
    const wrist = p[0];
    const tip = p[8];
    const pip = p[6];
    const middleTip = p[12];
    const middlePip = p[10];
    if (!wrist || !tip || !pip) continue;
    const indexExtended = Math.hypot((tip.x - wrist.x) * aspect, tip.y - wrist.y);
    const indexBase = Math.hypot((pip.x - wrist.x) * aspect, pip.y - wrist.y);
    const middleExtended = middleTip && middlePip
      ? Math.hypot((middleTip.x - wrist.x) * aspect, middleTip.y - wrist.y) >
        Math.hypot((middlePip.x - wrist.x) * aspect, middlePip.y - wrist.y) * 1.08
      : false;
    if (indexExtended <= indexBase * 1.05 || middleExtended) continue;
    const vx = (tip.x - wrist.x) * aspect;
    const vy = tip.y - wrist.y;
    const tx = (target.x - wrist.x) * aspect;
    const ty = target.y - wrist.y;
    const n1 = Math.hypot(vx, vy);
    const n2 = Math.hypot(tx, ty);
    if (n1 < 1e-6 || n2 < 1e-6) continue;
    const angle = Math.acos(clamp((vx * tx + vy * ty) / (n1 * n2), -1, 1));
    best = Math.max(best, clamp(1 - angle / (Math.PI / 3)));
  }
  return best;
}

function handToOther(person: PersonObservation, other: PersonObservation): number {
  const otherFace = other.faceBox;
  const faceWidth = Math.max(1e-6, (otherFace?.w ?? 0.2) * other.observation.aspect);
  let best = Infinity;
  for (const hand of person.observation.raw.hands) {
    for (const idx of [4, 8, 12, 16, 20]) {
      const p = hand.points[idx];
      if (!p) continue;
      if (otherFace) {
        const dx = p.x < otherFace.x ? otherFace.x - p.x : p.x > otherFace.x + otherFace.w ? p.x - (otherFace.x + otherFace.w) : 0;
        const dy = p.y < otherFace.y ? otherFace.y - p.y : p.y > otherFace.y + otherFace.h ? p.y - (otherFace.y + otherFace.h) : 0;
        best = Math.min(best, Math.hypot(dx * other.observation.aspect, dy) / faceWidth);
      } else {
        best = Math.min(best, Math.hypot((p.x - other.center.x) * other.observation.aspect, p.y - other.center.y) / faceWidth);
      }
    }
  }
  return Number.isFinite(best) ? clamp(1 - best / 0.8) : 0;
}

export function describePersonRelations(people: PersonObservation[]): PersonRelation[] {
  const out: PersonRelation[] = [];
  for (const from of people) {
    for (const to of people) {
      if (from.id === to.id) continue;
      const a = bodyCenter(from);
      const b = bodyCenter(to);
      const width = (shoulderWidth(from) + shoulderWidth(to)) / 2;
      const distance = Math.hypot((a.x - b.x) * from.observation.aspect, a.y - b.y) / Math.max(1e-6, width);
      const dx = b.x - a.x;
      const direction = Math.abs(dx) < 0.02 ? 0 : Math.sign(dx);
      const yaw = faceYaw(from);
      const facing = direction === 0 ? 0 : clamp((yaw * direction - 0.05) / 0.65);
      const pointing = pointingAt(from, b);
      const hand = handToOther(from, to);
      const facts: string[] = [];
      if (facing > 0.35) facts.push(`${from.id} ${to.id} рүү толгойгоо эргүүлсэн`);
      if (pointing > 0.45) facts.push(`${from.id} ${to.id} рүү зааж байна`);
      if (hand > 0.4) facts.push(`${from.id}-ийн гар ${to.id}-ийн нүүр/биед ойрхон`);
      if (distance < 2.4) facts.push(`биеийн зай ${distance.toFixed(1)} мөрний өргөн`);
      out.push({
        from: from.id,
        to: to.id,
        distance,
        proximity: clamp(1 - (distance - 0.8) / 2.4),
        facing,
        pointing,
        handToOther: hand,
        facts,
      });
    }
  }
  return out;
}

function roleAdvice(template: MemeTemplate, role: PersonMatch, person: PersonObservation): string {
  const prefix = templateActors(template).length > 1 ? `${role.actor.toUpperCase()} дүр: ` : "";
  return `${prefix}${panelAdvice(template, person.observation, role.panelIndex)}`;
}

export function matchPeopleTemplate(template: MemeTemplate, people: PersonObservation[]): PeopleMatch {
  const actors = templateActors(template);
  const usable = people.filter((p) => p.faceBox || p.observation.bodyVisible);
  if (isSequenceTemplate(template)) {
    return {
      template,
      score: 0,
      eligible: false,
      roles: [],
      relations: describePersonRelations(usable),
      swapped: false,
      reason: "Энэ мем дараалсан алхамтай; SequenceRecognizer ашиглана уу.",
      advice: "Эхлээд эхний позоо бариарай.",
    };
  }
  if (usable.length < actors.length) {
    const missing = actors.slice(usable.length).join(", ");
    return {
      template,
      score: 0,
      eligible: false,
      roles: [],
      relations: [],
      swapped: false,
      reason: `Хоёр дүр шаарддаг; ${missing} дүр харагдахгүй байна.`,
      advice: "Хоёр хүнээ камерт бүтнээр харуулаарай.",
    };
  }

  let best: {
    roles: PersonMatch[];
    people: PersonObservation[];
    score: number;
    eligible: boolean;
    swapped: boolean;
  } | null = null;

  for (const assignment of permutations(usable.length, actors.length)) {
    const assigned = assignment.map((i) => usable[i]);
    const roles = actors.map((actor, i) => roleMatch(template, actor, assigned[i]));
    const score = roles.reduce((s, r) => s + r.score, 0) / Math.max(1, roles.length);
    const eligible = roles.every((r) => r.eligible) && score >= DISPLAY_GATE.minScore;
    const swapped = assignment.length > 1 && assignment[0] !== 0;
    if (
      !best ||
      (eligible && !best.eligible) ||
      (eligible === best.eligible && score > best.score) ||
      (eligible === best.eligible && score === best.score && !swapped && best.swapped)
    ) {
      best = { roles, people: assigned, score, eligible, swapped };
    }
  }

  const chosen = best as {
    roles: PersonMatch[];
    people: PersonObservation[];
    score: number;
    eligible: boolean;
    swapped: boolean;
  };
  const relations = describePersonRelations(chosen.people);
  const strongRoles = chosen.roles.filter((r) => r.eligible);
  const why =
    strongRoles.length === chosen.roles.length
      ? `Яагаад таарсан: ${chosen.roles
          .map((r) => `${r.actor.toUpperCase()} — ${r.reason.replace(/^Яагаад таарсан:\s*/, "").replace(/\.$/, "")}`)
          .join("; ")}.`
      : `Бүх дүр хангалттай таарахгүй байна: ${chosen.roles
          .map((r) => `${r.actor.toUpperCase()} ${r.score}/100`)
          .join(", ")}.`;
  const relationFacts = relations.flatMap((r) => r.facts).slice(0, 2);
  const reason = relationFacts.length ? `${why} ${relationFacts.join("; ")}.` : why;

  const weakest = chosen.roles
    .map((role, i) => ({ role, person: chosen.people[i] }))
    .sort((a, b) => a.role.score - b.role.score)[0];
  const advice = weakest
    ? roleAdvice(template, weakest.role, weakest.person)
    : "Хоёр хүнээ камерт бүтнээр харуулаарай.";

  return {
    template,
    score: Math.round(chosen.score),
    eligible: chosen.eligible,
    roles: chosen.roles,
    relations,
    swapped: chosen.swapped,
    reason,
    advice,
  };
}

export function searchPeopleCatalog(index: SearchIndex, people: PersonObservation[], limit = 3): PeopleMatch[] {
  const multi = index.templates.filter((t) => isMultiPersonTemplate(t) && !isSequenceTemplate(t));
  const matches = multi
    .map((t) => matchPeopleTemplate(t, people))
    .filter((m) => m.eligible)
    .sort((a, b) => b.score - a.score);
  const out: PeopleMatch[] = [];
  const families = new Set<string>();
  for (const match of matches) {
    const key = match.template.family || match.template.name.toLowerCase();
    if (families.has(key)) continue;
    families.add(key);
    out.push(match);
    if (out.length >= limit) break;
  }
  return out;
}

export const MIMIC_PASS_SCORE = MIMIC.passScore;
