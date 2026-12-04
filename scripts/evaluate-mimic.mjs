#!/usr/bin/env node
/**
 * Local human-imitation evaluation harness.
 *
 * Input is a manifest you create for consenting participants. Recordings are
 * never copied into the repository and never uploaded: each image/frame is
 * opened as a data URL inside the local Chrome page, processed on-device, and
 * only the aggregate Top-1/Top-3 report is written.
 *
 * Each clip is one independent trial. Multiple frames of one clip are
 * aggregated by taking the best score per template, then ranking once. Frames
 * are never counted as separate people/trials.
 *
 * Usage:
 *   npm run build
 *   npm run eval:mimic -- --manifest data/eval/local/manifest.json --consent-confirmed
 *   npm run eval:mimic -- --manifest data/eval/example-manifest.json --consent-confirmed
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { extname, dirname, isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "./pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, arr) => {
    if (v.startsWith("--")) acc.push([v.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]);
    return acc;
  }, []),
);
const manifestPath = args.manifest ? resolve(String(args.manifest)) : null;
const dist = resolve(String(args.dist || process.env.E2E_DIST || resolve(root, "dist")));
const port = Number(args.port || process.env.EVAL_PORT || 4298);
const base = process.env.TEST_BASE || "/meme-mirror-live/";
const outPath = args.out ? resolve(String(args.out)) : null;
const maxFrames = Math.max(1, Number(args["max-frames"] || 5));
const consentConfirmed = !!args["consent-confirmed"];

if (!manifestPath || !existsSync(manifestPath)) {
  console.error("Ашиглах: npm run eval:mimic -- --manifest <manifest.json> --consent-confirmed");
  process.exit(2);
}
if (!consentConfirmed) {
  console.error(
    [
      "Зөвшөөрөл баталгаажаагүй тул үнэлгээ эхлээгүй.",
      "Оролцогч бүрээс бичлэг, кадр ашиглах зөвшөөрөл авсны дараа --consent-confirmed нэмнэ үү.",
      "Бичлэгийг репод бүү хий; зөвхөн локал хавтсаас уншина.",
    ].join("\n"),
  );
  process.exit(2);
}
if (!existsSync(join(dist, "index.html"))) {
  console.error(`Production build байхгүй: ${dist}. Эхлээд npm run build.`);
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (!Array.isArray(manifest.clips) || !manifest.clips.length) {
  console.error("Manifest дотор clips[] хоосон байна.");
  process.exit(2);
}
const manifestDir = dirname(manifestPath);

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

function resolveMedia(p) {
  return isAbsolute(p) ? p : resolve(manifestDir, p);
}

function dataUrl(path) {
  const ext = extname(path).toLowerCase();
  const mime =
    {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
      ".gif": "image/gif",
    }[ext] || "application/octet-stream";
  return `data:${mime};base64,${readFileSync(path).toString("base64")}`;
}

function extractVideoFrames(video, workDir, clipId) {
  const dir = join(workDir, clipId.replace(/[^a-zA-Z0-9._-]/g, "_"));
  mkdirSync(dir, { recursive: true });
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      video,
      "-vf",
      `fps=1,scale=960:-2:force_original_aspect_ratio=decrease`,
      "-frames:v",
      String(maxFrames),
      join(dir, "frame-%02d.jpg"),
    ],
    { stdio: "error" },
  );
  return readdirSync(dir)
    .filter((f) => f.endsWith(".jpg"))
    .sort()
    .map((f) => join(dir, f));
}

const server = await startPagesServer({ dist, base, port });
const workDir = mkdtempSync(join(tmpdir(), "meme-eval-"));
let browser;
const rows = [];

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
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/INFO:|WARNING:|TensorFlow Lite|XNNPACK/.test(text)) return;
    errors.push(text);
  });
  await page.goto(`${server.url}?eval=1`, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  await page.waitForFunction(() => !!window.__memeMirrorEval, { timeout: 30_000 });
  const catalog = await page.evaluate(async (base) => {
    const res = await fetch(`${base}data/index.json`);
    return res.json();
  }, base);
  const knownIds = new Set(catalog.templates.map((t) => t.id));

  for (const clip of manifest.clips) {
    const id = String(clip.id || "").trim();
    if (!id) throw new Error("Clip without id in manifest");
    if (!knownIds.has(clip.selected)) {
      throw new Error(`${id}: selected template "${clip.selected}" is not in the catalog`);
    }
    let frames = [];
    if (Array.isArray(clip.frames) && clip.frames.length) {
      frames = clip.frames.map((f) => resolveMedia(f));
    } else if (clip.video) {
      frames = extractVideoFrames(resolveMedia(clip.video), workDir, id);
    }
    if (!frames.length) throw new Error(`${id}: no frames/video`);
    frames = frames.slice(0, maxFrames);
    for (const frame of frames) {
      if (!existsSync(frame)) throw new Error(`${id}: frame missing: ${frame}`);
    }
    const perTemplate = new Map();
    let lastObservation = null;
    for (const frame of frames) {
      const result = await page.evaluate(
        (url) => window.__memeMirrorEval.evaluate(url),
        dataUrl(frame),
      );
      lastObservation = result.observation;
      for (const candidate of result.candidates) {
        const current = perTemplate.get(candidate.id) ?? -Infinity;
        if (candidate.score > current) perTemplate.set(candidate.id, candidate.score);
      }
    }
    const ranked = [...perTemplate.entries()]
      .map(([templateId, score]) => ({ templateId, score }))
      .sort((a, b) => b.score - a.score);
    const top3 = ranked.slice(0, 3).map((r) => r.templateId);
    const rank = ranked.findIndex((r) => r.templateId === clip.selected) + 1;
    const acceptable = new Set([clip.selected, ...(clip.acceptable || [])]);
    const row = {
      id,
      person: clip.person || id,
      category: clip.category || "unspecified",
      visibleBody: clip.visibleBody || [],
      frames: frames.length,
      selected: clip.selected,
      acceptable: [...acceptable],
      rank: rank || null,
      top1: ranked[0]?.templateId ?? null,
      top3,
      strictTop1: ranked[0]?.templateId === clip.selected,
      acceptableTop1: acceptable.has(ranked[0]?.templateId),
      strictTop3: top3.includes(clip.selected),
      acceptableTop3: top3.some((t) => acceptable.has(t)),
      observed: lastObservation
        ? {
            facePresent: lastObservation.facePresent,
            bodyVisible: lastObservation.bodyVisible,
            handsInFrame: lastObservation.handsInFrame,
          }
        : null,
    };
    rows.push(row);
    console.log(
      `${row.id}: rank=${row.rank ?? ">10"} top1=${row.top1 ?? "-"} strictTop1=${row.strictTop1 ? "✓" : "✗"} acceptableTop3=${
        row.acceptableTop3 ? "✓" : "✗"
      } (${row.frames} frame${row.frames === 1 ? "" : "s"}, one trial)`,
    );
  }

  const categories = [...new Set(rows.map((r) => r.category))];
  const aggregate = (items) => {
    const n = items.length;
    const rate = (fn) => (n ? items.filter(fn).length / n : 0);
    return {
      n,
      strictTop1: rate((r) => r.strictTop1),
      acceptableTop1: rate((r) => r.acceptableTop1),
      strictTop3: rate((r) => r.strictTop3),
      acceptableTop3: rate((r) => r.acceptableTop3),
    };
  };
  const report = {
    dataset: manifest.dataset || "local-consented",
    consent: manifest.consent || "not stated",
    note: "Each clip is one trial; frames are aggregated by max score per template and are not counted as separate people.",
    generatedAt: new Date().toISOString(),
    featureModel: catalog.featureModel,
    overall: aggregate(rows),
    byCategory: Object.fromEntries(categories.map((c) => [c, aggregate(rows.filter((r) => r.category === c))])),
    clips: rows,
    runtimeErrors: errors,
  };

  if (outPath) {
    writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(`\nJSON: ${outPath}`);
  }
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  console.log("\n| Ангилал | Клип | Strict Top-1 | Acceptable Top-1 | Strict Top-3 | Acceptable Top-3 |");
  console.log("|---|---:|---:|---:|---:|---:|");
  for (const [category, a] of Object.entries(report.byCategory)) {
    console.log(`| ${category} | ${a.n} | ${pct(a.strictTop1)} | ${pct(a.acceptableTop1)} | ${pct(a.strictTop3)} | ${pct(a.acceptableTop3)} |`);
  }
  console.log(
    `| **Нийт** | ${report.overall.n} | ${pct(report.overall.strictTop1)} | ${pct(report.overall.acceptableTop1)} | ${pct(
      report.overall.strictTop3,
    )} | ${pct(report.overall.acceptableTop3)} |`,
  );
  if (errors.length) {
    console.error(`Runtime errors: ${errors.slice(0, 3).join(" | ")}`);
    process.exitCode = 1;
  }
} finally {
  await browser?.close();
  await server.close();
  rmSync(workDir, { recursive: true, force: true });
}
