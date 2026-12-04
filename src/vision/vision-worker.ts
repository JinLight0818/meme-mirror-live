/// <reference lib="webworker" />
import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
} from "@mediapipe/tasks-vision";
import type { RawHand, RawObservation } from "../types";
import { installWasmFetchCache } from "./fetch-cache";
import { faceResult, handResult, hardwareWebglAvailable, poseResult } from "./landmarks";
import type {
  DetectorOptions,
  FrameRequest,
  InitRequest,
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
let options: DetectorOptions = { maxPeople: 1, useGpu: true, handMaxAgeMs: 1200 };
let delegate: "GPU" | "CPU" = "CPU";
let lastTimestamp = 0;
let lastHands: RawHand[] = [];
let lastHandsAt = 0;
let currentSession = 0;
const warnings: string[] = [];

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
  const root = request.base.replace(/\/?$/, "/");
  const wasmPath = `${root}wasm`;
  const models = `${root}models`;
  progress("wasm", "MediaPipe WASM ачаалж байна…");
  let fileset;
  try {
    fileset = await FilesetResolver.forVisionTasks(wasmPath);
  } catch (e) {
    throw Object.assign(new Error((e as Error).message || "Worker WASM ачаалагдсангүй."), {
      stage: "wasm",
      detail: `Файл: ${wasmPath}`,
    });
  }

  const useGpu = chooseGpu();
  const create = async <T>(label: string, factory: (delegate: "GPU" | "CPU") => Promise<T>): Promise<T> => {
    if (useGpu) {
      try {
        const instance = await factory("GPU");
        delegate = "GPU";
        return instance;
      } catch (e) {
        warnings.push(`${label}: GPU ажилласангүй, CPU руу шилжлээ.`);
        delegate = "CPU";
        console.warn("worker", label, e);
      }
    }
    const instance = await factory("CPU");
    if (!useGpu) delegate = "CPU";
    return instance;
  };

  progress("face", "Нүүрний загвар ачаалж байна…");
  try {
    face = await create("face", (d) =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${models}/face_landmarker.task`, delegate: d },
        runningMode: "VIDEO",
        numFaces: options.maxPeople,
        outputFaceBlendshapes: true,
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
    pose = await create("pose", (d) =>
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${models}/pose_landmarker_lite.task`, delegate: d },
        runningMode: "VIDEO",
        numPoses: options.maxPeople,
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
    hand = await create("hand", (d) =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${models}/hand_landmarker.task`, delegate: d },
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
    delegate,
    warnings: warnings.slice(),
    hand: !!hand,
    resources: resources(),
    offscreenCanvas: typeof OffscreenCanvas !== "undefined",
  };
  scope.postMessage(ready);
  progress("ready", "Загварууд бэлэн.", true);
}

function detect(request: FrameRequest): RawObservation {
  if (!face || !pose) throw new Error("Загвар бэлэн биш байна.");
  const ts = Math.max(lastTimestamp + 1, Math.round(request.capturedAt));
  lastTimestamp = ts;
  let hands = lastHands;
  if (hand && request.runHands) {
    try {
      hands = handResult(hand.detectForVideo(request.bitmap, ts));
      lastHands = hands;
      lastHandsAt = request.capturedAt;
    } catch (e) {
      warnings.push("Гарын кадр боловсруулагдсангүй; өмнөх гар байрлалыг ашиглав.");
      console.warn("worker hand detect", e);
    }
  } else if (lastHands.length && request.capturedAt - lastHandsAt > options.handMaxAgeMs) {
    hands = [];
    lastHands = [];
  }
  return {
    faces: faceResult(face.detectForVideo(request.bitmap, ts)),
    hands,
    poses: poseResult(pose.detectForVideo(request.bitmap, ts)),
  };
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
    lastHands = [];
    lastHandsAt = 0;
    return;
  }
  if (request.type === "close") {
    face?.close();
    pose?.close();
    hand?.close();
    face = pose = hand = null;
    lastHands = [];
    return;
  }
  if (request.type === "frame") {
    if (request.sessionId !== currentSession) {
      request.bitmap.close();
      return;
    }
    const started = performance.now();
    try {
      const observation = detect(request);
      const response: WorkerResponse = {
        type: "result",
        id: request.id,
        sessionId: request.sessionId,
        frameSeq: request.frameSeq,
        capturedAt: request.capturedAt,
        inferenceMs: performance.now() - started,
        handsRan: !!hand && request.runHands,
        handsAgeMs: request.runHands ? 0 : Math.max(0, request.capturedAt - lastHandsAt),
        observation,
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
