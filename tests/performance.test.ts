import { describe, expect, it } from "vitest";
import {
  adaptDetectionProfile,
  handCadence,
  handFreshness,
  RollingStats,
  selectDetectionProfile,
  shouldRunHands,
} from "../src/vision/performance";

/**
 * Frame period of the camera loop. A frame starts only after the previous
 * inference has finished and on a 60 Hz requestAnimationFrame tick.
 */
function framePeriodMs(intervalMs: number, inferenceMs: number): number {
  const tick = 1000 / 60;
  return Math.ceil(Math.max(intervalMs, inferenceMs) / tick) * tick;
}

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

describe("recent inference p95 cadence", () => {
  it("waits for twenty samples and recovers after sustained lower load", () => {
    const stats = new RollingStats(24);
    let interval = 110;
    const update = (value: number) => {
      stats.push(value);
      interval = adaptDetectionProfile({ viewportWidth: 1280, currentWidth: 640, currentInterval: interval }, stats.summary()).intervalMs;
    };
    for (let i = 0; i < 19; i++) update(300);
    expect(interval).toBe(110);
    update(300);
    expect(interval).toBe(280);
    for (let i = 0; i < 24; i++) update(120);
    expect(interval).toBe(132);
  });

  it("ignores one isolated outlier and keeps the interval in bounds", () => {
    const stats = new RollingStats(24);
    for (let i = 0; i < 23; i++) stats.push(70);
    stats.push(2000);
    const profile = adaptDetectionProfile({ viewportWidth: 1280, currentInterval: 110 }, stats.summary());
    expect(profile.intervalMs).toBe(90);
    expect(stats.summary().p95).toBe(70);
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

describe("hand refresh by age", () => {
  it("re-runs hands once they are older than 60% of handMaxAgeMs, whatever the cadence", () => {
    expect(shouldRunHands(2, 280, 721, 1200)).toBe(true);
    expect(shouldRunHands(2, 280, 720, 1200)).toBe(false);
  });

  it("a skipped frame never reuses hands older than 60% of handMaxAgeMs, even when inference is slower than the interval", () => {
    const period = framePeriodMs(280, 420);
    let lastRun: number | null = null;
    let worstServedAge = 0;
    for (let k = 1; k <= 300; k++) {
      const now = (k - 1) * period;
      const age = lastRun === null ? Infinity : now - lastRun;
      if (shouldRunHands(k, 280, age, 1200)) lastRun = now;
      else worstServedAge = Math.max(worstServedAge, age);
    }
    expect(worstServedAge).toBeLessThanOrEqual(720);
  });

  it("interval-bound loop (no slow inference): cadence 4 at 280 ms serves at most 3 periods old", () => {
    const period = framePeriodMs(280, 0);
    let lastRun: number | null = null;
    let worstServedAge = 0;
    for (let k = 1; k <= 300; k++) {
      const now = (k - 1) * period;
      const age = lastRun === null ? Infinity : now - lastRun;
      if (shouldRunHands(k, 280, age, 1200)) lastRun = now;
      else worstServedAge = Math.max(worstServedAge, age);
    }
    expect(worstServedAge).toBeLessThan(1200);
  });
});

describe("hand freshness", () => {
  it("is 1 while hands are within the refresh age, then fades linearly to 0 at handMaxAgeMs", () => {
    expect(handFreshness(0)).toBe(1);
    expect(handFreshness(720)).toBe(1);
    expect(handFreshness(900)).toBeCloseTo(0.625, 3);
    expect(handFreshness(1200)).toBe(0);
    expect(handFreshness(5000)).toBe(0);
  });
});

describe("rolling timing stats", () => {
  it("reports n, mean and nearest-rank p95 over the newest window", () => {
    const stats = new RollingStats(100);
    for (let i = 1; i <= 100; i++) stats.push(i);
    expect(stats.summary()).toEqual({ n: 100, mean: 50.5, p95: 95 });
    for (let i = 0; i < 50; i++) stats.push(1000);
    expect(stats.summary().n).toBe(100);
  });
});
