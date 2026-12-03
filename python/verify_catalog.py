#!/usr/bin/env python3
"""Verify the published catalog and production build without a camera.

This is the automated half of the proof. It cannot prove that a human looks like
a meme; that requires the separate documented protocol in README.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

from PIL import Image

from common import PUBLIC, ROOT, TARGET_TEMPLATES, feature_model_from_source, read_json, sha256_file

INDEX = PUBLIC / "data" / "index.json"
REPORT = ROOT / "data" / "report.json"
ATTR = PUBLIC / "attribution.html"
FEATURES = ROOT / "data" / "features.json"
SIGNALS = read_json(ROOT / "src" / "signals.json", {})
CATEGORIES = {"head", "hand_face", "upper_body", "full_body"}
MODES = {"find", "mimic"}

errors: list[str] = []
warnings: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)


def warn(msg: str) -> None:
    warnings.append(msg)


def check_index() -> tuple[dict, list[dict]]:
    if not INDEX.exists():
        err(f"missing index: {INDEX}")
        return {}, []
    index = read_json(INDEX, {})
    templates = index.get("templates") or []
    if index.get("schemaVersion") != 1:
        err(f"schemaVersion expected 1, got {index.get('schemaVersion')}")
    model = feature_model_from_source()
    if index.get("featureModel") != model:
        err(f"feature model mismatch: index={index.get('featureModel')} runtime={model}")
    counts = index.get("counts") or {}
    if counts.get("templates") != len(templates):
        err(f"counts.templates={counts.get('templates')} but rows={len(templates)}")
    if counts.get("cameraReady") != len(templates):
        err("only camera-ready rows may enter the public index")
    panels_total = sum(len(t.get("panels") or []) for t in templates)
    if counts.get("panels") != panels_total:
        err(f"counts.panels={counts.get('panels')} but panels={panels_total}")
    ids: set[str] = set()
    previews: set[str] = set()
    family_counts: dict[str, int] = {}
    for t in templates:
        tid = t.get("id")
        if not tid or tid in ids:
            err(f"duplicate/empty id: {tid}")
        ids.add(tid)
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,63}", tid or ""):
            err(f"unstable id format: {tid}")
        if t.get("featureModel") != model:
            err(f"{tid}: template featureModel mismatch")
        if t.get("rightsStatus") != "cleared":
            err(f"{tid}: rightsStatus is {t.get('rightsStatus')}")
        if t.get("rightsBasis") not in ("public-domain", "cc0", "cc-by", "cc-by-sa"):
            err(f"{tid}: unexpected rightsBasis {t.get('rightsBasis')}")
        a = t.get("attribution") or {}
        for key in ("author", "license", "sourceUrl", "creditLine", "checkedAt"):
            if not a.get(key):
                err(f"{tid}: attribution.{key} empty")
        if not str(a.get("sourceUrl", "")).startswith("https://"):
            err(f"{tid}: sourceUrl is not https")
        if not a.get("licenseUrl") and t.get("rightsBasis") not in ("public-domain",):
            err(f"{tid}: licenseUrl missing for {t.get('rightsBasis')}")
        if a.get("sourceUrl", "").find("commons.wikimedia.org") < 0:
            warn(f"{tid}: non-Commons source; verify attribution manually")
        cats = t.get("categories") or []
        if not cats or any(c not in CATEGORIES for c in cats):
            err(f"{tid}: bad categories {cats}")
        modes = t.get("modes") or []
        if not modes or any(m not in MODES for m in modes):
            err(f"{tid}: bad modes {modes}")
        if "find" not in modes:
            err(f"{tid}: must be available in find mode")
        family_counts[t.get("family", "")] = family_counts.get(t.get("family", ""), 0) + 1
        image = t.get("image") or {}
        preview = image.get("preview")
        if not preview or preview in previews:
            err(f"{tid}: duplicate/missing preview {preview}")
        previews.add(preview)
        p = PUBLIC / str(preview)
        if not p.is_file():
            err(f"{tid}: preview missing on disk: {p}")
            continue
        if p.stat().st_size > 280_000:
            warn(f"{tid}: preview is {p.stat().st_size} bytes (larger than target)")
        if sha256_file(p) != image.get("sha256"):
            err(f"{tid}: preview checksum mismatch")
        try:
            with Image.open(p) as im:
                if im.format != "WEBP":
                    err(f"{tid}: preview is {im.format}, expected WEBP")
                if (im.width, im.height) != (image.get("width"), image.get("height")):
                    err(f"{tid}: preview dimensions {im.width}x{im.height} != index {image.get('width')}x{image.get('height')}")
                if im.width > 900 or im.height > 900:
                    warn(f"{tid}: preview larger than needed")
        except Exception as exc:
            err(f"{tid}: cannot decode preview: {exc}")
        thumb = PUBLIC / str(image.get("thumb"))
        if not thumb.is_file():
            err(f"{tid}: thumb missing: {thumb}")
        panels = t.get("panels") or []
        if not panels:
            err(f"{tid}: no reference panels")
        for pi, panel in enumerate(panels):
            box = panel.get("box") or []
            if len(box) != 4 or not (0 <= box[0] <= 1 and 0 <= box[1] <= 1 and 0 < box[2] <= 1 and 0 < box[3] <= 1):
                err(f"{tid}/{pi}: invalid panel box {box}")
            elif box[0] + box[2] > 1.001 or box[1] + box[3] > 1.001:
                err(f"{tid}/{pi}: panel box out of bounds {box}")
            features = panel.get("features") or {}
            sig = features.get("signals") or {}
            if len(sig) < 3:
                err(f"{tid}/{pi}: fewer than 3 reference signals")
            for k, v in sig.items():
                if k not in SIGNALS:
                    err(f"{tid}/{pi}: unknown signal {k}")
                lo = -1.0 if k in ("lean", "headTilt", "shoulderTilt") else 0.0
                if not isinstance(v, (int, float)) or not lo <= v <= 1:
                    err(f"{tid}/{pi}: signal {k}={v} outside {lo}..1")
            req = features.get("required") or []
            if any(k not in sig for k in req):
                err(f"{tid}/{pi}: required signal not in signals: {req}")
            if len(req) > 4:
                err(f"{tid}/{pi}: too many required signals: {req}")
            weights = features.get("weights") or {}
            for k, v in weights.items():
                if k not in sig:
                    err(f"{tid}/{pi}: weight for missing signal {k}")
                if not isinstance(v, (int, float)) or v <= 0:
                    err(f"{tid}/{pi}: bad weight {k}={v}")
            q = features.get("quality")
            if not isinstance(q, (int, float)) or not 0 <= q <= 1:
                err(f"{tid}/{pi}: bad quality {q}")
    # Same-family variants are allowed, but the search only ever shows one.
    for fam, n in family_counts.items():
        if n > 3:
            warn(f"family {fam!r} has {n} entries; search will only display the best one per family")
    return index, templates


def check_features(templates: list[dict]) -> None:
    if not FEATURES.exists():
        err(f"missing feature cache: {FEATURES}")
        return
    data = read_json(FEATURES, {})
    rows = data.get("rows") or []
    model = feature_model_from_source()
    if data.get("featureModel") != model:
        err("features.json featureModel mismatch")
    keys = {r.get("key") for r in rows if r.get("sourceSha256")}
    shas_by_template: dict[str, set[str]] = {}
    for t in templates:
        for i in range(len(t.get("panels") or [])):
            key = f"{t['id']}:{i}"
            if key not in keys:
                err(f"feature cache missing {key}")
        shas = {r["sourceSha256"] for r in rows if r.get("templateId") == t["id"]}
        if not shas:
            err(f"{t['id']}: no source checksum in feature cache")
        shas_by_template[t["id"]] = shas
    # A single source image must not masquerade as two published templates.
    seen: dict[str, str] = {}
    for tid, shas in shas_by_template.items():
        for sha in shas:
            if sha in seen and seen[sha] != tid:
                err(f"same source image published as {seen[sha]} and {tid}")
            seen[sha] = tid


def check_report(index: dict, templates: list[dict]) -> None:
    if not REPORT.exists():
        err(f"missing report: {REPORT}")
        return
    report = read_json(REPORT, {})
    counts = report.get("counts") or {}
    if counts.get("cameraReady") != len(templates):
        err(f"report cameraReady={counts.get('cameraReady')} != index {len(templates)}")
    if counts.get("target") != TARGET_TEMPLATES:
        err("report target is not 1000")
    if counts.get("gapToTarget") != max(0, TARGET_TEMPLATES - len(templates)):
        err("report gapToTarget is inconsistent")
    unresolved = report.get("reviewPairs") or []
    for pair in unresolved:
        if any(t["id"] in (pair.get("a"), pair.get("b")) for t in templates):
            err(f"unresolved dedupe pair leaked into index: {pair.get('a')} / {pair.get('b')}")
    if len(templates) < TARGET_TEMPLATES:
        warn(
            f"target not met: {len(templates)} camera-ready, "
            f"{TARGET_TEMPLATES - len(templates)} short. This is reported, not hidden."
        )


def check_attribution(templates: list[dict]) -> None:
    if not ATTR.exists():
        err("missing public/attribution.html")
        return
    text = ATTR.read_text(encoding="utf-8")
    for t in templates:
        if f'id="{t["id"]}"' not in text:
            err(f"attribution page missing anchor {t['id']}")
        if t["attribution"]["sourceUrl"] not in text:
            err(f"attribution page missing source URL for {t['id']}")


def check_public_hygiene() -> None:
    for path in PUBLIC.rglob("*"):
        if path.is_file() and path.suffix.lower() in (".jpg", ".jpeg", ".png", ".tif", ".tiff", ".gif"):
            if "samples" not in path.parts and "media" not in path.parts:
                warn(f"unexpected raster in public: {path.relative_to(ROOT)}")
        if path.is_file() and path.stat().st_size > 1_500_000 and "models" not in path.parts and "wasm" not in path.parts:
            warn(f"large public file ({path.stat().st_size} bytes): {path.relative_to(ROOT)}")
    # No credentials in the shipped tree or source.
    patterns = [re.compile(r"sk-[A-Za-z0-9]{20,}"), re.compile(r"ghp_[A-Za-z0-9]{20,}"), re.compile(r"Bearer\s+[A-Za-z0-9._-]{20,}")]
    for base in (ROOT / "src", ROOT / "python", PUBLIC / "data"):
        for path in base.rglob("*"):
            if not path.is_file() or path.suffix not in (".ts", ".js", ".py", ".json", ".html"):
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            for pat in patterns:
                if pat.search(text):
                    err(f"possible credential in {path.relative_to(ROOT)}")
    if (ROOT / "public" / "data" / "index.json").stat().st_size > 8_000_000:
        warn("index is larger than 8 MB; split it before adding thousands of templates")


def check_dist(base: str) -> None:
    dist = ROOT / "dist"
    if not dist.exists():
        warn("dist/ not present; run npm run build to test the production subpath")
        return
    html = (dist / "index.html").read_text(encoding="utf-8")
    expected = base.rstrip("/") + "/"
    if expected not in html:
        err(f"built index.html does not contain base path {expected}")
    refs = re.findall(r'(?:src|href)="([^"]+)"', html)
    for ref in refs:
        if ref.startswith(expected):
            rel = ref[len(expected) :].split("?")[0]
            if not (dist / rel).exists():
                err(f"built HTML references missing asset: {ref}")
    for rel in ["data/index.json", "attribution.html", "wasm/vision_wasm_internal.wasm", "models/face_landmarker.task"]:
        if not (dist / rel).exists():
            err(f"dist missing {rel}")
    total = sum(p.stat().st_size for p in dist.rglob("*") if p.is_file())
    print(f"dist size: {total / 1024 / 1024:.1f} MB (base {expected})")
    if total > 950 * 1024 * 1024:
        err("dist exceeds GitHub Pages 1 GB recommendation")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--strict-target", action="store_true", help="Fail if fewer than 1000 camera-ready templates")
    parser.add_argument("--dist-base", default="")
    args = parser.parse_args()
    index, templates = check_index()
    check_features(templates)
    check_report(index, templates)
    check_attribution(templates)
    check_public_hygiene()
    if args.dist_base:
        check_dist(args.dist_base)
    print(f"Catalog: {len(templates)} camera-ready templates, {index.get('counts', {}).get('panels', 0)} panels")
    if errors:
        print(f"FAIL: {len(errors)} error(s)")
        for e in errors:
            print("  ✗", e)
        for w in warnings:
            print("  !", w)
        return 1
    for w in warnings:
        print("  !", w)
    if args.strict_target and len(templates) < TARGET_TEMPLATES:
        print("FAIL: --strict-target requires 1000")
        return 1
    print("OK: index, previews, attribution, rights and counts are consistent.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
