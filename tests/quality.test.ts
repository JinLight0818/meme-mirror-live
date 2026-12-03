import { describe, expect, it } from "vitest";
import { assessFraming, extractObservation } from "../src/vision/features";
import { scoreTemplate } from "../src/vision/matcher";
import type {
  MemeTemplate,
  Observation,
  Point3,
  RawFace,
  RawHand,
  RawObservation,
  RawPose,
  SignalKey,
  SignalMap,
  TemplateSignalSet,
} from "../src/types";

function face(overrides: Record<number, Point3> = {}, cx = 0.5): RawFace {
  const points: Point3[] = [];
  for (let i = 0; i < 468; i++) {
    const a = (i / 468) * Math.PI * 2;
    points.push({ x: cx + Math.cos(a) * 0.2, y: 0.45 + Math.sin(a) * 0.25, z: 0 });
  }
  const defaults: Record<number, Point3> = {
    10: { x: cx, y: 0.2, z: 0 },
    152: { x: cx, y: 0.7, z: 0 },
    234: { x: cx - 0.2, y: 0.45, z: 0 },
    454: { x: cx + 0.2, y: 0.45, z: 0 },
    33: { x: cx - 0.1, y: 0.38, z: 0 },
    263: { x: cx + 0.1, y: 0.38, z: 0 },
    61: { x: cx - 0.08, y: 0.55, z: 0 },
    291: { x: cx + 0.08, y: 0.55, z: 0 },
    13: { x: cx, y: 0.56, z: 0 },
    14: { x: cx, y: 0.6, z: 0 },
    50: { x: cx - 0.18, y: 0.5, z: 0 },
    280: { x: cx + 0.18, y: 0.5, z: 0 },
    127: { x: cx - 0.16, y: 0.3, z: 0 },
    356: { x: cx + 0.16, y: 0.3, z: 0 },
    116: { x: cx - 0.15, y: 0.52, z: 0 },
    345: { x: cx + 0.15, y: 0.52, z: 0 },
    1: { x: cx, y: 0.45, z: 0 },
    2: { x: cx, y: 0.47, z: 0 },
    4: { x: cx + 0.03, y: 0.48, z: 0 },
    5: { x: cx - 0.03, y: 0.48, z: 0 },
    6: { x: cx + 0.02, y: 0.5, z: 0 },
    175: { x: cx - 0.05, y: 0.63, z: 0 },
    199: { x: cx + 0.05, y: 0.63, z: 0 },
    9: { x: cx, y: 0.24, z: 0 },
    8: { x: cx, y: 0.22, z: 0 },
  };
  for (const [i, p] of Object.entries({ ...defaults, ...overrides })) points[Number(i)] = p;
  return {
    points,
    blendshapes: {
      mouthSmileLeft: 0.8,
      mouthSmileRight: 0.8,
      jawOpen: 0.2,
      eyeBlinkLeft: 0.1,
      eyeBlinkRight: 0.1,
      browInnerUp: 0.3,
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

function standingPose(): RawPose {
  const points: Point3[] = Array.from({ length: 33 }, (_, i) => ({
    x: 0.5,
    y: 0.3 + i * 0.01,
    z: 0,
    visibility: 0.9,
  }));
  points[11] = { x: 0.35, y: 0.4, z: 0, visibility: 0.95 };
  points[12] = { x: 0.65, y: 0.4, z: 0, visibility: 0.95 };
  points[23] = { x: 0.42, y: 0.65, z: 0, visibility: 0.9 };
  points[24] = { x: 0.58, y: 0.65, z: 0, visibility: 0.9 };
  points[25] = { x: 0.42, y: 0.8, z: 0, visibility: 0.9 };
  points[26] = { x: 0.58, y: 0.8, z: 0, visibility: 0.9 };
  points[27] = { x: 0.42, y: 0.9, z: 0, visibility: 0.9 };
  points[28] = { x: 0.58, y: 0.9, z: 0, visibility: 0.9 };
  return { points };
}

function seatedPose(): RawPose {
  const points: Point3[] = Array.from({ length: 33 }, (_, i) => ({
    x: 0.5,
    y: 0.35 + i * 0.005,
    z: 0,
    visibility: 0.9,
  }));
  points[11] = { x: 0.35, y: 0.35, z: 0, visibility: 0.95 };
  points[12] = { x: 0.65, y: 0.35, z: 0, visibility: 0.95 };
  points[23] = { x: 0.4, y: 0.6, z: 0, visibility: 0.9 };
  points[24] = { x: 0.6, y: 0.6, z: 0, visibility: 0.9 };
  // Thighs roughly horizontal; a desk hides the ankles.
  points[25] = { x: 0.22, y: 0.63, z: 0, visibility: 0.9 };
  points[26] = { x: 0.78, y: 0.63, z: 0, visibility: 0.9 };
  points[27] = { x: 0.22, y: 0.99, z: 0, visibility: 0.05 };
  points[28] = { x: 0.78, y: 0.99, z: 0, visibility: 0.05 };
  return { points };
}

function raw(pose: RawPose, hand?: RawHand): RawObservation {
  return { faces: [face()], hands: hand ? [hand] : [], poses: [pose] };
}

function template(signals: SignalMap, required: SignalKey[] = []): MemeTemplate {
  const weights: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) weights[key] = 1;
  const features: TemplateSignalSet = {
    signals,
    weights,
    required,
    coverageMin: 0.5,
    similarityMin: 0.56,
    quality: 0.8,
  };
  return {
    id: "quality-test",
    name: "quality",
    aliases: [],
    family: "quality",
    source: "curated-free",
    sourcePage: "https://example.test",
    image: { preview: "x", thumb: "x", width: 1, height: 1, aspect: 1, sha256: "x" },
    attribution: {
      author: "t",
      license: "CC0",
      licenseUrl: "https://example.test",
      sourceUrl: "https://example.test",
      creditLine: "t",
      checkedAt: "2026-12-03",
    },
    rightsBasis: "cc0",
    rightsStatus: "cleared",
    categories: ["head"],
    modes: ["find"],
    panels: [{ box: [0, 0, 1, 1], label: "p", features }],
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

function scaleRaw(rawObs: RawObservation, factor: number): RawObservation {
  const scale = (p: Point3): Point3 => ({
    x: 0.5 + (p.x - 0.5) * factor,
    y: 0.5 + (p.y - 0.5) * factor,
    z: p.z * factor,
    visibility: p.visibility,
  });
  return {
    faces: rawObs.faces.map((f) => ({
      blendshapes: { ...f.blendshapes },
      points: f.points.map(scale),
    })),
    hands: rawObs.hands.map((h) => ({
      score: h.score,
      handedness: h.handedness,
      points: h.points.map(scale),
    })),
    poses: rawObs.poses.map((p) => ({ points: p.points.map(scale) })),
  };
}

function qualityOf(signals: SignalMap): Observation["quality"] {
  const out: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) out[key] = 0.95;
  return out;
}

describe("framing quality", () => {
  it("marks a seated/desk framing as not applicable for missing lower-body signals", () => {
    const obs = extractObservation(raw(seatedPose()), 1, 0);
    const framing = assessFraming(obs);
    expect(framing.legState).toBe("partial");
    expect(framing.posture).toBe("seated");
    expect(framing.lowerBodyNotApplicable).toBe(true);
    expect(framing.diagnostics.kneeDrop).toBeLessThan(0.4);
  });

  it("distinguishes a standing full-body frame", () => {
    const obs = extractObservation(raw(standingPose()), 1, 0);
    const framing = assessFraming(obs);
    expect(framing.legState).toBe("full");
    expect(framing.posture).toBe("standing");
    expect(framing.lowerBodyNotApplicable).toBe(false);
    expect(obs.signals.fullBody).toBeGreaterThan(0.5);
  });

  it("does not treat a seated user's missing legs as a wrong answer", () => {
    const obs = extractObservation(raw(seatedPose()), 1, 0);
    expect(assessFraming(obs).posture).toBe("seated");
    const withLegs = scoreTemplate(template({ smile: 0.8, legVisible: 1 }, ["smile"]), obs);
    const withoutLegs = scoreTemplate(template({ smile: 0.8 }, ["smile"]), obs);
    expect(withLegs.eligible).toBe(true);
    expect(withLegs.best.coverage).toBe(1);
    expect(withLegs.best.score).toBeCloseTo(withoutLegs.best.score, 6);
    expect(withLegs.best.missingRequired).toEqual([]);
  });

  it("still rejects a required full-body/leg signal that is not visible", () => {
    const obs = extractObservation(raw(seatedPose()), 1, 0);
    const full = scoreTemplate(template({ fullBody: 1 }, ["fullBody"]), obs);
    expect(full.eligible).toBe(false);
    expect(full.best.missingRequired).toContain("fullBody");
    expect(full.best.score).toBe(0);
    expect(full.best.similarity).toBe(0);
  });
});

describe("required hand evidence", () => {
  it("never strongly matches a hand meme when the hand is invisible", () => {
    const obs = extractObservation(raw(standingPose()), 1, 0);
    expect(obs.signals.handMouth).toBeUndefined();
    const scored = scoreTemplate(template({ smile: 0.8, handMouth: 0.9 }, ["handMouth"]), obs);
    expect(scored.eligible).toBe(false);
    expect(scored.best.missingRequired).toContain("handMouth");
    expect(scored.best.score).toBeLessThan(40);
  });
});

describe("hand-face zones", () => {
  const targets: { key: SignalKey; x: number; y: number }[] = [
    { key: "handCheek", x: 0.32, y: 0.5 },
    { key: "handMouth", x: 0.5, y: 0.56 },
    { key: "handChin", x: 0.5, y: 0.7 },
    { key: "handEar", x: 0.3, y: 0.45 },
    { key: "handForehead", x: 0.5, y: 0.2 },
    { key: "handNose", x: 0.5, y: 0.45 },
  ];

  for (const target of targets) {
    it(`selects ${target.key} for a hand at that face zone`, () => {
      const obs = extractObservation(raw(standingPose(), handAt(target.x, target.y)), 1, 0);
      const key = target.key;
      expect(obs.signals[key]).toBeGreaterThan(0.4);
      const zoneKeys: SignalKey[] = [
        "handCheek",
        "handMouth",
        "handChin",
        "handEar",
        "handForehead",
        "handNose",
      ];
      const strongest = zoneKeys
        .map((zone) => ({ zone, value: obs.signals[zone] ?? 0 }))
        .sort((a, b) => b.value - a.value)[0];
      expect(strongest.zone).toBe(key);
    });
  }

  it("does not invent a zone for a hand far from the face", () => {
    const obs = extractObservation(raw(standingPose(), handAt(0.92, 0.9)), 1, 0);
    expect(obs.signals.handCheek).toBeUndefined();
    expect(obs.signals.handMouth).toBeUndefined();
    expect(obs.signals.handNose).toBeUndefined();
  });
});

describe("mirror and distance handling", () => {
  it("tries mirrored directional pose signals and reports the mirror", () => {
    const features: TemplateSignalSet = {
      signals: { lean: -0.5, shoulderTilt: -0.4 },
      weights: { lean: 1, shoulderTilt: 1 },
      required: ["lean", "shoulderTilt"],
      coverageMin: 0.5,
      similarityMin: 0.56,
      quality: 0.5,
    };
    const obs: Observation = {
      capturedAt: 0,
      aspect: 1,
      faceCount: 0,
      facePresent: false,
      faceQuality: 0,
      faceBox: null,
      bodyVisible: true,
      handsInFrame: 0,
      signals: { lean: 0.5, shoulderTilt: 0.4 },
      quality: qualityOf({ lean: 0.95, shoulderTilt: 0.95 }),
      raw: { faces: [], hands: [], poses: [] },
      notes: [],
    };
    const t = template({ lean: -0.5, shoulderTilt: -0.4 }, ["lean", "shoulderTilt"]);
    t.panels[0].features = features;
    const scored = scoreTemplate(t, obs);
    expect(scored.eligible).toBe(true);
    expect(scored.best.mirrored).toBe(true);
  });

  it("keeps normalized pose and hand-face signals under uniform distance changes", () => {
    const baseRaw = raw(standingPose(), handAt(0.32, 0.5));
    const near = extractObservation(scaleRaw(baseRaw, 1.2), 1, 0);
    const far = extractObservation(scaleRaw(baseRaw, 0.8), 1, 0);

    for (const key of ["smile", "headTilt", "handCheek", "armRaise", "legVisible", "lean", "shoulderTilt"] as SignalKey[]) {
      if (near.signals[key] === undefined || far.signals[key] === undefined) continue;
      expect(near.signals[key]).toBeCloseTo(far.signals[key] as number, 5);
    }

    const reference = template(
      { smile: near.signals.smile ?? 0.8, handCheek: near.signals.handCheek ?? 0.8, armRaise: near.signals.armRaise ?? 0.5 },
      ["smile"],
    );
    const nearScore = scoreTemplate(reference, near);
    const farScore = scoreTemplate(reference, far);
    expect(nearScore.best.similarity).toBeCloseTo(farScore.best.similarity, 5);
  });
});
