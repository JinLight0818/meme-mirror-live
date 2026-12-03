import type { Observation, SearchIndex, SearchResult } from "../types";
import {
  hydrateCandidates,
  toMatchObservation,
  type WorkerCandidate,
  type WorkerRequest,
  type WorkerResponse,
} from "./worker-protocol";

type Timer = ReturnType<typeof setTimeout>;

interface Pending {
  resolve: (value: SearchResult[]) => void;
  reject: (reason: Error) => void;
  timer: Timer;
}

/**
 * Thin main-thread client for the matching worker. Calls are coalesced by the
 * caller; this class keeps a single in-flight request per request id and times
 * out so a crashed worker cannot freeze the camera loop.
 */
export class SearchWorkerClient {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private ready = false;
  private onFailure: ((error: Error) => void) | null;
  readonly featureModel: string;

  constructor(index: SearchIndex, onFailure: (error: Error) => void = () => {}) {
    this.onFailure = onFailure;
    this.featureModel = index.featureModel;
    this.index = index;
    try {
      this.worker = new Worker(new URL("../workers/search.worker.ts", import.meta.url), {
        type: "module",
        name: "meme-mirror-search",
      });
      this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => this.handle(event.data);
      this.worker.onerror = (event) => this.fail(new Error(event.message || "search worker failed"));
      this.worker.postMessage({ type: "init", index } satisfies WorkerRequest);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  get isReady(): boolean {
    return this.ready;
  }

  search(observation: Observation, limit = 3, timeoutMs = 400): Promise<SearchResult[]> {
    if (!this.worker || !this.ready) return Promise.reject(new Error("search worker is not ready"));
    const requestId = this.nextId++;
    return new Promise<SearchResult[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("search worker timeout"));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      this.worker!.postMessage({
        type: "search",
        requestId,
        observation: toMatchObservation(observation),
        limit,
      } satisfies WorkerRequest);
    });
  }

  destroy(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("search worker destroyed"));
    }
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
  }

  private handle(message: WorkerResponse): void {
    if (message.type === "ready") {
      this.ready = true;
      return;
    }
    if (message.type === "error") {
      if (message.requestId) {
        const pending = this.pending.get(message.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(message.requestId);
          pending.reject(new Error(message.message));
        }
      } else {
        this.fail(new Error(message.message));
      }
      return;
    }
    if (message.type === "result") {
      const pending = this.pending.get(message.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.requestId);
      // The client hydrates compact candidates against the index it was
      // constructed with; no template objects cross the worker boundary.
      const index = this.index;
      if (!index) {
        pending.reject(new Error("search client lost its index"));
        return;
      }
      pending.resolve(hydrateCandidates(index, message.candidates));
    }
  }

  private index: SearchIndex | null = null;

  setIndex(index: SearchIndex): void {
    this.index = index;
  }

  private fail(error: Error): void {
    this.ready = false;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.onFailure?.(error);
  }
}
