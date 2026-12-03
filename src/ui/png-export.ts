import { assetUrl } from "../catalog";
import type { MemeTemplate } from "../types";

interface PngExportInput {
  /** JPEG data URL captured from the user's own camera, never uploaded. */
  snapshot: string;
  template: MemeTemplate;
  score: number;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Зургийг нээж чадсангүй."));
    img.src = url;
  });
}

/**
 * Build the downloadable PNG. This module is dynamically imported so the
 * encoder and its DOM helpers stay out of the first camera-ready bundle.
 */
export async function createMimicPng(input: PngExportInput): Promise<Blob> {
  const { snapshot, template, score } = input;
  const [targetImg, shotImg] = await Promise.all([
    loadImage(assetUrl(template.image.preview)),
    loadImage(snapshot),
  ]);
  const canvas = document.createElement("canvas");
  const W = 1400;
  const H = 900;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context алга.");
  ctx.fillStyle = "#101014";
  ctx.fillRect(0, 0, W, H);
  const drawFit = (img: HTMLImageElement, x: number, y: number, w: number, h: number) => {
    const r = Math.min(w / img.naturalWidth, h / img.naturalHeight);
    const iw = img.naturalWidth * r;
    const ih = img.naturalHeight * r;
    ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
  };
  drawFit(shotImg, 40, 90, 640, 560);
  drawFit(targetImg, 720, 90, 640, 560);
  ctx.fillStyle = "#f5f2e9";
  ctx.font = "700 34px ui-sans-serif, system-ui, sans-serif";
  ctx.fillText("Meme Mirror", 40, 54);
  ctx.font = "600 18px ui-sans-serif, system-ui, sans-serif";
  ctx.fillStyle = "#a8a6b0";
  ctx.fillText(template.name, 720, 690);
  ctx.fillStyle = "#f4c542";
  ctx.font = "800 44px ui-sans-serif, system-ui, sans-serif";
  ctx.fillText(`${Math.round(score)}/100`, 40, 710);
  ctx.fillStyle = "#a8a6b0";
  ctx.font = "400 14px ui-sans-serif, system-ui, sans-serif";
  ctx.fillText("төстэй байдлын оноо · төхөөрөмж дээр боловсруулсан · " + new Date().toLocaleDateString("mn-MN"), 40, 740);
  ctx.fillText(`Эх сурвалж: ${template.attribution.sourceUrl}`, 40, 764);
  ctx.fillText(`${template.attribution.license} · ${template.attribution.author}`, 40, 786);
  ctx.fillStyle = "#7d7b87";
  ctx.fillText("PNG нь зөвхөн таны төхөөрөмж дээр үүссэн. Сервер рүү илгээгээгүй.", 40, 830);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("PNG үүсгэж чадсангүй.");
  return blob;
}
