import { describe, it } from "vitest";
import { MatchStabilizer } from "../src/vision/stabilizer";
import type { MemeTemplate, SearchResult } from "../src/types";

/**
 * Switch-latency simulation (M3). Off by default so the unit suite stays fast:
 *   SIM=1 npx vitest run tests/stability-sim.test.ts
 * The active meme "a" (74) is always visible. On each observation the
 * challenger "b" is on top with probability p, otherwise only "a" is visible.
 * Seeded PRNG, so a run is reproducible. Simulation only; not a camera test.
 */
const enabled = process.env.SIM === "1";
const suite = enabled ? describe : describe.skip;

const CADENCES_MS = [90, 110, 166, 283, 700];
const TRIALS = 200;
const A_SCORE = 74;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function candidate(id: string, score: number): SearchResult {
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
    reason: "sim",
  };
}

/** ms from the first challenger-on-top observation to the switch, or null if none within maxMs. */
function switchLatency(p: number, cadenceMs: number, seed: number, challengerScore: number, maxMs: number): number | null {
  const random = rng(seed);
  const s = new MatchStabilizer();
  const a = candidate("a", A_SCORE);
  const b = candidate("b", challengerScore);
  let t = 0;
  for (; t <= 1500; t += cadenceMs) s.update([a], t, true, A_SCORE);
  const start = t;
  for (let u = start; u <= start + maxMs; u += cadenceMs) {
    const out = s.update(random() < p ? [b, a] : [a], u, true, A_SCORE);
    if (out.changed && out.result?.template.id === "b") return u - start;
  }
  return null;
}

function quantile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
}

suite("switch latency simulation (SIM=1)", () => {
  it("clean switch and flicker p=0.40 / p=0.30 / guard p=0.50 with a 3-point lead", () => {
    const rows: Record<string, unknown>[] = [];
    for (const cadenceMs of CADENCES_MS) {
      for (const p of [1, 0.4, 0.3]) {
        const latencies: number[] = [];
        let within3s = 0;
        let within10s = 0;
        for (let seed = 1; seed <= TRIALS; seed++) {
          const ms = switchLatency(p, cadenceMs, seed, 82, 10000);
          if (ms !== null) {
            latencies.push(ms);
            within10s++;
            if (ms <= 3000) within3s++;
          }
        }
        latencies.sort((x, y) => x - y);
        rows.push({
          scenario: p === 1 ? "clean A->B" : `flicker p=${p}`,
          cadenceMs,
          n: TRIALS,
          switchedWithin3s: `${((within3s / TRIALS) * 100).toFixed(1)}%`,
          switchedWithin10s: `${((within10s / TRIALS) * 100).toFixed(1)}%`,
          medianMs: latencies.length ? quantile(latencies, 0.5) : null,
          p95Ms: latencies.length ? quantile(latencies, 0.95) : null,
        });
      }
      let falseSwitches = 0;
      for (let seed = 1; seed <= TRIALS; seed++) {
        if (switchLatency(0.5, cadenceMs, seed, 77, 60000) !== null) falseSwitches++;
      }
      rows.push({ scenario: "guard p=0.50, lead 3", cadenceMs, n: TRIALS, falseSwitchesIn60s: falseSwitches });
    }
    console.log("STABILITY_SIM " + JSON.stringify(rows));
  });
});
