#!/usr/bin/env node
/** Paired still-image regression tests against one production build and Chrome session. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadSample, machine, openBenchmarkBrowser } from "./lib/engine-benchmark.mjs";
import { sha256 } from "./lib/vector-catalog.mjs";
import { startPagesServer } from "./pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values: args } = parseArgs({ options: {
  dist: { type: "string" }, engines: { type: "string" }, out: { type: "string" },
  "self-match": { type: "boolean" }, manifest: { type: "string" }, neutral: { type: "string" },
  "consent-confirmed": { type: "boolean" },
} });
if (!args.out || !(args.manifest || args.neutral || args["self-match"])) {
  throw new Error("Supply --out <report.json> with --self-match, --manifest <mimic.json>, or --neutral <neutral.json>");
}
if ((args.manifest || args.neutral) && !args["consent-confirmed"]) {
  throw new Error("Confirm the local images are licensed or consented with --consent-confirmed");
}

const dist = resolve(args.dist ?? process.env.E2E_DIST ?? join(root, "dist"));
const engines = [...new Set((args.engines ?? "v1,v2").split(","))];
if (engines.some((engine) => engine !== "v1" && engine !== "v2")) throw new Error("Invalid --engines (expected v1,v2)");
const indexBytes = readFileSync(join(dist, "data/index.json"));
const catalog = JSON.parse(indexBytes);
const knownIds = new Set(catalog.templates.map((t) => t.id));
const suites = [];
const build = {
  indexSha256: sha256(indexBytes),
  appHtmlSha256: sha256(readFileSync(join(dist, "index.html"))),
  packSha256: sha256(readFileSync(join(dist, "data/pack.json"))),
  vectorPackSha256: existsSync(join(dist, "data/vectors.json")) ? sha256(readFileSync(join(dist, "data/vectors.json"))) : null,
};
if (engines.includes("v2") && !build.vectorPackSha256) throw new Error("The production build is missing data/vectors.json");

if (args["self-match"]) {
  const trials = catalog.templates.flatMap((t) => (t.references ?? []).map((ref) => ({
    id: `${t.id}/${ref.id}`,
    selected: t.id,
    acceptable: [t.id],
    files: [join(dist, ref.image.preview)],
  })));
  suites.push({ id: "self-match", scope: "verified", trials });
}
if (args.manifest) {
  const path = resolve(args.manifest);
  const input = readFileSync(path);
  const { dataset, clips } = JSON.parse(input);
  if (!Array.isArray(clips) || !clips.length) throw new Error("Expected nonempty clips[]");
  const trials = clips.map((clip) => {
    if (!clip.id || !knownIds.has(clip.selected) || !Array.isArray(clip.frames) || !clip.frames.length) {
      throw new Error(`${clip.id ?? "missing id"}: expected a known selected meme and local still frames[]`);
    }
    return {
      id: clip.id,
      selected: clip.selected,
      acceptable: [...new Set([clip.selected, ...(clip.acceptable ?? [])])],
      category: clip.category,
      files: clip.frames.slice(0, 5).map((file) => resolve(dirname(path), file)),
    };
  });
  suites.push({ id: "mimic", dataset, scope: "verified", manifestSha256: sha256(input), trials });
}
if (args.neutral) {
  const path = resolve(args.neutral);
  const input = readFileSync(path);
  const { frames } = JSON.parse(input);
  if (!Array.isArray(frames) || frames.length !== 5) throw new Error("Neutral manifest needs exactly five local frames[]");
  const files = frames.map((file) => resolve(dirname(path), file));
  if (new Set(files.map((file) => sha256(readFileSync(file)))).size !== 5) {
    throw new Error("Neutral frames must be distinct source images");
  }
  suites.push({
    id: "neutral", scope: "all", manifestSha256: sha256(input),
    trials: files.map((file, i) => ({ id: `neutral-${i + 1}`, files: [file] })),
  });
}

function dataUrl(path) {
  const mime = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" }[extname(path).toLowerCase()];
  if (!mime) throw new Error(`Unsupported image type for ${path}`);
  return `data:${mime};base64,${readFileSync(path).toString("base64")}`;
}

async function trialsThroughPage(page, suite) {
  const rows = [];
  for (const trial of suite.trials) {
    const scores = new Map();
    for (const file of trial.files) {
      const result = await page.evaluate((url, scope) => window.__memeMirrorEval.evaluate(url, { scope }), dataUrl(file), suite.scope);
      for (const { id, score } of result.candidates) scores.set(id, Math.max(score, scores.get(id) ?? -Infinity));
    }
    const ranked = [...scores].sort((a, b) => b[1] - a[1]);
    const top3 = ranked.slice(0, 3).map(([id, score]) => ({ id, score }));
    const rank = trial.selected ? ranked.findIndex(([id]) => id === trial.selected) + 1 || null : undefined;
    rows.push({ id: trial.id, category: trial.category, selected: trial.selected, acceptable: trial.acceptable, rank, top3, frames: trial.files.length });
  }
  if (suite.id === "neutral") {
    const counts = new Map();
    for (const row of rows) {
      const id = row.top3[0]?.id ?? null;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const distribution = [...counts].map(([id, count]) => ({ id, count, share: count / rows.length }));
    const matched = rows.length - (counts.get(null) ?? 0);
    const maximumShare = Math.max(0, ...distribution.filter(({ id }) => id !== null).map(({ share }) => share));
    return { rows, overall: { trials: rows.length, matched, distribution, maximumShare, pass: matched === 5 && maximumShare <= 0.25 } };
  }
  return {
    rows,
    overall: {
      trials: rows.length,
      top1: rows.filter((row) => row.rank === 1).length,
      top3: rows.filter((row) => row.rank !== null && row.rank <= 3).length,
      acceptableTop1: rows.filter((row) => row.acceptable.includes(row.top3[0]?.id)).length,
      acceptableTop3: rows.filter((row) => row.top3.some(({ id }) => row.acceptable.includes(id))).length,
      mrr: rows.reduce((total, { rank }) => total + (rank ? 1 / rank : 0), 0) / rows.length,
    },
  };
}

const server = await startPagesServer({ dist, base: process.env.TEST_BASE, port: 0 });
let browser;
try {
  browser = await openBenchmarkBrowser();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  const origin = new URL(server.url).origin;
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    void (url.protocol === "data:" || (url.origin === origin && request.method() === "GET") ? request.continue() : request.abort());
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const report = { machine: machine(), browser: await browser.version(), headless: true, graphics: "SwiftShader", build, engines: {} };
  for (const engine of engines) {
    const start = loadSample();
    await page.goto(`${server.url}?eval=1&cpu=1&engine=${engine}`, { waitUntil: "networkidle2", timeout: 120_000 });
    await page.waitForFunction(() => {
      const count = document.querySelector("#heroCount")?.textContent;
      return !!window.__memeMirrorEval && !!count && count !== "—";
    }, { timeout: 30_000 });
    const results = {};
    for (const { trials, ...suite } of suites) {
      results[suite.id] = { ...suite, ...await trialsThroughPage(page, { ...suite, trials }) };
    }
    const runtime = await page.evaluate(() => window.__memeMirror.metrics());
    if (engine === "v2" && !runtime.vectorCatalogReady) throw new Error("Engine v2 did not load a vector catalog");
    report.engines[engine] = {
      runningMode: "IMAGE", delegate: runtime.backend, featureModel: runtime.featureModel ?? catalog.featureModel,
      load: { start, end: loadSample() }, results,
    };
  }
  report.runtimeErrors = errors;
  const out = resolve(args.out);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  for (const [engine, result] of Object.entries(report.engines)) {
    console.log(engine, JSON.stringify(Object.fromEntries(Object.entries(result.results).map(([name, entry]) => [name, entry.overall])), null, 2));
  }
  if (errors.length) process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}
