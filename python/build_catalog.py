#!/usr/bin/env python3
"""Build the static catalog: previews, dedupe report, shared features and index.

Only rows that pass rights, dedupe, image and camera-readiness gates enter
public/data/index.json. The full source image is kept out of the published tree.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

from common import (
    DATA,
    MEDIA,
    PUBLIC,
    RAW,
    ROOT,
    TARGET_TEMPLATES,
    TODAY,
    BuildError,
    classify_license,
    esc,
    feature_model_from_source,
    hamming,
    http_bytes,
    imageinfo_for_titles,
    load_signal_defs,
    make_preview,
    min_hash_distance,
    normalize_panel,
    now_iso,
    phash_variants,
    read_json,
    sha256_file,
    write_json,
)
from PIL import Image

CURATED = DATA / "curated_sources.json"
SOURCES_META = RAW / "sources_meta.json"
FEATURES = DATA / "features.json"
DEDUPE_CONFIG = DATA / "dedupe_config.json"
DEDUPE_DECISIONS = DATA / "dedupe_decisions.json"
FEATURE_JOBS = RAW / "feature_jobs.json"
INDEX_OUT = PUBLIC / "data" / "index.json"
REPORT_OUT = DATA / "report.json"
PUBLIC_REPORT = PUBLIC / "data" / "catalog-report.json"

FACE_SIGNALS = ["smile", "mouthOpen", "browRaise", "eyeOpen", "pucker", "frown", "headTilt"]
HAND_ZONES = ["handCheek", "handMouth", "handChin", "handEar", "handForehead", "handNose"]
HAND_OTHER = ["pointing", "palmOpen", "handRaised", "handsBothRaised", "handsTogether"]
POSE_KEYS = [
    "armRaise",
    "lean",
    "shoulderTilt",
    "torsoAngle",
    "handsOnHips",
    "armExtendedSide",
    "handAcrossChest",
    "handToHead",
    "kneeBend",
    "handsOnKnees",
    "legVisible",
    "fullBody",
]


def pair_key(a: str, b: str) -> str:
    return "|".join(sorted([a, b]))


def ensure_assets() -> None:
    missing = [
        p
        for p in [
            PUBLIC / "models" / "face_landmarker.task",
            PUBLIC / "models" / "hand_landmarker.task",
            PUBLIC / "models" / "pose_landmarker_lite.task",
            PUBLIC / "wasm" / "vision_wasm_internal.wasm",
        ]
        if not p.exists()
    ]
    if missing:
        print("Preparing MediaPipe assets…")
        subprocess.run(["node", "scripts/prepare-assets.mjs"], cwd=ROOT, check=True)


def run_fetch(force: bool = False) -> None:
    if force or not SOURCES_META.exists():
        subprocess.run([sys.executable, str(ROOT / "python" / "fetch_catalog.py")], cwd=ROOT, check=True)


def load_inputs() -> tuple[list[dict], dict, dict, dict]:
    curated = read_json(CURATED)
    if not curated or not curated.get("sources"):
        raise BuildError(f"No curated sources in {CURATED}")
    meta = read_json(SOURCES_META, {})
    if not meta:
        raise BuildError("No source metadata. Run python/fetch_catalog.py")
    dedupe_cfg = read_json(DEDUPE_CONFIG, {})
    decisions_raw = read_json(DEDUPE_DECISIONS, {"decisions": []})
    decisions = {pair_key(d["a"], d["b"]): d for d in decisions_raw.get("decisions", []) if d.get("a") and d.get("b")}
    return curated["sources"], meta, dedupe_cfg, decisions


def prepare_rows(sources: list[dict], meta: dict) -> tuple[list[dict], list[dict]]:
    rows: list[dict] = []
    excluded: list[dict] = []
    for source in sources:
        tid = source["templateId"]
        entry = meta.get(tid)
        if not entry:
            excluded.append({"id": tid, "reason": "no-metadata", "detail": "sources_meta.json-д байхгүй"})
            continue
        lic = classify_license(entry["meta"])
        if entry.get("licenseCheck", {}).get("status") != "cleared":
            entry["licenseCheck"] = lic.__dict__
        if lic.status != "cleared":
            excluded.append({"id": tid, "reason": f"rights-{lic.status}", "detail": lic.reason, "name": source.get("name")})
            continue
        dl = entry.get("download")
        if not dl or not dl.get("path"):
            excluded.append({"id": tid, "reason": "no-download", "detail": entry.get("downloadError", "no file"), "name": source.get("name")})
            continue
        path = (ROOT / dl["path"]).resolve()
        if not path.is_file():
            excluded.append({"id": tid, "reason": "missing-file", "detail": str(path), "name": source.get("name")})
            continue
        sha = sha256_file(path)
        if dl.get("sha256") and sha != dl["sha256"]:
            excluded.append({"id": tid, "reason": "checksum-changed", "detail": "downloaded file changed since metadata fetch", "name": source.get("name")})
            continue
        try:
            with Image.open(path) as im:
                im = im.convert("RGB")
                w, h = im.size
                fp = phash_variants(im)
        except Exception as exc:
            excluded.append({"id": tid, "reason": "unreadable-image", "detail": str(exc), "name": source.get("name")})
            continue
        if w < 280 or h < 280:
            excluded.append({"id": tid, "reason": "too-small", "detail": f"{w}x{h}", "name": source.get("name")})
            continue
        panels = source.get("panels") or [{"box": [0, 0, 1, 1], "label": "бүтэн кадр"}]
        try:
            panels = [{**p, "box": normalize_panel(p["box"])} for p in panels]
        except Exception as exc:
            excluded.append({"id": tid, "reason": "bad-panel", "detail": str(exc), "name": source.get("name")})
            continue
        rows.append(
            {
                **source,
                "sourceMeta": entry["meta"],
                "licenseCheck": lic.__dict__,
                "path": path,
                "sourceSha256": sha,
                "width": w,
                "height": h,
                "phash": fp,
                "panels": panels,
            }
        )
    return rows, excluded


def deduplicate(rows: list[dict], cfg: dict, decisions: dict) -> tuple[list[dict], list[dict], list[dict], list[dict]]:
    """Return (canonical_rows, duplicate_rows, review_pairs, resolved_pairs)."""
    same_max = int(cfg.get("sameMax", 4))
    review_max = int(cfg.get("reviewMax", 10))
    crop_same_max = int(cfg.get("cropSameMax", 2))
    crop_review_max = int(cfg.get("cropReviewMax", 8))
    parent = {r["templateId"]: r["templateId"] for r in rows}

    def find(a: str) -> str:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a: str, b: str) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    pairs: list[dict] = []
    for i in range(len(rows)):
        for j in range(i + 1, len(rows)):
            a, b = rows[i], rows[j]
            if a["sourceSha256"] == b["sourceSha256"]:
                union(a["templateId"], b["templateId"])
                pairs.append({"a": a["templateId"], "b": b["templateId"], "distance": 0, "kind": "exact", "status": "same", "auto": True})
                continue
            d, label = min_hash_distance(a["phash"], b["phash"])
            decision = decisions.get(pair_key(a["templateId"], b["templateId"]))
            if decision:
                pairs.append(
                    {
                        "a": a["templateId"],
                        "b": b["templateId"],
                        "distance": d,
                        "label": label,
                        "status": "same" if decision["decision"] == "same" else "different",
                        "auto": False,
                        "reason": decision.get("reason", ""),
                        "by": decision.get("by", "agent"),
                    }
                )
                if decision["decision"] == "same":
                    union(a["templateId"], b["templateId"])
                continue
            if d <= same_max:
                union(a["templateId"], b["templateId"])
                pairs.append({"a": a["templateId"], "b": b["templateId"], "distance": d, "label": label, "status": "same", "auto": True})
            elif d <= review_max or (label.startswith("crop") and d <= crop_review_max) or d <= crop_same_max:
                pairs.append({"a": a["templateId"], "b": b["templateId"], "distance": d, "label": label, "status": "review", "auto": False})
            else:
                continue

    groups: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        groups[find(row["templateId"])].append(row)
    canonical: list[dict] = []
    duplicates: list[dict] = []
    review_ids: set[str] = set()
    for group in groups.values():
        group.sort(key=lambda r: r["templateId"])
        canonical.append(group[0])
        for dup in group[1:]:
            duplicates.append({"id": dup["templateId"], "duplicateOf": group[0]["templateId"], "reason": "pHash/sha merge"})
    for p in pairs:
        if p["status"] == "review":
            review_ids.add(p["a"])
            review_ids.add(p["b"])
    canonical = [r for r in canonical if r["templateId"] not in review_ids]
    return canonical, duplicates, [p for p in pairs if p["status"] == "review"], [p for p in pairs if p.get("auto")]


def attribution(row: dict) -> dict:
    m = row["sourceMeta"]
    checked = row["licenseCheck"]
    license_name = m.get("license") or "Public domain"
    credit = m.get("attribution") or ""
    if not credit:
        credit = f"{m.get('artist') or 'Тодорхойгүй зохиогч'} · {license_name}"
    credit += " · preview: шаардлагатай хэмжээнд жижигрүүлж, WebP болгосон."
    return {
        "author": m.get("artist") or "Тодорхойгүй зохиогч",
        "license": license_name,
        "licenseUrl": m.get("license_url") or "",
        "sourceUrl": m.get("page") or "",
        "creditLine": credit,
        "checkedAt": TODAY,
    }


def build_panels(row: dict) -> tuple[list[dict], list[dict]]:
    return (
        [
            {
                "box": p["box"],
                "label": p.get("label") or f"хэсэг {i + 1}",
                "features": None,
            }
            for i, p in enumerate(row["panels"])
        ],
        [
            {
                "key": f"{row['templateId']}:{i}",
                "templateId": row["templateId"],
                "panelIndex": i,
                "sourcePath": str(row["path"].relative_to(ROOT)),
                "box": p["box"],
            }
            for i, p in enumerate(row["panels"])
        ],
    )


def derive_features(extraction: dict, source: dict, defs: dict) -> tuple[dict | None, str]:
    sig = dict(extraction.get("signals") or {})
    qual = dict(extraction.get("quality") or {})
    manual = source.get("manual") or {}
    manual_signals = manual.get("signals") or {}
    categories = source.get("categories") or ["head"]
    full_body = "full_body" in categories
    body_cat = any(c in categories for c in ("upper_body", "full_body"))

    keep: dict[str, float] = {}
    keep_q: dict[str, float] = {}
    for key in FACE_SIGNALS:
        if key in sig and qual.get(key, 0) >= 0.28:
            keep[key] = round(float(sig[key]), 4)
            keep_q[key] = round(float(qual[key]), 4)
    for key in HAND_ZONES:
        if key in sig and float(sig[key]) >= 0.28 and qual.get(key, 0) >= 0.22:
            keep[key] = round(float(sig[key]), 4)
            keep_q[key] = round(float(qual[key]), 4)
    for key in HAND_OTHER:
        if key in sig and float(sig[key]) >= 0.42 and qual.get(key, 0) >= 0.22:
            keep[key] = round(float(sig[key]), 4)
            keep_q[key] = round(float(qual[key]), 4)
    if body_cat:
        for key in POSE_KEYS:
            if key in sig and qual.get(key, 0) >= 0.28:
                if key in ("legVisible", "fullBody") and not full_body:
                    continue
                keep[key] = round(float(sig[key]), 4)
                keep_q[key] = round(float(qual[key]), 4)

    for key, value in manual_signals.items():
        if key not in defs:
            return None, f"manual signal unknown: {key}"
        v = float(value)
        if not 0 <= v <= 1:
            return None, f"manual signal out of range: {key}"
        keep[key] = round(v, 4)
        keep_q[key] = max(float(keep_q.get(key, 0)), 0.62)

    if len(keep) < 3:
        return None, "too-few-visible-signals"
    if "hand_face" in categories:
        hand_visible = any(k in keep for k in HAND_ZONES + ["handsTogether", "handsBothRaised", "handRaised", "handToHead"])
        if not hand_visible:
            return None, "hand-face-template-without-hand-signal"
    if full_body and "fullBody" not in keep and "legVisible" not in keep:
        return None, "full-body-template-without-legs"

    weights = {}
    for key in keep:
        weights[key] = round(float((source.get("weightOverrides") or {}).get(key, defs[key]["weight"])), 3)
    required = list(source.get("required") or [])
    for key in required:
        if key not in keep:
            return None, f"required-signal-not-visible:{key}"
    if not required:
        candidates = []
        for key, value in keep.items():
            characteristic = float(defs[key].get("characteristic", 0.5))
            if key in HAND_ZONES + ["handsTogether", "handsBothRaised", "fullBody", "torsoAngle"] and value >= characteristic:
                candidates.append((weights[key] * value, key))
            elif key in FACE_SIGNALS and value >= max(characteristic, 0.5):
                candidates.append((weights[key] * value, key))
        candidates.sort(reverse=True)
        required = [k for _, k in candidates[:2]]
    if len(required) > 4:
        return None, "too-many-required-signals"
    if source.get("manual"):
        # Manual additions are only trusted when the reason is explicit.
        if not str(source["manual"].get("reason", "")).strip():
            return None, "manual-adjustment-without-reason"

    return (
        {
            "signals": keep,
            "weights": weights,
            "required": required,
            "coverageMin": float(source.get("coverageMin", 0.5)),
            "similarityMin": float(source.get("similarityMin", 0.56)),
            "quality": round(max([keep_q.get(k, 0) for k in keep] or [0]), 4),
            "signalQuality": keep_q,
        },
        "",
    )


def readiness(extraction: dict, features: dict | None, source: dict) -> tuple[bool, str]:
    categories = source.get("categories") or ["head"]
    if not extraction.get("facePresent") and not extraction.get("bodyVisible"):
        return False, "no-face-or-body"
    if features is None:
        return False, "no-reference-features"
    if extraction.get("facePresent") and (extraction.get("faceQuality") or 0) < 0.12:
        return False, "face-too-small"
    if "full_body" in categories and not extraction.get("bodyVisible"):
        return False, "body-not-visible"
    if "hand_face" in categories and extraction.get("handsInFrame", 0) == 0 and not (source.get("manual") or {}).get("signals"):
        return False, "no-hands-detected"
    return True, ""


def build_index(index_rows: list[dict], definitions: dict, model: str) -> dict:
    by_cat: dict[str, int] = defaultdict(int)
    for row in index_rows:
        for c in row["categories"]:
            by_cat[c] += 1
    return {
        "schemaVersion": 1,
        "featureModel": model,
        "generatedAt": now_iso(),
        "weightsVersion": "signals-1",
        "counts": {
            "templates": len(index_rows),
            "cameraReady": len(index_rows),
            "panels": sum(len(t["panels"]) for t in index_rows),
            "byCategory": dict(sorted(by_cat.items())),
        },
        "templates": index_rows,
    }


def build_samples(excluded: list[dict]) -> list[dict]:
    manifest = read_json(DATA / "samples_sources.json", {})
    source_rows = manifest.get("shots") or []
    if not source_rows:
        write_json(PUBLIC / "samples" / "index.json", {"shots": []})
        return []
    cache_path = RAW / "samples_meta.json"
    cache = read_json(cache_path, {}) or {}
    titles = [r["file"] for r in source_rows]
    meta = imageinfo_for_titles(titles, width=1400)
    out = []
    for source in source_rows:
        sid = source["id"]
        m = meta.get(source["file"])
        if not m:
            excluded.append({"id": sid, "reason": "sample-missing", "detail": source["file"]})
            continue
        lic = classify_license(m)
        if lic.status != "cleared":
            excluded.append({"id": sid, "reason": "sample-rights", "detail": lic.reason})
            continue
        download_dir = RAW / "samples"
        download_dir.mkdir(parents=True, exist_ok=True)
        raw_path = download_dir / f"{sid}.jpg"
        if not raw_path.exists() or cache.get(sid, {}).get("sourceSha1") != m.get("sha1"):
            remote = m.get("thumburl") or m.get("url")
            raw_path.write_bytes(http_bytes(remote))
        out_path = PUBLIC / "samples" / f"{sid}.webp"
        w, h, _ = make_preview(raw_path, out_path, 720, 82)
        out.append({
            "id": sid,
            "label": source["label"],
            "image": f"samples/{out_path.name}",
            "width": w,
            "height": h,
            "sourceUrl": m.get("page") or "",
            "license": m.get("license") or "",
            "licenseUrl": m.get("license_url") or "",
            "author": m.get("artist") or "",
            "note": source["note"],
        })
        cache[sid] = {"sourceSha1": m.get("sha1"), "checkedAt": now_iso(), "license": m.get("license")}
        write_json(cache_path, cache)
    write_json(PUBLIC / "samples" / "index.json", {"shots": out})
    return out


def write_attribution(index_rows: list[dict], report: dict, model: str, samples: list[dict] | None = None) -> None:
    groups: dict[str, list[dict]] = defaultdict(list)
    for row in index_rows:
        groups[row["attribution"]["license"]].append(row)
    bits = []
    for lic in sorted(groups):
        bits.append(f"<h2>{esc(lic)}</h2><div class='list'>")
        for t in sorted(groups[lic], key=lambda x: x["name"].lower()):
            a = t["attribution"]
            bits.append(
                f"""<article class="item" id="{esc(t['id'])}">
                <h3>{esc(t['name'])}</h3>
                <p><strong>Зохиогч:</strong> {esc(a['author'])}</p>
                <p><strong>Лиценз:</strong> {f'<a href="{esc(a["licenseUrl"])}" rel="noopener">{esc(a["license"])}</a>' if a.get("licenseUrl") else esc(a['license'])}</p>
                <p><strong>Эх хуудас:</strong> <a href="{esc(a['sourceUrl'])}" rel="noopener">{esc(a['sourceUrl'])}</a></p>
                <p><strong>Attribution:</strong> {esc(a['creditLine'])}</p>
                <p><strong>Шалгасан:</strong> {esc(a['checkedAt'])} · <strong>Үндэслэл:</strong> {esc(t['rightsBasis'])}</p>
                </article>"""
            )
        bits.append("</div>")
    sample_bits = []
    for sample in samples or []:
        sample_bits.append(
            f"""<article class="item"><h3>{esc(sample['label'])}</h3>
            <p><strong>Зохиогч:</strong> {esc(sample['author'])}</p>
            <p><strong>Лиценз:</strong> {esc(sample['license'])}</p>
            <p><strong>Эх хуудас:</strong> <a href="{esc(sample['sourceUrl'])}" rel="noopener">{esc(sample['sourceUrl'])}</a></p>
            <p><strong>Тэмдэглэл:</strong> {esc(sample.get('note',''))}</p></article>"""
        )
    report_note = (
        f"{report['counts']['cameraReady']} камерт бэлэн лавлах, "
        f"{report['counts']['preparedRows']} бэлтгэсэн мөр, 1000-ийн зорилтоос "
        f"{report['counts']['gapToTarget']} зөрүүтэй."
    )
    page = f"""<!doctype html><html lang="mn"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Meme Mirror — зургийн эх сурвалж ба лиценз</title>
<style>
:root{{color-scheme:dark;--bg:#0d0d10;--panel:#191920;--line:#2c2c36;--text:#f5f2e9;--muted:#a8a6b0;--accent:#f4c542}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 system-ui,sans-serif}}
main{{max-width:920px;margin:0 auto;padding:28px 20px 60px}}a{{color:var(--accent)}}h1{{letter-spacing:-.04em}}
h2{{margin-top:34px;border-top:1px solid var(--line);padding-top:20px;font-size:18px}}h3{{margin:0 0 6px;font-size:16px}}
.item{{border:1px solid var(--line);background:var(--panel);border-radius:14px;padding:14px 16px;margin:10px 0}}
.item p{{margin:3px 0;color:var(--muted);font-size:13px;overflow-wrap:anywhere}}.item strong{{color:var(--text)}}
.note{{border:1px solid var(--line);border-radius:12px;padding:12px 14px;color:var(--muted);font-size:13px}}
</style></head><body><main>
<p><a href="./">← Meme Mirror</a></p>
<h1>Зургийн эх сурвалж ба лиценз</h1>
<p class="note">{esc(report_note)} Энэ хуудас нь индекс дэх мөр бүрийн attribution-ийг автоматаар үүсгэсэн. Зураг бүрийг зөвхөн preview хэмжээнд (WebP) нийтэлсэн; эх файлыг репод оруулаагүй. Лиценз бүр эх хуудсаас шалгагдсан.</p>
<h2>Камергүй турших жишээ зургууд</h2>
<div class="list">{''.join(sample_bits) or '<p class="note">Жишээ зургийн attribution байхгүй.</p>'}</div>
<h2>Код, загвар</h2>
<div class="list"><article class="item"><h3>Meme Mirror код</h3><p>MIT License · <a href="https://github.com/JinLight0818/meme-mirror-live" rel="noopener">репо</a></p></article>
<article class="item"><h3>MediaPipe Tasks Vision</h3><p>Apache-2.0 · Face/Hand/Pose Landmarker загварууд · <a href="https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker/web_js" rel="noopener">албан ёсны баримт</a></p></article>
<article class="item"><h3>Feature model</h3><p>{esc(model)}</p></article></div>
{''.join(bits) if index_rows else '<p class="note">Одоогоор нийтлэгдсэн зураг байхгүй.</p>'}
</main></body></html>"""
    (PUBLIC / "attribution.html").write_text(page, encoding="utf-8")


def write_review_html(pairs: list[dict], rows_by_id: dict[str, dict]) -> None:
    out = DATA / "review" / "index.html"
    out.parent.mkdir(parents=True, exist_ok=True)
    cards = []
    for p in pairs:
        a = rows_by_id.get(p["a"])
        b = rows_by_id.get(p["b"])
        if not a or not b:
            continue
        cards.append(
            f"""<article class="pair"><h3>{esc(a['name'])} vs {esc(b['name'])}</h3>
            <p>distance={p['distance']} · {esc(p.get('label',''))} · ID: {esc(p['a'])} / {esc(p['b'])}</p>
            <div class="imgs"><figure><img src="../../{esc(str(a['path'].relative_to(ROOT)))}"><figcaption>{esc(a['templateId'])}</figcaption></figure>
            <figure><img src="../../{esc(str(b['path'].relative_to(ROOT)))}"><figcaption>{esc(b['templateId'])}</figcaption></figure></div>
            <p>Шийдэх: data/dedupe_decisions.json дээр <code>"decision":"same"</code> эсвэл <code>"different"</code> гэж бичнэ.</p></article>"""
        )
    page = f"""<!doctype html><html lang="mn"><head><meta charset="utf-8"><title>Dedupe review</title>
<style>body{{background:#111;color:#eee;font:14px system-ui;margin:24px}}h1{{font-size:22px}}.pair{{border:1px solid #333;border-radius:12px;padding:12px;margin:14px 0}}.imgs{{display:grid;grid-template-columns:1fr 1fr;gap:10px}}img{{width:100%;max-height:360px;object-fit:contain;background:#08080b}}code{{color:#f4c542}}</style>
</head><body><h1>Dedupe review — {len(cards)} pairs</h1>
<p>Эдгээр хосууд автоматаар шийдэгдээгүй. Решенийгүй бол хоёр мөр индексэд орохгүй.</p>{''.join(cards) or '<p>Хилийн тохиолдол байхгүй.</p>'}</body></html>"""
    out.write_text(page, encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--skip-fetch", action="store_true")
    parser.add_argument("--skip-features", action="store_true")
    args = parser.parse_args()
    if not args.skip_fetch:
        run_fetch()
    ensure_assets()
    sources, meta, dedupe_cfg, decisions = load_inputs()
    rows, excluded = prepare_rows(sources, meta)
    print(f"Prepared {len(rows)} rights-cleared rows; {len(excluded)} excluded before dedupe.")
    canonical, duplicates, review_pairs, auto_pairs = deduplicate(rows, dedupe_cfg, decisions)
    rows_by_id = {r["templateId"]: r for r in rows}

    # Previews are generated only for canonical rows.
    for row in canonical:
        tid = row["templateId"]
        preview = MEDIA / f"{tid}.webp"
        thumb = MEDIA / f"{tid}-thumb.webp"
        w, h, size = make_preview(row["path"], preview, 720, 84)
        tw, th, tsize = make_preview(row["path"], thumb, 320, 78)
        row["preview"] = f"media/{preview.name}"
        row["thumb"] = f"media/{thumb.name}"
        row["previewW"], row["previewH"] = w, h
        row["previewBytes"], row["thumbBytes"] = size, tsize

    # Panels and feature jobs.
    jobs = []
    panel_map: dict[str, list[dict]] = {}
    for row in canonical:
        panels, row_jobs = build_panels(row)
        panel_map[row["templateId"]] = panels
        jobs.extend(row_jobs)
    model = feature_model_from_source()
    write_json(
        FEATURE_JOBS,
        {
            "featureModel": model,
            "generatedAt": now_iso(),
            "jobs": jobs,
        },
    )
    if jobs and not args.skip_features:
        print(f"Extracting {len(jobs)} panel features with the browser extractor…")
        proc = subprocess.run(
            ["node", "scripts/extract-features.mjs", "--manifest", str(FEATURE_JOBS), "--out", str(FEATURES)],
            cwd=ROOT,
        )
        if proc.returncode != 0:
            raise BuildError("Feature extraction failed. See the Node output above.")
    feature_rows = {r["key"]: r for r in (read_json(FEATURES, {}) or {}).get("rows", [])}
    definitions = load_signal_defs()

    index_rows: list[dict] = []
    for row in canonical:
        tid = row["templateId"]
        panels = []
        manual_notes = []
        ready = True
        reason = ""
        for i, panel in enumerate(panel_map[tid]):
            fr = feature_rows.get(f"{tid}:{i}")
            if not fr:
                ready, reason = False, "missing-feature-row"
                break
            features, why = derive_features(fr["extraction"], row, definitions)
            if features is None:
                ready, reason = False, why
                break
            readiness_ok, readiness_reason = readiness(fr["extraction"], features, row)
            if not readiness_ok:
                ready, reason = False, readiness_reason
                break
            signal_quality = features.pop("signalQuality", {})
            panel["features"] = features
            panel["signalQuality"] = signal_quality
            panel["referenceFaceBox"] = fr["extraction"].get("faceBox")
            panel["referenceImageWidth"] = fr["extraction"].get("imageWidth")
            panel["referenceImageHeight"] = fr["extraction"].get("imageHeight")
            panels.append(panel)
        if not ready:
            excluded.append({"id": tid, "reason": reason, "detail": "камерт бэлэн болгох шалгалт", "name": row.get("name")})
            continue
        if not row.get("preview") or not (ROOT / "public" / row["preview"]).exists():
            excluded.append({"id": tid, "reason": "missing-preview", "detail": "", "name": row.get("name")})
            continue
        if row.get("manual"):
            manual_notes.append({"signals": list((row["manual"].get("signals") or {}).keys()), "reason": row["manual"].get("reason", "")})
        categories = row.get("categories") or ["head"]
        modes = [m for m in row.get("modes", ["find", "mimic"]) if m in ("find", "mimic")]
        if not modes:
            modes = ["find"]
        sequence = "ordered-panels" if row.get("sequenceMode") == "ordered-panels" and len(panels) > 1 else "none"
        index_rows.append(
            {
                "id": tid,
                "name": row["name"],
                "aliases": row.get("aliases") or [],
                "family": row.get("family") or tid,
                "source": "wikimedia-commons",
                "sourcePage": row["sourceMeta"].get("page") or "",
                "image": {
                    "preview": row["preview"],
                    "thumb": row["thumb"],
                    "width": row["previewW"],
                    "height": row["previewH"],
                    "aspect": round(row["previewW"] / row["previewH"], 4),
                    "sha256": sha256_file(ROOT / "public" / row["preview"]),
                },
                "attribution": attribution(row),
                "rightsBasis": row["licenseCheck"]["basis"],
                "rightsStatus": "cleared",
                "categories": categories,
                "modes": modes,
                "panels": panels,
                "tags": row.get("tags") or categories,
                "notes": row.get("notes") or "",
                "featureModel": model,
                "referenceQuality": round(
                    max((p["features"]["quality"] for p in panels), default=0), 4
                ),
                "reviewedBy": "agent",
                "reviewNotes": "Лиценз, давхардал, MediaPipe лавлагааг автоматаар шалгаж, эх зургийг гараар сонгосон. Хүний бие даасан хяналт хийгдээгүй.",
                "manualAdjustments": manual_notes,
                "sequenceMode": sequence,
            }
        )

    index = build_index(sorted(index_rows, key=lambda t: t["name"].lower()), definitions, model)
    keep_media = set()
    for t in index_rows:
        keep_media.add(Path(t["image"]["preview"]).name)
        keep_media.add(Path(t["image"]["thumb"]).name)
    for stale in MEDIA.glob("*.webp"):
        if stale.name not in keep_media:
            stale.unlink()
    write_json(INDEX_OUT, index)
    write_review_html(review_pairs, rows_by_id)

    imgflip = read_json(DATA / "candidates" / "imgflip_top100.json", {})
    counts = {
        "preparedRows": len(rows),
        "downloadedFiles": sum(1 for r in rows if r["path"].is_file()),
        "cameraReady": len(index_rows),
        "templates": len(index_rows),
        "panels": sum(len(t["panels"]) for t in index_rows),
        "candidateRegistry": int(imgflip.get("count", 0)),
        "duplicateRowsMerged": len(duplicates),
        "unresolvedDedupePairs": len(review_pairs),
        "excluded": len(excluded),
        "gapToTarget": max(0, TARGET_TEMPLATES - len(index_rows)),
        "target": TARGET_TEMPLATES,
    }
    by_reason: dict[str, int] = defaultdict(int)
    for e in excluded:
        by_reason[e["reason"]] += 1
    report = {
        "generatedAt": now_iso(),
        "featureModel": model,
        "target": TARGET_TEMPLATES,
        "counts": counts,
        "excludedByReason": dict(sorted(by_reason.items())),
        "excluded": excluded,
        "duplicates": duplicates,
        "reviewPairs": review_pairs,
        "categories": index["counts"]["byCategory"],
        "licenses": dict(sorted(defaultdict(int, {k: 1 for k in []}).items())),
        "statement": (
            f"{counts['cameraReady']} өөр, нийтлэх эрх нь шалгагдсан, камерт бэлэн мем индексжсэн. "
            f"1000-ийн зорилтоос {counts['gapToTarget']} зөрүүтэй. "
            "Үлдсэн мөрүүдэд эх сурвалжийн зөвшөөрөл, лиценз, давхардлын хүний шийдвэр эсвэл камерт харагдах шинж дутуу байна."
        ),
    }
    # License breakdown from the actual index, not a hand-written claim.
    lic_counts: dict[str, int] = defaultdict(int)
    for t in index_rows:
        lic_counts[t["attribution"]["license"]] += 1
    report["licenses"] = dict(sorted(lic_counts.items()))
    samples = build_samples(excluded)
    keep_samples = {Path(x["image"]).name for x in samples}
    for stale in (PUBLIC / "samples").glob("*.webp"):
        if stale.name not in keep_samples:
            stale.unlink()
    report["samples"] = len(samples)
    write_json(REPORT_OUT, report)
    write_json(PUBLIC_REPORT, report)
    write_attribution(index["templates"], report, model, samples)

    print("\n=== Catalog summary ===")
    for key, value in counts.items():
        print(f"  {key}: {value}")
    print(f"  licenses: {report['licenses']}")
    print(f"  excluded: {report['excludedByReason']}")
    if review_pairs:
        print(f"  REVIEW REQUIRED: {len(review_pairs)} pairs; open data/review/index.html")
    print(f"Index: {INDEX_OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BuildError as exc:
        print(f"BUILD FAILED: {exc}", file=sys.stderr)
        raise SystemExit(1)
