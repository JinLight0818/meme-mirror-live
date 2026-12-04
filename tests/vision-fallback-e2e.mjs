#!/usr/bin/env node
// Exercise the production camera path with a failed hand model in both runtimes.
import http from "node:http";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const upstream = await startPagesServer({ dist: resolve("dist"), port: 0 });
let assetRequests = [];
const proxy = http.createServer((req, res) => {
  if (/\.(task|wasm)(\?|$)/.test(req.url || "")) assetRequests.push(req.url);
  if (req.url?.includes("hand_landmarker.task")) {
    res.writeHead(503).end("hand model unavailable");
    return;
  }
  const target = new URL(req.url, upstream.url);
  const request = http.request(target, { method: req.method, headers: req.headers }, (response) => {
    res.writeHead(response.statusCode ?? 500, response.headers);
    response.pipe(res);
  });
  request.on("error", (error) => res.writeHead(502).end(error.message));
  req.pipe(request);
});
await new Promise((done) => proxy.listen(0, "127.0.0.1", done));
const port = proxy.address().port;
const fixture = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${fixture}`, "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});

try {
  for (const [query, expectedMode] of [["?debug=1&cpu=1", "worker"], ["?debug=1&cpu=1&worker=0", "main-thread"]]) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument((blockCache) => {
      if (blockCache) Object.defineProperty(window, "caches", { value: { open: () => Promise.reject(new Error("storage denied")) } });
      window.__cameraRequests = 0;
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (constraints) => {
        window.__cameraRequests++;
        if (constraints.video?.deviceId?.exact === "test-second-camera") constraints.video = true;
        return original(constraints);
      };
      const enumerate = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      navigator.mediaDevices.enumerateDevices = async () => [
        ...await enumerate(), { kind: "videoinput", deviceId: "test-second-camera", label: "Test camera 2" },
      ];
    }, expectedMode === "main-thread");
    await page.goto(`http://127.0.0.1:${port}/meme-mirror-live/${query}`, { waitUntil: "networkidle2" });
    await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—");
    if (await page.evaluate(() => window.__cameraRequests) !== 0) throw new Error("Camera started before user action");
    assetRequests = [];
    await page.click("#startBtn");
    await page.waitForFunction(() => document.querySelector("#resultContent .result-title") || document.querySelector("#statusLine")?.classList.contains("is-error"), { timeout: 120000 });
    const state = await page.evaluate(() => ({
      metrics: window.__memeMirror.metrics(),
      title: document.querySelector("#resultContent .result-title")?.textContent,
      score: document.querySelector("#resultContent .score-value")?.textContent,
      debug: document.querySelector("#debugPanel")?.textContent,
      track: document.querySelector("#video")?.srcObject?.getVideoTracks()[0]?.readyState,
    }));
    if (state.metrics.visionMode !== expectedMode || state.metrics.backend !== "CPU" || state.metrics.handsModel !== false || !state.title || !/\/100/.test(state.score || "") || state.track !== "live") {
      throw new Error(`Invalid ${expectedMode} hand-failure result: ${JSON.stringify(state)}`);
    }
    if (expectedMode === "main-thread" && assetRequests.length !== 4) throw new Error(`Blocked Cache Storage did not use network: ${assetRequests}`);
    if (!["backend=CPU", "inferFPS=", "interval=", "inferP95=", "load=", "firstMatch="].every((key) => state.debug.includes(key))) {
      throw new Error(`Missing debug metrics: ${state.debug}`);
    }
    await page.evaluate(() => { window.__track = document.querySelector("#video").srcObject.getVideoTracks()[0]; });
    await page.click("#stopBtn");
    const cleanup = await page.evaluate(() => ({ src: document.querySelector("#video").srcObject, track: window.__track.readyState }));
    if (cleanup.src !== null || cleanup.track !== "ended") throw new Error(`Camera cleanup failed: ${JSON.stringify(cleanup)}`);
    if (expectedMode === "worker") {
      await page.click("#startBtn");
      await page.waitForFunction(() => window.__memeMirror.metrics().cameraState === "live", { timeout: 30000 });
      await page.evaluate(() => { window.__oldTrack = document.querySelector("#video").srcObject.getVideoTracks()[0]; });
      await page.select("#cameraSelect", "test-second-camera");
      await page.waitForFunction(() => window.__oldTrack.readyState === "ended" && window.__memeMirror.metrics().cameraState === "live" && document.querySelector("#video").srcObject?.getVideoTracks()[0]?.readyState === "live", { timeout: 30000 });
      await page.evaluate(() => {
        window.__newTrack = document.querySelector("#video").srcObject.getVideoTracks()[0];
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const hiddenCleanup = await page.evaluate(() => ({ src: document.querySelector("#video").srcObject, track: window.__newTrack.readyState }));
      if (hiddenCleanup.src !== null || hiddenCleanup.track !== "ended") throw new Error(`Hidden tab cleanup failed: ${JSON.stringify(hiddenCleanup)}`);
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await new Promise((done) => setTimeout(done, 300));
      if (await page.evaluate(() => document.querySelector("#video").srcObject !== null)) throw new Error("Camera restarted on tab visibility");
      console.log("Camera switch and hidden-tab cleanup OK (simulated second fake camera)");
    }
    console.log(JSON.stringify({ mode: expectedMode, title: state.title, score: state.score, backend: state.metrics.backend, hand: state.metrics.handsModel, cacheBlocked: expectedMode === "main-thread", cleanup }));
    await context.close();
  }
  console.log("Hand-failure and CPU fallback E2E OK");
} finally {
  await browser.close();
  await new Promise((done) => proxy.close(done));
  await upstream.close();
}
