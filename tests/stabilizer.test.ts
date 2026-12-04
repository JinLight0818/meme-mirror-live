import { describe, expect, it } from "vitest";
import { MatchStabilizer } from "../src/vision/stabilizer";
import type { MemeTemplate, SearchResult } from "../src/types";

function result(id: string, score: number): SearchResult {
  const template = { id, name: id, panels: [], family: id } as unknown as MemeTemplate;
  return {
    template,
    panelIndex: 0,
    score,
    similarity: score / 100,
    coverage: 0.9,
    quality: 0.9,
    missingRequired: [],
    topSignals: [],
    mirrored: false,
    reason: "Яагаад таарсан: инээмсэглэл.",
  };
}

describe("stable meme switching", () => {
  it("waits for a challenger to lead long enough and by enough margin", () => {
    const s = new MatchStabilizer();
    const a = result("a", 72);
    const b = result("b", 82);

    expect(s.update([a], 0, true).result).toBeNull();
    expect(s.update([a], 300, true).result).toBeNull();
    const first = s.update([a], 700, true);
    expect(first.result?.template.id).toBe("a");
    expect(first.changed).toBe(true);

    expect(s.update([b, a], 900, true).result?.template.id).toBe("a");
    expect(s.update([b, a], 1400, true).result?.template.id).toBe("a");
    const switched = s.update([b, a], 1600, true);
    expect(switched.result?.template.id).toBe("b");
    expect(switched.changed).toBe(true);
  });

  it("does not switch for a small score difference", () => {
    const s = new MatchStabilizer();
    const a = result("a", 70);
    const b = result("b", 72);
    s.update([a], 0, true);
    expect(s.update([a], 700, true).result?.template.id).toBe("a");
    for (const t of [800, 1200, 1800, 2400]) {
      expect(s.update([b, a], t, true).result?.template.id).toBe("a");
    }
  });

  it("uses the active meme's current score when it stops being top", () => {
    const s = new MatchStabilizer();
    s.update([result("a", 85)], 0, true);
    expect(s.update([result("a", 85)], 700, true).result?.template.id).toBe("a");

    // b is now top, but a's real score dropped from 85 to 60. The stale 85
    // must not block the switch once the challenger has held and cooled.
    expect(s.update([result("b", 80), result("a", 60)], 900, true).result?.template.id).toBe("a");
    expect(s.update([result("b", 80), result("a", 60)], 1400, true).result?.template.id).toBe("a");
    const switched = s.update([result("b", 80), result("a", 60)], 1600, true);
    expect(switched.result?.template.id).toBe("b");
    expect(switched.changed).toBe(true);
  });

  it("does not let a flapping top-1 block a clear challenger forever", () => {
    const s = new MatchStabilizer();
    s.update([result("a", 85)], 0, true);
    expect(s.update([result("a", 85)], 700, true).result?.template.id).toBe("a");

    let now = 900;
    let out = s.update([result("b", 80), result("a", 60)], now, true);
    for (let i = 0; i < 30 && out.result?.template.id === "a"; i++) {
      now += 110;
      out = s.update([result(i % 2 === 0 ? "c" : "b", 80), result("a", 60)], now, true);
    }
    expect(["b", "c"]).toContain(out.result?.template.id);
    expect(out.changed).toBe(true);
  });

  it("clears the last meme when the person leaves the frame", () => {
    const s = new MatchStabilizer();
    const a = result("a", 80);
    s.update([a], 0, true);
    expect(s.update([a], 700, true).result?.template.id).toBe("a");
    expect(s.update([], 900, false).result?.template.id).toBe("a");
    const cleared = s.update([], 1700, false);
    expect(cleared.result).toBeNull();
    expect(cleared.cleared).toBe(true);
  });

  it("does not display a stale candidate indefinitely after evidence drops", () => {
    const s = new MatchStabilizer();
    const a = result("a", 80);
    s.update([a], 0, true);
    expect(s.update([a], 700, true).result).not.toBeNull();
    expect(s.update([], 1000, true).result).not.toBeNull();
    expect(s.update([], 2400, true).result).toBeNull();
  });
});
