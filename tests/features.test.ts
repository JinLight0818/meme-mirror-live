import { describe, expect, it } from "vitest";
import {
  extractObservation,
  fromPanelPoint,
  handAnatomicalSide,
  mirrorSignalMap,
  toPanelPoint,
  FEATURE_MODEL,
} from "../src/vision/features";
import type { Point3, RawFace, RawHand, RawObservation, SignalKey } from "../src/types";

function facePoints(overrides: Record<number, Point3> = {}): Point3[] {
  const points: Point3[] = [];
  for (let i = 0; i < 468; i++) {
    const a = (i / 468) * Math.PI * 2;
    points.push({ x: 0.5 + Math.cos(a) * 0.2, y: 0.45 + Math.sin(a) * 0.25, z: 0 });
  }
  const defaults: Record<number, Point3> = {
    10: { x: 0.5, y: 0.2, z: 0 },
    152: { x: 0.5, y: 0.7, z: 0 },
    234: { x: 0.3, y: 0.45, z: 0 },
    454: { x: 0.7, y: 0.45, z: 0 },
    33: { x: 0.4, y: 0.38, z: 0 },
    263: { x: 0.6, y: 0.38, z: 0 },
    133: { x: 0.45, y: 0.4, z: 0 },
    362: { x: 0.55, y: 0.4, z: 0 },
    61: { x: 0.42, y: 0.55, z: 0 },
    291: { x: 0.58, y: 0.55, z: 0 },
    13: { x: 0.5, y: 0.56, z: 0 },
    14: { x: 0.5, y: 0.6, z: 0 },
    50: { x: 0.32, y: 0.5, z: 0 },
    280: { x: 0.68, y: 0.5, z: 0 },
    127: { x: 0.34, y: 0.3, z: 0 },
    356: { x: 0.66, y: 0.3, z: 0 },
    116: { x: 0.35, y: 0.52, z: 0 },
    345: { x: 0.65, y: 0.52, z: 0 },
    1: { x: 0.5, y: 0.45, z: 0 },
    2: { x: 0.5, y: 0.47, z: 0 },
    4: { x: 0.53, y: 0.48, z: 0 },
    5: { x: 0.47, y: 0.48, z: 0 },
    6: { x: 0.52, y: 0.5, z: 0 },
    175: { x: 0.45, y: 0.63, z: 0 },
    199: { x: 0.55, y: 0.63, z: 0 },
    9: { x: 0.5, y: 0.24, z: 0 },
    8: { x: 0.5, y: 0.22, z: 0 },
  };
  for (const [i, p] of Object.entries({ ...defaults, ...overrides })) points[Number(i)] = p;
  return points;
}

function handAt(x: number, y: number): RawHand {
  const points: Point3[] = Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
  points[0] = { x: x - 0.05, y: y + 0.2, z: 0 };
  points[5] = { x: x - 0.03, y: y + 0.15, z: 0 };
  points[9] = { x, y: y + 0.12, z: 0 };
  points[13] = { x: x + 0.03, y: y + 0.15, z: 0 };
  points[17] = { x: x + 0.05, y: y + 0.2, z: 0 };
  points[6] = { x: x, y: y + 0.1, z: 0 };
  points[8] = { x, y, z: 0 };
  points[10] = { x: x + 0.03, y: y + 0.08, z: 0 };
  points[12] = { x: x + 0.05, y: y + 0.02, z: 0 };
  return { points, score: 0.95 };
}

function posePoints(): Point3[] {
  const points: Point3[] = Array.from({ length: 33 }, (_, i) => ({
    x: 0.5,
    y: 0.3 + i * 0.01,
    z: 0,
    visibility: 0.9,
  }));
  points[11] = { x: 0.4, y: 0.42, z: 0, visibility: 0.95 };
  points[12] = { x: 0.6, y: 0.42, z: 0, visibility: 0.95 };
  points[23] = { x: 0.44, y: 0.7, z: 0, visibility: 0.9 };
  points[24] = { x: 0.56, y: 0.7, z: 0, visibility: 0.9 };
  points[13] = { x: 0.34, y: 0.55, z: 0, visibility: 0.9 };
  points[14] = { x: 0.68, y: 0.5, z: 0, visibility: 0.9 };
  points[15] = { x: 0.3, y: 0.66, z: 0, visibility: 0.9 };
  points[16] = { x: 0.7, y: 0.32, z: 0, visibility: 0.9 };
  points[25] = { x: 0.44, y: 0.83, z: 0, visibility: 0.8 };
  points[26] = { x: 0.56, y: 0.83, z: 0, visibility: 0.8 };
  points[27] = { x: 0.44, y: 0.96, z: 0, visibility: 0.8 };
  points[28] = { x: 0.56, y: 0.96, z: 0, visibility: 0.8 };
  return points;
}

function rawObservation(hand?: RawHand): RawObservation {
  const face: RawFace = {
    points: facePoints(),
    blendshapes: {
      mouthSmileLeft: 0.8,
      mouthSmileRight: 0.8,
      jawOpen: 0.4,
      mouthPucker: 0.1,
      mouthFrownLeft: 0.05,
      mouthFrownRight: 0.05,
      browInnerUp: 0.5,
      browOuterUpLeft: 0.2,
      browOuterUpRight: 0.2,
      eyeBlinkLeft: 0.1,
      eyeBlinkRight: 0.1,
    },
  };
  return { faces: [face], hands: hand ? [hand] : [], poses: [{ points: posePoints() }] };
}

describe("shared feature language", () => {
  it("normalises face expressions and body position", () => {
    const obs = extractObservation(rawObservation(handAt(0.32, 0.5)), 1, 123);
    expect(obs.facePresent).toBe(true);
    expect(obs.signals.smile).toBeGreaterThan(0.7);
    expect(obs.signals.mouthOpen).toBeCloseTo(0.4, 4);
    expect(obs.signals.eyeOpen).toBeGreaterThan(0.85);
    expect(obs.signals.handCheek).toBeGreaterThan(0.6);
    expect(obs.signals.handMouth).toBeLessThan(obs.signals.handCheek!);
    expect(obs.signals.armRaise).toBeGreaterThan(0.5);
    expect(obs.signals.fullBody).toBeGreaterThan(0.3);
    expect(obs.faceCount).toBe(1);
  });

  it("marks a hand near the temple as cheek/temple, not mouth", () => {
    const face = facePoints({ 8: { x: 0, y: 0, z: 0 } });
    const raw: RawObservation = {
      faces: [{ points: face, blendshapes: {} }],
      hands: [handAt(0.34, 0.3)],
      poses: [],
    };
    const obs = extractObservation(raw, 1, 0);
    expect(obs.signals.handCheek).toBeGreaterThan(0.6);
    expect(obs.signals.handMouth ?? 0).toBeLessThan(obs.signals.handCheek!);
  });

  it("does not invent hand-face features when no hand is visible", () => {
    const obs = extractObservation(rawObservation(), 1, 0);
    expect(obs.signals.handCheek).toBeUndefined();
    expect(obs.signals.handMouth).toBeUndefined();
    expect(obs.quality.handCheek).toBeUndefined();
  });

  it("mirrors only directional signals", () => {
    const obs = extractObservation(rawObservation(), 1, 0);
    obs.signals.headTilt = 0.4;
    obs.signals.lean = -0.2;
    obs.signals.smile = 0.8;
    const mirrored = mirrorSignalMap(obs.signals);
    expect(mirrored.headTilt).toBeCloseTo(-0.4);
    expect(mirrored.lean).toBeCloseTo(0.2);
    expect(mirrored.smile).toBeCloseTo(0.8);
  });

  it("has a single feature-model identifier for catalog and runtime", () => {
    expect(FEATURE_MODEL).toMatch(/^mediapipe/);
  });

  it("separates a fingertip at cheek, lips, chin and ear", () => {
    const zones: SignalKey[] = ["handCheek", "handMouth", "handChin", "handEar", "handForehead", "handNose"];
    const top = (signals: ReturnType<typeof extractObservation>["signals"]) =>
      zones
        .map((key) => ({ key, value: signals[key] ?? 0 }))
        .sort((a, b) => b.value - a.value)[0];

    const cheek = extractObservation(rawObservation(handAt(0.32, 0.5)), 1, 0);
    expect(top(cheek.signals).key).toBe("handCheek");
    expect(cheek.signals.handMouth ?? 0).toBeLessThan(0.25);

    const mouth = extractObservation(rawObservation(handAt(0.5, 0.58)), 1, 0);
    expect(top(mouth.signals).key).toBe("handMouth");
    expect(mouth.signals.handCheek ?? 0).toBeLessThan(mouth.signals.handMouth! * 0.55);

    const chin = extractObservation(rawObservation(handAt(0.45, 0.63)), 1, 0);
    expect(top(chin.signals).key).toBe("handChin");
    expect(chin.signals.handChin!).toBeGreaterThan(chin.signals.handMouth ?? 0);

    const ear = extractObservation(rawObservation(handAt(0.3, 0.45)), 1, 0);
    expect(top(ear.signals).key).toBe("handEar");
    expect(ear.signals.handEar!).toBeGreaterThan(ear.signals.handCheek ?? 0);
  });

  it("keeps panel crop coordinates and mirror flags explicit", () => {
    const box: [number, number, number, number] = [0.2, 0.1, 0.4, 0.8];
    const panel = toPanelPoint({ x: 0.3, y: 0.5 }, box);
    expect(panel.x).toBeCloseTo(0.25, 6);
    expect(panel.y).toBeCloseTo(0.5, 6);
    expect(fromPanelPoint(panel, box)).toEqual({ x: 0.3, y: 0.5 });

    const right = handAt(0.5, 0.5);
    right.handedness = "Right";
    expect(handAnatomicalSide(right, false)).toBe("right");
    expect(handAnatomicalSide(right, true)).toBe("left");
    expect(handAnatomicalSide({ ...right, handedness: undefined })).toBe("unknown");

    const mirrored = mirrorSignalMap({ handCheek: 0.8, smile: 0.4, headTilt: 0.5 });
    expect(mirrored.handCheek).toBeCloseTo(0.8);
    expect(mirrored.headTilt).toBeCloseTo(-0.5);
  });
});

describe("hand landmark age", () => {
  it("fades hand-sourced signal quality with hand age and leaves face signals alone", () => {
    const raw = rawObservation(handAt(0.32, 0.5));
    const fresh = extractObservation(raw, 1, 0, [], { handsAgeMs: 0 });
    const stale = extractObservation(raw, 1, 0, [], { handsAgeMs: 900 });
    expect(stale.quality.handCheek!).toBeLessThan(fresh.quality.handCheek!);
    expect(stale.quality.smile).toBe(fresh.quality.smile);
  });

  it("a normally skipped frame (110 ms old hands) changes no quality", () => {
    const raw = rawObservation(handAt(0.32, 0.5));
    const fresh = extractObservation(raw, 1, 0, [], { handsAgeMs: 0 });
    const skipped = extractObservation(raw, 1, 0, [], { handsAgeMs: 110 });
    expect(skipped.quality).toEqual(fresh.quality);
  });
});
