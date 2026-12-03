#!/usr/bin/env node
/**
 * A5 browser runtime E2E for the production build under /meme-mirror-live/.
 *
 * Covers:
 * - production asset URLs/content: HTML, JS, worker, WASM, models, index, WebP
 * - vision worker inference, metrics, frame/session identity
 * - main-thread fallback when the worker cannot load; forced ?worker=0
 * - camera permission only after the button, no microphone, stop/hidden cleanup
 * - camera-switch flow with a simulated second device id (Chrome fake camera
 *   exposes one device; this is not real hardware)
 * - camera denied / not found / model/network failure states
 * - initial page does not download every preview
 * - lazy PNG export chunk + downloaded PNG signature
 * - mobile/landscape Chromium viewport emulation (not Android/iPhone hardware)
 * - network privacy: same-origin GET assets only, no frame/recording upload
 *
 * The fake camera is a still CC BY 3.0 photo made into a 640x480 Y4M. It is not
 * a human imitation trial and must not be reported as one.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.E2E_DIST || resolve(root, "dist"));
const base = process.env.TEST_BASE || "/meme-mirror-live/";
const port = Number(process.env.E2E_PORT || 4297);
const fixture = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";
const downloadDir = process.env.E2E_DOWNLOAD_DIR || "/tmp/opencode/a5-e2e-downloads";
const sample = resolve(root, "public/samples/merkel-demo.webp");
const failures = [];
const warnings = [];
const labels = [];

const check = (condition, message) => {
  if (!condition) failures.push(message);
};

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome not found; set CHROME_PATH");
  return found;
}

if (!existsSync(fixture)) {
  if (!existsSync(sample)) throw new Error(`Missing fake-camera sample: ${sample}`);
  console.log("Creating 640x480 Y4M fake-camera fixture…");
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

rmSync(downloadDir, { recursive: true, force: true });
mkdirSync(downloadDir, { recursive: true });

const server = await startPagesServer({ dist, base, port });
const pageUrl = server.url;
let browser;
const allRequests = [];
const allResponses = [];
const runtimeErrors = [];

function allowedPath(pathname) {
  return pathname.startsWith(base);
}

function attachPage(page, label) {
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(`pageerror: ${e.message}`);
  });
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/INFO:|WARNING:|TensorFlow Lite|XNNPACK|GL Driver Message|OpenGL error checking/.test(text)) return;
    if (/Failed to load resource: the server responded with a status of 404/.test(text)) {
      warnings.push(`${label}: ${text}`);
      return;
    }
    errors.push(`console: ${text}`);
  });
  return errors;
}

async function openPage({ query = "", viewport = { width: 1280, height: 900 }, init, block, label = "page" } = {}) {
  const page = await browser.newPage();
  await page.setViewport({ ...viewport, deviceScaleFactor: 1 });
  const errors = attachPage(page, label);
  if (init) await page.evaluateOnNewDocument(init);
  if (block) {
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      if (block(req)) {
        req.abort().catch(() => {});
      } else {
        req.continue().catch(() => {});
      }
    });
  }
  const client = await page.createCDPSession();
  await client.send("Network.enable");
  client.on("Network.requestWillBeSent", (e) => {
    const entry = {
      label,
      url: e.request.url,
      method: e.request.method,
      type: e.type,
      postData: e.request.postData,
    };
    allRequests.push(entry);
  });
  client.on("Network.responseReceived", (e) => {
    allResponses.push({
      label,
      url: e.response.url,
      status: e.response.status,
      mime: e.response.mimeType,
      type: e.type,
    });
  });
  client.on("Network.webSocketCreated", (e) => {
    allRequests.push({ label, url: e.url, method: "WEBSOCKET", type: "websocket" });
  });
  await page.goto(`${pageUrl}${query}`, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  return { page, errors, client };
}

async function metrics(page) {
  return page.evaluate(() => window.__memeMirror?.metrics?.() ?? null);
}

async function waitLive(page) {
  await page.waitForFunction(
    () => {
      const status = document.querySelector("#statusText")?.textContent ?? "";
      return status.includes("Камер бэлэн") || document.querySelector("#statusLine")?.classList.contains("is-error");
    },
    { timeout: 120_000 },
  );
  return page.$eval("#statusText", (el) => el.textContent);
}

async function startAndWait(page) {
  await page.click("#startBtn");
  return waitLive(page);
}

async function stopAndWait(page) {
  await page.click("#stopBtn");
  await page.waitForFunction(
    () => document.querySelector("#cameraBadgeText")?.textContent?.includes("унтарсан"),
    { timeout: 10_000 },
  );
}

async function firstResult(page, timeout = 20_000) {
  await page.waitForSelector("#resultContent .result-title", { timeout });
  return page.evaluate(() => ({
    title: document.querySelector("#resultContent .result-title")?.textContent ?? "",
    score: document.querySelector("#resultContent .score-value")?.textContent ?? "",
  }));
}

async function inspectResource(path, { hash = false } = {}) {
  const url = new URL(path, pageUrl);
  const response = await fetch(url);
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    url: url.href,
    status: response.status,
    contentType: response.headers.get("content-type") || "",
    cacheControl: response.headers.get("cache-control") || "",
    length: buffer.length,
    sha256: hash ? createHash("sha256").update(buffer).digest("hex") : null,
    buffer,
  };
}

async function waitForFile(prefix, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const files = readdirSync(downloadDir).filter((f) => f.startsWith(prefix) && !f.endsWith(".crdownload"));
    if (files.length) return resolve(downloadDir, files[0]);
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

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
  const browserClient = await browser.target().createCDPSession();
  await browserClient.send("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: downloadDir,
    eventsEnabled: true,
  });

  // -------------------------------------------------------------------------
  // 1. Default production page: worker, assets, privacy, stop cleanup.
  // -------------------------------------------------------------------------
  const auditInit = () => {
    window.__cameraAudit = { calls: [], enumerate: 0 };
    const md = navigator.mediaDevices;
    const original = md.getUserMedia.bind(md);
    md.getUserMedia = async (constraints) => {
      window.__cameraAudit.calls.push({
        constraints: JSON.parse(JSON.stringify(constraints || {})),
        at: performance.now(),
      });
      return original(constraints);
    };
    const originalEnum = md.enumerateDevices.bind(md);
    md.enumerateDevices = async () => {
      window.__cameraAudit.enumerate++;
      return originalEnum();
    };
  };
  const main = await openPage({ init: auditInit, label: "worker" });
  const page = main.page;

  const initial = await page.evaluate(() => ({
    calls: window.__cameraAudit.calls.length,
    srcObject: document.querySelector("#video")?.srcObject ?? null,
    media: performance
      .getEntriesByType("resource")
      .map((e) => new URL(e.name).pathname)
      .filter((p) => p.includes("/media/")),
  }));
  check(initial.calls === 0, `getUserMedia ran before the camera button: ${initial.calls}`);
  check(initial.srcObject === null, "video.srcObject was set before the camera button");
  check(initial.media.length <= 3, `initial page loaded ${initial.media.length} preview images (expected <=3 thumbs)`);
  check(
    !initial.media.some((p) => p.endsWith("/media/merkel-raute.webp")),
    "initial page downloaded a full preview instead of a thumb",
  );
  labels.push("initial preview requests: " + JSON.stringify(initial.media));

  const liveStatus = await startAndWait(page);
  check(liveStatus.includes("Камер бэлэн"), `camera did not become ready: ${liveStatus}`);
  const audit = await page.evaluate(() => ({
    calls: window.__cameraAudit.calls,
    srcObject: !!document.querySelector("#video")?.srcObject,
  }));
  check(audit.calls.length === 1, `expected exactly one getUserMedia call, got ${audit.calls.length}`);
  check(audit.calls[0]?.constraints?.audio === false, "getUserMedia did not request audio:false");
  check(audit.srcObject, "video.srcObject is missing after camera start");

  const result = await firstResult(page);
  check(result.title === "Merkel-Raute", `expected Merkel-Raute from fake camera, got ${result.title || "(none)"}`);
  check(/\/100/.test(result.score), `result score is missing /100: ${result.score}`);
  await new Promise((r) => setTimeout(r, 2200));

  const m = await metrics(page);
  check(m?.runtime?.mode === "worker", `default runtime mode is ${m?.runtime?.mode}, expected worker`);
  check(m?.runtime?.workerSupported === true, "workerRuntimeSupported() is false in Chrome");
  check(m?.runtime?.hasHands === true, "hand model is not available in worker mode");
  check(Number.isFinite(m?.camera?.cameraReadyMs), "cameraReadyMs metric is missing");
  check(m?.camera?.cameraReadyMs < 8000, `cameraReadyMs is too high: ${m?.camera?.cameraReadyMs}`);
  check(Number.isFinite(m?.camera?.firstReliableMatchMs), "firstReliableMatchMs metric is missing");
  check(m?.camera?.firstReliableMatchMs < 12_000, `first reliable match took too long: ${m?.camera?.firstReliableMatchMs}`);
  check(Number.isFinite(m?.perf?.inference?.p50), "p50 inference metric is missing");
  check(Number.isFinite(m?.perf?.inference?.p95), "p95 inference metric is missing");
  check(m?.perf?.inputWidth >= 360 && m?.perf?.inputWidth <= 640, `unexpected input width ${m?.perf?.inputWidth}`);
  check(m?.perf?.handEveryNth >= 2, `unexpected hand cadence ${m?.perf?.handEveryNth}`);

  const frames = m?.tracking?.recentFrames ?? [];
  check(frames.length >= 3, `only ${frames.length} tracked frames recorded`);
  check(frames.every((f) => f.sessionId === m?.tracking?.sessionId), "frame log mixes session IDs");
  check(
    frames.every((f, i) => i === 0 || f.frameSeq > frames[i - 1].frameSeq),
    "frameSeq is not strictly increasing",
  );
  check(
    frames.every((f, i) => i === 0 || f.capturedAt >= frames[i - 1].capturedAt),
    "capturedAt is not monotonic",
  );
  check(frames.every((f) => typeof f.personTrackId === "string" && f.personTrackId.startsWith("P")), "temporary personTrackId missing");

  const workerEntries = (m?.network?.entries ?? []).filter((e) => e.path.includes("vision-worker-"));
  check(workerEntries.length === 1, `expected one worker bundle, got ${workerEntries.length}`);
  const workerPath = workerEntries[0]?.path;
  const modelPaths = (m?.network?.entries ?? [])
    .map((e) => e.path)
    .filter((p) => /\/models\/.+\.task$/.test(p));
  check(modelPaths.length === 3, `expected three model files, got ${modelPaths.length}: ${modelPaths}`);
  check(new Set(modelPaths).size === 3, `duplicate model loads: ${modelPaths}`);
  const wasmPaths = (m?.network?.entries ?? []).map((e) => e.path).filter((p) => /\.wasm$/.test(p));
  check(wasmPaths.length === 1, `expected one WASM binary transfer, got ${wasmPaths.length}: ${wasmPaths}`);
  check((m?.network?.entries ?? []).every((e) => allowedPath(e.path)), "a runtime resource was loaded outside the Pages subpath");

  // Production asset/content checks, using the same server and subpath.
  const html = await inspectResource(base);
  check(html.status === 200 && html.contentType.includes("text/html"), "index.html did not return HTML");
  check(html.buffer.includes(Buffer.from('<div id="app">')), "index.html is missing the app container");
  check(html.buffer.includes(Buffer.from(base)), "index.html does not reference the production base path");

  const indexJson = await inspectResource(`${base}data/index.json`);
  check(indexJson.status === 200 && indexJson.contentType.includes("application/json"), "data/index.json is not JSON");
  const catalog = JSON.parse(indexJson.buffer.toString("utf8"));
  check(catalog.schemaVersion >= 1 && catalog.templates.length >= 1, "catalog index is empty");
  check(catalog.featureModel?.startsWith("mediapipe"), "catalog feature model is missing");

  const mainMatch = html.buffer.toString("utf8").match(/src="([^"]*\/assets\/index-[^"]+\.js)"/);
  const mainJsPath = mainMatch ? new URL(mainMatch[1], pageUrl).pathname : null;
  check(!!mainJsPath && allowedPath(mainJsPath), `main JS URL is not under ${base}`);
  if (mainJsPath) {
    const js = await inspectResource(mainJsPath);
    check(js.status === 200 && js.contentType.includes("javascript"), "main JS has the wrong content type");
    check(js.buffer.includes(Buffer.from("__memeMirror")), "main JS is missing the metrics hook");
    check(js.buffer.includes(Buffer.from("vision-worker")), "main JS does not reference the vision worker");
  }

  check(!!workerPath && allowedPath(workerPath), `worker URL is not under ${base}: ${workerPath}`);
  if (workerPath) {
    const worker = await inspectResource(workerPath);
    check(worker.status === 200 && worker.contentType.includes("javascript"), "worker has the wrong content type");
    check(worker.buffer.includes(Buffer.from("importScripts")), "worker bundle is not a classic MediaPipe worker");
    check(worker.buffer.includes(Buffer.from("OffscreenCanvas")), "worker bundle has no OffscreenCanvas path");
  }

  const wasm = await inspectResource(`${base}wasm/vision_wasm_internal.wasm`, { hash: true });
  check(wasm.status === 200 && wasm.contentType.includes("application/wasm"), "WASM has the wrong content type");
  check(wasm.buffer.subarray(0, 4).toString("hex") === "0061736d", "WASM magic is wrong");
  check(wasm.length > 10_000_000, `WASM is unexpectedly small: ${wasm.length}`);

  for (const name of ["face_landmarker.task", "pose_landmarker_lite.task", "hand_landmarker.task"]) {
    const model = await inspectResource(`${base}models/${name}`, { hash: true });
    check(model.status === 200, `${name} is not 200`);
    check(model.length > 3_000_000, `${name} is unexpectedly small: ${model.length}`);
    check(model.buffer.subarray(2, 4).toString() === "PK", `${name} is not a zip/task archive`);
  }

  const webp = await inspectResource(`${base}media/merkel-raute-thumb.webp`);
  check(webp.status === 200 && webp.contentType.includes("image/webp"), "WebP thumb has the wrong content type");
  check(webp.buffer.subarray(0, 4).toString() === "RIFF", "WebP RIFF magic is missing");
  check(webp.buffer.subarray(8, 12).toString() === "WEBP", "WebP signature is missing");

  // Stop cleanup, no auto-restart.
  await page.evaluate(() => {
    window.__streamBeforeStop = document.querySelector("#video")?.srcObject ?? null;
  });
  await stopAndWait(page);
  await new Promise((r) => setTimeout(r, 1500));
  const stopped = await page.evaluate(() => ({
    srcObject: document.querySelector("#video")?.srcObject ?? null,
    live: document.body.classList.contains("is-live"),
    calls: window.__cameraAudit.calls.length,
    tracks: (window.__streamBeforeStop?.getTracks?.() ?? []).map((t) => t.readyState),
  }));
  check(stopped.srcObject === null, "video.srcObject was not cleared after stop");
  check(stopped.live === false, "body still has is-live after stop");
  check(stopped.tracks.every((s) => s === "ended"), `camera tracks are not ended: ${stopped.tracks}`);
  check(stopped.calls === 1, `camera restarted automatically after stop (${stopped.calls} getUserMedia calls)`);

  // Visibility-hidden cleanup.
  await startAndWait(page);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(() => document.querySelector("#video")?.srcObject == null, { timeout: 10_000 });
  const hidden = await page.evaluate(() => ({
    srcObject: document.querySelector("#video")?.srcObject ?? null,
    calls: window.__cameraAudit.calls.length,
    status: document.querySelector("#statusText")?.textContent ?? "",
  }));
  check(hidden.srcObject === null, "tab-hidden did not clear video.srcObject");
  check(hidden.calls === 2, `hidden tab started another camera stream (${hidden.calls})`);
  check(hidden.status.includes("Таб"), `hidden-tab status is unclear: ${hidden.status}`);

  // -------------------------------------------------------------------------
  // 2. Lazy PNG export chunk and downloaded PNG.
  // -------------------------------------------------------------------------
  await page.click("#mimicTab");
  await page.waitForSelector("#mimicStart", { timeout: 10_000 });
  await page.click("#mimicDemo");
  await page.waitForSelector("#demoDialog[open]", { timeout: 10_000 });
  await page.click('[data-shot="merkel-demo"]');
  await page.waitForSelector(".mimic-result", { timeout: 120_000 });
  const mimicScore = await page.$eval("#resultContent .score-value", (el) => el.textContent);
  check(/\/100/.test(mimicScore || ""), `mimic demo score missing: ${mimicScore}`);
  await page.click("#mimicExport");
  const pngPath = await waitForFile("meme-mirror-", 15_000);
  check(!!pngPath, "PNG download did not start");
  if (pngPath) {
    const png = readFileSync(pngPath);
    check(png.length > 10_000, `downloaded PNG is too small: ${png.length}`);
    check(png.subarray(0, 4).toString("hex") === "89504e47", "downloaded file is not a PNG");
    labels.push(`export PNG: ${pngPath} (${png.length} bytes)`);
    const exportRequests = allRequests.filter(
      (r) => r.label === "worker" && /\/assets\/png-export-.*\.js$/.test(new URL(r.url).pathname),
    );
    check(exportRequests.length === 1, `expected one lazy export chunk request, got ${exportRequests.length}`);
    if (exportRequests.length) {
      const exportPath = new URL(exportRequests[0].url).pathname;
      check(allowedPath(exportPath), `export chunk URL is outside ${base}: ${exportPath}`);
      const chunk = await inspectResource(exportPath);
      check(chunk.status === 200 && chunk.contentType.includes("javascript"), "export chunk is not JS");
      check(chunk.buffer.includes(Buffer.from("createMimicPng")), "export chunk content is wrong");
    }
  }
  await page.close();

  // -------------------------------------------------------------------------
  // 3. Camera switch with a simulated second device id.
  // -------------------------------------------------------------------------
  const switchInit = () => {
    window.__switchAudit = { calls: [], oldStream: null };
    const md = navigator.mediaDevices;
    const originalEnum = md.enumerateDevices.bind(md);
    md.enumerateDevices = async () => {
      const real = await originalEnum();
      const first = real.find((d) => d.kind === "videoinput") ?? {
        deviceId: "fake-first",
        groupId: "fake",
        kind: "videoinput",
        label: "Fake camera 1",
      };
      return [
        first,
        {
          deviceId: "fake-second",
          groupId: first.groupId || "fake",
          kind: "videoinput",
          label: "Fake camera 2 (simulated id)",
        },
      ];
    };
    const original = md.getUserMedia.bind(md);
    md.getUserMedia = async (constraints) => {
      window.__switchAudit.calls.push(JSON.parse(JSON.stringify(constraints || {})));
      const copy = JSON.parse(JSON.stringify(constraints || {}));
      if (copy.video && typeof copy.video === "object") delete copy.video.deviceId;
      return original(copy);
    };
  };
  const switched = await openPage({ init: switchInit, label: "switch" });
  await startAndWait(switched.page);
  const selectVisible = await switched.page.evaluate(() => {
    const select = document.querySelector("#cameraSelect");
    return {
      hidden: select?.hidden ?? true,
      options: [...(select?.options ?? [])].map((o) => o.value),
    };
  });
  check(!selectVisible.hidden && selectVisible.options.length >= 2, "simulated second camera is not visible in the selector");
  if (!selectVisible.hidden && selectVisible.options.length >= 2) {
    const beforeSwitch = await metrics(switched.page);
    const sessionBefore = beforeSwitch?.sessionId ?? 0;
    const readyBefore = beforeSwitch?.camera?.readyAt ?? 0;
    await switched.page.evaluate(() => {
      window.__switchAudit.oldStream = document.querySelector("#video")?.srcObject ?? null;
    });
    await switched.page.select("#cameraSelect", "fake-second");
    await switched.page.waitForFunction(
      (before, readyAtBefore) => {
        const status = document.querySelector("#statusText")?.textContent ?? "";
        const m = window.__memeMirror?.metrics?.();
        return (
          status.includes("Камер бэлэн") &&
          (m?.sessionId ?? 0) > before &&
          (m?.camera?.readyAt ?? 0) > readyAtBefore
        );
      },
      { timeout: 120_000 },
      sessionBefore,
      readyBefore,
    );
    const afterSwitch = await switched.page.evaluate(() => ({
      calls: window.__switchAudit.calls,
      oldTracks: (window.__switchAudit.oldStream?.getTracks?.() ?? []).map((t) => t.readyState),
      srcObject: !!document.querySelector("#video")?.srcObject,
      sessionId: window.__memeMirror?.metrics?.()?.sessionId,
    }));
    check(afterSwitch.calls.length === 2, `camera switch did not request a second stream (${afterSwitch.calls.length})`);
    check(
      afterSwitch.calls[1]?.video?.deviceId?.exact === "fake-second",
      `camera switch did not request the selected device: ${JSON.stringify(afterSwitch.calls[1])}`,
    );
    check(afterSwitch.oldTracks.every((s) => s === "ended"), "old camera tracks were not stopped on switch");
    check(afterSwitch.srcObject, "new camera stream is missing after switch");
    check(afterSwitch.sessionId > sessionBefore, `session ID did not advance after switch: ${afterSwitch.sessionId}`);
    warnings.push("Camera switch used a simulated second device id via mock enumerateDevices; no real second camera exists in this environment.");
  }
  await stopAndWait(switched.page);
  await switched.page.close();

  // -------------------------------------------------------------------------
  // 4. Worker blocked -> automatic main-thread fallback.
  // -------------------------------------------------------------------------
  const fallback = await openPage({
    label: "fallback",
    block: (req) => req.url().includes("vision-worker-"),
  });
  await startAndWait(fallback.page);
  await new Promise((r) => setTimeout(r, 2500));
  const fallbackMetrics = await metrics(fallback.page);
  check(fallbackMetrics?.runtime?.mode === "main-thread", `blocked worker did not fall back: ${fallbackMetrics?.runtime?.mode}`);
  check(
    fallbackMetrics?.runtime?.warnings?.some((w) => w.includes("Worker")),
    "fallback warning is missing",
  );
  const fallbackResult = await firstResult(fallback.page);
  check(fallbackResult.title === "Merkel-Raute", `main-thread fallback did not match: ${fallbackResult.title || "(none)"}`);
  await stopAndWait(fallback.page);
  await fallback.page.close();

  // Forced main-thread switch for adapter/regression checks.
  const forced = await openPage({ label: "forced-main", query: "?worker=0" });
  await startAndWait(forced.page);
  const forcedMetrics = await metrics(forced.page);
  check(forcedMetrics?.runtime?.mode === "main-thread", "?worker=0 did not force main-thread inference");
  await stopAndWait(forced.page);
  await forced.page.close();

  // -------------------------------------------------------------------------
  // 5. Camera denied / not found -> clear state, demo still opens.
  // -------------------------------------------------------------------------
  const denied = await openPage({
    label: "denied",
    init: () => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException("Permission denied", "NotAllowedError");
      };
    },
  });
  await denied.page.click("#startBtn");
  await denied.page.waitForFunction(() => document.querySelector("#statusLine")?.classList.contains("is-error"), {
    timeout: 20_000,
  });
  const deniedStatus = await denied.page.$eval("#statusText", (el) => el.textContent);
  check(deniedStatus.includes("зөвшөөрөл"), `permission-denied message is unclear: ${deniedStatus}`);
  check(
    (await denied.page.evaluate(() => document.querySelector("#video")?.srcObject ?? null)) === null,
    "denied camera left a stream attached",
  );
  await denied.page.click("#demoBtn");
  await denied.page.waitForSelector("#demoDialog[open]", { timeout: 10_000 });
  await denied.page.keyboard.press("Escape");
  await denied.page.close();

  const notFound = await openPage({
    label: "not-found",
    init: () => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException("No camera", "NotFoundError");
      };
    },
  });
  await notFound.page.click("#startBtn");
  await notFound.page.waitForFunction(() => document.querySelector("#statusLine")?.classList.contains("is-error"), {
    timeout: 20_000,
  });
  const notFoundStatus = await notFound.page.$eval("#statusText", (el) => el.textContent);
  check(notFoundStatus.includes("Камер олдсонгүй"), `camera-not-found message is unclear: ${notFoundStatus}`);
  await notFound.page.close();

  // -------------------------------------------------------------------------
  // 6. Model/WASM fetch failure -> clear error, no spinner, stream cleaned.
  // -------------------------------------------------------------------------
  const broken = await openPage({
    label: "network-failure",
    block: (req) => /\.task($|\?)/.test(req.url()) || /vision_wasm_.*\.wasm($|\?)/.test(req.url()),
  });
  await broken.page.click("#startBtn");
  await broken.page.waitForFunction(() => document.querySelector("#statusLine")?.classList.contains("is-error"), {
    timeout: 120_000,
  });
  const brokenStatus = await broken.page.$eval("#statusText", (el) => el.textContent);
  check(
    brokenStatus.includes("ачаалагдсангүй") || brokenStatus.includes("Загвар") || brokenStatus.includes("загвар"),
    `model-failure message is unclear: ${brokenStatus}`,
  );
  check(
    !(await broken.page.evaluate(() => !!document.querySelector("#statusLine .status-spinner"))),
    "model failure left a loading spinner",
  );
  check(
    (await broken.page.evaluate(() => document.querySelector("#video")?.srcObject ?? null)) === null,
    "model failure left the camera stream attached",
  );
  await broken.page.close();

  // -------------------------------------------------------------------------
  // 7. Mobile / landscape Chromium viewport emulation (not real hardware).
  // -------------------------------------------------------------------------
  const mobile = await openPage({ viewport: { width: 390, height: 844 }, label: "mobile-emulation" });
  await mobile.page.evaluate(() => window.scrollTo(0, 0));
  await startAndWait(mobile.page);
  const mobileLayout = await mobile.page.evaluate(() => {
    const camera = document.querySelector("#cameraFrame")?.getBoundingClientRect();
    const meme = document.querySelector(".meme-card")?.getBoundingClientRect();
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      cameraTop: camera?.top,
      memeTop: meme?.top,
      cameraHeight: camera?.height,
    };
  });
  check(mobileLayout.scrollWidth <= mobileLayout.innerWidth + 2, `mobile horizontal overflow: ${mobileLayout.scrollWidth}`);
  check((mobileLayout.cameraTop ?? 9999) < 844, "mobile camera is not visible");
  check((mobileLayout.memeTop ?? 9999) < 844, "mobile meme panel is not visible");
  labels.push("mobile viewport 390x844 Chromium emulation: " + JSON.stringify(mobileLayout));
  await stopAndWait(mobile.page);
  await mobile.page.setViewport({ width: 844, height: 390, deviceScaleFactor: 1 });
  await mobile.page.evaluate(() => window.scrollTo(0, 0));
  await startAndWait(mobile.page);
  await mobile.page.evaluate(() => window.scrollTo(0, 0));
  const landscapeLayout = await mobile.page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    cameraTop: document.querySelector("#cameraFrame")?.getBoundingClientRect().top,
  }));
  check(landscapeLayout.scrollWidth <= landscapeLayout.innerWidth + 2, `landscape horizontal overflow: ${landscapeLayout.scrollWidth}`);
  check((landscapeLayout.cameraTop ?? 9999) < 390, "landscape camera is not visible");
  labels.push("landscape viewport 844x390 Chromium emulation: " + JSON.stringify(landscapeLayout));
  await stopAndWait(mobile.page);
  await mobile.page.close();
  warnings.push("Mobile tests are Chromium viewport emulation only. No Android Chrome or iPhone Safari hardware was available.");

  // -------------------------------------------------------------------------
  // 8. Network privacy audit and runtime error summary.
  // -------------------------------------------------------------------------
  const httpRequests = allRequests.filter((r) => /^https?:/.test(r.url));
  const origin = new URL(pageUrl).origin;
  check(httpRequests.every((r) => r.method === "GET"), `non-GET network request: ${httpRequests.filter((r) => r.method !== "GET").map((r) => r.method + " " + r.url).slice(0, 5)}`);
  check(httpRequests.every((r) => new URL(r.url).origin === origin), `cross-origin request: ${httpRequests.filter((r) => new URL(r.url).origin !== origin).map((r) => r.url).slice(0, 5)}`);
  check(httpRequests.every((r) => allowedPath(new URL(r.url).pathname)), `request outside ${base}: ${httpRequests.filter((r) => !allowedPath(new URL(r.url).pathname)).map((r) => r.url).slice(0, 5)}`);
  check(httpRequests.every((r) => !r.postData), `request body/upload detected: ${httpRequests.filter((r) => r.postData).map((r) => r.url).slice(0, 5)}`);
  check(!allRequests.some((r) => r.type === "websocket"), "WebSocket connection detected");
  labels.push(`network requests: ${httpRequests.length} GET, 0 POST, 0 WebSocket`);

  check(main.errors.length === 0, `default page runtime errors: ${main.errors.slice(0, 5).join(" | ")}`);
  check(forced.errors.length === 0, `forced main-thread runtime errors: ${forced.errors.slice(0, 5).join(" | ")}`);
  check(mobile.errors.length === 0, `mobile emulation runtime errors: ${mobile.errors.slice(0, 5).join(" | ")}`);

  console.log(
    JSON.stringify(
      {
        failures,
        warnings,
        labels,
        requestCount: httpRequests.length,
        responseCount: allResponses.length,
      },
      null,
      2,
    ),
  );
} catch (e) {
  failures.push(`uncaught: ${e.stack || e.message}`);
  console.error(e);
} finally {
  await browser?.close();
  await server.close();
  rmSync(downloadDir, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`RUNTIME E2E FAIL (${failures.length})`);
  for (const f of failures) console.error("  ✗", f);
  process.exit(1);
}
console.log(`Runtime E2E OK. Warnings: ${warnings.length ? warnings.join(" | ") : "none"}`);
