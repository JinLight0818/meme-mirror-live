import { describe, expect, it } from "vitest";
import {
  DUPLICATE_MAX_DISTANCE,
  greyFromRgba,
  hammingDistance,
  isNearDuplicate,
  mirrorGrey,
  pHash,
  sha256Hex,
  type HashPair,
} from "../src/private-pack/hash";

/** Small deterministic PRNG so the tests do not depend on Math.random. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gradientWithSpot(): Float64Array {
  // Left-right asymmetric: a bright block on the left and a gradient down the image.
  const g = new Float64Array(32 * 32);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const block = x < 11 && y > 6 && y < 24 ? 220 : 0;
      g[y * 32 + x] = block + y * 3 + x * 0.5;
    }
  }
  return g;
}

function pairOf(grey: Float64Array): HashPair {
  return { hash: pHash(grey), mirror: pHash(mirrorGrey(grey)) };
}

describe("exact duplicates", () => {
  it("hashes the bytes with SHA-256", async () => {
    const bytes = new TextEncoder().encode("abc").buffer;
    expect(await sha256Hex(bytes)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("pHash", () => {
  it("is stable for the same image and has zero distance to itself", () => {
    const g = gradientWithSpot();
    expect(pHash(g)).toEqual(pHash(g));
    expect(hammingDistance(pHash(g), pHash(g))).toBe(0);
  });

  it("treats a mirrored copy of a stored meme as a duplicate, in either direction", () => {
    const original = gradientWithSpot();
    const stored = pairOf(original);
    const flipped = mirrorGrey(original);
    const candidate = pairOf(flipped);
    expect(isNearDuplicate(candidate, stored)).toBe(true);
    expect(isNearDuplicate(stored, candidate)).toBe(true);
  });

  it("does not merge unrelated images", () => {
    const rand = prng(7);
    const noise = new Float64Array(32 * 32).map(() => rand() * 255);
    const smooth = new Float64Array(32 * 32).map((_, i) => ((i % 32) / 31) * 255);
    const d = hammingDistance(pHash(noise), pHash(smooth));
    expect(d).toBeGreaterThan(DUPLICATE_MAX_DISTANCE);
    expect(isNearDuplicate(pairOf(noise), pairOf(smooth))).toBe(false);
  });

  it("still matches a re-encoded copy with small brightness noise", () => {
    const rand = prng(11);
    const original = gradientWithSpot();
    const noisy = original.map((v) => v + (rand() - 0.5) * 6);
    expect(hammingDistance(pHash(original), pHash(noisy))).toBeLessThanOrEqual(DUPLICATE_MAX_DISTANCE);
  });

  it("rejects inputs that are not 32x32", () => {
    expect(() => pHash(new Float64Array(10))).toThrow();
  });
});

describe("greyscale", () => {
  it("uses luminance weights", () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
    const grey = greyFromRgba(rgba, 3);
    expect(grey[0]).toBeCloseTo(0.299 * 255, 6);
    expect(grey[1]).toBeCloseTo(0.587 * 255, 6);
    expect(grey[2]).toBeCloseTo(0.114 * 255, 6);
  });
});
