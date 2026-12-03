import { describe, expect, it, vi } from "vitest";
import { SearchOrchestrator } from "../src/vision/search-orchestrator";
import type { MemeTemplate, Observation, SearchIndex, SearchResult } from "../src/types";

const template = {
  id: "t",
  name: "T",
  aliases: [],
  family: "t",
  source: "curated-free",
  sourcePage: "https://example.test",
  image: { preview: "m/t.webp", thumb: "m/t-thumb.webp", width: 640, height: 480, aspect: 1.33, sha256: "x" },
  attribution: { author: "A", license: "CC0", licenseUrl: "", sourceUrl: "https://example.test", creditLine: "A", checkedAt: "2026-12-03" },
  rightsBasis: "cc0",
  rightsStatus: "cleared",
  categories: ["head"],
  modes: ["find"],
  panels: [
    {
      box: [0, 0, 1, 1],
      label: "p",
      features: { signals: { smile: 0.8 }, weights: { smile: 1 }, required: ["smile"], coverageMin: 0.5, similarityMin: 0.5, quality: 0.8 },
    },
  ],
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
  weightsVersion: "1",
  counts: { templates: 1, cameraReady: 1, panels: 1, byCategory: { head: 1 } },
  templates: [template],
};
function obs(smile: number): Observation {
  return {
    capturedAt: 1,
    aspect: 1,
    faceCount: 1,
    facePresent: true,
    faceQuality: 0.9,
    faceBox: { x: 0.2, y: 0.2, w: 0.4, h: 0.5 },
    bodyVisible: true,
    handsInFrame: 0,
    signals: { smile },
    quality: { smile: 0.9 },
    raw: { faces: [], hands: [], poses: [] },
    notes: [],
  };
}
describe("search orchestrator", () => {
  it("falls back to synchronous search while the worker is not ready", () => {
    const onResults = vi.fn<(r: SearchResult[], o: Observation, at: number) => void>();
    const o = new SearchOrchestrator({ index, useWorker: false, onResults });
    o.push(obs(0.8), 10);
    expect(onResults).toHaveBeenCalledTimes(1);
    expect(onResults.mock.calls[0][0][0].template.id).toBe("t");
    expect(o.stats.mode).toBe("sync");
    o.destroy();
  });

  it("does not deliver after destroy", () => {
    const onResults = vi.fn<(r: SearchResult[], o: Observation, at: number) => void>();
    const o = new SearchOrchestrator({ index, useWorker: false, onResults });
    o.destroy();
    o.push(obs(0.8), 10);
    expect(onResults).not.toHaveBeenCalled();
  });
});
