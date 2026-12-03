import { describe, expect, it } from "vitest";
import {
  describePersonRelations,
  matchPeopleTemplate,
  searchPeopleCatalog,
  scoreTemplate,
} from "../src/vision/matcher";
import { extractObservation } from "../src/vision/features";
import { PersonTracker } from "../src/vision/stabilizer";
import type {
  MemeTemplate,
  Observation,
  PersonObservation,
  Point3,
  RawFace,
  RawHand,
  RawObservation,
  SignalKey,
  SignalMap,
  TemplateSignalSet,
} from "../src/types";

function faceAt(cx: number, cy: number, w = 0.28, h = 0.36, overrides: Record<number, Point3> = {}): RawFace {
  const points: Point3[] = [];
  for (let i = 0; i < 468; i++) {
    const a = (i / 468) * Math.PI * 2;
    points.push({ x: cx + Math.cos(a) * (w / 2), y: cy + Math.sin(a) * (h / 2), z: 0, visibility: 0.98 });
  }
  const defaults: Record<number, Point3> = {
    10: { x: cx, y: cy - h * 0.5, z: 0 },
    152: { x: cx, y: cy + h * 0.5, z: 0 },
    234: { x: cx - w * 0.5, y: cy, z: 0 },
    454: { x: cx + w * 0.5, y: cy, z: 0 },
    33: { x: cx - w * 0.25, y: cy - h * 0.14, z: 0 },
    263: { x: cx + w * 0.25, y: cy - h * 0.14, z: 0 },
    133: { x: cx - w * 0.1, y: cy - h * 0.1, z: 0 },
    362: { x: cx + w * 0.1, y: cy - h * 0.1, z: 0 },
    61: { x: cx - w * 0.2, y: cy + h * 0.2, z: 0 },
    291: { x: cx + w * 0.2, y: cy + h * 0.2, z: 0 },
    13: { x: cx, y: cy + h * 0.22, z: 0 },
    14: { x: cx, y: cy + h * 0.3, z: 0 },
    50: { x: cx - w * 0.45, y: cy + h * 0.1, z: 0 },
    280: { x: cx + w * 0.45, y: cy + h * 0.1, z: 0 },
    127: { x: cx - w * 0.4, y: cy - h * 0.3, z: 0 },
    356: { x: cx + w * 0.4, y: cy - h * 0.3, z: 0 },
    116: { x: cx - w * 0.4, y: cy + h * 0.14, z: 0 },
    345: { x: cx + w * 0.4, y: cy + h * 0.14, z: 0 },
    1: { x: cx, y: cy, z: 0 },
    2: { x: cx, y: cy + h * 0.04, z: 0 },
    4: { x: cx + w * 0.06, y: cy + h * 0.05, z: 0 },
    5: { x: cx - w * 0.06, y: cy + h * 0.05, z: 0 },
    6: { x: cx + w * 0.04, y: cy + h * 0.08, z: 0 },
    175: { x: cx - w * 0.15, y: cy + h * 0.38, z: 0 },
    199: { x: cx + w * 0.15, y: cy + h * 0.38, z: 0 },
    9: { x: cx, y: cy - h * 0.42, z: 0 },
    8: { x: cx, y: cy - h * 0.46, z: 0 },
  };
  for (const [i, p] of Object.entries({ ...defaults, ...overrides })) points[Number(i)] = p;
  return {
    points,
    blendshapes: {
      mouthSmileLeft: 0.1,
      mouthSmileRight: 0.1,
      jawOpen: 0.05,
      mouthPucker: 0.05,
      mouthFrownLeft: 0.05,
      mouthFrownRight: 0.05,
      browInnerUp: 0.1,
      browOuterUpLeft: 0.1,
      browOuterUpRight: 0.1,
      eyeBlinkLeft: 0.1,
      eyeBlinkRight: 0.1,
    },
  };
}

function handAt(x: number, y: number, pointingRight = false): RawHand {
  const points: Point3[] = Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
  points[0] = { x: x - 0.05, y: y + 0.2, z: 0 };
  points[5] = { x: x - 0.03, y: y + 0.15, z: 0 };
  points[9] = { x, y: y + 0.12, z: 0 };
  points[13] = { x: x + 0.03, y: y + 0.15, z: 0 };
  points[17] = { x: x + 0.05, y: y + 0.2, z: 0 };
  points[6] = { x: x - (pointingRight ? 0.02 : 0), y: y + (pointingRight ? 0.05 : 0.1), z: 0 };
  points[8] = { x: x + (pointingRight ? 0.12 : 0), y, z: 0 };
  points[10] = { x: x - (pointingRight ? 0.02 : -0.03), y: y + (pointingRight ? 0.18 : 0.08), z: 0 };
  points[12] = { x: x - (pointingRight ? 0.06 : -0.02), y: y + (pointingRight ? 0.18 : 0.02), z: 0 };
  return { points, score: 0.95, handedness: "Right" };
}

function observation(people: { face: RawFace; hand?: RawHand }[]): Observation {
  const raw: RawObservation = {
    faces: people.map((p) => p.face),
    hands: people.flatMap((p) => (p.hand ? [p.hand] : [])),
    poses: [],
  };
  return extractObservation(raw, 1, 0);
}

function signalsOf(signals: SignalMap, required: SignalKey[] = []): TemplateSignalSet {
  const weights: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) weights[key] = 1;
  return { signals, weights, required, coverageMin: 0.5, similarityMin: 0.56, quality: 0.8 };
}

let seq = 0;
function template(panels: { actor: string; signals: SignalMap; required?: SignalKey[] }[]): MemeTemplate {
  seq++;
  return {
    id: `two_${seq}`,
    name: `Two ${seq}`,
    aliases: [],
    family: `two_${seq}`,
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
    categories: ["upper_body"],
    modes: ["find"],
    panels: panels.map((p, i) => ({
      id: `panel-${i}`,
      actor: p.actor,
      box: [0, 0, 1, 1] as [number, number, number, number],
      label: `хэсэг ${i + 1}`,
      features: signalsOf(p.signals, p.required ?? []),
    })),
    tags: [],
    notes: "",
    featureModel: "test",
    referenceQuality: 0.8,
    reviewedBy: "agent",
    reviewNotes: "",
    manualAdjustments: [],
    sequenceMode: "none",
    personCount: 2,
  };
}

function index(templates: MemeTemplate[]) {
  return {
    schemaVersion: 1,
    featureModel: "test",
    generatedAt: new Date(0).toISOString(),
    weightsVersion: "test",
    counts: { templates: templates.length, cameraReady: templates.length, panels: templates.length, byCategory: {} },
    templates,
  };
}

describe("two-person association", () => {
  it("assigns each hand to the face it is touching", () => {
    const obs = observation([
      { face: faceAt(0.3, 0.45), hand: handAt(0.3 - 0.28 * 0.45, 0.45 + 0.36 * 0.1) },
      { face: faceAt(0.7, 0.45), hand: handAt(0.7 + 0.28 * 0.45, 0.45 + 0.36 * 0.1) },
    ]);
    expect(obs.people).toHaveLength(2);
    const [left, right] = obs.people!;
    expect(left.observation.signals.handCheek).toBeGreaterThan(0.7);
    expect(right.observation.signals.handCheek).toBeGreaterThan(0.7);
    expect(left.handIndices).toEqual([0]);
    expect(right.handIndices).toEqual([1]);
  });

  it("never gives the largest face another person's hand", () => {
    const big = faceAt(0.3, 0.45, 0.4, 0.46);
    const small = faceAt(0.74, 0.45, 0.22, 0.3);
    const otherHand = handAt(0.74 + 0.22 * 0.45, 0.45 + 0.3 * 0.1);
    const obs = observation([
      { face: big },
      { face: small, hand: otherHand },
    ]);
    // The global/primary signals belong to the big face only.
    expect(obs.signals.handCheek).toBeUndefined();
    const smallPerson = obs.people!.find((p) => (p.faceBox?.w ?? 0) < 0.3)!;
    expect(smallPerson.observation.signals.handCheek).toBeGreaterThan(0.7);

    const t = template([{ actor: "a", signals: { handCheek: 0.9 }, required: ["handCheek"] }]);
    t.personCount = 1;
    expect(scoreTemplate(t, obs).eligible).toBe(false);
    expect(scoreTemplate(t, smallPerson.observation).eligible).toBe(true);
  });

  it("keeps temporary IDs across motion, occlusion and reset", () => {
    const one = observation([{ face: faceAt(0.32, 0.45) }]);
    const two = observation([{ face: faceAt(0.68, 0.45) }]);
    const both = observation([{ face: faceAt(0.32, 0.45) }, { face: faceAt(0.68, 0.45) }]);
    const tracker = new PersonTracker({ ttlMs: 600 });
    const first = tracker.update(both, 0);
    expect(first.map((p) => p.id)).toEqual(["person-1", "person-2"]);

    const moved = tracker.update(observation([{ face: faceAt(0.34, 0.45) }, { face: faceAt(0.66, 0.45) }]), 100);
    expect(moved.map((p) => p.id)).toEqual(["person-1", "person-2"]);

    // One person is briefly hidden; the other ID is unaffected.
    const hidden = tracker.update(one, 220);
    expect(hidden).toHaveLength(1);
    expect(hidden[0].id).toBe("person-1");
    expect(tracker.activeIds).toContain("person-2");
    const reappeared = tracker.update(observation([{ face: faceAt(0.34, 0.45) }, { face: faceAt(0.66, 0.45) }]), 400);
    expect(reappeared.map((p) => p.id)).toEqual(["person-1", "person-2"]);

    // After the TTL, the missing temporary ID is gone for good.
    tracker.update(one, 1200);
    expect(tracker.activeIds).toEqual(["person-1"]);
    const fresh = tracker.update(two, 1400);
    expect(fresh[0].id).toBe("person-3");

    tracker.reset();
    expect(tracker.activeIds).toEqual([]);
    expect(tracker.update(two, 1500)[0].id).toBe("person-1");
  });

  it("tests A/B and B/A without using screen left/right as identity", () => {
    const handPerson = { face: faceAt(0.3, 0.45), hand: handAt(0.3 - 0.28 * 0.45, 0.45 + 0.36 * 0.1) };
    const smilePerson = { face: faceAt(0.7, 0.45), hand: undefined };
    smilePerson.face.blendshapes.mouthSmileLeft = 0.9;
    smilePerson.face.blendshapes.mouthSmileRight = 0.9;
    const obsA = observation([handPerson, smilePerson]);
    const obsB = observation([smilePerson, handPerson]);
    const t = template([
      { actor: "a", signals: { smile: 0.4, handCheek: 0.9 }, required: ["handCheek"] },
      { actor: "b", signals: { smile: 0.9 }, required: ["smile"] },
    ]);

    const forward = matchPeopleTemplate(t, obsA.people!);
    const reverse = matchPeopleTemplate(t, obsB.people!);
    expect(forward.eligible).toBe(true);
    expect(reverse.eligible).toBe(true);
    expect(forward.swapped).toBe(false);
    expect(reverse.swapped).toBe(true);
    expect(forward.roles.find((r) => r.actor === "a")!.personId).toBe(obsA.people![0].id);
    expect(reverse.roles.find((r) => r.actor === "a")!.personId).toBe(obsB.people![1].id);

    const found = searchPeopleCatalog(index([t]), obsA.people!, 3);
    expect(found[0].template.id).toBe(t.id);
    expect(found[0].roles.map((r) => r.actor)).toEqual(["a", "b"]);
  });

  it("drops two-person eligibility when one person leaves, without inventing a hand", () => {
    const full = observation([
      { face: faceAt(0.3, 0.45), hand: handAt(0.3 - 0.28 * 0.45, 0.45 + 0.36 * 0.1) },
      { face: faceAt(0.7, 0.45) },
    ]);
    const t = template([
      { actor: "a", signals: { handCheek: 0.9 }, required: ["handCheek"] },
      { actor: "b", signals: { smile: 0.1 } },
    ]);
    const match = matchPeopleTemplate(t, [full.people![0]]);
    expect(match.eligible).toBe(false);
    expect(match.score).toBe(0);
    expect(match.reason).toContain("харагдахгүй");
  });

  it("evaluates visible facing, pointing and relative distance evidence", () => {
    const left = faceAt(0.3, 0.45, 0.28, 0.36, {
      1: { x: 0.3 + 0.28 * 0.14, y: 0.45, z: 0 },
    });
    const right = faceAt(0.7, 0.45, 0.28, 0.36, {
      1: { x: 0.7 - 0.28 * 0.14, y: 0.45, z: 0 },
    });
    const pointing = handAt(0.3 + 0.1, 0.45 + 0.3, true);
    const obs = observation([{ face: left, hand: pointing }, { face: right }]);
    const relations = describePersonRelations(obs.people!);
    const aToB = relations.find((r) => r.from === obs.people![0].id && r.to === obs.people![1].id)!;
    const bToA = relations.find((r) => r.from === obs.people![1].id && r.to === obs.people![0].id)!;
    expect(aToB.facing).toBeGreaterThan(0.4);
    expect(bToA.facing).toBeGreaterThan(0.4);
    expect(aToB.pointing).toBeGreaterThan(0.3);
    expect(aToB.facts.length).toBeGreaterThan(0);
    expect(aToB.distance).toBeGreaterThan(0);
  });
});
