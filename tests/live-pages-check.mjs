#!/usr/bin/env node
/**
 * Read-only checks against the deployed GitHub Pages URL.
 * No browser, no auth, no credentials. Verifies the project subpath and the
 * files that are easy to break in a Pages deploy.
 */
const base = (process.env.LIVE_BASE || "https://jinlight0818.github.io/meme-mirror-live/").replace(/\/?$/, "/");
const failures = [];
const warnings = [];

async function get(path, type, method = "GET") {
  const url = new URL(path, base).toString();
  const res = await fetch(url, { method, redirect: "follow" });
  const contentType = res.headers.get("content-type") || "";
  if (res.status !== 200) failures.push(`${path}: HTTP ${res.status}`);
  if (type && !type.test(contentType)) warnings.push(`${path}: content-type ${contentType || "(none)"} != ${type}`);
  return { url, res };
}

const indexRes = await get("data/index.json", /application\/json/);
const index = await indexRes.res.json();
const reportRes = await get("data/catalog-report.json", /application\/json/);
const report = await reportRes.res.json();
const attr = await get("attribution.html", /text\/html/);
const samples = await get("samples/index.json", /application\/json/);
const sampleData = await samples.res.json();
for (const t of index.templates || []) {
  await get(t.image.preview, /image\/webp/, "HEAD");
  await get(t.image.thumb, /image\/webp/, "HEAD");
}
for (const name of ["face_landmarker.task", "hand_landmarker.task", "pose_landmarker_lite.task"]) {
  await get(`models/${name}`, /application\/octet-stream|application\/wasm|binary/, "HEAD");
}
await get("wasm/vision_wasm_internal.wasm", /application\/wasm/, "HEAD");
for (const shot of sampleData.shots || []) await get(shot.image, /image\/webp/, "HEAD");

const html = await get("", /text\/html/);
const text = await html.res.text();
if (!text.includes("/meme-mirror-live/assets/")) failures.push("index HTML does not use the Pages subpath for assets");
if ((index.templates || []).length !== index.counts.cameraReady) failures.push("index count mismatch");
if (report.counts.cameraReady !== index.counts.cameraReady) failures.push("report count mismatch");
if (report.counts.target !== 1000) failures.push("report target is not 1000");
if (attr.res.status !== 200) failures.push("attribution page missing");

console.log(
  JSON.stringify(
    {
      base,
      templates: index.counts.cameraReady,
      target: report.counts.target,
      gap: report.counts.gapToTarget,
      featureModel: index.featureModel,
      checkedAssets: 6 + (index.templates || []).length * 2 + (sampleData.shots || []).length,
      failures,
      warnings,
    },
    null,
    2,
  ),
);
if (failures.length) process.exit(1);
console.log("Live Pages check OK");
