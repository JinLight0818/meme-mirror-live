import { readFileSync, statSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { searchCatalog } from "../src/vision/matcher";
import type { MemeTemplate, Observation, SearchIndex, SignalMap } from "../src/types";

/**
 * Scale check, in memory only: the real templates repeated up to N entries.
 * Nothing is written to disk, nothing is published and the catalog is not changed.
 * Enabled with BENCH_SCALE=1 (skipped in the normal test run).
 */
const suite = process.env.BENCH_SCALE === "1" ? describe : describe.skip;
const INDEX_PATH = resolve(process.cwd(), "public/data/index.json");

/** Clone of a real template under a new id. Only the fields the matcher and the UI read are changed. */
function cloneTemplate(src: MemeTemplate, n: number): MemeTemplate {
  const id = `scale-${String(n).padStart(4, "0")}`;
  const copy = JSON.parse(JSON.stringify(src)) as MemeTemplate;
  copy.id = id;
  copy.name = `${src.name} ${n}`;
  copy.family = id;
  copy.aliases = [];
  copy.formerIds = [];
  return copy;
}

function scaledIndex(real: SearchIndex, count: number): SearchIndex {
  const templates = Array.from({ length: count }, (_, i) =>
    i < real.templates.length ? real.templates[i] : cloneTemplate(real.templates[i % real.templates.length], i + 1),
  );
  return { ...real, templates, counts: { ...real.counts, templates: count, cameraReady: count } };
}

/** Same shape as the observation helper in tests/benchmark.test.ts: a frame that shows one template's pose. */
function observationFor(signals: SignalMap): Observation {
  const quality: SignalMap = {};
  for (const key of Object.keys(signals)) quality[key as keyof SignalMap] = 0.95;
  return {
    capturedAt: 0,
    aspect: 1,
    faceCount: 1,
    facePresent: true,
    faceQuality: 0.9,
    faceBox: { x: 0.2, y: 0.1, w: 0.6, h: 0.8 },
    bodyVisible: true,
    handsInFrame: 1,
    signals,
    quality,
    raw: { faces: [], hands: [], poses: [] },
    notes: [],
  };
}

function timeSearch(index: SearchIndex, observations: Observation[], calls: number) {
  for (let i = 0; i < 20; i++) searchCatalog(index, observations[i % observations.length], 3);
  const times: number[] = [];
  for (let i = 0; i < calls; i++) {
    const obs = observations[i % observations.length];
    const started = performance.now();
    searchCatalog(index, obs, 3);
    times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  const at = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
  const mean = times.reduce((sum, x) => sum + x, 0) / times.length;
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return { calls, meanMs: r(mean), p50Ms: r(at(0.5)), p95Ms: r(at(0.95)), maxMs: r(times[times.length - 1]) };
}

suite("catalog scale (in memory, BENCH_SCALE=1)", () => {
  it("searchCatalog cost per frame and index bytes for the real count and 1000 templates", () => {
    const real = JSON.parse(readFileSync(INDEX_PATH, "utf8")) as SearchIndex;
    const observations = real.templates.map((t) => observationFor(t.panels[0].features.signals));
    const report: Record<string, unknown> = {
      realTemplates: real.templates.length,
      observations: observations.length,
      realIndexFileBytes: statSync(INDEX_PATH).size,
    };
    for (const n of [real.templates.length, 1000]) {
      const index = scaledIndex(real, n);
      const payload = JSON.stringify(index);
      report[`templates${n}`] = {
        search: timeSearch(index, observations, n === 1000 ? 300 : 2000),
        jsonBytes: payload.length,
        gzipBytes: gzipSync(payload).byteLength,
      };
    }
    console.log("CATALOG_SCALE", JSON.stringify(report));
    expect(report.realTemplates).toBeGreaterThan(0);
  }, 600_000);

  it("top-1 for each real template's own features, at the real count and at 1000 (catalog-size dependence)", () => {
    const real = JSON.parse(readFileSync(INDEX_PATH, "utf8")) as SearchIndex;
    const realIds = real.templates.map((t) => t.id);
    // A clone counts as its source template, so a tie between identical copies is not a mismatch.
    const sourceOf = (id: string) => (id.startsWith("scale-") ? (Number(id.slice(6)) - 1) % realIds.length : realIds.indexOf(id));
    const top1 = (index: SearchIndex) =>
      real.templates.map((t) => sourceOf(searchCatalog(index, observationFor(t.panels[0].features.signals), 3)[0]?.template.id ?? ""));
    const at25 = top1(scaledIndex(real, real.templates.length));
    const at1000 = top1(scaledIndex(real, 1000));
    const selfMatches = (arr: number[]) => arr.filter((x, k) => x === k).length;
    const changed = realIds.flatMap((id, k) =>
      at25[k] !== at1000[k] ? [{ id, top1At25: realIds[at25[k]] ?? null, top1At1000: realIds[at1000[k]] ?? null }] : [],
    );
    const selfMiss = realIds.filter((_, k) => at25[k] !== k);
    console.log("CATALOG_SIZE_MATCH", JSON.stringify({ templates: real.templates.length, selfMatchAt25: selfMatches(at25), selfMatchAt1000: selfMatches(at1000), selfMissAt25: selfMiss, changed }));
    expect(real.templates.length).toBeGreaterThan(0);
  });
});
