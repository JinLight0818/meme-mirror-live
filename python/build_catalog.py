#!/usr/bin/env python3
"""Build the static catalog: previews, dedupe report, shared features and index.

Only rows that pass rights, dedupe, image and camera-readiness gates enter
public/data/index.json. The full source image is kept out of the published tree.

The build is staged so an interrupted run cannot point the old index at new
media: previews are content-addressed and written first, the index is replaced
atomically last, and only then are unreferenced media files removed.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from collections import defaultdict
from pathlib import Path

from common import (
    DATA,
    INDEX_SCHEMA_VERSION,
    LOCAL_VERIFY_MAX,
    MEDIA,
    PUBLIC,
    RAW,
    ROOT,
    TARGET_TEMPLATES,
    TODAY,
    BuildError,
    canonical_json,
    classify_license,
    download_resumable,
    esc,
    feature_model_from_source,
    hamming,
    http_bytes,
    imageinfo_for_titles,
    index_schema_from_source,
    json_fingerprint,
    load_signal_defs,
    local_match,
    make_preview,
    min_hash_distance,
    normalize_panel,
    now_iso,
    panel_fingerprint,
    phash_variants,
    read_json,
    reference_meta_key,
    reference_slug,
    sha256_file,
    sha256_json,
    source_references,
    stable_build_timestamp,
    write_json,
)
from dedupe import canonical_rank, normalize_decisions, pair_key
from PIL import Image, ImageOps

CURATED = DATA / "curated_sources.json"
SOURCES_META = RAW / "sources_meta.json"
FEATURES = DATA / "features.json"
DEDUPE_CONFIG = DATA / "dedupe_config.json"
DEDUPE_DECISIONS = DATA / "dedupe_decisions.json"
TEMPLATE_ALIASES = DATA / "template_aliases.json"
BASELINE = DATA / "catalog_baseline.json"
A1_HANDOFF = DATA / "a1_handoff.json"
CAMERA_READY_EXCLUSIONS = DATA / "camera_ready_exclusions.json"
FEATURE_JOBS = RAW / "feature_jobs.json"
INDEX_OUT = PUBLIC / "data" / "index.json"
REPORT_OUT = DATA / "report.json"
PUBLIC_REPORT = PUBLIC / "data" / "catalog-report.json"
SNAPSHOT = DATA / "catalog_snapshot.json"
# Bump when WebP encoding settings change so cached previews are not reused
# across incompatible encoders.
PREVIEW_VERSION = "webp-v2"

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


def load_inputs() -> tuple[list[dict], dict, dict, dict, list[dict], dict]:
    curated = read_json(CURATED)
    if not curated or not curated.get("sources"):
        raise BuildError(f"No curated sources in {CURATED}")
    meta = read_json(SOURCES_META, {})
    if not meta:
        raise BuildError("No source metadata. Run python/fetch_catalog.py")
    dedupe_cfg = read_json(DEDUPE_CONFIG, {})
    known_ids = {str(s["templateId"]) for s in curated["sources"]}
    decisions, decision_rows = normalize_decisions(read_json(DEDUPE_DECISIONS, {"decisions": []}), known_ids=known_ids)
    aliases_raw = read_json(TEMPLATE_ALIASES, {"aliases": {}})
    aliases = aliases_raw.get("aliases", aliases_raw) if isinstance(aliases_raw, dict) else {}
    return curated["sources"], meta, dedupe_cfg, decisions, decision_rows, aliases


def prepare_rows(sources: list[dict], meta: dict) -> tuple[list[dict], list[dict]]:
    """Resolve licenses and files for every reference, then group by template.

    A blocked/missing reference is dropped with a reason. The template survives
    when at least one reference is publishable, so a bad supplementary panel
    cannot silently take a good source out of the catalog.
    """
    rows: list[dict] = []
    excluded: list[dict] = []
    for source in sources:
        tid = source["templateId"]
        try:
            refs = source_references(source)
        except Exception as exc:
            excluded.append({"id": tid, "reason": "bad-reference", "detail": str(exc), "name": source.get("name")})
            continue
        prepared: list[dict] = []
        ref_rejections: list[dict] = []
        for ref in refs:
            key = reference_meta_key(tid, ref, refs)
            entry = meta.get(key) or (meta.get(tid) if len(refs) == 1 else None)
            rid = ref["id"]
            if not entry:
                ref_rejections.append({"referenceId": rid, "reason": "no-metadata", "detail": f"{key} sources_meta.json-д байхгүй"})
                continue
            lic = classify_license(entry["meta"])
            if entry.get("licenseCheck", {}).get("status") != "cleared":
                entry["licenseCheck"] = lic.__dict__
            if lic.status != "cleared":
                ref_rejections.append({"referenceId": rid, "reason": f"rights-{lic.status}", "detail": lic.reason, "name": source.get("name")})
                continue
            dl = entry.get("download")
            if not dl or not dl.get("path"):
                ref_rejections.append({"referenceId": rid, "reason": "no-download", "detail": entry.get("downloadError", "no file"), "name": source.get("name")})
                continue
            path = (ROOT / dl["path"]).resolve()
            if not path.is_file():
                ref_rejections.append({"referenceId": rid, "reason": "missing-file", "detail": str(path), "name": source.get("name")})
                continue
            sha = sha256_file(path)
            if dl.get("sha256") and sha != dl["sha256"]:
                ref_rejections.append({"referenceId": rid, "reason": "checksum-changed", "detail": "downloaded file changed since metadata fetch", "name": source.get("name")})
                continue
            try:
                with Image.open(path) as im:
                    im = ImageOps.exif_transpose(im).convert("RGB")
                    w, h = im.size
                    fp = phash_variants(im)
            except Exception as exc:
                ref_rejections.append({"referenceId": rid, "reason": "unreadable-image", "detail": str(exc), "name": source.get("name")})
                continue
            if w < 280 or h < 280:
                ref_rejections.append({"referenceId": rid, "reason": "too-small", "detail": f"{w}x{h}", "name": source.get("name")})
                continue
            try:
                panels = [{**p, "box": normalize_panel(p["box"])} for p in ref.get("panels") or [{"box": [0, 0, 1, 1]}]]
            except Exception as exc:
                ref_rejections.append({"referenceId": rid, "reason": "bad-panel", "detail": str(exc), "name": source.get("name")})
                continue
            # Panel crops are also identity evidence: a standalone image may be
            # a panel of a multi-panel template.
            phash_all = dict(fp)
            for i, panel in enumerate(panels):
                try:
                    x, y, pw, ph = panel["box"]
                    crop = im.crop((int(x * w), int(y * h), int((x + pw) * w), int((y + ph) * h)))
                    crop_fp = phash_variants(crop)
                    for k, v in crop_fp.items():
                        phash_all[f"panel{i}:{k}"] = v
                except Exception:
                    continue
            prepared.append(
                {
                    **ref,
                    "sourceMeta": entry["meta"],
                    "licenseCheck": lic.__dict__,
                    "checkedAt": entry.get("checkedAt") or "",
                    "path": path,
                    "sourceSha256": sha,
                    "width": w,
                    "height": h,
                    "phash": fp,
                    "phashAll": phash_all,
                    "panels": panels,
                    "primary": bool(ref.get("primary")),
                }
            )
        if not prepared:
            first = ref_rejections[0] if ref_rejections else {"reason": "no-reference", "detail": "no publishable reference"}
            excluded.append(
                {
                    "id": tid,
                    "reason": first["reason"],
                    "detail": first.get("detail", ""),
                    "name": source.get("name"),
                    "references": ref_rejections,
                }
            )
            continue
        # Restore the explicit primary if it survived; otherwise promote the
        # first source frame or the first remaining reference.
        primary = next((r for r in prepared if r.get("primary")), None)
        if primary is None:
            primary = next((r for r in prepared if r.get("role") == "source"), prepared[0])
            primary["primary"] = True
        for r in prepared:
            r["primary"] = r is primary
        primary = next(r for r in prepared if r["primary"])
        row = {
            **source,
            "templateId": tid,
            "conceptId": str(source.get("conceptId") or source.get("family") or tid),
            "canonical": bool(source.get("canonical")),
            "references": prepared,
            "primaryRef": primary["id"],
            "refRejections": ref_rejections,
            # Legacy convenience fields used by older helpers/tests.
            "sourceMeta": primary["sourceMeta"],
            "licenseCheck": primary["licenseCheck"],
            "checkedAt": primary.get("checkedAt") or "",
            "path": primary["path"],
            "sourceSha256": primary["sourceSha256"],
            "width": primary["width"],
            "height": primary["height"],
            "phash": primary["phash"],
            "panels": primary["panels"],
        }
        rows.append(row)
    return rows, excluded


def apply_aliases(rows: list[dict], aliases: dict) -> None:
    """Attach historical template IDs and validate the alias table."""
    by_id = {r["templateId"]: r for r in rows}
    if not isinstance(aliases, dict):
        raise BuildError("template_aliases.json must contain an object")
    for alias, target in aliases.items():
        if not isinstance(alias, str) or not isinstance(target, str):
            raise BuildError(f"Invalid alias mapping: {alias!r} -> {target!r}")
        if alias in by_id:
            raise BuildError(f"Alias {alias!r} collides with a real template ID")
        seen = {alias}
        cursor = target
        while cursor in aliases:
            if cursor in seen:
                raise BuildError(f"Alias cycle for {alias!r}")
            seen.add(cursor)
            cursor = aliases[cursor]
        if cursor not in by_id:
            raise BuildError(f"Alias {alias!r} points to missing template {cursor!r}")
        row = by_id[cursor]
        old = set(row.get("formerIds") or [])
        old.add(alias)
        row["formerIds"] = sorted(old)
    # Source-level formerIds are also checked.
    owners: dict[str, str] = {}
    for row in rows:
        for fid in row.get("formerIds") or []:
            if fid in by_id:
                raise BuildError(f"Former ID {fid!r} of {row['templateId']} is a live template ID")
            if fid in owners and owners[fid] != row["templateId"]:
                raise BuildError(f"Former ID {fid!r} is claimed by {owners[fid]} and {row['templateId']}")
            owners[fid] = row["templateId"]


def _row_refs(row: dict) -> list[dict]:
    refs = row.get("references")
    if refs:
        return refs
    # Legacy test rows used by the unit tests before multi-reference support.
    return [
        {
            "id": "primary",
            "label": "primary",
            "role": "source",
            "primary": True,
            "path": row.get("path"),
            "sourceSha256": row.get("sourceSha256", ""),
            "phash": row.get("phash") or {},
            "phashAll": row.get("phashAll") or row.get("phash") or {},
            "panels": row.get("panels") or [],
        }
    ]


def deduplicate(
    rows: list[dict], cfg: dict, decisions: dict, audit: bool = False
) -> tuple:
    """Return (canonical_rows, duplicate_rows, review_pairs, decided_pairs).

    Identity is decided at template level. Inside a template, every reference
    and panel is compared, so a left/right panel can match a standalone image
    without creating a second counter row. pHash proposes candidates; ORB +
    RANSAC homography verifies them. Close pHash pairs with weak local evidence
    stay in review instead of being auto-merged. With ``audit=True`` a fifth
    value carries groups, canonical-selection rules, decisions and conflicts.
    """
    same_max = int(cfg.get("sameMax", 4))
    review_max = int(cfg.get("reviewMax", 18))
    crop_review_max = int(cfg.get("cropReviewMax", review_max))
    verify_max = int(cfg.get("localVerifyMax", LOCAL_VERIFY_MAX))
    canonical_hints = {str(d["canonical"]) for d in decisions.values() if d.get("canonical")}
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

    local_cache: dict[tuple[str, str], dict] = {}

    def local_evidence(pa: Path | None, pb: Path | None) -> dict:
        if not pa or not pb:
            return {"available": False, "reason": "no-file"}
        key = tuple(sorted([str(pa), str(pb)]))
        if key not in local_cache:
            local_cache[key] = local_match(pa, pb)
        return local_cache[key]

    pairs: list[dict] = []
    pair_conflicts: list[dict] = []
    for i in range(len(rows)):
        for j in range(i + 1, len(rows)):
            a, b = rows[i], rows[j]
            refs_a, refs_b = _row_refs(a), _row_refs(b)
            best: dict | None = None
            exact = False
            for ra in refs_a:
                for rb in refs_b:
                    if ra.get("sourceSha256") and ra.get("sourceSha256") == rb.get("sourceSha256"):
                        exact = True
                        best = {
                            "distance": 0,
                            "label": "exact-sha",
                            "refA": ra.get("id"),
                            "refB": rb.get("id"),
                            "pathA": ra.get("path"),
                            "pathB": rb.get("path"),
                        }
                        break
                    d, label = min_hash_distance(ra.get("phashAll") or ra.get("phash") or {}, rb.get("phashAll") or rb.get("phash") or {})
                    if best is None or d < best["distance"]:
                        best = {
                            "distance": d,
                            "label": label,
                            "refA": ra.get("id"),
                            "refB": rb.get("id"),
                            "pathA": ra.get("path"),
                            "pathB": rb.get("path"),
                        }
                if exact:
                    break
            if best is None:
                continue
            d = int(best["distance"])
            label = str(best.get("label", ""))
            decision = decisions.get(pair_key(a["templateId"], b["templateId"]))
            path_a = Path(best["pathA"]) if best.get("pathA") else None
            path_b = Path(best["pathB"]) if best.get("pathB") else None
            local = local_evidence(path_a, path_b) if d <= verify_max else {"available": False, "reason": "outside-verify-band"}
            review_cut = max(review_max, crop_review_max if (label.startswith("crop") or ":crop" in label or label.startswith("panel")) else review_max)
            evidence = {
                "phashDistance": d,
                "phashLabel": label,
                "refA": best.get("refA"),
                "refB": best.get("refB"),
                "local": local,
            }
            status = "different"
            reason = ""
            auto = True
            if decision:
                status = "same" if decision.get("decision") == "same" else "different"
                auto = False
                reason = decision.get("reason", "")
                evidence["decision"] = {
                    "by": decision.get("by", "agent"),
                    "reason": reason,
                }
                if exact and status == "different":
                    pair_conflicts.append(
                        {
                            "kind": "exact-sha-decision-conflict",
                            "a": a["templateId"],
                            "b": b["templateId"],
                            "detail": "exact SHA-256 is the same file; manual different is ignored for identity",
                        }
                    )
                    status = "same"
            elif exact:
                status = "same"
                reason = "exact-sha"
            elif local.get("strong"):
                status = "same"
                reason = "local-geometry"
            elif local.get("available"):
                if d <= review_cut:
                    status = "review"
                    reason = "phash-close-local-weak"
                else:
                    status = "different"
                    reason = "local-weak-phash-far"
            else:
                # Without OpenCV we keep the previous conservative behaviour:
                # only near-identical hashes merge, everything else close goes
                # to review.
                if d <= same_max:
                    status = "same"
                    reason = "phash-only-fallback"
                elif d <= review_cut:
                    status = "review"
                    reason = "phash-review-fallback"
                else:
                    status = "different"
                    reason = "phash-far"
            if status == "same":
                union(a["templateId"], b["templateId"])
            if status != "different" or decision or d <= review_cut or local.get("strong"):
                pairs.append(
                    {
                        "a": a["templateId"],
                        "b": b["templateId"],
                        "distance": d,
                        "label": label,
                        "status": status,
                        "auto": auto,
                        "reason": reason,
                        "evidence": evidence,
                    }
                )

    release_ids = {p["a"] for p in pairs if p["status"] == "review"} | {
        p["b"] for p in pairs if p["status"] == "review"
    }
    groups: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        groups[find(row["templateId"])].append(row)
    canonical: list[dict] = []
    duplicates: list[dict] = []
    group_audit: list[dict] = []
    conflicts: list[dict] = []
    for root in sorted(groups, key=lambda r: min(groups[r], key=lambda x: x["templateId"])["templateId"]):
        members = groups[root]
        concepts = sorted(
            {
                str(r.get("conceptId") or r.get("family") or r["templateId"])
                for r in members
            }
        )
        concept = concepts[0] if concepts else members[0]["templateId"]
        concept_conflict = len(concepts) > 1
        if concept_conflict:
            conflicts.append(
                {
                    "kind": "concept-conflict",
                    "groupId": root,
                    "conceptIds": concepts,
                    "rows": sorted(r["templateId"] for r in members),
                    "detail": "merged variants declare different concept/family values; canonical concept chosen deterministically",
                }
            )
        explicit_canonical = sorted(r["templateId"] for r in members if r.get("canonical") is True)
        hints_in_group = sorted(canonical_hints & {r["templateId"] for r in members})
        if len(explicit_canonical) > 1 or len(hints_in_group) > 1:
            conflicts.append(
                {
                    "kind": "canonical-conflict",
                    "groupId": root,
                    "rows": sorted(r["templateId"] for r in members),
                    "explicit": explicit_canonical,
                    "hints": hints_in_group,
                    "detail": "more than one canonical source claim; deterministic rank used",
                }
            )
        members.sort(key=lambda r: canonical_rank(r, concept, canonical_hints))
        head = members[0]
        group_review = bool({r["templateId"] for r in members} & release_ids)
        if len(members) == 1:
            rule = "template-id"
        elif head.get("canonical") is True:
            rule = "explicit-canonical"
        elif head["templateId"] in canonical_hints:
            rule = "decision-canonical"
        elif head["templateId"] == concept:
            rule = "concept-anchor"
        else:
            rule = "largest-source"
        merged_refs = [dict(ref, mergedFrom=head["templateId"]) for ref in _row_refs(head)]
        seen_sha = {r.get("sourceSha256") for r in merged_refs if r.get("sourceSha256")}
        former = set(head.get("formerIds") or [])
        variants: list[dict] = []
        for dup in members[1:]:
            former.add(dup["templateId"])
            former.update(dup.get("formerIds") or [])
            for ref in _row_refs(dup):
                sha = ref.get("sourceSha256")
                if sha and sha in seen_sha:
                    continue
                seen_sha.add(sha)
                merged_refs.append(dict(ref, mergedFrom=dup["templateId"]))
            pair = next(
                (
                    p
                    for p in pairs
                    if p["status"] == "same" and {p["a"], p["b"]} == {head["templateId"], dup["templateId"]}
                ),
                None,
            )
            variant = {
                "id": dup["templateId"],
                "duplicateOf": head["templateId"],
                "groupId": head["templateId"],
                "conceptId": concept,
                "reason": (pair or {}).get("reason", "same-template"),
                "evidence": (pair or {}).get("evidence"),
                "canonicalRule": rule,
                "published": not group_review,
            }
            variants.append(variant)
            duplicates.append(variant)
        head["references"] = merged_refs
        head["formerIds"] = sorted(former)
        head["conceptId"] = concept
        head["canonicalSource"] = True
        head["conceptConflict"] = concept_conflict
        # Keep the primary reference stable and present.
        if not any(r.get("primary") for r in merged_refs):
            merged_refs[0]["primary"] = True
        primary = next(r for r in merged_refs if r.get("primary"))
        head["primaryRef"] = primary["id"]
        head["sourceMeta"] = primary.get("sourceMeta", head.get("sourceMeta"))
        head["licenseCheck"] = primary.get("licenseCheck", head.get("licenseCheck"))
        head["checkedAt"] = primary.get("checkedAt", head.get("checkedAt"))
        head["path"] = primary.get("path")
        head["sourceSha256"] = primary.get("sourceSha256")
        head["width"] = primary.get("width")
        head["height"] = primary.get("height")
        head["phash"] = primary.get("phash")
        head["panels"] = primary.get("panels")
        group_audit.append(
            {
                "groupId": head["templateId"],
                "conceptId": concept,
                "canonicalId": head["templateId"],
                "memberIds": sorted(r["templateId"] for r in members),
                "status": "review" if group_review else ("merged" if len(members) > 1 else "single"),
                "publishable": not group_review,
                "canonicalSelection": {
                    "rule": rule,
                    "explicit": bool(explicit_canonical or hints_in_group),
                    "conceptConflict": concept_conflict,
                },
                "variants": variants,
            }
        )
        if not group_review:
            canonical.append(head)
    review_pairs = [p for p in pairs if p["status"] == "review"]
    decided_pairs = [p for p in pairs if p.get("auto")]
    applied: list[dict] = []
    for key, decision in sorted(decisions.items()):
        pair = next((p for p in pairs if pair_key(p["a"], p["b"]) == key), None)
        applied.append(
            {
                **decision,
                "outcome": (pair or {}).get("status", "not-compared"),
                "effective": "manual" if pair else "unmatched",
            }
        )
    all_conflicts = conflicts + pair_conflicts
    audit_data = {
        "groups": group_audit,
        "decisionsApplied": applied,
        "conflicts": all_conflicts,
        "counts": {
            "groups": len(group_audit),
            "duplicates": len(duplicates),
            "reviewPairs": len(review_pairs),
            "decisionsApplied": len(applied),
            "conflicts": len(all_conflicts),
            "reviewBlockedRows": len(release_ids),
        },
    }
    if audit:
        return canonical, duplicates, review_pairs, decided_pairs, audit_data
    return canonical, duplicates, review_pairs, decided_pairs


def attribution(ref: dict) -> dict:
    m = ref["sourceMeta"]
    license_name = m.get("license") or "Public domain"
    credit = m.get("attribution") or ""
    if not credit:
        credit = f"{m.get('artist') or 'Тодорхойгүй зохиогч'} · {license_name}"
    credit += " · preview: шаардлагатай хэмжээнд жижигрүүлж, WebP болгосон."
    checked_at = str(ref.get("checkedAt") or "")[:10]
    return {
        "author": m.get("artist") or "Тодорхойгүй зохиогч",
        "license": license_name,
        "licenseUrl": m.get("license_url") or "",
        "sourceUrl": m.get("page") or "",
        "creditLine": credit,
        "checkedAt": checked_at or "1970-01-01",
    }


def normalize_roles(source: dict, template_id: str) -> list[dict]:
    """Normalize the optional role/person list for one template.

    A template may contain several people or panels (a Drake-style two-panel
    image, a group scene). Roles are labels inside that one template; they do
    not create extra catalog rows or counters.
    """
    raw = source.get("roles")
    if not raw:
        return [{"roleId": "primary", "label": "үндсэн дүр"}]
    if isinstance(raw, dict):
        raw = raw.get("roles") or list(raw.values())
    if not isinstance(raw, list) or not raw:
        raise BuildError(f"{template_id}: roles must be a non-empty list")
    out: list[dict] = []
    seen: set[str] = set()
    for i, item in enumerate(raw):
        if isinstance(item, str):
            rid, label = item, item
        elif isinstance(item, dict):
            rid = str(item.get("roleId") or item.get("id") or f"role-{i + 1}")
            label = str(item.get("label") or rid)
        else:
            raise BuildError(f"{template_id}: role #{i} must be a string or object")
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,31}", rid):
            raise BuildError(f"{template_id}: invalid roleId {rid!r}")
        if rid in seen:
            raise BuildError(f"{template_id}: duplicate roleId {rid!r}")
        seen.add(rid)
        out.append({"roleId": rid, "label": label})
    return out


def normalize_source_panels(source: dict, template_id: str, roles: list[dict]) -> list[dict]:
    """Validate panel boxes/order/roles before any feature extraction."""
    raw = source.get("panels") or [{"box": [0, 0, 1, 1], "label": "бүтэн кадр"}]
    if not isinstance(raw, list) or not raw:
        raise BuildError(f"{template_id}: panels must be a non-empty list")
    role_ids = {r["roleId"] for r in roles}
    default_role = roles[0]["roleId"]
    out: list[dict] = []
    orders: set[int] = set()
    for i, panel in enumerate(raw):
        if not isinstance(panel, dict) or "box" not in panel:
            raise BuildError(f"{template_id}: panel #{i} has no box")
        box = normalize_panel(panel["box"])
        try:
            order = int(panel.get("order", i + 1))
        except (TypeError, ValueError):
            raise BuildError(f"{template_id}: panel #{i} has a non-numeric order")
        if order < 1 or order in orders:
            raise BuildError(f"{template_id}: duplicate or invalid panel order {order}")
        orders.add(order)
        role_id = str(panel.get("roleId") or default_role)
        if role_id not in role_ids:
            raise BuildError(f"{template_id}: panel #{i} references unknown role {role_id!r}")
        panel_role_ids = [str(x) for x in (panel.get("roleIds") or [role_id])]
        if role_id not in panel_role_ids:
            panel_role_ids.insert(0, role_id)
        unknown = set(panel_role_ids) - role_ids
        if unknown:
            raise BuildError(f"{template_id}: panel #{i} references unknown roles {sorted(unknown)}")
        out.append(
            {
                **panel,
                "panelId": str(panel.get("panelId") or f"{template_id}:panel-{i + 1}"),
                "order": order,
                "roleId": role_id,
                "roleIds": panel_role_ids,
                "box": box,
                "label": panel.get("label") or f"хэсэг {i + 1}",
            }
        )
    out.sort(key=lambda p: p["order"])
    return out


def build_panels(row: dict, model: str | None = None) -> tuple[list[dict], list[dict]]:
    # Legacy/source-panel path used by tests and by single-reference callers.
    if not row.get("references"):
        tid = row["templateId"]
        roles = normalize_roles(row, tid)
        source_panels = normalize_source_panels(row, tid, roles)
        panels: list[dict] = []
        jobs: list[dict] = []
        for i, p in enumerate(source_panels):
            panels.append(
                {
                    "panelId": p["panelId"],
                    "order": p["order"],
                    "roleId": p["roleId"],
                    "roleIds": p["roleIds"],
                    "box": p["box"],
                    "label": p["label"],
                    "features": None,
                }
            )
            jobs.append(
                {
                    "key": f"{tid}:{i}",
                    "templateId": tid,
                    "panelIndex": i,
                    "panelId": p["panelId"],
                    "order": p["order"],
                    "roleId": p["roleId"],
                    "roleIds": p["roleIds"],
                    "sourcePath": str(row.get("path") or ""),
                    "box": p["box"],
                }
            )
        return panels, jobs
    if not model:
        raise BuildError("build_panels needs a feature model for reference rows")
    panels = []
    jobs = []
    for ref_index, ref in enumerate(row["references"]):
        rid = ref["id"]
        for i, p in enumerate(ref["panels"]):
            panel_index = len(panels)
            key = f"{row['templateId']}:{rid}:{i}"
            order = int(p.get("order") or panel_index + 1)
            panel_id = str(p.get("panelId") or f"{row['templateId']}:{rid}:panel-{i + 1}")
            role_id = str(p.get("roleId") or rid)
            role_ids = list(p.get("roleIds") or [role_id])
            panels.append(
                {
                    "referenceId": rid,
                    "referenceIndex": ref_index,
                    "panelId": panel_id,
                    "id": panel_id,
                    "order": order,
                    "step": order - 1,
                    "roleId": role_id,
                    "actor": role_id,
                    "roleIds": role_ids,
                    "box": p["box"],
                    "label": p.get("label") or f"хэсэг {i + 1}",
                    "features": None,
                    "featureKey": key,
                    "sourceSha256": ref["sourceSha256"],
                    "jobFingerprint": panel_fingerprint(ref["sourceSha256"], p["box"], model),
                }
            )
            jobs.append(
                {
                    "key": key,
                    "templateId": row["templateId"],
                    "referenceId": rid,
                    "panelIndex": panel_index,
                    "panelId": panel_id,
                    "order": order,
                    "roleId": role_id,
                    "roleIds": role_ids,
                    "sourcePath": str(ref["path"].relative_to(ROOT)),
                    "box": p["box"],
                }
            )
    return panels, jobs


def derive_features(extraction: dict, source: dict, ref: dict, defs: dict) -> tuple[dict | None, str]:
    sig = dict(extraction.get("signals") or {})
    qual = dict(extraction.get("quality") or {})
    manual = {}
    manual.update(source.get("manual") or {})
    manual.update(ref.get("manual") or {})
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
    if manual:
        # Manual additions are only trusted when the reason is explicit.
        if not str(manual.get("reason", "")).strip():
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


def readiness(extraction: dict, features: dict | None, source: dict, ref: dict) -> tuple[bool, str]:
    categories = source.get("categories") or ["head"]
    if not extraction.get("facePresent") and not extraction.get("bodyVisible"):
        return False, "no-face-or-body"
    if features is None:
        return False, "no-reference-features"
    if extraction.get("facePresent") and (extraction.get("faceQuality") or 0) < 0.12:
        return False, "face-too-small"
    if "full_body" in categories and not extraction.get("bodyVisible"):
        return False, "body-not-visible"
    manual = {**((source.get("manual") or {}).get("signals") or {}), **((ref.get("manual") or {}).get("signals") or {})}
    if "hand_face" in categories and extraction.get("handsInFrame", 0) == 0 and not manual:
        return False, "no-hands-detected"
    return True, ""


def build_index(index_rows: list[dict], *args) -> dict:
    """Assemble the index.

    Supports both the compact build call and the audited test signature:
      build_index(rows, model, generated_at, fingerprint)
      build_index(rows, definitions, model, schema_version, generated_at, fingerprint)
    """
    if len(args) == 3:
        model, generated_at, build_fingerprint = args
        schema_version = INDEX_SCHEMA_VERSION
    elif len(args) == 5:
        _definitions, model, schema_version, generated_at, build_fingerprint = args
    else:
        raise TypeError(f"build_index expected 3 or 5 extra arguments, got {len(args)}")
    by_cat: dict[str, int] = defaultdict(int)
    for row in index_rows:
        for c in row.get("categories") or []:
            by_cat[c] += 1
    concepts = {t.get("conceptId") or t["id"] for t in index_rows}
    counts = {
        "templates": len(index_rows),
        "cameraReady": len(index_rows),
        "verifiedMemeCount": len(index_rows),
        "concepts": len(concepts),
        "panels": sum(len(t.get("panels") or []) for t in index_rows),
        "references": sum(len(t.get("references") or []) for t in index_rows),
        "byCategory": dict(sorted(by_cat.items())),
    }
    content = {
        "schemaVersion": int(schema_version),
        "featureModel": model,
        "generatedAt": generated_at,
        "weightsVersion": "signals-1",
        "buildFingerprint": build_fingerprint,
        "counts": counts,
        "templates": index_rows,
    }
    return {
        **content,
        "contentSha256": sha256_json(content),
    }


def build_samples(skip_network: bool = False) -> tuple[list[dict], list[dict]]:
    """Build demo shots from cached Commons metadata.

    `--skip-fetch` is fully offline: a missing sample is reported, never
    guessed. The cache stores full attribution metadata so reruns do not depend
    on Commons being reachable.
    """
    manifest = read_json(DATA / "samples_sources.json", {})
    source_rows = manifest.get("shots") or []
    if not source_rows:
        write_json(PUBLIC / "samples" / "index.json", {"shots": []})
        return [], []
    cache_path = RAW / "samples_meta.json"
    cache = read_json(cache_path, {}) or {}
    previous = {x.get("id"): x for x in (read_json(PUBLIC / "samples" / "index.json", {}) or {}).get("shots", [])}
    excluded: list[dict] = []

    missing_titles: list[str] = []
    for source in source_rows:
        entry = cache.get(source["id"]) or {}
        if entry.get("file") == source["file"] and entry.get("meta"):
            continue
        if not skip_network:
            missing_titles.append(source["file"])
    if missing_titles:
        fetched = imageinfo_for_titles(missing_titles, width=1400)
        for source in source_rows:
            sid = source["id"]
            entry = cache.get(sid) or {}
            if entry.get("file") == source["file"] and entry.get("meta"):
                continue
            m = fetched.get(source["file"])
            if not m:
                continue
            entry.update(
                {
                    "templateId": sid,
                    "file": source["file"],
                    "meta": m,
                    "sourceSha1": m.get("sha1"),
                    "checkedAt": entry.get("checkedAt") or now_iso(),
                    "license": m.get("license"),
                }
            )
            cache[sid] = entry
        write_json(cache_path, cache)

    out: list[dict] = []
    for source in source_rows:
        sid = source["id"]
        entry = cache.get(sid) or {}
        m = entry.get("meta")
        if not m:
            prev = previous.get(sid)
            raw_path = RAW / "samples" / f"{sid}.jpg"
            if prev and raw_path.exists():
                # Migration path for caches written before full metadata.
                m = {
                    "page": prev.get("sourceUrl") or "",
                    "license": prev.get("license") or "",
                    "license_url": prev.get("licenseUrl") or "",
                    "artist": prev.get("author") or "",
                    "description": "",
                    "attribution": "",
                    "sha1": entry.get("sourceSha1"),
                }
                entry = {**entry, "templateId": sid, "file": source["file"], "meta": m}
                cache[sid] = entry
            else:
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
            if skip_network:
                excluded.append({"id": sid, "reason": "sample-file-missing", "detail": str(raw_path)})
                continue
            remote = m.get("thumburl") or m.get("url")
            if not remote:
                excluded.append({"id": sid, "reason": "sample-no-url", "detail": source["file"]})
                continue
            download_resumable(remote, raw_path)
        out_path = PUBLIC / "samples" / f"{sid}.webp"
        w, h, _ = make_preview(raw_path, out_path, 720, 82)
        out.append(
            {
                "id": sid,
                "label": source["label"],
                "image": f"samples/{out_path.name}",
                "width": w,
                "height": h,
                "sourceUrl": m.get("page") or "",
                "license": m.get("license") or "",
                "licenseUrl": m.get("license_url") or "",
                "author": m.get("artist") or "",
                "checkedAt": str(entry.get("checkedAt") or "")[:10],
                "note": source["note"],
            }
        )
        cache[sid] = {
            **entry,
            "sourceSha1": m.get("sha1"),
            "checkedAt": entry.get("checkedAt") or now_iso(),
            "license": m.get("license"),
        }
        write_json(cache_path, cache)
    write_json(PUBLIC / "samples" / "index.json", {"shots": out})
    return out, excluded


def write_attribution(index_rows: list[dict], report: dict, model: str, samples: list[dict] | None = None) -> None:
    bits = []
    for t in sorted(index_rows, key=lambda x: x["name"].lower()):
        refs = t.get("references") or []
        ref_bits = []
        for ref in refs:
            a = ref["attribution"]
            ref_bits.append(
                f"""<p><strong>Лавлах:</strong> {esc(ref['label'])} ({esc(ref['id'])}) ·
                <strong>Зохиогч:</strong> {esc(a['author'])} ·
                <strong>Лиценз:</strong> {f'<a href="{esc(a["licenseUrl"])}" rel="noopener">{esc(a["license"])}</a>' if a.get("licenseUrl") else esc(a['license'])} ·
                <strong>Эх:</strong> <a href="{esc(a['sourceUrl'])}" rel="noopener">{esc(a['sourceUrl'])}</a></p>"""
            )
        a0 = t["attribution"]
        merged = ""
        if t.get("sourceVariants"):
            merged = (
                "<p><strong>Нэгтгэсэн эх хувилбар:</strong> "
                + esc(", ".join(v.get("id", "") for v in t["sourceVariants"]))
                + "</p>"
            )
        bits.append(
            f"""<article class="item" id="{esc(t['id'])}">
            <h3>{esc(t['name'])}</h3>
            <p><strong>Зохиогч:</strong> {esc(a0['author'])}</p>
            <p><strong>Лиценз:</strong> {f'<a href="{esc(a0["licenseUrl"])}" rel="noopener">{esc(a0["license"])}</a>' if a0.get("licenseUrl") else esc(a0['license'])}</p>
            <p><strong>Эх хуудас:</strong> <a href="{esc(a0['sourceUrl'])}" rel="noopener">{esc(a0['sourceUrl'])}</a></p>
            <p><strong>Attribution:</strong> {esc(a0['creditLine'])}</p>
            {''.join(ref_bits)}
            {merged}
            <p><strong>Шалгасан:</strong> {esc(a0['checkedAt'])} · <strong>Үндэслэл:</strong> {esc(t['rightsBasis'])}</p>
            </article>"""
        )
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
        f"{report['counts']['verifiedMemeCount']} өвөрмөц камерт бэлэн мем, "
        f"{report['counts']['references']} лавлах, {report['counts']['panels']} хэсэг, "
        f"1000-ийн зорилтоос {report['counts']['gapToTarget']} зөрүүтэй."
    )
    page = f"""<!doctype html><html lang="mn"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Meme Mirror — зургийн эх сурвалж ба лиценз</title>
<meta name="meme-mirror:camera-ready" content="{report['counts']['cameraReady']}">
<meta name="meme-mirror:panels" content="{report['counts']['panels']}">
<meta name="meme-mirror:references" content="{report['counts'].get('references', 0)}">
<meta name="meme-mirror:samples" content="{report.get('samples', '')}">
<meta name="meme-mirror:report-schema" content="{report.get('reportSchemaVersion', '')}">
<meta name="meme-mirror:index-schema" content="{report.get('indexSchemaVersion', '')}">
<meta name="meme-mirror:feature-model" content="{esc(model)}">
<meta name="meme-mirror:build-fingerprint" content="{esc(report.get('buildFingerprint', ''))}">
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
    page = "\n".join(line.rstrip() for line in page.splitlines()) + "\n"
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
        ev = p.get("evidence") or {}
        local = ev.get("local") or {}
        cards.append(
            f"""<article class="pair"><h3>{esc(a['name'])} vs {esc(b['name'])}</h3>
            <p>phash={p['distance']} · {esc(p.get('label',''))} · ORB inliers={local.get('inliers','—')} ratio={local.get('inlierRatio','—')} · ID: {esc(p['a'])} / {esc(p['b'])}</p>
            <div class="imgs"><figure><img src="../../{esc(str(a['path'].relative_to(ROOT)))}"><figcaption>{esc(a['templateId'])}</figcaption></figure>
            <figure><img src="../../{esc(str(b['path'].relative_to(ROOT)))}"><figcaption>{esc(b['templateId'])}</figcaption></figure></div>
            <p>Шийдэх: data/dedupe_decisions.json дээр <code>"decision":"same"</code> эсвэл <code>"different"</code> гэж бичнэ.</p></article>"""
        )
    page = f"""<!doctype html><html lang="mn"><head><meta charset="utf-8"><title>Dedupe review</title>
<style>body{{background:#111;color:#eee;font:14px system-ui;margin:24px}}h1{{font-size:22px}}.pair{{border:1px solid #333;border-radius:12px;padding:12px;margin:14px 0}}.imgs{{display:grid;grid-template-columns:1fr 1fr;gap:10px}}img{{width:100%;max-height:360px;object-fit:contain;background:#08080b}}code{{color:#f4c542}}</style>
</head><body><h1>Dedupe review — {len(cards)} pairs</h1>
<p>Эдгээр хосууд автоматаар шийдэгдээгүй. Решенийгүй бол хоёр мөр индексэд орохгүй.</p>{''.join(cards) or '<p>Хилийн тохиолдол байхгүй.</p>'}</body></html>"""
    out.write_text(page, encoding="utf-8")


def content_addressed_media(
    source: Path,
    base: str,
    max_side: int,
    quality: int,
    source_sha: str | None = None,
) -> tuple[str, int, int, int, str]:
    """Reuse a preview keyed by source bytes + transform, or encode it once.

    The old implementation re-encoded every preview on every build. The key now
    includes the source SHA-256 and transform parameters, so adding one meme
    only encodes that meme's references. The final filename is fixed before
    encoding, which lets a cached build skip the encoder entirely.
    """
    MEDIA.mkdir(parents=True, exist_ok=True)
    source_sha = source_sha or sha256_file(source)
    final = MEDIA / f"{base}-{source_sha[:12]}-{max_side}-q{quality}-{PREVIEW_VERSION}.webp"
    if final.exists() and final.stat().st_size > 0:
        try:
            with Image.open(final) as im:
                w, h = im.size
            sha = sha256_file(final)
            return final.name, w, h, final.stat().st_size, sha
        except Exception:
            final.unlink(missing_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp-", suffix=".webp", dir=MEDIA)
    os.close(fd)
    tmp = Path(tmp_name)
    try:
        w, h, size = make_preview(source, tmp, max_side, quality)
        sha = sha256_file(tmp)
        os.replace(tmp, final)
        return final.name, w, h, size, sha
    finally:
        if tmp.exists():
            tmp.unlink()


def build_input_fingerprint(
    sources: list[dict], meta: dict, cfg: dict, decisions: dict, model: str, schema_version: int
) -> str:
    """Hash stable catalog inputs; never includes wall-clock or generated media."""
    source_meta = {}
    for source in sources:
        tid = source["templateId"]
        refs = source_references(source)
        keys = [reference_meta_key(tid, ref, refs) for ref in refs]
        source_meta[tid] = {
            "files": [ref["file"] for ref in refs],
            "entries": {key: meta.get(key) for key in keys},
        }
    return json_fingerprint(
        {
            "curated": sources,
            "sourceMeta": source_meta,
            "dedupeConfig": cfg,
            "dedupeDecisions": sorted(decisions.values(), key=lambda d: pair_key(d["a"], d["b"])),
            "featureModel": model,
            "indexSchemaVersion": schema_version,
            "signals": read_json(ROOT / "src" / "signals.json", {}),
        }
    )


def build_reference_image(ref: dict, tid: str, refs: list[dict]) -> dict:
    base = reference_slug(tid, ref, refs)
    source_sha = ref.get("sourceSha256") or sha256_file(ref["path"])
    preview, w, h, size, sha = content_addressed_media(ref["path"], base, 720, 84, source_sha)
    thumb, tw, th, tsize, _ = content_addressed_media(ref["path"], f"{base}-thumb", 320, 78, source_sha)
    return {
        "preview": f"media/{preview}",
        "thumb": f"media/{thumb}",
        "width": w,
        "height": h,
        "aspect": round(w / h, 4),
        "sha256": sha,
        "bytes": size,
        "thumbBytes": tsize,
        "thumbWidth": tw,
        "thumbHeight": th,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--skip-fetch", action="store_true")
    parser.add_argument("--skip-features", action="store_true")
    parser.add_argument("--feature-port", type=int, default=5199)
    parser.add_argument(
        "--fail-before-index",
        action="store_true",
        help="Test hook: stop after new media is written but before the index commit.",
    )
    args = parser.parse_args()
    if not args.skip_fetch:
        run_fetch()
    ensure_assets()
    sources, meta, dedupe_cfg, decisions, decision_rows, aliases = load_inputs()
    overrides_raw = read_json(CAMERA_READY_EXCLUSIONS, {"exclusions": []}) or {}
    overrides = {
        str(e["id"]): e for e in overrides_raw.get("exclusions") or [] if e.get("id")
    }
    rows, excluded = prepare_rows(sources, meta)
    for row in rows:
        for rejection in row.get("refRejections") or []:
            excluded.append(
                {
                    "id": row["templateId"],
                    "reason": f"reference-{rejection['reason']}",
                    "detail": rejection.get("detail", ""),
                    "name": row.get("name"),
                    "referenceId": rejection.get("referenceId"),
                }
            )
    apply_aliases(rows, aliases)
    model = feature_model_from_source()
    schema_version = index_schema_from_source()
    if schema_version != INDEX_SCHEMA_VERSION:
        raise BuildError(
            f"src/catalog.ts schemaVersion={schema_version} != python constant {INDEX_SCHEMA_VERSION}"
        )
    generated_at = stable_build_timestamp(meta)
    fingerprint = build_input_fingerprint(sources, meta, dedupe_cfg, decisions, model, schema_version)
    print(f"Prepared {len(rows)} rights-cleared templates; {len(excluded)} exclusion note(s) before dedupe.")
    canonical, duplicates, review_pairs, auto_pairs, dedupe_audit = deduplicate(
        rows, dedupe_cfg, decisions, audit=True
    )
    rows_by_id = {r["templateId"]: r for r in rows}
    review_ids = {p["a"] for p in review_pairs} | {p["b"] for p in review_pairs}
    for tid in sorted(review_ids):
        if tid in rows_by_id:
            excluded.append(
                {
                    "id": tid,
                    "reason": "unresolved-dedupe",
                    "detail": "Хилийн давхардал шийдэгдээгүй тул нийтлээгүй.",
                    "name": rows_by_id[tid].get("name"),
                }
            )

    # Previews are generated only for canonical rows, per publishable reference.
    for row in canonical:
        refs = row["references"]
        for ref in refs:
            ref["image"] = build_reference_image(ref, row["templateId"], refs)
        primary = next(r for r in refs if r.get("primary"))
        row["preview"] = primary["image"]["preview"]
        row["thumb"] = primary["image"]["thumb"]
        row["previewW"], row["previewH"] = primary["image"]["width"], primary["image"]["height"]

    jobs = []
    panel_map: dict[str, list[dict]] = {}
    for row in canonical:
        panels, row_jobs = build_panels(row, model)
        panel_map[row["templateId"]] = panels
        jobs.extend(row_jobs)
    write_json(
        FEATURE_JOBS,
        {
            "featureModel": model,
            "generatedAt": generated_at,
            "buildFingerprint": fingerprint,
            "jobs": jobs,
        },
    )
    if jobs and not args.skip_features:
        print(f"Extracting {len(jobs)} panel features with the browser extractor…")
        proc = subprocess.run(
            [
                "node",
                "scripts/extract-features.mjs",
                "--manifest",
                str(FEATURE_JOBS),
                "--out",
                str(FEATURES),
                "--port",
                str(args.feature_port),
            ],
            cwd=ROOT,
        )
        if proc.returncode != 0:
            raise BuildError("Feature extraction failed. See the Node output above.")
    feature_payload = read_json(FEATURES, {}) or {}
    if feature_payload.get("featureModel") != model:
        raise BuildError(
            f"Feature cache model {feature_payload.get('featureModel')!r} != {model!r}; run npm run catalog:features"
        )
    feature_rows = {r["key"]: r for r in feature_payload.get("rows", [])}
    definitions = load_signal_defs()

    index_rows: list[dict] = []
    pose_only_ids: set[str] = set()
    applied_overrides: list[dict] = []
    group_by_canonical = {g["canonicalId"]: g for g in dedupe_audit["groups"]}
    for row in canonical:
        tid = row["templateId"]
        override = overrides.get(tid)
        if override:
            excluded.append(
                {
                    "id": tid,
                    "reason": override.get("reason") or "manual-camera-ready-exclusion",
                    "detail": override.get("detail") or "",
                    "name": row.get("name"),
                    "source": "camera_ready_exclusions.json",
                }
            )
            applied_overrides.append(override)
            continue
        all_panels = panel_map[tid]
        ready_refs: list[dict] = []
        ready_panels: list[dict] = []
        ref_failures: list[dict] = []
        by_ref: dict[str, list[dict]] = defaultdict(list)
        for panel in all_panels:
            by_ref[panel["referenceId"]].append(panel)
        for ref in row["references"]:
            rid = ref["id"]
            ref_panels: list[dict] = []
            failure = ""
            for panel in by_ref.get(rid, []):
                fr = feature_rows.get(panel["featureKey"])
                if not fr:
                    failure = "missing-feature-row"
                    break
                if fr.get("sourceSha256") != ref["sourceSha256"]:
                    failure = "stale-feature-source"
                    break
                if fr.get("jobFingerprint") != panel["jobFingerprint"]:
                    failure = "stale-feature-crop"
                    break
                features, why = derive_features(fr["extraction"], row, ref, definitions)
                if features is None:
                    failure = why
                    break
                readiness_ok, readiness_reason = readiness(fr["extraction"], features, row, ref)
                if not readiness_ok:
                    failure = readiness_reason
                    break
                signal_quality = features.pop("signalQuality", {})
                panel = dict(panel)
                panel["features"] = features
                panel["featureSha256"] = sha256_json(features)
                panel["signalQuality"] = signal_quality
                panel["referenceFaceBox"] = fr["extraction"].get("faceBox")
                panel["referenceImageWidth"] = fr["extraction"].get("imageWidth")
                panel["referenceImageHeight"] = fr["extraction"].get("imageHeight")
                panel["facePresent"] = bool(fr["extraction"].get("facePresent"))
                panel["bodyVisible"] = bool(fr["extraction"].get("bodyVisible"))
                ref_panels.append(panel)
            if failure or not ref_panels:
                ref_failures.append({"referenceId": rid, "reason": failure or "no-panels"})
                continue
            ready_refs.append(ref)
            ready_panels.extend(ref_panels)
        if not ready_refs:
            reason = ref_failures[0]["reason"] if ref_failures else "no-ready-reference"
            excluded.append({"id": tid, "reason": reason, "detail": "камерт бэлэн болгох шалгалт", "name": row.get("name"), "references": ref_failures})
            continue
        for failure in ref_failures:
            excluded.append(
                {
                    "id": tid,
                    "reason": f"reference-{failure['reason']}",
                    "detail": "Нэмэлт лавлах камерт бэлэн болсонгүй.",
                    "name": row.get("name"),
                    "referenceId": failure["referenceId"],
                }
            )
        if not any(r.get("primary") for r in ready_refs):
            ready_refs[0]["primary"] = True
            for r in ready_refs:
                r["primary"] = r is ready_refs[0]
        primary = next(r for r in ready_refs if r.get("primary"))
        row["references"] = ready_refs
        row["primaryRef"] = primary["id"]
        row["preview"] = primary["image"]["preview"]
        row["thumb"] = primary["image"]["thumb"]
        row["previewW"], row["previewH"] = primary["image"]["width"], primary["image"]["height"]

        if not row.get("preview") or not (ROOT / "public" / row["preview"]).exists():
            excluded.append({"id": tid, "reason": "missing-preview", "detail": "", "name": row.get("name")})
            continue
        manual_notes = []
        if row.get("manual"):
            manual_notes.append({"signals": list((row["manual"].get("signals") or {}).keys()), "reason": row["manual"].get("reason", "")})
        categories = row.get("categories") or ["head"]
        modes = [m for m in row.get("modes", ["find", "mimic"]) if m in ("find", "mimic")]
        if not modes:
            modes = ["find"]
        sequence = "ordered-panels" if row.get("sequenceMode") == "ordered-panels" and len(ready_panels) > 1 else "none"
        refs_out = []
        for ref in ready_refs:
            refs_out.append(
                {
                    "id": ref["id"],
                    "label": ref.get("label") or ref["id"],
                    "role": ref.get("role") or "reference",
                    "file": ref.get("file") or "",
                    "sourceSha256": ref.get("sourceSha256") or "",
                    "image": ref["image"],
                    "attribution": attribution(ref),
                    "panels": [i for i, p in enumerate(ready_panels) if p["referenceId"] == ref["id"]],
                    "mergedFrom": ref.get("mergedFrom") or row["templateId"],
                }
            )
        if not any(p.get("facePresent") for p in ready_panels) and any(p.get("bodyVisible") for p in ready_panels):
            pose_only_ids.add(tid)
        group = group_by_canonical.get(tid) or {}
        index_rows.append(
            {
                "id": tid,
                "name": row["name"],
                "aliases": row.get("aliases") or [],
                "formerIds": row.get("formerIds") or [],
                "conceptId": row.get("conceptId") or row.get("family") or tid,
                "canonicalSource": True,
                "sourceVariants": group.get("variants") or [],
                "family": row.get("family") or tid,
                "source": "wikimedia-commons",
                "sourcePage": row["sourceMeta"].get("page") or "",
                "image": {
                    "preview": row["preview"],
                    "thumb": row["thumb"],
                    "width": row["previewW"],
                    "height": row["previewH"],
                    "aspect": round(row["previewW"] / row["previewH"], 4),
                    "sha256": primary["image"]["sha256"],
                },
                "references": refs_out,
                "attribution": attribution(primary),
                "rightsBasis": primary["licenseCheck"]["basis"],
                "rightsStatus": "cleared",
                "categories": categories,
                "modes": modes,
                "panelCount": len(ready_panels),
                "personCount": max(1, len({p.get("roleId") or "primary" for p in ready_panels})),
                "roles": [
                    {"roleId": role["roleId"], "label": role["label"]}
                    for role in normalize_roles(row, tid)
                ],
                "panels": [
                    {
                        key: value
                        for key, value in panel.items()
                        if key not in ("facePresent", "bodyVisible")
                    }
                    for panel in ready_panels
                ],
                "tags": row.get("tags") or categories,
                "notes": row.get("notes") or "",
                "featureModel": model,
                "referenceQuality": round(max((p["features"]["quality"] for p in ready_panels), default=0), 4),
                "reviewedBy": "agent",
                "reviewNotes": "Лиценз, давхардал, MediaPipe лавлагааг автоматаар шалгаж, эх зургийг гараар сонгосон. Хүний бие даасан хяналт хийгдээгүй.",
                "manualAdjustments": manual_notes,
                "sequenceMode": sequence,
            }
        )

    index_rows.sort(key=lambda t: (t["name"].lower(), t["id"]))
    index = build_index(index_rows, model, generated_at, fingerprint)
    content_sha = index["contentSha256"]

    keep_media: set[str] = set()
    for t in index_rows:
        keep_media.add(Path(t["image"]["preview"]).name)
        keep_media.add(Path(t["image"]["thumb"]).name)
        for ref in t.get("references") or []:
            keep_media.add(Path(ref["image"]["preview"]).name)
            keep_media.add(Path(ref["image"]["thumb"]).name)

    write_review_html(review_pairs, rows_by_id)

    imgflip = read_json(DATA / "candidates" / "imgflip_top100.json", {})
    baseline = read_json(BASELINE, {})
    baseline_ids = set(baseline.get("ids") or [])
    current_ids = {t["id"] for t in index_rows}
    added = sorted(current_ids - baseline_ids)
    removed = sorted(baseline_ids - current_ids)
    removed_detail = []
    for rid in removed:
        reason = next((e["reason"] for e in excluded if e.get("id") == rid), "not-in-current-build")
        removed_detail.append({"id": rid, "reason": reason})
    verified = len(index_rows)
    gap = max(0, TARGET_TEMPLATES - verified)
    historical_gap = int(baseline.get("historicalGap", TARGET_TEMPLATES - len(baseline_ids)))
    counts = {
        "curatedSources": len(sources),
        "preparedTemplates": len(rows),
        "preparedRows": len(rows),
        "preparedReferences": sum(len(r.get("references") or []) for r in rows),
        "downloadedFiles": sum(1 for r in rows for ref in r["references"] if ref.get("path") and Path(ref["path"]).is_file()),
        "dedupedRows": len(rows) - len(duplicates),
        "duplicateRowsMerged": len(duplicates),
        "reviewBlockedRows": len(review_ids),
        "references": sum(len(t.get("references") or []) for t in index_rows),
        "templates": verified,
        "verifiedMemeCount": verified,
        "conceptGroups": len(dedupe_audit["groups"]),
        "concepts": index["counts"]["concepts"],
        "poseOnlyReady": len(pose_only_ids),
        "cameraReady": verified,
        "preparedPanels": sum(len(ref.get("panels") or []) for r in rows for ref in r.get("references") or []),
        "panels": index["counts"]["panels"],
        "templatesWithMultipleRefs": sum(1 for t in index_rows if len(t.get("references") or []) > 1),
        "candidateRegistry": int(imgflip.get("count") or len(imgflip.get("rows") or [])),
        "unresolvedDedupePairs": len(review_pairs),
        "excluded": len(excluded),
        "newlyAdded": len(added),
        "removed": len(removed),
        "gapToTarget": gap,
        "historicalGap": historical_gap,
        "gapDelta": gap - historical_gap,
        "target": TARGET_TEMPLATES,
    }
    by_reason: dict[str, int] = defaultdict(int)
    for e in excluded:
        by_reason[e["reason"]] += 1
    history = {
        "baselineVerifiedMemeCount": len(baseline_ids),
        "baselineIds": sorted(baseline_ids),
        "verifiedMemeCount": verified,
        "added": added,
        "removed": removed_detail,
        "gap": gap,
        "historicalGap": historical_gap,
        "gapDelta": gap - historical_gap,
        "explanation": (
            "Түүхэн 994-өөс зөрүү гараагүй."
            if gap == historical_gap
            else f"Зөрүү {gap - historical_gap:+d}: нэмэгдсэн {len(added)}, хасагдсан {len(removed)}."
        ),
    }
    report = {
        "reportSchemaVersion": 1,
        "generatedAt": generated_at,
        "featureModel": model,
        "schemaVersion": INDEX_SCHEMA_VERSION,
        "indexSchemaVersion": schema_version,
        "buildFingerprint": fingerprint,
        "contentSha256": content_sha,
        "target": TARGET_TEMPLATES,
        "counts": counts,
        "definitions": {
            "curatedSources": "entries in data/curated_sources.json, regardless of rights",
            "preparedRows": "templates with at least one rights-cleared, readable, checksum-matching reference",
            "downloadedFiles": "cached source files available for prepared references",
            "dedupedRows": "unique templates after exact-SHA/pHash/local-geometry/variant merging, including review-blocked groups",
            "duplicateRowsMerged": "non-canonical template rows merged into a concept",
            "reviewBlockedRows": "rows withheld because an unresolved borderline dedupe pair touches their group",
            "cameraReady": "templates that passed rights, dedupe, preview, feature and readiness gates and are in the index",
            "conceptGroups": "dedupe groups after merging, before readiness gates",
            "references": "published source-reference images",
            "preparedPanels": "reference panel definitions before the camera-readiness gate",
            "panels": "reference panels published in the index",
            "candidateRegistry": "rights-uncleared Imgflip candidates; never published",
            "cameraReadyExclusions": "editorial camera-readiness blocks from data/camera_ready_exclusions.json",
            "unresolvedDedupePairs": "borderline pairs without a decision; both groups are withheld",
            "gapToTarget": "max(0, target - cameraReady); this is a gap, not an estimate",
        },
        "history": history,
        "cameraReadyExclusions": applied_overrides,
        "dedupe": {
            "config": dedupe_cfg,
            "calibration": "data/dedupe_calibration.json",
            "decisionsFile": "data/dedupe_decisions.json",
            "decisions": decision_rows,
            "groups": dedupe_audit["groups"],
            "duplicates": duplicates,
            "reviewPairs": review_pairs,
            "decisionsApplied": dedupe_audit["decisionsApplied"],
            "conflicts": dedupe_audit["conflicts"],
            "counts": dedupe_audit["counts"],
        },
        "excludedByReason": dict(sorted(by_reason.items())),
        "excluded": excluded,
        "duplicates": duplicates,
        "reviewPairs": review_pairs,
        "categories": index["counts"]["byCategory"],
        "licenses": {},
        "statement": (
            f"{verified} өвөрмөц, нийтлэх эрх нь шалгагдсан, камерт бэлэн мем индексжсэн; "
            f"үүний {len(pose_only_ids)} нь зөвхөн позын лавлахтай. "
            f"1000-ийн зорилтоос {gap} зөрүүтэй. "
            "Үлдсэн мөрүүдэд эх сурвалжийн зөвшөөрөл, лиценз, давхардлын шийдвэр эсвэл камерт харагдах шинж дутуу байна."
        ),
    }
    lic_counts: dict[str, int] = defaultdict(int)
    for t in index_rows:
        lic_counts[t["attribution"]["license"]] += 1
    report["licenses"] = dict(sorted(lic_counts.items()))
    samples, sample_excluded = build_samples(skip_network=args.skip_fetch)
    keep_samples = {Path(x["image"]).name for x in samples}
    for stale in (PUBLIC / "samples").glob("*.webp"):
        if stale.name not in keep_samples:
            stale.unlink()
    report["samples"] = len(samples)
    report["sampleExcluded"] = sample_excluded
    sample_by_reason: dict[str, int] = defaultdict(int)
    for e in sample_excluded:
        sample_by_reason[e["reason"]] += 1
    report["sampleExcludedByReason"] = dict(sorted(sample_by_reason.items()))
    report["attribution"] = {
        "page": "public/attribution.html",
        "cameraReadyRows": len(index_rows),
        "referenceRows": sum(len(t.get("references") or []) for t in index_rows),
        "sampleRows": len(samples),
    }

    accepted = []
    for t in index_rows:
        accepted.append(
            {
                "id": t["id"],
                "name": t["name"],
                "status": "ready",
                "references": len(t.get("references") or []),
                "panels": len(t["panels"]),
                "rightsBasis": t["rightsBasis"],
                "why": "Эрх, файл, давхардал, лавлах шинж бүгд шалгалтад тэнцсэн.",
            }
        )
    rejected = []
    for e in excluded:
        if e["reason"] == "reference-no-metadata":
            continue
        evidence = []
        for fr in feature_rows.values():
            if fr.get("templateId") != e["id"]:
                continue
            ext = fr.get("extraction") or {}
            evidence.append(
                {
                    "key": fr.get("key"),
                    "referenceId": fr.get("referenceId"),
                    "bodyVisible": bool(ext.get("bodyVisible")),
                    "facePresent": bool(ext.get("facePresent")),
                    "handsInFrame": ext.get("handsInFrame", 0),
                    "signals": sorted((ext.get("signals") or {}).keys()),
                    "notes": ext.get("notes") or [],
                }
            )
        if e["reason"] == "too-few-visible-signals":
            action = (
                "Бүтэн кадрт нүүр/биеийн landmark хангалттай гараагүй. "
                "Илүү тод, бүтэн биетэй (эсвэл нүүр/гар нь саадгүй) эх зураг сонгоод дахин build хийнэ."
            )
        elif e["reason"].startswith("rights-"):
            action = "Лицензийг баталгаажуулж, зөвшөөрөгдсөн эх сурвалжаар солино."
        elif e["reason"] == "unresolved-dedupe":
            action = "data/dedupe_decisions.json дээр шалтгаантай same/different шийдвэр бичнэ."
        else:
            action = "Эх сурвалж, лиценз эсвэл лавлах шинжийг зассаны дараа дахин build хийнэ."
        rejected.append(
            {
                "id": e["id"],
                "reason": e["reason"],
                "detail": e.get("detail", ""),
                "referenceId": e.get("referenceId"),
                "action": action,
                "evidence": evidence,
            }
        )
    write_json(
        A1_HANDOFF,
        {
            "generatedAt": generated_at,
            "featureModel": model,
            "schemaVersion": INDEX_SCHEMA_VERSION,
            "buildFingerprint": fingerprint,
            "accepted": accepted,
            "rejected": rejected,
            "counts": {
                "accepted": len(accepted),
                "rejected": len(rejected),
                "verifiedMemeCount": verified,
                "poseOnlyReady": len(pose_only_ids),
            },
        },
    )

    # Commit point: index last. If the build dies before this, the old index is
    # still paired with its old content-addressed media.
    write_json(REPORT_OUT, report)
    write_json(PUBLIC_REPORT, report)
    write_attribution(index["templates"], report, model, samples)
    write_json(
        SNAPSHOT,
        {
            "generatedAt": index["generatedAt"],
            "schemaVersion": INDEX_SCHEMA_VERSION,
            "featureModel": model,
            "contentSha256": content_sha,
            "verifiedMemeCount": verified,
            "poseOnlyReady": len(pose_only_ids),
            "ids": sorted(current_ids),
            "media": sorted(keep_media),
        },
    )
    if args.fail_before_index:
        raise BuildError("--fail-before-index: stopped before the index commit (test hook)")
    write_json(INDEX_OUT, index)
    for stale in MEDIA.glob("*.webp"):
        if stale.name not in keep_media:
            stale.unlink()
    # Remove empty build temporaries left by an interrupted encoder.
    for stale in MEDIA.glob(".tmp-*.webp"):
        stale.unlink()

    print("\n=== Catalog summary ===")
    for key, value in counts.items():
        print(f"  {key}: {value}")
    print(f"  licenses: {report['licenses']}")
    print(f"  excluded: {report['excludedByReason']}")
    print(f"  history: {history['explanation']}")
    if review_pairs:
        print(f"  REVIEW REQUIRED: {len(review_pairs)} pairs; open data/review/index.html")
    print(f"Index: {INDEX_OUT.relative_to(ROOT)} ({INDEX_OUT.stat().st_size} bytes, sha256={content_sha[:16]}…)")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BuildError as exc:
        print(f"BUILD FAILED: {exc}", file=sys.stderr)
        raise SystemExit(1)
