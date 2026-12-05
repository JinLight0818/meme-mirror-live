#!/usr/bin/env node
/**
 * Share of camera frames in which a community (Imgflip) meme is the search result, on a
 * deterministic fake camera. Counts come from the app's own per-frame counters
 * (metrics().searchFrames, communityTierFrames, communityShownFrames); the displayed
 * meme is also sampled once per second as a cross-check.
 *
 * Usage:
 *   node scripts/measure-community-share.mjs --fixture <video.y4m> [--dist dist] [--seconds 20] [--out result.json] [--port 4241]
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "./pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const fixture = arg("--fixture", "");
if (!fixture || !existsSync(fixture)) throw new Error("--fixture <video.y4m> is required and must exist");
const dist = resolve(root, arg("--dist", "dist"));
const seconds = Number(arg("--seconds", "20"));
const port = Number(arg("--port", "4241"));
const outPath = resolve(root, arg("--out", "community-share.json"));
const chrome = process.env.CHROME_PATH || "/usr/bin/google-chrome";

const summary = (s) => (s && s.n ? { n: s.n, mean: Number(s.mean.toFixed(2)), p95: Number(s.p95.toFixed(2)) } : null);

const server = await startPagesServer({ dist, port });
const browser = await puppeteer.launch({
  executablePath: chrome,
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
let result;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await page.goto(server.url, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 60_000 });
  await page.click("#startBtn");
  await page.waitForFunction(
    () => document.querySelector("#cameraBadgeText")?.textContent?.includes("асаалттай") || document.querySelector("#statusLine")?.classList.contains("is-error"),
    { timeout: 120_000 },
  );
  if (!(await page.$eval("#cameraBadgeText", (el) => el.textContent)).includes("асаалттай")) {
    throw new Error("fake camera did not start");
  }
  const samples = [];
  for (let s = 0; s < seconds; s++) {
    await new Promise((r) => setTimeout(r, 1000));
    samples.push(await page.evaluate(() => window.__memeMirror?.metrics?.()?.resultId ?? null));
  }
  const m = await page.evaluate(() => {
    const x = window.__memeMirror.metrics();
    return {
      searchFrames: x.searchFrames,
      communityTierFrames: x.communityTierFrames,
      communityShownFrames: x.communityShownFrames,
      communityScoreMean: x.communityScoreMean,
      communityLoaded: x.communityLoaded,
      communityReason: x.communityReason,
      communitySearchable: x.communitySearchable,
      communityUnavailable: x.communityUnavailable,
      searchMs: x.searchMs,
    };
  });
  const community = samples.filter((id) => typeof id === "string" && id.startsWith("imgflip-"));
  const frames = m.searchFrames || 0;
  result = {
    fixture: fixture.split("/").pop(),
    seconds,
    frames,
    communityTierShare: frames ? +(m.communityTierFrames / frames).toFixed(4) : null,
    communityShownShare: frames ? +(m.communityShownFrames / frames).toFixed(4) : null,
    sampledCommunityShare: samples.length ? +(community.length / samples.length).toFixed(3) : null,
    communityScoreMean: m.communityScoreMean,
    distinctCommunityResults: new Set(community).size,
    /** Sampled once per second: how often each community meme was on screen. */
    sampledCommunityIdCounts: community.reduce((acc, id) => ((acc[id] = (acc[id] ?? 0) + 1), acc), {}),
    communityLoaded: m.communityLoaded,
    communitySearchable: m.communitySearchable,
    communityUnavailable: m.communityUnavailable,
    communityReason: m.communityReason,
    searchMs: summary(m.searchMs),
  };
} finally {
  await browser.close();
  await server.close();
}
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
