import { encodeGif, type GifFrame } from "./gif";

export type ExportFormat = "webm" | "gif" | "png";

export interface ExportOptions {
  format: ExportFormat;
  userSnapshot: string | null;
  targetImageUrl: string;
  targetName: string;
  targetAuthor: string;
  targetLicense: string;
  targetSource: string;
  score: number;
  showScore: boolean;
  showAttribution: boolean;
  liveVideo?: HTMLVideoElement | null;
  durationMs?: number;
  onProgress?: (fraction: number, label: string) => void;
}

export interface ExportResult {
  blob: Blob;
  extension: ExportFormat;
  mime: string;
  width: number;
  height: number;
  durationMs: number;
  frames?: number;
}

export function webmMime(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return null;
}

export function defaultExportFormat(): ExportFormat {
  if (!webmMime()) return "gif";
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 8;
  return cores <= 3 || memory <= 2 ? "png" : "webm";
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Экспортын зургийг нээж чадсангүй."));
    image.src = url;
  });
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
  w: number,
  h: number,
  zoom: number,
  mirror = false,
) {
  if (!sourceWidth || !sourceHeight) return;
  const scale = Math.max(w / sourceWidth, h / sourceHeight) * zoom;
  const dw = sourceWidth * scale;
  const dh = sourceHeight * scale;
  ctx.save();
  ctx.translate(x, y);
  if (mirror) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    ctx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
  ctx.restore();
}

function drawContain(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  if (!sourceWidth || !sourceHeight) return;
  const scale = Math.min(w / sourceWidth, h / sourceHeight);
  const dw = sourceWidth * scale;
  const dh = sourceHeight * scale;
  ctx.drawImage(source, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function ellipsis(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2);
    const candidate = `${text.slice(0, mid)}…`;
    if (ctx.measureText(candidate).width <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return `${text.slice(0, low)}…`;
}

function easeOut(t: number): number {
  return 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
}

export async function buildShortLoop(options: ExportOptions): Promise<ExportResult> {
  const durationMs = Math.max(800, options.durationMs ?? 2400);
  const mime = options.format === "webm" ? webmMime() : null;
  if (options.format === "webm" && !mime) {
    throw new Error("Энэ браузер WebM кодлогч дэмжихгүй байна. GIF эсвэл PNG сонгоно уу.");
  }

  const [target, snapshot] = await Promise.all([
    loadImage(options.targetImageUrl),
    options.userSnapshot ? loadImage(options.userSnapshot).catch(() => null) : Promise.resolve(null),
  ]);
  const size =
    options.format === "gif"
      ? { width: 640, height: 360 }
      : options.format === "webm"
        ? { width: 960, height: 540 }
        : { width: 1280, height: 720 };
  const { width: W, height: H } = size;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Экспортын canvas үүсгэж чадсангүй.");
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  const padding = Math.round(W * 0.045);
  const header = Math.round(H * 0.105);
  const footer = Math.round(H * 0.165);
  const contentY = header;
  const contentH = H - header - footer;
  const gap = Math.round(W * 0.018);
  const panelW = Math.round((W - padding * 2 - gap) / 2);
  const panelH = contentH;
  const leftX = padding;
  const rightX = padding + panelW + gap;
  const radius = Math.round(W * 0.018);
  const video = options.liveVideo;
  const useVideo = !!video && video.readyState >= 2 && !!video.videoWidth;

  const render = (t: number) => {
    const progress = Math.max(0, Math.min(1, t / durationMs));
    const settle = easeOut(progress);
    ctx.fillStyle = "#0d0d10";
    ctx.fillRect(0, 0, W, H);

    // Header.
    ctx.fillStyle = "#f5f2e9";
    ctx.font = `800 ${Math.round(H * 0.048)}px ui-sans-serif, system-ui, "Noto Sans", sans-serif`;
    ctx.textBaseline = "middle";
    ctx.fillText("Meme Mirror", padding, header * 0.48);
    ctx.fillStyle = "#a8a6b0";
    ctx.font = `600 ${Math.round(H * 0.023)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = "right";
    const durationLabel =
      options.format === "png"
        ? "нэг кадр · төхөөрөмж дээр"
        : `${(durationMs / 1000).toFixed(1)} сек давталт · төхөөрөмж дээр`;
    ctx.fillText(durationLabel, W - padding, header * 0.48);
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(244,197,66,0.9)";
    ctx.fillRect(padding, header * 0.78, (W - padding * 2) * settle, Math.max(2, H * 0.005));

    // Camera frame.
    roundedRect(ctx, leftX, contentY, panelW, panelH, radius);
    ctx.fillStyle = "#08080b";
    ctx.fill();
    ctx.save();
    roundedRect(ctx, leftX, contentY, panelW, panelH, radius);
    ctx.clip();
    const cameraZoom = reducedMotion ? 1 : 1.02 + 0.045 * settle;
    if (useVideo) {
      drawCover(ctx, video, video.videoWidth, video.videoHeight, leftX, contentY, panelW, panelH, 1, true);
    } else if (snapshot) {
      drawCover(ctx, snapshot, snapshot.naturalWidth, snapshot.naturalHeight, leftX, contentY, panelW, panelH, cameraZoom);
    } else {
      ctx.fillStyle = "#15151b";
      ctx.fillRect(leftX, contentY, panelW, panelH);
      ctx.fillStyle = "#7d7b87";
      ctx.textAlign = "center";
      ctx.font = `600 ${Math.round(H * 0.03)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillText("Камерын агшин", leftX + panelW / 2, contentY + panelH / 2);
      ctx.textAlign = "left";
    }
    const vignette = ctx.createLinearGradient(0, contentY + panelH * 0.52, 0, contentY + panelH);
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(1, "rgba(0,0,0,0.72)");
    ctx.fillStyle = vignette;
    ctx.fillRect(leftX, contentY, panelW, panelH);
    ctx.restore();
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    roundedRect(ctx, leftX, contentY, panelW, panelH, radius);
    ctx.stroke();

    // Target frame.
    roundedRect(ctx, rightX, contentY, panelW, panelH, radius);
    ctx.fillStyle = "#141419";
    ctx.fill();
    ctx.save();
    roundedRect(ctx, rightX, contentY, panelW, panelH, radius);
    ctx.clip();
    const targetZoom = reducedMotion ? 1 : 1.06 - 0.06 * settle;
    ctx.translate(rightX + panelW / 2, contentY + panelH / 2);
    ctx.scale(targetZoom, targetZoom);
    drawContain(ctx, target, target.naturalWidth, target.naturalHeight, -panelW / 2, -panelH / 2, panelW, panelH);
    ctx.restore();
    ctx.strokeStyle = "rgba(244,197,66,0.38)";
    ctx.lineWidth = 1.5;
    roundedRect(ctx, rightX, contentY, panelW, panelH, radius);
    ctx.stroke();

    // Labels / score.
    const textBottom = contentY + panelH - Math.round(H * 0.045);
    if (options.showScore) {
      const shownScore = Math.round(options.score * Math.min(1, progress * 1.7));
      ctx.fillStyle = "#f4c542";
      ctx.font = `850 ${Math.round(H * 0.082)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillText(`${shownScore}`, leftX + Math.round(W * 0.026), textBottom);
      const scoreWidth = ctx.measureText(`${shownScore}`).width;
      ctx.fillStyle = "#a8a6b0";
      ctx.font = `600 ${Math.round(H * 0.026)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillText("/100", leftX + Math.round(W * 0.026) + scoreWidth + 6, textBottom + 2);
    }
    ctx.fillStyle = "rgba(8,8,11,0.66)";
    ctx.font = `700 ${Math.round(H * 0.024)}px ui-sans-serif, system-ui, sans-serif`;
    const tag = "ТА";
    const tagWidth = ctx.measureText(tag).width + Math.round(W * 0.018);
    roundedRect(ctx, leftX + Math.round(W * 0.02), contentY + Math.round(H * 0.025), tagWidth, Math.round(H * 0.042), 999);
    ctx.fill();
    ctx.fillStyle = "#f5f2e9";
    ctx.fillText(tag, leftX + Math.round(W * 0.029), contentY + Math.round(H * 0.046));

    ctx.fillStyle = "#f5f2e9";
    ctx.font = `750 ${Math.round(H * 0.034)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = "right";
    ctx.fillText(ellipsis(ctx, options.targetName, panelW - Math.round(W * 0.04)), rightX + panelW - Math.round(W * 0.02), textBottom);
    ctx.fillStyle = "rgba(244,197,66,0.94)";
    ctx.font = `700 ${Math.round(H * 0.022)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillText("ЗОРИЛТОТ МЕМ", rightX + panelW - Math.round(W * 0.02), contentY + Math.round(H * 0.046));
    ctx.textAlign = "left";

    // Attribution / privacy footer. CC BY & CC BY-SA are always shown.
    if (options.showAttribution) {
      const credit = ellipsis(
        ctx,
        `${options.targetName} · ${options.targetAuthor} · ${options.targetLicense}${options.targetSource ? ` · ${options.targetSource}` : ""}`,
        W - padding * 2,
      );
      ctx.fillStyle = "#a8a6b0";
      ctx.font = `500 ${Math.round(H * 0.021)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillText(credit, padding, H - footer * 0.62);
      ctx.fillStyle = "#7d7b87";
      ctx.font = `500 ${Math.round(H * 0.019)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillText(
        "Meme Mirror · browser дотор боловсруулсан · сервер рүү илгээгээгүй",
        padding,
        H - footer * 0.38,
      );
    } else {
      ctx.fillStyle = "#7d7b87";
      ctx.font = `500 ${Math.round(H * 0.019)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillText("Meme Mirror · browser дотор боловсруулсан", padding, H - footer * 0.45);
    }
    const barY = H - Math.round(H * 0.018);
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.fillRect(padding, barY, W - padding * 2, Math.max(2, Math.round(H * 0.003)));
    ctx.fillStyle = "rgba(244,197,66,0.85)";
    ctx.fillRect(padding, barY, (W - padding * 2) * progress, Math.max(2, Math.round(H * 0.003)));
  };

  render(0);
  options.onProgress?.(0, "Экспорт бэлтгэж байна…");

  if (options.format === "png") {
    render(durationMs);
    options.onProgress?.(1, "PNG үүсгэж байна…");
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("PNG үүсгэж чадсангүй.");
    return { blob, extension: "png", mime: "image/png", width: W, height: H, durationMs: 0, frames: 1 };
  }

  if (options.format === "gif") {
    const frames: GifFrame[] = [];
    const fps = 10;
    const count = Math.max(2, Math.round((durationMs / 1000) * fps));
    const delay = 1000 / fps;
    for (let i = 0; i < count; i++) {
      render((i / (count - 1)) * durationMs);
      const image = ctx.getImageData(0, 0, W, H);
      frames.push({ data: image.data, width: W, height: H, delayMs: delay });
      options.onProgress?.((i + 1) / count, `GIF кадр ${i + 1}/${count}…`);
      // Real-time spacing lets a live camera contribute actual movement.
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    options.onProgress?.(1, "GIF кодлож байна…");
    const bytes = encodeGif(frames, 0);
    return {
      blob: new Blob([bytes as BlobPart], { type: "image/gif" }),
      extension: "gif",
      mime: "image/gif",
      width: W,
      height: H,
      durationMs: count * delay,
      frames: count,
    };
  }

  const type = mime!;
  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 4_500_000 });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data);
  };
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new Error("WebM бичлэг үүсгэхэд алдаа гарлаа."));
  });
  recorder.start(100);
  const startedAt = performance.now();
  await new Promise<void>((resolve) => {
    const tick = (now: number) => {
      const elapsed = now - startedAt;
      render(elapsed);
      options.onProgress?.(Math.min(1, elapsed / durationMs), "WebM бичиж байна…");
      if (elapsed >= durationMs) {
        resolve();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  recorder.stop();
  await stopped;
  for (const track of stream.getTracks()) track.stop();
  const blob = new Blob(chunks, { type });
  if (!blob.size) throw new Error("WebM хоосон үүссэн. GIF эсвэл PNG сонгоно уу.");
  return { blob, extension: "webm", mime: type, width: W, height: H, durationMs, frames: undefined };
}
