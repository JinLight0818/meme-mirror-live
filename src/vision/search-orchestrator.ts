import type { Observation, SearchIndex, SearchResult } from "../types";
import { searchCatalog } from "./matcher";
import { SearchWorkerClient } from "./search-worker-client";

export interface SearchOrchestratorOptions {
  index: SearchIndex;
  limit?: number;
  useWorker?: boolean;
  onResults: (results: SearchResult[], observation: Observation, at: number) => void;
  onWorkerError?: (error: Error) => void;
}

/**
 * Coalescing search queue. When the worker is ready, only the newest pending
 * frame is searched; stale camera frames are never queued. Until the worker is
 * ready (or if it fails), the pure synchronous search keeps the UI alive.
 */
export class SearchOrchestrator {
  private readonly index: SearchIndex;
  private readonly limit: number;
  private readonly onResults: SearchOrchestratorOptions["onResults"];
  private readonly onWorkerError: SearchOrchestratorOptions["onWorkerError"];
  private worker: SearchWorkerClient | null = null;
  private latest: { observation: Observation; at: number } | null = null;
  private inFlight = false;
  private destroyed = false;
  private syncSearches = 0;
  private workerSearches = 0;
  private workerFailures = 0;

  constructor(options: SearchOrchestratorOptions) {
    this.index = options.index;
    this.limit = options.limit ?? 3;
    this.onResults = options.onResults;
    this.onWorkerError = options.onWorkerError;
    if (options.useWorker !== false) {
      this.worker = new SearchWorkerClient(this.index, (error) => {
        this.workerFailures++;
        this.worker = null;
        this.inFlight = false;
        this.onWorkerError?.(error);
        const pending = this.latest;
        this.latest = null;
        if (pending && !this.destroyed) {
          this.emit(searchCatalog(this.index, pending.observation, this.limit), pending.observation, pending.at);
        }
      });
    }
  }

  get stats() {
    return {
      mode: this.worker?.isReady ? "worker" : "sync",
      syncSearches: this.syncSearches,
      workerSearches: this.workerSearches,
      workerFailures: this.workerFailures,
      pending: !!this.latest,
    };
  }

  push(observation: Observation, at: number): void {
    if (this.destroyed) return;
    if (this.worker?.isReady) {
      this.latest = { observation, at };
      this.pump();
      return;
    }
    this.syncSearches++;
    this.emit(searchCatalog(this.index, observation, this.limit), observation, at);
  }

  destroy(): void {
    this.destroyed = true;
    this.latest = null;
    this.worker?.destroy();
    this.worker = null;
    this.inFlight = false;
  }

  private pump(): void {
    if (this.destroyed || this.inFlight || !this.latest || !this.worker?.isReady) return;
    const job = this.latest;
    this.latest = null;
    this.inFlight = true;
    this.worker
      .search(job.observation, this.limit)
      .then((results) => {
        if (this.destroyed) return;
        this.workerSearches++;
        this.emit(results, job.observation, job.at);
      })
      .catch((error: Error) => {
        if (this.destroyed) return;
        this.workerFailures++;
        this.worker?.destroy();
        this.worker = null;
        this.onWorkerError?.(error);
        this.emit(searchCatalog(this.index, job.observation, this.limit), job.observation, job.at);
      })
      .finally(() => {
        this.inFlight = false;
        if (this.latest && this.worker?.isReady) this.pump();
      });
  }

  private emit(results: SearchResult[], observation: Observation, at: number): void {
    if (!this.destroyed) this.onResults(results, observation, at);
  }
}
