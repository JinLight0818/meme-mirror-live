#!/usr/bin/env node
/**
 * Real camera-path test with a deterministic fake-camera video.
 *
 * Chrome's fake camera is fed a Y4M made from a CC BY 3.0 photo of a different
 * person doing the Merkel-Raute. This proves the live video -> MediaPipe ->
 * features -> search -> result path, but it is NOT a human imitation study.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sample = resolve(root, "public/samples/merkel-demo.webp");
const fixture = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";
const port = Number(process.env.FAKE_E2E_PORT || 4197);
const base = process.env.TEST_BASE || "/meme-mirror-live/";
const failures = [];
const warnings = [];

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
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loop",
      "1",
      "-i",
      sample,
      "-t",
      "12",
      "-vf",
      "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2",
      "-r",
      "15",
      "-pix_fmt",
      "yuv420p",
      fixture,
    ],
    { stdio: "inherit" },
  );
}

const dist = resolve(process.env.E2E_DIST || resolve(root, "dist"));
// LIVE_BASE=<url> runs the same checks against a deployed site instead of the local build.
const liveBase = process.env.LIVE_BASE ? process.env.LIVE_BASE.replace(/\/?$/, "/") : "";
const server = liveBase ? { url: liveBase, close: async () => {} } : await startPagesServer({ dist, base, port });
let browser;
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
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/INFO:|WARNING:|TensorFlow Lite|XNNPACK/.test(text)) return;
    errors.push(text);
  });
  await page.goto(server.url, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  await page.click("#startBtn");
  await page.waitForFunction(
    () =>
      document.querySelector("#cameraBadgeText")?.textContent?.includes("асаалттай") ||
      document.querySelector("#statusLine")?.classList.contains("is-error"),
    { timeout: 120_000 },
  );
  const camera = await page.$eval("#cameraBadgeText", (el) => el.textContent);
  if (!camera.includes("асаалттай")) {
    const why = await page.$eval("#statusText", (el) => el.textContent);
    throw new Error(`fake camera did not start: ${camera} / ${why}`);
  }
  const track = await page.evaluate(() => {
    const stream = document.querySelector("#video")?.srcObject;
    return stream?.getVideoTracks?.()[0]?.readyState ?? "missing";
  });
  if (track !== "live") failures.push(`video track is ${track}, expected live`);

  await page.waitForFunction(
    () => !!document.querySelector("#resultContent .result-title"),
    { timeout: 120_000 },
  );
  const result = await page.evaluate(() => ({
    title: document.querySelector("#resultContent .result-title")?.textContent ?? "",
    score: document.querySelector("#resultContent .score-value")?.textContent ?? "",
    status: document.querySelector("#statusText")?.textContent ?? "",
    live: document.body.classList.contains("is-live"),
    debug: document.querySelector("#debugPanel")?.textContent ?? "",
  }));
  if (result.title !== "Merkel-Raute") failures.push(`expected Merkel-Raute, got ${result.title || "(none)"}`);
  if (!/\/100/.test(result.score)) failures.push(`score missing /100: ${result.score}`);
  if (!result.live) failures.push("body is not in live layout after camera start");
  // The meme must be on screen, not only in the DOM: the simple page hides the result panel's text.
  await page.waitForFunction(
    () => {
      const img = document.querySelector("#resultVisual img");
      return !!img && img.complete && img.naturalWidth > 0;
    },
    { timeout: 60_000 },
  );
  const memeBox = await page.evaluate(() => {
    const img = document.querySelector("#resultVisual img");
    const r = img?.getBoundingClientRect();
    const s = img ? getComputedStyle(img) : null;
    return {
      width: Math.round(r?.width ?? 0),
      height: Math.round(r?.height ?? 0),
      display: s?.display ?? "none",
      visibility: s?.visibility ?? "hidden",
    };
  });
  if (memeBox.width <= 0 || memeBox.height <= 0 || memeBox.display === "none" || memeBox.visibility === "hidden") {
    failures.push(`meme image is not visible: ${JSON.stringify(memeBox)}`);
  }
  await page.screenshot({ path: "/tmp/meme-mirror-fake-camera.png" });

  await page.click("#stopBtn");
  await page.waitForFunction(() => document.querySelector("#video")?.srcObject == null, { timeout: 10_000 });
  const afterStop = await page.evaluate(() => ({
    srcObject: document.querySelector("#video")?.srcObject ?? null,
    liveClass: document.body.classList.contains("is-live"),
  }));
  if (afterStop.srcObject !== null) failures.push("video.srcObject was not cleared after stop");
  if (afterStop.liveClass) failures.push("body still marked is-live after stop");
  if (errors.length) failures.push(`runtime errors: ${errors.slice(0, 3).join(" | ")}`);
  if (failures.length) {
    console.error(JSON.stringify({ failures, result, camera, track }, null, 2));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ camera, track, result, failures, warnings }, null, 2));
    console.log("Fake-camera live path OK. Screenshot: /tmp/meme-mirror-fake-camera.png");
  }
} finally {
  await browser?.close();
  await server.close();
}
