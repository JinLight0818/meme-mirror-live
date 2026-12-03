import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INDEX_SCHEMA_VERSION, loadCatalog, validateIndex } from "../src/catalog";
import { searchCatalog } from "../src/vision/matcher";
import { FEATURE_MODEL } from "../src/vision/features";
import type { Observation, SearchIndex, SignalKey, SignalMap } from "../src/types";

const enabled = process.env.BENCH === "1";
const suite = enabled ? describe : describe.skip;

function benchmarkIndex(count: number): SearchIndex {
  const path = resolve(process.cwd(), "public/data/index.json");
  if (!existsSync(path)) throw new Error("Run npm run catalog:build before the benchmark");
  const real = JSON.parse(readFileSync(path, "utf8")) as SearchIndex;
  const templates = Array.from({ length: count }, (_, i) => {
    const base = JSON.parse(JSON.stringify(real.templates[i % real.templates.length]));
    const id = `bench-${String(i + 1).padStart(4, "0")}`;
    base.id = id;
    base.name = `${base.name} ${String(i + 1).padStart(4, "0")}`;
    base.family = id;
    base.aliases = [];
    base.formerIds = [];
    base.image = { ...base.image, preview: `media/${id}.webp`, thumb: `media/${id}-thumb.webp`, sha256: id };
    for (const [j, ref] of (base.references ?? []).entries()) {
      ref.image = {
        ...ref.image,
        preview: `media/${id}-ref-${j}.webp`,
        thumb: `media/${id}-ref-${j}-thumb.webp`,
      };
    }
    return base;
  });
  const counts = {
    templates: templates.length,
    cameraReady: templates.length,
    concepts: templates.length,
    panels: templates.reduce((sum, t) => sum + (t.panels?.length ?? 0), 0),
    references: templates.reduce((sum, t) => sum + (t.references?.length ?? 0), 0),
    verifiedMemeCount: templates.length,
    poseOnlyReady: 0,
    byCategory: {},
  };
  const stable = {
    schemaVersion: INDEX_SCHEMA_VERSION,
    featureModel: FEATURE_MODEL,
    generatedAt: new Date(0).toISOString(),
    weightsVersion: "signals-1",
    buildFingerprint: "benchmark",
    counts,
    templates,
  };
  return validateIndex({ ...stable, contentSha256: "benchmark" }, "benchmark");
}

function observation(input: SignalMap = { armRaise: 0.8, handAcrossChest: 0.7, torsoAngle: 0.2, shoulderTilt: 0.1 }): Observation {
  const signals: SignalMap = { ...input };
  const quality: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) quality[key] = 0.95;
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

suite("synthetic 1000-row benchmark (BENCH=1)", () => {
  let server: ReturnType<typeof createServer> | null = null;
  let baseUrl = "";
  let payload = "";
  let index: SearchIndex;

  beforeAll(async () => {
    index = benchmarkIndex(1000);
    payload = JSON.stringify(index);
    server = createServer((req, res) => {
      if (req.url?.endsWith("/data/index.json")) {
        res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
        res.end(gzipSync(Buffer.from(payload)));
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server!.address();
    if (!address || typeof address === "string") throw new Error("no server address");
    baseUrl = `http://127.0.0.1:${address.port}/`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())));
  });

  it("measures index bytes, parse, validation, load and search", async () => {
    const rawBytes = Buffer.byteLength(payload);
    const gzipBytes = gzipSync(Buffer.from(payload)).byteLength;
    const brotliBytes = brotliCompressSync(Buffer.from(payload)).byteLength;

    const parseStart = performance.now();
    const parsed = JSON.parse(payload);
    const parseMs = performance.now() - parseStart;
    const validateStart = performance.now();
    validateIndex(parsed, "benchmark");
    const validateMs = performance.now() - validateStart;

    const loadStart = performance.now();
    const loaded = await loadCatalog(baseUrl);
    const loadMs = performance.now() - loadStart;

    const obs = observation(loaded.templates[0].panels[0].features.signals);
    const searchStart = performance.now();
    let results = 0;
    for (let i = 0; i < 5; i++) results = searchCatalog(loaded, obs, 3).length;
    const searchMs = (performance.now() - searchStart) / 5;

    const report = {
      rows: loaded.templates.length,
      indexBytes: rawBytes,
      indexKiB: Number((rawBytes / 1024).toFixed(1)),
      gzipBytes,
      gzipKiB: Number((gzipBytes / 1024).toFixed(1)),
      brotliBytes,
      brotliKiB: Number((brotliBytes / 1024).toFixed(1)),
      parseMs: Number(parseMs.toFixed(2)),
      validateMs: Number(validateMs.toFixed(2)),
      loadMs: Number(loadMs.toFixed(2)),
      searchMs: Number(searchMs.toFixed(2)),
      results,
    };
    mkdirSync("/tmp/opencode/a2", { recursive: true });
    writeFileSync("/tmp/opencode/a2/index_benchmark.json", JSON.stringify(report, null, 1));
    console.log("BENCHMARK", JSON.stringify(report));
    expect(report.rows).toBe(1000);
    expect(report.loadMs).toBeLessThan(5000);
  });
});
