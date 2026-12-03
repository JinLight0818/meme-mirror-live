#!/usr/bin/env node
/**
 * Prove that opening the site does not preload the whole catalog.
 *
 * The index is metadata-only; the page may request the three featured example
 * thumbnails, but it must not request every published preview/thumb. Run after
 * `npm run build`.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const found = candidates.find((p) => p && existsSync(p));
  if (!found) throw new Error("Chrome not found; set CHROME_PATH");
  return found;
}

const indexPath = resolve(root, "public/data/index.json");
if (!existsSync(resolve(root, "dist/index.html"))) {
  console.error("dist/ missing; run npm run build first");
  process.exit(1);
}
const index = JSON.parse(readFileSync(indexPath, "utf8"));
const published = new Set();
for (const t of index.templates ?? []) {
  for (const image of [t.image, ...(t.references ?? []).map((r) => r.image)]) {
    if (!image) continue;
    published.add(image.preview);
    published.add(image.thumb);
  }
}
for (const shot of JSON.parse(readFileSync(resolve(root, "public/samples/index.json"), "utf8")).shots ?? []) {
  published.add(shot.image);
}

const base = process.env.TEST_BASE || "/meme-mirror-live/";
const server = await startPagesServer({ dist: resolve(root, "dist"), base, port: 4182 });
let browser;
try {
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--mute-audio"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  const imageRequests = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    const path = decodeURIComponent(url.pathname);
    if (/\.(webp|jpe?g|png)$/i.test(path) && /\/media\/|\/samples\//.test(path)) {
      imageRequests.push({ path, status: response.status() });
    }
  });
  await page.goto(server.url, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const metrics = await page.evaluate(() => {
    const entries = performance.getEntriesByType("resource");
    const index = entries.find((e) => e.name.endsWith("/data/index.json"));
    return {
      indexTransferBytes: index?.transferSize ?? null,
      indexDurationMs: index?.duration ?? null,
      hero: document.querySelector("#heroCount")?.textContent ?? null,
    };
  });
  const unique = [...new Set(imageRequests.map((r) => r.path))];
  const total = published.size;
  const ok = unique.length < total && unique.length <= 8;
  const report = {
    publishedImages: total,
    initialImageRequests: unique.length,
    initiallyLoadedFraction: Number((unique.length / Math.max(1, total)).toFixed(3)),
    initialRequests: unique,
    ...metrics,
  };
  console.log(JSON.stringify(report, null, 1));
  if (!ok) {
    console.error(`FAIL: initial page requested ${unique.length}/${total} published images`);
    process.exitCode = 1;
  }
} finally {
  await browser?.close();
  await server.close();
}
