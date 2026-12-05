import { describe, expect, it } from "vitest";
import { poseCount } from "../src/vision/landmarker-counts";

describe("poseCount (B3)", () => {
  it("tracks one body in live VIDEO frames, whatever maxPeople is", () => {
    expect(poseCount("VIDEO", 1)).toBe(1);
    expect(poseCount("VIDEO", 2)).toBe(1);
    expect(poseCount("VIDEO", 3)).toBe(1);
  });

  it("keeps the full count for still images", () => {
    expect(poseCount("IMAGE", 2)).toBe(2);
    expect(poseCount("IMAGE", 4)).toBe(4);
  });
});
