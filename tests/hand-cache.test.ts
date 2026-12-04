import { describe, expect, it } from "vitest";
import { HandCache } from "../src/vision/hand-cache";

describe("hand cache", () => {
  it("reuses the last successful run's hands and reports their real age", () => {
    const cache = new HandCache<string>();
    cache.store(["left"], 1000);
    expect(cache.read(1000, 1200)).toEqual({ hands: ["left"], ageMs: 0 });
    expect(cache.read(1900, 1200)).toEqual({ hands: ["left"], ageMs: 900 });
  });

  it("drops hands older than the max age and never revives them", () => {
    const cache = new HandCache<string>();
    cache.store(["left"], 1000);
    expect(cache.read(2300, 1200)).toEqual({ hands: [], ageMs: 0 });
    expect(cache.read(2000, 1200)).toEqual({ hands: [], ageMs: 0 });
  });

  it("a failed hand run keeps ageing the previous hands instead of claiming they are fresh", () => {
    const cache = new HandCache<string>();
    cache.store(["left"], 1000);
    // The hand model threw on the frames at 1100 and 1250: nothing was stored.
    expect(cache.read(1400, 1200)).toEqual({ hands: ["left"], ageMs: 400 });
  });

  it("clear() forgets everything, including the age", () => {
    const cache = new HandCache<string>();
    cache.store(["left"], 1000);
    cache.clear();
    expect(cache.read(1100, 1200)).toEqual({ hands: [], ageMs: 0 });
  });
});
