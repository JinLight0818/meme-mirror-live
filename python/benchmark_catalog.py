#!/usr/bin/env python3
"""Synthetic 1000-row benchmark for the catalog build stages.

This never writes to public/data or public/media. It clones the current
templates, serialises a 1000-row index, measures the image-preview encoder and
checks the feature-cache lookup path. The synthetic rows are benchmark data
only; they are not publishable sources and must not be committed to the index.
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import shutil
import tempfile
import time
from pathlib import Path

from common import DATA, INDEX_SCHEMA_VERSION, MEDIA, PUBLIC, ROOT, json_fingerprint, make_preview, read_json

try:
    import brotli  # type: ignore
except Exception:
    brotli = None


def clone_index(count: int) -> tuple[dict, list[dict]]:
    source = read_json(PUBLIC / "data" / "index.json", {})
    templates = source.get("templates") or []
    if not templates:
        raise SystemExit("No published index to clone; run npm run catalog:build first.")
    rows = []
    for i in range(count):
        base = templates[i % len(templates)]
        row = json.loads(json.dumps(base))
        tid = f"bench-{i + 1:04d}"
        row["id"] = tid
        row["name"] = f"{base.get('name', 'Bench')} {i + 1:04d}"
        row["family"] = f"bench-{i + 1:04d}"
        row["aliases"] = []
        row["formerIds"] = []
        # Unique paths keep the browser validator honest without shipping 1000
        # extra files. The load benchmark only parses metadata, never preloads.
        row["image"]["preview"] = f"media/{tid}.webp"
        row["image"]["thumb"] = f"media/{tid}-thumb.webp"
        for ref in row.get("references") or []:
            ref["id"] = f"{ref.get('id', 'primary')}-{i + 1:04d}"
            ref["image"]["preview"] = f"media/{tid}-{ref['id']}.webp"
            ref["image"]["thumb"] = f"media/{tid}-{ref['id']}-thumb.webp"
        rows.append(row)
    counts = {
        "templates": len(rows),
        "cameraReady": len(rows),
        "panels": sum(len(r.get("panels") or []) for r in rows),
        "references": sum(len(r.get("references") or []) for r in rows),
        "verifiedMemeCount": len(rows),
        "byCategory": {},
    }
    index = {
        "schemaVersion": source.get("schemaVersion", INDEX_SCHEMA_VERSION),
        "featureModel": source.get("featureModel", ""),
        "generatedAt": source.get("generatedAt", ""),
        "weightsVersion": source.get("weightsVersion", "signals-1"),
        "counts": counts,
        "templates": rows,
    }
    stable = {
        "schemaVersion": index["schemaVersion"],
        "featureModel": index["featureModel"],
        "weightsVersion": index["weightsVersion"],
        "counts": counts,
        "templates": rows,
    }
    index["contentSha256"] = json_fingerprint(stable)
    return index, rows


def preview_benchmark(rows: list[dict], work: Path, repeats: int) -> dict:
    """Encode real WebP previews from the published source previews."""
    # clone_index rewrites preview paths, so read the real content-addressed
    # media directory instead of trusting the synthetic row paths.
    sources = sorted(
        p for p in MEDIA.glob("*.webp") if "-thumb-" not in p.name and not p.name.startswith(".tmp-")
    )
    sources = sources[:6]
    if not sources:
        return {"skipped": "no published media"}
    out = work / "previews"
    out.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()
    total_bytes = 0
    made = 0
    for i in range(repeats):
        src = sources[i % len(sources)]
        dst = out / f"bench-{i:04d}.webp"
        _, _, size = make_preview(src, dst, 720, 84)
        total_bytes += size
        made += 1
    elapsed = time.perf_counter() - started
    return {
        "rows": made,
        "seconds": round(elapsed, 3),
        "msPerRow": round(elapsed * 1000 / max(1, made), 2),
        "bytesPerRow": round(total_bytes / max(1, made)),
        "outBytes": total_bytes,
    }


def feature_cache_benchmark(count: int) -> dict:
    jobs = read_json(DATA / "raw" / "feature_jobs.json", {}).get("jobs") or []
    features = read_json(DATA / "features.json", {}).get("rows") or []
    if not jobs or not features:
        return {"skipped": "no feature cache"}
    from common import panel_fingerprint

    started = time.perf_counter()
    hits = 0
    for i in range(count):
        job = jobs[i % len(jobs)]
        row = features[i % len(features)]
        fp = panel_fingerprint(row.get("sourceSha256", ""), job.get("box") or [0, 0, 1, 1], row.get("featureModel", ""))
        if fp == row.get("jobFingerprint") and row.get("key") == job.get("key"):
            hits += 1
    elapsed = time.perf_counter() - started
    return {
        "lookups": count,
        "seconds": round(elapsed, 6),
        "usPerLookup": round(elapsed * 1_000_000 / max(1, count), 2),
        "hitsInSyntheticPattern": hits,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--rows", type=int, default=1000)
    parser.add_argument("--out", default="/tmp/opencode/a2/catalog_benchmark.json")
    parser.add_argument("--skip-encode", action="store_true")
    args = parser.parse_args()
    started = time.perf_counter()
    index, rows = clone_index(args.rows)
    t_assemble = time.perf_counter() - started

    started = time.perf_counter()
    raw = json.dumps(index, ensure_ascii=False, indent=1).encode("utf-8")
    t_encode = time.perf_counter() - started

    started = time.perf_counter()
    parsed = json.loads(raw)
    t_parse = time.perf_counter() - started
    if len(parsed.get("templates", [])) != args.rows:
        raise SystemExit("benchmark index clone lost rows")

    gz = gzip.compress(raw, compresslevel=9)
    br = brotli.compress(raw, quality=11) if brotli else None

    work = Path(tempfile.mkdtemp(prefix="mm-bench-", dir="/tmp/opencode"))
    preview = {"skipped": "--skip-encode"}
    try:
        if not args.skip_encode:
            preview = preview_benchmark(rows, work, args.rows)
    finally:
        shutil.rmtree(work, ignore_errors=True)

    report = {
        "kind": "synthetic-benchmark-only",
        "rows": args.rows,
        "indexBytes": len(raw),
        "indexKiB": round(len(raw) / 1024, 1),
        "gzipBytes": len(gz),
        "brotliBytes": len(br) if br else None,
        "assembleSeconds": round(t_assemble, 4),
        "serializeSeconds": round(t_encode, 4),
        "parseSeconds": round(t_parse, 4),
        "previewEncode": preview,
        "featureCache": feature_cache_benchmark(args.rows),
        "note": "Synthetic rows clone the current published templates. Index bytes/load are representative; preview encoding uses real WebP bytes. Never publish this index.",
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(json.dumps(report, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
