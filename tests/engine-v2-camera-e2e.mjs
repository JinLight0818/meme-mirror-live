import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import puppeteer from "puppeteer-core";
import { loadSample, machine } from "../scripts/lib/engine-benchmark.mjs";
import { startPagesServer } from "../scripts/pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values: args } = parseArgs({ options: { neutral: { type: "string" }, out: { type: "string" } } });
const chrome = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => path && existsSync(path));
if (!chrome) throw new Error("Set CHROME_PATH to Chrome or Chromium");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sources = [{ id: "merkel", path: join(root, "public/samples/merkel-demo.webp") }];
if (args.neutral) {
  const manifest = JSON.parse(readFileSync(args.neutral, "utf8"));
  if (!Array.isArray(manifest.frames) || manifest.frames.length !== 5 ||
      manifest.frames.some((frame) => typeof frame !== "string" || !frame)) {
    throw new Error("The neutral manifest needs exactly five image paths in frames");
  }
  for (const [i, frame] of manifest.frames.entries()) {
    sources.push({ id: `neutral-${i + 1}`, path: resolve(dirname(args.neutral), frame) });
  }
}
for (const source of sources) source.sha256 = sha256(readFileSync(source.path));
if (new Set(sources.map((source) => source.sha256)).size !== sources.length) throw new Error("Fixtures must be distinct");

const dist = join(root, "dist");
const server = await startPagesServer({ dist, port: 0 });
const temp = mkdtempSync(join(tmpdir(), "meme-mirror-engine-v2-"));
const report = {
  machine: machine(),
  graphics: "headless Chrome with SwiftShader and forced CPU delegate",
  entrySha256: sha256(readFileSync(join(dist, "index.html"))),
  cases: [],
  failures: [],
};

async function run(source) {
  const movie = join(temp, `${source.id}.y4m`);
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-loop", "1", "-i", source.path, "-t", "12",
    "-vf", "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2",
    "-r", "15", "-pix_fmt", "yuv420p", movie,
  ]);
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: [
    "--no-sandbox", "--disable-dev-shm-usage", "--use-gl=swiftshader", "--enable-unsafe-swiftshader",
    "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${movie}`,
  ] });
  try {
    report.browser = await browser.version();
    for (const engine of ["v1", "v2"]) {
      const before = loadSample();
      const page = await browser.newPage();
      const errors = [];
      const requestsWithBody = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (request) => {
        if (request.hasPostData()) requestsWithBody.push(request.method());
      });
      try {
        await page.goto(`${server.url}?engine=${engine}&cpu=1`, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => (window.__memeMirror?.metrics()?.cameraReady ?? 0) > 0);
        await page.click("#startBtn");
        await page.waitForFunction(() => (window.__memeMirror?.metrics().inferTotal ?? 0) >= 30, { timeout: 120_000, polling: 150 });
        const metrics = await page.evaluate(() => {
          const m = window.__memeMirror.metrics();
          return {
            engine: m.engine, delegate: m.backend, mode: m.visionMode, inferTotal: m.inferTotal,
            vectorCatalogReady: m.vectorCatalogReady, communitySearchable: m.communitySearchable,
            top3: m.latestRanking.map(({ id, rank }) => ({ id, rank })), resultId: m.resultId,
          };
        });
        report.cases.push({ id: source.id, fixtureSha256: source.sha256, before, after: loadSample(), ...metrics, errors });
        if (errors.length || requestsWithBody.length) report.failures.push(`${engine}/${source.id} had errors or requests carrying a body`);
        if (metrics.delegate !== "CPU" || metrics.mode !== "worker") report.failures.push(`${engine}/${source.id} did not use CPU worker`);
        if (engine === "v2" && !metrics.vectorCatalogReady) report.failures.push("v2 vectors were unavailable");
        if (engine === "v2" && source.id === "merkel" && !metrics.top3.some((match) => match.id === "merkel-raute")) {
          report.failures.push("Merkel-Raute did not rank in v2 top three");
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}

try {
  for (const source of sources) await run(source);
  report.neutral = Object.fromEntries(["v1", "v2"].map((engine) => {
    const cases = report.cases.filter((row) => row.engine === engine && row.id.startsWith("neutral-"));
    const counts = new Map();
    for (const row of cases) {
      const id = row.top3[0]?.id;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const classified = [...counts.values()].reduce((sum, count) => sum + count, 0);
    return [engine, {
      samples: cases.length, classified, counts: Object.fromEntries(counts),
      dominance: cases.length && classified === cases.length ? Math.max(...counts.values()) / cases.length : null,
    }];
  }));
  if (args.neutral && (report.neutral.v2.dominance === null || report.neutral.v2.dominance > 0.25)) {
    report.failures.push("v2 neutral dominance was unavailable or exceeded 25%");
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
  await server.close();
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (args.out) writeFileSync(args.out, json);
  process.stdout.write(json);
}
if (report.failures.length) process.exitCode = 1;
