import type { FaceBox, Observation, Point3, RawObservation } from "../types";

/** Reference landmarks extracted from the meme image itself (not hand-written poses). */
export interface ReferenceFigure {
  faceBox: FaceBox | null;
  facePoints: Point3[];
  posePoints: Point3[];
  handPoints: Point3[][];
}

export interface ReferenceGuide {
  width: number;
  height: number;
  aspect: number;
  panelBox: [number, number, number, number];
  figures: ReferenceFigure[];
}

export interface GuideJoint {
  x: number;
  y: number;
  kind: "face" | "shoulder" | "elbow" | "wrist" | "hip" | "knee" | "ankle";
  side: "left" | "right" | "center";
}

export interface GuideSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: "arm" | "torso" | "leg" | "shoulder";
}

export interface MappedFigure {
  index: number;
  joints: GuideJoint[];
  segments: GuideSegment[];
  faceBox: { x: number; y: number; w: number; h: number } | null;
  frame: { x: number; y: number; w: number; h: number } | null;
  /** pose = both shoulder anchors were detected; face = face-only fallback. */
  anchor: "pose" | "face" | "none";
}

export interface CameraView {
  width: number;
  height: number;
}

export interface VideoSize {
  width: number;
  height: number;
}

const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];

function finitePoint(p: Point3 | undefined): p is Point3 {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function faceBoxOf(points: Point3[]): FaceBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (!finitePoint(p)) continue;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function center(box: FaceBox | null): { x: number; y: number } | null {
  return box ? { x: box.x + box.w / 2, y: box.y + box.h / 2 } : null;
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

function poseAnchor(points: Point3[], aspect: number): { x: number; y: number } | null {
  const l = points[11];
  const r = points[12];
  if (finitePoint(l) && finitePoint(r) && (l.visibility ?? 1) > 0.35 && (r.visibility ?? 1) > 0.35) {
    return { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 };
  }
  if (finitePoint(points[0])) return { x: points[0].x, y: points[0].y };
  return null;
}

function poseVisible(points: Point3[]): number {
  if (!points.length) return 0;
  let visible = 0;
  for (const p of points) visible += p.visibility ?? 0;
  return visible / points.length;
}

function nearestPoseIndex(poses: Point3[][], at: { x: number; y: number }, aspect: number, used: Set<number>): number {
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < poses.length; i++) {
    if (used.has(i)) continue;
    const anchor = poseAnchor(poses[i], aspect);
    if (!anchor) continue;
    const d = dist(anchor, at, aspect);
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  }
  return best;
}

/**
 * Build a guide from landmarks detected on the meme preview. The catalog does
 * not store hand-authored reference coordinates, so this always uses the same
 * MediaPipe detector as the live camera.
 */
export function buildReferenceGuide(
  raw: RawObservation,
  width: number,
  height: number,
  panelBox: [number, number, number, number] = [0, 0, 1, 1],
): ReferenceGuide {
  const aspect = width / Math.max(1, height);
  const faces = raw.faces
    .map((face) => ({ points: face.points, box: faceBoxOf(face.points) }))
    .filter((f): f is { points: Point3[]; box: FaceBox } => !!f.box)
    .sort((a, b) => a.box.x - b.box.x);
  const poses = raw.poses.map((p) => p.points);
  const usedPoses = new Set<number>();
  const handOwners = raw.hands.map((hand) => {
    const wrist = hand.points[0];
    if (!finitePoint(wrist) || !faces.length) return 0;
    let owner = 0;
    let best = Infinity;
    for (let i = 0; i < faces.length; i++) {
      const c = center(faces[i].box);
      if (!c) continue;
      const d = dist(wrist, c, aspect);
      if (d < best) {
        best = d;
        owner = i;
      }
    }
    return owner;
  });

  const figures: ReferenceFigure[] = faces.map((face, i) => {
    const c = center(face.box);
    const poseIndex = c ? nearestPoseIndex(poses, c, aspect, usedPoses) : -1;
    if (poseIndex >= 0) usedPoses.add(poseIndex);
    return {
      faceBox: face.box,
      facePoints: face.points,
      posePoints: poseIndex >= 0 ? poses[poseIndex] : [],
      handPoints: raw.hands.filter((_, handIndex) => handOwners[handIndex] === i).map((h) => h.points),
    };
  });

  // A meme can have a visible body but miss the face crop. Keep the pose as a
  // figure so the guide still has shoulders/wrists, but never invent a face.
  if (!figures.length) {
    for (const points of poses) {
      if (!points.length) continue;
      figures.push({
        faceBox: null,
        facePoints: [],
        posePoints: points,
        handPoints: raw.hands.map((h) => h.points),
      });
    }
  }

  figures.sort((a, b) => {
    const ax = a.faceBox?.x ?? poseAnchor(a.posePoints, aspect)?.x ?? 0;
    const bx = b.faceBox?.x ?? poseAnchor(b.posePoints, aspect)?.x ?? 0;
    return ax - bx;
  });

  return { width, height, aspect, panelBox, figures };
}

function rotate(x: number, y: number, angle: number): { x: number; y: number } {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: x * c - y * s, y: x * s + y * c };
}

function nearestTargetPose(observation: Observation, figureIndex: number): Point3[] {
  const poses = observation.raw.poses.map((p) => p.points).sort((a, b) => poseVisible(b) - poseVisible(a));
  if (poses.length <= figureIndex) return poses[0] ?? [];
  return poses[figureIndex] ?? poses[0] ?? [];
}

interface Transform {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  scale: number;
  angle: number;
  sourceAspect: number;
  targetAspect: number;
}

function buildTransform(
  source: Point3[],
  sourceFace: FaceBox | null,
  target: Point3[],
  targetFace: FaceBox | null,
  sourceAspect: number,
  targetAspect: number,
): Transform | null {
  const sourceShoulders = finitePoint(source[11]) && finitePoint(source[12]) ? [source[11], source[12]] : null;
  const targetShoulders = finitePoint(target[11]) && finitePoint(target[12]) ? [target[11], target[12]] : null;
  if (sourceShoulders && targetShoulders) {
    const sx = ((sourceShoulders[0].x + sourceShoulders[1].x) / 2) * sourceAspect;
    const sy = (sourceShoulders[0].y + sourceShoulders[1].y) / 2;
    const tx = ((targetShoulders[0].x + targetShoulders[1].x) / 2) * targetAspect;
    const ty = (targetShoulders[0].y + targetShoulders[1].y) / 2;
    const sourceVector = {
      x: (sourceShoulders[1].x - sourceShoulders[0].x) * sourceAspect,
      y: sourceShoulders[1].y - sourceShoulders[0].y,
    };
    const targetVector = {
      x: (targetShoulders[1].x - targetShoulders[0].x) * targetAspect,
      y: targetShoulders[1].y - targetShoulders[0].y,
    };
    const sourceWidth = Math.hypot(sourceVector.x, sourceVector.y);
    const targetWidth = Math.hypot(targetVector.x, targetVector.y);
    const scale = Math.max(0.22, Math.min(4.5, targetWidth / Math.max(1e-6, sourceWidth)));
    const angle = Math.atan2(targetVector.y, targetVector.x) - Math.atan2(sourceVector.y, sourceVector.x);
    return { sx, sy, tx, ty, scale, angle, sourceAspect, targetAspect };
  }
  const sourceFaceCenter = center(sourceFace);
  const targetFaceCenter = center(targetFace);
  if (sourceFaceCenter && targetFaceCenter) {
    const sourceWidth = Math.max(1e-6, (sourceFace?.w ?? 0) * sourceAspect);
    const targetWidth = Math.max(1e-6, (targetFace?.w ?? 0) * targetAspect);
    return {
      sx: sourceFaceCenter.x * sourceAspect,
      sy: sourceFaceCenter.y,
      tx: targetFaceCenter.x * targetAspect,
      ty: targetFaceCenter.y,
      scale: Math.max(0.22, Math.min(4.5, targetWidth / sourceWidth)),
      angle: 0,
      sourceAspect,
      targetAspect,
    };
  }
  return null;
}

function mapPoint(p: Point3, transform: Transform): { x: number; y: number } {
  const metric = rotate(p.x * transform.sourceAspect - transform.sx, p.y - transform.sy, transform.angle);
  return {
    x: (transform.tx + metric.x * transform.scale) / transform.targetAspect,
    y: transform.ty + metric.y * transform.scale,
  };
}

function mapBox(box: FaceBox | null, transform: Transform): { x: number; y: number; w: number; h: number } | null {
  if (!box) return null;
  const points = [
    mapPoint({ x: box.x, y: box.y, z: 0 }, transform),
    mapPoint({ x: box.x + box.w, y: box.y, z: 0 }, transform),
    mapPoint({ x: box.x, y: box.y + box.h, z: 0 }, transform),
    mapPoint({ x: box.x + box.w, y: box.y + box.h, z: 0 }, transform),
  ];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

const POSE_LINES: { a: number; b: number; kind: GuideSegment["kind"] }[] = [
  { a: 11, b: 12, kind: "shoulder" },
  { a: 11, b: 13, kind: "arm" },
  { a: 13, b: 15, kind: "arm" },
  { a: 12, b: 14, kind: "arm" },
  { a: 14, b: 16, kind: "arm" },
  { a: 11, b: 23, kind: "torso" },
  { a: 12, b: 24, kind: "torso" },
  { a: 23, b: 24, kind: "torso" },
  { a: 23, b: 25, kind: "leg" },
  { a: 25, b: 27, kind: "leg" },
  { a: 24, b: 26, kind: "leg" },
  { a: 26, b: 28, kind: "leg" },
];

const JOINT_KIND: Record<number, GuideJoint["kind"]> = {
  11: "shoulder",
  12: "shoulder",
  13: "elbow",
  14: "elbow",
  15: "wrist",
  16: "wrist",
  23: "hip",
  24: "hip",
  25: "knee",
  26: "knee",
  27: "ankle",
  28: "ankle",
};

/**
 * Maps reference landmarks onto the player's current shoulders/face. This is
 * why the thin frame follows shoulders and wrists when the camera is mirrored,
 * rotated or uses a different aspect ratio: the transform is done in
 * aspect-corrected space, then projected with the same cover mapping as video.
 */
export function mapReferenceGuide(
  guide: ReferenceGuide,
  observation: Observation,
  selectedFigure?: number,
): MappedFigure[] {
  if (!guide.figures.length) return [];
  const targetPose = nearestTargetPose(observation, selectedFigure ?? 0);
  const targetFaceBox = observation.faceBox;
  const result: MappedFigure[] = [];
  guide.figures.forEach((figure, index) => {
    if (selectedFigure !== undefined && selectedFigure >= 0 && index !== selectedFigure) return;
    const transform = buildTransform(
      figure.posePoints,
      figure.faceBox,
      targetPose,
      targetFaceBox,
      guide.aspect,
      observation.aspect,
    );
    if (!transform) return;
    const segments: GuideSegment[] = [];
    const joints: GuideJoint[] = [];
    for (const line of POSE_LINES) {
      const a = figure.posePoints[line.a];
      const b = figure.posePoints[line.b];
      if (!finitePoint(a) || !finitePoint(b)) continue;
      if ((a.visibility ?? 1) < 0.3 || (b.visibility ?? 1) < 0.3) continue;
      const pa = mapPoint(a, transform);
      const pb = mapPoint(b, transform);
      segments.push({ x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y, kind: line.kind });
    }
    for (const [indexNumber, kind] of Object.entries(JOINT_KIND)) {
      const p = figure.posePoints[Number(indexNumber)];
      if (!finitePoint(p) || (p.visibility ?? 1) < 0.3) continue;
      const mapped = mapPoint(p, transform);
      const side: GuideJoint["side"] =
        Number(indexNumber) % 2 === 1 || [11, 13, 15, 23, 25, 27].includes(Number(indexNumber)) ? "left" : "right";
      joints.push({ ...mapped, kind, side });
    }
    const faceBox = mapBox(figure.faceBox, transform);
    if (faceBox) {
      joints.push({ x: faceBox.x + faceBox.w / 2, y: faceBox.y + faceBox.h / 2, kind: "face", side: "center" });
    }
    // Draw the oval landmark subset when the face is small; otherwise the box
    // is clearer and cheaper. The points are mapped with the same transform.
    if (figure.facePoints.length) {
      for (const idx of FACE_OVAL) {
        const p = figure.facePoints[idx];
        if (!finitePoint(p)) continue;
        const mapped = mapPoint(p, transform);
        joints.push({ ...mapped, kind: "face", side: "center" });
      }
    }
    const xs = joints.map((j) => j.x).concat(segments.flatMap((s) => [s.x1, s.x2]));
    const ys = joints.map((j) => j.y).concat(segments.flatMap((s) => [s.y1, s.y2]));
    const frame =
      xs.length && ys.length
        ? {
            x: Math.min(...xs),
            y: Math.min(...ys),
            w: Math.max(...xs) - Math.min(...xs),
            h: Math.max(...ys) - Math.min(...ys),
          }
        : null;
    result.push({
      index,
      joints,
      segments,
      faceBox,
      frame,
      anchor: segments.length ? "pose" : faceBox ? "face" : "none",
    });
  });
  return result;
}

/** Cover projection, identical to the video preview. CSS applies the mirror. */
export function projectPoint(point: { x: number; y: number }, view: CameraView, video: VideoSize): { x: number; y: number } {
  const scale = Math.max(view.width / Math.max(1, video.width), view.height / Math.max(1, video.height));
  const width = video.width * scale;
  const height = video.height * scale;
  const dx = (view.width - width) / 2;
  const dy = (view.height - height) / 2;
  return { x: dx + point.x * width, y: dy + point.y * height };
}

export interface DrawGuideOptions {
  color?: string;
  secondaryColor?: string;
  selectedFigure?: number;
  label?: string;
  /** The app mirrors the canvas with CSS, so counter-flip text labels. */
  flipText?: boolean;
}

export function drawReferenceGuide(
  ctx: CanvasRenderingContext2D,
  figures: MappedFigure[],
  view: CameraView,
  video: VideoSize,
  options: DrawGuideOptions = {},
): void {
  if (!figures.length) return;
  const primary = options.color ?? "rgba(244,197,66,0.92)";
  const secondary = options.secondaryColor ?? "rgba(110,168,255,0.9)";
  const project = (p: { x: number; y: number }) => projectPoint(p, view, video);
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const figure of figures) {
    const active = options.selectedFigure === undefined || options.selectedFigure === figure.index;
    const color = figure.index === 0 ? primary : secondary;
    const alpha = active ? 1 : 0.34;
    ctx.globalAlpha = alpha;
    if (figure.frame) {
      const p = project({ x: figure.frame.x, y: figure.frame.y });
      const scaleX = Math.max(view.width / Math.max(1, video.width), view.height / Math.max(1, video.height)) * video.width;
      const scaleY = Math.max(view.width / Math.max(1, video.width), view.height / Math.max(1, video.height)) * video.height;
      ctx.setLineDash([5, 5]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = color;
      ctx.strokeRect(
        p.x - 10,
        p.y - 10,
        figure.frame.w * scaleX + 20,
        figure.frame.h * scaleY + 20,
      );
    }
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = color;
    for (const segment of figure.segments) {
      const a = project({ x: segment.x1, y: segment.y1 });
      const b = project({ x: segment.x2, y: segment.y2 });
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const joint of figure.joints) {
      if (joint.kind === "face") {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(project(joint).x, project(joint).y, 0.9, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      const p = project(joint);
      const radius = joint.kind === "shoulder" || joint.kind === "wrist" ? 4.2 : 2.6;
      ctx.fillStyle = "rgba(8,8,11,0.84)";
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (figure.faceBox) {
      const p = project({ x: figure.faceBox.x, y: figure.faceBox.y });
      const scaleX = Math.max(view.width / Math.max(1, video.width), view.height / Math.max(1, video.height)) * video.width;
      const scaleY = Math.max(view.width / Math.max(1, video.width), view.height / Math.max(1, video.height)) * video.height;
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.strokeRect(p.x, p.y, figure.faceBox.w * scaleX, figure.faceBox.h * scaleY);
    }
    const labelAt = figure.faceBox
      ? project({ x: figure.faceBox.x, y: figure.faceBox.y })
      : figure.frame
        ? project({ x: figure.frame.x, y: figure.frame.y })
        : project({ x: 0.5, y: 0.5 });
    ctx.globalAlpha = active ? 1 : 0.55;
    ctx.font = "700 10px ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = "rgba(8,8,11,0.82)";
    const label = options.selectedFigure === undefined && figures.length > 1 ? `Дүр ${figure.index + 1}` : options.label ?? "Лавлах";
    const textWidth = ctx.measureText(label).width;
    if (options.flipText) {
      ctx.save();
      ctx.translate(labelAt.x + textWidth / 2 + 4, labelAt.y - 4);
      ctx.scale(-1, 1);
      ctx.textAlign = "center";
      ctx.fillRect(-textWidth / 2 - 4, -12, textWidth + 8, 14);
      ctx.fillStyle = color;
      ctx.fillText(label, 0, 0);
      ctx.restore();
    } else {
      ctx.textAlign = "left";
      ctx.fillRect(labelAt.x, labelAt.y - 16, textWidth + 8, 14);
      ctx.fillStyle = color;
      ctx.fillText(label, labelAt.x + 4, labelAt.y - 4);
    }
  }
  ctx.restore();
}
