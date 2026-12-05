#!/usr/bin/env node
/**
 * Catalog self-match regression check.
 *
 * Every catalog reference preview is fed back through the same on-device path
 * the app uses (window.__memeMirrorEval.evaluate). A reference passes Top-1
 * when its own template ranks first, and Top-3 when it ranks in the top three.
 * Rankings are over templates: the best score per template is kept.
 *
 * This checks that the catalog and matcher still agree with themselves. It is
 * NOT a human imitation study: no person is photographed here, and the inputs
 * are the catalog's own reference previews.
 *
 * Usage (after npm run build):
 *   npm run eval:self-match -- --out data/eval/self-match-result.json
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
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
const dist = resolve(String(args.dist || process.env.E2E_DIST || join(root, "dist")));
const port = Number(args.port || process.env.SELF_MATCH_PORT || 4299);
const base = process.env.TEST_BASE || "/meme-mirror-live/";
const outPath = args.out ? resolve(String(args.out)) : null;

const indexPath = join(dist, "data", "index.json");
if (!existsSync(indexPath)) {
  console.error(`Production build байхгүй: ${dist}. Эхлээд npm run build.`);
  process.exit(2);
}
const catalog = JSON.parse(readFileSync(indexPath, "utf8"));
const references = catalog.templates.flatMap((t) =>
  (t.references ?? []).map((ref) => ({
    templateId: t.id,
    referenceId: ref.id,
    file: join(dist, ref.image.preview),
  })),
);
if (!references.length) {
  console.error("Каталогт лавлах зураг олдсонгүй.");
  process.exit(2);
}
for (const ref of references) {
  if (!existsSync(ref.file)) {
    console.error(`${ref.templateId}/${ref.referenceId}: preview файл байхгүй: ${ref.file}`);
    process.exit(2);
  }
}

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

function dataUrl(path) {
  const mime =
    {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
    }[extname(path).toLowerCase()] || "application/octet-stream";
  return `data:${mime};base64,${readFileSync(path).toString("base64")}`;
}

const server = await startPagesServer({ dist, base, port });
let browser;
const rows = [];
const errors = [];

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

  for (const ref of references) {
    const result = await page.evaluate((url) => window.__memeMirrorEval.evaluate(url), dataUrl(ref.file));
    const ranked = [...result.candidates].sort((a, b) => b.score - a.score);
    const rank = ranked.findIndex((c) => c.id === ref.templateId) + 1 || null;
    rows.push({
      templateId: ref.templateId,
      referenceId: ref.referenceId,
      rank,
      top1: ranked[0]?.id ?? null,
      top1Score: ranked[0]?.score ?? null,
      selfScore: rank ? ranked[rank - 1].score : null,
      top1Hit: rank === 1,
      top3Hit: rank !== null && rank <= 3,
      observed: {
        facePresent: result.observation.facePresent,
        bodyVisible: result.observation.bodyVisible,
        handsInFrame: result.observation.handsInFrame,
        faceCount: result.observation.faceCount,
      },
    });
    const row = rows[rows.length - 1];
    console.log(
      `${row.templateId}: rank=${row.rank ?? ">10"} top1=${row.top1 ?? "-"} face=${row.observed.facePresent ? "yes" : "no"} hands=${row.observed.handsInFrame}`,
    );
  }
} finally {
  await browser?.close();
  await server.close();
}

const n = rows.length;
const hits1 = rows.filter((r) => r.top1Hit).length;
const hits3 = rows.filter((r) => r.top3Hit).length;
const pct = (k) => `${((k / n) * 100).toFixed(1)}%`;
const report = {
  dataset: "catalog-self-match: reference previews through the app pipeline",
  consent: "Catalog's own licensed reference previews; not a human-subject test.",
  note: "One reference = one trial. Ranks are over templates (best score per template).",
  generatedAt: new Date().toISOString(),
  featureModel: catalog.featureModel,
  buildFingerprint: catalog.buildFingerprint,
  contentSha256: catalog.contentSha256,
  overall: { n, top1: hits1, top3: hits3, top1Rate: hits1 / n, top3Rate: hits3 / n },
  rows,
  runtimeErrors: errors,
};

if (outPath) {
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nJSON: ${outPath}`);
}
console.log(`\nSelf-match: Top-1 ${hits1}/${n} (${pct(hits1)}), Top-3 ${hits3}/${n} (${pct(hits3)})`);
for (const r of rows.filter((x) => !x.top1Hit)) {
  console.log(`  miss: ${r.templateId} → rank ${r.rank ?? ">10"}, top1=${r.top1}`);
}
if (errors.length) {
  console.log(`Runtime errors: ${errors.length}`);
  process.exitCode = 1;
}
