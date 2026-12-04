import { SIGNALS } from "../config";
import type { CameraCategory, MemeTemplate, Observation, SignalKey, TemplateSignalSet } from "../types";

export interface PrivatePackItem {
  id: string;
  name: string;
  objectUrl: string;
  width: number;
  height: number;
  createdAt: number;
  template: MemeTemplate;
}

function inferCategories(observation: Observation): CameraCategory[] {
  if ((observation.signals.fullBody ?? 0) > 0.45 || (observation.signals.legVisible ?? 0) > 0.7) {
    return ["full_body"];
  }
  if (observation.facePresent && observation.handsInFrame > 0) return ["head", "hand_face"];
  if (observation.facePresent) return ["head"];
  if (observation.bodyVisible) return ["upper_body"];
  return ["head"];
}

export function privateFeatures(observation: Observation): TemplateSignalSet {
  const entries = (Object.keys(observation.signals) as SignalKey[])
    .filter((key) => {
      const value = observation.signals[key];
      const quality = observation.quality[key] ?? 0;
      return value !== undefined && Number.isFinite(value) && quality >= 0.42;
    })
    .map((key) => {
      const value = observation.signals[key] as number;
      const definition = SIGNALS[key];
      return {
        key,
        value,
        weight: definition?.weight ?? 1,
        characteristic: definition?.characteristic ?? 0.4,
        score: Math.abs(value) * (definition?.weight ?? 1),
      };
    })
    .sort((a, b) => b.score - a.score);

  const signals: TemplateSignalSet["signals"] = {};
  const weights: TemplateSignalSet["weights"] = {};
  for (const entry of entries) {
    signals[entry.key] = entry.value;
    weights[entry.key] = entry.weight;
  }

  const required = entries
    .filter((entry) => entry.value >= entry.characteristic)
    .slice(0, 2)
    .map((entry) => entry.key);
  for (const entry of entries) {
    if (required.length >= 2) break;
    if (!required.includes(entry.key)) required.push(entry.key);
  }

  const qualityValues = Object.values(observation.quality).filter((v): v is number => typeof v === "number");
  const quality = qualityValues.length
    ? qualityValues.reduce((sum, value) => sum + value, 0) / qualityValues.length
    : 0.5;

  return {
    signals,
    weights,
    required,
    coverageMin: 0.4,
    similarityMin: 0.55,
    quality: Math.max(0.35, Math.min(1, quality)),
  };
}

export function privateTemplateFromObservation(input: {
  id: string;
  name: string;
  objectUrl: string;
  width: number;
  height: number;
  observation: Observation;
  now?: Date;
}): MemeTemplate {
  const { observation } = input;
  const categories = inferCategories(observation);
  const features = privateFeatures(observation);
  const checkedAt = (input.now ?? new Date()).toISOString().slice(0, 10);
  return {
    id: input.id,
    name: input.name,
    aliases: [],
    family: input.id,
    source: "curated-free",
    sourcePage: "",
    image: {
      preview: input.objectUrl,
      thumb: input.objectUrl,
      width: Math.max(1, Math.round(input.width)),
      height: Math.max(1, Math.round(input.height)),
      aspect: input.width / Math.max(1, input.height),
      sha256: "private-session",
    },
    attribution: {
      author: "Хувийн хэрэглэгч",
      license: "Зөвхөн энэ төхөөрөмж",
      licenseUrl: "",
      sourceUrl: "",
      creditLine: "Хувийн зураг · зөвхөн энэ browser session · нийтлэхгүй",
      checkedAt,
    },
    rightsBasis: "own-work-permission",
    rightsStatus: "cleared",
    categories,
    modes: ["mimic"],
    panels: [
      {
        box: [0, 0, 1, 1],
        label: "хувийн зураг",
        features,
      },
    ],
    tags: ["private", ...categories],
    notes:
      "Энэ зураг зөвхөн таны браузерт боловсруулагдсан. Сервер рүү илгээгдээгүй, нийтийн каталогийн тоонд ороогүй.",
    featureModel: "private-session",
    referenceQuality: Math.max(0.35, Math.min(1, observation.faceQuality || 0.5)),
    reviewedBy: "none",
    reviewNotes: "Хэрэглэгчийн зөвшөөрөлтэй, түр хувийн багц. Хүний гараар поз нэмээгүй, текст санал ашиглаагүй.",
    manualAdjustments: [],
    sequenceMode: "none",
  };
}

export function privateNameFromFile(name: string, index: number): string {
  const cleaned = name.replace(/\.[^.]+$/, "").trim().slice(0, 48);
  return cleaned || `Миний зураг ${index + 1}`;
}
