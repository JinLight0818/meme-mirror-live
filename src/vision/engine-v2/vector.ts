import type { FaceBox, Observation, Point3, RawFace, RawHand, RawObservation, RawPose } from "../../types";
import { extractObservation, handAnatomicalSide } from "../features";

export const VECTOR_FEATURE_MODEL = "mediapipe-tasks-1.2.3/features-6";

/** Missing coordinates are NaN in memory and null on disk. Zero is a measured value. */
export type FeatureVector = Float32Array;
export type SerializedVector = (number | null)[];

const BLENDSHAPES = [
  "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight",
  "cheekPuff", "cheekSquintLeft", "cheekSquintRight",
  "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft", "eyeLookDownRight",
  "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight",
  "eyeLookUpLeft", "eyeLookUpRight", "eyeSquintLeft", "eyeSquintRight", "eyeWideLeft", "eyeWideRight",
  "jawForward", "jawLeft", "jawOpen", "jawRight", "mouthClose", "mouthDimpleLeft", "mouthDimpleRight",
  "mouthFrownLeft", "mouthFrownRight", "mouthFunnel", "mouthLeft",
  "mouthLowerDownLeft", "mouthLowerDownRight", "mouthPressLeft", "mouthPressRight", "mouthPucker",
  "mouthRight", "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper",
  "mouthSmileLeft", "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight",
  "mouthUpperUpLeft", "mouthUpperUpRight", "noseSneerLeft", "noseSneerRight",
];

const BODY_SIDE_SIZE = 10; // elbow, shoulder, wrist x/y, hip, knee
const BODY_FIXED_SIZE = 4; // shoulder tilt and shoulder-to-hip center direction
const HAND_SIZE = 13; // wrist x/y, five curls, index direction xyz, thumb direction xyz
const HEAD_START = BLENDSHAPES.length;
export const FACE_START = 0;
export const BODY_START = HEAD_START + 3;
export const HANDS_START = BODY_START + 2 * BODY_SIDE_SIZE + BODY_FIXED_SIZE;
export const VECTOR_SIZE = HANDS_START + 2 * HAND_SIZE;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const finitePoint = (point: Point3 | undefined): point is Point3 =>
  !!point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);

const visiblePoint = (point: Point3 | undefined): point is Point3 =>
  finitePoint(point) && (point.visibility ?? 1) >= 0.5 &&
  point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;

// MediaPipe hand landmarks report visibility 0, so a visibility gate drops every hand.
// For hands only the coordinates decide.
const handPoint = (point: Point3 | undefined): point is Point3 =>
  finitePoint(point) && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;

function bounds(points: Point3[], requireVisible = false): FaceBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (requireVisible ? !visiblePoint(p) : !finitePoint(p)) continue;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (maxX <= minX || maxY <= minY) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function boxArea(box: FaceBox | null): number {
  return box ? box.w * box.h : 0;
}

function primaryPerson(raw: RawObservation, aspect: number, given?: Observation): RawObservation {
  if (raw.faces.length <= 1 && raw.poses.length <= 1) return raw;
  // Reuse the live association of each detected face with its pose and hands.
  const people = raw.faces.length ? (given ?? extractObservation(raw, aspect)).people ?? [] : [];
  const assigned = new Set<number>();
  let largestWithFace: RawObservation | undefined;
  let largest: RawPose | undefined;
  let largestArea = 0;
  for (const person of people) {
    if (person.poseIndex !== null) assigned.add(person.poseIndex);
    // A tightly cropped face may have no body box. Compare it to an estimated
    // upper-body footprint instead of making any detected body win by default.
    const area = Math.max(boxArea(person.bodyBox), 4 * boxArea(person.faceBox));
    if (area > largestArea) {
      largestArea = area;
      largestWithFace = person.observation.raw;
    }
  }
  for (let i = 0; i < raw.poses.length; i++) {
    if (assigned.has(i)) continue;
    const pose = raw.poses[i];
    const area = boxArea(bounds(pose.points, true));
    if (area > largestArea) {
      largestArea = area;
      largest = pose;
      largestWithFace = undefined;
    }
  }
  if (largestWithFace) return largestWithFace;
  const hands = largest ? raw.hands.filter(({ points }) => {
    const palm = points[0];
    if (!finitePoint(palm)) return false;
    return [15, 16].some((i) => {
      const wrist = largest.points[i];
      return visiblePoint(wrist) && Math.hypot((palm.x - wrist.x) * aspect, palm.y - wrist.y) <= 0.15;
    });
  }) : [];
  return { faces: [], poses: largest ? [largest] : [], hands };
}

function writeFace(vector: FeatureVector, face: RawFace): void {
  for (let i = 0; i < BLENDSHAPES.length; i++) {
    const value = face.blendshapes[BLENDSHAPES[i]];
    if (Number.isFinite(value)) vector[i] = clamp(value, 0, 1);
  }

  // MediaPipe emits a row-major 4x4 rigid face transform with uniform scale.
  // The rotation component gives pitch about X, yaw about Y, roll about Z.
  const matrix = face.matrix;
  if (!matrix || matrix.length !== 16 || !matrix.every(Number.isFinite)) return;
  const [r00, r01, , , r10, r11, , , r20, r21, r22] = matrix;
  const columnLength = Math.hypot(r00, r10, r20);
  if (columnLength < 1e-6) return;
  const horizontal = Math.hypot(r00, r10);
  const roll = horizontal > 1e-6 ? Math.atan2(r10, r00) : Math.atan2(-r01, r11);
  const yaw = Math.atan2(-r20, horizontal);
  const pitch = horizontal > 1e-6 ? Math.atan2(r21, r22) : 0;
  vector[HEAD_START] = roll / Math.PI;
  vector[HEAD_START + 1] = yaw / Math.PI;
  vector[HEAD_START + 2] = pitch / Math.PI;
}

function writeAngle(vector: FeatureVector, offset: number, ax: number, ay: number, bx: number, by: number): void {
  const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by);
  if (lengths < 1e-12) return;
  vector[offset] = (ax * by - ay * bx) / lengths;
  vector[offset + 1] = (ax * bx + ay * by) / lengths;
}

function writeJoint(
  vector: FeatureVector, offset: number, aspect: number,
  a: Point3 | undefined, joint: Point3 | undefined, b: Point3 | undefined,
): void {
  if (visiblePoint(a) && visiblePoint(joint) && visiblePoint(b)) {
    writeAngle(vector, offset, (a.x - joint.x) * aspect, a.y - joint.y, (b.x - joint.x) * aspect, b.y - joint.y);
  }
}

function writeBody(vector: FeatureVector, pose: RawPose, aspect: number): void {
  const points = pose.points;
  const left = points[11];
  const right = points[12];
  const shouldersVisible = visiblePoint(left) && visiblePoint(right);
  const width = shouldersVisible ? Math.hypot((right.x - left.x) * aspect, right.y - left.y) : 0;
  const centerX = shouldersVisible ? (left.x + right.x) / 2 : 0;
  const centerY = shouldersVisible ? (left.y + right.y) / 2 : 0;
  const fixed = BODY_START + 2 * BODY_SIDE_SIZE;

  for (let side = 0; side < 2; side++) {
    const offset = BODY_START + side * BODY_SIDE_SIZE;
    const shoulder = points[11 + side];
    const elbow = points[13 + side];
    const wrist = points[15 + side];
    const hip = points[23 + side];
    const knee = points[25 + side];
    const ankle = points[27 + side];
    writeJoint(vector, offset, aspect, shoulder, elbow, wrist);
    if (visiblePoint(shoulder) && visiblePoint(elbow)) {
      writeAngle(vector, offset + 2, 0, 1, (elbow.x - shoulder.x) * aspect, elbow.y - shoulder.y);
    }
    if (width > 1e-6 && visiblePoint(wrist)) {
      vector[offset + 4] = Math.tanh(((wrist.x - centerX) * aspect) / width);
      vector[offset + 5] = Math.tanh((wrist.y - centerY) / width);
    }
    writeJoint(vector, offset + 6, aspect, shoulder, hip, knee);
    writeJoint(vector, offset + 8, aspect, hip, knee, ankle);
  }

  // Pick the anatomical vector's usual screen orientation so frontal shoulders
  // have cos(tilt) near +1. Reflection reverses its vertical component.
  if (!shouldersVisible) return;
  writeAngle(vector, fixed, 1, 0, (left.x - right.x) * aspect, left.y - right.y);
  const leftHip = points[23];
  const rightHip = points[24];
  if (visiblePoint(leftHip) && visiblePoint(rightHip)) {
    writeAngle(vector, fixed + 2, 0, 1, ((leftHip.x + rightHip.x) / 2 - centerX) * aspect,
      (leftHip.y + rightHip.y) / 2 - centerY);
  }
}

function bend(a: Point3, joint: Point3, b: Point3, aspect: number): number {
  const ax = (a.x - joint.x) * aspect;
  const ay = a.y - joint.y;
  const az = (a.z - joint.z) * aspect;
  const bx = (b.x - joint.x) * aspect;
  const by = b.y - joint.y;
  const bz = (b.z - joint.z) * aspect;
  const denominator = Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz);
  if (denominator < 1e-9) return NaN;
  const cosine = clamp((ax * bx + ay * by + az * bz) / denominator, -1, 1);
  return 1 - Math.acos(cosine) / Math.PI;
}

function writeDirection(vector: FeatureVector, offset: number, a: Point3, b: Point3, aspect: number): void {
  if (!finitePoint(a) || !finitePoint(b)) return;
  const dx = (b.x - a.x) * aspect;
  const dy = b.y - a.y;
  const dz = (b.z - a.z) * aspect;
  const length = Math.hypot(dx, dy, dz);
  if (length < 1e-6) return;
  vector[offset] = dx / length;
  vector[offset + 1] = dy / length;
  vector[offset + 2] = dz / length;
}

function writeHand(vector: FeatureVector, offset: number, hand: RawHand, face: FaceBox | null, aspect: number): void {
  const points = hand.points;
  const wrist = points[0];
  if (!handPoint(wrist)) return;
  if (face && face.h > 1e-6) {
    vector[offset] = Math.tanh(((wrist.x - face.x - face.w / 2) * aspect) / face.h);
    vector[offset + 1] = Math.tanh((wrist.y - face.y - face.h / 2) / face.h);
  }

  for (let finger = 0; finger < 5; finger++) {
    const start = 1 + finger * 4;
    const [a, b, c, d] = points.slice(start, start + 4);
    if (finitePoint(a) && finitePoint(b) && finitePoint(c) && finitePoint(d)) {
      vector[offset + 2 + finger] = (bend(a, b, c, aspect) + bend(b, c, d, aspect)) / 2;
    }
  }
  writeDirection(vector, offset + 7, points[5], points[8], aspect);
  writeDirection(vector, offset + 10, points[1], points[4], aspect);
}

function handSlots(hands: RawHand[], face: FaceBox | null, pose: RawPose | undefined, aspect: number): (RawHand | undefined)[] {
  const slots: (RawHand | undefined)[] = [undefined, undefined];
  const unresolved: RawHand[] = [];
  for (const hand of hands) {
    if (hand.points.length < 21 || !handPoint(hand.points[0])) continue;
    const wrist = hand.points[0];
    const left = pose?.points[15];
    const right = pose?.points[16];
    const label = handAnatomicalSide(hand);
    let side = label === "left" ? 0 : label === "right" ? 1 : -1;
    if (visiblePoint(left) && visiblePoint(right)) {
      const distanceLeft = Math.hypot((wrist.x - left.x) * aspect, wrist.y - left.y);
      const distanceRight = Math.hypot((wrist.x - right.x) * aspect, wrist.y - right.y);
      if (Math.abs(distanceLeft - distanceRight) > 0.035 && Math.min(distanceLeft, distanceRight) < 0.12) {
        side = distanceLeft < distanceRight ? 0 : 1;
      }
    }
    if (side < 0 || slots[side]) unresolved.push(hand);
    else slots[side] = hand;
  }
  for (const hand of unresolved) {
    const side = hand.points[0].x >= (face ? face.x + face.w / 2 : 0.5) ? 0 : 1;
    if (!slots[side]) slots[side] = hand;
    else if (!slots[1 - side]) slots[1 - side] = hand;
  }
  return slots;
}

export function extractVector(
  raw: RawObservation,
  aspect: number,
  options: { observation?: Observation; handsAgeMs?: number } = {},
): FeatureVector | null {
  const person = primaryPerson(raw, aspect, options.observation);
  const face = person.faces[0];
  const pose = person.poses[0];
  const vector = new Float32Array(VECTOR_SIZE).fill(NaN);
  if (face) writeFace(vector, face);
  if (pose) writeBody(vector, pose, aspect);
  // A hands-only image is not a catalog row. If either face or pose is
  // comparable, hands can provide additional evidence for the same person.
  if (!vector.subarray(0, HANDS_START).some(Number.isFinite)) return null;
  if (person.hands.length && (options.handsAgeMs ?? 0) <= 300) {
    const faceBox = face ? bounds(face.points) : null;
    const slots = handSlots(person.hands, faceBox, pose, aspect);
    for (let side = 0; side < slots.length; side++) {
      const hand = slots[side];
      if (hand) writeHand(vector, HANDS_START + side * HAND_SIZE, hand, faceBox, aspect);
    }
  }
  return vector;
}

const mirrorIndex = new Uint8Array(VECTOR_SIZE);
const mirrorSign = new Int8Array(VECTOR_SIZE).fill(1);
for (let i = 0; i < VECTOR_SIZE; i++) mirrorIndex[i] = i;
for (let i = 0; i < BLENDSHAPES.length; i++) {
  const name = BLENDSHAPES[i];
  const opposite = name.endsWith("Left") ? name.replace(/Left$/, "Right") : name.replace(/Right$/, "Left");
  const index = BLENDSHAPES.indexOf(opposite);
  if (index >= 0) mirrorIndex[i] = index;
}
mirrorSign[HEAD_START] = -1;
mirrorSign[HEAD_START + 1] = -1;

for (let side = 0; side < 2; side++) {
  const body = BODY_START + side * BODY_SIDE_SIZE;
  const oppositeBody = BODY_START + (1 - side) * BODY_SIDE_SIZE;
  for (let i = 0; i < BODY_SIDE_SIZE; i++) mirrorIndex[body + i] = oppositeBody + i;
  for (const i of [0, 2, 4, 6, 8]) mirrorSign[body + i] = -1;

  const hand = HANDS_START + side * HAND_SIZE;
  const oppositeHand = HANDS_START + (1 - side) * HAND_SIZE;
  for (let i = 0; i < HAND_SIZE; i++) mirrorIndex[hand + i] = oppositeHand + i;
  for (const i of [0, 7, 10]) mirrorSign[hand + i] = -1;
}
mirrorSign[HANDS_START - 4] = -1;
mirrorSign[HANDS_START - 2] = -1;

export function mirrorVector(vector: FeatureVector): FeatureVector {
  return Float32Array.from(mirrorIndex, (index, i) => vector[index] * mirrorSign[i]);
}

export function serializeVector(vector: FeatureVector): SerializedVector {
  return Array.from(vector, (value) => Number.isFinite(value) ? Number(value.toFixed(5)) : null);
}

export function deserializeVector(value: unknown): FeatureVector | null {
  if (!Array.isArray(value) || value.length !== VECTOR_SIZE ||
    !value.every((entry) => entry === null || (typeof entry === "number" && Number.isFinite(entry) && Math.abs(entry) <= 1))) {
    return null;
  }
  const vector = Float32Array.from(value, (entry) => entry === null ? NaN : entry);
  return vector.subarray(0, HANDS_START).some(Number.isFinite) ? vector : null;
}
