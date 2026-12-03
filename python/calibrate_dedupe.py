#!/usr/bin/env python3
"""Calibrate pHash + local-geometry dedupe on labelled pairs of real previews.

The generated pairs are only calibration fixtures; they are never catalog rows.
Approved "same" pairs are geometry/format variants of one source. "Different"
pairs are two distinct meme concepts, including the deliberately similar Dab /
Gangnam poses.
"""
from __future__ import annotations

import io
import json
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

from common import DATA, PUBLIC, min_hash_distance, phash_variants, local_match, read_json, write_json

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
    out["cropped"] = image.crop((int(image.width * 0.1), int(image.height * 0.08), image.width, image.height))
    out["crop65"] = image.crop(
        (
            int(image.width * 0.175),
            int(image.height * 0.175),
            int(image.width * 0.825),
            int(image.height * 0.825),
        )
    )
    text = image.copy()
    draw = ImageDraw.Draw(text)
    draw.rectangle([0, 0, text.width, int(text.height * 0.18)], fill=(0, 0, 0))
    draw.text((10, 10), "TOP TEXT BOTTOM TEXT", fill=(255, 255, 255))
    out["text"] = text
    border_text = bordered.copy()
    draw = ImageDraw.Draw(border_text)
    draw.rectangle([0, 0, border_text.width, int(border_text.height * 0.12)], fill=(0, 0, 0))
    draw.text((10, 5), "TOP TEXT", fill=(255, 255, 255))
    out["bordertext"] = border_text
    aspect = Image.new("RGB", (max(image.size), max(image.size)), image.getpixel((2, 2)))
    aspect.paste(image, ((aspect.width - image.width) // 2, (aspect.height - image.height) // 2))
    out["aspect_square"] = aspect
    screenshot = Image.new("RGB", (image.width, image.height + int(image.height * 0.14)), (28, 28, 32))
    screenshot.paste(image, (0, int(image.height * 0.09)))
    draw = ImageDraw.Draw(screenshot)
    for i, color in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        y = int(image.height * 0.045)
        draw.ellipse([10 + i * 18, y - 5, 20 + i * 18, y + 5], fill=color)
    out["screenshot"] = screenshot
    combo = Image.new("RGB", (max(border_text.size), max(border_text.size)), (12, 12, 16))
    combo.paste(border_text, ((combo.width - border_text.width) // 2, (combo.height - border_text.height) // 2))
    out["frame_text_aspect"] = combo
    return out


def local_for(base_path: Path, variant: Image.Image, work: Path, name: str) -> dict:
    path = work / f"{name}.jpg"
    variant.convert("RGB").save(path, "JPEG", quality=88)
    return local_match(base_path, path)


def classify(d: int, label: str, local: dict, cfg: dict) -> str:
    same_max = int(cfg.get("sameMax", 4))
    review_max = int(cfg.get("reviewMax", 18))
    crop_review_max = int(cfg.get("cropReviewMax", review_max))
    limit = max(review_max, crop_review_max) if label.split(":")[-1].startswith("crop") else review_max
    if local.get("strong"):
        return "merge-local-geometry"
    if d <= same_max:
        return "merge-phash"
    if d <= limit:
        return "review"
    return "separate"


def main() -> int:
    index = read_json(PUBLIC / "data" / "index.json", {})
    templates = index.get("templates") or []
    if len(templates) < 2:
        print("Need at least two catalog previews")
        return 1
    cfg = read_json(DATA / "dedupe_config.json", {})
    same = []
    different = []
    with tempfile.TemporaryDirectory(prefix="mm-calibrate-") as tmp:
        work = Path(tmp)
        for i, t in enumerate(templates):
            path = PUBLIC / t["image"]["preview"]
            with Image.open(path) as im:
                img = im.convert("RGB")
            base = h(img)
            for label, variant in transformed(img).items():
                d, kind = min_hash_distance(base, h(variant))
                local = local_for(path, variant, work, f"{t['id']}-{label}")
                same.append(
                    {
                        "template": t["id"],
                        "transform": label,
                        "distance": d,
                        "matchedVariants": kind,
                        "local": local,
                        "outcome": classify(d, kind, local, cfg),
                    }
                )
            for j in range(i + 1, len(templates)):
                other = templates[j]
                other_path = PUBLIC / other["image"]["preview"]
                with Image.open(other_path) as im:
                    o = im.convert("RGB")
                d, kind = min_hash_distance(base, h(o))
                local = local_match(path, other_path)
                different.append(
                    {
                        "a": t["id"],
                        "b": other["id"],
                        "distance": d,
                        "matchedVariants": kind,
                        "local": local,
                        "outcome": classify(d, kind, local, cfg),
                    }
                )
    same_max = max((x["distance"] for x in same), default=0)
    diff_min = min((x["distance"] for x in different), default=64)
    merged_same = sum(1 for x in same if x["outcome"].startswith("merge"))
    reviewed_same = sum(1 for x in same if x["outcome"] == "review")
    merged_different = [x for x in different if x["outcome"].startswith("merge")]
    separated_same = [x for x in same if x["outcome"] == "separate"]
    review_different = [x for x in different if x["outcome"] == "review"]
    review_desc = ", ".join(f"{x['a']}/{x['b']}" for x in review_different)
    report = {
        "generatedAt": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(timespec="seconds"),
        "samePairs": same,
        "differentPairs": different,
        "sameMax": same_max,
        "differentMin": diff_min,
        "thresholds": cfg,
        "summary": {
            "samePairs": len(same),
            "autoMergedSame": merged_same,
            "reviewSame": reviewed_same,
            "wronglySeparatedSame": len(separated_same),
            "differentPairs": len(different),
            "differentReviewPairs": len(review_different),
            "wronglyMergedDifferent": len(merged_different),
            "strongLocalSame": sum(1 for x in same if (x["local"] or {}).get("strong")),
            "strongLocalDifferent": sum(1 for x in different if (x["local"] or {}).get("strong")),
        },
        "differentReview": [
            {"a": x["a"], "b": x["b"], "distance": x["distance"], "matchedVariants": x["matchedVariants"]}
            for x in review_different
        ],
        "statement": (
            f"Calibration: worst same-source pHash distance {same_max}, closest different-meme distance {diff_min}. "
            f"{merged_same}/{len(same)} same-source variants merge (pHash or local ORB+RANSAC); "
            f"{reviewed_same} same-source variants stay in review; "
            f"{len(review_different)} different-meme pairs fall in the review band and need an explicit decision "
            f"({review_desc} are settled as different in data/dedupe_decisions.json); "
            f"{len(merged_different)} different-meme pairs merged incorrectly. "
            f"Text, border, aspect-ratio, screenshot and 65% crop variants are real pixels from the {len(templates)} catalog previews."
        ),
    }
    if merged_different or separated_same:
        print("CALIBRATION FAILED: unsafe merge/separate outcome")
        for x in merged_different:
            print("  wrongly merged different", x)
        for x in separated_same:
            print("  wrongly separated same", x)
        return 1
    write_json(DATA / "dedupe_calibration.json", report)
    print(report["statement"])
    for p in same:
        print(f"  same  d={p['distance']:2d} {p['template']:24s} {p['transform']:16s} {p['outcome']:22s} {p['matchedVariants']}")
    for p in different:
        print(f"  diff  d={p['distance']:2d} {p['a']:24s} vs {p['b']:24s} {p['outcome']:22s} {p['matchedVariants']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
