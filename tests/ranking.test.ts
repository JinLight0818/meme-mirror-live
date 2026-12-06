import { describe, expect, it } from "vitest";
import { RANKING } from "../src/config";
import { diversify, markShown, rankCandidates, rankPoints, resultKey } from "../src/vision/ranking";
import { MatchStabilizer } from "../src/vision/stabilizer";
import type { MemeTemplate, SearchResult } from "../src/types";

/** Community memes have ids starting with "imgflip-" (see src/community-pack.ts). */
function result(id: string, score: number, panelIndex = 0): SearchResult {
  const template = { id, name: id, panels: [], family: id } as unknown as MemeTemplate;
  return {
    template,
    panelIndex,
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

function withRank(r: SearchResult, rankScore: number): SearchResult {
  return { ...r, rankScore };
}

describe("rankCandidates", () => {
  it("gives a verified meme its bonus in ranking points, and keeps the shown score", () => {
    const verified = result("merkel-raute", 78);
    const community = result("imgflip-adios", 80);
    const ranked = rankCandidates([[verified], [community]], 3);
    expect(ranked.map((r) => r.template.id)).toEqual(["merkel-raute", "imgflip-adios"]);
    expect(ranked[0].score).toBe(78);
    expect(ranked[0].rankScore).toBe(81);
    expect(ranked[1].rankScore).toBe(80);
  });

  it("gives the bonus to vector results even though their rankScore was set to the raw score", () => {
    // The vector catalog sets rankScore to the unrounded score; without the bonus the community meme wins.
    const verified = withRank(result("merkel-raute", 78), 78.4);
    const community = withRank(result("imgflip-adios", 80), 80.2);
    const ranked = rankCandidates([[verified], [community]], 13);
    expect(ranked.map((r) => r.template.id)).toEqual(["merkel-raute", "imgflip-adios"]);
    expect(ranked[0].rankScore).toBe(91);
    expect(ranked[1].rankScore).toBe(80);
  });

  it("does not move a community meme that leads by more than the bonus", () => {
    const ranked = rankCandidates([[result("merkel-raute", 78)], [result("imgflip-adios", 80)]], 1);
    expect(ranked[0].template.id).toBe("imgflip-adios");
  });

  it("gives community memes no bonus, even at equal score", () => {
    const ranked = rankCandidates([[result("imgflip-adios", 80)], [result("merkel-raute", 80)]], 3);
    expect(ranked[0].template.id).toBe("merkel-raute");
    expect(rankPoints(ranked[1])).toBe(80);
  });

  it("keeps the earlier group first on a tie", () => {
    const verifiedFirst = rankCandidates([[result("merkel-raute", 80)], [result("imgflip-adios", 80)]], 0);
    expect(verifiedFirst.map((r) => r.template.id)).toEqual(["merkel-raute", "imgflip-adios"]);
    const communityFirst = rankCandidates([[result("imgflip-adios", 80)], [result("merkel-raute", 80)]], 0);
    expect(communityFirst.map((r) => r.template.id)).toEqual(["imgflip-adios", "merkel-raute"]);
  });

  it("keeps only the pool size", () => {
    const many = Array.from({ length: 10 }, (_, i) => result(`imgflip-${i}`, 60 + i));
    expect(rankCandidates([many], 0)).toHaveLength(RANKING.poolSize);
  });
});

describe("diversify", () => {
  const now = 100_000;

  it("keeps the order when the top was not shown recently", () => {
    const ranked = [withRank(result("a", 80), 80), withRank(result("b", 79), 79)];
    expect(diversify(ranked, new Map(), now).map((r) => r.template.id)).toEqual(["a", "b"]);
  });

  it("puts a fresh band-mate in front of a meme shown in the last 30 s", () => {
    const ranked = [withRank(result("a", 80), 80), withRank(result("b", 78), 78)];
    const shownAt = new Map([["a:0", now - 10_000]]);
    expect(diversify(ranked, shownAt, now).map((r) => r.template.id)).toEqual(["b", "a"]);
  });

  it("ignores a fresh candidate that is outside the band", () => {
    const ranked = [withRank(result("a", 80), 80), withRank(result("c", 76), 76)];
    const shownAt = new Map([["a:0", now - 1_000]]);
    expect(diversify(ranked, shownAt, now).map((r) => r.template.id)).toEqual(["a", "c"]);
  });

  it("treats a meme shown exactly 30 s ago as fresh", () => {
    const ranked = [withRank(result("a", 80), 80), withRank(result("b", 78), 78)];
    const justRecent = new Map([["a:0", now - 29_999]]);
    expect(diversify(ranked, justRecent, now)[0].template.id).toBe("b");
    const fresh = new Map([["a:0", now - 30_000]]);
    expect(diversify(ranked, fresh, now)[0].template.id).toBe("a");
  });

  it("does nothing with fewer than two candidates", () => {
    const one = [withRank(result("a", 80), 80)];
    expect(diversify(one, new Map([["a:0", now]]), now).map((r) => r.template.id)).toEqual(["a"]);
    expect(diversify([], new Map(), now)).toEqual([]);
  });

  it("records the meme on screen by template and panel", () => {
    const shownAt = new Map<string, number>();
    markShown(shownAt, result("panel-meme", 80, 1), now);
    expect(shownAt.get(resultKey(result("panel-meme", 80, 1)))).toBe(now);
    markShown(shownAt, null, now + 1);
    expect(shownAt.size).toBe(1);
  });
});

describe("stabilizer margins use ranking points", () => {
  /** A verified meme with bonus 3 becomes visible; `activeScore` is its raw score. */
  function showVerified(): MatchStabilizer {
    const s = new MatchStabilizer();
    const verified = withRank(result("merkel-raute", 78), 81);
    for (const t of [0, 350, 700]) s.update([verified], t, true, 78);
    expect(s.current?.template.id).toBe("merkel-raute");
    return s;
  }

  it("does not switch to a community meme that leads only by less than the margin in ranking points", () => {
    const s = showVerified();
    const community = withRank(result("imgflip-adios", 84), 84);
    const verified = withRank(result("merkel-raute", 78), 81);
    for (let t = 800; t <= 3000; t += 100) s.update([community, verified], t, true, 78);
    expect(s.current?.template.id).toBe("merkel-raute");
  });

  it("switches to a community meme that leads by at least the margin in ranking points", () => {
    const s = showVerified();
    const community = withRank(result("imgflip-adios", 88), 88);
    const verified = withRank(result("merkel-raute", 78), 81);
    // As in the app: the active meme's own raw score on each frame.
    for (let t = 800; t <= 3000; t += 100) s.update([community, verified], t, true, s.current?.score ?? null);
    expect(s.current?.template.id).toBe("imgflip-adios");
    expect(s.current?.score).toBe(88);
  });

  it("keeps the verified offset when the active score is refreshed", () => {
    const s = showVerified();
    const verified = withRank(result("merkel-raute", 78), 81);
    s.update([verified], 1000, true, 75);
    expect(s.current?.score).toBe(75);
    expect(s.current?.rankScore).toBe(78);
  });
});
