import type {
  FaceBox,
  Observation,
  Point3,
  QualityMap,
  RawFace,
  RawHand,
  RawObservation,
  RawPose,
  SignalKey,
  SignalMap,
} from "../types";

export const FEATURE_MODEL = "mediapipe-tasks-1.2.3/features-3";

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
  const leftEyeInner = safePoint(points, 133);
  const rightEyeInner = safePoint(points, 362);
  const leftCorner = safePoint(points, 61);
  const rightCorner = safePoint(points, 291);
  const mouthCenter = midpoint(safePoint(points, 13) ?? leftCorner ?? { x: 0, y: 0, z: 0 }, safePoint(points, 14) ?? rightCorner ?? { x: 0, y: 0, z: 0 });

  const faceWidth = Math.max(1e-6, (box.w) * aspect);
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
    signals.mouthOpen = clamp(Math.abs(leftCorner.y - rightCorner.y) / Math.max(1e-6, box.h) * 2);
    signals.eyeOpen = 0.6;
    signals.browRaise = 0.3;
  }

  if (leftEyeOuter && rightEyeOuter) {
    const angle = Math.atan2((rightEyeOuter.y - leftEyeOuter.y), (rightEyeOuter.x - leftEyeOuter.x) * aspect);
    signals.headTilt = clamp(angle / (Math.PI / 3), -1, 1);
  } else if (eyeMid && mouthCenter) {
    const angle = Math.atan2(mouthCenter.x - eyeMid.x, Math.max(1e-6, eyeMid.y - mouthCenter.y));
    signals.headTilt = clamp(angle / (Math.PI / 3), -1, 1);
  }

  for (const key of ["smile", "frown", "mouthOpen", "pucker", "browRaise", "eyeOpen", "headTilt"] as SignalKey[]) {
    if (signals[key] !== undefined) qualities[key] = quality;
  }

  // Geometry checks add a little redundancy when blendshapes are ambiguous.
  if (leftCorner && rightCorner && eyeMid) {
    const geo = clamp((mouthCenter.y - (leftCorner.y + rightCorner.y) / 2) / (box.h * 0.18) + 0.5);
    signals.smile = clamp(0.75 * (signals.smile ?? geo) + 0.25 * geo);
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
}

function handSignals(hand: RawHand, face: RawFace, box: FaceBox, aspect: number): HandZones | null {
  const p = hand.points;
  if (p.length < 21) return null;
  const faceWidth = Math.max(1e-6, (box.w) * aspect);
  const indexTip = p[8];
  const middleTip = p[12];
  const ringTip = p[16];
  const pinkyTip = p[20];
  const thumbTip = p[4];
  const wrist = p[0];
  const palm = midpoint(midpoint(p[0], p[5]), midpoint(p[9], p[17]));
  if (!indexTip || !middleTip || !wrist) return null;

  const zones: Record<string, number[]> = {
    cheek: [50, 280, 127, 356, 116, 345],
    mouth: [13, 14, 61, 291],
    chin: [152, 175, 199],
    ear: [234, 454],
    forehead: [10, 151, 9, 8],
    nose: [1, 2, 4, 5, 6],
  };

  const proximity = (landmarks: number[]) => {
    let best = Infinity;
    const tips = [indexTip, middleTip, palm];
    for (const tip of tips) {
      for (const idx of landmarks) {
        const target = safePoint(face.points, idx);
        if (!target) continue;
        best = Math.min(best, dist2(tip, target, aspect) / faceWidth);
      }
    }
    if (!Number.isFinite(best)) return 0;
    // Distances are in face-width units. 0.9 face-widths is "away".
    return clamp(1 - best / 0.9);
  };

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
    cheek: proximity(zones.cheek),
    mouth: proximity(zones.mouth),
    chin: proximity(zones.chin),
    ear: proximity(zones.ear),
    forehead: proximity(zones.forehead),
    nose: proximity(zones.nose),
    pointing,
    palmOpen,
    quality: handQuality,
  };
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
  const hipMid = midpoint(lHip, rHip);
  const torso = Math.max(1e-6, dist2(shoulderMid, hipMid, aspect));

  const raiseValue = (wrist: Point3 | undefined) => {
    if (!wrist) return undefined;
    const v = clamp(((shoulderMid.y - wrist.y) / torso + 0.5) / 1.5, 0, 1);
    return v;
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
      extended = Math.max(extended, straight * clamp(lateral / 0.65) * clamp(1 - level / 0.65));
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
    const d = Math.min(
      dist2(lWrist, lKnee, aspect) / torso,
      dist2(rWrist, rKnee, aspect) / torso,
    );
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

  const shoulderAngle = Math.atan2((rShoulder.y - lShoulder.y), (rShoulder.x - lShoulder.x) * aspect);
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

  // Elbow bend is not a standalone signal yet; it is kept in notes only.
  void lElbow;
  void rElbow;
  return { bodyVisible, poseQuality, legVisible, fullBody: ankleInside && ankleVis > 0.45 ? 1 : 0 };
}

function mergeHandZones(hands: HandZones[]) {
  const out: Partial<Record<SignalKey, { value: number; quality: number }>> = {};
  const keys: SignalKey[] = ["handCheek", "handMouth", "handChin", "handEar", "handForehead", "handNose"];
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
    // Only expose a zone when it is meaningfully close; otherwise the signal is
    // absent and coverage (not similarity) carries the doubt.
    if (best > 0.22) out[key] = { value: best, quality: bestQuality };
  }
  if (hands.length) {
    out.pointing = { value: Math.max(...hands.map((h) => h.pointing)), quality: Math.max(...hands.map((h) => h.quality)) };
    out.palmOpen = { value: Math.max(...hands.map((h) => h.palmOpen)), quality: Math.max(...hands.map((h) => h.quality)) };
  }
  return out;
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
): Observation {
  const signals: SignalMap = {};
  const qualities: QualityMap = {};

  const faces = raw.faces
    .map((face) => ({ face, box: faceBoxOf(face.points) }))
    .filter((f): f is { face: RawFace; box: FaceBox } => !!f.box)
    .sort((a, b) => faceArea(b.box) - faceArea(a.box));
  const primary = faces[0] ?? null;
  const facePresent = !!primary;
  const faceQuality = primary ? clamp(primary.box.h * 2.6) * clamp(primary.face.points.length / 468) : 0;

  let bodyVisible = false;
  let poseQuality = 0;
  if (primary) {
    faceExpression(primary.face, aspect, primary.box, faceQuality, signals, qualities);
  }

  const handZones: HandZones[] = [];
  if (primary) {
    for (const hand of raw.hands) {
      const zones = handSignals(hand, primary.face, primary.box, aspect);
      if (zones) handZones.push(zones);
    }
  }
  const merged = mergeHandZones(handZones);
  for (const [key, entry] of Object.entries(merged) as [SignalKey, { value: number; quality: number }][]) {
    signals[key] = entry.value;
    qualities[key] = entry.quality;
  }

  const pose = raw.poses
    .map((p) => ({ p, q: p.points.reduce((sum, pt) => sum + (pt.visibility ?? 0), 0) / Math.max(1, p.points.length) }))
    .sort((a, b) => b.q - a.q)[0]?.p;
  let legVisible = 0;
  let fullBody = 0;
  if (pose) {
    const poseResult = poseSignals(pose, aspect, signals, qualities);
    bodyVisible = poseResult.bodyVisible;
    poseQuality = poseResult.poseQuality;
    legVisible = poseResult.legVisible;
    fullBody = poseResult.fullBody;
  }

  // Two-hand relation: fingertips close together (Merkel-Raute, heart, prayer).
  if (pose && raw.hands.length >= 2) {
    const s11 = pose.points[11];
    const s12 = pose.points[12];
    const h23 = pose.points[23];
    const h24 = pose.points[24];
    if (s11 && s12 && h23 && h24) {
      const sm = midpoint(s11, s12);
      const hm = midpoint(h23, h24);
      const torso = Math.max(1e-6, dist2(sm, hm, aspect));
      const tips = [4, 8, 12, 16, 20].flatMap((idx) =>
        raw.hands.map((h) => h.points[idx]).filter((p): p is Point3 => !!p),
      );
      if (raw.hands.length >= 2 && tips.length >= 4) {
        let best = Infinity;
        for (let i = 0; i < raw.hands.length; i++) {
          const a = raw.hands[i].points;
          for (let j = i + 1; j < raw.hands.length; j++) {
            const b = raw.hands[j].points;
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
          qualities.handsTogether = clamp(Math.min(...handZones.map((h) => h.quality)) * poseQuality);
        }
      }
    }
  }

  // Hand above head/face is useful even when pose is unavailable.
  if (primary && signals.handRaised === undefined && raw.hands.length) {
    const palms = raw.hands.map((h) => h.points[0]).filter((p): p is Point3 => !!p);
    const faceTop = primary.box.y;
    const faceMid = primary.box.y + primary.box.h / 2;
    const raised = palms.some((p) => p.y < faceMid);
    signals.handRaised = raised ? 1 : 0;
    signals.handsBothRaised = palms.length >= 2 && palms.every((p) => p.y < faceMid) ? 1 : 0;
    qualities.handRaised = faceQuality * 0.75;
    qualities.handsBothRaised = faceQuality * 0.75;
    void faceTop;
  }

  if (facePresent) notes.push("нүүр илэрсэн");
  if (raw.hands.length) notes.push(`${raw.hands.length} гар илэрсэн`);
  if (bodyVisible) notes.push("мөр илэрсэн");
  if (fullBody) notes.push("бүтэн бие");
  if (legVisible > 0.3 && !fullBody) notes.push("хөл хэсэгчлэн харагдаж байна");

  return {
    capturedAt,
    aspect,
    faceCount: faces.length,
    facePresent,
    faceQuality,
    faceBox: primary?.box ?? null,
    bodyVisible,
    handsInFrame: raw.hands.length,
    signals,
    quality: qualities,
    raw,
    notes,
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

export function faceDistanceToFrameEdge(obs: Observation): number {
  if (!obs.faceBox) return 0;
  return Math.min(obs.faceBox.x, 1 - (obs.faceBox.x + obs.faceBox.w), obs.faceBox.y, 1 - (obs.faceBox.y + obs.faceBox.h));
}

export function poseQuality(obs: Observation): number {
  return obs.quality.armRaise ?? obs.quality.legVisible ?? 0;
}
