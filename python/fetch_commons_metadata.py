#!/usr/bin/env python3
"""Fetch Wikimedia Commons metadata for candidate meme files.

The crawl output is only a starting point: every row must still pass the
license, image, dedupe and feature gates in build_catalog.py.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://commons.wikimedia.org/w/api.php"
UA = "meme-mirror-live/0.2 (catalog build; contact: munkhjin067@gmail.com)"
ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
CACHE = RAW / "commons_metadata.json"


def api(params: dict) -> dict:
    params = {"format": "json", "formatversion": "2", "maxlag": "5", **params}
    url = API + "?" + urllib.parse.urlencode(params)
    last = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as res:
                data = json.load(res)
            if "error" in data:
                raise RuntimeError(data["error"])
            return data
        except Exception as exc:  # rate limits and transient network errors
            last = exc
            time.sleep(2 + attempt * 4)
    raise RuntimeError(f"Commons API failed after retries: {last}\n{url}")


def strip_html(value: str | None) -> str:
    if not value:
        return ""
    value = re.sub(r"<[^>]+>", " ", value)
    value = re.sub(r"&nbsp;", " ", value)
    value = re.sub(r"&amp;", "&", value)
    value = re.sub(r"&quot;", '"', value)
    value = re.sub(r"&#39;", "'", value)
    return re.sub(r"\s+", " ", value).strip()


def chunks(seq: list, size: int):
    for i in range(0, len(seq), size):
        yield seq[i : i + size]


def fetch(title_batches: list[list[str]]) -> list[dict]:
    rows: list[dict] = []
    for batch in title_batches:
        data = api(
            {
                "action": "query",
                "titles": "|".join(batch),
                "prop": "imageinfo",
                "iiprop": "url|size|mime|sha1|extmetadata",
                "iiurlwidth": "1200",
                "iiextmetadatafilter": "LicenseShortName|LicenseUrl|UsageTerms|Artist|Credit|ImageDescription|DateTimeOriginal|Attribution|AttributionRequired|Copyrighted|Restrictions|License",
            }
        )
        for page in data.get("query", {}).get("pages", []):
            info = (page.get("imageinfo") or [{}])[0]
            meta = info.get("extmetadata", {}) if info else {}
            rows.append(
                {
                    "title": page.get("title"),
                    "pageid": page.get("pageid"),
                    "descriptionurl": info.get("descriptionurl"),
                    "url": info.get("url"),
                    "thumburl": info.get("thumburl"),
                    "width": info.get("width"),
                    "height": info.get("height"),
                    "mime": info.get("mime"),
                    "sha1": info.get("sha1"),
                    "license": strip_html((meta.get("LicenseShortName") or {}).get("value")),
                    "license_url": (meta.get("LicenseUrl") or {}).get("value") or "",
                    "usage_terms": strip_html((meta.get("UsageTerms") or {}).get("value")),
                    "artist": strip_html((meta.get("Artist") or {}).get("value")),
                    "credit": strip_html((meta.get("Credit") or {}).get("value")),
                    "description": strip_html((meta.get("ImageDescription") or {}).get("value")),
                    "date": strip_html((meta.get("DateTimeOriginal") or {}).get("value")),
                    "attribution": strip_html((meta.get("Attribution") or {}).get("value")),
                    "attribution_required": (meta.get("AttributionRequired") or {}).get("value"),
                    "copyrighted": (meta.get("Copyrighted") or {}).get("value"),
                    "restrictions": strip_html((meta.get("Restrictions") or {}).get("value")),
                }
            )
        print(f"  metadata {len(rows)}", flush=True)
        time.sleep(0.35)
    return rows


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", default=str(RAW / "commons_memes.json"))
    parser.add_argument("--out", default=str(CACHE))
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    source = json.loads(Path(args.input).read_text())
    titles = [f["title"] for f in source["files"] if f.get("ns") == 6]
    if args.limit:
        titles = titles[: args.limit]
    if not titles:
        print("No titles found", file=sys.stderr)
        return 1

    cache: dict[str, dict] = {}
    if CACHE.exists():
        cached = json.loads(CACHE.read_text())
        cache = {row["title"]: row for row in cached.get("rows", [])}
        print(f"loaded {len(cache)} cached rows")
    todo = [t for t in titles if t not in cache]
    print(f"{len(titles)} files, {len(todo)} to fetch", flush=True)
    for batch in chunks(todo, 40):
        rows = fetch([batch])
        for row in rows:
            if row.get("title"):
                cache[row["title"]] = row
        out = {"generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "rows": list(cache.values())}
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print(f"wrote {len(cache)} rows to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
