import { describe, expect, it } from "vitest";
import {
  compactCandidate,
  hydrateCandidates,
  toMatchObservation,
  toObservation,
  type WorkerCandidate,
} from "../src/vision/worker-protocol";
import type { MemeTemplate, Observation, SearchIndex, SearchResult } from "../src/types";

const template = {
  id: "mm-test",
  name: "Test meme",
  aliases: [],
  family: "test",
  source: "curated-free",
  sourcePage: "https://example.test",
  image: { preview: "media/test.webp", thumb: "media/test-thumb.webp", width: 640, height: 480, aspect: 1.33, sha256: "x" },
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
  panels: [],
  tags: [],
  notes: "",
  featureModel: "test",
  referenceQuality: 0.8,
  reviewedBy: "agent",
  reviewNotes: "",
  manualAdjustments: [],
  sequenceMode: "none",
} as unknown as MemeTemplate;

const index: SearchIndex = {
  schemaVersion: 1,
  featureModel: "test",
  generatedAt: new Date(0).toISOString(),
  weightsVersion: "test",
  counts: { templates: 1, cameraReady: 1, panels: 0, byCategory: {} },
  templates: [template],
};

const observation: Observation = {
  capturedAt: 1234,
  aspect: 1.33,
  faceCount: 1,
  facePresent: true,
  faceQuality: 0.9,
  faceBox: { x: 0.2, y: 0.2, w: 0.4, h: 0.5 },
  bodyVisible: true,
  handsInFrame: 1,
  signals: { smile: 0.8, handCheek: 0.7 },
  quality: { smile: 0.9, handCheek: 0.8 },
  raw: { faces: [{ points: [{ x: 0, y: 0, z: 0 }], blendshapes: {} }], hands: [], poses: [] },
  notes: ["synthetic"],
};

describe("worker wire protocol", () => {
  it("does not send raw landmarks across the worker boundary", () => {
    const match = toMatchObservation(observation);
    expect("raw" in match).toBe(false);
    expect(match.signals.smile).toBe(0.8);
    const restored = toObservation(match);
    expect(restored.raw.faces).toHaveLength(0);
    expect(restored.capturedAt).toBe(1234);
  });

  it("compacts and rehydrates against the catalog index", () => {
    const result = {
      template,
      panelIndex: 0,
      score: 74,
      similarity: 0.81,
      coverage: 0.9,
      quality: 0.88,
      missingRequired: [],
      topSignals: [{ key: "smile", contribution: 1, similarity: 0.9 }],
      mirrored: false,
      reason: "Яагаад таарсан: инээмсэглэл.",
    } satisfies SearchResult;
    const compact: WorkerCandidate = compactCandidate(result);
    expect(compact.templateId).toBe("mm-test");
    expect("template" in compact).toBe(false);
    const hydrated = hydrateCandidates(index, [compact]);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0].template).toBe(template);
    expect(hydrated[0].score).toBe(74);
  });

  it("drops stale candidate IDs instead of inventing templates", () => {
    const compact = compactCandidate({
      template,
      panelIndex: 0,
      score: 1,
      similarity: 0,
      coverage: 0,
      quality: 0,
      missingRequired: [],
      topSignals: [],
      mirrored: false,
      reason: "",
    });
    expect(hydrateCandidates(index, [{ ...compact, templateId: "removed" }])).toEqual([]);
  });
});
