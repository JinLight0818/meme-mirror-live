#!/usr/bin/env node
/**
 * Camera ranking measurement on a deterministic fake camera, one run per call.
 * Counts come from the app's per-frame counters (metrics()); the meme on screen is
 * also sampled once per second. Also counts requests to Imgflip while it runs.
 *
 * Usage:
 *   node scripts/measure-community-share.mjs --fixture <video.y4m> [--dist dist] [--seconds 60]
 *     [--label name] [--out result.json] [--port 4241]
 *   APP_QUERY sets the page query, e.g. APP_QUERY='?engine=v2'; the result records the query and the
 *   engine the app reports (vectorCatalogReady is only meaningful for engine=v2).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "./pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const fixture = arg("--fixture", "");
if (!fixture || !existsSync(fixture)) throw new Error("--fixture <video.y4m> is required and must exist");
const dist = resolve(root, arg("--dist", "dist"));
const seconds = Number(arg("--seconds", "60"));
const port = Number(arg("--port", "4241"));
const label = arg("--label", "");
const outPath = resolve(root, arg("--out", "camera-ranking.json"));
const chrome = process.env.CHROME_PATH || "/usr/bin/google-chrome";

const summary = (s) => (s && s.n ? { n: s.n, mean: Number(s.mean.toFixed(2)), p95: Number(s.p95.toFixed(2)) } : null);
/** Image hosts of the community pack (COMMUNITY_SITES in src/community-pack.ts). */
const COMMUNITY_HOSTS = new Set(["i.imgflip.com", "imgflip.com", "api.memegen.link"]);
const count = (ids) => ids.reduce((acc, id) => ((acc[id] = (acc[id] ?? 0) + 1), acc), {});

// Names and signals come from the build that was measured, so the report can say which meme won.
const indexJson = JSON.parse(readFileSync(join(dist, "data", "index.json"), "utf8"));
const packJson = JSON.parse(readFileSync(join(dist, "data", "pack.json"), "utf8"));
const names = new Map();
for (const t of indexJson.templates ?? []) names.set(t.id, t.name ?? t.title ?? t.id);
const packById = new Map(packJson.items.map((item) => [item.id, item]));
for (const item of packJson.items) names.set(item.id, item.name);

const server = await startPagesServer({ dist, port });
const browser = await puppeteer.launch({
  executablePath: chrome,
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
let result;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  let communityRequests = 0;
  page.on("request", (req) => {
    const host = new URL(req.url()).host;
    if (COMMUNITY_HOSTS.has(host)) communityRequests++;
  });
  const target = new URL(server.url);
  target.search = process.env.APP_QUERY ?? "";
  await page.goto(target.href, { waitUntil: "networkidle2", timeout: 120_000 });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—", { timeout: 60_000 });
  await page.click("#startBtn");
  await page.waitForFunction(
    () => document.querySelector("#cameraBadgeText")?.textContent?.includes("асаалттай") || document.querySelector("#statusLine")?.classList.contains("is-error"),
    { timeout: 120_000 },
  );
  if (!(await page.$eval("#cameraBadgeText", (el) => el.textContent)).includes("асаалттай")) {
    throw new Error("fake camera did not start");
  }
  const samples = [];
  const top3Samples = [];
  for (let s = 0; s < seconds; s++) {
    await new Promise((r) => setTimeout(r, 1000));
    const snap = await page.evaluate(() => {
      const x = window.__memeMirror?.metrics?.();
      return { resultId: x?.resultId ?? null, top3: (x?.latestRanking ?? []).map((r) => r.id) };
    });
    samples.push(snap.resultId);
    top3Samples.push(snap.top3);
  }
  const m = await page.evaluate(() => {
    const x = window.__memeMirror.metrics();
    return {
      appQuery: location.search,
      engine: x.engine ?? null,
      vectorCatalogReady: x.vectorCatalogReady ?? null,
      searchFrames: x.searchFrames,
      communityPoolFrames: x.communityPoolFrames,
      communityShownFrames: x.communityShownFrames,
      diversifiedFrames: x.diversifiedFrames,
      communityScoreMean: x.communityScoreMean,
      communityLoaded: x.communityLoaded,
      communityReason: x.communityReason,
      communitySearchable: x.communitySearchable,
      communityUnavailable: x.communityUnavailable,
      searchMs: x.searchMs,
      latestRanking: x.latestRanking,
    };
  });
  const shown = samples.filter((id) => typeof id === "string");
  const isCommunityId = (id) => /^(imgflip|memegen)-/.test(id);
  const community = shown.filter(isCommunityId);
  const idCounts = count(shown);
  const ranked = Object.entries(idCounts).sort((a, b) => b[1] - a[1]);
  const topOverall = ranked[0] ? { id: ranked[0][0], name: names.get(ranked[0][0]) ?? ranked[0][0], count: ranked[0][1], share: +(ranked[0][1] / samples.length).toFixed(3) } : null;
  const topCommunityId = Object.keys(idCounts).filter(isCommunityId).sort((a, b) => idCounts[b] - idCounts[a])[0];
  const topCommunity = topCommunityId
    ? {
        id: topCommunityId,
        name: names.get(topCommunityId),
        count: idCounts[topCommunityId],
        share: +(idCounts[topCommunityId] / samples.length).toFixed(3),
        // The meme's strongest reference signals, from the pack the build shipped.
        signals: Object.entries(packById.get(topCommunityId)?.features?.signals ?? {})
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([key, value]) => ({ key, value: +value.toFixed(2) })),
      }
    : null;
  const frames = m.searchFrames || 0;
  const share = (n) => (frames ? +(n / frames).toFixed(4) : null);
  result = {
    label,
    appQuery: m.appQuery,
    engine: m.engine,
    vectorCatalogReady: m.vectorCatalogReady,
    fixture: fixture.split("/").pop(),
    seconds,
    frames,
    communityPoolShare: share(m.communityPoolFrames),
    communityShownShare: share(m.communityShownFrames),
    sampledCommunityShare: samples.length ? +(community.length / samples.length).toFixed(3) : null,
    diversifiedShare: share(m.diversifiedFrames),
    communityScoreMean: m.communityScoreMean,
    distinctCommunityResults: new Set(community).size,
    distinctResults: new Set(shown).size,
    /** Sampled once per second: how often each meme was on screen (all memes). */
    sampledCounts: ranked.map(([id, n]) => ({ id, name: names.get(id) ?? id, count: n })),
    topMeme: topOverall,
    merkelRaute: { count: idCounts["merkel-raute"] ?? 0, share: +((idCounts["merkel-raute"] ?? 0) / samples.length).toFixed(3) },
    /** Share of samples in which Merkel-Raute is among the three highest-ranked candidates. */
    merkelTop3Share: +(top3Samples.filter((ids) => ids.includes("merkel-raute")).length / samples.length).toFixed(3),
    topCommunity,
    communityRequests,
    communityLoaded: m.communityLoaded,
    communitySearchable: m.communitySearchable,
    communityUnavailable: m.communityUnavailable,
    communityReason: m.communityReason,
    searchMs: summary(m.searchMs),
    latestRanking: m.latestRanking,
  };
} finally {
  await browser.close();
  await server.close();
}
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
