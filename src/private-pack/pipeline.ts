import type { CameraCategory, TemplateSignalSet } from "../types";
import { extractObservation } from "../vision/features";
import { PHASH_SIZE, greyFromRgba, mirrorGrey, pHash, sha256Hex, type HashPair } from "./hash";
import { buildPackPanel } from "./features";
import type { Analysis, ImportDeps } from "./import";
import type { PrivatePack } from "./manager";
import type { StillExtractor } from "./still-extractor";

/** Same canvas size the catalog extractor uses (src/tools/extract.ts), so features are comparable. */
export const IMAGE_MAX_SIDE = 960;
/** Thumbnails are kept small: the pack can hold 1000 of them. */
export const THUMB_MAX_SIDE = 480;

export interface PreparedImage {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  hashes: HashPair;
}

let hashCanvas: HTMLCanvasElement | null = null;

function fitSide(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function contextOf(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D context алга.");
  return ctx;
}

function hashesOf(canvas: HTMLCanvasElement): HashPair {
  if (!hashCanvas) hashCanvas = document.createElement("canvas");
  hashCanvas.width = PHASH_SIZE;
  hashCanvas.height = PHASH_SIZE;
  const ctx = contextOf(hashCanvas);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, PHASH_SIZE, PHASH_SIZE);
  const data = ctx.getImageData(0, 0, PHASH_SIZE, PHASH_SIZE).data;
  const grey = greyFromRgba(data, PHASH_SIZE * PHASH_SIZE);
  return { hash: pHash(grey), mirror: pHash(mirrorGrey(grey)) };
}

/** Decodes a picked file to the extraction canvas and computes its hashes. Throws for unreadable files. */
export async function prepareImage(file: Blob): Promise<PreparedImage> {
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = fitSide(bitmap.width, bitmap.height, IMAGE_MAX_SIDE);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    contextOf(canvas).drawImage(bitmap, 0, 0, width, height);
    return { canvas, width, height, hashes: hashesOf(canvas) };
  } finally {
    bitmap.close();
  }
}

/** WebP when the browser can encode it, otherwise JPEG. */
export async function thumbnailOf(canvas: HTMLCanvasElement): Promise<{ type: string; data: ArrayBuffer }> {
  const { width, height } = fitSide(canvas.width, canvas.height, THUMB_MAX_SIDE);
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = contextOf(out);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, width, height);
  for (const [type, quality] of [
    ["image/webp", 0.8],
    ["image/jpeg", 0.85],
  ] as const) {
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, type, quality));
    if (blob && blob.type === type) return { type, data: await blob.arrayBuffer() };
  }
  throw new Error("Зургийн thumbnail кодлогдсонгүй.");
}

/** Still-image analysis with the catalog's rules: no pose, too few signals, or features. */
export async function analyseImage(prepared: PreparedImage, extractor: StillExtractor): Promise<Analysis> {
  const bitmap = await createImageBitmap(prepared.canvas);
  const extracted = await extractor.detect(bitmap, prepared.width, prepared.height);
  const observation = extractObservation(extracted.observation, prepared.width / prepared.height, performance.now());
  if (!observation.facePresent && !observation.bodyVisible && observation.handsInFrame === 0) return { kind: "no-pose" };
  const panel = buildPackPanel(observation);
  if (!panel.ok) return { kind: "too-few" };
  return { kind: "meme", categories: panel.categories as CameraCategory[], features: panel.features as TemplateSignalSet };
}

/** Wires the pure import state machine to the browser: files, pack store and still worker. */
export function browserImportDeps(pack: PrivatePack, extractor: StillExtractor): ImportDeps<File, PreparedImage> {
  const timed = async <T>(stat: { push(ms: number): void }, work: () => Promise<T>): Promise<T> => {
    const started = performance.now();
    const result = await work();
    stat.push(performance.now() - started);
    return result;
  };
  return {
    digest: async (file) => sha256Hex(await file.arrayBuffer()),
    knownStatus: (sha) => pack.knownStatus(sha),
    memeCount: () => pack.usableCount(),
    prepare: (file) => timed(pack.timings.prepare, () => prepareImage(file)),
    isDuplicate: (prepared) => pack.isNearDuplicate(prepared.hashes),
    analyse: (prepared) => timed(pack.timings.analyse, () => analyseImage(prepared, extractor)),
    thumbnail: (prepared) => timed(pack.timings.thumbnail, () => thumbnailOf(prepared.canvas)),
    save: (meme) => timed(pack.timings.save, () => pack.saveMeme(meme)),
    saveTombstone: (sha, status) => pack.saveTombstone(sha, status),
    release: (prepared) => {
      prepared.canvas.width = 0;
      prepared.canvas.height = 0;
    },
    now: () => Date.now(),
  };
}
