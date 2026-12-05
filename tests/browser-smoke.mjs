#!/usr/bin/env node
/**
 * Browser smoke test for the production build.
 * - real MediaPipe model load + camera-less demo search
 * - mimic demo scoring
 * - camera start/stop cleanup with Chrome's fake camera
 * - mobile viewport layout (camera and meme field both visible)
 *
 * This is not a substitute for the human imitation protocol in README.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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

const base = process.env.TEST_BASE || "/meme-mirror-live/";
const port = Number(process.env.E2E_PORT || process.env.FAKE_E2E_PORT || 4181);
const dist = resolve(process.env.E2E_DIST || resolve(root, "dist"));
// LIVE_BASE=<url> runs the same checks against a deployed site instead of the local build.
const liveBase = process.env.LIVE_BASE ? process.env.LIVE_BASE.replace(/\/?$/, "/") : "";
const server = liveBase ? { url: liveBase, close: async () => {} } : await startPagesServer({ dist, base, port });
// The functional checks below use the full page (?full=1); the default page is the simple mirror, checked at the end.
const url = `${server.url}?full=1`;
const failures = [];
const warnings = [];
let browser;

const check = (condition, message) => {
  if (!condition) failures.push(message);
};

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
      "--use-gl=swiftshader",
      "--enable-unsafe-swiftshader",
      "--mute-audio",
    ],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  const runtimeErrors = [];
  page.on("pageerror", (e) => runtimeErrors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/INFO:|WARNING:|TensorFlow Lite|XNNPACK/.test(text)) return;
    if (/Failed to load resource: the server responded with a status of 404/.test(text)) {
      warnings.push(text);
      return;
    }
    runtimeErrors.push(text);
  });
  await page.goto(url, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  const hero = await page.$eval("#heroCount", (el) => el.textContent);
  const examples = await page.$$eval("#exampleStrip img", (els) => els.length);
  check(Number(hero) >= 1, `catalog did not load (hero count ${hero})`);
  check(examples >= 3, `expected 3 example images, got ${examples}`);

  // Verify every published index reference and the Pages-critical binary paths.
  const assets = await page.evaluate(async () => {
    const index = await fetch("data/index.json").then((r) => r.json());
    const urls = ["attribution.html", "models/face_landmarker.task", "models/hand_landmarker.task", "wasm/vision_wasm_internal.wasm"];
    for (const t of index.templates) urls.push(t.image.preview, t.image.thumb);
    const rows = await Promise.all(
      urls.map(async (u) => {
        const r = await fetch(u, { method: "HEAD" });
        return { u, status: r.status, type: r.headers.get("content-type") || "" };
      }),
    );
    return { counts: index.counts, featureModel: index.featureModel, rows };
  });
  const badAssets = assets.rows.filter((r) => r.status !== 200);
  check(badAssets.length === 0, `catalog assets missing: ${badAssets.slice(0, 5).map((x) => x.u).join(", ")}`);
  check(assets.rows.some((r) => r.u.endsWith(".wasm") && /application\/wasm/.test(r.type)), "WASM is not served as application/wasm");
  check(assets.counts.templates === Number(hero), `index count ${assets.counts.templates} != hero ${hero}`);
  console.log("Assets:", { templates: assets.counts.templates, featureModel: assets.featureModel, checked: assets.rows.length, bad: badAssets.length });

  // Camera-less real search.
  await page.click("#demoBtn");
  await page.waitForSelector("#demoDialog[open]", { timeout: 10_000 });
  await page.click('[data-shot="merkel-demo"]');
  await page.waitForFunction(
    () => {
      const content = document.querySelector("#resultContent")?.textContent ?? "";
      return (
        !!document.querySelector("#resultContent .result-title") ||
        content.includes("Одоохондоо") ||
        content.includes("хангалттай итгэлтэй тохирол олдсонгүй")
      );
    },
    { timeout: 180_000 },
  );
  const demoStatus = await page.$eval("#statusText", (el) => el.textContent);
  const demoResult = await page.$eval("#resultContent", (el) => el.textContent);
  const demoScore = await page.$eval("#resultContent", (el) => el.querySelector(".score-value")?.textContent ?? "");
  const demoImage = await page.$eval("#resultVisual img", (el) => el.getAttribute("src")).catch(() => null);
  if (!demoResult.includes("Одоохондоо") && !demoResult.includes("олдсонгүй")) {
    check(!!demoImage, "demo search did not render a meme image");
  }
  check(/\/100/.test(demoScore) || demoResult.includes("Одоохондоо"), "demo score is missing /100");
  if (demoResult.includes("Одоохондоо") || demoResult.includes("олдсонгүй")) {
    warnings.push(`demo cross-image search returned no match: ${demoStatus}`);
  }
  console.log("Demo search:", { status: demoStatus, score: demoScore, result: demoResult.replace(/\s+/g, " ").slice(0, 160) });

  // Mimic mode: prefer the result's own "imitate this" action so the demo
  // sample is scored against the meme that was actually found. Fall back to the
  // tab when no demo match exists.
  if (await page.$("#mimicFromResult")) {
    await page.click("#mimicFromResult");
  } else {
    await page.click("#mimicTab");
  }
  await page.waitForSelector("#mimicStart", { timeout: 10_000 });
  const target = await page.$eval(".result-title", (el) => el.textContent);
  await page.click("#mimicDemo");
  await page.waitForSelector("#demoDialog[open]", { timeout: 10_000 });
  await page.click('[data-shot="merkel-demo"]');
  await page.waitForSelector(".mimic-result", { timeout: 180_000 });
  const mimicScore = await page.$eval("#resultContent .score-value", (el) => el.textContent);
  check(/\/100/.test(mimicScore || ""), "mimic demo did not render a /100 score");
  console.log("Mimic demo:", { target, score: mimicScore });

  // Camera start, inference loop, then stop cleanup.
  await page.click("#findTab");
  await page.waitForFunction(() => {
    const b = document.querySelector("#startBtn");
    return b && !b.hidden && !b.disabled;
  }, { timeout: 10_000 });
  await page.click("#startBtn");
  await page.waitForFunction(
    () => {
      const badge = document.querySelector("#cameraBadgeText")?.textContent ?? "";
      const line = document.querySelector("#statusLine");
      return badge.includes("асаалттай") || !!line?.classList.contains("is-error");
    },
    { timeout: 120_000 },
  );
  const cameraBadge = await page.$eval("#cameraBadgeText", (el) => el.textContent);
  if (cameraBadge.includes("асаалттай")) {
    await new Promise((r) => setTimeout(r, 3500));
    const status = await page.$eval("#statusText", (el) => el.textContent);
    console.log("Camera live status:", status);
    await page.click("#stopBtn");
    await page.waitForFunction(() => document.querySelector("#cameraBadgeText")?.textContent?.includes("унтарсан"), {
      timeout: 10_000,
    });
    const afterStop = await page.evaluate(() => {
      const v = document.querySelector("#video");
      return { srcObject: v?.srcObject ?? null, liveClass: document.body.classList.contains("is-live") };
    });
    check(afterStop.srcObject === null, "camera srcObject was not cleared after stop");
    check(afterStop.liveClass === false, "body still marked live after stop");
    await new Promise((r) => setTimeout(r, 1200));
    const stillStopped = await page.evaluate(() => document.querySelector("#video")?.srcObject ?? null);
    check(stillStopped === null, "camera restarted automatically after stop");
  } else {
    const why = await page.$eval("#statusText", (el) => el.textContent);
    warnings.push(`fake camera did not start: ${cameraBadge} / ${why}`);
  }

  // Mobile split visibility.
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "networkidle2" });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  await page.click("#startBtn");
  await page.waitForFunction(
    () =>
      document.querySelector("#cameraBadgeText")?.textContent?.includes("асаалттай") ||
      document.querySelector("#statusLine")?.classList.contains("is-error"),
    { timeout: 120_000 },
  );
  const layout = await page.evaluate(() => {
    const camera = document.querySelector("#cameraFrame")?.getBoundingClientRect();
    const meme = document.querySelector(".meme-card")?.getBoundingClientRect();
    return {
      cameraTop: camera?.top,
      cameraBottom: camera?.bottom,
      memeTop: meme?.top,
      memeBottom: meme?.bottom,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      live: document.body.classList.contains("is-live"),
    };
  });
  check(layout.scrollWidth <= layout.innerWidth + 2, `horizontal overflow: ${layout.scrollWidth} > ${layout.innerWidth}`);
  check((layout.cameraTop ?? 9999) < 844, "camera is not visible in the mobile viewport");
  check((layout.memeTop ?? 9999) < 844, "meme panel is not visible in the mobile viewport");
  console.log("Mobile layout:", layout);
  await page.screenshot({ path: "/tmp/meme-mirror-mobile.png", fullPage: false });
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "networkidle2" });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  await page.screenshot({ path: "/tmp/meme-mirror-desktop.png", fullPage: false });

  // Default page: the simple mirror. Only the camera and the closest meme are shown.
  await page.goto(server.url, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  const simpleControls = await page.evaluate(() => {
    const state = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return "missing";
      const s = getComputedStyle(el);
      return s.display !== "none" && s.visibility !== "hidden" ? "shown" : "hidden";
    };
    const mustHide = [".topbar", ".hero", ".examples", ".mode-tabs", ".daily-bar", "#demoBtn", "#resultContent"];
    return {
      simpleClass: document.body.classList.contains("simple-mode"),
      start: state("#startBtn"),
      stop: state("#stopBtn"),
      hidden: Object.fromEntries(mustHide.map((sel) => [sel, state(sel)])),
    };
  });
  check(simpleControls.simpleClass, "default page is not in simple mode");
  check(simpleControls.start === "shown", `simple page: camera start button is ${simpleControls.start}`);
  const exposed = Object.entries(simpleControls.hidden).filter(([, v]) => v !== "hidden").map(([k, v]) => `${k}=${v}`);
  check(exposed.length === 0, `simple page: these must be hidden (or exist) but are not: ${exposed.join(", ")}`);

  await page.click("#startBtn");
  await page.waitForFunction(
    () =>
      (document.querySelector("#cameraBadgeText")?.textContent ?? "").includes("асаалттай") ||
      !!document.querySelector("#statusLine")?.classList.contains("is-error"),
    { timeout: 120_000 },
  );
  const simpleBadge = await page.$eval("#cameraBadgeText", (el) => el.textContent);
  check(simpleBadge.includes("асаалттай"), `simple page: camera did not start (${simpleBadge})`);
  if (simpleBadge.includes("асаалттай")) {
    await page.click("#stopBtn");
    await page.waitForFunction(() => document.querySelector("#cameraBadgeText")?.textContent?.includes("унтарсан"), {
      timeout: 10_000,
    });
  }

  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "networkidle2" });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  const simpleMobile = await page.evaluate(() => {
    const camera = document.querySelector("#cameraFrame")?.getBoundingClientRect();
    const meme = document.querySelector(".meme-card")?.getBoundingClientRect();
    return {
      cameraTop: camera?.top ?? 9999,
      memeTop: meme?.top ?? 9999,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  check(simpleMobile.scrollWidth <= simpleMobile.innerWidth + 2, `simple page overflows on mobile: ${simpleMobile.scrollWidth} > ${simpleMobile.innerWidth}`);
  check(simpleMobile.memeTop > simpleMobile.cameraTop && simpleMobile.memeTop < 844, "simple page on mobile: meme is not stacked below the camera");

  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await page.reload({ waitUntil: "networkidle2" });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  const simpleDesktop = await page.evaluate(() => {
    const camera = document.querySelector("#cameraFrame")?.getBoundingClientRect();
    const meme = document.querySelector(".meme-card")?.getBoundingClientRect();
    return { cameraRight: camera?.right ?? null, memeLeft: meme?.left ?? null };
  });
  check(
    simpleDesktop.cameraRight !== null && simpleDesktop.memeLeft !== null && simpleDesktop.memeLeft >= simpleDesktop.cameraRight - 2,
    "simple page on desktop: meme is not beside the camera",
  );
  console.log("Simple page:", { simpleControls, simpleBadge, simpleMobile, simpleDesktop });

  check(runtimeErrors.length === 0, `runtime errors: ${runtimeErrors.slice(0, 5).join(" | ")}`);
  console.log(JSON.stringify({ failures, warnings, hero, examples, demoStatus, demoScore, mimicScore, cameraBadge }, null, 2));
} finally {
  await browser?.close();
  await server.close();
}

if (failures.length) {
  console.error(`SMOKE FAIL (${failures.length})`);
  for (const f of failures) console.error("  ✗", f);
  process.exit(1);
}
console.log("Smoke OK. Warnings:", warnings.length ? warnings : "none");
