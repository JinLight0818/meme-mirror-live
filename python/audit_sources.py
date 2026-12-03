#!/usr/bin/env python3
"""Summarise the source funnel without hiding rejected or pending rows.

This script only reads committed metadata and the built catalog. It never
downloads an image, so it is safe to run after `catalog:build -- --skip-fetch`.
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

from common import DATA, PUBLIC, ROOT, TARGET_TEMPLATES, now_iso, read_json, write_json

INDEX = PUBLIC / "data" / "index.json"
REPORT = DATA / "report.json"
CANDIDATES = DATA / "candidates" / "source_candidates.json"
NAMES = DATA / "candidates" / "name_catalog.json"
OUT_JSON = DATA / "source_funnel.json"
OUT_MD = ROOT / "docs" / "source-audit.md"

# The six camera-ready IDs on the base commit (903c794). `planking` was prepared
# but not camera-ready there, so recovering it also counts as progress.
BASELINE_IDS = {
    "merkel-raute",
    "ice-bucket-challenge",
    "tebowing",
    "owling",
    "dab",
    "gangnam-style",
}
CHECKPOINTS = (25, 100, 250, 500, 1000)


def summarize_funnel(rows: list[dict]) -> dict:
    """Return per-source and overall funnel counts for candidate rows.

    A row is only counted as found when it names an image or a source page.
    Duplicate-concept rows count as a resolved duplicate decision, not as a
    separate publishable template.
    """
    by_source: dict[str, dict] = defaultdict(lambda: {"found": 0, "rightsCleared": 0, "dedupeResolved": 0, "cameraReady": 0})
    for row in rows:
        source = row.get("source") or "unknown"
        bucket = by_source[source]
        if row.get("title") or row.get("page"):
            bucket["found"] += 1
        if row.get("rightsStatus") == "cleared":
            bucket["rightsCleared"] += 1
            if row.get("dedupeStatus") in ("unique", "duplicate-concept"):
                bucket["dedupeResolved"] += 1
        if row.get("cameraStatus") == "camera-ready" and row.get("published"):
            bucket["cameraReady"] += 1
    overall = {key: sum(item[key] for item in by_source.values()) for key in ("found", "rightsCleared", "dedupeResolved", "cameraReady")}
    return {"overall": overall, "bySource": dict(sorted(by_source.items()))}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--write", action="store_true", help="write data/source_funnel.json and docs/source-audit.md")
    args = parser.parse_args()

    index = read_json(INDEX, {})
    report = read_json(REPORT, {})
    candidates = read_json(CANDIDATES, {})
    names = read_json(NAMES, {})
    templates = index.get("templates") or []
    rows = candidates.get("candidates") or []
    if not templates:
        print("No index templates. Run `npm run catalog:build` first.", file=sys.stderr)
        return 1

    ids = {t["id"] for t in templates}
    new_ids = sorted(ids - BASELINE_IDS)
    missing_baseline = sorted(BASELINE_IDS - ids)
    category_counts: dict[str, int] = Counter()
    role_counts: dict[str, int] = Counter()
    type_counts: dict[str, int] = Counter()
    for t in templates:
        for category in t.get("categories") or []:
            category_counts[category] += 1
        provenance = t.get("provenance") or {}
        role_counts[provenance.get("imageRole") or "unrecorded"] += 1
        type_counts[provenance.get("imageType") or "unrecorded"] += 1

    funnel = summarize_funnel(rows)
    pending = {
        "twoPerson": [r for r in rows if r.get("cameraStatus") == "pending-two-person"],
        "videoOrGroup": [r for r in rows if str(r.get("cameraStatus", "")).startswith("hold-")],
        "rightsOrReview": [r for r in rows if r.get("rightsStatus") in ("blocked", "review-needed")],
        "rejectedNoPose": [r for r in rows if r.get("cameraStatus") == "rejected-no-pose" or r.get("cameraStatus") == "rejected-not-a-pose"],
        "duplicateConcept": [r for r in rows if r.get("dedupeStatus") == "duplicate-concept"],
    }
    pending_counts = {key: len(value) for key, value in pending.items()}
    checkpoints = [
        {
            "at": point,
            "cameraReady": len(templates),
            "reached": len(templates) >= point,
            "remaining": max(0, point - len(templates)),
        }
        for point in CHECKPOINTS
    ]
    counts = report.get("counts") or {}
    summary = {
        "generatedAt": now_iso(),
        "target": TARGET_TEMPLATES,
        "catalog": {
            "cameraReady": len(templates),
            "preparedRows": counts.get("preparedRows", 0),
            "baselineCameraReady": len(BASELINE_IDS),
            "newOrRecovered": len(new_ids),
            "newIds": new_ids,
            "missingBaselineIds": missing_baseline,
            "gapToTarget": max(0, TARGET_TEMPLATES - len(templates)),
            "byCategory": dict(sorted(category_counts.items())),
            "byImageRole": dict(sorted(role_counts.items())),
            "byImageType": dict(sorted(type_counts.items())),
            "twoPersonPublished": 0,
            "sequencePublished": sum(1 for t in templates if t.get("sequenceMode") == "ordered-panels"),
        },
        "nameDiscovery": {
            "imgflipRows": (names.get("imgflip") or {}).get("count", 0),
            "imgflipPoseRelevant": sum(1 for r in (names.get("imgflip") or {}).get("rows", []) if r.get("poseRelevant")),
            "metamemeTemplateRows": (names.get("metameme") or {}).get("templateRows", 0),
            "metamemePoseRows": len((names.get("metameme") or {}).get("rows", [])),
            "note": "Names are discovery keys. Imgflip images are not publishable under the API response.",
        },
        "funnel": funnel,
        "pendingCounts": pending_counts,
        "pending": {key: [r["id"] for r in value] for key, value in pending.items()},
        "checkpoints": checkpoints,
        "statement": (
            f"{len(templates)} camera-ready templates, {len(new_ids)} new or recovered versus the 6-row baseline. "
            f"{pending_counts['twoPerson']} two-person candidates and {pending_counts['videoOrGroup']} video/group candidates are rights-cleared but not camera-ready; "
            f"{pending_counts['rightsOrReview']} rows are blocked or need rights review. Target 1000 is not met and is not padded with duplicates."
        ),
    }

    print(json.dumps({"catalog": summary["catalog"], "funnel": funnel, "pendingCounts": pending_counts, "checkpoints": checkpoints}, ensure_ascii=False, indent=1))
    if args.write:
        write_json(OUT_JSON, summary)
        OUT_MD.parent.mkdir(parents=True, exist_ok=True)
        lines = [
            "# Эх сурвалжийн аудит ба funnel",
            "",
            f"Үүсгэсэн: {summary['generatedAt']} · Суурь: 903c794 · Зорилтот: {TARGET_TEMPLATES}",
            "",
            "## Камерт бэлэн байдал",
            "",
            "| Хэмжигдэхүүн | Утга |",
            "|---|---:|",
            f"| Камерт бэлэн мөр | **{len(templates)}** |",
            f"| Суурь 6-аас шинэ/сэргэсэн | **{len(new_ids)}** |",
            f"| 1000-ийн зорилтоос зөрүү | {summary['catalog']['gapToTarget']} |",
            f"| Хоёр хүн (нийтэлсэн) | 0 |",
            f"| Дараалсан хоёр үйлдэл (нийтэлсэн) | 0 |",
            "",
            "Шинэ/сэргэсэн ID: " + ", ".join(f"`{x}`" for x in new_ids),
            "",
            "## Эх сурвалж бүрийн funnel",
            "",
            "| Эх сурвалж | Олсон | Эрх тодорхой | Давхардал шийдсэн | Камерт бэлэн |",
            "|---|---:|---:|---:|---:|",
        ]
        for source, bucket in funnel["bySource"].items():
            lines.append(f"| {source} | {bucket['found']} | {bucket['rightsCleared']} | {bucket['dedupeResolved']} | {bucket['cameraReady']} |")
        lines += [
            f"| **Нийт** | **{funnel['overall']['found']}** | **{funnel['overall']['rightsCleared']}** | **{funnel['overall']['dedupeResolved']}** | **{funnel['overall']['cameraReady']}** |",
            "",
            "`Олсон` нь API-ийн нийт hit биш, бидний нээж шалгасан мөр. Openverse болон музейн эх сурвалж нь бие даасан хайлт/эрхийн шалгалтад ашиглагдсан; тэдгээрийн цэвэр өвөрмөц мөр одоогоор камерт бэлэн болоогүй.",
            "",
            "## Төрлөөр",
            "",
            "| Төрөл | Тоо |",
            "|---|---:|",
        ]
        for category in ("head", "hand_face", "upper_body", "full_body"):
            lines.append(f"| {category} | {category_counts.get(category, 0)} |")
        lines += [
            "| two_people (нийтлээгүй) | 0 |",
            "| sequence (нийтлээгүй) | 0 |",
            "",
            "## Зургийн үүрэг",
            "",
            "| Үүрэг | Тоо |",
            "|---|---:|",
        ]
        for role, count in sorted(role_counts.items()):
            lines.append(f"| {role} | {count} |")
        lines += [
            "",
            "## Шийдвэр хүлээж буй",
            "",
            f"- Хоёр хүн: {pending_counts['twoPerson']} — " + ", ".join(f"`{x}`" for x in summary["pending"]["twoPerson"]),
            f"- Видео/бүлэг: {pending_counts['videoOrGroup']} — " + ", ".join(f"`{x}`" for x in summary["pending"]["videoOrGroup"]),
            f"- Эрх/шалгалт: {pending_counts['rightsOrReview']} — " + ", ".join(f"`{x}`" for x in summary["pending"]["rightsOrReview"]),
            f"- Поз илрээгүй: {pending_counts['rejectedNoPose']} — " + ", ".join(f"`{x}`" for x in summary["pending"]["rejectedNoPose"]),
            f"- Давхардал: {pending_counts['duplicateConcept']} — " + ", ".join(f"`{x}`" for x in summary["pending"]["duplicateConcept"]),
            "",
            "Хоёр хүний 2 өвөрмөц концепт (Horsemaning, American Gothic) эрх нь тодорхой, давхардалгүй, гэхдээ одоогийн нэг хүний matcher-т орохгүй. A3-д `twoPeople` дэмжлэг хэрэгтэй.",
            "",
            "## Ахицын завсрын тоо",
            "",
            "| Тоо | Хүрсэн | Үлдсэн |",
            "|---:|---|---:|",
        ]
        for cp in checkpoints:
            lines.append(f"| {cp['at']} | {'тийм' if cp['reached'] else 'үгүй'} | {cp['remaining']} |")
        lines += [
            "",
            "## Тайлбар",
            "",
            "- Imgflip-ийн `/get_memes` нь 100 загвар буцаасан ч зургийг дахин нийтлэх эрх өгөхгүй. Нэр/alias/хөдөлгөөнийг `data/candidates/name_catalog.json`-д тусдаа хадгалсан.",
            "- MetaMeme-ийн 2,330 мөрөөс зөвхөн позтой холбоотой 9 нэрийг каталогт холбосон; бусад нь эрхгүй Imgflip эх эсвэл статик поз биш.",
            "- Позыг өөр хүн давтсан зураг, эх зургийн эрхтэй хувилбар, алдартай эх гэсэн ялгааг `provenance.imageRole` талбарт хадгалсан.",
            "- 14 мөр бүгд Wikimedia Commons-ийн эрх нь шалгагдсан файл; бүрэн эх зураг `data/raw/sources/`-д, Git-д ороогүй. URL + SHA-256-г `data/source_handoff.json`-оос авна.",
        ]
        OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(f"Wrote {OUT_JSON.relative_to(ROOT)} and {OUT_MD.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001 - CLI should print a short error
        print(f"AUDIT FAILED: {exc}", file=sys.stderr)
        raise SystemExit(1)
