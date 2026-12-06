#!/usr/bin/env node
/**
 * Builds public/data/pack.json for the community pack (Imgflip hotlink, option D).
 *
 * pack.json holds signals and the Imgflip image URL, never the image. The local copies
 * are read only to compute duplicate hashes, and nothing is written next to them.
 *
 * Usage:
 *   node scripts/build-community-pack.mjs --manifest <manifest.csv> --images <dir> \
 *     --features <features.json> --verified <dir> --out public/data/pack.json \
 *     [--removals public/data/removals.json] [--report <report.json>]
 *
 * Rules, applied in order. Each skipped meme is counted in the report:
 *   1. kept rows whose source_url is https on a community host (COMMUNITY_SITES in src/community-pack.ts)
 *   2. not listed in removals.json (a source_url that returns 404 is recorded there)
 *   3. the extraction found a face or a body, otherwise the camera can never match the meme
 *   4. specificity: at least SPECIFICITY_MIN_SIGNALS reference signals at or above their
 *      characteristic (src/signals.json). Fewer makes the meme a magnet for near-zero poses.
 *   5. pHash within DUPLICATE_MAX_DISTANCE of a verified source image, either orientation
 *   6. pHash duplicate of an earlier meme in the pack (slug order keeps the first)
 * The hash and the distance rule are src/private-pack/hash.ts, the code the personal pack uses.
 * A sha256 that differs from the manifest stops the build: it means the copies or the features are stale.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { isNearDuplicate, mirrorGrey, pHash } from "../src/private-pack/hash.ts";

const FEATURE_MODEL = "mediapipe-tasks-1.2.3/features-5";
/**
 * sha256 of the collector manifest.csv this pack was built from (the frozen copy, 848 kept rows,
 * 760 Imgflip-hosted). Recorded in docs/community-pack.md. A different manifest prints a warning:
 * re-check the rows and update this value and the docs together.
 */
const PACK_SOURCE_MANIFEST_SHA256 = "8b124fac260a8328fe9b9b2565f8c0fa84d13a02adbe3b2f5f6d8bd94a556720";
/** The community hosts (COMMUNITY_SITES in src/community-pack.ts). */
const ALLOWED_HOSTS = new Set(["i.imgflip.com", "imgflip.com", "api.memegen.link"]);
const TERMS_URL = "https://imgflip.com/terms";

/** Pack id of a manifest row: the prefix of its image host (memegen-, or imgflip- for the Imgflip hosts). */
function packIdOf(row) {
  const host = new URL(row.source_url).hostname;
  return `${host === "api.memegen.link" ? "memegen" : "imgflip"}-${row.slug}`;
}
/**
 * A reference needs this many signals at or above their characteristic (src/signals.json). This is
 * a build rule, not a scoring change. Measured on the still crop in docs/community-pack.md.
 */
const SPECIFICITY_MIN_SIGNALS = 2;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const need = (name) => {
  const value = arg(name);
  if (!value) throw new Error(`Missing ${name}`);
  return resolve(root, value);
};

/** RFC 4180-style CSV. A row with a different field count stops the build. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows;
  body.forEach((r, n) => {
    if (r.length !== header.length) throw new Error(`CSV row ${n + 2} has ${r.length} fields, header has ${header.length}`);
  });
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

/** 32x32 greyscale, EXIF-oriented, then the two hashes of the app (as-is and mirrored). */
async function hashesOf(file) {
  const { data, info } = await sharp(file, { failOn: "error" })
    .rotate()
    .greyscale()
    .resize(32, 32, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 1 || data.length !== 1024) throw new Error(`Unexpected greyscale size for ${file}`);
  const grey = Float64Array.from(data);
  return { hash: pHash(grey), mirror: pHash(mirrorGrey(grey)) };
}

async function main() {
  const manifestPath = need("--manifest");
  const imagesDir = need("--images");
  const featuresPath = need("--features");
  const verifiedDir = need("--verified");
  const outPath = need("--out");
  const reportPath = arg("--report") ? resolve(root, arg("--report")) : null;
  const removalsPath = resolve(root, arg("--removals") ?? "public/data/removals.json");
  const signals = JSON.parse(readFileSync(resolve(root, "src/signals.json"), "utf8"));
  const removedIds = new Set(JSON.parse(readFileSync(removalsPath, "utf8")).removed.map((r) => r.id));

  const manifestBytes = readFileSync(manifestPath);
  const manifest = parseCsv(manifestBytes.toString("utf8"));
  const manifestSha256 = sha256(manifestBytes);
  if (manifestSha256 !== PACK_SOURCE_MANIFEST_SHA256) {
    console.warn(
      `WARNING: manifest sha256 ${manifestSha256} differs from the one this pack was built from (${PACK_SOURCE_MANIFEST_SHA256}). ` +
        "Re-check the rows before publishing, then update PACK_SOURCE_MANIFEST_SHA256 and docs/community-pack.md together.",
    );
  }
  const features = JSON.parse(readFileSync(featuresPath, "utf8"));
  if (features.featureModel !== FEATURE_MODEL) {
    throw new Error(`Features are ${features.featureModel}, this build needs ${FEATURE_MODEL}`);
  }
  const rowsByKey = new Map(features.rows.map((r) => [r.key, r]));

  const verifiedFiles = readdirSync(verifiedDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
  if (verifiedFiles.length === 0) throw new Error(`No verified source images in ${verifiedDir}`);
  const verified = [];
  for (const file of verifiedFiles) verified.push({ name: file, ...(await hashesOf(join(verifiedDir, file))) });

  const report = {
    featureModel: FEATURE_MODEL,
    manifestSha256,
    manifestMatchesRecorded: manifestSha256 === PACK_SOURCE_MANIFEST_SHA256,
    manifestRows: manifest.length,
    verifiedSources: verified.length,
    specificityMinSignals: SPECIFICITY_MIN_SIGNALS,
    skipped: { host: 0, removed: 0, noFeatureRow: 0, noFaceOrBody: 0, specificity: 0, verifiedDuplicate: 0, packDuplicate: 0 },
    skippedBySource: {},
    verifiedDuplicates: {},
    packDuplicates: [],
    kept: 0,
  };
  const skip = (reason, row) => {
    report.skipped[reason]++;
    report.skippedBySource[row.source] = report.skippedBySource[row.source] ?? {};
    report.skippedBySource[row.source][reason] = (report.skippedBySource[row.source][reason] ?? 0) + 1;
  };

  const candidates = manifest
    .filter((r) => r["kept/rejected"] === "kept")
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const items = [];
  const kept = [];
  for (const row of candidates) {
    let url = null;
    try {
      url = new URL(row.source_url);
    } catch {
      url = null;
    }
    if (!url || url.protocol !== "https:" || !ALLOWED_HOSTS.has(url.hostname)) {
      skip("host", row);
      continue;
    }
    if (removedIds.has(packIdOf(row))) {
      skip("removed", row);
      continue;
    }
    const featureRow = rowsByKey.get(packIdOf(row));
    if (!featureRow) {
      skip("noFeatureRow", row);
      continue;
    }
    const file = join(imagesDir, `${row.slug}.jpg`);
    const bytes = readFileSync(file);
    if (sha256(bytes) !== row.sha256 || featureRow.sourceSha256 !== row.sha256) {
      throw new Error(`sha256 mismatch for ${row.slug}: copy, manifest or features are stale`);
    }
    const ex = featureRow.extraction;
    if (!ex.facePresent && !ex.bodyVisible) {
      skip("noFaceOrBody", row);
      continue;
    }
    if (specificityCount(roundValues(ex.signals), signals) < SPECIFICITY_MIN_SIGNALS) {
      skip("specificity", row);
      continue;
    }
    const hashes = await hashesOf(file);
    const hit = verified.find((v) => isNearDuplicate(hashes, v));
    if (hit) {
      skip("verifiedDuplicate", row);
      report.verifiedDuplicates[hit.name] = (report.verifiedDuplicates[hit.name] ?? 0) + 1;
      continue;
    }
    const dup = kept.find((k) => isNearDuplicate(hashes, k.hashes));
    if (dup) {
      skip("packDuplicate", row);
      report.packDuplicates.push({ slug: row.slug, of: dup.slug });
      continue;
    }
    kept.push({ slug: row.slug, hashes });
    items.push({
      id: packIdOf(row),
      name: row.name,
      source_url: row.source_url,
      width: ex.imageWidth,
      height: ex.imageHeight,
      features: {
        facePresent: ex.facePresent,
        bodyVisible: ex.bodyVisible,
        handsInFrame: ex.handsInFrame,
        signals: roundValues(ex.signals),
        quality: roundValues(ex.quality),
      },
    });
  }

  items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  report.kept = items.length;
  const pack = { schemaVersion: 1, featureModel: FEATURE_MODEL, terms: TERMS_URL, items };
  const json = JSON.stringify(pack);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, json);
  report.packBytes = Buffer.byteLength(json);
  if (reportPath) {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 1));
  }
  console.log(
    JSON.stringify({ kept: report.kept, skipped: report.skipped, verifiedSources: report.verifiedSources, packBytes: report.packBytes }, null, 1),
  );
  console.log(`Wrote ${items.length} items to ${outPath}`);
}

/** How many of the reference's signals are at or above their characteristic (default 0.5, as build_catalog.py). */
function specificityCount(values, signals) {
  let n = 0;
  for (const [key, def] of Object.entries(signals)) {
    const value = values[key];
    if (typeof value === "number" && value >= (def.characteristic ?? 0.5)) n++;
  }
  return n;
}

/** Four decimals, as derive_features() rounds, so the stored values equal the derived ones. */
function roundValues(map) {
  const out = {};
  for (const [key, value] of Object.entries(map ?? {})) {
    if (typeof value === "number" && Number.isFinite(value)) out[key] = Math.round(value * 1e4) / 1e4;
  }
  return out;
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
