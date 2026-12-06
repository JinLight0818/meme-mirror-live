#!/usr/bin/env node
/**
 * Community pack (hotlink from Imgflip and memegen.link) on the built site, with fake-camera video.
 *
 *  1. Verified first: on the Merkel fixture (a verified pose) no community meme is shown.
 *  2. A pose with no eligible verified meme (still lower-body crop of a demo photo) shows
 *     community memes, the image comes from its site, and the link back to that site is shown.
 *  3. pack.json missing: fail closed to the verified catalog, and the camera still runs.
 *  4. removals.json missing: fail closed, no community memes.
 *  5. removals.json lists one id: that meme is not searched.
 *  6. A community image that fails (404) leaves the session search, and it does not come back.
 *  7. Privacy: every request in these runs is a GET to this site or to a community host, with no body.
 *
 * The community images are answered by the test itself (a local demo photo, or a 404), so the
 * run does not depend on network access to Imgflip. The still fixture is built from
 * public/samples/dab-demo.webp (CC BY-SA 4.0), with its face cropped out.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(process.env.E2E_DIST || resolve(root, "dist"));
const base = process.env.TEST_BASE || "/meme-mirror-live/";
const port = Number(process.env.COMMUNITY_E2E_PORT || 4251);
const merkelVideo = process.env.FAKE_VIDEO || "/tmp/meme-mirror-fake-camera.y4m";
const stillVideo = process.env.COMMUNITY_STILL_VIDEO || join(tmpdir(), "meme-mirror-community-still.y4m");
const COMMUNITY_HOSTS = new Set(["i.imgflip.com", "imgflip.com", "api.memegen.link"]);
/**
 * On the verified Merkel pose, the largest share of camera frames that may show a community meme.
 * Chosen with the verified bonus of 13 (docs/blended-ranking.md): 0% shown in 120 samples there.
 */
const VERIFIED_POSE_MAX_COMMUNITY_SHARE = 0.05;
const failures = [];
const notes = {};

const expectedPack = JSON.parse(readFileSync(resolve(root, "public/data/pack.json"), "utf8"));
const expectedCount = expectedPack.items.length;
const firstId = expectedPack.items[0].id;
const communityBytes = readFileSync(resolve(root, "public/samples/dab-demo.webp"));

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome not found; set CHROME_PATH");
  return found;
}

function ensureVideos() {
  if (!existsSync(merkelVideo)) {
    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-loop", "1", "-i", resolve(root, "public/samples/merkel-demo.webp"), "-t", "12",
        "-vf", "scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2", "-r", "15", "-pix_fmt", "yuv420p", merkelVideo],
      { stdio: "inherit" },
    );
  }
  if (!existsSync(stillVideo)) {
    execFileSync(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-loop", "1", "-i", resolve(root, "public/samples/dab-demo.webp"), "-t", "25",
        "-vf", "crop=iw:ih*0.45:0:ih*0.55,scale=640:480:force_original_aspect_ratio=decrease,pad=640:480:(ow-iw)/2:(oh-ih)/2", "-r", "15", "-pix_fmt", "yuv420p", stillVideo],
      { stdio: "inherit" },
    );
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(read, ok, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await read();
    if (ok(last)) return last;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify(last)}`);
}

const readMetrics = (page) =>
  page.evaluate(() => {
    const m = window.__memeMirror?.metrics?.();
    if (!m) return null;
    return {
      searchFrames: m.searchFrames,
      communityPoolFrames: m.communityPoolFrames,
      communityShownFrames: m.communityShownFrames,
      communityScoreMean: m.communityScoreMean,
      communityLoaded: m.communityLoaded,
      communityReason: m.communityReason,
      communityUnavailable: m.communityUnavailable,
      communityUnavailableIds: m.communityUnavailableIds,
      communitySearchable: m.communitySearchable,
      resultId: m.resultId,
    };
  });

const readDisplay = (page) =>
  page.evaluate(() => {
    const img = document.querySelector("#resultVisual img");
    return {
      title: document.querySelector("#resultContent .result-title")?.textContent ?? "",
      imgSrc: img?.getAttribute("src") ?? "",
      imgOk: !!img && img.complete && img.naturalWidth > 0,
      creditHidden: document.querySelector("#simpleCredit")?.hidden ?? null,
      sourceHidden: document.querySelector("#simpleSource")?.hidden ?? null,
      sourceHref: document.querySelector("#simpleSource")?.getAttribute("href") ?? "",
      noteHidden: document.querySelector("#simpleSourceNote")?.hidden ?? null,
    };
  });

/** One page with the camera started. `scenario` decides how the community and pack files are answered. */
async function openCamera(browser, server, scenario, served) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    route(req, scenario, served, server).catch(() => {});
  });
  await page.goto(server.url, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 60_000 });
  await page.click("#startBtn");
  await page.waitForFunction(
    () =>
      document.querySelector("#cameraBadgeText")?.textContent?.includes("асаалттай") ||
      document.querySelector("#statusLine")?.classList.contains("is-error"),
    { timeout: 120_000 },
  );
  const camera = await page.$eval("#cameraBadgeText", (el) => el.textContent);
  if (!camera.includes("асаалттай")) failures.push(`camera did not start: ${camera}`);
  return page;
}

async function route(req, scenario, served, server) {
  const url = new URL(req.url());
  const method = req.method();
  const hasBody = !!req.postData();
  if (COMMUNITY_HOSTS.has(url.hostname)) {
    served.community.push(url.href);
    if (method !== "GET" || hasBody) served.bad.push(`${method} ${url.href}`);
    if (scenario.community === "fail") return req.respond({ status: 404, contentType: "text/plain", body: "not found" });
    return req.respond({ status: 200, contentType: "image/webp", body: communityBytes });
  }
  if (url.origin !== server.origin) {
    served.other.push(`${method} ${url.href}`);
    return req.abort();
  }
  if (method !== "GET" || hasBody) served.bad.push(`${method} ${url.href}`);
  if (url.pathname.endsWith("/data/pack.json") && scenario.pack === "missing") {
    return req.respond({ status: 404, contentType: "text/plain", body: "missing" });
  }
  if (url.pathname.endsWith("/data/removals.json")) {
    if (scenario.removals === "missing") return req.respond({ status: 404, contentType: "text/plain", body: "missing" });
    if (scenario.removeId) {
      return req.respond({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ schemaVersion: 1, removed: [{ id: scenario.removeId, date: "2026-12-05", reason: "e2e" }] }),
      });
    }
  }
  return req.continue();
}

ensureVideos();
const server = await startPagesServer({ dist, base, port });
server.origin = new URL(server.url).origin;
const served = { community: [], other: [], bad: [] };

try {
  // 1. Verified first, on the verified Merkel pose.
  {
    const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: fakeCameraArgs(merkelVideo) });
    try {
      const page = await openCamera(browser, server, { pack: "ok", removals: "ok", community: "ok" }, served);
      const m = await until(() => readMetrics(page), (x) => x && x.searchFrames >= 40, 120_000, "40 camera frames");
      if (m.communityReason !== "ok") failures.push(`pack not loaded: ${m.communityReason}`);
      if (m.communityLoaded !== expectedCount) failures.push(`community loaded ${m.communityLoaded}, pack has ${expectedCount}`);
      if (m.communitySearchable !== expectedCount) failures.push(`community searchable ${m.communitySearchable}, expected ${expectedCount}`);
      // Community candidates are always ranked (the pool is not empty); what must stay rare is what is shown.
      const shownShare = m.searchFrames ? m.communityShownFrames / m.searchFrames : 1;
      if (shownShare > VERIFIED_POSE_MAX_COMMUNITY_SHARE) {
        failures.push(
          `community shown on a verified pose: ${m.communityShownFrames} of ${m.searchFrames} frames (limit ${VERIFIED_POSE_MAX_COMMUNITY_SHARE * 100}%)`,
        );
      }
      const d = await readDisplay(page);
      if (d.title !== "Merkel-Raute") failures.push(`verified Merkel should win, got ${d.title || "(none)"}`);
      notes.verifiedPose = {
        frames: m.searchFrames,
        communityPoolFrames: m.communityPoolFrames,
        communityShownFrames: m.communityShownFrames,
        limit: VERIFIED_POSE_MAX_COMMUNITY_SHARE,
        title: d.title,
      };
      await page.close();
    } finally {
      await browser.close();
    }
  }

  // 2-6. Still pose with no eligible verified meme.
  {
    const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: fakeCameraArgs(stillVideo) });
    try {
      // 2. Community memes are shown, from their site, with the link.
      const page = await openCamera(browser, server, { pack: "ok", removals: "ok", community: "ok" }, served);
      const m = await until(() => readMetrics(page), (x) => x && x.communityShownFrames >= 20, 180_000, "20 community frames");
      const d = await until(
        () => readDisplay(page),
        (x) => /^https:\/\/(i\.imgflip\.com|imgflip\.com|api\.memegen\.link)\//.test(x.imgSrc),
        30_000,
        "a community meme on screen",
      );
      // The link goes to the site the image came from, so the imgflip and memegen memes each link back correctly.
      const siteUrl = d.imgSrc.startsWith("https://api.memegen.link/") ? "https://memegen.link" : "https://imgflip.com";
      if (!d.imgOk) failures.push("community meme image did not load on screen");
      if (d.creditHidden !== true) failures.push("licence button is shown for a community meme");
      if (d.sourceHidden !== false || d.sourceHref !== siteUrl) failures.push(`link back to ${siteUrl} missing: ${JSON.stringify(d)}`);
      if (d.noteHidden !== false) failures.push("the community loading note is not shown next to the link");
      notes.stillPose = {
        frames: m.searchFrames,
        communityPoolShare: +(m.communityPoolFrames / m.searchFrames).toFixed(3),
        communityShownShare: +(m.communityShownFrames / m.searchFrames).toFixed(3),
        communityScoreMean: m.communityScoreMean,
        title: d.title,
      };
      await page.close();

      // 6. A community image that fails leaves the session search, and does not come back.
      const failPage = await openCamera(browser, server, { pack: "ok", removals: "ok", community: "fail" }, served);
      const failed = await until(() => readMetrics(failPage), (x) => x && x.communityUnavailable >= 1, 180_000, "a failed community image");
      const failedAt = failed.searchFrames;
      const seen = [];
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const s = await readMetrics(failPage);
        if (s && s.searchFrames >= failedAt + 5) {
          seen.push(s.resultId);
          if (typeof s.resultId === "string" && s.communityUnavailableIds.includes(s.resultId)) {
            failures.push(`a failed community meme came back: ${s.resultId}`);
            break;
          }
        }
        await sleep(250);
      }
      const after = await readMetrics(failPage);
      if (after.communitySearchable !== after.communityLoaded - after.communityUnavailable) {
        failures.push(`searchable ${after.communitySearchable} != loaded ${after.communityLoaded} - failed ${after.communityUnavailable}`);
      }
      notes.failedImage = { failedIds: after.communityUnavailableIds.length, frames: after.searchFrames, samplesAfter: seen.length };
      await failPage.close();

      // 3. pack.json missing: verified catalog alone, the camera still runs.
      const packPage = await openCamera(browser, server, { pack: "missing", removals: "ok", community: "ok" }, served);
      const p = await until(() => readMetrics(packPage), (x) => x && x.searchFrames >= 20, 120_000, "20 frames without a pack");
      if (p.communityReason !== "unavailable") failures.push(`pack missing: reason ${p.communityReason}`);
      if (p.communityLoaded !== 0 || p.communitySearchable !== 0) failures.push(`pack missing: loaded ${p.communityLoaded}`);
      if (p.communityPoolFrames !== 0) failures.push(`pack missing: community pool ran ${p.communityPoolFrames} times`);
      notes.packMissing = { frames: p.searchFrames, reason: p.communityReason };
      await packPage.close();

      // 4. removals.json missing: fail closed.
      const remPage = await openCamera(browser, server, { pack: "ok", removals: "missing", community: "ok" }, served);
      const r = await until(() => readMetrics(remPage), (x) => x && x.searchFrames >= 20, 120_000, "20 frames without removals");
      if (r.communityReason !== "removals-unavailable") failures.push(`removals missing: reason ${r.communityReason}`);
      if (r.communityLoaded !== 0) failures.push(`removals missing: loaded ${r.communityLoaded}`);
      notes.removalsMissing = { frames: r.searchFrames, reason: r.communityReason };
      await remPage.close();

      // 5. One id listed in removals.json is not searched.
      const oneRemoved = await openCamera(browser, server, { pack: "ok", removals: "ok", removeId: firstId, community: "ok" }, served);
      const o = await until(() => readMetrics(oneRemoved), (x) => x && x.searchFrames >= 40, 180_000, "40 frames with one removal");
      if (o.communityLoaded !== expectedCount - 1) failures.push(`one removal: loaded ${o.communityLoaded}, expected ${expectedCount - 1}`);
      const shownIds = [];
      for (let i = 0; i < 20; i++) {
        const s = await readMetrics(oneRemoved);
        shownIds.push(s.resultId);
        await sleep(250);
      }
      if (shownIds.includes(firstId)) failures.push(`removed meme ${firstId} was shown`);
      notes.oneRemoved = { loaded: o.communityLoaded, removedId: firstId };
      await oneRemoved.close();
    } finally {
      await browser.close();
    }
  }

  // 7. Privacy: only GETs to this site or to a community host, no request bodies.
  if (served.other.length) failures.push(`requests to other hosts: ${served.other.slice(0, 5).join(", ")}`);
  if (served.bad.length) failures.push(`non-GET or request body: ${served.bad.slice(0, 5).join(", ")}`);
  notes.privacy = { communityRequests: served.community.length, otherRequests: served.other.length, nonGetOrBody: served.bad.length };
  if (!served.community.length) failures.push("no community image was requested: the community path did not run");
} finally {
  await server.close();
}

console.log(JSON.stringify({ expectedCount, notes, failures }, null, 2));
if (failures.length) {
  console.error(`Community pack E2E FAILED: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log("Community pack E2E OK");

function fakeCameraArgs(video) {
  return [
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-video-capture=${video}`,
    "--use-gl=swiftshader",
    "--enable-unsafe-swiftshader",
    "--mute-audio",
  ];
}
