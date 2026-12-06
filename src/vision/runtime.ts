import type { RawObservation } from "../types";
import { VisionDetector, VisionError, type DetectorOptions, type LoadProgress } from "./detector";
import { clearWasmFetchCache } from "./fetch-cache";
import type { VisionDelegate } from "./delegate";
import type { ModelGating } from "./model-gating";
import { epochNow } from "./vision-protocol";
import type {
  DetectorOptions as WorkerDetectorOptions,
  FrameRequest,
  InitRequest,
  ModelTimings,
  ResourceEntry,
  WorkerResponse,
} from "./vision-protocol";

export type VisionMode = "worker" | "main-thread";

export class VisionCancelledError extends Error {
  constructor(message = "Хуучин сешний кадр цуцлагдлаа.") {
    super(message);
    this.name = "VisionCancelledError";
  }
}

export interface FrameResult {
  raw: RawObservation;
  inferenceMs: number;
  handsRan: boolean;
  handsAgeMs: number;
  sessionId: number;
  frameSeq: number;
  capturedAt: number;
  mode: VisionMode;
  width: number;
  height: number;
  timings: ModelTimings & { bitmapMs: number; transferMs: number; returnMs: number };
}

export interface RuntimeOptions {
  maxPeople?: number;
  handMaxAgeMs?: number;
  /** Force worker/main-thread for E2E; auto by default. */
  forceMode?: "auto" | "worker" | "main-thread";
  /** The page search string, reused by the ?cpu=1 and ?worker=0 switches. */
  search?: string;
  /** Worker init timeout. A timeout falls back to the main thread. */
  initTimeoutMs?: number;
  engine?: "v1" | "v2";
}

type FrameSource = HTMLVideoElement | HTMLCanvasElement | HTMLImageElement | ImageBitmap;

function sourceDimensions(source: FrameSource) {
  if ("videoWidth" in source) return { width: source.videoWidth, height: source.videoHeight };
  if ("naturalWidth" in source) return { width: source.naturalWidth, height: source.naturalHeight };
  return { width: source.width, height: source.height };
}

interface PendingFrame {
  id: number;
  sessionId: number;
  frameSeq: number;
  capturedAt: number;
  resolve: (result: FrameResult) => void;
  reject: (error: Error) => void;
}

export function workerRuntimeSupported(): boolean {
  return (
    typeof Worker !== "undefined" &&
    typeof OffscreenCanvas !== "undefined" &&
    typeof ImageBitmap !== "undefined" &&
    typeof createImageBitmap === "function"
  );
}

export class VisionRuntime {
  private mode: VisionMode = "main-thread";
  private detector: VisionDetector | null = null;
  // IMAGE-mode detector for stills on the main thread; created on first use.
  private stillDetector: VisionDetector | null = null;
  private stillDetectorLoading: Promise<VisionDetector> | null = null;
  private detectorBase = "";
  private detectorOptions: DetectorOptions = {};
  private worker: Worker | null = null;
  private pending: PendingFrame | null = null;
  private preparingBitmap = false;
  private nextId = 1;
  private sessionId = 0;
  private ready = false;
  private resources: ResourceEntry[] = [];
  private stages: { stage: string; atMs: number; detail?: string }[] = [];
  private loadStartedAt = 0;
  private options: Required<RuntimeOptions>;
  private readonly modelGating: ModelGating;
  private readonly resizeOverride: number | "native" | null;
  readonly warnings: string[] = [];
  readonly supported = workerRuntimeSupported();
  loadMs = 0;

  constructor(options: RuntimeOptions = {}) {
    this.options = {
      maxPeople: options.maxPeople ?? 1,
      handMaxAgeMs: options.handMaxAgeMs ?? 1200,
      forceMode: options.forceMode ?? "auto",
      search: options.search ?? (typeof location !== "undefined" ? location.search : ""),
      initTimeoutMs: options.initTimeoutMs ?? 90_000,
      engine: options.engine ?? "v1",
    };
    const params = new URLSearchParams(this.options.search);
    const gating = params.get("modelGating");
    this.modelGating = this.options.engine === "v2" && (gating === "visibility" || gating === "alternate") ? gating : "off";
    const resize = params.get("width");
    this.resizeOverride = this.options.engine !== "v2" ? null
      : resize === "native" ? "native"
      : resize === "256" || resize === "320" || resize === "384" ? Number(resize)
      : null;
    if (this.options.engine === "v2" && params.get("people") === "2") this.options.maxPeople = 2;
  }

  get isReady(): boolean {
    return this.ready;
  }

  get activeMode(): VisionMode {
    return this.mode;
  }

  get activeDelegate(): VisionDelegate {
    if (this.mode === "worker") return this.workerDelegate;
    return this.detector?.activeDelegate ?? "CPU";
  }

  get activePipeline(): "separate" | "holistic" {
    return this.mode === "worker" ? this.workerPipeline : "separate";
  }

  get hasHands(): boolean {
    if (this.mode === "worker") return this.workerHasHands;
    return this.detector?.hasHands ?? false;
  }

  private workerDelegate: VisionDelegate = "CPU";
  private workerHasHands = true;
  private workerPipeline: "separate" | "holistic" = "separate";

  async load(
    base = import.meta.env.BASE_URL,
    report: (p: LoadProgress) => void = () => {},
  ): Promise<void> {
    this.loadStartedAt = performance.now();
    const forced = new URLSearchParams(this.options.search).get("worker");
    let workerFailure: Error | null = null;

    if (this.options.forceMode !== "main-thread" && forced !== "0" && this.supported) {
      try {
        await this.loadWorker(base, report);
        this.mode = "worker";
        this.ready = true;
        this.loadMs = performance.now() - this.loadStartedAt;
        this.setSession(this.sessionId);
        report({ stage: "ready", done: true, detail: "Worker загварууд бэлэн." });
        return;
      } catch (e) {
        workerFailure = e as Error;
        this.warnings.push(`Worker ажилласангүй; main thread руу шилжлээ. ${(e as Error).message}`);
        console.warn("vision worker", e);
        this.terminateWorker();
      }
    } else if (this.options.forceMode === "worker" && !this.supported) {
      throw new VisionError("Энэ браузер Web Worker inference дэмжихгүй байна.", "worker", "OffscreenCanvas/ImageBitmap дутуу.");
    }

    report({
      stage: "fallback",
      detail: workerFailure
        ? "Worker ачаалагдсангүй. Main thread дээр үргэлжлүүлж байна…"
        : "Main thread inference горим.",
    });
    const detector = new VisionDetector();
    const detectorOptions: DetectorOptions = {
      maxPeople: this.options.maxPeople,
      handMaxAgeMs: this.options.handMaxAgeMs,
      search: this.options.search,
      engine: this.options.engine,
      modelGating: this.modelGating,
    };
    this.detectorBase = base;
    this.detectorOptions = detectorOptions;
    await detector.load(base, report, detectorOptions);
    this.detector = detector;
    this.mode = "main-thread";
    this.ready = true;
    this.loadMs = performance.now() - this.loadStartedAt;
    this.resources = this.collectPageResources();
    report({ stage: "ready", done: true, detail: "Main thread загварууд бэлэн." });
  }

  private async loadWorker(base: string, report: (p: LoadProgress) => void): Promise<void> {
    // Vite dev serves native module workers; the production build is a classic
    // IIFE worker so MediaPipe's importScripts() works without a bundler.
    let worker: Worker;
    if (import.meta.env.DEV) {
      worker = new Worker(new URL("./vision-worker.ts", import.meta.url), {
        type: "module",
        name: "meme-mirror-vision",
      });
    } else {
      worker = new Worker(new URL("./vision-worker.ts", import.meta.url), {
        name: "meme-mirror-vision",
      });
    }
    this.worker = worker;
    const params = new URLSearchParams(this.options.search);
    const options: WorkerDetectorOptions = {
      maxPeople: this.options.maxPeople,
      useGpu: !this.options.search.includes("cpu=1"),
      handMaxAgeMs: this.options.handMaxAgeMs,
      engine: this.options.engine,
      modelGating: this.modelGating,
      holistic: this.options.engine === "v2" && params.get("profile") === "1" && params.get("landmarks") === "holistic",
      profileWebgl: params.get("profile") === "1" && params.get("glCopies") === "1",
    };
    const request: InitRequest = { type: "init", base, options };
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new VisionError("Worker загвар хугацаанд нь ачаалагдсангүй.", "timeout", `${this.options.initTimeoutMs}ms`));
      }, this.options.initTimeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
      };
      worker.onerror = (event) => {
        cleanup();
        reject(new VisionError("Worker ажиллахад алдаа гарлаа.", "worker", event.message || "worker onerror"));
      };
      worker.onmessageerror = () => {
        cleanup();
        reject(new VisionError("Worker мессеж задлахад алдаа гарлаа.", "worker", "messageerror"));
      };
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const message = event.data;
        if (message.type === "progress") {
          this.stages.push({ stage: message.stage, atMs: performance.now() - this.loadStartedAt, detail: message.detail });
          report(message);
          return;
        }
        if (message.type === "ready") {
          this.workerDelegate = message.delegate;
          this.workerHasHands = message.hand;
          this.workerPipeline = message.pipeline ?? "separate";
          this.resources = message.resources;
          for (const warning of message.warnings) this.warnings.push(warning);
          cleanup();
          resolve();
          return;
        }
        if (message.type === "error") {
          cleanup();
          reject(new VisionError(message.message, message.stage, message.detail ?? ""));
        }
      };
      worker.postMessage(request);
    });
    // The worker keeps a monotonically increasing MediaPipe timestamp across
    // sessions. Reset only the per-session hand cache and frame gate.
    this.worker?.postMessage({ type: "reset", sessionId: this.sessionId });
  }

  /** Start a new session. Pending frames from the old session are cancelled. */
  setSession(sessionId: number): void {
    this.sessionId = sessionId;
    if (this.options.engine === "v2") this.detector?.resetVideoSession();
    if (this.pending) {
      this.pending.reject(new VisionCancelledError());
      this.pending = null;
    }
    this.worker?.postMessage({ type: "reset", sessionId });
  }

  /** Lazily create the IMAGE-mode detector used for still images on the main thread. */
  private ensureStillDetector(): Promise<VisionDetector> {
    this.stillDetectorLoading ??= (async () => {
      const detector = new VisionDetector("IMAGE");
      await detector.load(this.detectorBase, () => {}, this.detectorOptions);
      this.stillDetector = detector;
      return detector;
    })().catch((e: unknown) => {
      this.stillDetectorLoading = null;
      throw e;
    });
    return this.stillDetectorLoading;
  }

  async detect(
    source: FrameSource,
    timestamp = performance.now(),
    options: { runHands?: boolean; frameSeq?: number; still?: boolean; resizeWidth?: number } = {},
  ): Promise<FrameResult> {
    if (!this.ready) throw new VisionError("Загвар бэлэн биш байна.", "detect", "VisionRuntime.load() дуудагдаагүй.");
    const frameSeq = options.frameSeq ?? 0;
    const resize = this.resizeOptions(source, options.resizeWidth, options.still === true);
    if (this.mode === "main-thread") {
      const expectedSession = this.sessionId;
      const detector = options.still ? await this.ensureStillDetector() : this.detector;
      if (!detector) throw new VisionError("Main thread detector байхгүй.", "detect", "");
      const started = performance.now();
      const resized = resize && typeof createImageBitmap === "function" ? await createImageBitmap(source, resize) : null;
      try {
        if (expectedSession !== this.sessionId || !this.ready) throw new VisionCancelledError();
        const frame = resized ?? source;
        const bitmapMs = resized ? performance.now() - started : 0;
        const detailed = detector.detectDetailed(frame, timestamp, { runHands: options.runHands });
        return {
          ...detailed,
          ...sourceDimensions(frame),
          timings: { ...detailed.timings, bitmapMs, transferMs: 0, returnMs: 0 },
          sessionId: expectedSession,
          frameSeq,
          capturedAt: timestamp,
          mode: "main-thread",
        };
      } finally {
        resized?.close();
      }
    }
    if (!this.worker) throw new VisionError("Worker байхгүй.", "detect", "");
    if (this.pending || this.preparingBitmap) throw new VisionError("Өмнөх кадр боловсруулагдаж байна.", "busy", "Зөвхөн нэг кадр зөвшөөрнө.");

    const expectedSession = this.sessionId;
    const bitmapStarted = performance.now();
    this.preparingBitmap = true;
    let bitmap: ImageBitmap;
    try {
      bitmap = source instanceof ImageBitmap ? source : await createImageBitmap(source, resize);
    } finally {
      this.preparingBitmap = false;
    }
    const bitmapMs = performance.now() - bitmapStarted;
    if (expectedSession !== this.sessionId || !this.ready) {
      bitmap.close();
      throw new VisionCancelledError();
    }
    const sessionId = this.sessionId;
    const id = this.nextId++;
    const width = bitmap.width;
    const height = bitmap.height;
    return new Promise<FrameResult>((resolve, reject) => {
      const pending: PendingFrame = { id, sessionId, frameSeq, capturedAt: timestamp, resolve, reject };
      this.pending = pending;
      const worker = this.worker!;
      let sentAt = 0;
      const request: FrameRequest = {
        type: "frame",
        id,
        sessionId,
        frameSeq,
        capturedAt: timestamp,
        bitmap,
        width,
        height,
        runHands: options.runHands !== false,
        still: !!options.still,
      };
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const message = event.data;
        if (message.type !== "result" && message.type !== "error") return;
        if (message.type === "error") {
          if (message.id !== id) return;
          this.pending = null;
          this.restoreWorkerHandler();
          reject(new VisionError(message.message, message.stage, message.detail ?? ""));
          return;
        }
        if (message.id !== id) return;
        this.pending = null;
        this.restoreWorkerHandler();
        if (message.sessionId !== this.sessionId) {
          reject(new VisionCancelledError());
          return;
        }
        resolve({
          raw: message.observation,
          inferenceMs: message.inferenceMs,
          width,
          height,
          timings: {
            ...message.timings,
            bitmapMs,
            transferMs: Math.max(0, message.receivedAt - sentAt),
            returnMs: Math.max(0, epochNow() - message.returnedAt),
          },
          handsRan: message.handsRan,
          handsAgeMs: message.handsAgeMs,
          sessionId: message.sessionId,
          frameSeq: message.frameSeq,
          capturedAt: message.capturedAt,
          mode: "worker",
        });
      };
      try {
        sentAt = epochNow();
        worker.postMessage(request, [bitmap]);
      } catch (e) {
        this.pending = null;
        this.restoreWorkerHandler();
        bitmap.close();
        reject(new VisionError("Кадрыг worker руу дамжуулж чадсангүй.", "worker", (e as Error).message));
      }
    });
  }

  private resizeOptions(source: FrameSource, defaultWidth: number | undefined, still: boolean): ImageBitmapOptions | undefined {
    if (this.options.engine !== "v2" || still || !("videoWidth" in source) || this.resizeOverride === "native") return undefined;
    const resizeWidth = this.resizeOverride ?? defaultWidth;
    if (!resizeWidth || resizeWidth >= source.videoWidth) return undefined;
    const resizeHeight = Math.max(1, Math.round(source.videoHeight * resizeWidth / source.videoWidth));
    return { resizeWidth, resizeHeight, resizeQuality: "low" };
  }

  private restoreWorkerHandler(): void {
    if (!this.worker) return;
    this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (event.data.type === "error" && event.data.id === undefined) {
        this.warnings.push(event.data.message);
        console.warn("vision worker", event.data);
      }
    };
  }

  private terminateWorker(): void {
    if (this.pending) {
      this.pending.reject(new VisionCancelledError());
      this.pending = null;
    }
    if (this.worker) {
      this.worker.postMessage({ type: "close" });
      this.worker.terminate();
      this.worker = null;
    }
    this.ready = false;
  }

  getResourceEntries(): ResourceEntry[] {
    const page = this.collectPageResources();
    if (this.mode !== "worker") return page;
    const seen = new Set(page.map((r) => r.name));
    return [...page, ...this.resources.filter((r) => !seen.has(r.name))];
  }

  getLoadStages(): { stage: string; atMs: number; detail?: string }[] {
    return this.stages.slice();
  }

  private collectPageResources(): ResourceEntry[] {
    if (typeof performance === "undefined") return [];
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

  close(): void {
    this.ready = false;
    if (this.pending) {
      this.pending.reject(new VisionCancelledError());
      this.pending = null;
    }
    if (this.worker) {
      this.worker.postMessage({ type: "close" });
      this.worker.terminate();
      this.worker = null;
    }
    this.detector?.close();
    this.detector = null;
    this.stillDetector?.close();
    this.stillDetector = null;
    this.stillDetectorLoading = null;
    if (typeof window !== "undefined") clearWasmFetchCache(window);
  }
}
