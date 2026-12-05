import type { CameraCategory, TemplateSignalSet } from "../types";
import type { HashPair } from "./hash";
import { PackStorageFullError, type PackStatus } from "./store";

/** Most usable memes one pack may hold. */
export const PACK_LIMIT = 1000;
/** This many failures in a row stop the run: the models or the file reader are probably broken. */
export const MAX_CONSECUTIVE_ERRORS = 5;

export type ImportState = "idle" | "running" | "cancelled" | "done" | "full" | "storage-full" | "failed";

export interface ImportCounts {
  added: number;
  duplicates: number;
  noPose: number;
  tooFew: number;
  /** Unreadable or failed this run. Not stored, so the next import retries it. */
  errors: number;
  /** Files that are not jpg, png or webp. Not part of `total`. */
  unsupported: number;
}

export interface ImportProgress extends ImportCounts {
  state: ImportState;
  /** Supported files in this selection. */
  total: number;
  /** Items finished, whatever the outcome. */
  processed: number;
}

export type Analysis =
  | { kind: "meme"; categories: CameraCategory[]; features: TemplateSignalSet }
  | { kind: "no-pose" }
  | { kind: "too-few" };

export interface NewMeme<P> {
  sha: string;
  name: string;
  createdAt: number;
  width: number;
  height: number;
  hashes: HashPair;
  categories: CameraCategory[];
  features: TemplateSignalSet;
  thumb: { type: string; data: ArrayBuffer };
  prepared: P;
}

export interface PreparedLike {
  width: number;
  height: number;
  hashes: HashPair;
}

export interface ImportDeps<F, P extends PreparedLike> {
  digest(file: F): Promise<string>;
  /** Status of an earlier result for this digest, only when that result is still valid. */
  knownStatus(sha: string): PackStatus | null;
  memeCount(): number;
  /** Decodes the file and computes its hashes. Throws when the file cannot be read. */
  prepare(file: F): Promise<P>;
  isDuplicate(prepared: P): boolean;
  analyse(prepared: P): Promise<Analysis>;
  thumbnail(prepared: P): Promise<{ type: string; data: ArrayBuffer }>;
  save(meme: NewMeme<P>): Promise<void>;
  saveTombstone(sha: string, status: Exclude<PackStatus, "meme">): Promise<void>;
  release(prepared: P): void;
  now(): number;
}

export interface ImportItem<F> {
  file: F;
  name: string;
}

type Outcome = "added" | "duplicate" | "no-pose" | "too-few" | "error" | "storage-full";

const SUPPORTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SUPPORTED_EXT = /\.(jpe?g|png|webp)$/i;

/** jpg, png or webp by MIME type; when the browser gives no type, by file extension. */
export function isSupportedImage(name: string, type: string): boolean {
  if (type.startsWith("image/")) return SUPPORTED_TYPES.has(type);
  return SUPPORTED_EXT.test(name);
}

function emptyCounts(): ImportCounts {
  return { added: 0, duplicates: 0, noPose: 0, tooFew: 0, errors: 0, unsupported: 0 };
}

/**
 * Sequential import of a batch of files. Each file is hashed, checked against the
 * pack, analysed and saved before the next one starts, so cancelling or running
 * out of storage never leaves a half-written file behind.
 */
export class PackImport<F, P extends PreparedLike> {
  private queue: ImportItem<F>[] = [];
  private cursor = 0;
  private cancelRequested = false;
  private running: Promise<void> | null = null;
  private progress: ImportProgress = { state: "idle", total: 0, processed: 0, ...emptyCounts() };

  constructor(
    private readonly deps: ImportDeps<F, P>,
    private readonly onProgress: (progress: ImportProgress) => void,
    private readonly limit = PACK_LIMIT,
  ) {}

  get snapshot(): ImportProgress {
    return { ...this.progress };
  }

  /** Starts a new batch. Ignored while a batch is still running. */
  start(items: ImportItem<F>[], unsupported = 0): Promise<void> {
    if (this.running) return this.running;
    this.queue = items.slice();
    this.cursor = 0;
    this.cancelRequested = false;
    this.progress = { state: "running", total: items.length, processed: 0, ...emptyCounts(), unsupported };
    this.emit();
    return this.run();
  }

  /** Stops before the next file. The file in progress finishes first. */
  cancel(): void {
    if (this.progress.state === "running") this.cancelRequested = true;
  }

  /** Continues a cancelled batch from the next unprocessed file. */
  resume(): Promise<void> | null {
    if (this.progress.state !== "cancelled" || this.running) return null;
    this.cancelRequested = false;
    this.progress.state = "running";
    this.emit();
    return this.run();
  }

  private run(): Promise<void> {
    this.running = this.loop().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async loop(): Promise<void> {
    let consecutiveErrors = 0;
    while (this.cursor < this.queue.length) {
      if (this.cancelRequested) {
        this.setState("cancelled");
        return;
      }
      if (this.deps.memeCount() >= this.limit) {
        this.setState("full");
        return;
      }
      const item = this.queue[this.cursor]!;
      const outcome = await this.handle(item);
      if (outcome === "storage-full") {
        this.setState("storage-full");
        return;
      }
      this.cursor++;
      this.progress.processed = this.cursor;
      this.count(outcome);
      consecutiveErrors = outcome === "error" ? consecutiveErrors + 1 : 0;
      this.emit();
      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        this.setState("failed");
        return;
      }
      // Let input and camera frames run between files.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    this.setState("done");
  }

  private async handle(item: ImportItem<F>): Promise<Outcome> {
    let sha: string;
    try {
      sha = await this.deps.digest(item.file);
    } catch {
      return "error";
    }
    // Known digests are not decoded again: an exact re-import costs one hash.
    const known = this.deps.knownStatus(sha);
    if (known === "meme" || known === "duplicate") return "duplicate";
    if (known) return known === "no-pose" ? "no-pose" : "too-few";

    let prepared: P;
    try {
      prepared = await this.deps.prepare(item.file);
    } catch {
      return "error";
    }
    try {
      if (this.deps.isDuplicate(prepared)) {
        await this.deps.saveTombstone(sha, "duplicate");
        return "duplicate";
      }
      const analysis = await this.deps.analyse(prepared);
      if (analysis.kind === "no-pose") {
        await this.deps.saveTombstone(sha, "no-pose");
        return "no-pose";
      }
      if (analysis.kind === "too-few") {
        await this.deps.saveTombstone(sha, "too-few");
        return "too-few";
      }
      const thumb = await this.deps.thumbnail(prepared);
      await this.deps.save({
        sha,
        name: item.name,
        createdAt: this.deps.now(),
        width: prepared.width,
        height: prepared.height,
        hashes: prepared.hashes,
        categories: analysis.categories,
        features: analysis.features,
        thumb,
        prepared,
      });
      return "added";
    } catch (error) {
      if (error instanceof PackStorageFullError || (error as { name?: string })?.name === "PackStorageFullError") {
        return "storage-full";
      }
      return "error";
    } finally {
      this.deps.release(prepared);
    }
  }

  private count(outcome: Outcome): void {
    const p = this.progress;
    if (outcome === "added") p.added++;
    else if (outcome === "duplicate") p.duplicates++;
    else if (outcome === "no-pose") p.noPose++;
    else if (outcome === "too-few") p.tooFew++;
    else if (outcome === "error") p.errors++;
  }

  private setState(state: ImportState): void {
    this.progress.state = state;
    this.emit();
  }

  private emit(): void {
    this.onProgress({ ...this.progress });
  }
}
