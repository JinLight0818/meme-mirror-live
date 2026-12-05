#!/usr/bin/env node
/**
 * Still-image isolation test (browser).
 *
 * A still must give the same result whatever ran before it. Before the fix,
 * stills went through the VIDEO landmarkers, which keep tracking state between
 * calls, so the previous image could change the next image's observation.
 *
 * The test runs a set of catalog reference previews forward, then the same
 * stills in reverse order, and requires each still's result to match in both
 * runs. It runs once with the worker (default) and once on the main-thread
 * fallback (?worker=0), since the two paths have separate still code.
 *
 * It is a determinism check, not an accuracy or human imitation test.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.E2E_DIST || join(root, "dist"));
const port = Number(process.env.STILL_E2E_PORT || 4195);
const base = process.env.TEST_BASE || "/meme-mirror-live/";
// Varied poses and framings, so each still has different predecessors in the forward and reverse runs.
const IDS = (process.env.STILL_IDS || "dab,einstein-tongue,duck-face,batmanning,facepalm,planking,hide-the-pain-harold,gangnam-style")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const MODES = [
  { name: "worker", query: "" },
  { name: "main-thread", query: "&worker=0" },
];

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

const catalog = JSON.parse(readFileSync(join(dist, "data", "index.json"), "utf8"));
const previewOf = (id) => {
  const t = catalog.templates.find((x) => x.id === id);
  if (!t) throw new Error(`template ${id} not in catalog`);
  return join(dist, t.image.preview);
};
const urls = IDS.map((id) => `data:image/webp;base64,${readFileSync(previewOf(id)).toString("base64")}`);

// Canonical form: scores rounded, ids sorted, so equal results compare equal.
const canon = (r) =>
  JSON.stringify({
    observation: r.observation,
    candidates: r.candidates
      .map((c) => [c.id, Number(c.score.toFixed(4)), c.panelIndex])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  });

const top1 = (r) => [...r.candidates].sort((x, y) => y.score - x.score)[0]?.id ?? null;

const failures = [];
const server = await startPagesServer({ dist, base, port });
let browser;
try {
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--use-gl=swiftshader",
      "--enable-unsafe-swiftshader",
      "--mute-audio",
    ],
  });

  for (const mode of MODES) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${server.url}?eval=1${mode.query}`, { waitUntil: "networkidle2", timeout: 120_000 });
    await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
    await page.waitForFunction(() => !!window.__memeMirrorEval, { timeout: 30_000 });
    const run = (url) => page.evaluate((u) => window.__memeMirrorEval.evaluate(u), url);

    // Forward pass, then the same stills in reverse order: each still must match its own earlier result.
    const forward = [];
    for (const url of urls) forward.push(await run(url));
    const reverse = new Array(urls.length);
    for (let i = urls.length - 1; i >= 0; i--) reverse[i] = await run(urls[i]);

    const changed = [];
    for (let i = 0; i < IDS.length; i++) {
      if (canon(forward[i]) !== canon(reverse[i])) {
        changed.push({
          id: IDS[i],
          forwardFace: forward[i].observation.facePresent,
          reverseFace: reverse[i].observation.facePresent,
          forwardTop1: top1(forward[i]),
          reverseTop1: top1(reverse[i]),
        });
      }
    }
    if (changed.length) failures.push(`[${mode.name}] results depend on the previous still: ${JSON.stringify(changed)}`);
    if (errors.length) failures.push(`[${mode.name}] runtime errors: ${errors.slice(0, 3).join(" | ")}`);

    console.log(
      JSON.stringify(
        {
          mode: mode.name,
          stills: IDS,
          faceForward: forward.map((r) => r.observation.facePresent),
          top1Forward: forward.map(top1),
          changed: changed.map((c) => c.id),
        },
        null,
        2,
      ),
    );
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}

if (failures.length) {
  console.error(`Still isolation FAILED:\n- ${failures.join("\n- ")}`);
  process.exitCode = 1;
} else {
  console.log("Still isolation OK: results do not depend on the previous still, in worker and main-thread modes.");
}
