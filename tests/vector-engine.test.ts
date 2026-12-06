import { describe, expect, it } from "vitest";
import type { MemeTemplate, RawObservation, SearchResult } from "../src/types";
import { VectorIndex } from "../src/vision/engine-v2";
import { VectorFilter, VectorStabilizer } from "../src/vision/engine-v2/stability";
import {
  BODY_START, HANDS_START, VECTOR_SIZE, deserializeVector, extractVector, mirrorVector, serializeVector,
} from "../src/vision/engine-v2/vector";

const point = (x: number, y: number, visibility = 1) => ({ x, y, z: 0, visibility });

function frame(expression: Record<string, number>): RawObservation {
  const pose = Array.from({ length: 33 }, () => point(0, 0, 0));
  pose[11] = point(0.7, 0.4);
  pose[12] = point(0.3, 0.4);
  pose[13] = point(0.8, 0.6);
  pose[14] = point(0.3, 0.5);
  pose[15] = point(0.85, 0.7);
  pose[16] = point(0.05, 0.5);
  return {
    faces: [{ points: [point(0.4, 0.1), point(0.6, 0.3)], blendshapes: expression }],
    poses: [{ points: pose }],
    hands: [],
  };
}

function result(id: string, score: number): SearchResult {
  return {
    template: { id } as MemeTemplate,
    panelIndex: 0,
    score,
    similarity: score / 100,
    coverage: 1,
    quality: 1,
    missingRequired: [],
    topSignals: [],
    mirrored: false,
    reason: "",
  };
}

describe("engine v2 vectors", () => {
  it("round trips masks and mirrors signed body geometry and asymmetric blendshapes", () => {
    const original = frame({ mouthSmileLeft: 0.8, mouthSmileRight: 0.2, _neutral: 0.99 });
    original.poses[0].points[16].visibility = 0.4;
    const vector = extractVector(original, 1)!;
    expect(vector.subarray(HANDS_START).every(Number.isNaN)).toBe(true);
    const mirroredFrame = frame({ mouthSmileLeft: 0.2, mouthSmileRight: 0.8, _neutral: 0.03 });
    for (const [a, b] of [[11, 12], [13, 14], [15, 16]]) {
      const [left, right] = [original.poses[0].points[a], original.poses[0].points[b]];
      mirroredFrame.poses[0].points[a] = { ...right, x: 1 - right.x };
      mirroredFrame.poses[0].points[b] = { ...left, x: 1 - left.x };
    }
    const expected = extractVector(mirroredFrame, 1)!;
    const reflected = mirrorVector(vector);
    for (let i = 0; i < VECTOR_SIZE; i++) {
      if (Number.isNaN(expected[i])) expect(reflected[i]).toBeNaN();
      else expect(reflected[i]).toBeCloseTo(expected[i], 6);
    }
    const serialized = serializeVector(reflected);
    expect(serialized).toContain(null);
    expect(serializeVector(deserializeVector(serialized)!)).toEqual(serialized);
  });

  it("chooses the mirrored match and applies only a reference-visible missing penalty", () => {
    const vector = extractVector(frame({ mouthSmileLeft: 0.8, mouthSmileRight: 0.1, jawOpen: 0.2 }), 1)!;
    const distractor = extractVector(frame({ mouthSmileLeft: 0.1, mouthSmileRight: 0.1, jawOpen: 0.8 }), 1)!;
    const faceOnly = vector.slice();
    faceOnly.fill(NaN, BODY_START);
    const index = new VectorIndex([
      { item: "nearest", vector },
      { item: "distractor", vector: distractor },
      { item: "faceOnly", vector: faceOnly },
    ]);
    expect(index.search(mirrorVector(vector), 1)[0]).toMatchObject({ item: "nearest", mirrored: true });
    expect(index.score(vector, 2)?.coverage).toBe(1);
    expect(index.score(faceOnly, 0)?.coverage).toBeLessThan(1);
    expect(index.score(faceOnly, 0)?.score).toBeLessThan(100);
  });

  it("keeps visible lower-body angles when shoulders are outside the frame", () => {
    const raw = frame({});
    raw.faces = [];
    const points = raw.poses[0].points;
    for (const i of [11, 12]) points[i].visibility = 0.2;
    points[23] = point(0.6, 0.1);
    points[25] = point(0.8, 0.4);
    points[27] = point(0.8, 0.7);
    const vector = extractVector(raw, 1)!;
    expect(vector.subarray(0, BODY_START).every(Number.isNaN)).toBe(true);
    expect(vector.subarray(BODY_START, HANDS_START).some(Number.isFinite)).toBe(true);
  });

  it("keeps hands whose landmarks report zero visibility, as MediaPipe hand landmarks do", () => {
    const raw = frame({ mouthSmileLeft: 0.8, jawOpen: 0.1 });
    raw.hands = [{
      score: 0.9,
      points: Array.from({ length: 21 }, (_, i) => ({ x: 0.7 + (i % 5) * 0.01, y: 0.6 + Math.floor(i / 5) * 0.01, z: 0, visibility: 0 })),
    }];
    const vector = extractVector(raw, 1)!;
    expect(vector.subarray(HANDS_START).some(Number.isFinite)).toBe(true);
    // Without a hand the same frame has no hand dimensions.
    raw.hands = [];
    expect(extractVector(raw, 1)!.subarray(HANDS_START).every(Number.isNaN)).toBe(true);
  });

  it("scales a reference that shares little of the camera's frame toward the reach floor", () => {
    const full = extractVector(frame({ mouthSmileLeft: 0.8, mouthSmileRight: 0.1, jawOpen: 0.2 }), 1)!;
    // Four body dimensions only, as in a sparse catalog reference: its similarity is perfect on those four.
    const thin = new Float32Array(VECTOR_SIZE).fill(NaN);
    thin.set(full.subarray(BODY_START, BODY_START + 4), BODY_START);
    const rows = [{ item: "full", vector: full }, { item: "thin", vector: thin }];
    const off = new VectorIndex(rows, { reachFloor: 1 });
    const on = new VectorIndex(rows, { reachFloor: 0.6 });
    const thinOff = off.score(full, 1)!;
    const thinOn = on.score(full, 1)!;
    expect(thinOff.score).toBeCloseTo(100, 6);
    expect(thinOn.similarity).toBeCloseTo(thinOff.similarity, 9);
    // Reach is the shared weight over the camera's measured weight, computed here from the query's own mask.
    const perDim = [0.5 / BODY_START, 0.35 / (HANDS_START - BODY_START), 0.15 / (VECTOR_SIZE - HANDS_START)];
    const groups = [[0, BODY_START], [BODY_START, HANDS_START], [HANDS_START, VECTOR_SIZE]];
    const cameraWeight = groups.reduce((total, [start, end], g) => {
      let count = 0;
      for (let i = start; i < end; i++) if (!Number.isNaN(full[i])) count++;
      return total + count * perDim[g];
    }, 0);
    expect(thinOn.reach).toBeCloseTo((4 * perDim[1]) / cameraWeight, 9);
    expect(thinOn.reach).toBeLessThan(1);
    expect(thinOn.score).toBeLessThan(thinOff.score);
    expect(thinOn.score).toBeCloseTo(100 * (0.6 + 0.4 * thinOn.reach), 6);
    // A reference that shares everything the camera measured keeps its score.
    expect(on.score(full, 0)!.reach).toBeCloseTo(1, 9);
    expect(on.score(full, 0)!.score).toBeCloseTo(off.score(full, 0)!.score, 9);
  });

  it("rejects a reach floor outside 0..1", () => {
    expect(() => new VectorIndex([], { reachFloor: 1.5 })).toThrow(/reachFloor/);
    expect(() => new VectorIndex([], { reachFloor: -0.1 })).toThrow(/reachFloor/);
  });
});

describe("engine v2 temporal stability", () => {
  it("initializes reacquired dimensions without reviving stale positions", () => {
    const filter = new VectorFilter();
    const vector = new Float32Array(VECTOR_SIZE).fill(NaN);
    vector[0] = 0.4;
    expect(filter.update(vector, 0)[0]).toBeCloseTo(0.4);
    vector[0] = 0.42;
    expect(filter.update(vector, 30)[0]).toBeLessThan(0.42);
    vector[0] = NaN;
    expect(filter.update(vector, 60)[0]).toBeNaN();
    vector[0] = 0.8;
    expect(filter.update(vector, 90)[0]).toBeCloseTo(0.8);
  });

  it("resets a challenger on interruption and rotates only eligible alternatives", () => {
    const stabilizer = new VectorStabilizer({ margin: 3, holdMs: 100 });
    const active = result("active", 88);
    const other = result("other", 92);
    expect(stabilizer.update([active], 0, true).pending).toBe(true);
    expect(stabilizer.update([active], 100, true).changed).toBe(true);
    stabilizer.update([other, active], 140, true);
    stabilizer.update([active], 190, true);
    stabilizer.update([other, active], 220, true);
    expect(stabilizer.update([other, active], 300, true).changed).toBe(false);
    expect(stabilizer.update([other, active], 320, true).result?.template.id).toBe("other");
    const fresh = result("fresh", 96);
    const recent = result("active", 97);
    stabilizer.update([recent, fresh, other], 380, true);
    expect(stabilizer.update([recent, fresh, other], 480, true).result?.template.id).toBe("fresh");
  });
});
