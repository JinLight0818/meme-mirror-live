#!/usr/bin/env node
/** Check dataset metadata and image fingerprints; never run the matcher. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifest = read(process.env.THIRD_SET_MANIFEST || join(root, "data/eval/third-set.json"));
const index = read(join(root, "public/data/index.json"));
const curated = read(join(root, "data/curated_sources.json")).sources;
const holdout = read(join(root, "data/eval/holdout-public.json")).clips;
const samples = read(join(root, "public/samples/index.json")).shots;
const local = join(root, "data/eval/local/third-set");
const templates = new Map(index.templates.map((item) => [item.id, item]));
const categories = ["head", "hand_face", "upper_body", "full_body"];
const verifyOnline = process.argv.includes("--online");
const variants = ["full", "full_mirror", "crop90", "crop90_mirror", "crop75", "crop75_mirror", "crop55", "crop55_mirror"];
const hex64 = /^[0-9a-f]{64}$/;
const hash16 = /^[0-9a-f]{16}$/;
const errors = [];
const warnings = [];
const fail = (message) => errors.push(message);
const hasText = (value) => typeof value === "string" && value.trim().length > 0;
const keysMatch = (obj) => obj && variants.every((key) => hash16.test(obj[key] || "")) && Object.keys(obj).length === variants.length;
const canonicalFile = (url) => {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== "commons.wikimedia.org" || !u.pathname.startsWith("/wiki/File:")) return null;
    return decodeURIComponent(u.pathname.slice(6)).replaceAll("_", " ");
  } catch { return null; }
};
const imageUrlValid = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && ["upload.wikimedia.org", "thumb.wikimedia.org"].includes(u.hostname) && u.pathname.startsWith("/wikipedia/commons/");
  } catch { return false; }
};
const imageFile = (value) => {
  try {
    const parts = new URL(value).pathname.split("/").filter(Boolean);
    const name = parts.includes("thumb") ? parts.at(-2) : parts.at(-1);
    return `File:${decodeURIComponent(name).replaceAll("_", " ")}`;
  } catch { return null; }
};
const licenseValid = (value) => /^(?:CC0(?: 1\.0)?|Public domain|CC BY(?:-SA)? [1-4]\.0(?: [a-z]{2})?)$/i.test(value || "");
const licenseUrlValid = (source) => {
  if (/^public domain$/i.test(source.license || "")) return !source.licenseUrl || /^https?:\/\/creativecommons\.org\/publicdomain\//i.test(source.licenseUrl);
  try {
    const url = new URL(source.licenseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.hostname !== "creativecommons.org") return false;
    if (/^cc0/i.test(source.license)) return `${url.pathname.replace(/\/$/, "")}/`.startsWith("/publicdomain/zero/1.0/");
    const match = /^CC BY(-SA)? ([1-4]\.0)/i.exec(source.license);
    return !!match && `${url.pathname.toLowerCase().replace(/\/$/, "")}/`.startsWith(`/licenses/by${match[1] ? "-sa" : ""}/${match[2]}/`);
  } catch { return false; }
};
const distance = (a, b) => {
  let bits = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (bits) { bits &= bits - 1n; count++; }
  return count;
};
const minDistance = (a, b) => {
  let best = 65;
  for (const x of variants) for (const y of variants) best = Math.min(best, distance(a[x], b[y]));
  return best;
};

if (!Array.isArray(manifest.clips)) throw new Error("manifest.clips must be an array");
const clips = manifest.clips;
if (clips.length < 30 || clips.length > 60) fail(`Expected 30–60 images, found ${clips.length}`);
const ids = new Set();
const files = new Set();
const shas = new Set();
const counts = new Map();
const categoryTemplates = Object.fromEntries(categories.map((c) => [c, new Set()]));
const categoryImages = Object.fromEntries(categories.map((c) => [c, 0]));
const checks = [];

for (const clip of clips) {
  const id = clip.id;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id || "")) { fail(`Invalid id: ${id}`); continue; }
  if (ids.has(id)) fail(`Repeated id: ${id}`); else ids.add(id);
  if (!hasText(clip.person)) fail(`${id}: missing person`);
  const template = templates.get(clip.selected);
  if (!template) fail(`${id}: unknown template ${clip.selected}`);
  if (!categories.includes(clip.category)) fail(`${id}: invalid category ${clip.category}`);
  else {
    categoryTemplates[clip.category].add(clip.selected);
    categoryImages[clip.category]++;
    if (template && !template.categories.includes(clip.category)) fail(`${id}: template does not belong to ${clip.category}`);
  }
  counts.set(clip.selected, (counts.get(clip.selected) || 0) + 1);
  if (!Array.isArray(clip.acceptable) || clip.acceptable.some((x) => !templates.has(x) || x === clip.selected) || new Set(clip.acceptable).size !== clip.acceptable.length) fail(`${id}: invalid acceptable list`);
  if (!Array.isArray(clip.visibleBody) || !clip.visibleBody.length || clip.visibleBody.some((x) => !["head", "hands", "upper_body", "legs"].includes(x))) fail(`${id}: invalid visibleBody`);
  if (!hasText(clip.selectionNote)) fail(`${id}: missing selectionNote`);
  const source = clip.source || {};
  const file = canonicalFile(source.page);
  if (!file) fail(`${id}: source page is not a Commons file page`);
  else if (files.has(file)) fail(`${id}: same Commons file appears more than once`);
  else files.add(file);
  if (!imageUrlValid(source.image)) fail(`${id}: image must come from Wikimedia Commons`);
  else if (file && imageFile(source.image)?.toLowerCase() !== file.toLowerCase()) fail(`${id}: image URL does not match the Commons file page`);
  if (!licenseValid(source.license) || !hasText(source.author)) fail(`${id}: unsupported license or missing author`);
  else if (!licenseUrlValid(source)) fail(`${id}: license URL does not match the stated license`);
  if (!hex64.test(clip.sha256 || "")) fail(`${id}: invalid SHA-256`);
  else if (shas.has(clip.sha256)) fail(`${id}: duplicate SHA-256`);
  else shas.add(clip.sha256);
  if (!keysMatch(clip.phashes) || clip.phash !== clip.phashes?.full) fail(`${id}: invalid pHash variants`);
  if (!Number.isSafeInteger(clip.width) || clip.width < 1 || !Number.isSafeInteger(clip.height) || clip.height < 1) fail(`${id}: invalid dimensions`);
  const path = join(local, "images", `${id}.img`);
  if (existsSync(path)) checks.push({ label: id, path, expected: clip });
}
if (counts.size < 12) fail(`Expected at least 12 templates, found ${counts.size}`);
for (const [id, count] of counts) if (count < 2 || count > 4) fail(`${id}: expected 2–4 images, found ${count}`);
for (const category of categories) if (categoryTemplates[category].size < 3) fail(`${category}: expected at least 3 templates, found ${categoryTemplates[category].size}`);

// The reference fingerprint snapshot makes the comparison repeatable without
// committing photographs. If local reference bytes exist, validate those too.
const references = manifest.comparison || {};
const refs = [];
for (const [kind, expectedRows] of [["curated", curated], ["holdout", holdout], ["samples", samples]]) {
  const rows = references[kind];
  if (!Array.isArray(rows)) { fail(`Missing ${kind} fingerprint snapshot`); continue; }
  const byId = new Map(rows.map((row) => [row.id, row]));
  if (byId.size !== rows.length || rows.length !== expectedRows.length) fail(`${kind}: snapshot count differs from source list`);
  for (const expected of expectedRows) {
    const id = kind === "curated" ? expected.templateId : expected.id;
    const row = byId.get(id);
    if (!row) { fail(`${kind}: missing reference ${id}`); continue; }
    if ((kind === "curated" && row.file !== expected.file) || (kind === "holdout" && row.page !== expected.source.page) || (kind === "samples" && row.page !== expected.sourceUrl)) fail(`${kind} ${id}: source changed since snapshot`);
    const expectedFile = kind === "curated" ? expected.file : canonicalFile(kind === "samples" ? expected.sourceUrl : expected.source.page);
    if (kind === "samples") {
      if (row.image !== expected.image || !row.image.startsWith("samples/")) fail(`${kind} ${id}: sample path changed since snapshot`);
    } else if (!imageUrlValid(row.image) || imageFile(row.image)?.toLowerCase() !== expectedFile?.replaceAll("_", " ").toLowerCase()) fail(`${kind} ${id}: reference image URL does not match its Commons file`);
    if (kind === "holdout" && row.image !== expected.source.image) fail(`${kind} ${id}: holdout URL changed since snapshot`);
    if (!hex64.test(row.sha256 || "") || !keysMatch(row.phashes)) { fail(`${kind} ${id}: invalid reference fingerprints`); continue; }
    refs.push({ ...row, kind });
    const path = kind === "samples" ? join(root, "public", expected.image) : join(local, "references", `${kind}-${id}.img`);
    if (existsSync(path)) checks.push({ label: `${kind}/${id}`, path, expected: row });
  }
}

for (let i = 0; i < clips.length; i++) {
  const a = clips[i];
  if (!keysMatch(a.phashes)) continue;
  const aFile = canonicalFile(a.source?.page);
  for (const ref of refs) {
    const refFile = ref.kind === "curated" ? ref.file : canonicalFile(ref.page);
    if (aFile && aFile.toLowerCase() === refFile?.replaceAll("_", " ").toLowerCase()) fail(`${a.id}: same Commons file as ${ref.kind}/${ref.id}`);
    const d = minDistance(a.phashes, ref.phashes);
    if (a.sha256 === ref.sha256 || d <= 8) fail(`${a.id}: duplicates ${ref.kind}/${ref.id} (pHash distance ${d})`);
  }
  for (const b of clips.slice(i + 1)) {
    if (!keysMatch(b.phashes)) continue;
    const d = minDistance(a.phashes, b.phashes);
    if (a.sha256 === b.sha256 || d <= 8) fail(`${a.id}: duplicates ${b.id} (pHash distance ${d})`);
  }
}

if (verifyOnline && !errors.length) {
  const plain = (value) => String(value || "").replace(/<[^>]*>/g, " ").replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code) => {
    if (code[0] === "#") return String.fromCodePoint(parseInt(code.slice(code[1].toLowerCase() === "x" ? 2 : 1), code[1].toLowerCase() === "x" ? 16 : 10));
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[code.toLowerCase()] || entity;
  }).replace(/\s+/g, " ").trim();
  for (let i = 0; i < clips.length; i += 12) {
    const group = clips.slice(i, i + 12);
    const url = new URL("https://commons.wikimedia.org/w/api.php");
    for (const [key, value] of Object.entries({ action: "query", format: "json", prop: "imageinfo", iiprop: "url|extmetadata", titles: group.map((clip) => canonicalFile(clip.source.page)).join("|") })) url.searchParams.set(key, value);
    const response = await fetch(url, { headers: { "user-agent": "MemeMirrorThirdSet/1.0 (https://github.com/JinLight0818/meme-mirror-live; research dataset)" }, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Commons API HTTP ${response.status}`);
    const result = await response.json();
    const pages = Object.values(result.query?.pages || {});
    for (const clip of group) {
      const page = pages.find((p) => p.title?.replaceAll("_", " ").toLowerCase() === canonicalFile(clip.source.page)?.toLowerCase());
      const info = page?.imageinfo?.[0];
      const meta = info?.extmetadata || {};
      const license = plain(meta.LicenseShortName?.value);
      const author = plain(meta.Artist?.value);
      const rights = ["ImageDescription", "Credit", "Artist", "Permission"].map((key) => plain(meta[key]?.value)).join(" ");
      if (!info || canonicalFile(info.descriptionurl) !== canonicalFile(clip.source.page)) fail(`${clip.id}: Commons file page could not be verified`);
      if (license.toLowerCase() !== clip.source.license.toLowerCase() || author !== clip.source.author) fail(`${clip.id}: Commons license or author changed`);
      if (/all rights reserved|believed to belong|fair use|non[- ]?free|copyright(?:ed)? by|©|third[- ]party/i.test(rights)) fail(`${clip.id}: Commons metadata contains a conflicting rights statement`);
      if (/^public domain$/i.test(license) && String(meta.Copyrighted?.value).toLowerCase() === "true") fail(`${clip.id}: contradictory public-domain metadata`);
    }
  }
}

if (checks.length && !errors.length) {
  // Same DCT definition as python/common.py, with mirror applied to each crop.
  const python = String.raw`
import hashlib, json, sys
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageOps
sys.path.insert(0, "python")
from common import _phash_from_gray, _gray_array, _gray_for_match
cv2.setNumThreads(1)
orb = cv2.ORB_create(nfeatures=1800, scaleFactor=1.2, nlevels=8, fastThreshold=10)
matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
out = []
features = []
hash_mismatch = False
for item in json.load(sys.stdin):
    p = Path(item["path"])
    with Image.open(p) as image:
        img = ImageOps.exif_transpose(image).convert("RGB")
        w, h = img.size
        variants = {}
        for name, frac in [("full", 1), ("crop90", .9), ("crop75", .75), ("crop55", .55)]:
            cw, ch = max(8, int(w * frac)), max(8, int(h * frac))
            left, top = (w - cw) // 2, (h - ch) // 2
            crop = img.crop((left, top, left + cw, top + ch))
            for suffix, value in [("", crop), ("_mirror", ImageOps.mirror(crop))]:
                variants[name + suffix] = f"{_phash_from_gray(_gray_array(value)):016x}"
    digest = hashlib.sha256(p.read_bytes()).hexdigest()
    expected = item["expected"]
    hash_mismatch = hash_mismatch or digest != expected["sha256"] or variants != expected["phashes"] or (expected.get("width") and (w != expected["width"] or h != expected["height"]))
    out.append({"label": item["label"], "sha256": digest, "width": w, "height": h, "phashes": variants})
    gray = _gray_for_match(p, 640)
    if gray is None:
        raise ValueError("Cannot decode " + str(p))
    kp, desc = orb.detectAndCompute(gray, None)
    kp_m, desc_m = orb.detectAndCompute(cv2.flip(gray, 1), None)
    features.append({"label": item["label"], "shape": gray.shape, "kp": kp, "desc": desc, "kp_m": kp_m, "desc_m": desc_m})

def strong(a, b, flipped=False):
    ka, da = (a["kp_m"], a["desc_m"]) if flipped else (a["kp"], a["desc"])
    kb, db = b["kp"], b["desc"]
    if da is None or db is None or len(ka) < 30 or len(kb) < 30:
        return False
    pairs = matcher.knnMatch(da, db, k=2)
    good = [pair[0] for pair in pairs if len(pair) == 2 and pair[0].distance < .78 * pair[1].distance]
    if len(good) < 30:
        return False
    src = np.float32([ka[m.queryIdx].pt for m in good]).reshape(-1, 2)
    dst = np.float32([kb[m.trainIdx].pt for m in good]).reshape(-1, 2)
    h, mask = cv2.findHomography(src, dst, cv2.RANSAC, 4.0, maxIters=2000, confidence=.995)
    if h is None or mask is None or not np.isfinite(h).all():
        return False
    inliers = int(mask.sum())
    pts = src[mask.ravel() == 1]
    area = float(cv2.contourArea(cv2.convexHull(pts.reshape(-1, 1, 2)))) / (a["shape"][0] * a["shape"][1]) if len(pts) >= 3 else 0
    det = float(abs(np.linalg.det(h[:2, :2])))
    return inliers >= 20 and inliers / len(good) >= .55 and area >= .05 and .08 <= det <= 12

# Check arbitrary crops geometrically in both directions, including a mirror of
# either image. This supplements, rather than changes, the pHash <= 8 rule.
overlaps = []
for i, a in enumerate(features):
    if hash_mismatch:
        break
    for b in features[i + 1:]:
        if "/" in a["label"] and "/" in b["label"]:
            continue
        if strong(a, b) or strong(a, b, True) or strong(b, a) or strong(b, a, True):
            overlaps.append([a["label"], b["label"]])
            break
    if overlaps:
        break
print(json.dumps({"hashes": out, "geometricOverlaps": overlaps}))
`;
  const proc = spawnSync(process.env.PYTHON || "python3", ["-B", "-c", python], { cwd: root, input: JSON.stringify(checks), encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  if (proc.status !== 0) fail(`Unable to hash local images (install Pillow/numpy): ${proc.stderr || proc.error?.message || proc.status}`);
  else {
    const report = JSON.parse(proc.stdout);
    const actual = report.hashes;
    for (let i = 0; i < checks.length; i++) {
      const expected = checks[i].expected;
      const found = actual[i];
      if (expected.sha256 !== found.sha256 || variants.some((key) => expected.phashes[key] !== found.phashes[key])) fail(`${found.label}: local bytes or pHash differ from manifest`);
      if (expected.width && (expected.width !== found.width || expected.height !== found.height)) fail(`${found.label}: local dimensions differ from manifest`);
    }
    for (const pair of report.geometricOverlaps) fail(`${pair[0]}: geometric overlap with ${pair[1]} (possible crop or mirror)`);
  }
}
const photoCount = checks.filter((item) => !item.label.includes("/")).length;
const referenceCount = checks.length - photoCount;
if (photoCount && referenceCount !== refs.length) fail(`Local third-set images require all ${refs.length} local reference images for crop comparison; found ${referenceCount}.`);
if (photoCount !== clips.length || referenceCount !== refs.length) warnings.push(`Local bytes checked: ${photoCount}/${clips.length} third-set, ${referenceCount}/${refs.length} references; remaining comparisons use recorded fingerprints only.`);
console.log(JSON.stringify({ images: clips.length, templates: counts.size, perCategory: Object.fromEntries(categories.map((c) => [c, { templates: categoryTemplates[c].size, images: categoryImages[c] }])), commonsApiChecked: verifyOnline && !errors.length, localPhotosChecked: photoCount, localReferencesChecked: referenceCount, failures: errors, warnings }, null, 2));
if (errors.length) process.exitCode = 1;
else console.log("Third-set check OK (no recognition performed)");
