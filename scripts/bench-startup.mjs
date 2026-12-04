#!/usr/bin/env node
/**
 * Reproducible production-build camera startup comparison. Build both commits,
 * then set BASE_DIST and HEAD_DIST. Each pair uses one fresh browser context:
 * cold page, then a new page in that same context after clearing HTTP cache.
 * Cache Storage is retained. Server-side request counts include worker fetches.
 */
import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import puppeteer from "puppeteer-core";

const dirs = { base: resolve(process.env.BASE_DIST || "../meme-mirror-p0-baseline/dist"), head: resolve(process.env.HEAD_DIST || "dist") };
const iterations = Number(process.env.RUNS || 3);
const delay = Number(process.env.ASSET_DELAY_MS || 300);
const fixture = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp", ".wasm": "application/wasm", ".task": "application/octet-stream" };
let dist = dirs.base;
let requests = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const prefix = "/meme-mirror-live/";
  if (!url.pathname.startsWith(prefix)) return res.writeHead(404).end();
  const pathname = decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html";
  const file = resolve(dist, pathname);
  if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  const ext = extname(file);
  const isAsset = ext === ".task" || ext === ".wasm";
  if (isAsset) requests.push({ path: url.pathname, method: req.method, at: Date.now() });
  const send = () => {
    res.writeHead(200, { "content-type": mime[ext] || "application/octet-stream", "cache-control": ext === ".html" || ext === ".json" ? "no-cache" : "public, max-age=31536000, immutable" });
    if (req.method === "HEAD") res.end();
    else createReadStream(file).pipe(res);
  };
  if (isAsset) setTimeout(send, delay); else send();
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/meme-mirror-live/?debug=1&cpu=1`;
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${fixture}`, "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--mute-audio"],
});
const results = [];

async function visit(context, variant, condition, iteration) {
  const page = await context.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument(() => {
    window.__startup = { click: null, loading: null, live: null, result: null };
    document.addEventListener("click", (event) => {
      if (event.target.closest?.("#startBtn")) window.__startup.click = performance.now();
    }, true);
    new MutationObserver(() => {
      const times = window.__startup;
      if (times.click === null) return;
      const badge = document.querySelector("#cameraBadgeText")?.textContent || "";
      if (times.loading === null && badge.includes("Загвар ачаалж")) times.loading = performance.now();
      if (times.live === null && badge.includes("Камер асаалттай")) times.live = performance.now();
      if (times.result === null && document.querySelector("#resultContent .result-title")) times.result = performance.now();
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.goto(url, { waitUntil: "networkidle2", timeout: 120000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—");
  if (await page.evaluate(() => !!document.querySelector("#video")?.srcObject)) throw new Error("Camera started before click");
  requests = [];
  await page.click("#startBtn");
  await page.waitForFunction(() => window.__startup.result !== null || document.querySelector("#statusLine")?.classList.contains("is-error"), { timeout: 120000 });
  await page.waitForFunction(() => (window.__memeMirror?.metrics().inferTotal ?? 0) >= 24, { timeout: 120000, polling: 250 });
  const state = await page.evaluate(() => {
    const times = window.__startup;
    window.__benchTrack = document.querySelector("#video")?.srcObject?.getVideoTracks()[0];
    return {
      clickToResultMs: times.result - times.click,
      uiLoadPhaseMs: times.live - times.loading,
      readyToResultMs: times.result - times.live,
      title: document.querySelector("#resultContent .result-title")?.textContent,
      score: document.querySelector("#resultContent .score-value")?.textContent,
      metrics: window.__memeMirror.metrics(),
      track: window.__benchTrack?.readyState,
    };
  });
  const serverAssets = requests.slice();
  await page.click("#stopBtn");
  const cleanup = await page.evaluate(() => ({ srcObjectNull: document.querySelector("#video").srcObject === null, track: window.__benchTrack.readyState }));
  if (state.title !== "Merkel-Raute" || !/\/100/.test(state.score || "") || state.metrics.visionMode !== "worker" || state.metrics.backend !== "CPU" || state.track !== "live" || !cleanup.srcObjectNull || cleanup.track !== "ended" || !(state.clickToResultMs > 0) || !(state.uiLoadPhaseMs > 0)) {
    throw new Error(`Invalid ${variant}/${condition} result: ${JSON.stringify({ state, cleanup })}`);
  }
  const record = { variant, condition, iteration, ...state, serverAssetRequests: serverAssets.length, serverAssets, cleanup };
  results.push(record);
  console.log(JSON.stringify(record));
  // This only clears the browser's HTTP cache, not the context's Cache Storage.
  const cdp = await page.createCDPSession();
  await cdp.send("Network.clearBrowserCache");
  await cdp.detach();
  await page.close();
}

try {
  console.log(JSON.stringify({ browser: await browser.version(), url, viewport: "1280x900@1", delayMsPerAsset: delay, fixture, iterations, dirs }));
  for (let iteration = 1; iteration <= iterations; iteration++) {
    for (const variant of iteration % 2 ? ["base", "head"] : ["head", "base"]) {
      dist = dirs[variant];
      const context = await browser.createBrowserContext();
      await visit(context, variant, "cold", iteration);
      await visit(context, variant, "reopen", iteration);
      await context.close();
    }
  }
  const median = (numbers) => [...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)];
  for (const variant of ["base", "head"]) for (const condition of ["cold", "reopen"]) {
    const rows = results.filter((r) => r.variant === variant && r.condition === condition);
    console.log("SUMMARY " + JSON.stringify({ variant, condition, n: rows.length, clickToResultMs: median(rows.map((r) => r.clickToResultMs)), uiLoadPhaseMs: median(rows.map((r) => r.uiLoadPhaseMs)), readyToResultMs: median(rows.map((r) => r.readyToResultMs)), inferP95Ms: median(rows.map((r) => r.metrics.inferMs.p95)), inferFps: median(rows.map((r) => r.metrics.inferFps)), serverAssetRequests: rows.map((r) => r.serverAssetRequests) }));
  }
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
