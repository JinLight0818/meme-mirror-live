import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
} from "@mediapipe/tasks-vision";
import type { RawHand, RawObservation } from "../types";
import { installWasmFetchCache, prefetchWasm, startModelFetches } from "./fetch-cache";
import { summarizeDelegates, type VisionDelegate } from "./delegate";
import { poseCount } from "./landmarker-counts";
import { faceResult, handResult, hardwareWebglAvailable, poseResult } from "./landmarks";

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

export interface DetectorOptions {
  /** Live one-person mode: ask MediaPipe for one face/hand/pose only. */
  maxPeople?: number;
  /** "auto" probes WebGL; false forces the CPU delegate. */
  useGpu?: boolean;
  /** Reuse the last hand landmarks for at most this long when hands are skipped. */
  handMaxAgeMs?: number;
  /** The URL search string, used for the existing ?cpu=1 switch. */
  search?: string;
}

export interface DetectOptions {
  /** Set false on frames where hand refinement is skipped. */
  runHands?: boolean;
}

export interface DetailedObservation {
  raw: RawObservation;
  inferenceMs: number;
  handsRan: boolean;
  handsAgeMs: number;
}

type Source = HTMLVideoElement | HTMLCanvasElement | HTMLImageElement | ImageBitmap;


export class VisionDetector {
  private face: FaceLandmarker | null = null;
  private hand: HandLandmarker | null = null;
  private pose: PoseLandmarker | null = null;
  private lastTimestamp = 0;
  private lastHands: RawHand[] = [];
  private lastHandsAt = 0;
  private delegates = new Set<"GPU" | "CPU">();
  private options: Required<DetectorOptions> = {
    maxPeople: 1,
    useGpu: true,
    handMaxAgeMs: 1200,
    search: "",
  };
  warnings: string[] = [];

  /**
   * The live camera uses VIDEO mode. Catalog extraction passes unrelated still
   * images through one detector and must use IMAGE mode so tracking state does
   * not leak between memes.
   */
  constructor(private readonly runningMode: "VIDEO" | "IMAGE" = "VIDEO") {}

  get ready(): boolean {
    return !!this.face && !!this.pose;
  }

  get hasHands(): boolean {
    return !!this.hand;
  }

  get activeDelegate(): VisionDelegate {
    return summarizeDelegates(this.delegates);
  }

  async load(
    base = import.meta.env.BASE_URL,
    report: (p: LoadProgress) => void = () => {},
    options: DetectorOptions = {},
  ): Promise<void> {
    installWasmFetchCache(window);
    this.options = { ...this.options, ...options };
    const root = base.replace(/\/?$/, "/");
    const wasmPath = `${root}wasm`;
    const models = `${root}models`;
    const modelBytes = startModelFetches(root);
    const maxPeople = this.runningMode === "IMAGE" ? 2 : this.options.maxPeople;
    report({ stage: "wasm", detail: "MediaPipe WASM ачаалж байна…" });
    let fileset;
    try {
      fileset = await FilesetResolver.forVisionTasks(wasmPath);
      await prefetchWasm(fileset.wasmBinaryPath);
    } catch (e) {
      throw new VisionError(
        "Харааны загварын орчин ачаалагдсангүй.",
        "wasm",
        `Файл: ${wasmPath}. ${(e as Error).message}`,
      );
    }

    const useGpu = this.options.useGpu && !this.options.search.includes("cpu=1")
      ? hardwareWebglAvailable(() => document.createElement("canvas"))
      : false;
    const create = async <T>(label: string, factory: (delegate: "GPU" | "CPU") => Promise<T>): Promise<T> => {
      if (useGpu) {
        try {
          const instance = await factory("GPU");
          this.delegates.add("GPU");
          return instance;
        } catch (e) {
          this.warnings.push(`${label}: GPU ажилласангүй, CPU руу шилжлээ.`);
          console.warn(label, e);
        }
      }
      const instance = await factory("CPU");
      this.delegates.add("CPU");
      return instance;
    };

    // Downloads overlap, but MediaPipe graphs share ModuleFactory state and
    // must be created in sequence within this runtime.
    report({ stage: "face", detail: "Нүүрний загвар ачаалж байна…" });
    try {
      const bytes = new Uint8Array(await modelBytes.face);
      this.face = await create("face", (delegate) =>
        FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: bytes, delegate },
          runningMode: this.runningMode,
          numFaces: maxPeople,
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
      const bytes = new Uint8Array(await modelBytes.pose);
      this.pose = await create("pose", (delegate) =>
        PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: bytes, delegate },
          runningMode: this.runningMode,
          numPoses: poseCount(this.runningMode, maxPeople),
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
      const bytes = new Uint8Array(await modelBytes.hand);
      this.hand = await create("hand", (delegate) =>
        HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: bytes, delegate },
          runningMode: this.runningMode,
          // One person can still use both hands (Merkel-Raute, dab, …).
          numHands: Math.max(2, maxPeople),
        }),
      );
    } catch (e) {
      this.warnings.push("Гарын загвар ачаалагдсангүй. Нүүр ба биеийн тохирол үргэлжилнэ.");
      console.warn("hand model", e);
    }
    report({ stage: "ready", done: true, detail: "Загварууд бэлэн." });
  }

  detectDetailed(
    source: Source,
    timestamp = performance.now(),
    options: DetectOptions = {},
  ): DetailedObservation {
    if (!this.face || !this.pose) {
      throw new VisionError("Загвар бэлэн биш байна.", "detect", "VisionDetector.load() дуудагдаагүй.");
    }
    const started = performance.now();
    if (this.runningMode === "IMAGE") {
      const still = source as HTMLCanvasElement | HTMLImageElement | ImageBitmap;
      const runHands = options.runHands !== false && !!this.hand;
      const raw: RawObservation = {
        faces: faceResult(this.face.detect(still)),
        hands: runHands ? handResult(this.hand!.detect(still)) : [],
        poses: poseResult(this.pose.detect(still)),
      };
      return {
        raw,
        inferenceMs: performance.now() - started,
        handsRan: runHands,
        handsAgeMs: 0,
      };
    }
    const ts = Math.max(this.lastTimestamp + 1, Math.round(timestamp));
    this.lastTimestamp = ts;
    const runHands = options.runHands !== false && !!this.hand;
    let hands = this.lastHands;
    if (runHands) {
      hands = handResult(this.hand!.detectForVideo(source, ts));
      this.lastHands = hands;
      this.lastHandsAt = timestamp;
    } else if (this.lastHands.length && timestamp - this.lastHandsAt > this.options.handMaxAgeMs) {
      hands = [];
      this.lastHands = [];
    }
    const raw: RawObservation = {
      faces: faceResult(this.face.detectForVideo(source, ts)),
      hands,
      poses: poseResult(this.pose.detectForVideo(source, ts)),
    };
    return {
      raw,
      inferenceMs: performance.now() - started,
      handsRan: runHands,
      handsAgeMs: runHands ? 0 : Math.max(0, timestamp - this.lastHandsAt),
    };
  }

  /** Compatibility wrapper for the catalog extractor and older callers. */
  detect(source: Source, timestamp = performance.now()): RawObservation {
    return this.detectDetailed(source, timestamp).raw;
  }

  close(): void {
    this.face?.close();
    this.pose?.close();
    this.hand?.close();
    this.face = null;
    this.pose = null;
    this.hand = null;
    this.lastHands = [];
    this.lastHandsAt = 0;
  }
}
