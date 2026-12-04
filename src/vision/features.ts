import { handFreshness } from "./performance";
import type {
  FaceBox,
  Observation,
  PersonObservation,
  Point3,
  QualityMap,
  RawFace,
  RawHand,
  RawObservation,
  RawPose,
  SignalKey,
  SignalMap,
} from "../types";

/**
 * Bump this whenever a signal's meaning, range or normalisation changes. The
 * catalog extractor and the live runtime must use the same identifier.
 *
 * features-4:
 * - hand zones are mutually exclusive (nearest zone wins instead of "any
 *   landmark in a broad list");
 * - hands and poses are associated with the correct face before signals are
 *   merged, so a second person's hand cannot modify the largest face.
 */
export const FEATURE_MODEL = "mediapipe-tasks-1.2.3/features-6";

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const dist2 = (a: Point3, b: Point3, aspect: number) => {
  const dx = (a.x - b.x) * aspect;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
};
const midpoint = (a: Point3, b: Point3): Point3 => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
  z: (a.z + b.z) / 2,
});
const visible = (p: Point3 | undefined, threshold = 0.45) =>
  !!p && (p.visibility === undefined || p.visibility >= threshold);

function angleAt(a: Point3, b: Point3, c: Point3, aspect: number): number {
  const v1x = (a.x - b.x) * aspect;
  const v1y = a.y - b.y;
  const v2x = (c.x - b.x) * aspect;
  const v2y = c.y - b.y;
  const n1 = Math.hypot(v1x, v1y);
  const n2 = Math.hypot(v2x, v2y);
  if (n1 < 1e-6 || n2 < 1e-6) return Math.PI;
  return Math.acos(clamp((v1x * v2x + v1y * v2y) / (n1 * n2), -1, 1));
}

function safePoint(points: Point3[], index: number): Point3 | undefined {
  return points[index];
}

function faceBoxOf(points: Point3[]): FaceBox | null {
  if (!points.length) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (maxX <= minX || maxY <= minY) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function faceArea(box: FaceBox | null): number {
  return box ? box.w * box.h : 0;
}

const boxCenter = (box: FaceBox) => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });

function pointBoxDistance(p: Point3, box: FaceBox, aspect: number): number {
  const x = p.x * aspect;
  const left = box.x * aspect;
  const right = (box.x + box.w) * aspect;
  const dx = x < left ? left - x : x > right ? x - right : 0;
  const dy = p.y < box.y ? box.y - p.y : p.y > box.y + box.h ? p.y - (box.y + box.h) : 0;
  return Math.hypot(dx, dy);
}

function boxIoU(a: FaceBox, b: FaceBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function blendshapeMap(face: RawFace): Record<string, number> {
  return face.blendshapes ?? {};
}

function faceExpression(
  face: RawFace,
  aspect: number,
  box: FaceBox,
  quality: number,
  signals: SignalMap,
  qualities: QualityMap,
) {
  const bs = blendshapeMap(face);
  const get = (name: string) => clamp(bs[name] ?? 0, 0, 1);
  const hasBlendshapes = Object.keys(bs).length > 0;

  const smile = (get("mouthSmileLeft") + get("mouthSmileRight")) / 2;
  const frown = (get("mouthFrownLeft") + get("mouthFrownRight")) / 2;
  const mouthOpen = get("jawOpen");
  const pucker = get("mouthPucker");
  const browRaise = clamp(0.7 * get("browInnerUp") + 0.3 * ((get("browOuterUpLeft") + get("browOuterUpRight")) / 2));
  const eyeOpen = 1 - (get("eyeBlinkLeft") + get("eyeBlinkRight")) / 2;

  const points = face.points;
  const leftEyeOuter = safePoint(points, 33);
  const rightEyeOuter = safePoint(points, 263);
  const leftCorner = safePoint(points, 61);
  const rightCorner = safePoint(points, 291);
  const mouthCenter = midpoint(
    safePoint(points, 13) ?? leftCorner ?? { x: 0, y: 0, z: 0 },
    safePoint(points, 14) ?? rightCorner ?? { x: 0, y: 0, z: 0 },
  );

  const faceWidth = Math.max(1e-6, box.w * aspect);
  const eyeMid = leftEyeOuter && rightEyeOuter ? midpoint(leftEyeOuter, rightEyeOuter) : null;

  if (hasBlendshapes) {
    signals.smile = clamp(smile);
    signals.frown = clamp(frown);
    signals.mouthOpen = clamp(mouthOpen);
    signals.pucker = clamp(pucker);
    signals.browRaise = clamp(browRaise);
    signals.eyeOpen = clamp(eyeOpen);
  } else if (leftCorner && rightCorner && eyeMid) {
    const cornerMidY = (leftCorner.y + rightCorner.y) / 2;
    signals.smile = clamp((mouthCenter.y - cornerMidY) / Math.max(1e-6, box.h / 4) + 0.45);
    signals.mouthOpen = clamp((Math.abs(leftCorner.y - rightCorner.y) / Math.max(1e-6, box.h)) * 2);
    signals.eyeOpen = 0.6;
    signals.browRaise = 0.3;
  }

  if (leftEyeOuter && rightEyeOuter) {
    const angle = Math.atan2(rightEyeOuter.y - leftEyeOuter.y, (rightEyeOuter.x - leftEyeOuter.x) * aspect);
    signals.headTilt = clamp(angle / (Math.PI / 3), -1, 1);
  } else if (eyeMid && mouthCenter) {
    const angle = Math.atan2(mouthCenter.x - eyeMid.x, Math.max(1e-6, eyeMid.y - mouthCenter.y));
    signals.headTilt = clamp(angle / (Math.PI / 3), -1, 1);
  }

  for (const key of ["smile", "frown", "mouthOpen", "pucker", "browRaise", "eyeOpen", "headTilt"] as SignalKey[]) {
    if (signals[key] !== undefined) qualities[key] = quality;
  }

  // Geometry adds redundancy only when the blendshape smile is not decisive.
  // Blending it unconditionally used to pull a clear smile toward the neutral
  // geometry value and hid real differences during close comparisons.
  if (leftCorner && rightCorner && eyeMid && (!hasBlendshapes || (signals.smile ?? 0) < 0.35)) {
    const geo = clamp((mouthCenter.y - (leftCorner.y + rightCorner.y) / 2) / (box.h * 0.18) + 0.5);
    signals.smile = clamp(0.6 * (signals.smile ?? geo) + 0.4 * geo);
    qualities.smile = quality * 0.9;
  }
  return { faceWidth };
}

interface HandZones {
  cheek: number;
  mouth: number;
  chin: number;
  ear: number;
  forehead: number;
  nose: number;
  pointing: number;
  palmOpen: number;
  quality: number;
  /** True when at least one fingertip is near the face, so zero zones are meaningful. */
  nearFace: boolean;
}

const HAND_ZONE_SPECS: {
  name: keyof Pick<HandZones, "cheek" | "mouth" | "chin" | "ear" | "forehead" | "nose">;
  points: number[];
  /** Distance in face-width units at which the zone is fully away. */
  radius: number;
}[] = [
  { name: "cheek", points: [50, 280, 127, 356, 116, 345], radius: 0.34 },
  { name: "mouth", points: [13, 14, 61, 291], radius: 0.22 },
  { name: "chin", points: [152, 175, 199], radius: 0.24 },
  { name: "ear", points: [234, 454], radius: 0.3 },
  { name: "forehead", points: [10, 151, 9, 8], radius: 0.3 },
  { name: "nose", points: [1, 2, 4, 5, 6], radius: 0.2 },
];

function handSignals(hand: RawHand, face: RawFace, box: FaceBox, aspect: number): HandZones | null {
  const p = hand.points;
  if (p.length < 21) return null;
  const faceWidth = Math.max(1e-6, box.w * aspect);
  const indexTip = p[8];
  const middleTip = p[12];
  const ringTip = p[16];
  const pinkyTip = p[20];
  const thumbTip = p[4];
  const wrist = p[0];
  if (!indexTip || !middleTip || !wrist) return null;

  const fingertips = [thumbTip, indexTip, middleTip, ringTip, pinkyTip].filter((x): x is Point3 => !!x);
  const palmPoints = [p[0], p[5], p[9], p[13], p[17]].filter((x): x is Point3 => !!x);
  const contactPoints = fingertips.length ? fingertips : palmPoints;
  if (!contactPoints.length) return null;

  const distances: Record<string, number> = {};
  for (const zone of HAND_ZONE_SPECS) {
    let best = Infinity;
    for (const tip of contactPoints) {
      for (const idx of zone.points) {
        const target = safePoint(face.points, idx);
        if (!target) continue;
        best = Math.min(best, dist2(tip, target, aspect) / faceWidth);
      }
    }
    distances[zone.name] = best;
  }
  const nearest = Math.min(...Object.values(distances).filter((d) => Number.isFinite(d)));

  const zones = {} as Record<string, number>;
  for (const zone of HAND_ZONE_SPECS) {
    const d = distances[zone.name];
    if (!Number.isFinite(d)) {
      zones[zone.name] = 0;
      continue;
    }
    // A finger can only be at one place. Proximity alone let a cheek touch
    // score highly for mouth/chin too; the separation factor makes the nearest
    // anatomical zone win unless two zones are genuinely within a fingertip.
    const proximity = clamp(1 - d / zone.radius);
    const separation = clamp(1 - (d - nearest) / 0.16);
    zones[zone.name] = proximity * separation;
  }

  const span = dist2(wrist, middleTip, aspect);
  const handQuality = clamp(0.55 * hand.score + 0.45 * clamp(span * 6));

  const extended = (tip: Point3, pip: Point3) => (dist2(tip, wrist, aspect) > dist2(pip, wrist, aspect) * 1.08 ? 1 : 0);
  const indexExt = extended(p[8], p[6]);
  const middleExt = extended(p[12], p[10]);
  const ringExt = extended(p[16], p[14]);
  const pinkyExt = extended(p[20], p[18]);
  const pointing = indexExt && !middleExt && !ringExt && !pinkyExt ? 1 : 0;
  const palmOpen = indexExt && middleExt && ringExt && pinkyExt ? 1 : 0;

  return {
    cheek: clamp(zones.cheek ?? 0),
    mouth: clamp(zones.mouth ?? 0),
    chin: clamp(zones.chin ?? 0),
    ear: clamp(zones.ear ?? 0),
    forehead: clamp(zones.forehead ?? 0),
    nose: clamp(zones.nose ?? 0),
    pointing,
    palmOpen,
    quality: handQuality,
    nearFace: Math.max(...Object.values(zones).map((v) => clamp(v))) > 0.2,
  };
}

function poseBodyBox(points: Point3[]): FaceBox | null {
  if (!points.length) return null;
  const indices = [0, 2, 5, 7, 8, 11, 12, 13, 14, 23, 24, 25, 26, 27, 28];
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let any = false;
  for (const idx of indices) {
    const p = points[idx];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.visibility !== undefined && p.visibility < 0.25) continue;
    any = true;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (!any || maxX <= minX || maxY <= minY) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function poseSignals(pose: RawPose, aspect: number, signals: SignalMap, qualities: QualityMap) {
  const p = pose.points;
  if (p.length < 33) return { bodyVisible: false, poseQuality: 0, legVisible: 0, fullBody: 0 };
  const lShoulder = p[11];
  const rShoulder = p[12];
  const lHip = p[23];
  const rHip = p[24];
  const lWrist = p[15];
  const rWrist = p[16];
  const lElbow = p[13];
  const rElbow = p[14];
  const lKnee = p[25];
  const rKnee = p[26];
  const lAnkle = p[27];
  const rAnkle = p[28];

  const shouldersVisible = visible(lShoulder) && visible(rShoulder) ? 1 : 0;
  const hipsVisible = visible(lHip) && visible(rHip) ? 1 : 0;
  const bodyVisible = shouldersVisible === 1;
  const poseQuality = clamp((shouldersVisible ? 0.6 : 0) + (hipsVisible ? 0.25 : 0) + 0.15);
  if (!bodyVisible) return { bodyVisible: false, poseQuality: 0, legVisible: 0, fullBody: 0 };

  const shoulderMid = midpoint(lShoulder, rShoulder);
  const hipMid = hipsVisible ? midpoint(lHip, rHip) : { x: shoulderMid.x, y: shoulderMid.y + 0.2, z: shoulderMid.z };
  const torso = Math.max(1e-6, dist2(shoulderMid, hipMid, aspect));

  const raiseValue = (wrist: Point3 | undefined) => {
    if (!wrist || !visible(wrist, 0.3)) return undefined;
    return clamp(((shoulderMid.y - wrist.y) / torso + 0.5) / 1.5, 0, 1);
  };
  const lRaise = raiseValue(lWrist);
  const rRaise = raiseValue(rWrist);
  if (lRaise !== undefined || rRaise !== undefined) {
    const v = Math.max(lRaise ?? 0, rRaise ?? 0);
    signals.armRaise = v;
    qualities.armRaise = poseQuality;
    const both = (lRaise ?? 0) > 0.62 && (rRaise ?? 0) > 0.62 ? 1 : 0;
    signals.handsBothRaised = both;
    qualities.handsBothRaised = poseQuality;
    signals.handRaised = v > 0.62 ? 1 : 0;
    qualities.handRaised = poseQuality;
  }

  // Sideways extension (e.g. dab) and a hand crossing the chest/face.
  if (lWrist && rWrist && lElbow && rElbow) {
    const sides: { shoulder: Point3; elbow: Point3; wrist: Point3 }[] = [
      { shoulder: lShoulder, elbow: lElbow, wrist: lWrist },
      { shoulder: rShoulder, elbow: rElbow, wrist: rWrist },
    ];
    let extended = 0;
    for (const side of sides) {
      if (!visible(side.wrist, 0.3) || !visible(side.elbow, 0.3)) continue;
      const straight = clamp((angleAt(side.shoulder, side.elbow, side.wrist, aspect) - 2.25) / 0.65);
      const lateral = Math.abs((side.wrist.x - side.shoulder.x) * aspect) / torso;
      const level = Math.abs(side.wrist.y - side.shoulder.y) / torso;
      // Elevation from horizontal: full credit up to 60°, none at 90° (an arm straight
      // overhead is armRaise, not a side extension). The old `1 - level / 0.65` term
      // cut every arm above ~25°, so a diagonal dab arm never counted (B4).
      const sideways = clamp((Math.PI / 2 - Math.atan2(level, lateral)) / (Math.PI / 6));
      extended = Math.max(extended, straight * clamp(lateral / 0.65) * sideways);
    }
    if (extended > 0.2) {
      signals.armExtendedSide = clamp(extended);
      qualities.armExtendedSide = poseQuality;
    }
    const across = Math.min(
      dist2(lWrist, rShoulder, aspect) / torso,
      dist2(rWrist, lShoulder, aspect) / torso,
    );
    if (across < 0.8) {
      signals.handAcrossChest = clamp(1 - across / 0.8);
      qualities.handAcrossChest = poseQuality;
    }
  }

  if (lWrist && rWrist && lKnee && rKnee) {
    const d = Math.min(dist2(lWrist, lKnee, aspect) / torso, dist2(rWrist, rKnee, aspect) / torso);
    if (d < 0.8) {
      signals.handsOnKnees = clamp(1 - d / 0.8);
      qualities.handsOnKnees = poseQuality;
    }
  }
  const nose = p[0];
  if (nose && (lWrist || rWrist)) {
    const headTargets = [p[0], p[2], p[5], p[7], p[8]].filter((x): x is Point3 => !!x);
    let best = Infinity;
    for (const wrist of [lWrist, rWrist]) {
      if (!wrist) continue;
      for (const target of headTargets) best = Math.min(best, dist2(wrist, target, aspect) / torso);
    }
    if (Number.isFinite(best) && best < 0.65) {
      signals.handToHead = clamp(1 - best / 0.65);
      qualities.handToHead = poseQuality;
    }
  }
  if (lElbow && rElbow && lKnee && rKnee && lAnkle && rAnkle) {
    const kneeL = angleAt(lHip, lKnee, lAnkle, aspect);
    const kneeR = angleAt(rHip, rKnee, rAnkle, aspect);
    const bend = clamp(1 - Math.min(kneeL, kneeR) / Math.PI);
    if (bend > 0.2) {
      signals.kneeBend = bend;
      qualities.kneeBend = poseQuality;
    }
  }

  signals.lean = clamp((shoulderMid.x - hipMid.x) / torso, -1, 1);
  qualities.lean = poseQuality;

  const torsoDx = (shoulderMid.x - hipMid.x) * aspect;
  const torsoDy = shoulderMid.y - hipMid.y;
  signals.torsoAngle = clamp(Math.abs(Math.atan2(torsoDx, Math.max(1e-6, -torsoDy))) / (Math.PI / 2));
  qualities.torsoAngle = poseQuality;

  // Orient the shoulder line from the image-left shoulder to the image-right one.
  // Landmark 12 (the person's right shoulder) sits on the image-left side for a
  // camera-facing person, so the raw atan2 wraps to ±180° and a level pose
  // saturates at ±1 (B2). Mirroring the frame negates the angle, which is what
  // mirrorSignalMap assumes.
  const [imageLeft, imageRight] = rShoulder.x < lShoulder.x ? [rShoulder, lShoulder] : [lShoulder, rShoulder];
  const shoulderAngle = Math.atan2(imageRight.y - imageLeft.y, (imageRight.x - imageLeft.x) * aspect);
  signals.shoulderTilt = clamp(shoulderAngle / (Math.PI / 3), -1, 1);
  qualities.shoulderTilt = poseQuality;

  if (lWrist && rWrist && lHip && rHip) {
    const d = Math.min(
      dist2(lWrist, lHip, aspect) / torso,
      dist2(rWrist, rHip, aspect) / torso,
      visible(lHip) ? dist2(lWrist, rHip, aspect) / torso : Infinity,
      visible(rHip) ? dist2(rWrist, lHip, aspect) / torso : Infinity,
    );
    signals.handsOnHips = clamp(1 - d / 0.55);
    qualities.handsOnHips = poseQuality;
  }

  const kneeVis = Math.max(lKnee?.visibility ?? 0, rKnee?.visibility ?? 0);
  const ankleVis = Math.max(lAnkle?.visibility ?? 0, rAnkle?.visibility ?? 0);
  const ankleInside =
    !!lAnkle && !!rAnkle && lAnkle.y > 0.05 && lAnkle.y < 1.02 && rAnkle.y > 0.05 && rAnkle.y < 1.02;
  const legVisible = ankleInside ? clamp(0.6 * ankleVis + 0.4 * kneeVis) : clamp(kneeVis * 0.5);
  if (legVisible > 0.2) {
    signals.legVisible = legVisible;
    qualities.legVisible = clamp(poseQuality * (0.5 + legVisible * 0.5));
  }
  if (ankleInside && ankleVis > 0.45) {
    signals.fullBody = 1;
    qualities.fullBody = clamp(poseQuality * ankleVis);
  }

  return { bodyVisible, poseQuality, legVisible, fullBody: ankleInside && ankleVis > 0.45 ? 1 : 0 };
}

function mergeHandZones(hands: HandZones[]) {
  const out: Partial<Record<SignalKey, { value: number; quality: number }>> = {};
  const keys: SignalKey[] = ["handCheek", "handMouth", "handChin", "handEar", "handForehead", "handNose"];
  const nearHands = hands.filter((hand) => hand.nearFace);
  for (const [i, key] of keys.entries()) {
    let best = 0;
    let bestQuality = 0;
    for (const hand of hands) {
      const zone = ["cheek", "mouth", "chin", "ear", "forehead", "nose"][i] as keyof HandZones;
      const value = hand[zone] as number;
      if (value > best) {
        best = value;
        bestQuality = hand.quality;
      }
    }
    // When a hand is near the face, all six zones are meaningful: a zero means
    // the visible hand is at another zone, not that the hand is missing.
    // Otherwise the signals stay absent and coverage (not similarity) carries
    // the "hand not visible" doubt.
    if (best > 0.2) {
      out[key] = { value: best, quality: bestQuality };
    } else if (nearHands.length) {
      out[key] = { value: best, quality: Math.max(...nearHands.map((h) => h.quality)) };
    }
  }
  if (hands.length) {
    out.pointing = { value: Math.max(...hands.map((h) => h.pointing)), quality: Math.max(...hands.map((h) => h.quality)) };
    out.palmOpen = { value: Math.max(...hands.map((h) => h.palmOpen)), quality: Math.max(...hands.map((h) => h.quality)) };
  }
  return out;
}

function deriveFrame(
  face: RawFace | null,
  faceBox: FaceBox | null,
  hands: RawHand[],
  pose: RawPose | null,
  aspect: number,
  capturedAt: number,
  raw: RawObservation,
  notes: string[],
): Observation {
  const signals: SignalMap = {};
  const qualities: QualityMap = {};
  const faceQuality = face && faceBox ? clamp(faceBox.h * 2.6) * clamp(face.points.length / 468) : 0;

  if (face && faceBox) faceExpression(face, aspect, faceBox, faceQuality, signals, qualities);

  const handZones: HandZones[] = [];
  if (face && faceBox) {
    for (const hand of hands) {
      const zones = handSignals(hand, face, faceBox, aspect);
      if (zones) handZones.push(zones);
    }
  }
  const merged = mergeHandZones(handZones);
  for (const [key, entry] of Object.entries(merged) as [SignalKey, { value: number; quality: number }][]) {
    signals[key] = entry.value;
    qualities[key] = entry.quality;
  }

  let bodyVisible = false;
  let legVisible = 0;
  let fullBody = 0;
  let poseQualityValue = 0;
  if (pose) {
    const poseResult = poseSignals(pose, aspect, signals, qualities);
    bodyVisible = poseResult.bodyVisible;
    poseQualityValue = poseResult.poseQuality;
    legVisible = poseResult.legVisible;
    fullBody = poseResult.fullBody;
  }

  // Two-hand relation: fingertips close together (Merkel-Raute, heart, prayer).
  if (pose && hands.length >= 2) {
    const s11 = pose.points[11];
    const s12 = pose.points[12];
    const h23 = pose.points[23];
    const h24 = pose.points[24];
    if (s11 && s12 && h23 && h24) {
      const sm = midpoint(s11, s12);
      const hm = midpoint(h23, h24);
      const torso = Math.max(1e-6, dist2(sm, hm, aspect));
      let best = Infinity;
      for (let i = 0; i < hands.length; i++) {
        const a = hands[i].points;
        for (let j = i + 1; j < hands.length; j++) {
          const b = hands[j].points;
          for (const ai of [4, 8, 12, 16, 20]) {
            for (const bi of [4, 8, 12, 16, 20]) {
              if (!a[ai] || !b[bi]) continue;
              best = Math.min(best, dist2(a[ai], b[bi], aspect) / torso);
            }
          }
        }
      }
      if (Number.isFinite(best) && best < 0.9) {
        signals.handsTogether = clamp(1 - best / 0.45);
        const zoneQuality = handZones.length ? Math.min(...handZones.map((h) => h.quality)) : poseQualityValue;
        qualities.handsTogether = clamp(zoneQuality * poseQualityValue);
      }
    }
  }

  // Hand above head/face is useful even when pose is unavailable.
  if (face && faceBox && signals.handRaised === undefined && hands.length) {
    const palms = hands.map((h) => h.points[0]).filter((p): p is Point3 => !!p);
    const faceMid = faceBox.y + faceBox.h / 2;
    const raised = palms.some((p) => p.y < faceMid);
    signals.handRaised = raised ? 1 : 0;
    signals.handsBothRaised = palms.length >= 2 && palms.every((p) => p.y < faceMid) ? 1 : 0;
    qualities.handRaised = faceQuality * 0.75;
    qualities.handsBothRaised = faceQuality * 0.75;
  }

  if (face) notes.push("нүүр илэрсэн");
  if (hands.length) notes.push(`${hands.length} гар илэрсэн`);
  if (bodyVisible) notes.push("мөр илэрсэн");
  if (fullBody) notes.push("бүтэн бие");
  if (legVisible > 0.3 && !fullBody) notes.push("хөл хэсэгчлэн харагдаж байна");

  return {
    capturedAt,
    aspect,
    faceCount: face ? 1 : 0,
    facePresent: !!face,
    faceQuality,
    faceBox,
    bodyVisible,
    handsInFrame: hands.length,
    signals,
    quality: qualities,
    raw,
    notes,
    handLabels: hands.map((h) => h.handedness).filter((x): x is string => !!x),
  };
}

interface FaceSlot {
  index: number;
  face: RawFace;
  box: FaceBox;
  area: number;
  center: { x: number; y: number };
}

interface PoseSlot {
  index: number;
  pose: RawPose;
  box: FaceBox | null;
  center: { x: number; y: number };
  torso: number;
}

function poseSlotsOf(raw: RawObservation, aspect: number): PoseSlot[] {
  return raw.poses.map((pose, index) => {
    const box = poseBodyBox(pose.points);
    const nose = pose.points[0];
    const center = box ? boxCenter(box) : nose ? { x: nose.x, y: nose.y } : { x: 0.5, y: 0.5 };
    const s11 = pose.points[11];
    const s12 = pose.points[12];
    const h23 = pose.points[23];
    const h24 = pose.points[24];
    const torso =
      s11 && s12 && h23 && h24
        ? Math.max(1e-6, dist2(midpoint(s11, s12), midpoint(h23, h24), aspect))
        : Math.max(1e-6, box ? box.h : 0.2);
    return { index, pose, box, center, torso };
  });
}

function assignPoses(faces: FaceSlot[], poses: PoseSlot[], aspect: number): (PoseSlot | null)[] {
  const used = new Set<number>();
  return faces.map((face) => {
    let best: PoseSlot | null = null;
    let bestCost = Infinity;
    for (const pose of poses) {
      if (used.has(pose.index)) continue;
      const nose = pose.pose.points[0];
      const anchor = nose ?? { x: pose.center.x, y: pose.center.y, z: 0 };
      const cost = dist2(anchor, { x: face.center.x, y: face.center.y, z: 0 }, aspect) /
        Math.max(1e-6, face.box.w * aspect, face.box.h);
      if (cost < bestCost) {
        bestCost = cost;
        best = pose;
      }
    }
    if (best && bestCost <= 1.35) {
      used.add(best.index);
      return best;
    }
    return null;
  });
}

function handCost(hand: RawHand, face: FaceSlot, pose: PoseSlot | null, aspect: number): number {
  const faceWidth = Math.max(1e-6, face.box.w * aspect);
  let contact = Infinity;
  for (const idx of [4, 8, 12, 16, 20]) {
    const p = hand.points[idx];
    if (!p) continue;
    contact = Math.min(contact, pointBoxDistance(p, face.box, aspect) / faceWidth);
  }
  if (!Number.isFinite(contact)) contact = 2;

  let wristCost = Infinity;
  if (pose) {
    for (const idx of [15, 16]) {
      const wrist = pose.pose.points[idx];
      const handWrist = hand.points[0];
      if (!wrist || !handWrist || !visible(wrist, 0.25)) continue;
      wristCost = Math.min(wristCost, dist2(handWrist, wrist, aspect) / pose.torso);
    }
  }
  const palm = hand.points[9] ?? hand.points[0];
  const centerCost = palm
    ? dist2(palm, { x: face.center.x, y: face.center.y, z: 0 }, aspect) / faceWidth
    : 2;

  // Touching a face is the strongest evidence. Otherwise a hand near the
  // person's own wrist wins over a hand merely closer to another face by chance.
  return Math.min(contact, 0.55 + 0.7 * wristCost, 0.9 + 0.15 * centerCost);
}

function assignHands(
  hands: RawHand[],
  faces: FaceSlot[],
  poses: (PoseSlot | null)[],
  aspect: number,
): (number | null)[] {
  if (!faces.length) return hands.map(() => null);
  if (faces.length === 1) return hands.map(() => 0);

  const costs = hands.map((hand) => faces.map((face, i) => handCost(hand, face, poses[i], aspect)));
  let best: (number | null)[] = hands.map(() => null);
  let bestCost = Infinity;
  const current: (number | null)[] = [];
  const visit = (handIndex: number) => {
    if (handIndex === hands.length) {
      let sum = 0;
      for (let i = 0; i < hands.length; i++) {
        const faceIndex = current[i];
        sum += faceIndex === null ? 1.45 : costs[i][faceIndex];
      }
      if (sum < bestCost) {
        bestCost = sum;
        best = current.slice();
      }
      return;
    }
    current[handIndex] = null;
    visit(handIndex + 1);
    for (let faceIndex = 0; faceIndex < faces.length; faceIndex++) {
      current[handIndex] = faceIndex;
      visit(handIndex + 1);
    }
  };
  visit(0);
  return best;
}

function personBodyBox(pose: PoseSlot | null): FaceBox | null {
  return pose?.box ?? null;
}

/** Signals whose value comes from hand landmarks; their quality fades as the hands age. */
const HAND_SOURCED_SIGNALS: SignalKey[] = [
  "handCheek",
  "handMouth",
  "handChin",
  "handEar",
  "handForehead",
  "handNose",
  "pointing",
  "palmOpen",
  "handsTogether",
];

function freshenHandSignals(observation: Observation, freshness: number): Observation {
  if (freshness >= 1) return observation;
  const quality: QualityMap = { ...observation.quality };
  for (const key of HAND_SOURCED_SIGNALS) {
    const value = quality[key];
    if (value !== undefined) quality[key] = value * freshness;
  }
  return { ...observation, quality };
}

/**
 * Convert model output to the single shared feature language. Both the browser
 * runtime and the Python catalog extractor implement this same contract.
 */
export function extractObservation(
  raw: RawObservation,
  aspect: number,
  capturedAt = 0,
  notes: string[] = [],
  options: { handsAgeMs?: number } = {},
): Observation {
  const freshness = handFreshness(options.handsAgeMs ?? 0);
  const faces: FaceSlot[] = raw.faces
    .map((face, index) => ({ index, face, box: faceBoxOf(face.points) }))
    .filter((f): f is { index: number; face: RawFace; box: FaceBox } => !!f.box)
    .map((f) => ({ ...f, area: faceArea(f.box), center: boxCenter(f.box) }))
    .sort((a, b) => b.area - a.area);

  const poses = poseSlotsOf(raw, aspect);
  const facePoses = assignPoses(faces, poses, aspect);
  const handAssignments = assignHands(raw.hands, faces, facePoses, aspect);

  const people: PersonObservation[] = faces.map((face, i) => {
    const assignedHands = raw.hands.filter((_, hi) => handAssignments[hi] === i);
    const pose = facePoses[i]?.pose ?? null;
    const personRaw: RawObservation = {
      faces: [face.face],
      hands: assignedHands,
      poses: pose ? [pose] : [],
    };
    const observation = freshenHandSignals(
      deriveFrame(face.face, face.box, assignedHands, pose, aspect, capturedAt, personRaw, []),
      freshness,
    );
    return {
      id: `face-${face.index}`,
      faceIndex: face.index,
      handIndices: raw.hands.map((_, hi) => hi).filter((hi) => handAssignments[hi] === i),
      poseIndex: facePoses[i]?.index ?? null,
      faceBox: face.box,
      bodyBox: personBodyBox(facePoses[i]),
      center: face.center,
      observation,
    };
  });

  const primary = faces[0] ?? null;
  const primaryHands = primary ? raw.hands.filter((_, hi) => handAssignments[hi] === 0) : [];
  // Without a face, preserve the old single-body contract: use the pose with
  // the highest mean visibility rather than whichever pose happened to be first.
  const fallbackPose = raw.poses
    .map((pose) => ({
      pose,
      quality: pose.points.reduce((sum, p) => sum + (p.visibility ?? 0), 0) / Math.max(1, pose.points.length),
    }))
    .sort((a, b) => b.quality - a.quality)[0]?.pose;
  const primaryPose = primary ? facePoses[0]?.pose ?? null : fallbackPose ?? null;
  const globalNotes = notes.slice();
  const global = freshenHandSignals(
    deriveFrame(
      primary?.face ?? null,
      primary?.box ?? null,
      primaryHands,
      primaryPose,
      aspect,
      capturedAt,
      raw,
      globalNotes,
    ),
    freshness,
  );

  if (faces.length > 1) globalNotes.push(`${faces.length} хүн илэрсэн`);
  global.faceCount = faces.length;
  global.people = people;
  global.notes = globalNotes;

  return global;
}

/** Lower-body signals that must not be treated as "wrong" when the legs are simply out of frame. */
export const LOWER_BODY_SIGNALS = ["kneeBend", "handsOnKnees", "legVisible", "fullBody"] as const;

export type LegVisibilityState = "full" | "partial" | "hidden" | "unknown";
export type PostureHint = "seated" | "standing" | "unknown";

export interface FramingAssessment {
  legState: LegVisibilityState;
  posture: PostureHint;
  /**
   * True when lower-body signals are not judgeable in this frame (seated,
   * cropped, or no pose). Non-required lower-body signals should then be
   * excluded from coverage instead of counted as a mismatch.
   */
  lowerBodyNotApplicable: boolean;
  diagnostics: {
    ankleVisibility: number;
    kneeVisibility: number;
    hipVisibility: number;
    /** Hip-knee-ankle angle in radians when both ankles are usable. */
    kneeAngle: number | null;
    /** Knee midpoint below hip midpoint, in torso lengths. */
    kneeDrop: number | null;
    /** Horizontal knee spread from the hips, in torso lengths. */
    kneeSpread: number | null;
  };
}

/**
 * Conservative framing assessment for full-body/hand/face quality.
 *
 * Seated detection is deliberately an approximation: a user behind a desk
 * usually has visible hips and knees but hidden ankles, with thighs roughly
 * horizontal. If the ankles are visible, a bent knee angle also indicates a
 * seated-like posture. Uncertainty stays in `diagnostics`; this is not a
 * posture classifier and never identifies a person.
 */
export function assessFraming(obs: Observation): FramingAssessment {
  const empty: FramingAssessment = {
    legState: "unknown",
    posture: "unknown",
    lowerBodyNotApplicable: true,
    diagnostics: {
      ankleVisibility: 0,
      kneeVisibility: 0,
      hipVisibility: 0,
      kneeAngle: null,
      kneeDrop: null,
      kneeSpread: null,
    },
  };
  const pose = obs.raw.poses
    .map((p) => ({
      p,
      q: p.points.reduce((sum, pt) => sum + (pt.visibility ?? 0), 0) / Math.max(1, p.points.length),
    }))
    .sort((a, b) => b.q - a.q)[0]?.p;
  if (!pose || pose.points.length < 33) return empty;

  const p = pose.points;
  const lHip = safePoint(p, 23);
  const rHip = safePoint(p, 24);
  const lKnee = safePoint(p, 25);
  const rKnee = safePoint(p, 26);
  const lAnkle = safePoint(p, 27);
  const rAnkle = safePoint(p, 28);
  const lShoulder = safePoint(p, 11);
  const rShoulder = safePoint(p, 12);

  const hipVisibility = Math.max(lHip?.visibility ?? 0, rHip?.visibility ?? 0);
  const kneeVisibility = Math.max(lKnee?.visibility ?? 0, rKnee?.visibility ?? 0);
  const ankleVisibility = Math.max(lAnkle?.visibility ?? 0, rAnkle?.visibility ?? 0);
  const hipsVisible = visible(lHip) && visible(rHip);
  const kneesVisible = visible(lKnee, 0.35) || visible(rKnee, 0.35);

  const anklesInside =
    !!lAnkle &&
    !!rAnkle &&
    lAnkle.y > 0.02 &&
    lAnkle.y < 1.02 &&
    rAnkle.y > 0.02 &&
    rAnkle.y < 1.02;
  const anklesUsable = anklesInside && ankleVisibility >= 0.45;

  let legState: LegVisibilityState = "unknown";
  if (anklesUsable) legState = "full";
  else if (hipsVisible && kneesVisible) legState = "partial";
  else if (hipsVisible || kneesVisible) legState = "hidden";

  let kneeAngle: number | null = null;
  if (anklesUsable && lHip && lKnee && lAnkle && rHip && rKnee && rAnkle) {
    const left = angleAt(lHip, lKnee, lAnkle, obs.aspect);
    const right = angleAt(rHip, rKnee, rAnkle, obs.aspect);
    kneeAngle = (left + right) / 2;
  }

  let kneeDrop: number | null = null;
  let kneeSpread: number | null = null;
  if (hipsVisible && kneesVisible && lHip && rHip && lKnee && rKnee) {
    if (lShoulder && rShoulder) {
      const shoulderMid = midpoint(lShoulder, rShoulder);
      const hipMid = midpoint(lHip, rHip);
      const torso = Math.max(1e-6, dist2(shoulderMid, hipMid, obs.aspect));
      const kneeMid = midpoint(lKnee, rKnee);
      kneeDrop = (kneeMid.y - hipMid.y) / torso;
      kneeSpread = Math.abs((kneeMid.x - hipMid.x) * obs.aspect) / torso;
    }
  }

  let posture: PostureHint = "unknown";
  if (legState === "full" && kneeAngle !== null) {
    posture = kneeAngle < 2.05 ? "seated" : "standing";
  } else if (legState === "partial" && kneeDrop !== null && kneeSpread !== null) {
    // Seated behind a desk: thighs roughly horizontal, so the knees are not
    // far below the hips. Standing cropped at the knees has a large drop.
    const horizontalThighs = kneeDrop < 0.75;
    const kneesForward = kneeDrop < 0.3 || kneeSpread > 0.25;
    posture = horizontalThighs && kneesForward ? "seated" : "unknown";
  }

  return {
    legState,
    posture,
    lowerBodyNotApplicable: legState !== "full" || posture === "seated",
    diagnostics: {
      ankleVisibility,
      kneeVisibility,
      hipVisibility,
      kneeAngle,
      kneeDrop,
      kneeSpread,
    },
  };
}

/** Mirrored evaluation is only used for directional signals. */
export function mirrorSignalMap(signals: SignalMap): SignalMap {
  const out: SignalMap = { ...signals };
  for (const key of ["headTilt", "lean", "shoulderTilt"] as SignalKey[]) {
    if (out[key] !== undefined) out[key] = -(out[key] as number);
  }
  return out;
}

export function availableSignal(signals: SignalMap, qualities: QualityMap, key: SignalKey): boolean {
  return signals[key] !== undefined && (qualities[key] ?? 0) >= 0.28;
}

/** Stricter floor for feedback: advice about a hand is safe only when the hand is clearly seen. */
export function reliableSignal(signals: SignalMap, qualities: QualityMap, key: SignalKey): boolean {
  return signals[key] !== undefined && (qualities[key] ?? 0) >= 0.45;
}

export function faceDistanceToFrameEdge(obs: Observation): number {
  if (!obs.faceBox) return 0;
  return Math.min(obs.faceBox.x, 1 - (obs.faceBox.x + obs.faceBox.w), obs.faceBox.y, 1 - (obs.faceBox.y + obs.faceBox.h));
}

export function poseQuality(obs: Observation): number {
  return obs.quality.armRaise ?? obs.quality.legVisible ?? 0;
}

/**
 * Map a full-frame normalized point into a template panel crop. Panel boxes are
 * [x, y, w, h] in the source image, never screen pixels or mirrored preview
 * coordinates. Values outside [0, 1] are intentionally preserved so callers can
 * tell that a landmark is outside the crop.
 */
export function toPanelPoint(point: { x: number; y: number }, box: [number, number, number, number]) {
  return {
    x: (point.x - box[0]) / Math.max(1e-6, box[2]),
    y: (point.y - box[1]) / Math.max(1e-6, box[3]),
  };
}

export function fromPanelPoint(point: { x: number; y: number }, box: [number, number, number, number]) {
  return { x: box[0] + point.x * box[2], y: box[1] + point.y * box[3] };
}

export type AnatomicalSide = "left" | "right" | "unknown";

/**
 * MediaPipe's handedness label already names the subject's hand when the input
 * is not horizontally mirrored. The detector uses the raw video frame; only the
 * CSS preview may be mirrored. `sourceMirrored` therefore describes the image
 * passed to the model, not the preview, and flips the label when it was flipped.
 */
export function handAnatomicalSide(hand: RawHand, sourceMirrored = false): AnatomicalSide {
  const label = String(hand.handedness ?? "").toLowerCase();
  if (label !== "left" && label !== "right") return "unknown";
  const side = label as "left" | "right";
  if (sourceMirrored) return side === "left" ? "right" : "left";
  return side;
}

export function sideLabel(side: AnatomicalSide): string {
  if (side === "left") return "Зүүн";
  if (side === "right") return "Баруун";
  return "";
}

export { boxIoU };
