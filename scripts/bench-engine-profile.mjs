#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, cpus, loadavg, platform, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "./pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: {
  out: { type: "string" },
  dist: { type: "string", default: join(root, "dist") },
  fixture: { type: "string" },
  warmup: { type: "string", default: "25" },
  frames: { type: "string", default: "100" },
  case: { type: "string", multiple: true },
  gpu: { type: "boolean", default: false },
} });

const warmup = Number(values.warmup);
const frames = Number(values.frames);
if (!Number.isInteger(warmup) || warmup < 0 || !Number.isInteger(frames) || frames < 2 || frames > 200) {
  throw new Error("Use a nonnegative integer --warmup and --frames between 2 and 200.");
}

const chrome = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(
  (path) => path && existsSync(path),
);
if (!chrome) throw new Error("Set CHROME_PATH to a Chrome or Chromium binary.");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const cpuTicks = () => cpus().map((cpu) => cpu.times).reduce((total, times) => {
  total.idle += times.idle;
  total.all += Object.values(times).reduce((sum, value) => sum + value, 0);
  return total;
}, { idle: 0, all: 0 });
const machineLoad = () => ({ loadavg: loadavg(), cpuTicks: cpuTicks() });

function summarize(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  return n ? { n, mean: sorted.reduce((a, b) => a + b, 0) / n, p95: sorted[Math.ceil(n * 0.95) - 1] } : null;
}

function stageSummary(rows) {
  return {
    ...Object.fromEntries([
      "captureMs", "bitmapMs", "transferMs", "returnMs", "inferenceMs", "featureMs", "searchMs", "renderMs",
    ].map((stage) => [stage, summarize(rows.map((row) => row[stage]))])),
    faceMs: summarize(rows.filter((row) => row.faceRan).map((row) => row.faceMs)),
    poseMs: summarize(rows.filter((row) => row.poseRan).map((row) => row.poseMs)),
    handMs: summarize(rows.filter((row) => row.handsRan && !row.combined).map((row) => row.handMs)),
  };
}

async function profileCase(browser, url, query) {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const before = machineLoad();
  try {
    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
    const params = new URLSearchParams(query);
    params.set("profile", "1");
    if (!values.gpu) params.set("cpu", "1");
    await page.goto(`${url}?${params}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.waitForFunction(() => {
      const count = document.querySelector("#heroCount")?.textContent;
      return count && count !== "—";
    }, { timeout: 30_000, polling: 200 });
    await page.click("#startBtn");
    await page.waitForFunction((target) => {
      const metrics = window.__memeMirror?.metrics();
      return metrics?.inferTotal >= target || document.querySelector("#statusLine")?.classList.contains("is-error");
    }, { timeout: 90_000, polling: 200 }, warmup + frames);
    const sample = await page.evaluate(({ warmup, frames }) => {
      const metrics = window.__memeMirror.metrics();
      return {
        rows: (metrics.frameProfile ?? []).filter((row) => row.frameSeq > warmup).slice(0, frames),
        delegate: metrics.backend,
        mode: metrics.visionMode,
        pipeline: metrics.modelPipeline,
        previewFps: metrics.previewFps,
        inputWidth: metrics.inputWidth,
        status: document.querySelector("#statusLine")?.textContent,
      };
    }, { warmup, frames });
    const { rows } = sample;
    const enoughRows = rows.length === frames && rows[0].frameSeq === warmup + 1 && rows.at(-1).frameSeq === warmup + frames;
    let error;
    if (!enoughRows) error = `Expected ${frames} consecutive profiled frames after warmup, got ${rows.length}. ${sample.status ?? ""}`;
    else if (params.get("landmarks") === "holistic" && sample.pipeline !== "holistic") error = "Holistic worker did not start. Build with a local public/models/holistic_landmarker.task model asset.";
    const span = enoughRows ? rows.at(-1).capturedAt - rows[0].capturedAt : 0;
    return {
      query: params.toString(),
      ...sample,
      machineLoad: { before, after: machineLoad() },
      pageErrors,
      error,
      inferenceFps: span > 0 ? (rows.length - 1) * 1000 / span : null,
      stagesMs: stageSummary(rows),
    };
  } catch (error) {
    return { query, error: error.message, pageErrors, machineLoad: { before, after: machineLoad() } };
  } finally {
    await page.close();
  }
}

const cases = values.case ?? ["engine=v1", "engine=v2", "engine=v2&width=256", "engine=v2&width=320", "engine=v2&width=384"];
const dist = resolve(values.dist);
const temporary = mkdtempSync(join(tmpdir(), "meme-mirror-profile-"));
const stagedFiles = ["index.html", ...readdirSync(join(dist, "assets"))
  .filter((filename) => filename.endsWith(".js"))
  .map((filename) => join("assets", filename))];
const report = {
  startedAt: new Date().toISOString(),
  chrome,
  headless: true,
  delegateRequested: values.gpu ? "automatic hardware GPU probe" : "CPU with SwiftShader browser GL",
  machine: { platform: platform(), kernel: release(), cpu: cpus()[0]?.model, availableParallelism: availableParallelism() },
  fixture: null,
  build: Object.fromEntries(stagedFiles.map((file) => [file, sha256(readFileSync(join(dist, file)))])),
  warmupFrames: warmup,
  sampleFrames: frames,
  runs: [],
};
let browser;
let server;
try {
  const suppliedFixture = values.fixture ?? process.env.FAKE_VIDEO;
  const fixture = suppliedFixture ? resolve(suppliedFixture) : join(temporary, "merkel-30fps.y4m");
  if (!suppliedFixture) {
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-loop", "1", "-i", join(root, "public/samples/merkel-demo.webp"),
      "-t", "10", "-vf", "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2",
      "-r", "30", "-pix_fmt", "yuv420p", fixture,
    ]);
  }
  report.fixture = { name: suppliedFixture ?? "merkel-30fps.y4m", sha256: sha256(readFileSync(fixture)) };
  server = await startPagesServer({ dist, port: 0 });
  browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: [
      "--no-sandbox", "--disable-dev-shm-usage", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
      `--use-file-for-fake-video-capture=${fixture}`,
      ...(values.gpu ? [] : ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"]),
    ],
  });
  report.browser = await browser.version();
  const browserConnection = await browser.target().createCDPSession();
  try {
    const { gpu } = await browserConnection.send("SystemInfo.getInfo");
    report.browserGraphics = { devices: gpu.devices, featureStatus: gpu.featureStatus };
  } finally {
    await browserConnection.detach();
  }
  for (const query of cases) report.runs.push(await profileCase(browser, server.url, query));
  if (report.runs.some((run) => run.error || run.pageErrors?.length)) process.exitCode = 1;
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  await browser?.close();
  await server?.close();
  rmSync(temporary, { recursive: true, force: true });
  report.finishedAt = new Date().toISOString();
  const output = `${JSON.stringify(report, null, 2)}\n`;
  if (values.out) writeFileSync(values.out, output);
  else process.stdout.write(output);
}
