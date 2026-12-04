#!/usr/bin/env node
/**
 * Hand-cadence A/B on the production vision worker, without the app UI.
 * Both arms read the same Chrome fake-camera feed at 640x480 (no resize) and
 * use the worker build and options the app uses (maxPeople 2).
 *   A "every-1": hands on every frame.   B "every-2": hands on every second frame.
 * Blocks alternate A and B so drift (thermal, other load) hits both arms alike.
 * Times are the worker's own inferenceMs. Headless Chrome, software GL: this is
 * not a phone or a GPU measurement.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { cpus, release } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "./pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BLOCKS = Number(process.env.BENCH_BLOCKS || 8);
const BLOCK_FRAMES = Number(process.env.BENCH_BLOCK_FRAMES || 20);
const WARMUP_FRAMES = 10;
const fixture = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";

if (!existsSync(fixture)) {
  execFileSync("ffmpeg", ["-y","-loop","1","-i",resolve(root,"public/samples/merkel-demo.webp"),"-t","12","-vf","scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2","-r","15","-pix_fmt","yuv420p",fixture], { stdio: "inherit" });
}
const workerFile = readdirSync(resolve(root, "dist/assets")).find((f) => /^vision-worker-.*\.js$/.test(f));
if (!workerFile) throw new Error("No production worker in dist/. Run npm run build first.");

function quantile(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
}
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  return { n: values.length, mean: +mean.toFixed(2), p50: +quantile(sorted, 0.5).toFixed(2), p95: +quantile(sorted, 0.95).toFixed(2) };
}

const server = await startPagesServer({ dist: resolve(root, "dist"), port: Number(process.env.BENCH_PORT || 4251) });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox","--disable-dev-shm-usage","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream",`--use-file-for-fake-video-capture=${fixture}`,"--use-gl=swiftshader","--enable-unsafe-swiftshader"],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  await page.goto(server.url, { waitUntil: "networkidle2", timeout: 120000 });

  const run = await page.evaluate(async ({ workerUrl, base, blocks, blockFrames, warmup }) => {
    const worker = new Worker(workerUrl, { name: "bench-vision" });
    const listeners = [];
    worker.onmessage = (event) => listeners.slice().forEach((l) => l(event.data));
    const next = (match, timeoutMs, expectId) =>
      new Promise((resolve, reject) => {
        let listener;
        const finish = () => {
          clearTimeout(timer);
          listeners.splice(listeners.indexOf(listener), 1);
        };
        const timer = setTimeout(() => {
          finish();
          reject(new Error("worker timeout"));
        }, timeoutMs);
        listener = (msg) => {
          if (msg.type === "error" && (msg.id === undefined || msg.id === expectId)) {
            finish();
            reject(new Error(`worker error: ${msg.message}`));
          } else if (match(msg)) {
            finish();
            resolve(msg);
          }
        };
        listeners.push(listener);
      });

    worker.postMessage({ type: "init", base, options: { maxPeople: 2, useGpu: true, handMaxAgeMs: 1200 } });
    const ready = await next((m) => m.type === "ready", 240000);
    worker.postMessage({ type: "reset", sessionId: 1 });

    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: false });
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    while (video.readyState < 2) await new Promise((r) => setTimeout(r, 50));

    const samples = [];
    let frameSeq = 0;
    for (let block = 0; block < blocks; block++) {
      for (const arm of ["A", "B"]) {
        for (let i = 0; i < blockFrames; i++) {
          frameSeq++;
          const bitmap = await createImageBitmap(video);
          const runHands = arm === "A" ? true : frameSeq % 2 === 1;
          const started = performance.now();
          worker.postMessage(
            { type: "frame", id: frameSeq, sessionId: 1, frameSeq, capturedAt: performance.now(), bitmap, width: bitmap.width, height: bitmap.height, runHands },
            [bitmap],
          );
          const reply = await next((m) => m.type === "result" && m.id === frameSeq, 60000, frameSeq);
          samples.push({
            arm,
            block,
            frameSeq,
            warm: frameSeq <= warmup,
            runHands,
            handsRan: reply.handsRan,
            inferenceMs: reply.inferenceMs,
            wallMs: performance.now() - started,
          });
        }
      }
    }
    stream.getTracks().forEach((t) => t.stop());
    worker.terminate();
    return { delegate: ready.delegate, hand: ready.hand, samples, input: { width: 640, height: 480 } };
  }, { workerUrl: `${server.url}assets/${workerFile}`, base: "/meme-mirror-live/", blocks: BLOCKS, blockFrames: BLOCK_FRAMES, warmup: WARMUP_FRAMES });

  const measured = run.samples.filter((s) => !s.warm);
  const A = measured.filter((s) => s.arm === "A");
  const B = measured.filter((s) => s.arm === "B");
  const Bhand = B.filter((s) => s.runHands);
  const Bskip = B.filter((s) => !s.runHands);
  const aMean = stats(A.map((s) => s.inferenceMs)).mean;
  const bMean = stats(B.map((s) => s.inferenceMs)).mean;

  const report = {
    environment: {
      browser: await browser.version(),
      os: `Linux ${release()}`,
      cpu: cpus()[0]?.model ?? "unknown",
      headless: true,
      glBackend: `swiftshader; worker delegate=${run.delegate}`,
      camera: "Chrome fake device (640x480 y4m, still image)",
      input: "640x480, no resize",
    },
    blocks: BLOCKS,
    blockFrames: BLOCK_FRAMES,
    warmupDiscarded: WARMUP_FRAMES,
    handsReadyInWorker: run.hand,
    A_every1: { ...stats(A.map((s) => s.inferenceMs)), handsRanOn: `${A.filter((s) => s.handsRan).length}/${A.length}`, fps: +(1000 / aMean).toFixed(2) },
    B_every2: {
      overall: { ...stats(B.map((s) => s.inferenceMs)), fps: +(1000 / bMean).toFixed(2) },
      handFrames: { ...stats(Bhand.map((s) => s.inferenceMs)), handsRanOn: `${Bhand.filter((s) => s.handsRan).length}/${Bhand.length}` },
      skipFrames: stats(Bskip.map((s) => s.inferenceMs)),
    },
    savingVsEvery1: `${(((aMean - bMean) / aMean) * 100).toFixed(1)}% less mean inferenceMs`,
    wallMs: { A: stats(A.map((s) => s.wallMs)), B: stats(B.map((s) => s.wallMs)) },
  };
  console.log("HAND_CADENCE_BENCH " + JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await server.close();
}
