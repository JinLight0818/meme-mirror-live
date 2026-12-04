#!/usr/bin/env node
/**
 * Live-camera runtime metrics on Chrome's fake camera, read from the app's own
 * counters (window.__memeMirror.metrics()) and the ?debug=1 panel.
 *
 * This is a headless, software-GL, fake-camera measurement. It is NOT a phone,
 * GPU or human measurement, and the numbers must be reported with that label.
 *
 * Usage (after npm run build):
 *   npm run measure:live -- --out data/eval/live-metrics.json
 */
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "./pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, arr) => {
    if (v.startsWith("--")) acc.push([v.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]);
    return acc;
  }, []),
);
const outPath = args.out ? resolve(String(args.out)) : null;
const dist = resolve(String(args.dist || process.env.E2E_DIST || join(root, "dist")));
const port = Number(args.port || process.env.LIVE_METRICS_PORT || 4196);
const base = process.env.TEST_BASE || "/meme-mirror-live/";
const fixture = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";
const sample = join(root, "public/samples/merkel-demo.webp");
const targetCycles = Number(args.cycles || process.env.LIVE_CYCLES || 120);
const timeoutMs = Number(args.timeout || process.env.LIVE_TIMEOUT_MS || 180_000);

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome not found; set CHROME_PATH");
  return found;
}

if (!existsSync(fixture)) {
  // Same fixture recipe as tests/fake-camera-e2e.mjs, so both read one video.
  execFileSync(
    "ffmpeg",
    [
      "-y", "-loop", "1", "-i", sample, "-t", "12",
      "-vf", "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2",
      "-r", "15", "-pix_fmt", "yuv420p", fixture,
    ],
    { stdio: "inherit" },
  );
}

const server = await startPagesServer({ dist, base, port });
let browser;
let report;
const errors = [];

try {
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-video-capture=${fixture}`,
      "--use-gl=swiftshader",
      "--enable-unsafe-swiftshader",
      "--mute-audio",
    ],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/INFO:|WARNING:|TensorFlow Lite|XNNPACK/.test(text)) return;
    errors.push(text);
  });
  await page.goto(`${server.url}?debug=1`, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  await page.click("#startBtn");
  await page.waitForFunction(
    () =>
      document.querySelector("#cameraBadgeText")?.textContent?.includes("асаалттай") ||
      document.querySelector("#statusLine")?.classList.contains("is-error"),
    { timeout: 120_000 },
  );
  const camera = await page.$eval("#cameraBadgeText", (el) => el.textContent);
  if (!camera.includes("асаалттай")) throw new Error(`fake camera did not start: ${camera}`);

  // Wait for a fixed number of inference cycles so every run measures the same work.
  const started = Date.now();
  await page.waitForFunction(
    (n) => (window.__memeMirror?.metrics().inferTotal ?? 0) >= n,
    { timeout: timeoutMs, polling: 500 },
    targetCycles,
  );
  const wallSec = (Date.now() - started) / 1000;
  const m = await page.evaluate(() => window.__memeMirror.metrics());
  const debugHead = await page.$eval("#debugPanel", (el) => el.textContent.split("\n").slice(0, 2).join("\n"));
  report = {
    browser: await browser.version(),
    environment: "headless Chrome, fake camera (Y4M), software GL (swiftshader); NOT a phone/GPU/human measurement",
    fixture: fixture.split(/[\\/]/).pop(),
    visionMode: m.visionMode,
    backend: m.backend,
    handsModel: m.handsModel,
    inferInterval: m.inferInterval,
    inputWidth: m.inputWidth,
    inferCycles: m.inferTotal,
    handsRan: m.handTotal,
    windowSec: Number(wallSec.toFixed(1)),
    inferFps: m.inferFps,
    previewFps: m.previewFps,
    firstMatchMs: m.firstMatchMs,
    inferMs: m.inferMs,
    featureMs: m.featureMs,
    searchMs: m.searchMs,
    stabilizeMs: m.stabilizeMs,
    debugHead,
    runtimeErrors: errors,
  };
} finally {
  await browser?.close();
  await server.close();
}

const text = JSON.stringify(report, null, 2);
if (outPath) writeFileSync(outPath, text);
console.log(text);
if (report.runtimeErrors.length) {
  console.error(`Runtime errors: ${report.runtimeErrors.length}`);
  process.exitCode = 1;
}
