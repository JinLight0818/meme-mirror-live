#!/usr/bin/env node
/**
 * Capture raw MediaPipe landmarks for one real image, for use as a test fixture.
 *
 * Runs the same browser detector the catalog extractor uses (tools.html, IMAGE
 * mode, CPU delegate) and writes the raw observation as JSON. The fixture holds
 * numeric landmarks only, not the image.
 *
 * Usage:
 *   node scripts/capture-raw-fixture.mjs --image public/media/<file>.webp --id <name> --out tests/fixtures/real/<name>.json
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, arr) => {
    if (v.startsWith("--")) acc.push([v.slice(2), arr[i + 1]?.startsWith("--") ? true : arr[i + 1] ?? true]);
    return acc;
  }, []),
);
const imagePath = resolve(root, String(args.image || ""));
const outPath = resolve(root, String(args.out || ""));
const id = String(args.id || "");
const port = Number(args.port || 5201);

if (!args.image || !args.out || !id) {
  console.error("Usage: node scripts/capture-raw-fixture.mjs --image <file> --id <name> --out <json>");
  process.exit(2);
}
if (!existsSync(imagePath)) {
  console.error(`Image not found: ${imagePath}`);
  process.exit(2);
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

const mime = { ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" }[
  extname(imagePath).toLowerCase()
];
if (!mime) throw new Error(`Unsupported image type: ${imagePath}`);
const dataUrl = `data:${mime};base64,${readFileSync(imagePath).toString("base64")}`;

const server = await createServer({
  root,
  configFile: resolve(root, "vite.config.ts"),
  logLevel: "error",
  server: { host: "127.0.0.1", port, strictPort: false },
});
await server.listen();
let browser;
try {
  const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${port}/`;
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--use-gl=swiftshader",
      "--enable-unsafe-swiftshader",
      "--hide-scrollbars",
      "--mute-audio",
    ],
  });
  const page = await browser.newPage();
  await page.goto(new URL("tools.html?cpu=1", url).toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForFunction("window.__MM_READY__ === true || !!window.__MM_ERROR__", { timeout: 120_000 });
  const err = await page.evaluate(() => window.__MM_ERROR__);
  if (err) throw new Error(`Feature lab failed: ${err}`);
  const result = await page.evaluate((src) => window.__MM__.detectRaw(src), dataUrl);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        id,
        source: args.image,
        note: "Raw MediaPipe landmarks from one real image (numeric only). Captured with scripts/capture-raw-fixture.mjs.",
        imageWidth: result.imageWidth,
        imageHeight: result.imageHeight,
        featureModel: result.featureModel,
        raw: result.raw,
      },
      null,
      1,
    ),
  );
  console.log(`wrote ${outPath} (${result.imageWidth}x${result.imageHeight}, featureModel=${result.featureModel})`);
} finally {
  await browser?.close();
  await server.close();
}
