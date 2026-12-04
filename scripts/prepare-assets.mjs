#!/usr/bin/env node
/**
 * Copy MediaPipe WASM from the npm package and fetch the three task models.
 * These large third-party assets are intentionally not committed. The script is
 * idempotent: after the first run it only verifies hashes.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import versions from "../src/vision/asset-versions.json" with { type: "json" };

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wasmSrc = join(root, "node_modules", "@mediapipe", "tasks-vision", "wasm");
const wasmDest = join(root, "public", "wasm");
const modelDest = join(root, "public", "models");

const MODELS = [
  {
    name: "face_landmarker.task",
    url: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
    sha256: versions["face_landmarker.task"],
  },
  {
    name: "hand_landmarker.task",
    url: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    sha256: versions["hand_landmarker.task"],
  },
  {
    name: "pose_landmarker_lite.task",
    url: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
    sha256: versions["pose_landmarker_lite.task"],
  },
];

const WASM_FILES = [
  "vision_wasm_internal.js",
  "vision_wasm_internal.wasm",
  "vision_wasm_module_internal.js",
  "vision_wasm_module_internal.wasm",
];

function digest(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function human(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function fetchModel(model) {
  const target = join(modelDest, model.name);
  if (existsSync(target) && digest(target) === model.sha256) {
    console.log(`  ✓ ${model.name} (cached)`);
    return;
  }
  console.log(`  ↓ ${model.name}`);
  const res = await fetch(model.url, { redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${model.url}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== model.sha256) {
    throw new Error(
      `Checksum mismatch for ${model.name}: expected ${model.sha256}, got ${hash}. Refusing to publish an unknown model.`,
    );
  }
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, target);
  console.log(`  ✓ ${model.name} (${human(bytes.length)})`);
}

async function main() {
  mkdirSync(wasmDest, { recursive: true });
  mkdirSync(modelDest, { recursive: true });
  if (!existsSync(wasmSrc)) {
    throw new Error(`MediaPipe wasm directory missing: ${wasmSrc}. Run npm install first.`);
  }
  console.log("MediaPipe WASM");
  for (const file of WASM_FILES) {
    const src = join(wasmSrc, file);
    const dst = join(wasmDest, file);
    if (!existsSync(src)) throw new Error(`Missing wasm file: ${src}`);
    if (versions[file] && digest(src) !== versions[file]) {
      throw new Error(`WASM checksum changed for ${file}; update asset-versions.json after verifying the dependency.`);
    }
    if (existsSync(dst) && (versions[file] ? digest(dst) === versions[file] : statSync(dst).size === statSync(src).size)) {
      console.log(`  ✓ ${file} (cached)`);
      continue;
    }
    copyFileSync(src, dst);
    console.log(`  ✓ ${file} (${human(statSync(dst).size)})`);
  }
  console.log("MediaPipe models");
  for (const model of MODELS) await fetchModel(model);
  const total = [...WASM_FILES.map((f) => join(wasmDest, f)), ...MODELS.map((m) => join(modelDest, m.name))].reduce(
    (sum, p) => sum + statSync(p).size,
    0,
  );
  console.log(`Assets ready: ${human(total)} in public/wasm + public/models`);
}

main().catch((e) => {
  console.error(`\nAsset preparation failed: ${e.message}`);
  process.exit(1);
});
