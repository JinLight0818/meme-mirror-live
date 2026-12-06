import type { FaceLandmarkerResult, HandLandmarkerResult, PoseLandmarkerResult } from "@mediapipe/tasks-vision";
import type { Point3, RawFace, RawHand, RawPose } from "../types";

export const toPoint = (p: { x: number; y: number; z: number; visibility?: number }): Point3 => ({
  x: p.x,
  y: p.y,
  z: p.z,
  visibility: p.visibility,
});

export function faceResult(result: FaceLandmarkerResult): RawFace[] {
  return result.faceLandmarks.map((points, i) => {
    const blendshapes: Record<string, number> = {};
    for (const c of result.faceBlendshapes?.[i]?.categories ?? []) {
      if (c.categoryName) blendshapes[c.categoryName] = c.score;
    }
    const transform = result.facialTransformationMatrixes?.[i];
    if (transform?.rows !== 4 || transform.columns !== 4 || transform.data.length !== 16) {
      return { points: points.map(toPoint), blendshapes };
    }
    // Web returns the packed column-major MatrixData proto data.
    const matrix = Array.from({ length: 16 }, (_, index) => transform.data[(index % 4) * 4 + Math.floor(index / 4)]);
    return { points: points.map(toPoint), blendshapes, matrix };
  });
}

export function handResult(result: HandLandmarkerResult): RawHand[] {
  return result.landmarks.map((points, i) => ({
    points: points.map(toPoint),
    score: result.handedness?.[i]?.[0]?.score ?? 0.8,
    handedness: result.handedness?.[i]?.[0]?.categoryName,
  }));
}

export function poseResult(result: PoseLandmarkerResult): RawPose[] {
  return result.landmarks.map((points) => ({ points: points.map(toPoint) }));
}

/**
 * Software rasterizers (SwiftShader/llvmpipe) are dramatically slower with
 * MediaPipe's GPU delegate. Prefer the CPU delegate there. This works in both
 * the window (HTMLCanvasElement) and a worker (OffscreenCanvas).
 */
export function hardwareWebglAvailable(createCanvas: () => HTMLCanvasElement | OffscreenCanvas): boolean {
  try {
    const canvas = createCanvas();
    const gl = (canvas.getContext("webgl2") || canvas.getContext("webgl")) as WebGL2RenderingContext | WebGLRenderingContext | null;
    if (!gl) return false;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "") : "";
    return !/swiftshader|llvmpipe|software|softpipe/i.test(renderer);
  } catch {
    return false;
  }
}
