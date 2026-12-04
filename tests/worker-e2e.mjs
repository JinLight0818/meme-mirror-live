#!/usr/bin/env node
/** Verify the integrated A5 worker and forced main-thread fallback. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";
if (!existsSync(fixture)) {
  execFileSync("ffmpeg", ["-y","-loop","1","-i",resolve(root,"public/samples/merkel-demo.webp"),"-t","12","-vf","scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2","-r","15","-pix_fmt","yuv420p",fixture], { stdio: "inherit" });
}
const server = await startPagesServer({ dist: resolve(root, "dist"), port: Number(process.env.WORKER_PORT || 4209) });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox","--disable-dev-shm-usage","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream",`--use-file-for-fake-video-capture=${fixture}`,"--use-gl=swiftshader","--enable-unsafe-swiftshader"] });
const failures = [];
const debug = async (query) => {
  const page = await browser.newPage(); await page.setViewport({ width: 1200, height: 900 });
  await page.goto(server.url + query, { waitUntil: "networkidle2", timeout: 120000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—");
  await page.click("#startBtn");
  await page.waitForFunction(() => document.querySelector("#resultContent .result-title") || document.querySelector("#statusLine")?.classList.contains("is-error"), { timeout: 120000 });
  await page.waitForFunction(() => (window.__memeMirror?.metrics?.().inferTotal ?? 0) >= 6, { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 300));
  const text = await page.$eval("#debugPanel", (el) => el.textContent);
  const metrics = await page.evaluate(() => window.__memeMirror?.metrics?.() ?? null);
  await page.click("#stopBtn").catch(() => {});
  await page.close(); return { text, metrics };
};
try {
  const worker = await debug("?debug=1");
  const fallback = await debug("?debug=1&worker=0");
  console.log("worker debug:\n" + worker.text.slice(0, 500));
  if (!/vision=worker/.test(worker.text)) failures.push("default runtime did not use worker");
  if (!/inferFPS=\d+/.test(worker.text)) failures.push("worker inference FPS missing");
  if (!/input=\d+px/.test(worker.text)) failures.push("adaptive input metric missing");
  if (!/searchMs=\d/.test(worker.text)) failures.push("main-thread search cost metric missing");
  if (!/handEvery=2/.test(worker.text)) failures.push("hand cadence is not reported");
  if (!/vision=main-thread/.test(fallback.text)) failures.push("?worker=0 did not force main-thread");
  if (!/Merkel-Raute/.test(worker.text)) failures.push("worker path did not return Merkel-Raute");
  const ran = Number(worker.metrics?.handTotal ?? 0);
  const total = Number(worker.metrics?.inferTotal ?? 0);
  if (!(total >= 6)) failures.push(`not enough inference frames (${total})`);
  if (!(ran > 0 && ran < total)) failures.push(`hand cadence not applied (${ran}/${total})`);
  if (failures.length) throw new Error(failures.join("; "));
  console.log(JSON.stringify({ worker: worker.text.split("\n").slice(0, 4), fallback: fallback.text.split("\n").slice(0, 4), handFrames: `${ran}/${total}`, failures }, null, 2));
  console.log("Worker/fallback E2E OK");
} finally {
  await browser.close(); await server.close();
}
