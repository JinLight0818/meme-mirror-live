import { describe, expect, it } from "vitest";
import { handCadence, selectDetectionProfile, shouldRunHands } from "../src/vision/performance";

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

describe("hand landmark cadence", () => {
  it("runs hands on the first frame and every second frame at normal cadence", () => {
    expect(handCadence(110)).toBe(2);
    expect(shouldRunHands(1, 110)).toBe(true);
    expect(shouldRunHands(2, 110)).toBe(false);
    expect(shouldRunHands(3, 110)).toBe(true);
  });

  it("backs hands off to every fourth frame when inference is slow", () => {
    expect(handCadence(280)).toBe(4);
    expect(shouldRunHands(1, 280)).toBe(true);
    expect(shouldRunHands(2, 280)).toBe(false);
    expect(shouldRunHands(5, 280)).toBe(true);
  });
});
