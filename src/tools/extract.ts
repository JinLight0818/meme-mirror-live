import { VisionDetector } from "../vision/detector";
import { extractObservation, FEATURE_MODEL } from "../vision/features";
import type { Observation } from "../types";

type Extraction = Pick<
  Observation,
  "signals" | "quality" | "faceCount" | "facePresent" | "faceQuality" | "faceBox" | "bodyVisible" | "handsInFrame" | "notes"
> & { featureModel: string; imageWidth: number; imageHeight: number };

declare global {
  interface Window {
    __MM__?: { extract: (dataUrl: string) => Promise<Extraction> };
    __MM_READY__?: boolean;
    __MM_ERROR__?: string;
  }
}

const state = document.getElementById("state");
const detector = new VisionDetector();

async function boot() {
  try {
    await detector.load(import.meta.env.BASE_URL, (p) => {
      if (state) state.textContent = p.detail ?? p.stage;
    });
    window.__MM__ = {
      async extract(dataUrl: string): Promise<Extraction> {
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
        const raw = detector.detect(canvas, performance.now());
        const obs = extractObservation(raw, canvas.width / canvas.height, performance.now());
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
          imageWidth: canvas.width,
          imageHeight: canvas.height,
        };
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
