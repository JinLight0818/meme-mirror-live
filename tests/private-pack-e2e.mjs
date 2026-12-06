#!/usr/bin/env node
/**
 * Personal meme pack, end to end, in headless Chrome with the fake camera.
 *
 * The test images are the public catalog's preview images, fetched inside the page and wrapped in
 * File objects. Mirrored copies are drawn on a canvas in the page. Nothing is written to disk, and
 * no file from a user's own folder is read.
 *
 * Checks: import with progress and counts; dedupe (exact and mirrored); cancel and resume; reload with
 * no reprocessing; personal-only search on the live camera path; the mix toggle; camera inference
 * during an import; delete; and that no request made during an import carries a picked file.
 *
 * PACK_BENCH=1 adds a synthetic 1000-meme phase: the imported records are copied to new digests in
 * IndexedDB, so search cost is measured with 1000 entries. Those numbers are labelled synthetic.
 * PACK_RESULTS=<path> also writes the measured numbers as JSON.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sample = resolve(root, "public/samples/merkel-demo.webp");
const fixture = process.env.FAKE_VIDEO || join(tmpdir(), "meme-mirror-fake-camera.y4m");
const dist = resolve(process.env.E2E_DIST || resolve(root, "dist"));
const base = process.env.TEST_BASE || "/meme-mirror-live/";
const port = Number(process.env.PACK_E2E_PORT || 4198);
const liveBase = process.env.LIVE_BASE ? process.env.LIVE_BASE.replace(/\/?$/, "/") : "";
const benchEnabled = process.env.PACK_BENCH === "1";
const resultsPath = process.env.PACK_RESULTS || "";
const DB_NAME = "meme-mirror-private-pack";
const BENCH_SIZE = 1000;

const failures = [];
const measured = {};
const DONE = /^Бэлэн\./;
const CANCELLED = /^Цуцлагдсан/;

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

function ensureFixture() {
  if (existsSync(fixture)) return;
  execFileSync(
    "ffmpeg",
    [
      "-y", "-loop", "1", "-i", sample, "-t", "12",
      "-vf", "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2",
      "-r", "15", "-pix_fmt", "yuv420p", fixture,
    ],
    { stdio: "inherit" },
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (condition, message) => {
  if (!condition) failures.push(message);
  return condition;
};

function parseCount(text, re) {
  const m = re.exec(text);
  return m ? Number(m[1]) : 0;
}

function countsFrom(text) {
  return {
    added: parseCount(text, /Нэмсэн (\d+)/),
    duplicates: parseCount(text, /давхардсан (\d+)/),
    noPose: parseCount(text, /нүүр, гар, бие илрээгүй (\d+)/),
    tooFew: parseCount(text, /шинж хангалтгүй (\d+)/),
    errors: parseCount(text, /уншигдаагүй (\d+)/),
    unsupported: parseCount(text, /дэмжигдээгүй формат (\d+)/),
  };
}

const sumOutcomes = (c) => c.added + c.duplicates + c.noPose + c.tooFew + c.errors;

ensureFixture();
const server = liveBase ? { url: liveBase, close: async () => {} } : await startPagesServer({ dist, base, port });
const siteOrigin = new URL(server.url).origin;
// Image hosts of the community pack (COMMUNITY_SITES in src/community-pack.ts).
const COMMUNITY_IMAGE_HOSTS = new Set(["i.imgflip.com", "imgflip.com", "api.memegen.link"]);
let browser;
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
  page.on("dialog", (dialog) => void dialog.accept());
  // Every request the page makes, so the import windows can be checked for uploads.
  const netLog = [];
  page.on("request", (req) => netLog.push({ url: req.url(), method: req.method(), body: req.postData() !== undefined }));
  const importLogs = [];
  const fileNames = new Set();

  const metrics = () => page.evaluate(() => window.__memeMirror.metrics());
  const waitPackCount = (n, timeout = 60_000) =>
    page.waitForFunction((count) => window.__memeMirror?.metrics().packMemes === count, { timeout, polling: 200 }, n);
  const waitStatus = (pattern, timeout = 300_000) =>
    page.waitForFunction(
      (src) => new RegExp(src).test(document.querySelector("#packStatus")?.textContent ?? ""),
      { timeout, polling: 200 },
      pattern.source,
    );
  const readCounts = async () => countsFrom(await page.$eval("#packCounts", (el) => el.textContent ?? ""));
  const readTotal = () =>
    page.$eval("#packCount", (el) => Number((/\/ (\d+)/.exec(el.textContent ?? "") ?? [0, 0])[1]));
  async function openPack() {
    if (await page.$eval("#packDialog", (d) => d.open)) return;
    await page.click("#packBtn");
    await page.waitForSelector("#packDialog[open]", { timeout: 10_000 });
  }
  async function closePack() {
    await page.click("#packClose");
    await page.waitForFunction(() => !document.querySelector("#packDialog")?.open, { timeout: 10_000 });
  }
  async function reloadApp() {
    netLog.length = 0;
    await page.reload({ waitUntil: "networkidle2", timeout: 120_000 });
    await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  }
  /** Picks the File objects stored under `key` in the page. Returns the counts shown after the batch. */
  async function importFrom(key) {
    await openPack();
    netLog.length = 0;
    await page.evaluate((k) => {
      const input = document.querySelector("#packFiles");
      const dt = new DataTransfer();
      for (const f of window[k]) dt.items.add(f);
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, key);
    await waitStatus(DONE);
    importLogs.push(netLog.splice(0));
    return { counts: await readCounts(), total: await readTotal() };
  }
  async function startCamera() {
    await page.click("#startBtn");
    await page.waitForFunction(
      () =>
        document.querySelector("#cameraBadgeText")?.textContent?.includes("асаалттай") ||
        document.querySelector("#statusLine")?.classList.contains("is-error"),
      { timeout: 120_000 },
    );
    const camera = await page.$eval("#cameraBadgeText", (el) => el.textContent ?? "");
    if (!camera.includes("асаалттай")) {
      const why = await page.$eval("#statusText", (el) => el.textContent ?? "");
      throw new Error(`fake camera did not start: ${camera} / ${why}`);
    }
    await page.waitForFunction(() => !!document.querySelector("#resultContent .result-title"), { timeout: 120_000 });
  }

  // 1. Simple page: the pack button is on it and the page is in simple mode.
  await page.goto(server.url, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 30_000 });
  const simple = await page.evaluate(() => {
    const btn = document.querySelector("#packBtn");
    const r = btn?.getBoundingClientRect();
    return {
      simpleMode: document.body.classList.contains("simple-mode"),
      visible: !!r && r.width > 0 && r.height > 0,
      label: btn?.textContent?.trim() ?? "",
    };
  });
  check(simple.simpleMode, "simple page: body is not in simple-mode");
  check(simple.visible, "simple page: #packBtn is not visible");
  check(simple.label === "Миний мемүүд", `simple page: pack button label is "${simple.label}"`);

  // 2. Test files: the public catalog's previews, wrapped as File objects in the page.
  const catalog = JSON.parse(readFileSync(join(dist, "data", "index.json"), "utf8"));
  const previews = catalog.templates.map((t, i) => {
    const ext = (t.image.preview.split(".").pop() || "webp").toLowerCase();
    const slug = t.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `meme-${i + 1}`;
    const fileName = `${slug}.${ext}`;
    fileNames.add(fileName);
    return {
      fileName,
      url: new URL(t.image.preview.replace(/^\//, ""), server.url).href,
      type: ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/webp",
    };
  });
  check(previews.length >= 20, `catalog has only ${previews.length} previews`);
  async function buildFiles() {
    await page.evaluate(async (list) => {
      const out = [];
      for (const item of list) {
        const res = await fetch(item.url, { cache: "no-cache" });
        if (!res.ok) throw new Error(`catalog preview ${res.status}`);
        const blob = await res.blob();
        out.push(new File([blob], item.fileName, { type: blob.type || item.type }));
      }
      window.__packFiles = out;
    }, previews);
    await page.evaluate(async () => {
      const out = [];
      for (const f of window.__packFiles) {
        const bitmap = await createImageBitmap(f);
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d");
        ctx.translate(canvas.width, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        out.push(new File([blob], `mirror-${f.name}.png`, { type: "image/png" }));
      }
      window.__packMirror = out;
    });
  }
  await buildFiles();

  // 3. Fresh import of all previews, with progress.
  const startedAt = Date.now();
  const first = await importFrom("__packFiles");
  measured.firstImport = { wallMs: Date.now() - startedAt, total: first.total, counts: first.counts };
  measured.timingsAfterFirst = (await metrics()).packMs;
  const ref = first.counts;
  check(sumOutcomes(ref) === first.total, `import 1: outcomes ${sumOutcomes(ref)} != total ${first.total}`);
  check(ref.added > 0, "import 1: no meme was added");
  check(ref.errors === 0, `import 1: ${ref.errors} files could not be read`);
  await waitPackCount(ref.added);
  check((await page.$eval("#packBtn", (b) => b.textContent)).includes(`(${ref.added})`), "button label does not show the pack count");

  // 4. Delete, then cancel part-way and resume. The result must match the first import exactly.
  await page.click("#packDelete");
  await waitPackCount(0);
  netLog.length = 0;
  await page.evaluate(() => {
    const input = document.querySelector("#packFiles");
    const dt = new DataTransfer();
    for (const f of window.__packFiles) dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForFunction(
    () => {
      const m = /^(\d+) \/ (\d+)$/.exec(document.querySelector("#packCount")?.textContent ?? "");
      return !!m && Number(m[1]) >= 3;
    },
    { timeout: 300_000, polling: 100 },
  );
  await page.click("#packCancel");
  await waitStatus(CANCELLED);
  const cancelledAt = await page.$eval("#packCount", (el) => el.textContent ?? "");
  check(await page.$eval("#packResume", (el) => !el.hidden), "cancel: resume button is not shown");
  await page.click("#packResume");
  await waitStatus(DONE);
  importLogs.push(netLog.splice(0));
  const resumed = await readCounts();
  measured.cancelResume = { cancelledAt: cancelledAt.trim(), counts: resumed, total: await readTotal() };
  check(
    resumed.added === ref.added && resumed.noPose === ref.noPose && resumed.tooFew === ref.tooFew,
    `resume: counts ${JSON.stringify(resumed)} differ from the first import ${JSON.stringify(ref)}`,
  );
  check(sumOutcomes(resumed) === (await readTotal()), "resume: outcomes do not add up to the total");
  await waitPackCount(ref.added);
  // Timing set: 50 images measured so far (the first import and this one), each analysed once.
  const timings50 = (await metrics()).packMs;
  measured.timings50 = timings50;
  check(timings50.analyse.n === 2 * first.total, `timings: analyse ran ${timings50.analyse.n} times, expected ${2 * first.total}`);

  // 5. Dedupe: the same files again, then their mirror images. Neither may be analysed again.
  const analysedBefore = (await metrics()).packMs.analyse.n;
  const again = await importFrom("__packFiles");
  check(again.counts.added === 0, `dedupe: ${again.counts.added} memes added on re-import`);
  check(again.counts.duplicates === ref.added, `dedupe: duplicates ${again.counts.duplicates}, expected ${ref.added}`);
  check(again.counts.noPose === ref.noPose && again.counts.tooFew === ref.tooFew, "dedupe: no-pose/too-few counts changed on re-import");
  check((await metrics()).packMs.analyse.n === analysedBefore, "dedupe: a known file was analysed again");
  const mirrorCount = await page.evaluate(() => window.__packMirror.length);
  const mirror = await importFrom("__packMirror");
  measured.mirrorImport = { files: mirrorCount, counts: mirror.counts };
  check(mirror.counts.added === 0, `mirror: ${mirror.counts.added} mirrored memes were added as new`);
  check(mirror.counts.duplicates === ref.added, `mirror: duplicates ${mirror.counts.duplicates}, expected ${ref.added}`);
  await waitPackCount(ref.added);

  // 5b. Edge cases: a picture with no person, an unreadable file, and a file that is not an image.
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, 640, 480);
    grad.addColorStop(0, "#2a6f97");
    grad.addColorStop(1, "#f4a261");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 640, 480);
    const landscape = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    const broken = new Blob([new Uint8Array([0x47, 0x00, 0x13, 0x37, 0xde, 0xad])], { type: "image/jpeg" });
    window.__packEdge = [
      new File([landscape], "landscape.png", { type: "image/png" }),
      new File([broken], "broken.jpg", { type: "image/jpeg" }),
      new File(["not an image"], "notes.txt", { type: "text/plain" }),
    ];
  });
  const edge = await importFrom("__packEdge");
  measured.edgeCases = edge.counts;
  check(edge.counts.noPose + edge.counts.tooFew === 1, `edge: skipped as no-pose/too-few ${edge.counts.noPose + edge.counts.tooFew}, expected 1`);
  check(edge.counts.errors === 1, `edge: errors ${edge.counts.errors}, expected 1 (the broken file)`);
  check(edge.counts.unsupported === 1, `edge: unsupported ${edge.counts.unsupported}, expected 1 (notes.txt)`);
  check(edge.counts.added === 0, `edge: ${edge.counts.added} memes added from the edge batch`);
  await waitPackCount(ref.added);

  // 6. Reload: the pack is still there, and nothing is processed again.
  await reloadApp();
  await waitPackCount(ref.added);
  await buildFiles();
  const reloaded = await importFrom("__packFiles");
  const afterReload = (await metrics()).packMs;
  measured.reloadImport = { counts: reloaded.counts, analyseRuns: afterReload.analyse.n };
  check(afterReload.analyse.n === 0, `reload: ${afterReload.analyse.n} files were analysed again after reload`);
  check(reloaded.counts.duplicates === ref.added, `reload: duplicates ${reloaded.counts.duplicates}, expected ${ref.added}`);

  // 7. Live search on the personal pack, with the fake camera.
  await closePack();
  await startCamera();
  await page.waitForFunction(
    () => document.querySelector("#resultVisual img")?.getAttribute("src")?.startsWith("blob:") === true,
    { timeout: 60_000 },
  );
  const live = await page.evaluate(() => {
    const img = document.querySelector("#resultVisual img");
    return {
      title: document.querySelector("#resultContent .result-title")?.textContent ?? "",
      score: document.querySelector("#resultContent .score-value")?.textContent ?? "",
      imgLoaded: !!img && img.complete && img.naturalWidth > 0,
      credit: document.querySelector("#simpleCredit")?.textContent ?? "",
      creditDisabled: !!document.querySelector("#simpleCredit")?.disabled,
      actionsShown: !!document.querySelector("#resultContent .result-actions"),
    };
  });
  check(live.imgLoaded, "live: the pack meme image did not load");
  check(live.credit === "Таны зураг · зөвхөн энэ төхөөрөмж", `live: credit line is "${live.credit}"`);
  check(live.creditDisabled, "live: the credit line of a personal meme is clickable");
  check(!live.actionsShown, "live: attribution actions are shown for a personal meme");
  await sleep(15_000);
  const liveMetrics = await metrics();
  measured.live = {
    title: live.title,
    score: live.score,
    personalOnly: liveMetrics.packPersonalOnly,
    searchMs: liveMetrics.searchMs,
    stabilizeMs: liveMetrics.stabilizeMs,
    inferFps: liveMetrics.inferFps,
    thumbs: liveMetrics.packThumbs,
  };
  check(liveMetrics.packPersonalOnly === true, "live: search is not personal-only by default");

  // Mix toggle: public memes join the search, then leave again.
  await openPack();
  await page.click("#packMix");
  await page.waitForFunction(
    () => window.__memeMirror.metrics().packMix === true && window.__memeMirror.metrics().packPersonalOnly === false,
    { timeout: 10_000 },
  );
  await closePack();
  await page.waitForFunction(() => !!document.querySelector("#resultContent .result-title"), { timeout: 30_000 });
  await sleep(6000);
  measured.liveMix = await page.evaluate(() => ({
    title: document.querySelector("#resultContent .result-title")?.textContent ?? "",
    score: document.querySelector("#resultContent .score-value")?.textContent ?? "",
    credit: document.querySelector("#simpleCredit")?.textContent ?? "",
  }));
  await openPack();
  await page.click("#packMix");
  await page.waitForFunction(() => window.__memeMirror.metrics().packPersonalOnly === true, { timeout: 10_000 });
  await closePack();

  // 8. Camera inference during an import. The camera worker is separate, so its frames must keep coming.
  await reloadApp();
  await waitPackCount(ref.added);
  await buildFiles();
  await startCamera();
  const baseline0 = (await metrics()).inferTotal;
  const baselineT0 = Date.now();
  await sleep(4000);
  const baselineFps = ((await metrics()).inferTotal - baseline0) / ((Date.now() - baselineT0) / 1000);
  await openPack();
  await page.click("#packDelete");
  await waitPackCount(0);
  const duringTotal0 = (await metrics()).inferTotal;
  const duringT0 = Date.now();
  const during = await importFrom("__packFiles");
  const duringSeconds = (Date.now() - duringT0) / 1000;
  const duringFrames = (await metrics()).inferTotal - duringTotal0;
  const duringMs = (await metrics()).packMs;
  measured.cameraDuringImport = {
    baselineFps: Number(baselineFps.toFixed(2)),
    duringFps: Number((duringFrames / duringSeconds).toFixed(2)),
    importSeconds: Number(duringSeconds.toFixed(1)),
    counts: during.counts,
    packMs: duringMs,
  };
  check(duringFrames > 0, "camera: no inference frames during the import");
  check(
    during.counts.added === ref.added && during.counts.noPose === ref.noPose && during.counts.tooFew === ref.tooFew,
    `camera import: counts ${JSON.stringify(during.counts)} differ from ${JSON.stringify(ref)}`,
  );
  await waitPackCount(ref.added);
  await closePack();

  // 9. Delete survives a reload.
  await openPack();
  await page.click("#packDelete");
  await waitPackCount(0);
  await closePack();
  await reloadApp();
  await sleep(500);
  const afterDelete = await metrics();
  check(afterDelete.packMemes === 0, `delete: ${afterDelete.packMemes} memes after reload`);

  // 10. Optional: 1000 memes, copied in IndexedDB, to measure search cost.
  if (benchEnabled) {
    await buildFiles();
    const seed = await importFrom("__packFiles");
    await page.evaluate(async (target) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("meme-mirror-private-pack", 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const read = (store) =>
        new Promise((resolve, reject) => {
          const req = db.transaction(store, "readonly").objectStore(store).getAll();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const items = (await read("items")).filter((m) => m.status === "meme");
      const thumbs = new Map((await read("thumbs")).map((t) => [t.sha, t]));
      const tx = db.transaction(["items", "thumbs"], "readwrite");
      const itemStore = tx.objectStore("items");
      const thumbStore = tx.objectStore("thumbs");
      let count = items.length;
      for (let k = 1; count < target; k++) {
        for (const meta of items) {
          if (count >= target) break;
          const sha = `${meta.sha}-bench${k}`;
          itemStore.put({ ...meta, sha, name: `${meta.name} ${k + 1}`, createdAt: meta.createdAt + k });
          const thumb = thumbs.get(meta.sha);
          if (thumb) thumbStore.put({ sha, type: thumb.type, data: thumb.data });
          count++;
        }
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      const all = await read("items");
      const thumbAll = await read("thumbs");
      db.close();
      window.__benchBytes = {
        records: all.length,
        thumbBytes: thumbAll.reduce((sum, t) => sum + (t.data?.byteLength ?? 0), 0),
        metaJsonBytes: all.reduce((sum, m) => sum + JSON.stringify(m).length, 0),
      };
    }, BENCH_SIZE);
    const bytes = await page.evaluate(() => window.__benchBytes);
    const storage = await page.evaluate(async () => (await navigator.storage?.estimate?.()) ?? null);
    await reloadApp();
    await waitPackCount(BENCH_SIZE, 120_000);
    await startCamera();
    await sleep(20_000);
    const bench = await metrics();
    measured.bench1000 = {
      labelled: "SYNTHETIC: the real records of the catalog previews, copied to 1000 entries",
      seedAdded: seed.counts.added,
      records: bytes.records,
      thumbBytesTotal: bytes.thumbBytes,
      thumbBytesPerRecord: Math.round(bytes.thumbBytes / bytes.records),
      metaJsonBytesPerRecord: Math.round(bytes.metaJsonBytes / bytes.records),
      storageUsageBytes: storage?.usage ?? null,
      searchMs: bench.searchMs,
      stabilizeMs: bench.stabilizeMs,
      inferMs: bench.inferMs,
      inferFps: bench.inferFps,
      personalOnly: bench.packPersonalOnly,
      thumbs: bench.packThumbs,
      templates: bench.templates,
    };
    check(bench.packMemes === BENCH_SIZE, `bench: ${bench.packMemes} memes loaded, expected ${BENCH_SIZE}`);
    check(bench.packThumbs.cached <= 12, `bench: ${bench.packThumbs.cached} thumbnails kept alive, the limit is 12`);
    check(bench.packThumbs.loads < 200, `bench: ${bench.packThumbs.loads} thumbnail reads while searching`);
  }

  // 11. Privacy: no request made during an import sends a file. Requests stay on the site, except GET image
  // loads from the community hosts: a community meme can be on the camera while an import runs, and its image is
  // loaded from its own site (no body, no user file). Any other host fails.
  const privacy = { requests: 0, communityImageRequests: 0, paths: [] };
  const seen = new Set();
  for (const log of importLogs) {
    for (const req of log) {
      privacy.requests++;
      const path = new URL(req.url).pathname;
      if (seen.size < 15) seen.add(path);
      const host = new URL(req.url).hostname;
      const onSite = req.url.startsWith(siteOrigin);
      const communityImage = !onSite && COMMUNITY_IMAGE_HOSTS.has(host);
      if (communityImage) privacy.communityImageRequests++;
      if (req.method !== "GET" && req.method !== "HEAD") failures.push(`privacy: ${req.method} during an import: ${req.url}`);
      if (req.body) failures.push(`privacy: request with a body during an import: ${req.url}`);
      if (!onSite && !communityImage) failures.push(`privacy: request outside the site and the community hosts during an import: ${req.url}`);
      for (const name of fileNames) {
        if (req.url.includes(name)) failures.push(`privacy: a picked file name is in a request URL: ${req.url}`);
      }
    }
  }
  privacy.paths = [...seen];
  measured.privacy = privacy;

  // 12. Console and page errors.
  check(errors.length === 0, `page errors: ${errors.slice(0, 5).join(" | ")}`);
  measured.errors = errors.length;
} catch (error) {
  failures.push(`test aborted: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await browser?.close();
  await server.close();
}

if (resultsPath) writeFileSync(resultsPath, JSON.stringify({ failures, measured }, null, 2));
console.log(JSON.stringify(measured, null, 2));
if (failures.length) {
  console.error(`\nprivate-pack e2e FAILED (${failures.length}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("\nprivate-pack e2e OK");
