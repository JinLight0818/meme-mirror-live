import { describe, expect, it } from "vitest";
import { PersonTracker, type PersonDetection } from "../src/vision/personTracker";

function person(x: number, scale = 0.3, y = 0.5): PersonDetection {
  return { center: { x, y }, scale };
}

describe("temporary two-person association", () => {
  it("keeps anonymous IDs across small movement and input reordering", () => {
    const tracker = new PersonTracker();
    const first = tracker.update([person(0.3), person(0.7)], 0);
    expect(first.map((t) => t.id)).toEqual(["P1", "P2"]);

    const second = tracker.update([person(0.31), person(0.69)], 100);
    expect(second.map((t) => t.id)).toEqual(["P1", "P2"]);

    // Detections arrive in the opposite order; IDs still follow the bodies.
    const third = tracker.update([person(0.68), person(0.32)], 200);
    expect(third.map((t) => t.id)).toEqual(["P2", "P1"]);
    expect(third.map((t) => t.detection.center.x)).toEqual([0.68, 0.32]);
    expect(third[0].hits).toBe(3);
  });

  it("uses apparent size to keep two people apart when they get close", () => {
    const tracker = new PersonTracker({ maxCenterDistance: 0.2, maxScaleRatio: 2 });
    const first = tracker.update([person(0.3, 0.4), person(0.7, 0.2)], 0);
    expect(first.map((t) => t.id)).toEqual(["P1", "P2"]);

    const near = tracker.update([person(0.48, 0.4), person(0.52, 0.2)], 100);
    expect(near.map((t) => t.id)).toEqual(["P1", "P2"]);
    expect(near[0].scale).toBeGreaterThan(near[1].scale);
  });

  it("creates a new temporary ID after a large position jump", () => {
    const tracker = new PersonTracker({ maxCenterDistance: 0.16 });
    const first = tracker.update([person(0.2)], 0);
    expect(first[0].id).toBe("P1");

    const jumped = tracker.update([person(0.8)], 100);
    expect(jumped[0].id).toBe("P2");
    expect(tracker.activeTracks).toHaveLength(2);
  });

  it("creates a new ID when apparent size changes beyond the ratio", () => {
    const tracker = new PersonTracker({ maxScaleRatio: 1.5, maxMisses: 0 });
    expect(tracker.update([person(0.5, 0.2)], 0)[0].id).toBe("P1");
    expect(tracker.update([person(0.5, 0.4)], 100)[0].id).toBe("P2");
  });

  it("survives a short occlusion and does not reuse IDs after expiry", () => {
    const tracker = new PersonTracker({ maxMisses: 2, maxCenterDistance: 0.2 });
    expect(tracker.update([person(0.4)], 0)[0].id).toBe("P1");

    expect(tracker.update([], 100)).toEqual([]);
    expect(tracker.update([], 200)).toEqual([]);
    expect(tracker.activeTracks.map((t) => t.id)).toEqual(["P1"]);
    expect(tracker.update([person(0.41)], 300)[0].id).toBe("P1");

    expect(tracker.update([], 400)).toEqual([]);
    expect(tracker.update([], 500)).toEqual([]);
    expect(tracker.update([], 600)).toEqual([]);
    expect(tracker.activeTracks).toHaveLength(0);

    // Fresh person after expiry gets the next ID, never the old one.
    expect(tracker.update([person(0.4)], 700)[0].id).toBe("P2");
  });

  it("ages tracks when personPresent is false", () => {
    const tracker = new PersonTracker({ maxMisses: 1 });
    tracker.update([person(0.5)], 0);
    tracker.update([person(0.5)], 100, false);
    expect(tracker.activeTracks[0].misses).toBe(1);
    tracker.update([person(0.5)], 200, false);
    expect(tracker.activeTracks).toHaveLength(0);
    expect(tracker.update([person(0.5)], 300)[0].id).toBe("P2");
  });

  it("accounts for frame aspect ratio in horizontal distance", () => {
    const square = new PersonTracker({ aspect: 1 });
    expect(square.update([person(0.3)], 0)[0].id).toBe("P1");
    expect(square.update([person(0.4)], 100)[0].id).toBe("P1");

    const wide = new PersonTracker({ aspect: 2 });
    expect(wide.update([person(0.3)], 0)[0].id).toBe("P1");
    expect(wide.update([person(0.4)], 100)[0].id).toBe("P2");
  });

  it("reset clears tracks and restarts temporary labels", () => {
    const tracker = new PersonTracker();
    tracker.update([person(0.3)], 0);
    tracker.reset();
    expect(tracker.activeTracks).toEqual([]);
    expect(tracker.update([person(0.7)], 100)[0].id).toBe("P1");
  });

  it("rejects invalid options and non-finite time", () => {
    expect(() => new PersonTracker({ maxCenterDistance: 0 })).toThrow(/maxCenterDistance/);
    expect(() => new PersonTracker({ maxScaleRatio: 1 })).toThrow(/maxScaleRatio/);
    expect(() => new PersonTracker({ maxMisses: -1 })).toThrow(/maxMisses/);
    expect(() => new PersonTracker({ smoothing: 2 })).toThrow(/smoothing/);
    const tracker = new PersonTracker();
    expect(() => tracker.update([person(0.5)], Number.NaN)).toThrow(/finite/);
  });
});
