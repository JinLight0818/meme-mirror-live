import { describe, expect, it } from "vitest";
import {
  SceneTracker,
  createSceneObservation,
  extractSceneObservation,
  matchSceneTemplate,
  relationBetween,
  sceneFromPeople,
  sceneTemplateFromMeme,
  searchScene,
  type ScenePerson,
  type SceneRole,
  type SceneTemplate,
} from "../src/vision/scene";
import type {
  MemeTemplate,
  Observation,
  PersonObservation,
  Point3,
  RawFace,
  RawHand,
  RawObservation,
  RawPose,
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
    handsInFrame: 0,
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

function scenePerson(id: string, x: number, signals: SignalMap, y = 0.45): ScenePerson {
  const obs = observation(signals);
  const box = { x: x - 0.1, y: y - 0.15, w: 0.2, h: 0.3 };
  obs.faceBox = box;
  const person: PersonObservation = {
    id,
    faceIndex: 0,
    handIndices: [],
    poseIndex: null,
    faceBox: box,
    bodyBox: null,
    center: { x, y },
    observation: obs,
  };
  return { ...person, scale: 0.25 };
}

function sceneOf(persons: ScenePerson[]) {
  return sceneFromPeople(persons, 1, 0);
}

function role(
  id: string,
  panelIndex: number,
  signals: SignalMap,
  required: SignalKey[],
  constraint?: SceneRole["constraint"],
): SceneRole {
  return {
    id,
    label: id,
    panelIndex,
    features: features(signals, required),
    ...(constraint ? { constraint } : {}),
  };
}

function template(roles: [SceneRole, SceneRole], allowMirror = true): SceneTemplate {
  return { id: "two-person", name: "Two person", roles, allowMirror };
}

describe("two-person scene extraction", () => {
  it("keeps two faces, poses and relational geometry separate", () => {
    const raw: RawObservation = {
      faces: [faceAt(0.3, 0.3), faceAt(0.7, -0.3)],
      poses: [poseAt(0.3), poseAt(0.7)],
      hands: [],
    };
    const scene = extractSceneObservation(raw, 1, 100);
    expect(scene.persons).toHaveLength(2);
    expect(scene.relations).toHaveLength(2);
    expect(scene.persons[0].observation.raw.faces).toHaveLength(1);
    expect(scene.persons[1].observation.raw.faces).toHaveLength(1);

    const relation = relationBetween(scene, scene.persons[0].id, scene.persons[1].id);
    expect(relation?.side).toBe("right");
    expect(relation?.ownSide).toBe("left");
    expect(relation?.distance).toBeGreaterThan(1);
    expect(scene.source).toBe("shared-people");
  });

  it("approximates pointing and facing toward the other person", () => {
    const raw: RawObservation = {
      faces: [faceAt(0.3, 0.3), faceAt(0.7, -0.3)],
      poses: [poseAt(0.3), poseAt(0.7)],
      hands: [pointingHand(0.4, 1), pointingHand(0.6, -1)],
    };
    const scene = extractSceneObservation(raw, 1, 0);
    const aToB = relationBetween(scene, scene.persons[0].id, scene.persons[1].id);
    const bToA = relationBetween(scene, scene.persons[1].id, scene.persons[0].id);
    expect(aToB?.pointingAvailable).toBe(true);
    expect(aToB?.pointing).toBeGreaterThan(0.6);
    expect(bToA?.pointing).toBeGreaterThan(0.6);
    expect(aToB?.facingAvailable).toBe(true);
    expect(aToB?.facing).toBeGreaterThan(0.4);
    expect(bToA?.facing).toBeGreaterThan(0.4);
  });

  it("falls back safely for old single-person observations", () => {
    const obs = observation({ smile: 0.8 });
    const scene = createSceneObservation(obs);
    expect(scene.source).toBe("single-fallback");
    expect(scene.persons).toHaveLength(1);
    expect(scene.persons[0].id).toBe("local-0");
    expect(scene.relations).toEqual([]);
  });

  it("keeps temporary IDs stable across frames, including when input order flips", () => {
    const tracker = new SceneTracker();
    const first = tracker.updateRaw(
      { faces: [faceAt(0.3, 0), faceAt(0.7, 0)], poses: [poseAt(0.3), poseAt(0.7)], hands: [] },
      1,
      0,
    );
    expect(first.persons.map((p) => p.id)).toEqual(["P1", "P2"]);

    const second = tracker.updateRaw(
      { faces: [faceAt(0.71, 0), faceAt(0.29, 0)], poses: [poseAt(0.71), poseAt(0.29)], hands: [] },
      1,
      100,
    );
    const byId = Object.fromEntries(second.persons.map((p) => [p.id, p.center.x]));
    expect(byId.P1).toBeCloseTo(0.29, 5);
    expect(byId.P2).toBeCloseTo(0.71, 5);
    const relation = relationBetween(second, "P1", "P2");
    expect(relation).toBeDefined();
    expect(relation?.side).toBe("right");
  });
});

describe("two-role scene matching", () => {
  it("returns explicit role and panel assignments from distinct signals", () => {
    const left = scenePerson("p-left", 0.3, { smile: 0.82 });
    const right = scenePerson("p-right", 0.7, { armRaise: 0.79 });
    const scene = sceneOf([left, right]);
    const match = matchSceneTemplate(
      template([
        role("left-role", 0, { smile: 0.8 }, ["smile"], { sideOfOther: "left" }),
        role("right-role", 1, { armRaise: 0.8 }, ["armRaise"], { sideOfOther: "right" }),
      ]),
      scene,
    );
    expect(match).not.toBeNull();
    expect(match?.eligible).toBe(true);
    expect(match?.assignments.map((a) => [a.roleId, a.personId, a.panelIndex])).toEqual([
      ["left-role", "p-left", 0],
      ["right-role", "p-right", 1],
    ]);
    expect(match?.mirrored).toBe(false);
    expect(match?.constraints.every((c) => c.similarity === 1)).toBe(true);
  });

  it("can interpret the camera/mirror orientation but reports it", () => {
    // Same two bodies, but now positioned opposite to the template's sides.
    const left = scenePerson("p-left", 0.3, { armRaise: 0.79 });
    const right = scenePerson("p-right", 0.7, { smile: 0.82 });
    const scene = sceneOf([left, right]);
    const tpl = template([
      role("left-role", 0, { smile: 0.8 }, ["smile"], { sideOfOther: "left" }),
      role("right-role", 1, { armRaise: 0.8 }, ["armRaise"], { sideOfOther: "right" }),
    ]);
    const match = matchSceneTemplate(tpl, scene);
    expect(match?.eligible).toBe(true);
    expect(match?.mirrored).toBe(true);
    expect(match?.assignments[0].personId).toBe("p-right");

    const strict = matchSceneTemplate({ ...tpl, allowMirror: false }, scene);
    expect(strict?.eligible).toBe(false);
    expect(strict?.constraints.some((c) => c.key === "sideOfOther" && c.similarity === 0)).toBe(true);
  });

  it("requires a pointing relation when the template asks for it", () => {
    const scene = sceneOf([
      scenePerson("p-left", 0.3, { smile: 0.82 }),
      scenePerson("p-right", 0.7, { smile: 0.2 }),
    ]);
    const tpl = template([
      role("a", 0, { smile: 0.8 }, ["smile"], { sideOfOther: "left", minPointing: 0.6 }),
      role("b", 1, { smile: 0.2 }, ["smile"], { sideOfOther: "right" }),
    ]);
    expect(matchSceneTemplate(tpl, scene)?.eligible).toBe(false);

    const relation = relationBetween(scene, "p-left", "p-right")!;
    relation.pointingAvailable = true;
    relation.pointing = 0.85;
    const match = matchSceneTemplate(tpl, scene);
    expect(match?.eligible).toBe(true);
    expect(match?.constraints.find((c) => c.key === "pointing")?.similarity).toBe(1);
  });

  it("does not invent a two-person match from one body", () => {
    const scene = sceneOf([scenePerson("only", 0.5, { smile: 0.8 })]);
    const tpl = template([
      role("a", 0, { smile: 0.8 }, ["smile"]),
      role("b", 1, { smile: 0.8 }, ["smile"]),
    ]);
    expect(matchSceneTemplate(tpl, scene)).toBeNull();
  });

  it("searches only eligible scene templates", () => {
    const scene = sceneOf([
      scenePerson("p-left", 0.3, { smile: 0.82 }),
      scenePerson("p-right", 0.7, { armRaise: 0.79 }),
    ]);
    const good = template([
      role("a", 0, { smile: 0.8 }, ["smile"]),
      role("b", 1, { armRaise: 0.8 }, ["armRaise"]),
    ]);
    const bad = template([
      role("a", 0, { mouthOpen: 0.8 }, ["mouthOpen"]),
      role("b", 1, { frown: 0.8 }, ["frown"]),
    ]);
    const results = searchScene(scene, [bad, good]);
    expect(results.map((r) => r.template.id)).toEqual(["two-person"]);
  });

  it("adapts a two-actor catalog template without side assumptions", () => {
    const base = {
      id: "pair",
      name: "Pair",
      panels: [
        { box: [0, 0, 0.5, 1], label: "A", actor: "a", features: features({ smile: 0.8 }, ["smile"]) },
        { box: [0.5, 0, 0.5, 1], label: "B", actor: "b", features: features({ armRaise: 0.8 }, ["armRaise"]) },
      ],
    } as unknown as MemeTemplate;
    const tpl = sceneTemplateFromMeme(base);
    expect(tpl?.roles.map((r) => r.id)).toEqual(["a", "b"]);
    expect(tpl?.roles.map((r) => r.panelIndex)).toEqual([0, 1]);

    const single = { ...base, panels: [base.panels[0]] } as MemeTemplate;
    expect(sceneTemplateFromMeme(single)).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Synthetic landmarks                                                  */
/* ------------------------------------------------------------------ */

function faceAt(cx: number, yaw: number): RawFace {
  const points: Point3[] = [];
  for (let i = 0; i < 468; i++) {
    const a = (i / 468) * Math.PI * 2;
    points.push({ x: cx + Math.cos(a) * 0.1, y: 0.3 + Math.sin(a) * 0.14, z: 0 });
  }
  const at = (i: number, x: number, y: number) => {
    points[i] = { x, y, z: 0 };
  };
  at(10, cx, 0.16);
  at(152, cx, 0.44);
  at(234, cx - 0.1, 0.3);
  at(454, cx + 0.1, 0.3);
  at(33, cx - 0.06, 0.26);
  at(263, cx + 0.06, 0.26);
  at(61, cx - 0.05, 0.36);
  at(291, cx + 0.05, 0.36);
  at(13, cx, 0.37);
  at(14, cx, 0.39);
  at(1, cx + yaw * 0.2, 0.31);
  at(2, cx + yaw * 0.2, 0.32);
  at(4, cx + yaw * 0.2, 0.33);
  at(5, cx, 0.32);
  at(6, cx + yaw * 0.18, 0.34);
  at(50, cx - 0.09, 0.32);
  at(280, cx + 0.09, 0.32);
  at(127, cx - 0.08, 0.22);
  at(356, cx + 0.08, 0.22);
  at(116, cx - 0.08, 0.34);
  at(345, cx + 0.08, 0.34);
  at(175, cx - 0.04, 0.41);
  at(199, cx + 0.04, 0.41);
  at(9, cx, 0.18);
  at(8, cx, 0.17);
  return { points, blendshapes: { mouthSmileLeft: 0.7, mouthSmileRight: 0.7 } };
}

function poseAt(cx: number): RawPose {
  const points: Point3[] = Array.from({ length: 33 }, (_, i) => ({
    x: cx,
    y: 0.25 + i * 0.01,
    z: 0,
    visibility: 0.9,
  }));
  points[0] = { x: cx, y: 0.24, z: 0, visibility: 0.9 };
  points[11] = { x: cx - 0.1, y: 0.45, z: 0, visibility: 0.95 };
  points[12] = { x: cx + 0.1, y: 0.45, z: 0, visibility: 0.95 };
  points[23] = { x: cx - 0.08, y: 0.75, z: 0, visibility: 0.9 };
  points[24] = { x: cx + 0.08, y: 0.75, z: 0, visibility: 0.9 };
  points[25] = { x: cx - 0.08, y: 0.88, z: 0, visibility: 0.85 };
  points[26] = { x: cx + 0.08, y: 0.88, z: 0, visibility: 0.85 };
  points[27] = { x: cx - 0.08, y: 0.98, z: 0, visibility: 0.8 };
  points[28] = { x: cx + 0.08, y: 0.98, z: 0, visibility: 0.8 };
  return { points };
}

function pointingHand(cx: number, direction: 1 | -1): RawHand {
  const points: Point3[] = Array.from({ length: 21 }, (_, i) => ({
    x: cx,
    y: 0.55 - i * 0.002,
    z: 0,
  }));
  const wrist = { x: cx - direction * 0.04, y: 0.58, z: 0 };
  points[0] = wrist;
  points[5] = { x: cx - direction * 0.02, y: 0.55, z: 0 };
  points[9] = { x: cx, y: 0.54, z: 0 };
  points[13] = { x: cx + direction * 0.02, y: 0.55, z: 0 };
  points[17] = { x: cx + direction * 0.03, y: 0.57, z: 0 };
  // Extended index finger toward the other person.
  points[6] = { x: cx + direction * 0.03, y: 0.55, z: 0 };
  points[8] = { x: cx + direction * 0.14, y: 0.55, z: 0 };
  // Other fingers stay folded near the palm (middle must not look extended).
  points[10] = { x: cx - direction * 0.01, y: 0.57, z: 0 };
  points[12] = { x: cx - direction * 0.04, y: 0.58, z: 0 };
  points[14] = { x: cx - direction * 0.02, y: 0.58, z: 0 };
  points[16] = { x: cx - direction * 0.04, y: 0.58, z: 0 };
  points[18] = { x: cx - direction * 0.04, y: 0.58, z: 0 };
  points[20] = { x: cx - direction * 0.05, y: 0.58, z: 0 };
  points[4] = { x: cx + direction * 0.02, y: 0.56, z: 0 };
  return { points, score: 0.95 };
}
