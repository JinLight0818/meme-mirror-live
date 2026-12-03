import { describe, expect, it } from "vitest";
import { searchCatalog, scoreTemplate, explainMatch, mimicAdvice } from "../src/vision/matcher";
import type {
  MemeTemplate,
  Observation,
  SearchIndex,
  SignalKey,
  SignalMap,
  TemplateSignalSet,
} from "../src/types";

function observation(signals: SignalMap): Observation {
  const quality: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) quality[key] = 0.95;
  return {
    capturedAt: 0,
    aspect: 1,
    faceCount: 1,
    facePresent: true,
    faceQuality: 0.9,
    faceBox: { x: 0.3, y: 0.2, w: 0.4, h: 0.5 },
    bodyVisible: true,
    handsInFrame: signals.handCheek !== undefined ? 1 : 0,
    signals,
    quality,
    raw: { faces: [], hands: [], poses: [] },
    notes: [],
  };
}

function features(signals: SignalMap, required: SignalKey[] = []): TemplateSignalSet {
  const weights: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) weights[key] = 1;
  return { signals, weights, required, coverageMin: 0.5, similarityMin: 0.56, quality: 0.8 };
}

let seq = 0;
function template(name: string, signals: SignalMap, opts: { required?: SignalKey[]; family?: string } = {}): MemeTemplate {
  seq++;
  return {
    id: `mm_test_${seq}`,
    name,
    aliases: [],
    family: opts.family ?? name.toLowerCase(),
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
    modes: ["find", "mimic"],
    panels: [{ box: [0, 0, 1, 1], label: "panel", features: features(signals, opts.required) }],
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
    schemaVersion: 2,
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

describe("evidence-aware matching", () => {
  it("does not let a visible smile alone win a template that requires a hand", () => {
    const handMeme = template("Hand on cheek", { smile: 0.8, handCheek: 0.9 }, { required: ["handCheek"] });
    const smileMeme = template("Smile", { smile: 0.8 }, { required: ["smile"] });
    const obs = observation({ smile: 0.82, mouthOpen: 0.1, eyeOpen: 0.9 });
    const handScore = scoreTemplate(handMeme, obs);
    expect(handScore.eligible).toBe(false);
    expect(handScore.best.missingRequired).toContain("handCheek");
    expect(handScore.best.coverage).toBeLessThan(0.8);
    const results = searchCatalog(index([handMeme, smileMeme]), obs, 3);
    expect(results.map((r) => r.template.name)).toEqual(["Smile"]);
  });

  it("passes the gate only when similarity, coverage and quality are sufficient", () => {
    const t = template("Smile", { smile: 0.8 }, { required: ["smile"] });
    const good = scoreTemplate(t, observation({ smile: 0.8 }));
    expect(good.eligible).toBe(true);
    expect(good.best.score).toBeGreaterThan(60);
    const bad = scoreTemplate(t, observation({ smile: 0.1 }));
    expect(bad.eligible).toBe(false);
  });

  it("matches a mirrored head tilt without claiming mirror-as-identity", () => {
    const t = template("Tilted", { smile: 0.6, headTilt: 0.5 }, { required: ["headTilt"] });
    const obs = observation({ smile: 0.6, headTilt: -0.5 });
    const scored = scoreTemplate(t, obs);
    expect(scored.eligible).toBe(true);
    expect(scored.best.mirrored).toBe(true);
  });

  it("never returns three variants from the same family", () => {
    const a1 = template("Drake A", { smile: 0.5 }, { family: "drake" });
    const a2 = template("Drake B", { smile: 0.5 }, { family: "drake" });
    const a3 = template("Drake C", { smile: 0.5 }, { family: "drake" });
    const b = template("Other", { smile: 0.5 });
    const c = template("Third", { smile: 0.5 });
    const results = searchCatalog(index([a1, a2, a3, b, c]), observation({ smile: 0.5 }), 3);
    expect(results).toHaveLength(3);
    expect(new Set(results.map((r) => r.template.family)).size).toBe(3);
  });

  it("returns nothing when nobody is in frame", () => {
    const t = template("Smile", { smile: 0.8 });
    const obs = observation({ smile: 0.8 });
    obs.facePresent = false;
    obs.bodyVisible = false;
    expect(searchCatalog(index([t]), obs, 3)).toEqual([]);
  });

  it("reports a Mongolian similarity reason, not a probability", () => {
    const t = template("Smile", { smile: 0.8 });
    const result = searchCatalog(index([t]), observation({ smile: 0.8 }), 1)[0];
    expect(result.reason).toContain("Яагаад таарсан");
    expect(result.reason).not.toContain("%");
    expect(result.score).toBeGreaterThan(0);
    expect(explainMatch(scoreTemplate(t, observation({ smile: 0.8 })).best)).toContain("инээмсэглэл");
  });

  it("does not strongly match a full-body meme when the legs are not visible", () => {
    const full = template("Full body", { torsoAngle: 0.8, fullBody: 1 }, { required: ["torsoAngle", "fullBody"] });
    const obs = observation({ torsoAngle: 0.1 });
    obs.bodyVisible = false;
    const scored = scoreTemplate(full, obs);
    expect(scored.eligible).toBe(false);
    expect(scored.best.missingRequired).toContain("fullBody");
    expect(scored.best.coverage).toBeLessThan(0.7);
  });

  it("gives non-identity advice when a required hand is not visible", () => {
    const t = template("Hand on cheek", { smile: 0.6, handCheek: 0.8 }, { required: ["handCheek"] });
    const advice = mimicAdvice(t, observation({ smile: 0.6 }));
    expect(advice.toLowerCase()).toContain("гараа");
  });

  it("searches both panels of one template but returns/counts it once", () => {
    const drake = template("Drake", { smile: 0.4 }, { family: "drake" });
    drake.panels = [
      { box: [0, 0, 1, 0.5], label: "left", referenceId: "left", features: features({ smile: 0.8 }, ["smile"]) },
      { box: [0, 0.5, 1, 0.5], label: "right", referenceId: "right", features: features({ handCheek: 0.9 }, ["handCheek"]) },
    ];
    const idx = index([drake]);
    idx.counts.panels = 2;
    expect(idx.counts.templates).toBe(1);
    expect(searchCatalog(idx, observation({ handCheek: 0.9 }), 3)).toHaveLength(1);
    expect(searchCatalog(idx, observation({ smile: 0.8 }), 3)).toHaveLength(1);
    expect(scoreTemplate(drake, observation({ handCheek: 0.9 })).best.panelIndex).toBe(1);
  });

  it("ranks four close hand zones by the actual zone, not by a shared smile", () => {
    const zones: SignalKey[] = ["handCheek", "handMouth", "handChin", "handEar"];
    const templates = zones.map((zone) => template(zone, { smile: 0.8, [zone]: 0.9 }, { required: [zone] }));
    const results = searchCatalog(index(templates), observation({ smile: 0.8, handCheek: 0.9 }), 4);
    expect(results.map((r) => r.template.name)).toEqual(["handCheek"]);
  });

  it("keeps a face-only template normal when only the face is visible", () => {
    const face = template("Face only", { smile: 0.8, eyeOpen: 0.9 }, { required: ["smile"] });
    const obs = observation({ smile: 0.8, eyeOpen: 0.9 });
    obs.handsInFrame = 0;
    const scored = scoreTemplate(face, obs);
    expect(scored.eligible).toBe(true);
    expect(scored.best.missingRequired).toEqual([]);
    expect(scored.best.score).toBeGreaterThan(60);
  });

  it("only names a hand direction when that hand is reliable and visibly wrong", () => {
    const chin = template("Chin", { smile: 0.4, handChin: 0.9 }, { required: ["handChin"] });
    const visibleWrong = observation({ smile: 0.4, handCheek: 0.95, handChin: 0.3 });
    visibleWrong.handLabels = ["Right"];
    const advice = mimicAdvice(chin, visibleWrong);
    expect(advice).toContain("Баруун гараа");
    expect(advice).toContain("эрүү");

    const unreliable = observation({ smile: 0.4, handCheek: 0.95 });
    unreliable.quality.handCheek = 0.1;
    const fallback = mimicAdvice(chin, unreliable);
    expect(fallback).not.toContain("Баруун гараа");
    expect(fallback.toLowerCase()).toContain("гараа");
  });

  it("builds the why line and advice from real missing/different evidence", () => {
    const t = template("Open mouth", { smile: 0.8, mouthOpen: 0.8 }, { required: ["smile"] });
    const scored = scoreTemplate(t, observation({ smile: 0.8, mouthOpen: 0.2 }));
    const why = explainMatch(scored.best);
    expect(why).toContain("Яагаад таарсан: инээмсэглэл");
    expect(why).toContain("Зөрүү");
    expect(why).toContain("ам нээлттэй");
    const advice = mimicAdvice(t, observation({ smile: 0.8, mouthOpen: 0.2 }));
    expect(advice).toContain("Амаа");
    expect(advice.match(/[.!?]/g)?.length ?? 0).toBeGreaterThan(0);
  });
});
