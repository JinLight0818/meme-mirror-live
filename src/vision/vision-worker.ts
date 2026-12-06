/// <reference lib="webworker" />
import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  HolisticLandmarker,
  PoseLandmarker,
} from "@mediapipe/tasks-vision";
import type { RawHand, RawObservation } from "../types";
import { installWasmFetchCache, prefetchWasm, startModelFetches } from "./fetch-cache";
import { summarizeDelegates } from "./delegate";
import { HandCache } from "./hand-cache";
import { poseCount } from "./landmarker-counts";
import { faceResult, handResult, hardwareWebglAvailable, poseResult, toPoint } from "./landmarks";
import { GatedVideoModels } from "./model-gating";
import { monitorWebglTransfers } from "./webgl-transfers";
import { epochNow } from "./vision-protocol";
import type {
  DetectorOptions,
  FrameRequest,
  InitRequest,
  ModelTimings,
  ProgressResponse,
  ReadyResponse,
  ResourceEntry,
  WorkerRequest,
  WorkerResponse,
} from "./vision-protocol";

type WorkerScope = {
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<WorkerRequest>) => void): void;
};

const scope = self as unknown as WorkerScope;

/**
 * Vite serves module workers in dev, while the production build is an IIFE
 * classic worker. MediaPipe's WASM loader calls importScripts(); module
 * workers define it but throw. Fall back to a synchronous fetch + global eval
 * so both dev and production use the same task loader.
 */
function installImportScriptsShim() {
  const target = self as unknown as {
    importScripts?: (...urls: string[]) => void;
    location: Location;
  };
  const native = target.importScripts?.bind(self);
  target.importScripts = (...urls: string[]) => {
    if (native) {
      try {
        native(...urls);
        return;
      } catch (e) {
        if (!(e instanceof TypeError)) throw e;
      }
    }
    for (const url of urls) {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", new URL(url, target.location.href).href, false);
      xhr.send();
      if (xhr.status < 200 || xhr.status >= 300) throw new Error(`importScripts ${xhr.status}: ${url}`);
      (0, eval)(`${xhr.responseText}\n//# sourceURL=${url}`);
    }
  };
}

installImportScriptsShim();

let face: FaceLandmarker | null = null;
let hand: HandLandmarker | null = null;
let pose: PoseLandmarker | null = null;
let holistic: HolisticLandmarker | null = null;
let options: DetectorOptions = { maxPeople: 1, useGpu: true, handMaxAgeMs: 1200 };
const delegates = new Set<"GPU" | "CPU">();
let lastTimestamp = 0;
const handCache = new HandCache<RawHand>();
const gatedModels = new GatedVideoModels();
let currentSession = 0;
const warnings: string[] = [];
let readWebglTransfers: ReturnType<typeof monitorWebglTransfers> = null;

// Still images (demo uploads, evaluation) use IMAGE-mode landmarkers. VIDEO mode
// keeps tracking state between calls, so a still would start from the previous
// frame's region and could miss a face that is there. The IMAGE set is created
// on the first still, so a camera-only session never pays for it.
const STILL_PEOPLE = 2; // Same as VisionDetector in IMAGE mode, so stills match the catalog extractor.
let loadedFileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
let modelsRoot = "";
let stillUseGpu = false;
let stillFace: FaceLandmarker | null = null;
let stillPose: PoseLandmarker | null = null;
let stillHand: HandLandmarker | null = null;
let stillReady: Promise<void> | null = null;

function progress(stage: string, detail?: string, done = false) {
  const message: ProgressResponse = { type: "progress", stage, detail, done };
  scope.postMessage(message);
}

function resources(): ResourceEntry[] {
  return performance
    .getEntriesByType("resource")
    .filter((entry) => /\.(wasm|task|js|mjs)(\?|$)/.test(entry.name))
    .map((entry) => {
      const e = entry as PerformanceResourceTiming;
      return {
        name: e.name,
        initiatorType: e.initiatorType,
        durationMs: e.duration,
        transferSize: e.transferSize || 0,
        encodedBodySize: e.encodedBodySize || 0,
      };
    });
}

function chooseGpu(): boolean {
  if (!options.useGpu) return false;
  return hardwareWebglAvailable(() => new OffscreenCanvas(1, 1));
}

async function load(request: InitRequest): Promise<void> {
  installWasmFetchCache(self as unknown as { fetch: typeof fetch });
  const started = performance.now();
  options = request.options;
  if (options.profileWebgl) readWebglTransfers = monitorWebglTransfers();
  const root = request.base.replace(/\/?$/, "/");
  const wasmPath = `${root}wasm`;
  const models = `${root}models`;
  const modelBytes = options.holistic ? undefined : startModelFetches(root);
  progress("wasm", "MediaPipe WASM ачаалж байна…");
  let fileset;
  try {
    fileset = await FilesetResolver.forVisionTasks(wasmPath);
    await prefetchWasm(fileset.wasmBinaryPath);
  } catch (e) {
    throw Object.assign(new Error((e as Error).message || "Worker WASM ачаалагдсангүй."), {
      stage: "wasm",
      detail: `Файл: ${wasmPath}`,
    });
  }

  loadedFileset = fileset;
  modelsRoot = models;
  const useGpu = chooseGpu();
  stillUseGpu = useGpu;
  if (request.stillOnly) {
    // Pack worker: no camera models. The still landmarkers load on the first still.
    const stillReadyMessage: ReadyResponse = {
      type: "ready",
      loadMs: performance.now() - started,
      delegate: useGpu ? "GPU" : "CPU",
      warnings: [],
      hand: false,
      resources: resources(),
      offscreenCanvas: typeof OffscreenCanvas !== "undefined",
    };
    scope.postMessage(stillReadyMessage);
    progress("ready", "Зургийн загвар бэлэн.", true);
    return;
  }
  const create = async <T>(label: string, factory: (delegate: "GPU" | "CPU") => Promise<T>): Promise<T> => {
    if (useGpu) {
      try {
        const instance = await factory("GPU");
        delegates.add("GPU");
        return instance;
      } catch (e) {
        warnings.push(`${label}: GPU ажилласангүй, CPU руу шилжлээ.`);
        console.warn("worker", label, e);
      }
    }
    const instance = await factory("CPU");
    delegates.add("CPU");
    return instance;
  };

  if (!modelBytes) {
    progress("face", "Нүүрний загвар ачаалж байна…");
    const modelAssetPath = `${models}/holistic_landmarker.task`;
    holistic = await create("holistic", (delegate) => HolisticLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath, delegate },
      runningMode: "VIDEO",
      outputFaceBlendshapes: true,
    }));
    scope.postMessage({
      type: "ready",
      loadMs: performance.now() - started,
      delegate: summarizeDelegates(delegates),
      warnings: warnings.slice(),
      hand: true,
      resources: resources(),
      offscreenCanvas: typeof OffscreenCanvas !== "undefined",
      pipeline: "holistic",
    });
    progress("ready", "Загвар бэлэн.", true);
    return;
  }

  // Downloads overlap; graph construction stays sequential because MediaPipe
  // shares ModuleFactory state inside this worker.
  progress("face", "Нүүрний загвар ачаалж байна…");
  try {
    const bytes = new Uint8Array(await modelBytes.face);
    face = await create("face", (d) =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: bytes, delegate: d },
        runningMode: "VIDEO",
        numFaces: options.maxPeople,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: options.engine === "v2",
      }),
    );
  } catch (e) {
    throw Object.assign(new Error((e as Error).message || "Нүүрний загвар ачаалагдсангүй."), {
      stage: "face",
      detail: `Файл: ${models}/face_landmarker.task`,
    });
  }

  progress("pose", "Биеийн загвар ачаалж байна…");
  try {
    const bytes = new Uint8Array(await modelBytes.pose);
    pose = await create("pose", (d) =>
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: bytes, delegate: d },
        runningMode: "VIDEO",
        numPoses: poseCount("VIDEO", options.maxPeople),
      }),
    );
  } catch (e) {
    throw Object.assign(new Error((e as Error).message || "Биеийн загвар ачаалагдсангүй."), {
      stage: "pose",
      detail: `Файл: ${models}/pose_landmarker_lite.task`,
    });
  }

  progress("hand", "Гарын загвар ачаалж байна…");
  try {
    const bytes = new Uint8Array(await modelBytes.hand);
    hand = await create("hand", (d) =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: bytes, delegate: d },
        runningMode: "VIDEO",
        // One person can still use both hands (Merkel-Raute, dab, …).
        numHands: Math.max(2, options.maxPeople),
      }),
    );
  } catch (e) {
    warnings.push("Гарын загвар ачаалагдсангүй. Нүүр ба биеийн тохирол үргэлжилнэ.");
    console.warn("worker hand model", e);
  }

  const ready: ReadyResponse = {
    type: "ready",
    loadMs: performance.now() - started,
    delegate: summarizeDelegates(delegates),
    warnings: warnings.slice(),
    hand: !!hand,
    resources: resources(),
    offscreenCanvas: typeof OffscreenCanvas !== "undefined",
  };
  scope.postMessage(ready);
  progress("ready", "Загварууд бэлэн.", true);
}

interface DetectedFrame {
  observation: RawObservation;
  handsRan: boolean;
  handsAgeMs: number;
  timings: ModelTimings;
}

function detect(request: FrameRequest): DetectedFrame {
  const ts = Math.max(lastTimestamp + 1, Math.round(request.capturedAt));
  lastTimestamp = ts;
  if (holistic) {
    const result = holistic.detectForVideo(request.bitmap, ts);
    const hands: RawHand[] = [];
    for (const points of result.leftHandLandmarks) hands.push({ points: points.map(toPoint), score: 1, handedness: "Left" });
    for (const points of result.rightHandLandmarks) hands.push({ points: points.map(toPoint), score: 1, handedness: "Right" });
    return {
      observation: {
        faces: faceResult({ faceLandmarks: result.faceLandmarks, faceBlendshapes: result.faceBlendshapes, facialTransformationMatrixes: [] }),
        hands,
        poses: result.poseLandmarks.map((points) => ({ points: points.map(toPoint) })),
      },
      handsRan: true,
      handsAgeMs: 0,
      timings: { faceMs: 0, poseMs: 0, handMs: 0, faceRan: false, poseRan: false, combined: true },
    };
  }
  if (!face || !pose) throw new Error("Загвар бэлэн биш байна.");
  const faceModel = face;
  const poseModel = pose;
  const handModel = hand;
  const detectHands = () => {
    if (!handModel) return null;
    try {
      return handResult(handModel.detectForVideo(request.bitmap, ts));
    } catch (e) {
      warnings.push("Гарын кадр боловсруулагдсангүй; өмнөх гар байрлалыг ашиглав.");
      console.warn("worker hand detect", e);
      return null;
    }
  };
  if (options.modelGating && options.modelGating !== "off") {
    return gatedModels.detect({
      mode: options.modelGating,
      capturedAt: request.capturedAt,
      handMaxAgeMs: options.handMaxAgeMs,
      face: () => faceResult(faceModel.detectForVideo(request.bitmap, ts)),
      pose: () => poseResult(poseModel.detectForVideo(request.bitmap, ts)),
      hand: handModel && (request.runHands || options.modelGating === "alternate") ? detectHands : undefined,
    });
  }
  let handsRan = false;
  let handMs = 0;
  if (handModel && request.runHands) {
    const handStarted = performance.now();
    const hands = detectHands();
    if (hands) {
      handCache.store(hands, request.capturedAt);
      handsRan = true;
    }
    handMs = performance.now() - handStarted;
  }
  const cached = handCache.read(request.capturedAt, options.handMaxAgeMs);
  const faceStarted = performance.now();
  const faces = faceResult(face.detectForVideo(request.bitmap, ts));
  const poseStarted = performance.now();
  const poses = poseResult(pose.detectForVideo(request.bitmap, ts));
  return {
    observation: { faces, hands: cached.hands, poses },
    handsRan,
    handsAgeMs: handsRan ? 0 : cached.ageMs,
    timings: { faceMs: poseStarted - faceStarted, poseMs: performance.now() - poseStarted, handMs, faceRan: true, poseRan: true },
  };
}

function ensureStillLandmarkers(): Promise<void> {
  stillReady ??= createStillLandmarkers().catch((e: unknown) => {
    stillReady = null;
    throw e;
  });
  return stillReady;
}

async function createStillLandmarkers(): Promise<void> {
  if (!loadedFileset) throw new Error("Загвар бэлэн биш байна.");
  const fileset = loadedFileset;
  const create = async <T>(factory: (delegate: "GPU" | "CPU") => Promise<T>): Promise<T> => {
    if (stillUseGpu) {
      try {
        return await factory("GPU");
      } catch (e) {
        console.warn("worker still landmarker: GPU failed, using CPU", e);
      }
    }
    return factory("CPU");
  };
  const face = await create((d) =>
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${modelsRoot}/face_landmarker.task`, delegate: d },
      runningMode: "IMAGE",
      numFaces: STILL_PEOPLE,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    }),
  );
  const pose = await create((d) =>
    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${modelsRoot}/pose_landmarker_lite.task`, delegate: d },
      runningMode: "IMAGE",
      numPoses: STILL_PEOPLE,
    }),
  );
  let hand: HandLandmarker | null = null;
  try {
    hand = await create((d) =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${modelsRoot}/hand_landmarker.task`, delegate: d },
        runningMode: "IMAGE",
        numHands: Math.max(2, STILL_PEOPLE),
      }),
    );
  } catch (e) {
    console.warn("worker still hand model failed; face and pose continue", e);
  }
  stillFace = face;
  stillPose = pose;
  stillHand = hand;
}

function detectStill(request: FrameRequest): DetectedFrame {
  if (!stillFace || !stillPose) throw new Error("Загвар бэлэн биш байна.");
  const runHands = !!stillHand && request.runHands;
  const faceStarted = performance.now();
  const faces = faceResult(stillFace.detect(request.bitmap));
  const handStarted = performance.now();
  const hands = runHands && stillHand ? handResult(stillHand.detect(request.bitmap)) : [];
  const poseStarted = performance.now();
  const poses = poseResult(stillPose.detect(request.bitmap));
  return {
    observation: { faces, hands, poses },
    handsRan: runHands,
    handsAgeMs: 0,
    timings: { faceMs: handStarted - faceStarted, handMs: poseStarted - handStarted, poseMs: performance.now() - poseStarted, faceRan: true, poseRan: true },
  };
}

async function handleFrame(request: FrameRequest): Promise<void> {
  const receivedAt = epochNow();
  try {
    if (request.still) await ensureStillLandmarkers();
    readWebglTransfers?.();
    const started = performance.now();
    const frame = request.still ? detectStill(request) : detect(request);
    const inferenceMs = performance.now() - started;
    const glTransfers = readWebglTransfers?.();
    const response: WorkerResponse = {
      type: "result",
      id: request.id,
      sessionId: request.sessionId,
      frameSeq: request.frameSeq,
      capturedAt: request.capturedAt,
      inferenceMs,
      timings: glTransfers ? { ...frame.timings, glTransfers } : frame.timings,
      receivedAt,
      returnedAt: epochNow(),
      handsRan: frame.handsRan,
      handsAgeMs: frame.handsAgeMs,
      observation: frame.observation,
    };
    scope.postMessage(response);
  } catch (e) {
    const response: WorkerResponse = {
      type: "error",
      id: request.id,
      sessionId: request.sessionId,
      stage: "detect",
      message: (e as Error).message || "Кадр боловсруулагдсангүй.",
    };
    scope.postMessage(response);
  } finally {
    request.bitmap.close();
  }
}

scope.addEventListener("message", (event) => {
  const request = event.data;
  if (request.type === "init") {
    void load(request).catch((e: Error & { stage?: string; detail?: string }) => {
      const error: WorkerResponse = {
        type: "error",
        stage: e.stage || "init",
        message: e.message || "Worker загвар ачаалагдсангүй.",
        detail: e.detail,
      };
      scope.postMessage(error);
    });
    return;
  }
  if (request.type === "reset") {
    currentSession = request.sessionId;
    handCache.clear();
    gatedModels.reset();
    return;
  }
  if (request.type === "close") {
    face?.close();
    pose?.close();
    hand?.close();
    holistic?.close();
    holistic = null;
    face = pose = hand = null;
    stillFace?.close();
    stillPose?.close();
    stillHand?.close();
    stillFace = stillPose = stillHand = null;
    stillReady = null;
    handCache.clear();
    gatedModels.reset();
    return;
  }
  if (request.type === "frame") {
    if (request.sessionId !== currentSession) {
      request.bitmap.close();
      return;
    }
    void handleFrame(request);
  }
});

// A worker without OffscreenCanvas/WebGL2 cannot run MediaPipe reliably. Fail
// during init so the client can switch to the main-thread detector.
if (typeof OffscreenCanvas === "undefined") {
  scope.postMessage({
    type: "error",
    stage: "support",
    message: "OffscreenCanvas дэмжигдэхгүй байна.",
  } satisfies WorkerResponse);
}
