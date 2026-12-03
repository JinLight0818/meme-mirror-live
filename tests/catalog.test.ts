import { describe, expect, it } from "vitest";
import { CatalogError, resolveTemplateId, templateById, validateIndex } from "../src/catalog";
import { FEATURE_MODEL } from "../src/vision/features";
import type { SearchIndex } from "../src/types";

function template(id: string, preview = `media/${id}.webp`) {
  return {
    id,
    name: id,
    aliases: [],
    family: id,
    source: "curated-free",
    sourcePage: "https://example.test",
    image: { preview, thumb: preview, width: 640, height: 480, aspect: 1.33, sha256: "abc" },
    attribution: {
      author: "A",
      license: "CC0",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
      sourceUrl: "https://example.test",
      creditLine: "A",
      checkedAt: "2026-12-03",
    },
    rightsBasis: "cc0",
    rightsStatus: "cleared",
    categories: ["head"],
    modes: ["find", "mimic"],
    panels: [
      {
        box: [0, 0, 1, 1] as [number, number, number, number],
        label: "p",
        features: { signals: { smile: 0.5 }, weights: { smile: 1 }, required: ["smile"], coverageMin: 0.5, similarityMin: 0.5, quality: 0.8 },
      },
    ],
    tags: [],
    notes: "",
    featureModel: FEATURE_MODEL,
    referenceQuality: 0.8,
    reviewedBy: "agent",
    reviewNotes: "",
    manualAdjustments: [],
    sequenceMode: "none",
  };
}

function index(templates = [template("a")]): SearchIndex {
  return {
    schemaVersion: 2,
    featureModel: FEATURE_MODEL,
    generatedAt: new Date(0).toISOString(),
    weightsVersion: "1",
    counts: { templates: templates.length, cameraReady: templates.length, panels: templates.length, byCategory: {} },
    templates: templates as unknown as SearchIndex["templates"],
  };
}

describe("catalog diagnostics", () => {
  it("accepts a consistent index", () => {
    expect(validateIndex(index(), "test").templates).toHaveLength(1);
  });

  it("rejects duplicate stable IDs", () => {
    const idx = index([template("a"), template("a")]);
    expect(() => validateIndex(idx, "test")).toThrow(/давхардсан ID/);
  });

  it("rejects reusing one preview for two templates", () => {
    const idx = index([template("a", "media/x.webp"), template("b", "media/x.webp")]);
    expect(() => validateIndex(idx, "test")).toThrow(/ижил preview/);
  });

  it("rejects a feature-model mismatch and explains both versions", () => {
    const idx = index();
    idx.featureModel = "old/model";
    try {
      validateIndex(idx, "https://example.test/data/index.json");
      throw new Error("should have failed");
    } catch (e) {
      expect(e).toBeInstanceOf(CatalogError);
      const err = e as CatalogError;
      expect(err.detail).toContain("old/model");
      expect(err.detail).toContain(FEATURE_MODEL);
      expect(err.url).toContain("index.json");
    }
  });

  it("rejects rights-uncleared rows", () => {
    const idx = index();
    idx.templates[0].rightsStatus = "review-needed";
    expect(() => validateIndex(idx, "test")).toThrow(/эрх/);
  });

  it("rejects a wrong reported count", () => {
    const idx = index();
    idx.counts.templates = 2;
    expect(() => validateIndex(idx, "test")).toThrow(/таарахгүй/);
  });

  it("accepts multiple references/panels as one template and resolves an old ID", () => {
    const t = template("drake") as any;
    t.formerIds = ["drake-old"];
    t.references = [
      {
        id: "left",
        label: "left panel",
        role: "panel",
        image: { ...t.image, preview: "media/drake-left.webp", thumb: "media/drake-left-thumb.webp" },
        attribution: t.attribution,
        panels: [0],
      },
      {
        id: "right",
        label: "right panel",
        role: "panel",
        image: { ...t.image, preview: "media/drake-right.webp", thumb: "media/drake-right-thumb.webp" },
        attribution: t.attribution,
        panels: [1],
      },
    ];
    t.panels = [
      { ...t.panels[0], referenceId: "left" },
      { ...t.panels[0], referenceId: "right" },
    ];
    const idx = index([t]);
    idx.counts.panels = 2;
    idx.counts.references = 2;
    expect(validateIndex(idx, "test").templates).toHaveLength(1);
    expect(templateById(idx, "drake-old")?.id).toBe("drake");
    expect(resolveTemplateId(idx, "missing")).toBeUndefined();
  });

  it("rejects a panel that points at an unknown reference", () => {
    const t = template("a") as any;
    t.panels[0].referenceId = "missing";
    expect(() => validateIndex(index([t]), "test")).toThrow(/байхгүй лавлах/);
  });

  it("rejects a historical ID claimed by two templates", () => {
    const a = template("a") as any;
    const b = template("b") as any;
    a.formerIds = ["old"];
    b.formerIds = ["old"];
    expect(() => validateIndex(index([a, b]), "test")).toThrow(/Хуучин ID/);
  });
});
