#!/usr/bin/env node
/** Rebuild references from the verified previews and the collector's local community copies. */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createServer } from "vite";
import { loadSample, machine, openBenchmarkBrowser, startBenchmarkLab } from "./lib/engine-benchmark.mjs";
import { sourceBytes, vectorSources } from "./lib/vector-catalog.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values: args } = parseArgs({ options: {
  manifest: { type: "string" }, images: { type: "string" }, out: { type: "string" },
  report: { type: "string" }, inventory: { type: "boolean" },
} });
if (!args.manifest) throw new Error("Supply --manifest /path/to/meme-pack/manifest.csv");
const manifest = resolve(args.manifest);
const publicDir = join(root, "public");
const { jobs, inventory } = vectorSources(publicDir, manifest, resolve(args.images ?? join(dirname(manifest), "images")));

// Verify every input before opening the browser, so a stale copy cannot yield a partial pack.
for (const job of jobs) sourceBytes(job);
console.log(JSON.stringify(inventory, null, 2));
if (!args.inventory) await build();

async function build() {
  const started = loadSample();
  const server = await createServer({ root, logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  let browser;
  try {
    await server.listen();
    browser = await openBenchmarkBrowser();
    const { page, metadata } = await startBenchmarkLab(browser, server.resolvedUrls.local[0]);
    const rows = [];
    const excluded = [];
    for (const [i, job] of jobs.entries()) {
      const input = `data:${job.mime};base64,${sourceBytes(job).toString("base64")}`;
      const vector = await page.evaluate((src) => window.__MM__.extractVector(src), input);
      const key = { id: job.id, referenceId: job.referenceId };
      if (vector) rows.push({ ...key, vector });
      else excluded.push(key);
      if ((i + 1) % 50 === 0) console.log(`Extracted ${i + 1}/${jobs.length} IMAGE references`);
    }
    if (!rows.length) throw new Error("No face or body vectors were extracted");
    const out = resolve(args.out ?? join(publicDir, "data/vectors.json"));
    writeJson(out, { featureModel: metadata.featureModel, sources: inventory, rows }, false);
    const report = {
      ...inventory,
      ...metadata,
      machine: machine(),
      load: { start: started, end: loadSample() },
      kept: rows.length,
      excluded,
    };
    if (args.report) writeJson(resolve(args.report), report, true);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser?.close();
    await server.close();
  }
}

function writeJson(path, value, pretty) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, pretty ? 2 : undefined)}\n`);
  renameSync(temporary, path);
}
