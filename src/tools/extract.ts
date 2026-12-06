import { VisionDetector } from "../vision/detector";
import { extractObservation, FEATURE_MODEL } from "../vision/features";
import type { Observation, RawObservation } from "../types";
import { loadCatalog } from "../catalog";
import { communityIndexWith, loadCommunityPack } from "../community-pack";
import { VectorIndex, type VectorWeights } from "../vision/engine-v2/index";
import {
  VECTOR_FEATURE_MODEL,
  deserializeVector,
  extractVector,
  serializeVector,
  type FeatureVector,
  type SerializedVector,
} from "../vision/engine-v2/vector";
import { searchCatalog } from "../vision/matcher";
import { rankCandidates, rankPoints } from "../vision/ranking";

type Extraction = Pick<
  Observation,
  "signals" | "quality" | "faceCount" | "facePresent" | "faceQuality" | "faceBox" | "bodyVisible" | "handsInFrame" | "notes"
> & { featureModel: string; imageWidth: number; imageHeight: number };

type RawExtraction = {
  raw: RawObservation;
  imageWidth: number;
  imageHeight: number;
  featureModel: string;
};

type VectorRow = { id: string; vector: SerializedVector };
type Ranking = { detected: boolean; candidates: { id: string; score: number }[] };

declare global {
  interface Window {
    __MM__?: {
      extract: (dataUrl: string) => Promise<Extraction>;
      detectRaw: (dataUrl: string) => Promise<RawExtraction>;
      observeRaw: (raw: RawObservation, aspect: number) => Extraction;
      vectorFeatureModel: string;
      activeDelegate: string;
      extractVector: (dataUrl: string, width?: number) => Promise<SerializedVector | null>;
      setVectorIndex: (rows: VectorRow[], weights?: Record<string, VectorWeights>, reachFloors?: number[]) => void;
      compareAugmentation: (dataUrl: string, widths: number[]) => Promise<Record<string, Ranking>>;
    };
    __MM_READY__?: boolean;
    __MM_ERROR__?: string;
  }
}

function extractionOf(obs: Observation, width: number, height: number): Extraction {
  return {
    signals: obs.signals,
    quality: obs.quality,
    faceCount: obs.faceCount,
    facePresent: obs.facePresent,
    faceQuality: obs.faceQuality,
    faceBox: obs.faceBox,
    bodyVisible: obs.bodyVisible,
    handsInFrame: obs.handsInFrame,
    notes: obs.notes,
    featureModel: FEATURE_MODEL,
    imageWidth: width,
    imageHeight: height,
  };
}

async function canvasFrom(dataUrl: string): Promise<HTMLCanvasElement> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("image decode failed"));
    el.src = dataUrl;
  });
  const max = 960;
  const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d context unavailable");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const state = document.getElementById("state");
// One still image at a time: do not let VIDEO tracking state leak from the
// previous meme into the next reference extraction.
const detector = new VisionDetector("IMAGE");
const vectorIndexes = new Map<string, VectorIndex<string>>();
let legacyCatalogs: ReturnType<typeof loadLegacyCatalogs> | undefined;

async function loadLegacyCatalogs() {
  const [verified, community] = await Promise.all([loadCatalog(), loadCommunityPack()]);
  if (community.reason !== "ok") throw new Error(`Legacy community pack unavailable (${community.reason})`);
  return { verified, community: communityIndexWith(verified, community.templates, new Set()) };
}

async function detectCanvas(canvas: HTMLCanvasElement, width?: number) {
  const aspect = canvas.width / canvas.height;
  const input = width && width < canvas.width
    ? await createImageBitmap(canvas, {
      resizeWidth: width,
      resizeHeight: Math.max(1, Math.round(width / aspect)),
      resizeQuality: "low",
    })
    : canvas;
  try {
    return { raw: detector.detect(input, performance.now()), aspect: input.width / input.height };
  } finally {
    if (input instanceof ImageBitmap) input.close();
  }
}

async function boot() {
  try {
    const vectorLab = new URLSearchParams(location.search).has("vector");
    await detector.load(import.meta.env.BASE_URL, (p) => {
      if (state) state.textContent = p.detail ?? p.stage;
    }, vectorLab ? { search: location.search } : {});
    window.__MM__ = {
      async extract(dataUrl: string): Promise<Extraction> {
        const canvas = await canvasFrom(dataUrl);
        const raw = detector.detect(canvas, performance.now());
        const obs = extractObservation(raw, canvas.width / canvas.height, performance.now());
        return extractionOf(obs, canvas.width, canvas.height);
      },
      async detectRaw(dataUrl: string): Promise<RawExtraction> {
        const canvas = await canvasFrom(dataUrl);
        const raw = detector.detect(canvas, performance.now());
        return { raw, imageWidth: canvas.width, imageHeight: canvas.height, featureModel: FEATURE_MODEL };
      },
      observeRaw(raw: RawObservation, aspect: number): Extraction {
        const obs = extractObservation(raw, aspect, performance.now());
        return extractionOf(obs, Math.round(aspect * 1000), 1000);
      },
      vectorFeatureModel: VECTOR_FEATURE_MODEL,
      activeDelegate: detector.activeDelegate,
      async extractVector(dataUrl, width) {
        const canvas = await canvasFrom(dataUrl);
        const { raw, aspect } = await detectCanvas(canvas, width);
        const vector = extractVector(raw, aspect);
        return vector ? serializeVector(vector) : null;
      },
      setVectorIndex(rows, weights, reachFloors) {
        const references = rows.map((row): { item: string; vector: FeatureVector } => {
          const vector = deserializeVector(row.vector);
          if (!vector) throw new Error(`Invalid vector for ${row.id}`);
          return { item: row.id, vector };
        });
        const groupKey = (item: string) => item;
        vectorIndexes.clear();
        vectorIndexes.set("default", new VectorIndex(references, { groupKey }));
        for (const [id, weight] of Object.entries(weights ?? {})) {
          vectorIndexes.set(id, new VectorIndex(references, { weights: weight, groupKey }));
        }
        for (const floor of reachFloors ?? []) {
          vectorIndexes.set(`floor-${floor}`, new VectorIndex(references, { reachFloor: floor, groupKey }));
        }
      },
      async compareAugmentation(dataUrl, widths) {
        const { verified, community } = await (legacyCatalogs ??= loadLegacyCatalogs());
        const canvas = await canvasFrom(dataUrl);
        const results: Record<string, Ranking> = {};
        for (const width of widths) {
          const { raw, aspect } = await detectCanvas(canvas, width);
          const observation = width === 0 ? extractObservation(raw, aspect) : undefined;
          if (observation) {
            const ranking = rankCandidates([searchCatalog(verified, observation, 3), searchCatalog(community, observation, 3)]);
            results["v1/original"] = {
              detected: observation.facePresent || observation.bodyVisible,
              candidates: ranking.slice(0, 3).map((m) => ({ id: m.template.id, score: rankPoints(m) })),
            };
          }
          if (!vectorIndexes.size) continue;
          const vector = extractVector(raw, aspect, { observation });
          for (const [key, index] of vectorIndexes) {
            results[`v2/${width || "original"}/${key}`] = {
              detected: vector !== null,
              candidates: vector ? index.search(vector, 3).map(({ item, score }) => ({ id: item, score })) : [],
            };
          }
        }
        return results;
      },
    };
    window.__MM_READY__ = true;
    document.body.dataset.ready = "1";
    if (state) state.textContent = "ready";
  } catch (e) {
    window.__MM_ERROR__ = (e as Error).message;
    if (state) state.textContent = `error: ${(e as Error).message}`;
    console.error(e);
  }
}

void boot();
