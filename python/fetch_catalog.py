#!/usr/bin/env python3
"""Fetch exactly the curated Commons files and the Imgflip candidate registry.

No candidate image is ever published just because it appeared in a search result.
Only files listed in data/curated_sources.json are downloaded for the catalog.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import sys
import time
from pathlib import Path

from common import (
    DATA,
    RAW,
    ROOT,
    BuildError,
    classify_license,
    commons_api,
    http_bytes,
    http_json,
    imageinfo_for_titles,
    now_iso,
    read_json,
    sha256_bytes,
    sha256_file,
    strip_html,
    write_json,
)

CURATED = DATA / "curated_sources.json"
META_CACHE = RAW / "sources_meta.json"
DOWNLOAD_DIR = RAW / "sources"


def ext_for(meta: dict) -> str:
    mime = meta.get("mime") or ""
    ext = mimetypes.guess_extension(mime) or ".img"
    return ".jpg" if ext == ".jpe" else ext


def download_source(template_id: str, meta: dict) -> dict:
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    ext = ext_for(meta)
    target = DOWNLOAD_DIR / f"{template_id}{ext}"
    sidecar = target.with_suffix(target.suffix + ".json")
    remote = meta.get("thumburl") or meta.get("url")
    if not remote:
        raise BuildError(f"{template_id}: no download URL")
    if target.exists() and sidecar.exists():
        old = read_json(sidecar, {})
        if old.get("remote") == remote and old.get("sourceSha1") == meta.get("sha1"):
            return {
                "path": str(target.relative_to(ROOT)),
                "sha256": sha256_file(target),
                "bytes": target.stat().st_size,
                "remote": remote,
                "cached": True,
            }
    print(f"  ↓ {template_id}: {remote}")
    data = http_bytes(remote)
    if len(data) < 2000:
        raise BuildError(f"{template_id}: downloaded file is suspiciously small")
    target.write_bytes(data)
    sha = sha256_bytes(data)
    write_json(
        sidecar,
        {
            "templateId": template_id,
            "remote": remote,
            "sourceSha1": meta.get("sha1"),
            "sha256": sha,
            "bytes": len(data),
            "downloadedAt": now_iso(),
        },
    )
    return {
        "path": str(target.relative_to(ROOT)),
        "sha256": sha,
        "bytes": len(data),
        "remote": remote,
        "cached": False,
    }


def fetch_imgflip_registry() -> dict:
    path = DATA / "candidates" / "imgflip_top100.json"
    try:
        data = http_json("https://api.imgflip.com/get_memes")
        memes = data.get("data", {}).get("memes", [])
        out = {
            "source": "https://api.imgflip.com/get_memes",
            "fetchedAt": now_iso(),
            "apiRights": "API provides template metadata and URLs; it does not grant redistribution rights for the images.",
            "status": "candidate-only",
            "count": len(memes),
            "rows": [
                {
                    "externalId": m.get("id"),
                    "name": m.get("name"),
                    "url": m.get("url"),
                    "width": m.get("width"),
                    "height": m.get("height"),
                    "box_count": m.get("box_count"),
                    "captions": m.get("captions"),
                    "rightsStatus": "not-cleared",
                    "publishable": False,
                }
                for m in memes
            ],
        }
        write_json(path, out)
        print(f"Imgflip candidate registry: {len(memes)} rows (not published)")
        return out
    except Exception as exc:
        print(f"WARNING: Imgflip candidate registry unavailable: {exc}", file=sys.stderr)
        return read_json(path, {"rows": [], "count": 0})


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--refresh", action="store_true", help="Redownload even if cached")
    args = parser.parse_args()
    curated = read_json(CURATED)
    if not curated or not curated.get("sources"):
        raise BuildError(f"No curated sources at {CURATED}")
    rows = curated["sources"]
    ids = [r["templateId"] for r in rows]
    if len(ids) != len(set(ids)):
        raise BuildError("Duplicate templateId in curated_sources.json")
    titles = [r["file"] for r in rows]
    print(f"Fetching metadata for {len(titles)} curated Commons files…")
    meta = imageinfo_for_titles(titles)
    missing = [t for t in titles if t not in meta or not meta[t].get("url")]
    if missing:
        raise BuildError(f"Commons files missing: {missing[:5]}")
    cache = read_json(META_CACHE, {}) or {}
    for source in rows:
        tid = source["templateId"]
        m = meta[source["file"]]
        lic = classify_license(m)
        cached = cache.get(tid, {})
        cached.update(
            {
                "templateId": tid,
                "file": source["file"],
                "meta": m,
                "licenseCheck": lic.__dict__,
                "checkedAt": now_iso(),
            }
        )
        if args.refresh:
            p = (ROOT / cached.get("download", {}).get("path", "")).resolve()
            if p.is_file():
                p.unlink()
            side = p.with_suffix(p.suffix + ".json")
            if side.is_file():
                side.unlink()
        if lic.status == "cleared":
            try:
                cached["download"] = download_source(tid, m)
            except Exception as exc:
                cached["downloadError"] = str(exc)
                print(f"  ! {tid}: download failed: {exc}", file=sys.stderr)
        else:
            cached["downloadError"] = f"rights {lic.status}: {lic.reason}"
        cache[tid] = cached
        write_json(META_CACHE, cache)
        time.sleep(0.15)
    fetch_imgflip_registry()
    write_json(
        RAW / "fetch_report.json",
        {
            "generatedAt": now_iso(),
            "curated": len(rows),
            "cleared": sum(1 for r in cache.values() if r.get("licenseCheck", {}).get("status") == "cleared"),
            "downloaded": sum(1 for r in cache.values() if r.get("download")),
            "missing": missing,
            "imgflipCandidates": read_json(DATA / "candidates" / "imgflip_top100.json", {}).get("count", 0),
        },
    )
    print(
        f"Metadata: {len(cache)} rows, "
        f"{sum(1 for r in cache.values() if r.get('download'))} downloaded, "
        f"{sum(1 for r in cache.values() if r.get('licenseCheck', {}).get('status') == 'cleared')} cleared."
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BuildError as exc:
        print(f"FETCH FAILED: {exc}", file=sys.stderr)
        raise SystemExit(1)
