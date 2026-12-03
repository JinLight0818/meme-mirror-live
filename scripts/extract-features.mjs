#!/usr/bin/env node
/**
 * Extract catalog reference features with the *same* browser code the live app
 * uses. This is the bridge that prevents Python/JS landmark drift.
 *
 * Cache key = source SHA-256 + normalized panel box + FEATURE_MODEL. Adding one
 * meme therefore reuses the unchanged rows instead of re-running MediaPipe for
 * the whole catalog. The panel box is part of the key so moving a crop cannot
 * silently reuse stale features.
 *
 * Usage: node scripts/extract-features.mjs --manifest data/raw/feature_jobs.json --out data/features.json
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";
import {
  EXTRACTOR_VERSION,
  cacheHit,
  jobFingerprint,
  normalizeBox,
  orientedSize,
  sha256Hex,
} from "./lib/feature-cache.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const manifestPath = resolve(root, arg("--manifest", "data/raw/feature_jobs.json"));
const outPath = resolve(root, arg("--out", "data/features.json"));
const statsPath = arg("--stats-out", "");
const port = Number(arg("--port", "5199"));

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ].filter(Boolean);
  const found = candidates.find((p) => p && existsSync(p));
  if (!found) {
    throw new Error("Chrome/Chromium not found. Set CHROME_PATH to the browser executable used for catalog extraction.");
  }
  return found;
}

async function main() {
  if (!existsSync(manifestPath)) throw new Error(`Manifest not found: ${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!Array.isArray(manifest.jobs) || !manifest.jobs.length) throw new Error("Manifest has no jobs");
  const featureModel = manifest.featureModel;
  if (!featureModel) throw new Error("Manifest is missing featureModel");

  const cache = existsSync(outPath) ? JSON.parse(readFileSync(outPath, "utf8")) : { rows: [] };
  const cached = new Map();
  for (const row of cache.rows ?? []) {
    if (row.featureModel === featureModel) cached.set(row.key, row);
  }

  const jobs = [];
  let cacheHits = 0;
  for (const job of manifest.jobs) {
    if (!job.key || !job.sourcePath) throw new Error(`Invalid job: ${JSON.stringify(job)}`);
    const source = isAbsolute(job.sourcePath) ? job.sourcePath : resolve(root, job.sourcePath);
    if (!existsSync(source)) throw new Error(`Missing source for ${job.key}: ${source}`);
    const buf = readFileSync(source);
    const sha = sha256Hex(buf);
    const box = normalizeBox(Array.isArray(job.box) && job.box.length === 4 ? job.box : [0, 0, 1, 1]);
    const fingerprint = jobFingerprint(sha, box, featureModel);
    const wanted = {
      key: job.key,
      featureModel,
      sourceSha256: sha,
      box,
      jobFingerprint: fingerprint,
    };
    const hit = cached.get(job.key);
    if (cacheHit(hit, wanted)) {
      cacheHits++;
      continue;
    }
    jobs.push({ ...job, source, sha, box, jobFingerprint: fingerprint, buf });
  }
  console.log(
    `Feature extraction: ${manifest.jobs.length} jobs, ${cacheHits} cached, ${jobs.length} to run (${EXTRACTOR_VERSION})`,
  );

  if (jobs.length) {
    if (!existsSync(dirname(outPath))) mkdirSync(dirname(outPath), { recursive: true });
    const server = await createServer({
      root,
      configFile: resolve(root, "vite.config.ts"),
      logLevel: "error",
      server: { host: "127.0.0.1", port, strictPort: false },
    });
    await server.listen();
    const resolvedPort = server.config.server.port ?? port;
    let browser;
    try {
      const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${resolvedPort}/`;
      const labUrl = new URL("tools.html?cpu=1", url).toString();
      browser = await puppeteer.launch({
        executablePath: chromePath(),
        headless: true,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--use-gl=swiftshader",
          "--enable-unsafe-swiftshader",
          "--hide-scrollbars",
          "--mute-audio",
        ],
      });
      const page = await browser.newPage();
      page.on("pageerror", (e) => console.error("pageerror:", e.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") console.error("console:", msg.text());
      });
      await page.goto(labUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForFunction("window.__MM_READY__ === true || !!window.__MM_ERROR__", { timeout: 120_000 });
      const err = await page.evaluate(() => window.__MM_ERROR__);
      if (err) throw new Error(`Feature lab failed: ${err}`);

      let done = 0;
      for (const job of jobs) {
        // Auto-orient first, then crop. EXIF orientation must match what the
        // published preview/panel box describes; sharp otherwise crops the
        // unrotated pixels and the reference points at the wrong person.
        const oriented = await sharp(job.buf, { failOn: "error" })
          .rotate()
          .toBuffer({ resolveWithObject: true });
        const dims = orientedSize(oriented.info);
        const [bx, by, bw, bh] = job.box;
        const left = Math.max(0, Math.floor(bx * dims.width));
        const top = Math.max(0, Math.floor(by * dims.height));
        const width = Math.max(1, Math.min(dims.width - left, Math.round(bw * dims.width)));
        const height = Math.max(1, Math.min(dims.height - top, Math.round(bh * dims.height)));
        const cropped = sharp(oriented.data)
          .extract({ left, top, width, height })
          .resize({ width: 960, height: 960, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 90 });
        const processed = await cropped.toBuffer();
        const dataUrl = `data:image/jpeg;base64,${processed.toString("base64")}`;
        const extraction = await page.evaluate((src) => window.__MM__.extract(src), dataUrl);
        const row = {
          key: job.key,
          templateId: job.templateId,
          referenceId: job.referenceId,
          panelIndex: job.panelIndex,
          sourcePath: job.sourcePath,
          sourceSha256: job.sha,
          box: job.box.map((value) => Number(value.toFixed(5))),
          jobFingerprint: job.jobFingerprint,
          extractorVersion: EXTRACTOR_VERSION,
          featureModel,
          extractedAt: new Date().toISOString(),
          extraction,
        };
        const index = cache.rows.findIndex((r) => r.key === job.key);
        if (index >= 0) cache.rows[index] = row;
        else cache.rows.push(row);
        done++;
        if (done % 5 === 0 || done === jobs.length) {
          cache.rows.sort((a, b) => String(a.key).localeCompare(String(b.key)));
          writeFileSync(outPath, JSON.stringify({ featureModel, generatedAt: new Date().toISOString(), rows: cache.rows }, null, 1));
          console.log(`  ${done}/${jobs.length}  ${job.key}  signals=${Object.keys(extraction.signals).length}`);
        }
        if (!extraction.facePresent && !extraction.bodyVisible) {
          console.warn(`  ! ${job.key}: no face and no body pose detected`);
        }
      }
      cache.featureModel = featureModel;
      cache.generatedAt = new Date().toISOString();
      cache.rows.sort((a, b) => String(a.key).localeCompare(String(b.key)));
      writeFileSync(outPath, JSON.stringify(cache, null, 1));
      console.log(`Wrote ${cache.rows.length} feature rows to ${outPath}`);
    } finally {
      await browser?.close();
      await server.close();
    }
  } else {
    // All rows are cached. Do not touch the feature file: a rebuild with the
    // same sources and model must not churn checksums or timestamps.
    console.log("All feature rows cached.");
  }
  const stats = {
    featureModel,
    extractorVersion: EXTRACTOR_VERSION,
    jobs: manifest.jobs.length,
    cacheHits,
    ran: jobs.length,
    outPath,
  };
  if (statsPath) {
    const target = resolve(root, statsPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(stats, null, 1));
  }
  console.log(`Cache: ${cacheHits} hit, ${jobs.length} miss`);
}

main().catch((e) => {
  console.error(`Feature extraction failed: ${e.stack || e.message}`);
  process.exit(1);
});
