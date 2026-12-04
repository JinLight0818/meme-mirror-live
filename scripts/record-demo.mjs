#!/usr/bin/env node
/**
 * Record a README demo from the actual production build.
 *
 * Input is a still image of a consenting CC-licensed person fed through Chrome's
 * fake camera. This is a deterministic fixture, NOT a human webcam recording.
 * The README labels it accordingly.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "./pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = "/tmp/meme-mirror-merkel.y4m";
const sample = resolve(root, "public/samples/merkel-demo.webp");
const docs = resolve(root, "docs");
mkdirSync(docs, { recursive: true });

if (!existsSync(fixture)) {
  console.log("Creating fake-camera Y4M fixture…");
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loop",
      "1",
      "-i",
      sample,
      "-t",
      "20",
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

const server = await startPagesServer({ port: 4195 });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  headless: true,
  args: [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-video-capture=${fixture}`,
    "--use-gl=swiftshader",
    "--enable-unsafe-swiftshader",
    "--hide-scrollbars",
  ],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 820, deviceScaleFactor: 1 });
  await page.goto(server.url, { waitUntil: "networkidle2" });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30000 });
  const webm = resolve(docs, "demo.webm");
  if (existsSync(webm)) rmSync(webm);
  const recorder = await page.screencast({ path: webm, overwrite: true });
  await new Promise((r) => setTimeout(r, 600));
  await page.click("#startBtn");
  await page.waitForFunction(
    () =>
      document.querySelector("#cameraBadgeText")?.textContent?.includes("асаалттай") &&
      !!document.querySelector("#resultContent .result-title"),
    { timeout: 120000 },
  );
  await new Promise((r) => setTimeout(r, 1000));
  if (await page.$("#guideToggle")) {
    await page.click("#guideToggle");
    await page.waitForFunction(() => document.querySelector("#cameraFrame")?.getAttribute("data-guide") === "on", {
      timeout: 30000,
    });
    await new Promise((r) => setTimeout(r, 1200));
  }
  const firstMatch = await page.$(".match-card");
  if (firstMatch) {
    await firstMatch.click();
    await page.waitForSelector("#mimicStart", { timeout: 10000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await new Promise((r) => setTimeout(r, 1200));
    await page.click("#mimicStart");
    await page.waitForSelector(".advice-card", { timeout: 25000 });
    await page.evaluate(() => document.querySelector("#resultContent")?.scrollIntoView({ block: "start" }));
    await new Promise((r) => setTimeout(r, 1800));
  }
  await new Promise((r) => setTimeout(r, 200));
  await page.screenshot({ path: resolve(docs, "demo-poster.png") });
  await recorder.stop();
  console.log("Recorded", webm);
} finally {
  await browser.close();
  await server.close();
}

const gif = resolve(docs, "demo.gif");
execFileSync(
  "ffmpeg",
  [
    "-y",
    "-i",
    resolve(docs, "demo.webm"),
    "-vf",
    "fps=6,scale=720:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=64[p];[s1][p]paletteuse",
    "-loop",
    "0",
    gif,
  ],
  { stdio: "inherit" },
);
console.log("GIF:", gif);
