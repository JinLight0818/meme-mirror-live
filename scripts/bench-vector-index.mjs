#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { availableParallelism, cpus, loadavg, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";

const { values: args } = parseArgs({
  options: {
    out: { type: "string" },
    pack: { type: "string" },
  },
});
const root = fileURLToPath(new URL("../", import.meta.url));
const ROWS = 1000;
const QUERY_COUNT = 64;
const WARMUP = 200;
const CALLS = 500;
const SOURCE_SEED = 0x926f3b41;

const output = await build({
  configFile: false,
  root,
  logLevel: "silent",
  build: {
    lib: { entry: resolve(root, "src/vision/engine-v2/index.ts"), formats: ["es"] },
    write: false,
    minify: false,
  },
});
const bundle = Array.isArray(output) ? output[0] : output;
const chunk = bundle.output.find((asset) => asset.type === "chunk" && asset.isEntry);
const code = chunk.code;
const {
  VectorIndex, BODY_START, HANDS_START, VECTOR_SIZE, VECTOR_FEATURE_MODEL, deserializeVector,
} = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);

let seed = SOURCE_SEED;
function random() {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 0x100000000;
}

function syntheticVector() {
  const vector = new Float32Array(VECTOR_SIZE).fill(NaN);
  const face = random() < 0.85;
  const body = !face || random() < 0.8;
  if (face) {
    for (let i = 0; i < BODY_START - 3; i++) vector[i] = random() ** 4;
    for (let i = BODY_START - 3; i < BODY_START; i++) vector[i] = (random() * 2 - 1) * 0.25;
  }
  if (body) {
    // Randomize the signal values while retaining contiguous observed body
    // ranges, as clothing or framing tends to hide several joints at a time.
    const end = random() < 0.7 ? HANDS_START : HANDS_START - 8;
    for (let i = BODY_START; i < end; i++) vector[i] = random() * 2 - 1;
  }
  const handCount = random() < 0.4 ? (random() < 0.4 ? 2 : 1) : 0;
  const handSize = (VECTOR_SIZE - HANDS_START) / 2;
  const start = handCount === 1 && random() < 0.5 ? HANDS_START + handSize : HANDS_START;
  for (let i = start; i < start + handCount * handSize; i++) vector[i] = random() * 2 - 1;
  return vector;
}

let packRows;
let packSha256;
if (args.pack) {
  const bytes = await readFile(args.pack);
  packSha256 = createHash("sha256").update(bytes).digest("hex");
  const pack = JSON.parse(bytes);
  if (pack.featureModel !== VECTOR_FEATURE_MODEL || !Array.isArray(pack.rows)) {
    throw new Error("Expected an engine v2 vector pack");
  }
  packRows = pack.rows.map(({ vector }) => deserializeVector(vector));
  if (!packRows.length || packRows.includes(null)) throw new Error("Vector pack contains no usable rows or malformed data");
}

const rows = Array.from({ length: ROWS }, (_, item) => ({
  item,
  vector: packRows ? packRows[item % packRows.length] : syntheticVector(),
}));
const queries = Array.from({ length: QUERY_COUNT }, () => {
  const source = packRows ? packRows[Math.floor(random() * packRows.length)] : syntheticVector();
  // Avoid identical prototype queries when using a catalog pack.
  return Float32Array.from(source, (value) => Math.min(1, Math.max(-1, value + (random() - 0.5) * 0.08)));
});

const setupAt = performance.now();
const index = new VectorIndex(rows, { groupKey: String });
const setupMs = performance.now() - setupAt;
for (let i = 0; i < WARMUP; i++) index.search(queries[i % QUERY_COUNT], 3);

const loadBefore = loadavg();
const processCpuBefore = process.cpuUsage();
const samplesMs = [];
let resultChecksum = 0;
const batchAt = performance.now();
for (let i = 0; i < CALLS; i++) {
  const start = performance.now();
  const top = index.search(queries[i % QUERY_COUNT], 3);
  samplesMs.push(performance.now() - start);
  resultChecksum += top[0]?.index ?? -1;
}
const batchMs = performance.now() - batchAt;
const processCpuMicroseconds = process.cpuUsage(processCpuBefore);
const loadAfter = loadavg();
const sorted = samplesMs.toSorted((a, b) => a - b);
const at = (percentile) => sorted[Math.ceil(percentile * sorted.length) - 1];
const report = {
  featureModel: VECTOR_FEATURE_MODEL,
  matcherBundleSha256: createHash("sha256").update(code).digest("hex"),
  measuredAt: new Date().toISOString(),
  environment: {
    runtime: "Node/V8, CPU; pure vector search",
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    platform: platform(),
    kernel: release(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    usableCpus: availableParallelism(),
    loadAverageBefore: loadBefore,
    loadAverageAfter: loadAfter,
    processCpuMicroseconds,
  },
  workload: {
    source: packRows ? "catalog vectors, cycled to 1000 independent candidate IDs" : "deterministic synthetic vectors",
    sourceRows: packRows?.length ?? ROWS,
    packSha256: packSha256 ?? null,
    seed: SOURCE_SEED,
    rows: ROWS,
    vectorDimensions: VECTOR_SIZE,
    queryCount: QUERY_COUNT,
    warmupCalls: WARMUP,
    measuredCalls: CALLS,
    limit: 3,
  },
  setupMs,
  batchMs,
  searchMs: {
    mean: samplesMs.reduce((sum, time) => sum + time, 0) / samplesMs.length,
    p50: at(0.5),
    p95: at(0.95),
    max: sorted.at(-1),
  },
  resultChecksum,
  samplesMs,
};
const json = JSON.stringify(report, null, 2);
if (args.out) await writeFile(args.out, `${json}\n`);
else console.log(json);
