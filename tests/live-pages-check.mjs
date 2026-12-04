#!/usr/bin/env node
/**
 * Read-only checks against the deployed GitHub Pages URL.
 * Uses IPv4 explicitly because some CI/container networks advertise IPv6
 * without a working route.
 */
import https from "node:https";
const base = (process.env.LIVE_BASE || "https://jinlight0818.github.io/meme-mirror-live/").replace(/\/?$/, "/");
const failures = [];
const warnings = [];

function request(url, method = "GET") {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method,
        family: 4,
        headers: { "user-agent": "meme-mirror-live-pages-check/0.1" },
        timeout: 30_000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          resolve(request(new URL(res.headers.location, url).toString(), method));
          return;
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode || 0,
            contentType: res.headers["content-type"] || "",
            buffer: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.end();
  });
}

async function get(path, type, method = "GET") {
  const url = new URL(path, base).toString();
  const res = await request(url, method);
  if (res.status !== 200) failures.push(`${path}: HTTP ${res.status}`);
  if (type && !type.test(res.contentType)) warnings.push(`${path}: content-type ${res.contentType || "(none)"} != ${type}`);
  return {
    ...res,
    json: () => JSON.parse(res.buffer.toString("utf8")),
    text: () => res.buffer.toString("utf8"),
  };
}

const index = (await get("data/index.json", /application\/json/)).json();
const report = (await get("data/catalog-report.json", /application\/json/)).json();
const attr = await get("attribution.html", /text\/html/);
const samples = (await get("samples/index.json", /application\/json/)).json();
for (const t of index.templates || []) {
  await get(t.image.preview, /image\/webp/, "HEAD");
  await get(t.image.thumb, /image\/webp/, "HEAD");
}
for (const name of ["face_landmarker.task", "hand_landmarker.task", "pose_landmarker_lite.task"]) {
  await get(`models/${name}`, /application\/octet-stream|application\/wasm|binary/, "HEAD");
}
await get("wasm/vision_wasm_internal.wasm", /application\/wasm/, "HEAD");
for (const shot of samples.shots || []) await get(shot.image, /image\/webp/, "HEAD");

const html = await get("", /text\/html/);
const text = html.text();
if (!text.includes("/meme-mirror-live/assets/")) failures.push("index HTML does not use the Pages subpath for assets");
if ((index.templates || []).length !== index.counts.cameraReady) failures.push("index count mismatch");
if (report.counts.cameraReady !== index.counts.cameraReady) failures.push("report count mismatch");
if (report.counts.target !== 1000) failures.push("report target is not 1000");
if (attr.status !== 200) failures.push("attribution page missing");

console.log(
  JSON.stringify(
    {
      base,
      templates: index.counts.cameraReady,
      target: report.counts.target,
      gap: report.counts.gapToTarget,
      featureModel: index.featureModel,
      checkedAssets: 6 + (index.templates || []).length * 2 + (samples.shots || []).length,
      failures,
      warnings,
    },
    null,
    2,
  ),
);
if (failures.length) process.exit(1);
console.log("Live Pages check OK");
