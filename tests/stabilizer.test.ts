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

/** `a` alone for three observations (0, 350, 700 ms): it becomes the visible meme at 700 ms. */
function activate(s: MatchStabilizer, a: SearchResult): void {
  const closeRunner = result("close-runner", a.score - 1);
  for (const t of [0, 350, 700]) s.update([a, closeRunner], t, true, a.score);
}

/**
 * One observation every `cadenceMs` after `t0`. `pattern[i]` = 1 puts the
 * challenger on top, 0 leaves only the active meme visible.
 */
function flicker(
  s: MatchStabilizer,
  a: SearchResult,
  b: SearchResult,
  pattern: number[],
  frames: number,
  cadenceMs: number,
  t0: number,
  activeScore: number,
): { switchedAt: number | null; switchedTo: string | null } {
  let switchedAt: number | null = null;
  let switchedTo: string | null = null;
  for (let i = 0; i < frames; i++) {
    const t = t0 + (i + 1) * cadenceMs;
    const out = s.update(pattern[i % pattern.length] ? [b, a] : [a], t, true, activeScore);
    if (out.changed && switchedAt === null) {
      switchedAt = t;
      switchedTo = out.result?.template.id ?? null;
    }
  }
  return { switchedAt, switchedTo };
}

describe("stable meme switching", () => {
  it("waits for a challenger to lead long enough and by enough margin", () => {
    const s = new MatchStabilizer();
    const a = result("a", 72);
    const b = result("b", 82);

    expect(s.update([a], 0, true).result).toBeNull();
    expect(s.update([a], 350, true).result).toBeNull();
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
    activate(s, a);
    for (const t of [800, 1200, 1800, 2400]) {
      expect(s.update([b, a], t, true).result?.template.id).toBe("a");
    }
  });

  it("clears the last meme when the person leaves the frame", () => {
    const s = new MatchStabilizer();
    const a = result("a", 80);
    activate(s, a);
    expect(s.update([], 900, false).result?.template.id).toBe("a");
    const cleared = s.update([], 1700, false);
    expect(cleared.result).toBeNull();
    expect(cleared.cleared).toBe(true);
  });

  it("does not display a stale candidate indefinitely after evidence drops", () => {
    const s = new MatchStabilizer();
    activate(s, result("a", 80));
    expect(s.update([], 1000, true).result).not.toBeNull();
    expect(s.update([], 2400, true).result).toBeNull();
  });
});

describe("active meme score is the current frame's score", () => {
  it("active score comes from the current frame even when the meme is absent from candidates", () => {
    const s = new MatchStabilizer();
    activate(s, result("a", 85));
    const b = result("b", 82);

    // "a" has dropped out of the candidate list; its real score on this frame is 60.
    const dropped = s.update([b], 900, true, 60);
    expect(dropped.result?.template.id).toBe("a");
    expect(dropped.result?.score).toBe(60);

    let out = dropped;
    let switched = false;
    for (const t of [1100, 1300, 1500, 1700]) {
      out = s.update([b], t, true, 60);
      switched ||= out.changed;
    }
    expect(out.result?.template.id).toBe("b");
    expect(switched).toBe(true);
  });

  it("the active score is shown as a whole number", () => {
    const s = new MatchStabilizer();
    activate(s, result("a", 85));
    const out = s.update([result("b", 82)], 900, true, 59.6);
    expect(out.result?.score).toBe(60);
    expect(Number.isInteger(out.result?.score)).toBe(true);
  });

  it("a real active score inside the margin keeps the active meme", () => {
    const s = new MatchStabilizer();
    activate(s, result("a", 80));
    for (let t = 900; t <= 3700; t += 200) {
      const out = s.update([result("b", 80), result("c", 79)], t, true, 78);
      expect(out.result?.template.id).toBe("a");
      expect(out.changed).toBe(false);
    }
  });
});

describe("strong, consecutive leads", () => {
  it("requires three observations and 240 ms, including when frames are 90 ms apart", () => {
    const s = new MatchStabilizer();
    const leader = result("a", 90);
    const next = result("b", 78);
    for (const t of [0, 90, 180]) expect(s.update([leader, next], t, true).result).toBeNull();
    expect(s.update([leader, next], 270, true).result?.template.id).toBe("a");
  });

  it("requires a strong lead over both the runner-up and the active result on each frame", () => {
    const s = new MatchStabilizer();
    const a = result("a", 70);
    activate(s, a);
    const b = result("b", 90);
    expect(s.update([b, result("c", 79)], 800, true, 70).result?.template.id).toBe("a");
    expect(s.update([b, a], 920, true, 70).result?.template.id).toBe("a");
    expect(s.update([b, a], 1040, true, 70).result?.template.id).toBe("a");
    expect(s.update([b, a], 1160, true, 70).result?.template.id).toBe("b");
  });

  it("requires the 400 ms cooldown even after three strong observations", () => {
    const s = new MatchStabilizer();
    const a = result("a", 70);
    activate(s, a);
    const b = result("b", 90);
    for (const t of [710, 830, 950]) expect(s.update([b, a], t, true, 70).result?.template.id).toBe("a");
    expect(s.update([b, a], 1100, true, 70).result?.template.id).toBe("b");
  });

  it("does not use the fast path when the active score is within 12 points", () => {
    const s = new MatchStabilizer();
    const a = result("a", 80);
    activate(s, a);
    const b = result("b", 90);
    for (const t of [800, 920, 1040, 1160]) {
      expect(s.update([b, result("c", 70)], t, true, 80).result?.template.id).toBe("a");
    }
  });

  it("does not turn a single spike or interrupted streak into a fast switch", () => {
    const s = new MatchStabilizer();
    const a = result("a", 70);
    activate(s, a);
    const b = result("b", 95);
    for (const t of [800, 920]) s.update([b, a], t, true, 70);
    s.update([a], 1040, true, 70);
    expect(s.update([b, a], 1160, true, 70).result?.template.id).toBe("a");
    expect(s.update([b, a], 5000, true, 70).result?.template.id).toBe("a");
  });
});

describe("challenger evidence window", () => {
  it("p=0.40: the right challenger takes over within 3 s", () => {
    const s = new MatchStabilizer();
    const a = result("a", 74);
    const b = result("b", 82);
    activate(s, a);
    const { switchedAt, switchedTo } = flicker(s, a, b, [1, 0, 1, 0, 0, 1, 0, 1, 0, 0], 60, 110, 700, 74);
    expect(switchedTo).toBe("b");
    expect(switchedAt).not.toBeNull();
    expect(switchedAt! - 700).toBeLessThanOrEqual(3000);
  });

  it("p=0.30: the right challenger still takes over within 3 s", () => {
    const s = new MatchStabilizer();
    const a = result("a", 74);
    const b = result("b", 82);
    activate(s, a);
    const { switchedAt, switchedTo } = flicker(s, a, b, [1, 0, 0, 1, 0, 0, 1, 0, 0, 0], 60, 110, 700, 74);
    expect(switchedTo).toBe("b");
    expect(switchedAt).not.toBeNull();
    expect(switchedAt! - 700).toBeLessThanOrEqual(3000);
  });

  it("p=0.50 with a 3-point lead never switches (flicker guard)", () => {
    const s = new MatchStabilizer();
    const a = result("a", 74);
    const b = result("b", 77);
    activate(s, a);
    const { switchedAt } = flicker(s, a, b, [1, 0], 200, 110, 700, 74);
    expect(switchedAt).toBeNull();
    expect(s.current?.template.id).toBe("a");
  });
});

describe("slow devices", () => {
  it("observations 700 ms apart still activate and switch to the right meme", () => {
    const s = new MatchStabilizer();
    const a = result("a", 74);
    const b = result("b", 82);
    const first = [0, 700, 1400].map((t) => s.update([a], t, true, 74));
    expect(first[2].result?.template.id).toBe("a");
    let switchedTo: string | null = null;
    for (let t = 2100; t <= 9800 && switchedTo === null; t += 700) {
      const out = s.update([b, a], t, true, 74);
      if (out.changed) switchedTo = out.result?.template.id ?? null;
    }
    expect(switchedTo).toBe("b");
  });
});

describe("gaps and bursts are not evidence", () => {
  it("one challenger frame after a 5 s gap does not switch", () => {
    const s = new MatchStabilizer();
    const a = result("a", 74);
    const b = result("b", 82);
    activate(s, a);
    const out = s.update([b, a], 5000, true, 74);
    expect(out.changed).toBe(false);
    expect(out.result?.template.id).toBe("a");
  });

  it("challenger hits before a gap do not carry over the gap", () => {
    const s = new MatchStabilizer();
    const a = result("a", 74);
    const b = result("b", 82);
    activate(s, a);
    for (const t of [800, 950, 1100]) s.update([b, a], t, true, 74);
    const out = s.update([b, a], 5000, true, 74);
    expect(out.changed).toBe(false);
    expect(out.result?.template.id).toBe("a");
  });
});
