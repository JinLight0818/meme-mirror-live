import { describe, expect, it } from "vitest";
import { selectDetectionProfile } from "../src/vision/performance";

describe("adaptive detection profile", () => {
  it("uses a smaller detector input on a phone", () => {
    const p = selectDetectionProfile({ viewportWidth: 390, devicePixelRatio: 3 });
    expect(p.inputMaxWidth).toBeLessThanOrEqual(480);
  });

  it("backs off input and cadence after a slow inference", () => {
    const p = selectDetectionProfile({ viewportWidth: 1280, lastInferenceMs: 300, currentWidth: 640, currentInterval: 110 });
    expect(p.inputMaxWidth).toBeLessThanOrEqual(420);
    expect(p.intervalMs).toBeGreaterThan(110);
  });

  it("uses headroom only after a fast frame", () => {
    const p = selectDetectionProfile({ viewportWidth: 1280, lastInferenceMs: 40, currentWidth: 480, currentInterval: 150 });
    expect(p.inputMaxWidth).toBeGreaterThan(480);
    expect(p.intervalMs).toBeLessThan(150);
  });

  it("never goes below the minimum interval", () => {
    const p = selectDetectionProfile({ viewportWidth: 1280, lastInferenceMs: 30, currentWidth: 640, currentInterval: 90 });
    expect(p.intervalMs).toBeGreaterThanOrEqual(90);
  });
});
