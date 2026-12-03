import { describe, expect, it } from "vitest";
import { SIGNALS } from "../src/config";
import { extractObservation } from "../src/vision/features";
import { searchCatalog } from "../src/vision/matcher";
import type {
  MemeTemplate,
  Observation,
  Point3,
  RawFace,
  RawHand,
  RawObservation,
  SearchIndex,
  SignalKey,
  SignalMap,
  TemplateSignalSet,
} from "../src/types";

/**
 * Synthetic calibration/final split.
 *
 * This is NOT a human accuracy claim. It exists so threshold changes are
 * measured on cases that were not used while tuning the hand-zone separation.
 * Tuning groups and final groups use different synthetic landmarks.
 */

type ErrorKind =
  | "none"
  | "detector-missed-point"
  | "reference-missing"
  | "ranking-wrong"
  | "switch-timing-wrong";

interface Case {
  id: string;
  split: "tuning" | "final";
  /** Different people/source fixtures must not be mixed between splits. */
  group: string;
  observation: Observation;
  expected: string | null;
}

function faceAt(cx: number, cy = 0.45): RawFace {
  const w = 0.32;
  const h = 0.42;
  const points: Point3[] = [];
  for (let i = 0; i < 468; i++) {
    const a = (i / 468) * Math.PI * 2;
    points.push({ x: cx + Math.cos(a) * (w / 2), y: cy + Math.sin(a) * (h / 2), z: 0 });
  }
  const at = (i: number, x: number, y: number) => {
    points[i] = { x, y, z: 0 };
  };
  at(10, cx, cy - h * 0.5);
  at(152, cx, cy + h * 0.5);
  at(234, cx - w * 0.5, cy);
  at(454, cx + w * 0.5, cy);
  at(33, cx - w * 0.25, cy - h * 0.14);
  at(263, cx + w * 0.25, cy - h * 0.14);
  at(61, cx - w * 0.2, cy + h * 0.2);
  at(291, cx + w * 0.2, cy + h * 0.2);
  at(13, cx, cy + h * 0.22);
  at(14, cx, cy + h * 0.3);
  at(50, cx - w * 0.45, cy + h * 0.1);
  at(280, cx + w * 0.45, cy + h * 0.1);
  at(127, cx - w * 0.4, cy - h * 0.3);
  at(356, cx + w * 0.4, cy - h * 0.3);
  at(116, cx - w * 0.4, cy + h * 0.14);
  at(345, cx + w * 0.4, cy + h * 0.14);
  at(1, cx, cy);
  at(2, cx, cy + h * 0.04);
  at(4, cx + w * 0.06, cy + h * 0.05);
  at(5, cx - w * 0.06, cy + h * 0.05);
  at(6, cx + w * 0.04, cy + h * 0.08);
  at(175, cx - w * 0.15, cy + h * 0.38);
  at(199, cx + w * 0.15, cy + h * 0.38);
  at(9, cx, cy - h * 0.42);
  at(8, cx, cy - h * 0.46);
  return {
    points,
    blendshapes: {
      mouthSmileLeft: 0.8,
      mouthSmileRight: 0.8,
      jawOpen: 0.1,
      mouthPucker: 0.05,
      mouthFrownLeft: 0.02,
      mouthFrownRight: 0.02,
      browInnerUp: 0.2,
      browOuterUpLeft: 0.1,
      browOuterUpRight: 0.1,
      eyeBlinkLeft: 0.1,
      eyeBlinkRight: 0.1,
    },
  };
}

function handAt(x: number, y: number): RawHand {
  const points: Point3[] = Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
  points[0] = { x: x - 0.05, y: y + 0.2, z: 0 };
  points[5] = { x: x - 0.03, y: y + 0.15, z: 0 };
  points[9] = { x, y: y + 0.12, z: 0 };
  points[13] = { x: x + 0.03, y: y + 0.15, z: 0 };
  points[17] = { x: x + 0.05, y: y + 0.2, z: 0 };
  points[6] = { x, y: y + 0.1, z: 0 };
  points[8] = { x, y, z: 0 };
  points[10] = { x: x + 0.03, y: y + 0.08, z: 0 };
  points[12] = { x: x + 0.05, y: y + 0.02, z: 0 };
  return { points, score: 0.95 };
}

function observe(zone: { x: number; y: number } | null): Observation {
  const raw: RawObservation = {
    faces: [faceAt(0.5)],
    hands: zone ? [handAt(zone.x, zone.y)] : [],
    poses: [],
  };
  return extractObservation(raw, 1, 0);
}

function features(signals: SignalMap, required: SignalKey[] = []): TemplateSignalSet {
  const weights: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) weights[key] = SIGNALS[key]?.weight ?? 1;
  return { signals, weights, required, coverageMin: 0.5, similarityMin: 0.56, quality: 0.8 };
}

let seq = 0;
function template(id: string, signals: SignalMap, required: SignalKey[]): MemeTemplate {
  seq++;
  return {
    id,
    name: id,
    aliases: [],
    family: id,
    source: "curated-free",
    sourcePage: "https://example.test",
    image: { preview: `media/${seq}.webp`, thumb: `media/${seq}t.webp`, width: 800, height: 600, aspect: 1.33, sha256: "x" },
    attribution: {
      author: "Test",
      license: "CC0",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
      sourceUrl: "https://example.test",
      creditLine: "Test",
      checkedAt: "2026-12-03",
    },
    rightsBasis: "cc0",
    rightsStatus: "cleared",
    categories: ["head"],
    modes: ["find"],
    panels: [{ box: [0, 0, 1, 1], label: "panel", features: features(signals, required) }],
    tags: [],
    notes: "",
    featureModel: "test",
    referenceQuality: 0.8,
    reviewedBy: "agent",
    reviewNotes: "",
    manualAdjustments: [],
    sequenceMode: "none",
    personCount: 1,
  };
}

const catalog: SearchIndex = {
  schemaVersion: 1,
  featureModel: "test",
  generatedAt: new Date(0).toISOString(),
  weightsVersion: "test",
  counts: { templates: 5, cameraReady: 5, panels: 5, byCategory: {} },
  templates: [
    template("cheek", { smile: 0.8, handCheek: 0.9 }, ["handCheek"]),
    template("mouth", { smile: 0.8, handMouth: 0.9 }, ["handMouth"]),
    template("chin", { smile: 0.8, handChin: 0.9 }, ["handChin"]),
    template("ear", { smile: 0.8, handEar: 0.9 }, ["handEar"]),
    template("smile", { smile: 0.8 }, ["smile"]),
  ],
};

const finalCases: Case[] = [
  { id: "final-cheek", split: "final", group: "person-a/source-1", observation: observe({ x: 0.32, y: 0.5 }), expected: "cheek" },
  { id: "final-mouth", split: "final", group: "person-a/source-2", observation: observe({ x: 0.5, y: 0.56 }), expected: "mouth" },
  { id: "final-chin", split: "final", group: "person-b/source-1", observation: observe({ x: 0.45, y: 0.63 }), expected: "chin" },
  { id: "final-ear", split: "final", group: "person-b/source-2", observation: observe({ x: 0.34, y: 0.45 }), expected: "ear" },
  { id: "final-face-only", split: "final", group: "person-c/source-1", observation: observe(null), expected: "smile" },
];

function classify(c: Case): { actual: string | null; error: ErrorKind } {
  const results = searchCatalog(catalog, c.observation, 5);
  const actual = results[0]?.template.id ?? null;
  if (actual === c.expected) return { actual, error: "none" };
  const expectedTemplate = catalog.templates.find((t) => t.id === c.expected);
  if (c.expected && !expectedTemplate) return { actual, error: "reference-missing" };
  if (expectedTemplate) {
    const missingPoint = expectedTemplate.panels[0].features.required.some(
      (key) => c.observation.signals[key] === undefined || (c.observation.quality[key] ?? 0) < 0.28,
    );
    if (missingPoint) return { actual, error: "detector-missed-point" };
  }
  return { actual, error: "ranking-wrong" };
}

describe("synthetic split evaluation", () => {
  it("keeps tuning and final groups disjoint", () => {
    const tuning = new Set(["tuning-a", "tuning-b"]);
    expect(finalCases.every((c) => c.split === "final")).toBe(true);
    expect(finalCases.every((c) => !tuning.has(c.group))).toBe(true);
  });

  it("measures the current method on held-out close negatives", () => {
    const report = finalCases.map((c) => ({ id: c.id, group: c.group, expected: c.expected, ...classify(c) }));
    const correct = report.filter((r) => r.error === "none").length;
    expect(correct).toBe(finalCases.length);
    for (const row of report) expect(row.error).toBe("none");
  });

  it("classifies a missing detector point separately from a ranking error", () => {
    const noHand = observe(null);
    const c: Case = { id: "missing", split: "final", group: "person-d/source-1", observation: noHand, expected: "cheek" };
    expect(classify(c).error).toBe("detector-missed-point");

    const wrong = { ...c, observation: observe({ x: 0.32, y: 0.5 }), expected: "ear" };
    expect(classify(wrong).error).toBe("ranking-wrong");
  });
});
