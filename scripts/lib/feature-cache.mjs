import { createHash } from "node:crypto";

export const EXTRACTOR_VERSION = "browser-features-6";

export function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function normalizeBox(box) {
  if (!Array.isArray(box) || box.length !== 4) throw new Error(`Invalid panel box: ${JSON.stringify(box)}`);
  const values = box.map((value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(`Invalid panel box value: ${JSON.stringify(box)}`);
    return Math.min(1, Math.max(0, n));
  });
  const [x, y, w, h] = values;
  if (w <= 0.02 || h <= 0.02 || x + w > 1.001 || y + h > 1.001) {
    throw new Error(`Panel box out of bounds: ${JSON.stringify(box)}`);
  }
  return values;
}

/**
 * Same canonical payload as python/common.py::panel_fingerprint. Box numbers are
 * fixed-precision strings so both runtimes hash identical bytes.
 */
export function jobFingerprint(sourceSha256, box, featureModel) {
  const payload = {
    box: normalizeBox(box).map((value) => value.toFixed(5)),
    featureModel,
    sourceSha256,
  };
  return sha256Hex(JSON.stringify(payload));
}

export function orientedSize(meta) {
  const width = Number(meta?.width ?? 0);
  const height = Number(meta?.height ?? 0);
  const orientation = Number(meta?.orientation ?? 1);
  if (orientation >= 5 && orientation <= 8) return { width: height, height: width };
  return { width, height };
}

export function cacheHit(row, wanted) {
  if (!row || row.key !== wanted.key) return false;
  if (row.featureModel !== wanted.featureModel) return false;
  if (row.extractorVersion !== EXTRACTOR_VERSION) return false;
  if (row.sourceSha256 !== wanted.sourceSha256) return false;
  if (row.jobFingerprint !== wanted.jobFingerprint) return false;
  try {
    const box = normalizeBox(row.box);
    return box.every((value, i) => value.toFixed(5) === wanted.box[i].toFixed(5));
  } catch {
    return false;
  }
}
