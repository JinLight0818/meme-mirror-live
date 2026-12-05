import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractObservation, mirrorSignalMap } from "../src/vision/features";
import type { RawObservation } from "../src/types";

/**
 * B2 regression. shoulderTilt used the raw atan2 of (right shoulder - left
 * shoulder). For a camera-facing person landmark 12 sits on the image-left side,
 * so the angle wrapped to ±180° and every level pose saturated at ±1.
 *
 * These fixtures are raw MediaPipe landmarks from real photos, captured with
 * scripts/capture-raw-fixture.mjs. They are numbers only, not images.
 */
type Fixture = { id: string; imageWidth: number; imageHeight: number; raw: RawObservation };

function loadFixture(id: string): Fixture {
  const url = new URL(`./fixtures/real/${id}.json`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as Fixture;
}

function observe(f: Fixture) {
  return extractObservation(f.raw, f.imageWidth / f.imageHeight, 0);
}

/** Horizontal mirror of every landmark, as if the photo were flipped. */
function mirror(raw: RawObservation): RawObservation {
  const flip = <T extends { x: number }>(points: T[]) => points.map((p) => ({ ...p, x: 1 - p.x }));
  return {
    faces: raw.faces.map((face) => ({ ...face, points: flip(face.points) })),
    hands: raw.hands.map((hand) => ({ ...hand, points: flip(hand.points) })),
    poses: raw.poses.map((pose) => ({ ...pose, points: flip(pose.points) })),
  };
}

describe("shoulderTilt on real camera-facing photos (B2)", () => {
  it("reads a level-shoulder frontal photo near zero, not ±1", () => {
    // The shrug photo has level shoulders: landmarks 11 and 12 differ by ~0.9° in y.
    const value = observe(loadFixture("shrug")).signals.shoulderTilt;
    expect(value).toBeDefined();
    expect(Math.abs(value as number)).toBeLessThan(0.05);
  });

  it("keeps real tilted shoulders unsaturated and non-zero", () => {
    for (const id of ["mic-drop", "hide-the-pain-harold"]) {
      const value = observe(loadFixture(id)).signals.shoulderTilt as number;
      expect(Math.abs(value), id).toBeLessThan(0.5);
      expect(Math.abs(value), id).toBeGreaterThan(0.05);
    }
  });

  it("negates under a horizontal mirror, as mirrorSignalMap assumes", () => {
    for (const id of ["shrug", "mic-drop", "hide-the-pain-harold"]) {
      const f = loadFixture(id);
      const original = observe(f).signals.shoulderTilt as number;
      const flipped = extractObservation({ ...mirror(f.raw) }, f.imageWidth / f.imageHeight, 0).signals
        .shoulderTilt as number;
      expect(flipped, id).toBeCloseTo(-original, 9);
      expect(mirrorSignalMap({ shoulderTilt: original }).shoulderTilt, id).toBeCloseTo(flipped, 9);
    }
  });
});
