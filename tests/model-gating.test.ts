import { describe, expect, it, vi } from "vitest";
import type { RawPose } from "../src/types";
import { GatedVideoModels } from "../src/vision/model-gating";

function pose(shoulders: number, wrists: number): RawPose {
  const points = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
  points[11].visibility = points[12].visibility = shoulders;
  points[15].visibility = points[16].visibility = wrists;
  return { points };
}

describe("experimental video model gating", () => {
  it("drops cached hands when pose reports hidden wrists and periodically probes a close-up", () => {
    const models = new GatedVideoModels();
    const handle = vi.fn(() => [{ points: [], score: 1 }]);
    const detectPose = vi.fn(() => [pose(1, 1)]);
    const detect = (capturedAt: number) => models.detect({
      mode: "visibility",
      capturedAt,
      handMaxAgeMs: 1000,
      face: () => [{ points: [], blendshapes: {} }],
      pose: detectPose,
      hand: handle,
    });

    expect(detect(0).observation.hands).toHaveLength(1);
    detectPose.mockReturnValue([pose(0.1, 0.1)]);
    const hidden = detect(30);
    expect(hidden.observation.hands).toEqual([]);
    expect(hidden.handsRan).toBe(false);
    expect(detect(60).timings.poseRan).toBe(false);
    expect(detect(90).timings.poseRan).toBe(false);
    detectPose.mockReturnValue([pose(1, 1)]);
    expect(detect(120).observation.hands).toHaveLength(1);
    expect(handle).toHaveBeenCalledTimes(2);
  });

  it("runs face on both alternating passes and resets pose and hand history per session", () => {
    const models = new GatedVideoModels();
    const options = {
      mode: "alternate" as const,
      capturedAt: 0,
      handMaxAgeMs: 1000,
      face: () => [{ points: [], blendshapes: {} }],
      pose: () => [pose(1, 1)],
      hand: () => [{ points: [], score: 1 }],
    };
    const first = models.detect(options);
    const second = models.detect({ ...options, capturedAt: 30 });
    expect([first.timings.faceRan, first.timings.poseRan, first.handsRan]).toEqual([true, true, false]);
    expect([second.timings.faceRan, second.timings.poseRan, second.handsRan]).toEqual([true, false, true]);
    expect(second.observation.poses).toEqual(first.observation.poses);
    models.reset();
    expect(models.detect(options).observation.hands).toEqual([]);
  });
});
