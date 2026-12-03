import { createServer } from "node:http";
import { writeFileSync, mkdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INDEX_SCHEMA_VERSION, loadCatalog, validateIndex } from "../src/catalog";
import { searchCatalog } from "../src/vision/matcher";
import { FEATURE_MODEL } from "../src/vision/features";
import type { Observation, SearchIndex, SignalKey, SignalMap } from "../src/types";

const enabled = process.env.BENCH === "1";
const suite = enabled ? describe : describe.skip;

function syntheticIndex(count: number): SearchIndex {
  const base = validateIndex(
    {
      schemaVersion: INDEX_SCHEMA_VERSION,
      featureModel: FEATURE_MODEL,
      generatedAt: new Date(0).toISOString(),
      weightsVersion: "signals-1",
      counts: { templates: 1, cameraReady: 1, panels: 1, byCategory: {} },
      templates: [
        {
          id: "bench-base",
          name: "Bench base",
          aliases: [],
          family: "bench-base",
          source: "curated-free",
          sourcePage: "https://example.test",
          image: { preview: "media/bench-base.webp", thumb: "media/bench-base-thumb.webp", width: 720, height: 720, aspect: 1, sha256: "x" },
          attribution: { author: "A", license: "CC0", licenseUrl: "https://example.test", sourceUrl: "https://example.test", creditLine: "A", checkedAt: "2026-12-03" },
          rightsBasis: "cc0",
          rightsStatus: "cleared",
          categories: ["upper_body"],
          modes: ["find", "mimic"],
          panels: [
            {
              box: [0, 0, 1, 1],
              label: "full",
              features: {
                signals: { armRaise: 0.8, handAcrossChest: 0.7, torsoAngle: 0.2, shoulderTilt: 0.1 },
                weights: { armRaise: 1.5, handAcrossChest: 1.6, torsoAngle: 1.1, shoulderTilt: 0.6 },
                required: ["armRaise", "handAcrossChest"],
                coverageMin: 0.45,
                similarityMin: 0.56,
                quality: 0.95,
              },
            },
          ],
          tags: [],
          notes: "",
          featureModel: FEATURE_MODEL,
          referenceQuality: 0.95,
          reviewedBy: "agent",
          reviewNotes: "",
          manualAdjustments: [],
          sequenceMode: "none",
        },
      ],
    },
    "benchmark",
  ).templates[0];
  const templates = Array.from({ length: count }, (_, i) => {
    const id = `bench-${String(i + 1).padStart(4, "0")}`;
    return {
      ...JSON.parse(JSON.stringify(base)),
      id,
      name: `Bench ${i + 1}`,
      family: id,
      image: { ...base.image, preview: `media/${id}.webp`, thumb: `media/${id}-thumb.webp`, sha256: id },
    };
  });
  const counts = {
    templates: templates.length,
    cameraReady: templates.length,
    panels: templates.length,
    references: 0,
    verifiedMemeCount: templates.length,
    poseOnlyReady: 0,
    byCategory: { upper_body: templates.length },
  };
  const index = {
    schemaVersion: INDEX_SCHEMA_VERSION,
    featureModel: FEATURE_MODEL,
    generatedAt: new Date(0).toISOString(),
    weightsVersion: "signals-1",
    counts,
    templates,
  } as SearchIndex;
  return validateIndex(index, "benchmark");
}

function observation(): Observation {
  const signals: SignalMap = { armRaise: 0.8, handAcrossChest: 0.7, torsoAngle: 0.2, shoulderTilt: 0.1 };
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
    index = syntheticIndex(1000);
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

    const parseStart = performance.now();
    const parsed = JSON.parse(payload);
    const parseMs = performance.now() - parseStart;
    const validateStart = performance.now();
    validateIndex(parsed, "benchmark");
    const validateMs = performance.now() - validateStart;

    const loadStart = performance.now();
    const loaded = await loadCatalog(baseUrl);
    const loadMs = performance.now() - loadStart;

    const obs = observation();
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
