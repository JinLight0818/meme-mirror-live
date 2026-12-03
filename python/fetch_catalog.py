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
    download_resumable,
    http_json,
    imageinfo_for_titles,
    now_iso,
    read_json,
    reference_meta_key,
    reference_slug,
    sha256_bytes,
    sha256_file,
    source_references,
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


def download_source(slot_id: str, meta: dict, template_id: str, reference_id: str) -> dict:
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    ext = ext_for(meta)
    target = DOWNLOAD_DIR / f"{slot_id}{ext}"
    sidecar = target.with_suffix(target.suffix + ".json")
    remote = meta.get("thumburl") or meta.get("url")
    if not remote:
        raise BuildError(f"{slot_id}: no download URL")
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
    print(f"  ↓ {slot_id}: {remote}")
    size, resumed = download_resumable(remote, target)
    sha = sha256_file(target)
    write_json(
        sidecar,
        {
            "templateId": template_id,
            "referenceId": reference_id,
            "remote": remote,
            "sourceSha1": meta.get("sha1"),
            "sha256": sha,
            "bytes": size,
            "resumed": resumed,
            "downloadedAt": now_iso(),
        },
    )
    return {
        "path": str(target.relative_to(ROOT)),
        "sha256": sha,
        "bytes": size,
        "remote": remote,
        "cached": False,
        "resumed": resumed,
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
    slots: list[tuple[dict, list[dict], dict]] = []
    titles: list[str] = []
    seen_titles: set[str] = set()
    for source in rows:
        refs = source_references(source)
        ref_ids = [r["id"] for r in refs]
        if len(ref_ids) != len(set(ref_ids)):
            raise BuildError(f"Duplicate reference id in {source['templateId']}")
        for ref in refs:
            slots.append((source, refs, ref))
            if ref["file"] not in seen_titles:
                titles.append(ref["file"])
                seen_titles.add(ref["file"])
    print(f"Fetching metadata for {len(titles)} curated Commons files…")
    meta = imageinfo_for_titles(titles)
    missing = [t for t in titles if t not in meta or not meta[t].get("url")]
    if missing:
        raise BuildError(f"Commons files missing: {missing[:5]}")
    cache = read_json(META_CACHE, {}) or {}
    cleared = available = cached_count = resumed_count = 0

    def download_identity(value: dict | None) -> tuple:
        value = value or {}
        return tuple(value.get(k) for k in ("path", "sha256", "bytes", "remote"))

    for source, refs, ref in slots:
        tid = source["templateId"]
        key = reference_meta_key(tid, ref, refs)
        m = meta[ref["file"]]
        lic = classify_license(m)
        cached = cache.get(key, {})
        old_download = download_identity(cached.get("download"))
        unchanged = (
            cached.get("meta") == m
            and cached.get("licenseCheck") == lic.__dict__
            and bool(cached.get("checkedAt"))
        )
        cached.update(
            {
                "templateId": tid,
                "referenceId": ref["id"],
                "file": ref["file"],
                "role": ref.get("role") or "reference",
                "meta": m,
                "licenseCheck": lic.__dict__,
                "checkedAt": cached.get("checkedAt") if unchanged else now_iso(),
            }
        )
        if args.refresh:
            p = (ROOT / cached.get("download", {}).get("path", "")).resolve()
            if p.is_file():
                p.unlink()
            side = p.with_suffix(p.suffix + ".json")
            if side.is_file():
                side.unlink()
            cached.pop("download", None)
        if lic.status == "cleared":
            try:
                cached["download"] = download_source(reference_slug(tid, ref, refs), m, tid, ref["id"])
                cached.pop("downloadError", None)
            except Exception as exc:
                cached["downloadError"] = str(exc)
                print(f"  ! {key}: download failed: {exc}", file=sys.stderr)
        else:
            cached["downloadError"] = f"rights {lic.status}: {lic.reason}"
        download = cached.get("download") or {}
        if download_identity(download) != old_download:
            cached["checkedAt"] = now_iso()
        if download.get("path"):
            available += 1
            if download.get("cached"):
                cached_count += 1
            if download.get("resumed"):
                resumed_count += 1
        if cached.get("licenseCheck", {}).get("status") == "cleared":
            cleared += 1
        cache[key] = cached
        write_json(META_CACHE, cache)
        time.sleep(0.15)
    fetch_imgflip_registry()
    write_json(
        RAW / "fetch_report.json",
        {
            "generatedAt": now_iso(),
            "curatedTemplates": len(rows),
            "curatedReferences": len(slots),
            "clearedReferences": cleared,
            "availableDownloads": available,
            "cachedDownloads": cached_count,
            "resumedDownloads": resumed_count,
            "missing": missing,
            "imgflipCandidates": read_json(DATA / "candidates" / "imgflip_top100.json", {}).get("count", 0),
        },
    )
    print(
        f"Metadata: {len(slots)} references from {len(rows)} templates, "
        f"{available} available ({cached_count} cached, {resumed_count} resumed), {cleared} cleared."
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BuildError as exc:
        print(f"FETCH FAILED: {exc}", file=sys.stderr)
        raise SystemExit(1)
