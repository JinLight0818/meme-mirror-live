#!/usr/bin/env node
/** Full A4 daily-3 flow and a real GIF download on the integrated app. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";
const downloadDir = "/tmp/meme-mirror-daily-gif";
if (!existsSync(fixture)) {
  execFileSync("ffmpeg", ["-y","-loop","1","-i",resolve(root,"public/samples/merkel-demo.webp"),"-t","12","-vf","scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2","-r","15","-pix_fmt","yuv420p",fixture], { stdio: "inherit" });
}
rmSync(downloadDir, { recursive: true, force: true }); mkdirSync(downloadDir, { recursive: true });
const server = await startPagesServer({ dist: resolve(root, "dist"), port: Number(process.env.DAILY_PORT || 4210) });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox","--disable-dev-shm-usage","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream",`--use-file-for-fake-video-capture=${fixture}`,"--use-gl=swiftshader","--enable-unsafe-swiftshader"] });
const failures = [];
try {
  const page = await browser.newPage(); await page.setViewport({ width: 1200, height: 900 });
  const client = await page.createCDPSession(); await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
  // Daily challenge and mimic controls exist on the full page only (?full=1).
  await page.goto(`${server.url}?full=1`, { waitUntil: "networkidle2", timeout: 120000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—");
  await page.click("#startBtn");
  await page.waitForFunction(() => document.querySelector("#cameraBadgeText")?.textContent?.includes("асаалттай"), { timeout: 120000 });
  await page.click("#dailyBtn"); await page.waitForSelector("#dailyBar:not([hidden])");
  const bar = await page.$eval("#dailyBar", (e) => e.textContent);
  if (!/0\/3/.test(bar)) failures.push("daily did not start at 0/3");
  for (let i = 0; i < 3; i++) {
    await page.click("#mimicStart");
    await page.waitForSelector(".mimic-result", { timeout: 30000 });
    if (i === 0) { await page.click("#mimicExportGif"); await new Promise((r) => setTimeout(r, 4500)); }
    await page.click("#mimicNext");
    if (i < 2) await new Promise((r) => setTimeout(r, 400));
  }
  await page.waitForSelector("#dailyAgain", { timeout: 20000 });
  const summary = await page.$eval("#resultContent", (e) => e.textContent);
  if (!/Өдрийн 3 дууслаа/.test(summary)) failures.push("daily summary missing");
  const gif = readdirSync(downloadDir).find((f) => f.endsWith(".gif"));
  if (!gif) failures.push("GIF file missing");
  if (gif) {
    const bytes = readFileSync(resolve(downloadDir, gif));
    if (bytes.subarray(0, 6).toString("ascii") !== "GIF89a") failures.push("GIF magic is wrong");
  }
  console.log(JSON.stringify({ dailyBar: bar.replace(/\s+/g, " ").trim(), summary: summary.replace(/\s+/g, " ").slice(0, 180), gif, failures }, null, 2));
  if (failures.length) throw new Error(failures.join("; "));
  console.log("Daily/GIF E2E OK");
} finally {
  await browser.close(); await server.close();
}
