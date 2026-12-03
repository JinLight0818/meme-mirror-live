import { describe, expect, it } from "vitest";
import {
  EXTRACTOR_VERSION,
  cacheHit,
  jobFingerprint,
  normalizeBox,
  orientedSize,
} from "../scripts/lib/feature-cache.mjs";

describe("feature cache fingerprints", () => {
  it("matches the Python panel fingerprint byte-for-byte", () => {
    expect(jobFingerprint("abc", [0, 0, 1, 1], "mediapipe-tasks-1.2.3/features-3")).toBe(
      "ea26789e92877b07ee0a72328a643078a84d8f90d5706536cf0d091b862417b9",
    );
    expect(jobFingerprint("abc", [0.1, 0.2, 0.5, 0.6], "m")).toBe(
      "afb976bcf45184fa4de9899272b3b6c775e6899bb4b0e52498de9b1a86a2849f",
    );
  });

  it("changes when the crop box changes", () => {
    const a = jobFingerprint("abc", [0, 0, 1, 1], "m");
    const b = jobFingerprint("abc", [0, 0, 0.5, 1], "m");
    expect(a).not.toBe(b);
  });

  it("does not reuse a row from another extractor version", () => {
    const box = normalizeBox([0, 0, 1, 1]);
    const wanted = {
      key: "x:0",
      featureModel: "m",
      sourceSha256: "abc",
      box,
      jobFingerprint: jobFingerprint("abc", box, "m"),
    };
    const row = {
      key: "x:0",
      featureModel: "m",
      extractorVersion: EXTRACTOR_VERSION,
      sourceSha256: "abc",
      box,
      jobFingerprint: wanted.jobFingerprint,
    };
    expect(cacheHit(row, wanted)).toBe(true);
    expect(cacheHit({ ...row, extractorVersion: "old" }, wanted)).toBe(false);
    expect(cacheHit({ ...row, jobFingerprint: "other" }, wanted)).toBe(false);
  });

  it("swaps dimensions for EXIF orientations 5-8", () => {
    expect(orientedSize({ width: 400, height: 300, orientation: 6 })).toEqual({ width: 300, height: 400 });
    expect(orientedSize({ width: 400, height: 300, orientation: 1 })).toEqual({ width: 400, height: 300 });
  });
});
