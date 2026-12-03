import { extractObservation } from "../vision/features";
import type { FaceBox, Observation, Point3, RawFace, RawHand, RawObservation } from "../types";

export interface DuoFrame {
  people: [Observation, Observation];
}

function faceBox(points: Point3[]): FaceBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function center(box: FaceBox): { x: number; y: number } {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

function closestIndex(target: { x: number; y: number }, points: Array<{ x: number; y: number }>, aspect: number): number {
  let best = -1;
  let bestDistance = Infinity;
  points.forEach((p, i) => {
    const d = distance(target, p, aspect);
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  });
  return best;
}

/**
 * Split a two-person frame into two independent observations. P1 is the
 * left-most face as seen in the raw camera image; P2 is the right-most. This is
 * deterministic across mirroring because the preview mirror is applied in CSS
 * only, after detection.
 */
export function splitDuoFrame(raw: RawObservation, aspect: number, capturedAt = 0): DuoFrame | null {
  const faces = raw.faces
    .map((face) => ({ face, box: faceBox(face.points) }))
    .filter((f): f is { face: RawFace; box: FaceBox } => !!f.box)
    .sort((a, b) => a.box.x - b.box.x)
    .slice(0, 2);
  if (faces.length < 2) return null;

  const poses = raw.poses
    .map((p) => ({ points: p.points, score: p.points.reduce((sum, pt) => sum + (pt.visibility ?? 0), 0) / Math.max(1, p.points.length) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);
  const handOwners = raw.hands.map((hand) => {
    const wrist = hand.points[0];
    if (!wrist) return 0;
    const centers = faces.map((f) => center(f.box));
    return closestIndex(wrist, centers, aspect);
  });

  const people = faces.map((face, i) => {
    const c = center(face.box);
    const poseCandidates = poses.filter((p) => {
      const nose = p.points[0];
      const shoulderMid = p.points[11] && p.points[12]
        ? { x: (p.points[11].x + p.points[12].x) / 2, y: (p.points[11].y + p.points[12].y) / 2 }
        : nose;
      return !!shoulderMid && distance(c, shoulderMid, aspect) < 0.5;
    });
    const pose = poseCandidates[0] ?? poses[i];
    const hands: RawHand[] = raw.hands.filter((_, handIndex) => handOwners[handIndex] === i);
    return extractObservation(
      {
        faces: [face.face],
        poses: pose ? [{ points: pose.points }] : [],
        hands,
      },
      aspect,
      capturedAt,
      [`Тоглогч ${i + 1}`],
    );
  });

  return { people: [people[0], people[1]] };
}

export function duoReady(raw: RawObservation | null | undefined): boolean {
  if (!raw) return false;
  const faces = raw.faces.filter((face) => !!faceBox(face.points)).length;
  return faces >= 2;
}

/**
 * Prefer A3's session-local person split when it is present; otherwise derive
 * two independent observations from the raw landmarks. This keeps A4 usable on
 * the base branch and automatically upgrades when A3 lands.
 */
export function duoPair(observation: Observation): [Observation, Observation] | null {
  const withPeople = observation as Observation & { people?: Array<{ observation: Observation }> };
  if (Array.isArray(withPeople.people) && withPeople.people.length >= 2) {
    return [withPeople.people[0].observation, withPeople.people[1].observation];
  }
  const split = splitDuoFrame(observation.raw, observation.aspect, observation.capturedAt);
  return split?.people ?? null;
}

export function duoReadyFor(observation: Observation | null | undefined): boolean {
  if (!observation) return false;
  const withPeople = observation as Observation & { people?: unknown[] };
  if (Array.isArray(withPeople.people) && withPeople.people.length >= 2) return true;
  return duoReady(observation.raw);
}
