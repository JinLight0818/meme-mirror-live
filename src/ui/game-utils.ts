/**
 * Small, DOM-free helpers for the camera/game UI.
 *
 * They are deliberately pure so the browser-facing behaviour (codec choice,
 * file naming, countdown text) can be unit-tested without a camera or a
 * shared e2e port.
 */

export const WEBM_MIME_CANDIDATES = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
] as const;

/** Pick the best WebM MediaRecorder MIME that this browser reports. */
export function pickWebmMime(isSupported: (mime: string) => boolean): string | null {
  for (const mime of WEBM_MIME_CANDIDATES) {
    try {
      if (isSupported(mime)) return mime;
    } catch {
      // A broken isTypeSupported implementation must not stop the fallback.
    }
  }
  return null;
}

/** True only for a real WebM MIME type (optionally with a codecs parameter). */
export function isWebmMime(mime: string): boolean {
  return /^video\/webm(?:\s*;|$)/i.test(mime.trim());
}

/** A predictable, path-safe local download name. */
export function exportFileName(templateId: string, ext: "png" | "webm" | "gif"): string {
  const safe = templateId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `meme-mirror-${safe || "meme"}.${ext}`;
}

/** Coarse progress for the three model downloads plus WASM. */
export function modelStagePercent(stage: string | undefined): number {
  switch (stage) {
    case "wasm":
      return 8;
    case "face":
      return 32;
    case "pose":
      return 64;
    case "hand":
      return 88;
    case "ready":
      return 100;
    default:
      return 0;
  }
}

/** Clamped value used by the capture progress bar (0…1). */
export function captureProgress(remainingMs: number, totalMs: number): number {
  if (!Number.isFinite(remainingMs) || !Number.isFinite(totalMs) || totalMs <= 0) return 0;
  return Math.min(1, Math.max(0, 1 - remainingMs / totalMs));
}

/** Visible countdown/capture number, without locale surprises. */
export function countdownNumber(phase: "countdown" | "capture", remainingMs: number): string {
  const left = Math.max(0, remainingMs);
  if (phase === "countdown") return String(Math.max(1, Math.ceil(left / 1000)));
  return (left / 1000).toFixed(1);
}

export type CountdownPhase = "countdown" | "capture";

/**
 * Build the screen-reader announcement. The visual countdown updates every
 * frame, but we only announce each whole second (and never tenths).
 */
export function countdownAnnouncement(phase: CountdownPhase, remainingMs: number): string {
  const whole = Math.max(0, Math.ceil(remainingMs / 1000));
  if (phase === "countdown") {
    return whole > 0 ? `Дуурайлт ${whole} секундын дараа эхэлнэ.` : "Дуурайлт эхэллээ.";
  }
  if (whole <= 0) return "Дуурайлт дууслаа.";
  return `Дуурайж байна. ${whole} секунд үлдлээ.`;
}

/** Human-readable blob size for the export confirmation. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
