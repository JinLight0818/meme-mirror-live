import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
  type FaceLandmarkerResult,
  type HandLandmarkerResult,
  type PoseLandmarkerResult,
} from "@mediapipe/tasks-vision";
import type { Point3, RawFace, RawHand, RawObservation, RawPose } from "../types";

export class VisionError extends Error {
  constructor(
    message: string,
    readonly stage: string,
    readonly detail: string,
  ) {
    super(message);
    this.name = "VisionError";
  }
}

export interface LoadProgress {
  stage: string;
  detail?: string;
  done?: boolean;
}

type Source = HTMLVideoElement | HTMLCanvasElement | HTMLImageElement | ImageBitmap;

const toPoint = (p: { x: number; y: number; z: number; visibility?: number }): Point3 => ({
  x: p.x,
  y: p.y,
  z: p.z,
  visibility: p.visibility,
});

function faceResult(result: FaceLandmarkerResult): RawFace[] {
  return result.faceLandmarks.map((points, i) => {
    const blendshapes: Record<string, number> = {};
    for (const c of result.faceBlendshapes?.[i]?.categories ?? []) {
      if (c.categoryName) blendshapes[c.categoryName] = c.score;
    }
    return { points: points.map(toPoint), blendshapes };
  });
}

function handResult(result: HandLandmarkerResult): RawHand[] {
  return result.landmarks.map((points, i) => ({
    points: points.map(toPoint),
    score: result.handedness?.[i]?.[0]?.score ?? 0.8,
    handedness: result.handedness?.[i]?.[0]?.categoryName,
  }));
}

function poseResult(result: PoseLandmarkerResult): RawPose[] {
  return result.landmarks.map((points) => ({ points: points.map(toPoint) }));
}

function hardwareWebglAvailable(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!gl) return false;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "") : "";
    // SwiftShader/llvmpipe are software rasterizers. MediaPipe's GPU delegate
    // is dramatically slower there than the CPU delegate, so choose CPU.
    return !/swiftshader|llvmpipe|software|softpipe/i.test(renderer);
  } catch {
    return false;
  }
}

export class VisionDetector {
  private face: FaceLandmarker | null = null;
  private hand: HandLandmarker | null = null;
  private pose: PoseLandmarker | null = null;
  private lastTimestamp = 0;
  private delegate: "GPU" | "CPU" = "CPU";
  warnings: string[] = [];

  /**
   * Catalog extraction passes distinct still images through one detector.
   * VIDEO mode keeps tracking state between those unrelated images, which can
   * drop hands on the next meme. IMAGE mode treats every call independently;
   * the live camera keeps the default VIDEO mode.
   */
  constructor(private readonly runningMode: "VIDEO" | "IMAGE" = "VIDEO") {}

  get ready(): boolean {
    return !!this.face && !!this.pose;
  }

  get hasHands(): boolean {
    return !!this.hand;
  }

  get activeDelegate(): "GPU" | "CPU" {
    return this.delegate;
  }

  async load(base = import.meta.env.BASE_URL, report: (p: LoadProgress) => void = () => {}): Promise<void> {
    const root = base.replace(/\/?$/, "/");
    const wasmPath = `${root}wasm`;
    const models = `${root}models`;
    report({ stage: "wasm", detail: "MediaPipe WASM ачаалж байна…" });
    let fileset;
    try {
      fileset = await FilesetResolver.forVisionTasks(wasmPath);
    } catch (e) {
      throw new VisionError(
        "Харааны загварын орчин ачаалагдсангүй.",
        "wasm",
        `Файл: ${wasmPath}. ${(e as Error).message}`,
      );
    }

    const useGpu = window.location.search.includes("cpu=1") ? false : hardwareWebglAvailable();
    const create = async <T>(
      label: string,
      factory: (delegate: "GPU" | "CPU") => Promise<T>,
    ): Promise<T> => {
      if (useGpu) {
        try {
          const instance = await factory("GPU");
          this.delegate = "GPU";
          return instance;
        } catch (e) {
          this.warnings.push(`${label}: GPU ажилласангүй, CPU руу шилжлээ.`);
          console.warn(label, e);
        }
      }
      const instance = await factory("CPU");
      if (!this.delegate) this.delegate = "CPU";
      return instance;
    };

    report({ stage: "face", detail: "Нүүрний загвар ачаалж байна…" });
    try {
      this.face = await create("face", (delegate) =>
        FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${models}/face_landmarker.task`, delegate },
          runningMode: this.runningMode,
          numFaces: 2,
          outputFaceBlendshapes: true,
        }),
      );
    } catch (e) {
      throw new VisionError(
        "Нүүрний загвар ачаалагдсангүй.",
        "face",
        `Файл: ${models}/face_landmarker.task. ${(e as Error).message}`,
      );
    }

    report({ stage: "pose", detail: "Биеийн загвар ачаалж байна…" });
    try {
      this.pose = await create("pose", (delegate) =>
        PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${models}/pose_landmarker_lite.task`, delegate },
          runningMode: this.runningMode,
          numPoses: 2,
        }),
      );
    } catch (e) {
      throw new VisionError(
        "Биеийн загвар ачаалагдсангүй.",
        "pose",
        `Файл: ${models}/pose_landmarker_lite.task. ${(e as Error).message}`,
      );
    }

    report({ stage: "hand", detail: "Гарын загвар ачаалж байна…" });
    try {
      this.hand = await create("hand", (delegate) =>
        HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${models}/hand_landmarker.task`, delegate },
          runningMode: this.runningMode,
          numHands: 2,
        }),
      );
    } catch (e) {
      this.warnings.push("Гарын загвар ачаалагдсангүй. Нүүр ба биеийн тохирол үргэлжилнэ.");
      console.warn("hand model", e);
    }
    report({ stage: "ready", done: true, detail: "Загварууд бэлэн." });
  }

  detect(source: Source, timestamp = performance.now()): RawObservation {
    if (!this.face || !this.pose) throw new VisionError("Загвар бэлэн биш байна.", "detect", "VisionDetector.load() дуудагдаагүй.");
    if (this.runningMode === "IMAGE") {
      const still = source as HTMLCanvasElement | HTMLImageElement | ImageBitmap;
      const faces = faceResult(this.face.detect(still));
      const poses = poseResult(this.pose.detect(still));
      const hands = this.hand ? handResult(this.hand.detect(still)) : [];
      return { faces, hands, poses };
    }
    const ts = Math.max(this.lastTimestamp + 1, Math.round(timestamp));
    this.lastTimestamp = ts;
    const faces = faceResult(this.face.detectForVideo(source, ts));
    const poses = poseResult(this.pose.detectForVideo(source, ts));
    const hands = this.hand ? handResult(this.hand.detectForVideo(source, ts)) : [];
    return { faces, hands, poses };
  }

  close(): void {
    this.face?.close();
    this.pose?.close();
    this.hand?.close();
    this.face = null;
    this.pose = null;
    this.hand = null;
  }
}
