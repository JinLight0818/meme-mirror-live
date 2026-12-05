import type { RawObservation } from "../types";
import type { DetectorOptions, ErrorResponse, FrameRequest, InitRequest, ResultResponse, WorkerResponse } from "../vision/vision-protocol";

/** A still is analysed in IMAGE mode, the same mode the public catalog uses. */
const DETECT_TIMEOUT_MS = 60_000;

export interface StillResult {
  observation: RawObservation;
  inferenceMs: number;
}

interface Pending {
  resolve: (result: StillResult) => void;
  reject: (error: Error) => void;
  timer: number;
}

/**
 * Owns a second vision worker that only analyses still images. Stills never wait
 * behind camera frames, and camera frames never wait behind stills.
 */
export class StillExtractor {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((error: Error) => void) | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor(
    private readonly base: string,
    private readonly useGpu = true,
  ) {}

  /** Loads the still landmarkers' worker once. A failed start can be retried. */
  ensure(): Promise<void> {
    if (this.ready) return this.ready;
    const ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
      const worker = createPackWorker();
      this.worker = worker;
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => this.onMessage(event.data);
      worker.onerror = (event) => this.fail(new Error(event.message || "Хувийн багцын worker унасан."));
      const options: DetectorOptions = { maxPeople: 2, useGpu: this.useGpu, handMaxAgeMs: 1200 };
      const init: InitRequest = { type: "init", base: this.base, options, stillOnly: true };
      worker.postMessage(init);
    });
    this.ready = ready;
    ready.catch(() => {
      this.ready = null;
    });
    return ready;
  }

  /** Takes ownership of the bitmap: it is transferred to the worker and closed there. */
  async detect(bitmap: ImageBitmap, width: number, height: number): Promise<StillResult> {
    await this.ensure();
    const worker = this.worker;
    if (!worker) throw new Error("Хувийн багцын worker зогссон байна.");
    const id = this.nextId++;
    return new Promise<StillResult>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Зураг боловсруулах хугацаа дууссан."));
      }, DETECT_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (result) => {
          window.clearTimeout(timer);
          resolve(result);
        },
        reject: (error) => {
          window.clearTimeout(timer);
          reject(error);
        },
        timer,
      });
      const frame: FrameRequest = {
        type: "frame",
        id,
        sessionId: 0,
        frameSeq: id,
        capturedAt: performance.now(),
        bitmap,
        width,
        height,
        runHands: true,
        still: true,
      };
      worker.postMessage(frame, [bitmap]);
    });
  }

  destroy(): void {
    this.fail(new Error("Хувийн багцын worker хаагдсан."));
    this.worker?.postMessage({ type: "close" });
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
  }

  private onMessage(message: WorkerResponse): void {
    if (message.type === "ready") {
      this.readyResolve?.();
      this.readyResolve = null;
      this.readyReject = null;
      return;
    }
    if (message.type === "result") {
      this.settle(message);
      return;
    }
    if (message.type === "error") {
      this.onError(message);
    }
  }

  private onError(message: ErrorResponse): void {
    if (message.id !== undefined) {
      const entry = this.pending.get(message.id);
      if (entry) {
        this.pending.delete(message.id);
        entry.reject(new Error(message.message));
      }
      return;
    }
    this.fail(new Error(message.message || "Загвар ачаалагдсангүй."));
  }

  private settle(message: ResultResponse): void {
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    entry.resolve({ observation: message.observation, inferenceMs: message.inferenceMs });
  }

  private fail(error: Error): void {
    this.readyReject?.(error);
    this.readyResolve = null;
    this.readyReject = null;
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      entry.reject(error);
    }
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
  }
}

function createPackWorker(): Worker {
  // Same worker file and build rules as the camera worker (see runtime.ts).
  if (import.meta.env.DEV) {
    return new Worker(new URL("../vision/vision-worker.ts", import.meta.url), {
      type: "module",
      name: "meme-mirror-pack",
    });
  }
  return new Worker(new URL("../vision/vision-worker.ts", import.meta.url), {
    name: "meme-mirror-pack",
  });
}
