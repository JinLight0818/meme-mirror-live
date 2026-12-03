import { describe, expect, it } from "vitest";
import {
  captureProgress,
  countdownAnnouncement,
  countdownNumber,
  exportFileName,
  formatBytes,
  isWebmMime,
  modelStagePercent,
  pickWebmMime,
} from "../src/ui/game-utils";
import { pickNonRepeatingMimic } from "../src/ui/mimic-selection";
import { orderedStepViewModel } from "../src/ui/ordered-steps";
import type { CameraCategory, MemeTemplate, SearchIndex } from "../src/types";

function template(id: string, categories: CameraCategory[]): MemeTemplate {
  return {
    id,
    name: id,
    aliases: [],
    family: `family-${id}`,
    source: "curated-free",
    sourcePage: "https://example.test",
    image: { preview: `media/${id}.webp`, thumb: `media/${id}t.webp`, width: 800, height: 600, aspect: 1.33, sha256: "x" },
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
    categories,
    modes: ["find", "mimic"],
    panels: [
      {
        box: [0, 0, 1, 1],
        label: "panel",
        features: {
          signals: { smile: 0.5 },
          weights: { smile: 1 },
          required: ["smile"],
          coverageMin: 0.5,
          similarityMin: 0.56,
          quality: 0.8,
        },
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
  };
}

function index(templates: MemeTemplate[]): SearchIndex {
  return {
    schemaVersion: 1,
    featureModel: "test",
    generatedAt: new Date(0).toISOString(),
    weightsVersion: "test",
    counts: {
      templates: templates.length,
      cameraReady: templates.length,
      panels: templates.reduce((n, t) => n + t.panels.length, 0),
      byCategory: {},
    },
    templates,
  };
}

describe("WebM export helpers", () => {
  it("prefers VP9 but falls back to VP8 and plain WebM", () => {
    expect(pickWebmMime((mime) => mime.includes("vp9"))).toBe("video/webm;codecs=vp9");
    expect(pickWebmMime((mime) => mime.includes("vp8"))).toBe("video/webm;codecs=vp8");
    expect(pickWebmMime((mime) => mime === "video/webm")).toBe("video/webm");
    expect(pickWebmMime(() => false)).toBeNull();
  });

  it("rejects MP4 renamed to WebM", () => {
    expect(isWebmMime("video/webm")).toBe(true);
    expect(isWebmMime("video/webm;codecs=vp9")).toBe(true);
    expect(isWebmMime("video/mp4")).toBe(false);
    expect(isWebmMime("application/octet-stream")).toBe(false);
  });

  it("uses the real extension and a safe local filename", () => {
    expect(exportFileName("merkel-raute", "webm")).toBe("meme-mirror-merkel-raute.webm");
    expect(exportFileName("merkel-raute", "gif")).toBe("meme-mirror-merkel-raute.gif");
    expect(exportFileName("Meme / ../x", "png")).toBe("meme-mirror-meme-x.png");
    expect(exportFileName("", "png")).toBe("meme-mirror-meme.png");
  });
});

describe("capture and model status helpers", () => {
  it("reports broad model-loading progress in order", () => {
    const stages = ["wasm", "face", "pose", "hand", "ready"];
    const values = stages.map((s) => modelStagePercent(s));
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(values[0]).toBeGreaterThan(0);
    expect(values.at(-1)).toBe(100);
  });

  it("keeps countdown and capture numbers stable", () => {
    expect(countdownNumber("countdown", 3000)).toBe("3");
    expect(countdownNumber("countdown", 1)).toBe("1");
    expect(countdownNumber("capture", 5000)).toBe("5.0");
    expect(countdownNumber("capture", 0)).toBe("0.0");
    expect(captureProgress(5000, 5000)).toBe(0);
    expect(captureProgress(2500, 5000)).toBe(0.5);
  });

  it("announces whole seconds, not every animation frame", () => {
    expect(countdownAnnouncement("countdown", 2999)).toContain("3 секунд");
    expect(countdownAnnouncement("capture", 4999)).toContain("5 секунд");
    expect(countdownAnnouncement("capture", 0)).toContain("дууслаа");
    expect(formatBytes(1536)).toBe("2 KB");
  });
});

describe("non-repeating mimic selection", () => {
  it("does not show the same target twice while a fresh one exists", () => {
    const idx = index([template("a", ["head"]), template("b", ["head"]), template("c", ["head"]), template("d", ["head"])]);
    let recent: string[] = [];
    let previous = "";
    for (let i = 0; i < 12; i++) {
      const pick = pickNonRepeatingMimic(idx, recent, "head", () => 0);
      expect(pick).not.toBeNull();
      recent = pick!.recentIds;
      expect(pick!.target.id).not.toBe(previous);
      previous = pick!.target.id;
    }
  });

  it("respects the full-body framing pool", () => {
    const idx = index([template("head", ["head"]), template("full", ["full_body"])]);
    const pick = pickNonRepeatingMimic(idx, [], "full", () => 0);
    expect(pick?.target.id).toBe("full");
  });
});

describe("ordered two-step presentation contract", () => {
  it("does not opt a single-panel meme into sequence UI", () => {
    expect(
      orderedStepViewModel({ totalSteps: 1, completedSteps: 0, expectedPanelIndex: 0, holdProgress: 0, completed: false }),
    ).toBeNull();
    expect(orderedStepViewModel(null)).toBeNull();
  });

  it("shows the real step and hold progress supplied by the recognizer", () => {
    const view = orderedStepViewModel(
      {
        totalSteps: 2,
        completedSteps: 1,
        expectedPanelIndex: 1,
        holdProgress: 0.5,
        completed: false,
        phase: "holding",
      },
      ["Эхний байрлал", "Хоёр дахь байрлал"],
    );
    expect(view).toMatchObject({ label: "Алхам 2/2", percent: 75, completed: false });
    expect(view?.detail).toContain("Хоёр дахь байрлал");
  });

  it("only marks completion when the recognizer says so", () => {
    const view = orderedStepViewModel({
      totalSteps: 2,
      completedSteps: 2,
      expectedPanelIndex: null,
      holdProgress: 1,
      completed: true,
      phase: "completed",
    });
    expect(view?.label).toBe("2/2 алхам бэлэн");
    expect(view?.percent).toBe(100);
  });
});
