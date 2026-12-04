#!/usr/bin/env node
/**
 * Integrated worker runtime and forced main-thread fallback on the production
 * build. Checks the hand cadence the app reports against what it actually ran,
 * over at least MIN_FRAMES inference frames, and prints the main-thread costs.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const MIN_FRAMES = 30;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";
if (!existsSync(fixture)) {
  execFileSync("ffmpeg", ["-y","-loop","1","-i",resolve(root,"public/samples/merkel-demo.webp"),"-t","12","-vf","scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2","-r","15","-pix_fmt","yuv420p",fixture], { stdio: "inherit" });
}
const server = await startPagesServer({ dist: resolve(root, "dist"), port: Number(process.env.WORKER_PORT || 4209) });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox","--disable-dev-shm-usage","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream",`--use-file-for-fake-video-capture=${fixture}`,"--use-gl=swiftshader","--enable-unsafe-swiftshader"] });
const failures = [];

const run = async (query) => {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  await page.goto(server.url + query, { waitUntil: "networkidle2", timeout: 120000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—");
  await page.click("#startBtn");
  await page.waitForFunction(() => document.querySelector("#resultContent .result-title") || document.querySelector("#statusLine")?.classList.contains("is-error"), { timeout: 120000 });
  await page.waitForFunction((n) => (window.__memeMirror?.metrics?.().inferTotal ?? 0) >= n, { timeout: 300000, polling: 500 }, MIN_FRAMES);
  const text = await page.$eval("#debugPanel", (el) => el.textContent);
  const metrics = await page.evaluate(() => window.__memeMirror.metrics());
  await page.click("#stopBtn").catch(() => {});
  await page.close();
  return { text, metrics };
};

const summary = (s) => (s && s.n ? { n: s.n, mean: Number(s.mean.toFixed(2)), p95: Number(s.p95.toFixed(2)) } : null);

try {
  const worker = await run("?debug=1");
  const fallback = await run("?debug=1&worker=0");
  const cadence = Number(worker.metrics.handCadence);
  const frames = Number(worker.metrics.inferTotal);
  const handFrames = Number(worker.metrics.handTotal);
  const ratio = frames ? handFrames / frames : 0;

  if (!/vision=worker/.test(worker.text)) failures.push("default runtime did not use worker");
  if (!/vision=main-thread/.test(fallback.text)) failures.push("?worker=0 did not force main-thread");
  if (!/Merkel-Raute/.test(worker.text)) failures.push("worker path did not return Merkel-Raute");
  if (!(frames >= MIN_FRAMES)) failures.push(`only ${frames} inference frames (need ${MIN_FRAMES})`);
  if (!(cadence >= 2)) failures.push(`handCadence metric missing (got ${worker.metrics.handCadence})`);
  if (Number.isFinite(cadence) && Math.abs(ratio - 1 / cadence) > 0.2) {
    failures.push(`hands ran on ${handFrames}/${frames} frames; cadence ${cadence} expects about 1/${cadence}`);
  }
  if (failures.length) throw new Error(failures.join("; "));

  console.log(JSON.stringify({
    browser: await browser.version(),
    worker: { vision: "worker", delegate: worker.metrics.backend, handCadence: cadence, frames, handFrames, handRatio: Number(ratio.toFixed(3)) },
    fallbackVision: "main-thread",
    mainThreadMs: {
      featureMs: summary(worker.metrics.featureMs),
      searchMs: summary(worker.metrics.searchMs),
      stabilizeMs: summary(worker.metrics.stabilizeMs),
      inferMs: summary(worker.metrics.inferMs),
    },
    failures,
  }, null, 2));
  console.log("Worker/fallback E2E OK");
} finally {
  await browser.close();
  await server.close();
}
