/**
 * Exact and near-duplicate detection for personal memes.
 * - SHA-256 of the file bytes: identical files.
 * - pHash (32x32 grey, DCT, 8x8 low frequencies, median threshold): near duplicates.
 *   Each image is hashed as-is and mirrored, so a flipped copy of a stored meme is a duplicate too.
 */

/** A 64-bit hash as two unsigned 32-bit halves: [bits 0-31, bits 32-63]. */
export type Hash64 = readonly [number, number];

export interface HashPair {
  hash: Hash64;
  mirror: Hash64;
}

/** Hamming distance at or below this (out of 64 bits) counts as the same meme. */
export const DUPLICATE_MAX_DISTANCE = 8;

export const PHASH_SIZE = 32;
const LOW = 8;

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  let out = "";
  for (const byte of new Uint8Array(digest)) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** Greyscale (0..255) of an RGBA buffer, luminance weights, row-major. */
export function greyFromRgba(rgba: Uint8ClampedArray | Uint8Array, pixels: number): Float64Array {
  const grey = new Float64Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    grey[i] = 0.299 * (rgba[o] ?? 0) + 0.587 * (rgba[o + 1] ?? 0) + 0.114 * (rgba[o + 2] ?? 0);
  }
  return grey;
}

export function mirrorGrey(grey: Float64Array, size = PHASH_SIZE): Float64Array {
  const out = new Float64Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) out[y * size + x] = grey[y * size + (size - 1 - x)] ?? 0;
  }
  return out;
}

// cos((2x+1) u pi / 2N) for the 8 lowest frequencies, orthonormal scaling applied per row.
const COS: Float64Array[] = (() => {
  const rows: Float64Array[] = [];
  for (let u = 0; u < LOW; u++) {
    const row = new Float64Array(PHASH_SIZE);
    const alpha = u === 0 ? Math.sqrt(1 / PHASH_SIZE) : Math.sqrt(2 / PHASH_SIZE);
    for (let x = 0; x < PHASH_SIZE; x++) row[x] = alpha * Math.cos(((2 * x + 1) * u * Math.PI) / (2 * PHASH_SIZE));
    rows.push(row);
  }
  return rows;
})();

/** pHash of a 32x32 greyscale image (row-major, length 1024). */
export function pHash(grey: Float64Array): Hash64 {
  if (grey.length !== PHASH_SIZE * PHASH_SIZE) throw new Error("pHash expects a 32x32 greyscale image");
  // Rows first: partial[u][y] = sum_x grey[y][x] * COS[u][x]
  const partial: Float64Array[] = [];
  for (let u = 0; u < LOW; u++) {
    const row = new Float64Array(PHASH_SIZE);
    for (let y = 0; y < PHASH_SIZE; y++) {
      let sum = 0;
      for (let x = 0; x < PHASH_SIZE; x++) sum += (grey[y * PHASH_SIZE + x] ?? 0) * (COS[u]?.[x] ?? 0);
      row[y] = sum;
    }
    partial.push(row);
  }
  // Then columns: coeff[u][v] = sum_y partial[u][y] * COS[v][y]
  const coeff = new Float64Array(LOW * LOW);
  for (let u = 0; u < LOW; u++) {
    for (let v = 0; v < LOW; v++) {
      let sum = 0;
      for (let y = 0; y < PHASH_SIZE; y++) sum += (partial[u]?.[y] ?? 0) * (COS[v]?.[y] ?? 0);
      coeff[u * LOW + v] = sum;
    }
  }
  const sorted = Array.from(coeff).sort((a, b) => a - b);
  const median = (sorted[31]! + sorted[32]!) / 2;
  let lo = 0;
  let hi = 0;
  for (let k = 0; k < 64; k++) {
    if ((coeff[k] ?? 0) > median) {
      if (k < 32) lo |= 1 << k;
      else hi |= 1 << (k - 32);
    }
  }
  return [lo >>> 0, hi >>> 0];
}

function popcount32(value: number): number {
  let x = value | 0;
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

export function hammingDistance(a: Hash64, b: Hash64): number {
  return popcount32(a[0] ^ b[0]) + popcount32(a[1] ^ b[1]);
}

/** True when either orientation of the candidate is within the distance of either stored orientation. */
export function isNearDuplicate(candidate: HashPair, stored: HashPair, maxDistance = DUPLICATE_MAX_DISTANCE): boolean {
  return (
    hammingDistance(candidate.hash, stored.hash) <= maxDistance ||
    hammingDistance(candidate.mirror, stored.hash) <= maxDistance ||
    hammingDistance(candidate.hash, stored.mirror) <= maxDistance ||
    hammingDistance(candidate.mirror, stored.mirror) <= maxDistance
  );
}
