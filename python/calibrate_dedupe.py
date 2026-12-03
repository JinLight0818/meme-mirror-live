#!/usr/bin/env python3
"""Calibrate the perceptual-hash thresholds on labelled pairs of catalog previews.

The generated pairs are only calibration fixtures; they are never catalog rows.
Approved "same" pairs are geometry/format variants of one source. "Different"
pairs are two distinct meme concepts.
"""
from __future__ import annotations

import io
import json
from pathlib import Path

from PIL import Image, ImageOps

from common import DATA, PUBLIC, ROOT, min_hash_distance, phash_variants, read_json, write_json

MEDIA = PUBLIC / "media"


def h(image: Image.Image) -> dict[str, int]:
    return phash_variants(image)


def transformed(image: Image.Image):
    out = {}
    buf = io.BytesIO()
    image.resize((max(40, image.width // 2), max(40, image.height // 2))).save(buf, "JPEG", quality=48)
    out["resized_jpeg"] = Image.open(io.BytesIO(buf.getvalue())).convert("RGB")
    out["mirrored"] = ImageOps.mirror(image)
    bordered = Image.new("RGB", (image.width + 80, image.height + 60), (12, 12, 16))
    bordered.paste(image, (40, 30))
    out["bordered"] = bordered
    cropped = image.crop((int(image.width * 0.1), int(image.height * 0.08), image.width, image.height))
    out["cropped"] = cropped
    return out


def main() -> int:
    index = read_json(PUBLIC / "data" / "index.json", {})
    templates = index.get("templates") or []
    if len(templates) < 2:
        print("Need at least two catalog previews")
        return 1
    same = []
    different = []
    for i, t in enumerate(templates):
        path = PUBLIC / t["image"]["preview"]
        with Image.open(path) as im:
            img = im.convert("RGB")
        base = h(img)
        for label, variant in transformed(img).items():
            d, kind = min_hash_distance(base, h(variant))
            same.append({"template": t["id"], "transform": label, "distance": d, "matchedVariants": kind})
        for j in range(i + 1, len(templates)):
            other = templates[j]
            with Image.open(PUBLIC / other["image"]["preview"]) as im:
                o = im.convert("RGB")
            d, kind = min_hash_distance(base, h(o))
            different.append({"a": t["id"], "b": other["id"], "distance": d, "matchedVariants": kind})
    same_max = max((x["distance"] for x in same), default=0)
    diff_min = min((x["distance"] for x in different), default=64)
    cfg = read_json(DATA / "dedupe_config.json", {})
    report = {
        "generatedAt": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(timespec="seconds"),
        "samePairs": same,
        "differentPairs": different,
        "sameMax": same_max,
        "differentMin": diff_min,
        "thresholds": cfg,
        "statement": (
            f"Calibration: worst same-source distance {same_max}, closest different-meme distance {diff_min}. "
            f"Values 0-{cfg.get('sameMax', 4)} merge automatically, "
            f"{cfg.get('sameMax', 4) + 1}-{cfg.get('reviewMax', 18)} go to manual review; "
            f">= {cfg.get('reviewMax', 18) + 1} stay separate."
        ),
    }
    write_json(DATA / "dedupe_calibration.json", report)
    print(report["statement"])
    for p in same:
        print(f"  same  {p['distance']:2d}  {p['template']} {p['transform']} ({p['matchedVariants']})")
    for p in different:
        print(f"  diff  {p['distance']:2d}  {p['a']} vs {p['b']} ({p['matchedVariants']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
