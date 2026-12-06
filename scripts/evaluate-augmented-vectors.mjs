#!/usr/bin/env node
/** Deterministic IMAGE-mode dev benchmark. Six trials per source, with every miss counted. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { createServer } from "vite";
import { loadSample, machine, openBenchmarkBrowser, startBenchmarkLab } from "./lib/engine-benchmark.mjs";
import { sha256, sourceBytes, vectorSources } from "./lib/vector-catalog.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values: args } = parseArgs({ options: {
  manifest: { type: "string" }, images: { type: "string" }, pack: { type: "string" },
  widths: { type: "string" }, weights: { type: "string" }, floors: { type: "string" }, out: { type: "string" },
  "legacy-only": { type: "boolean" },
} });
if (!args.manifest || !args.out) throw new Error("Supply --manifest /path/to/meme-pack/manifest.csv and --out <results.json>");
const manifest = resolve(args.manifest);
const { jobs, inventory } = vectorSources(join(root, "public"), manifest, resolve(args.images ?? join(dirname(manifest), "images")));
const packBytes = args["legacy-only"] ? null : readFileSync(resolve(args.pack ?? join(root, "public/data/vectors.json")));
const pack = packBytes && JSON.parse(packBytes);
if (pack && ["indexSha256", "packSha256", "sourceManifestSha256"].some((key) => pack.sources?.[key] !== inventory[key])) {
  throw new Error("Vector pack source digests differ from the evaluation inputs. Rebuild the vector pack before comparing.");
}
const widths = [...new Set([0, ...(args.widths ?? "original").split(",").map((width) => width === "original" ? 0 : Number(width))])];
if (widths.some((width) => !Number.isInteger(width) || (width !== 0 && width < 32))) throw new Error("Invalid --widths");
if (!pack && (widths.length > 1 || args.weights || args.floors)) throw new Error("Width, weight and floor candidates require a vector pack");
const reachFloors = args.floors ? args.floors.split(",").map(Number) : [];
if (reachFloors.some((floor) => !(floor >= 0 && floor <= 1))) throw new Error("Invalid --floors (expected values from 0 to 1)");
const weightCandidates = args.weights ? JSON.parse(readFileSync(resolve(args.weights), "utf8")) : {};
for (const [name, weights] of Object.entries(weightCandidates)) {
  if (name === "default" || [weights.face, weights.body, weights.hands].some((x) => !Number.isFinite(x) || x <= 0)) {
    throw new Error(`Invalid weight candidate ${name}`);
  }
}

async function variants(bytes, id) {
  const normalized = await sharp(bytes, { failOn: "error" }).autoOrient()
    .resize({ width: 960, height: 960, fit: "inside", withoutEnlargement: true })
    .png().toBuffer({ resolveWithObject: true });
  const { data, info: { width, height } } = normalized;
  const hash = sha256(id);
  const side = (digit) => parseInt(hash[digit], 16) % 2 === 0;
  const fraction = 0.1 + parseInt(hash[3], 16) / 150;
  const cropWidth = Math.max(1, Math.round(width * (1 - fraction)));
  const cropHeight = Math.max(1, Math.round(height * (1 - fraction)));
  const crop = sharp(data).extract({
    left: Math.floor((width - cropWidth) * (side(4) ? 0.25 : 0.75)),
    top: Math.floor((height - cropHeight) * (side(5) ? 0.25 : 0.75)),
    width: cropWidth,
    height: cropHeight,
  });
  const scale = side(0) ? 1.2 : 0.8;
  const background = { r: 32, g: 32, b: 32, alpha: 1 };
  const scaled = await sharp(data).resize(Math.max(1, Math.round(width * scale))).png()
    .toBuffer({ resolveWithObject: true });
  const scaledImage = sharp(scaled.data);
  const dw = scaled.info.width - width;
  const dh = scaled.info.height - height;
  const zoom = scale > 1
    ? scaledImage.extract({ left: Math.floor(dw / 2), top: Math.floor(dh / 2), width, height })
    : scaledImage.extend({ left: Math.floor(-dw / 2), right: Math.ceil(-dw / 2), top: Math.floor(-dh / 2), bottom: Math.ceil(-dh / 2), background });
  const transforms = [
    ["crop", crop],
    ["scale", zoom],
    ["brightness", sharp(data).modulate({ brightness: side(1) ? 0.75 : 1.25 })],
    ["mirror", sharp(data).flop()],
    ["rotation", sharp(data).rotate(side(2) ? 5 : -5, { background })],
    ["jpeg50", sharp(data).flatten({ background }).jpeg({ quality: 50 }), "image/jpeg"],
  ];
  const output = [];
  for (const [name, image, mime = "image/png"] of transforms) {
    const result = await (mime === "image/png" ? image.png() : image).toBuffer();
    output.push([name, `data:${mime};base64,${result.toString("base64")}`]);
  }
  return output;
}

const loadStart = loadSample();
const server = await createServer({ root, logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  await server.listen();
  browser = await openBenchmarkBrowser();
  const { page, metadata } = await startBenchmarkLab(browser, server.resolvedUrls.local[0]);
  if (pack) {
    if (pack.featureModel !== metadata.featureModel) throw new Error(`Expected vectors ${metadata.featureModel}, got ${pack.featureModel}`);
    if (!Array.isArray(pack.rows) || !pack.rows.length) throw new Error("Vector pack has no references");
    await page.evaluate((rows, weights, floors) => window.__MM__.setVectorIndex(rows, weights, floors), pack.rows, weightCandidates, reachFloors);
  }
  const rows = [];
  const overall = {};
  for (const [i, job] of jobs.entries()) {
    for (const [variant, input] of await variants(sourceBytes(job), `${job.id}/${job.referenceId ?? ""}`)) {
      const results = await page.evaluate((src, sizes) => window.__MM__.compareAugmentation(src, sizes), input, widths);
      rows.push({ id: job.id, referenceId: job.referenceId, variant, results });
      for (const [key, { detected, candidates }] of Object.entries(results)) {
        const agg = overall[key] ??= { trials: 0, detected: 0, top1: 0, top3: 0 };
        agg.trials++;
        if (detected) agg.detected++;
        if (candidates[0]?.id === job.id) agg.top1++;
        if (candidates.some(({ id }) => id === job.id)) agg.top3++;
      }
    }
    if ((i + 1) % 25 === 0) console.log(`Augmented ${i + 1}/${jobs.length} references`);
  }
  for (const counts of Object.values(overall)) {
    counts.top1Rate = counts.top1 / counts.trials;
    counts.top3Rate = counts.top3 / counts.trials;
  }
  const result = {
    dataset: "augmented-self-match",
    ...inventory,
    ...metadata,
    machine: machine(),
    load: { start: loadStart, end: loadSample() },
    vectorPackSha256: pack ? sha256(packBytes) : null,
    vectorReferences: pack?.rows.length ?? 0,
    weightCandidates,
    reachFloors,
    overall,
    rows,
  };
  const out = resolve(args.out);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(overall, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
