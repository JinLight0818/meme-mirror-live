#!/usr/bin/env node
/**
 * Extract catalog reference features with the *same* browser code the live app
 * uses. This is the bridge that prevents Python/JS landmark drift.
 *
 * Usage: node scripts/extract-features.mjs --manifest data/raw/feature_jobs.json --out data/features.json
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const manifestPath = resolve(root, arg("--manifest", "data/raw/feature_jobs.json"));
const outPath = resolve(root, arg("--out", "data/features.json"));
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
  for (const job of manifest.jobs) {
    if (!job.key || !job.sourcePath) throw new Error(`Invalid job: ${JSON.stringify(job)}`);
    const source = isAbsolute(job.sourcePath) ? job.sourcePath : resolve(root, job.sourcePath);
    if (!existsSync(source)) throw new Error(`Missing source for ${job.key}: ${source}`);
    const buf = readFileSync(source);
    const sha = createHash("sha256").update(buf).digest("hex");
    const hit = cached.get(job.key);
    if (hit && hit.sourceSha256 === sha) continue;
    jobs.push({ ...job, source, sha, buf });
  }
  console.log(`Feature extraction: ${manifest.jobs.length} jobs, ${manifest.jobs.length - jobs.length} cached, ${jobs.length} to run`);

  if (jobs.length) {
    if (!existsSync(dirname(outPath))) mkdirSync(dirname(outPath), { recursive: true });
    const server = await createServer({
      root,
      configFile: resolve(root, "vite.config.ts"),
      logLevel: "error",
      server: { host: "127.0.0.1", port, strictPort: false },
    });
    await server.listen();
    let browser;
    try {
      const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${port}/`;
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
        const image = sharp(job.buf, { failOn: "error" });
        const meta = await image.metadata();
        const box = Array.isArray(job.box) && job.box.length === 4 ? job.box : [0, 0, 1, 1];
        const left = Math.max(0, Math.floor(box[0] * meta.width));
        const top = Math.max(0, Math.floor(box[1] * meta.height));
        const width = Math.max(1, Math.min(meta.width - left, Math.round(box[2] * meta.width)));
        const height = Math.max(1, Math.min(meta.height - top, Math.round(box[3] * meta.height)));
        const cropped = image
          .extract({ left, top, width, height })
          .resize({ width: 960, height: 960, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 90 });
        const processed = await cropped.toBuffer();
        const dataUrl = `data:image/jpeg;base64,${processed.toString("base64")}`;
        const extraction = await page.evaluate((src) => window.__MM__.extract(src), dataUrl);
        const row = {
          key: job.key,
          templateId: job.templateId,
          panelIndex: job.panelIndex,
          sourcePath: job.sourcePath,
          sourceSha256: job.sha,
          featureModel,
          extractedAt: new Date().toISOString(),
          extraction,
        };
        const index = cache.rows.findIndex((r) => r.key === job.key);
        if (index >= 0) cache.rows[index] = row;
        else cache.rows.push(row);
        done++;
        if (done % 5 === 0 || done === jobs.length) {
          writeFileSync(outPath, JSON.stringify({ featureModel, generatedAt: new Date().toISOString(), rows: cache.rows }, null, 1));
          console.log(`  ${done}/${jobs.length}  ${job.key}  signals=${Object.keys(extraction.signals).length}`);
        }
        if (!extraction.facePresent && !extraction.bodyVisible) {
          console.warn(`  ! ${job.key}: no face and no body pose detected`);
        }
      }
      cache.featureModel = featureModel;
      cache.generatedAt = new Date().toISOString();
      writeFileSync(outPath, JSON.stringify(cache, null, 1));
      console.log(`Wrote ${cache.rows.length} feature rows to ${outPath}`);
    } finally {
      await browser?.close();
      await server.close();
    }
  } else {
    cache.featureModel = featureModel;
    cache.generatedAt = new Date().toISOString();
    writeFileSync(outPath, JSON.stringify(cache, null, 1));
    console.log("All feature rows cached.");
  }
}

main().catch((e) => {
  console.error(`Feature extraction failed: ${e.stack || e.message}`);
  process.exit(1);
});
