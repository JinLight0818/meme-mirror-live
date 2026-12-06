#!/usr/bin/env node
/**
 * Swap latency, flicker and cadence on a deterministic fake camera.
 *
 * The camera fixture is a Y4M built with ffmpeg from two public demo photos
 * (public/samples: merkel-demo = pose A, dab-demo = pose B) in this order:
 *   A 12 s | B 0.2 s glitch | A 4 s | B 4 s | A 4 s | B 4 s | A 4 s | B 4 s | A 4 s
 *
 * Pose changes are read from the camera <video> itself (requestVideoFrameCallback
 * plus mean pixel difference), and displayed-meme swaps from #resultVisual
 * (MutationObserver, then rAF after the image decodes). Both use the page's
 * performance.now(), so the latency does not depend on the fixture clock.
 *
 * Latency = first displayed swap to the settled meme of the new pose, minus the
 * first camera frame that shows the new pose. Flicker = displayed-meme changes
 * during steady pose windows, per 10 s. Chrome fake camera, headless, swiftshader:
 * absolute numbers are for this machine, compare variants from the same run.
 *
 * Usage:
 *   node scripts/measure-swap.mjs --dist <built-dir> --out <result.json> [--runs 3] [--label name] [--port 4186]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg, platform, release, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "./pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const opts = parseArgs(process.argv.slice(2));
const dist = resolve(opts.dist ?? resolve(root, "dist"));
const out = resolve(opts.out ?? "swap-result.json");
const runs = Number(opts.runs ?? 3);
const cases = opts.cases ? opts.cases.split(",") : [""];
const label = opts.label ?? basename(dist);
const port = Number(opts.port ?? 4186);
const MEDIA_DELAY_MS = Number(opts.mediaDelayMs ?? 0);
/** `--catalog N` serves an in-memory index with N entries (clones of the real ones); nothing is written to disk. */
const CATALOG_N = Number(opts.catalog ?? 0);
/** `--pack N`: a personal pack of N memes (the catalog previews imported through the pack dialog, then copied to N). */
const PACK_N = Number(opts.pack ?? 0);
const base = "/meme-mirror-live/";
const scratch = process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, "tmp", "swap") : join(tmpdir(), "meme-mirror-swap");

/** `steady` (default): durations in seconds; the 0.2 s B segment is a glitch that must not switch. */
const STEADY_SEGMENTS = [
  ["A", 12], ["B", 0.2], ["A", 4], ["B", 4], ["A", 4], ["B", 4], ["A", 4], ["B", 4], ["A", 4],
];
/**
 * `damping`: A, then a 0.6 s B glitch, then 15 alternating 0.4 s blocks starting and ending with B
 * (no pose is held long enough to count as a pose), then steady A and steady B. Every boundary is a
 * real pose change, so the event count is exact. Alternation must not change the displayed meme.
 */
const DAMPING_SEGMENTS = [["A", 5], ["B", 0.6], ["A", 3]];
for (let k = 0; k < 15; k++) DAMPING_SEGMENTS.push([k % 2 === 0 ? "B" : "A", 0.4]);
DAMPING_SEGMENTS.push(["A", 2], ["B", 4]);
const SCENARIO = opts.scenario ?? "steady";
if (!["steady", "damping"].includes(SCENARIO)) throw new Error(`unknown --scenario ${SCENARIO}`);
const SEGMENTS = SCENARIO === "damping" ? DAMPING_SEGMENTS : STEADY_SEGMENTS;
const POSE_IMAGE = { A: "public/samples/merkel-demo.webp", B: "public/samples/dab-demo.webp" };
const TOTAL_MS = SEGMENTS.reduce((s, [, sec]) => s + sec, 0) * 1000;
/** Mean absolute pixel difference (0-255 per channel, 32x24 thumbnail) that counts as a pose change. */
const CHANGE_THRESHOLD = 8;
const FLICKER_WARMUP_MS = 1000;
const GLITCH_TAIL_MS = 1500;

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) o[argv[i].replace(/^--/, "")] = argv[i + 1];
  return o;
}

function chromePath() {
  const candidates = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome not found; set CHROME_PATH");
  return found;
}

function buildFixture(dir) {
  const path = join(dir, `pose-${SCENARIO}-15fps.y4m`);
  if (existsSync(path)) return path;
  mkdirSync(dir, { recursive: true });
  const inputs = [];
  const parts = [];
  SEGMENTS.forEach(([pose, sec], i) => {
    inputs.push("-loop", "1", "-framerate", "15", "-t", String(sec), "-i", resolve(root, POSE_IMAGE[pose]));
    parts.push(`[${i}:v]scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=15,format=yuv420p[v${i}]`);
  });
  const concat = `${SEGMENTS.map((_, i) => `[v${i}]`).join("")}concat=n=${SEGMENTS.length}:v=1:a=0[out]`;
  execFileSync(
    "ffmpeg",
    ["-y", "-hide_banner", "-loglevel", "error", ...inputs, "-filter_complex", [...parts, concat].join(";"), "-map", "[out]", "-r", "15", "-pix_fmt", "yuv420p", path],
    { stdio: "inherit" },
  );
  return path;
}

/** Runs inside the page. Records camera frame differences, displayed swaps and metrics samples. */
function installProbe() {
  const P = (window.__probe = { frames: [], swaps: [], samples: [], attached: false, observed: false });
  const attachFrames = (video) => {
    const c = document.createElement("canvas");
    c.width = 32;
    c.height = 24;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    let prev = null;
    const step = () => {
      ctx.drawImage(video, 0, 0, 32, 24);
      const d = ctx.getImageData(0, 0, 32, 24).data;
      let diff = 0;
      if (prev) {
        let s = 0;
        for (let i = 0; i < d.length; i += 4) s += Math.abs(d[i] - prev[i]) + Math.abs(d[i + 1] - prev[i + 1]) + Math.abs(d[i + 2] - prev[i + 2]);
        diff = s / (32 * 24 * 3);
      }
      prev = d.slice();
      P.frames.push([performance.now(), Number(diff.toFixed(2))]);
      video.requestVideoFrameCallback(step);
    };
    video.requestVideoFrameCallback(step);
  };
  const observeSwaps = (visual) => {
    new MutationObserver(() => {
      const img = visual.querySelector("img");
      if (!img) return;
      const src = img.getAttribute("src");
      // A pack meme shows a blank placeholder until its thumbnail is loaded: that is not a swap.
      if (src && src.startsWith("data:")) return;
      // Pack memes use blob URLs, which differ per load: identify them by their alt text.
      const rec = { t: performance.now(), vis: null, src: src && src.startsWith("blob:") ? `pack:${img.getAttribute("alt")}` : src };
      P.swaps.push(rec);
      const mark = () => requestAnimationFrame(() => (rec.vis = performance.now()));
      if (img.complete && img.naturalWidth > 0) mark();
      else img.addEventListener("load", mark, { once: true });
    }).observe(visual, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  };
  const setup = setInterval(() => {
    const video = document.getElementById("video");
    if (!P.attached && video && video.srcObject) {
      P.attached = true;
      attachFrames(video);
    }
    const visual = document.getElementById("resultVisual");
    if (!P.observed && visual) {
      P.observed = true;
      observeSwaps(visual);
    }
    if (P.attached && P.observed) clearInterval(setup);
  }, 30);
  setInterval(() => {
    const m = window.__memeMirror?.metrics?.();
    if (!m) return;
    P.samples.push({
      t: performance.now(),
      cameraState: m.cameraState,
      inferFps: m.inferFps,
      interval: m.inferInterval,
      inferMean: m.inferMs?.mean ?? null,
      inferP95: m.inferMs?.p95 ?? null,
      searchMean: m.searchMs?.mean ?? null,
      searchP95: m.searchMs?.p95 ?? null,
      stabMean: m.stabilizeMs?.mean ?? null,
    });
  }, 500);
}

const realIndex = JSON.parse(readFileSync(join(dist, "data/index.json"), "utf8"));
const syntheticIndexJson = CATALOG_N > realIndex.templates.length ? JSON.stringify(scaledIndex(realIndex, CATALOG_N)) : null;
const mediaCache = new Map();

/** `count` entries: the real templates first, then clones with unique ids and preview paths. */
function scaledIndex(real, count) {
  const templates = Array.from({ length: count }, (_, i) => {
    if (i < real.templates.length) return real.templates[i];
    const n = i + 1;
    const src = real.templates[i % real.templates.length];
    const id = `scale-${String(n).padStart(4, "0")}`;
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = id;
    copy.name = `${src.name} ${n}`;
    copy.family = id;
    copy.aliases = [];
    copy.formerIds = [];
    copy.image = { ...src.image, preview: `media/${id}.webp`, thumb: `media/${id}-thumb.webp` };
    // Reference images are unique per entry too: validateIndex rejects a reference preview that repeats.
    copy.references = (src.references ?? []).map((ref, k) => ({
      ...ref,
      image: { ...ref.image, preview: `media/${id}-ref${k}.webp`, ...(ref.image?.thumb ? { thumb: `media/${id}-ref${k}-thumb.webp` } : {}) },
    }));
    return copy;
  });
  return { ...real, templates, counts: { ...real.counts, templates: count, cameraReady: count } };
}

/** Bytes for a clone's preview/thumb: the bytes of the real template it copies. Served from memory. */
function scaledMediaBytes(url) {
  // scale-NNNN[-refK][-thumb].webp: clone n copies source template (n-1) % 25; refK is its k-th reference image.
  const m = url.match(/\/media\/scale-(\d+)(?:-ref(\d+))?(-thumb)?\.webp(?:\?|$)/);
  if (!m) return null;
  const base = realIndex.templates[(Number(m[1]) - 1) % realIndex.templates.length];
  let rel;
  if (m[2] !== undefined) {
    const ref = base.references?.[Number(m[2])];
    if (!ref) return null;
    rel = m[3] ? ref.image.thumb ?? ref.image.preview : ref.image.preview;
  } else {
    rel = m[3] ? base.image.thumb : base.image.preview;
  }
  if (!mediaCache.has(rel)) mediaCache.set(rel, readFileSync(join(dist, rel)));
  return mediaCache.get(rel);
}

/** Empties this origin's IndexedDB and localStorage, so a pack run starts from an empty pack. */
async function clearOrigin(page, url) {
  const client = await page.createCDPSession();
  await client.send("Storage.clearDataForOrigin", { origin: new URL(url).origin, storageTypes: "indexeddb,local_storage" });
}

/** Imports the catalog's own previews through the pack dialog, then copies the records to PACK_N in IndexedDB. */
async function seedPack(page, server) {
  const previews = realIndex.templates.map((t) => ({
    url: new URL(t.image.preview.replace(/^\//, ""), server.url).href,
    fileName: `${t.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.${t.image.preview.split(".").pop()}`,
  }));
  await page.evaluate(async (list) => {
    const out = [];
    for (const item of list) {
      const blob = await (await fetch(item.url)).blob();
      out.push(new File([blob], item.fileName, { type: blob.type }));
    }
    window.__seedFiles = out;
  }, previews);
  await page.click("#packBtn");
  await page.waitForSelector("#packDialog[open]", { timeout: 10_000 });
  await page.evaluate(() => {
    const input = document.querySelector("#packFiles");
    const dt = new DataTransfer();
    for (const f of window.__seedFiles) dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForFunction(() => /^Бэлэн\./.test(document.querySelector("#packStatus")?.textContent ?? ""), { timeout: 300_000, polling: 250 });
  if (PACK_N > previews.length) {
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
      let count = items.length;
      for (let k = 1; count < target; k++) {
        for (const meta of items) {
          if (count >= target) break;
          tx.objectStore("items").put({ ...meta, sha: `${meta.sha}-copy${k}`, name: `${meta.name} ${k + 1}`, createdAt: meta.createdAt + k });
          const thumb = thumbs.get(meta.sha);
          if (thumb) tx.objectStore("thumbs").put({ sha: `${meta.sha}-copy${k}`, type: thumb.type, data: thumb.data });
          count++;
        }
      }
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    }, PACK_N);
    await page.reload({ waitUntil: "networkidle2", timeout: 180_000 });
    await page.waitForSelector("#startBtn", { timeout: 60_000 });
  }
  // The import dialog would cover the start button. A reload has already closed it.
  if (await page.$eval("#packDialog", (d) => d.open)) await page.click("#packClose");
  await page.waitForFunction((n) => window.__memeMirror?.metrics().packMemes === n, { timeout: 120_000 }, PACK_N);
}

async function runOnce(browser, server, fixture, query) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const media = { total: 0, distinct: new Set() };
  // Page crash or error events, reported if the run fails (puppeteer's wrapper error hides them).
  let crash = null;
  page.on("error", (e) => {
    crash = e.message;
  });
  if (MEDIA_DELAY_MS > 0 || CATALOG_N > 0) {
    // MEDIA_DELAY_MS: meme previews arrive late (slower image network). CATALOG_N: in-memory index with N entries.
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (syntheticIndexJson && url.includes("/data/index.json")) {
        req.respond({ status: 200, contentType: "application/json", body: syntheticIndexJson }).catch(() => {});
        return;
      }
      const isMedia = url.includes("/media/");
      if (isMedia) {
        media.total++;
        media.distinct.add(url);
      }
      const send = () => {
        const bytes = scaledMediaBytes(url);
        if (bytes) req.respond({ status: 200, contentType: "image/webp", body: bytes }).catch(() => {});
        else req.continue().catch(() => {});
      };
      if (isMedia && MEDIA_DELAY_MS > 0) setTimeout(send, MEDIA_DELAY_MS);
      else send();
    });
  }
  if (PACK_N > 0) await clearOrigin(page, server.url);
  const target = new URL(server.url);
  target.search = query;
  await page.goto(target.href, { waitUntil: "networkidle2", timeout: 180_000 });
  await page.waitForSelector("#startBtn", { timeout: 60_000 });
  if (PACK_N > 0) await seedPack(page, server);
  await page.evaluate(installProbe);
  await page.click("#startBtn");
  try {
    await page.waitForFunction(
      (ms) => {
        const f = window.__probe?.frames;
        return !!f && f.length > 1 && f[f.length - 1][0] - f[0][0] > ms;
      },
      { polling: 500, timeout: 240_000 },
      TOTAL_MS + 2500,
    );
  } catch (e) {
    const cause = e.cause?.message ?? e.cause ?? "";
    throw new Error(`${e.message} | cause: ${String(cause).split("\n")[0]} | pageErrors: ${errors.slice(0, 3).join(" / ")} | crash: ${crash}`);
  }
  const data = await page.evaluate(() => ({ frames: window.__probe.frames, swaps: window.__probe.swaps, samples: window.__probe.samples }));
  const finalMetrics = await page.evaluate(() => {
    const m = window.__memeMirror.metrics();
    return { cameraState: m.cameraState, visionMode: m.visionMode, delegate: m.backend, templates: m.templates, cameraReady: m.cameraReady, loadMs: m.loadMs, vectorCatalogReady: m.vectorCatalogReady };
  });
  await page.close();
  const mediaRequests = {
    total: media.total,
    distinct: media.distinct.size,
    cloneDistinct: [...media.distinct].filter((u) => /\/media\/scale-/.test(u)).length,
  };
  return { ...data, errors, finalMetrics, mediaRequests, fixture: basename(fixture) };
}

function templateNames(distDir) {
  const index = JSON.parse(readFileSync(join(distDir, "data/index.json"), "utf8"));
  const map = new Map();
  for (const t of index.templates) map.set(basename(t.image.preview), t.name);
  return (src) => (src ? map.get(basename(src)) ?? basename(src) : null);
}

/** Pose-change times: first frame of each run of frames whose difference crosses the threshold. */
function poseEvents(frames) {
  const events = [];
  for (let i = 0; i < frames.length; i++) {
    const prev = i ? frames[i - 1][1] : 0;
    if (frames[i][1] >= CHANGE_THRESHOLD && prev < CHANGE_THRESHOLD) events.push(frames[i][0]);
  }
  return events;
}

function mean(xs) {
  const v = xs.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}
function pct(xs, p) {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  return v[Math.min(v.length - 1, Math.floor((p / 100) * v.length))];
}

function analyzeRun(run, nameOf) {
  const { frames, swaps, samples } = run;
  const notes = [];
  if (frames.length < 2) return { valid: false, notes: ["no camera frames"] };
  const t0 = frames[0][0];
  const events = poseEvents(frames);
  const expected = SEGMENTS.length - 1;
  if (events.length !== expected) notes.push(`pose changes detected ${events.length}, expected ${expected}`);
  const valid = events.length === expected;
  if (!valid) return { valid, notes, eventCount: events.length };

  const segStart = [t0, ...events];
  const segEnd = [...events, t0 + TOTAL_MS];
  const displayedAt = (t) => {
    let src = null;
    for (const s of swaps) {
      if (s.t <= t) src = s.src;
      else break;
    }
    return src;
  };
  const settled = SEGMENTS.map((_, j) => displayedAt(segEnd[j] - 1));
  const targetA = settled[0];
  const targetB = settled[3];

  // Latency: pose change to the settled meme of the new pose, first visible swap.
  const latency = [];
  const latencyMut = [];
  const perTransition = [];
  for (let j = 3; j < SEGMENTS.length; j++) {
    const target = settled[j];
    const hit = swaps.find((s) => s.t >= segStart[j] && s.src === target && s.t <= segEnd[j] && s.vis != null);
    const lat = hit ? hit.vis - segStart[j] : NaN;
    const latM = hit ? hit.t - segStart[j] : NaN;
    latency.push(lat);
    latencyMut.push(latM);
    perTransition.push({ seg: j, pose: SEGMENTS[j][0], target: nameOf(target), latencyMs: round(lat), latencyMutMs: round(latM) });
  }

  // Glitch: a 0.2 s B frame inside A must not switch the displayed meme.
  const glitchEnd = segEnd[1] + GLITCH_TAIL_MS;
  const glitchSwaps = swaps.filter((s) => s.t >= segStart[1] && s.t <= glitchEnd);
  const falseSwitches = glitchSwaps.filter((s) => s.src === targetB).length;

  // Flicker: displayed-meme changes in steady windows (after the first second of each pose).
  let changes = 0;
  let windowMs = 0;
  const windows = [];
  for (let j = 0; j < SEGMENTS.length; j++) {
    if (j === 1) continue; // glitch measured separately
    let a = segStart[j] + FLICKER_WARMUP_MS;
    if (j === 0) {
      const firstA = swaps.find((s) => s.src === targetA && s.vis != null);
      if (!firstA) continue;
      a = Math.max(a, firstA.t + FLICKER_WARMUP_MS);
    }
    const b = segEnd[j];
    if (b <= a) continue;
    windows.push([a, b]);
    windowMs += b - a;
    let prevSrc = displayedAt(a);
    for (const s of swaps) {
      if (s.t < a) continue;
      if (s.t > b) break;
      if (s.src !== prevSrc) changes++;
      prevSrc = s.src;
    }
  }
  const flickerPer10s = windowMs ? (changes / windowMs) * 10000 : NaN;

  // Cadence/metrics from the 0.5 s samples: steady windows versus transition windows.
  const inSteady = (t) => windows.some(([a, b]) => t >= a && t <= b);
  const inTransition = (t) => segStart.slice(3).some((s) => t >= s && t <= s + FLICKER_WARMUP_MS);
  const pick = (pred) => samples.filter((x) => pred(x.t) && x.cameraState === "live");
  const cad = (xs) => ({
    n: xs.length,
    inferFps: round(mean(xs.map((x) => x.inferFps))),
    interval: round(mean(xs.map((x) => x.interval))),
    inferMean: round(mean(xs.map((x) => x.inferMean))),
    inferP95: round(mean(xs.map((x) => x.inferP95))),
    searchMean: round(mean(xs.map((x) => x.searchMean))),
    searchP95: round(mean(xs.map((x) => x.searchP95))),
    stabMean: round(mean(xs.map((x) => x.stabMean))),
  });
  const cadence = { steady: cad(pick(inSteady)), transition: cad(pick(inTransition)) };

  return {
    valid,
    notes,
    eventCount: events.length,
    targetA: nameOf(targetA),
    targetB: nameOf(targetB),
    latencyMs: latency.map(round),
    latencyMutMs: latencyMut.map(round),
    perTransition,
    missed: latency.filter((x) => !Number.isFinite(x)).length,
    glitch: { falseSwitches, swapsInWindow: glitchSwaps.length },
    flicker: { changes, windowSeconds: round(windowMs / 1000), per10s: round(flickerPer10s) },
    // Diagnostic only: every displayed change (ms after the first frame, meme name).
    swapLog: swaps.map((s) => [round(s.t - frames[0][0]), nameOf(s.src)]),
    cadence,
    errors: run.errors,
    finalMetrics: run.finalMetrics,
    mediaRequests: run.mediaRequests ?? null,
  };
}

const round = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);

/** Camera frame rate and pose-change times (ms after the first frame) as measured, to check the fixture timing. */
function timelineOf(run, events) {
  const f = run.frames;
  const spanMs = f.length > 1 ? f[f.length - 1][0] - f[0][0] : 0;
  return {
    cameraFps: spanMs ? round((f.length - 1) / (spanMs / 1000)) : null,
    eventsMs: events.map((t) => round(t - f[0][0])),
  };
}

/** Damping scenario: glitch false switches, display changes during the alternation, steady flicker, return latency. */
function analyzeDamping(run, nameOf) {
  const { frames, swaps } = run;
  if (frames.length < 2) return { valid: false, notes: ["no camera frames"] };
  const t0 = frames[0][0];
  const expected = SEGMENTS.length - 1;
  const all = poseEvents(frames);
  // The fake camera loops after the fixture ends, which makes one more pose change near TOTAL_MS. Only that is allowed.
  const loopBack = all.length > expected && all[expected] >= t0 + TOTAL_MS - 500;
  const events = all.slice(0, expected);
  if (all.length !== expected && !(all.length === expected + 1 && loopBack)) {
    return { valid: false, eventCount: all.length, notes: [`pose changes detected ${all.length}, expected ${expected}`] };
  }
  const segStart = [t0, ...events];
  // The last segment ends where the camera loops back (measured), not at the nominal total.
  const segEnd = [...events, loopBack ? all[expected] : t0 + TOTAL_MS];
  const displayedAt = (t) => {
    let src = null;
    for (const s of swaps) {
      if (s.t <= t) src = s.src;
      else break;
    }
    return src;
  };
  const last = SEGMENTS.length - 1;
  const targetA = displayedAt(segEnd[0] - 1);
  const targetB = displayedAt(segEnd[last] - 1);

  // Glitch: segment 1 is 0.6 s of B inside A; any swap to the settled B meme is a false switch.
  const glitchSwaps = swaps.filter((s) => s.t >= segStart[1] && s.t <= segEnd[1] + GLITCH_TAIL_MS);
  const falseSwitches = glitchSwaps.filter((s) => s.src === targetB).length;

  // Alternation: segments 3..last-2. Every displayed change here is flicker.
  const altFrom = segStart[3];
  const altTo = segEnd[last - 2];
  let jitterChanges = 0;
  let prev = displayedAt(altFrom);
  for (const s of swaps) {
    if (s.t < altFrom) continue;
    if (s.t > altTo) break;
    if (s.src !== prev) jitterChanges++;
    prev = s.src;
  }

  // Steady flicker: A (start), A after glitch, A after alternation, B at the end; first second of each excluded.
  let changes = 0;
  let windowMs = 0;
  for (const j of [0, 2, last - 1, last]) {
    let a = segStart[j] + FLICKER_WARMUP_MS;
    if (j === 0) {
      const firstA = swaps.find((s) => s.src === targetA && s.vis != null);
      if (!firstA) continue;
      a = Math.max(a, firstA.t + FLICKER_WARMUP_MS);
    }
    const b = segEnd[j];
    if (b <= a) continue;
    windowMs += b - a;
    let p = displayedAt(a);
    for (const s of swaps) {
      if (s.t < a) continue;
      if (s.t > b) break;
      if (s.src !== p) changes++;
      p = s.src;
    }
  }

  // Wrong meme: ms (sampled every 25 ms) in which the displayed meme is not the pose's meme,
  // in the steady A after the alternation and in the steady B at the end.
  const wrongMs = (from, to, target) => {
    let ms = 0;
    for (let t = from; t < to; t += 25) if (displayedAt(t) !== target) ms += 25;
    return ms;
  };
  const wrongMsA2 = wrongMs(segStart[last - 1], segEnd[last - 1], targetA);
  const wrongMsB4 = wrongMs(segStart[last], segEnd[last], targetB);
  // Latency to the steady B: first visible B after its segment starts (0 if already shown).
  let latencyB4Ms = 0;
  if (displayedAt(segStart[last]) !== targetB) {
    const hit = swaps.find((s) => s.t >= segStart[last] && s.src === targetB && s.vis != null);
    latencyB4Ms = hit ? round(hit.vis - segStart[last]) : null;
  }

  return {
    valid: true,
    notes: [],
    targetA: nameOf(targetA),
    targetB: nameOf(targetB),
    glitch: { falseSwitches, swapsInWindow: glitchSwaps.length },
    jitter: { changes: jitterChanges, seconds: round((altTo - altFrom) / 1000) },
    flicker: { changes, windowSeconds: round(windowMs / 1000), per10s: round(windowMs ? (changes / windowMs) * 10000 : NaN) },
    wrongMsA2,
    wrongMsB4,
    latencyB4Ms,
    timeline: timelineOf(run, events),
    // Diagnostic only: every displayed change (ms after the first frame, meme name) and the probe samples.
    swapLog: swaps.map((s) => [round(s.t - t0), nameOf(s.src)]),
    samples: run.samples ?? null,
    errors: run.errors,
    finalMetrics: run.finalMetrics,
    mediaRequests: run.mediaRequests ?? null,
  };
}

function summarizeDamping(results) {
  const ok = results.filter((r) => r.valid);
  const jit = ok.map((r) => r.jitter.changes);
  const latB = ok.map((r) => (r.latencyB4Ms == null ? NaN : r.latencyB4Ms));
  return {
    validRuns: ok.length,
    totalRuns: results.length,
    falseSwitchesTotal: ok.reduce((a, r) => a + r.glitch.falseSwitches, 0),
    jitterChangesPerRun: jit,
    jitterChangesMean: round(mean(jit)),
    jitterSeconds: ok[0]?.jitter.seconds ?? null,
    wrongMsA2PerRun: ok.map((r) => r.wrongMsA2),
    wrongMsB4PerRun: ok.map((r) => r.wrongMsB4),
    flickerPer10sMean: round(mean(ok.map((r) => r.flicker.per10s))),
    latencyB4MeanMs: round(mean(latB)),
    missed: latB.filter((x) => !Number.isFinite(x)).length,
  };
}

function summarize(results) {
  const ok = results.filter((r) => r.valid);
  const lat = ok.flatMap((r) => r.latencyMs).map((x) => (x == null ? NaN : x));
  const latMut = ok.flatMap((r) => r.latencyMutMs).map((x) => (x == null ? NaN : x));
  const flick = ok.map((r) => r.flicker.per10s);
  const fs = ok.map((r) => r.glitch.falseSwitches);
  const steady = ok.map((r) => r.cadence.steady);
  return {
    validRuns: ok.length,
    totalRuns: results.length,
    transitions: lat.length,
    missed: lat.filter((x) => !Number.isFinite(x)).length,
    latencyMeanMs: round(mean(lat)),
    latencyP50Ms: round(pct(lat, 50)),
    latencyP90Ms: round(pct(lat, 90)),
    latencyMaxMs: round(Math.max(...lat.filter(Number.isFinite))),
    latencyMutMeanMs: round(mean(latMut)),
    flickerPer10sMean: round(mean(flick)),
    falseSwitchesTotal: fs.reduce((a, b) => a + b, 0),
    steadyInferFpsMean: round(mean(steady.map((c) => c.inferFps))),
    steadyInferMeanMs: round(mean(steady.map((c) => c.inferMean))),
    steadySearchMeanMs: round(mean(steady.map((c) => c.searchMean))),
    steadySearchP95Ms: round(mean(steady.map((c) => c.searchP95))),
  };
}

const fixture = buildFixture(scratch);
const server = await startPagesServer({ dist, base, port });
const nameOf = templateNames(dist);
let browser;
let browserVersion = null;
const results = [];
const environment = {
  headless: true,
  graphics: "SwiftShader",
  cpu: cpus()[0]?.model ?? null,
  logicalCpus: cpus().length,
  os: `${platform()} ${release()}`,
  fixtureSha256: createHash("sha256").update(readFileSync(fixture)).digest("hex"),
  indexHtmlSha256: createHash("sha256").update(readFileSync(join(dist, "index.html"))).digest("hex"),
};
/** Writes the JSON after every run, so a crash later in the sequence cannot lose finished runs. */
const emit = () => {
  const summarizeRuns = SCENARIO === "damping" ? summarizeDamping : summarize;
  const byCase = Object.fromEntries(cases.map((query) => [query, summarizeRuns(results.filter((r) => r.query === query))]));
  const summary = opts.cases ? byCase : byCase[""];
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      { label, scenario: SCENARIO, dist, environment: { ...environment, browserVersion }, mediaDelayMs: MEDIA_DELAY_MS, catalogEntries: CATALOG_N || realIndex.templates.length, pack: PACK_N, generatedAt: new Date().toISOString(), segments: SEGMENTS, changeThreshold: CHANGE_THRESHOLD, summary, runs: results },
      null,
      1,
    ),
  );
  return summary;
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
      `--use-file-for-fake-video-capture=${fixture}`,
      "--use-gl=swiftshader",
      "--enable-unsafe-swiftshader",
      "--mute-audio",
    ],
  });
  browserVersion = await browser.version();
  for (const query of cases) for (let r = 0; r < runs; r++) {
    const before = loadavg();
    let raw = null;
    let failure = null;
    // One retry: a page can lose its frame mid-run. Pages left by a failed attempt are closed first,
    // so they cannot load the CPU of the next run.
    for (let attempt = 1; attempt <= 2 && !raw; attempt++) {
      try {
        raw = await runOnce(browser, server, fixture, query);
      } catch (e) {
        failure = `attempt ${attempt}: ${String(e?.message ?? e).split("\n")[0]}`;
        process.stdout.write(`run ${r + 1} failed (${failure})\n`);
        for (const p of await browser.pages()) if (p.url().startsWith(server.url)) await p.close().catch(() => {});
      }
    }
    const analyzed = raw
      ? SCENARIO === "damping"
        ? analyzeDamping(raw, nameOf)
        : analyzeRun(raw, nameOf)
      : { valid: false, notes: [`run failed: ${failure}`] };
    results.push({ query, ...analyzed, machineLoad: { before, after: loadavg() }, ...(opts.cases && raw ? { raw } : {}) });
    process.stdout.write(
      `run ${r + 1}: valid=${analyzed.valid} latency=${JSON.stringify(analyzed.latencyMs ?? null)} flicker/10s=${analyzed.flicker?.per10s ?? "-"} falseSwitches=${analyzed.glitch?.falseSwitches ?? "-"} jitter=${analyzed.jitter?.changes ?? "-"}\n`,
    );
    if (analyzed.notes?.length) process.stdout.write(`  notes: ${analyzed.notes.join("; ")}\n`);
    emit();
  }
} finally {
  if (browser) await browser.close();
  await server.close();
}
const summary = emit();
process.stdout.write(`${label}: ${JSON.stringify(summary)}\nwrote ${out}\n`);
