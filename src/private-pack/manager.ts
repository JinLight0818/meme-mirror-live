import { PRELOAD } from "../config";
import { RollingStats } from "../vision/performance";
import { packTemplateFromMeta } from "../ui/private-pack";
import type { CameraCategory, MemeTemplate, SearchIndex, TemplateSignalSet } from "../types";
import { FEATURE_MODEL } from "../vision/features";
import { ThumbUrlCache } from "./blob-cache";
import { PACK_LIMIT } from "./import";
import { isNearDuplicate, type Hash64, type HashPair } from "./hash";
import { PackStore, type PackMeta, type PackStatus } from "./store";

/** Bump when the feature rules or the thumbnail format change: older records are then re-processed. */
export const PACK_EXTRACTOR_VERSION = "private-pack-1";
const MIX_KEY = "meme-mirror.pack.mix";

export interface MemeInput {
  sha: string;
  name: string;
  createdAt: number;
  width: number;
  height: number;
  hashes: HashPair;
  categories: CameraCategory[];
  features: TemplateSignalSet;
  thumb: { type: string; data: ArrayBuffer };
}

export function isCurrentRecord(meta: Pick<PackMeta, "featureModel" | "extractorVersion">): boolean {
  return meta.featureModel === FEATURE_MODEL && meta.extractorVersion === PACK_EXTRACTOR_VERSION;
}

function approximateBytes(meta: PackMeta, thumbBytes: number): number {
  return thumbBytes + JSON.stringify({ f: meta.features, c: meta.categories, n: meta.name }).length;
}

function readMixPreference(): boolean {
  try {
    return globalThis.localStorage?.getItem(MIX_KEY) === "1";
  } catch {
    return false;
  }
}

function writeMixPreference(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(MIX_KEY, on ? "1" : "0");
  } catch {
    // Private mode can refuse storage. The toggle then lasts for this page only.
  }
}

function syntheticIndex(templates: MemeTemplate[]): SearchIndex {
  return {
    schemaVersion: 0,
    featureModel: FEATURE_MODEL,
    generatedAt: new Date(0).toISOString(),
    weightsVersion: "private-pack",
    counts: { templates: templates.length, cameraReady: templates.length, panels: templates.length, byCategory: {} },
    templates,
  };
}

/**
 * The personal pack in memory, backed by IndexedDB. Only metadata is kept here;
 * thumbnails are read from the store when they are shown.
 */
export class PrivatePack {
  readonly thumbs: ThumbUrlCache;
  private store: PackStore | null = null;
  private readonly metas = new Map<string, PackMeta>();
  private revision = 0;
  private usableCache: { revision: number; memes: PackMeta[] } | null = null;
  private templatesCache: { revision: number; templates: MemeTemplate[] } | null = null;
  private indexCache: { key: string; base: SearchIndex | null; index: SearchIndex | null } | null = null;
  private loadError: string | null = null;
  private mixOn: boolean;
  private readonly listeners = new Set<() => void>();
  /** Milliseconds per image for each import step, read through the debug metrics. */
  readonly timings = {
    prepare: new RollingStats(1000),
    analyse: new RollingStats(1000),
    thumbnail: new RollingStats(1000),
    save: new RollingStats(1000),
  };

  constructor(
    private readonly openStore: () => Promise<PackStore>,
    options: { mix?: boolean } = {},
  ) {
    this.mixOn = options.mix ?? false;
    this.thumbs = new ThumbUrlCache((sha) => this.readThumbBlob(sha), PRELOAD.maxCached);
  }

  /** The browser's own storage, with the mix setting kept between visits. */
  static inBrowser(): PrivatePack {
    return new PrivatePack(
      () => PackStore.open(globalThis.indexedDB),
      { mix: readMixPreference() },
    );
  }

  get available(): boolean {
    return this.store !== null;
  }

  get unavailableReason(): string | null {
    return this.loadError;
  }

  get mix(): boolean {
    return this.mixOn;
  }

  get limit(): number {
    return PACK_LIMIT;
  }

  async load(): Promise<void> {
    try {
      this.store = await this.openStore();
      const all = await this.store.readAllMeta();
      this.metas.clear();
      for (const meta of all) this.metas.set(meta.sha, meta);
      this.touch();
    } catch (error) {
      this.store = null;
      this.loadError = error instanceof Error ? error.message : "Хувийн багцын санг нээж чадсангүй.";
    }
  }

  setMix(on: boolean): void {
    if (this.mixOn === on) return;
    this.mixOn = on;
    writeMixPreference(on);
    this.touch();
  }

  /** Usable memes: current records with status `meme`. */
  usable(): PackMeta[] {
    if (this.usableCache?.revision === this.revision) return this.usableCache.memes;
    const memes = Array.from(this.metas.values()).filter((m) => m.status === "meme" && isCurrentRecord(m));
    this.usableCache = { revision: this.revision, memes };
    return memes;
  }

  usableCount(): number {
    return this.usable().length;
  }

  /** Status of an earlier result for this digest. Stale records count as unknown, so they are processed again. */
  knownStatus(sha: string): PackStatus | null {
    const meta = this.metas.get(sha);
    if (!meta || !isCurrentRecord(meta)) return null;
    return meta.status;
  }

  isNearDuplicate(hashes: HashPair): boolean {
    for (const meta of this.usable()) {
      if (!meta.hash || !meta.mirror) continue;
      const stored: HashPair = { hash: meta.hash as Hash64, mirror: meta.mirror as Hash64 };
      if (isNearDuplicate(hashes, stored)) return true;
    }
    return false;
  }

  async saveMeme(input: MemeInput): Promise<void> {
    const store = this.requireStore();
    const meta: PackMeta = {
      sha: input.sha,
      status: "meme",
      name: input.name,
      createdAt: input.createdAt,
      featureModel: FEATURE_MODEL,
      extractorVersion: PACK_EXTRACTOR_VERSION,
      width: input.width,
      height: input.height,
      hash: [input.hashes.hash[0], input.hashes.hash[1]],
      mirror: [input.hashes.mirror[0], input.hashes.mirror[1]],
      categories: input.categories,
      features: input.features,
      thumbType: input.thumb.type,
      bytes: 0,
    };
    meta.bytes = approximateBytes(meta, input.thumb.data.byteLength);
    await store.write(meta, { sha: input.sha, type: input.thumb.type, data: input.thumb.data });
    this.metas.set(meta.sha, meta);
    this.touch();
  }

  async saveTombstone(sha: string, status: Exclude<PackStatus, "meme">): Promise<void> {
    const store = this.requireStore();
    const meta: PackMeta = {
      sha,
      status,
      name: "",
      createdAt: Date.now(),
      featureModel: FEATURE_MODEL,
      extractorVersion: PACK_EXTRACTOR_VERSION,
      width: 0,
      height: 0,
      hash: null,
      mirror: null,
      categories: [],
      features: null,
      thumbType: "",
      bytes: 0,
    };
    await store.write(meta, null);
    this.metas.set(sha, meta);
    this.touch();
  }

  /** Deletes the whole pack from this device. */
  async clear(): Promise<void> {
    const store = this.requireStore();
    await store.clear();
    this.metas.clear();
    this.thumbs.clear();
    this.touch();
  }

  /** The usable memes as search templates. Names are made unique, since the matcher treats equal names as one meme. */
  templates(): MemeTemplate[] {
    if (this.templatesCache?.revision === this.revision) return this.templatesCache.templates;
    const sorted = this.usable().slice().sort((a, b) => a.createdAt - b.createdAt || (a.sha < b.sha ? -1 : 1));
    const used = new Set<string>();
    const templates: MemeTemplate[] = [];
    for (const meta of sorted) {
      const base = meta.name || "Миний мем";
      let name = base;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n})`;
      used.add(name.toLowerCase());
      templates.push(packTemplateFromMeta(meta, name));
    }
    this.templatesCache = { revision: this.revision, templates };
    return templates;
  }

  /**
   * The index the camera search should use. Without memes it is the public index.
   * With memes it is the personal pack only, or the pack plus the public memes when
   * the mix setting is on.
   */
  searchIndex(base: SearchIndex | null): SearchIndex | null {
    if (this.usableCount() === 0) return base;
    const key = `${this.revision}|${this.mixOn ? 1 : 0}`;
    if (this.indexCache && this.indexCache.key === key && this.indexCache.base === base) return this.indexCache.index;
    const personal = this.templates();
    const index: SearchIndex =
      this.mixOn && base ? { ...base, templates: [...base.templates, ...personal] } : syntheticIndex(personal);
    this.indexCache = { key, base, index };
    return index;
  }

  /** True when the camera searches only the personal pack. */
  personalOnly(): boolean {
    return this.usableCount() > 0 && !this.mixOn;
  }

  /** Called after every change to the pack or the mix setting. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private touch(): void {
    this.revision++;
    for (const listener of this.listeners) listener();
  }

  private requireStore(): PackStore {
    if (!this.store) throw new Error(this.loadError ?? "Хувийн багцын сан ачаалагдаагүй байна.");
    return this.store;
  }

  private async readThumbBlob(sha: string): Promise<Blob | null> {
    const thumb = await this.store?.readThumb(sha);
    return thumb ? new Blob([thumb.data], { type: thumb.type }) : null;
  }
}
