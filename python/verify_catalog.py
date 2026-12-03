#!/usr/bin/env python3
"""Verify the published catalog and production build without a camera.

This is the automated half of the proof. It cannot prove that a human looks like
a meme; that requires the separate documented protocol in README.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from PIL import Image

from common import (
    INDEX_SCHEMA_VERSION,
    PUBLIC,
    ROOT,
    TARGET_TEMPLATES,
    feature_model_from_source,
    index_schema_from_source,
    panel_fingerprint,
    read_json,
    sha256_file,
    sha256_json,
)
from dedupe import load_decisions, pair_key

INDEX = PUBLIC / "data" / "index.json"
REPORT = ROOT / "data" / "report.json"
PUBLIC_REPORT = PUBLIC / "data" / "catalog-report.json"
ATTR = PUBLIC / "attribution.html"
FEATURES = ROOT / "data" / "features.json"
BASELINE = ROOT / "data" / "catalog_baseline.json"
A1_HANDOFF = ROOT / "data" / "a1_handoff.json"
CURATED = ROOT / "data" / "curated_sources.json"
DECISIONS = ROOT / "data" / "dedupe_decisions.json"
SAMPLES = PUBLIC / "samples" / "index.json"
REPORT_SCHEMA_VERSION = 1
SIGNALS = read_json(ROOT / "src" / "signals.json", {})
CATEGORIES = {"head", "hand_face", "upper_body", "full_body"}
MODES = {"find", "mimic"}

errors: list[str] = []
warnings: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)


def warn(msg: str) -> None:
    warnings.append(msg)


def valid_image(image: dict, label: str, require_bytes: bool = False) -> None:
    for key in ("preview", "thumb", "width", "height", "aspect", "sha256"):
        if not image.get(key):
            err(f"{label}: image.{key} empty")
    if require_bytes and "bytes" not in image:
        warn(f"{label}: image.bytes missing")
    p = PUBLIC / str(image.get("preview"))
    if not p.is_file():
        err(f"{label}: preview missing on disk: {p}")
        return
    if p.stat().st_size > 280_000:
        warn(f"{label}: preview is {p.stat().st_size} bytes (larger than target)")
    if sha256_file(p) != image.get("sha256"):
        err(f"{label}: preview checksum mismatch")
    try:
        with Image.open(p) as im:
            if im.format != "WEBP":
                err(f"{label}: preview is {im.format}, expected WEBP")
            if (im.width, im.height) != (image.get("width"), image.get("height")):
                err(f"{label}: preview dimensions {im.width}x{im.height} != index {image.get('width')}x{image.get('height')}")
            if im.width > 900 or im.height > 900:
                warn(f"{label}: preview larger than needed")
    except Exception as exc:
        err(f"{label}: cannot decode preview: {exc}")
    thumb = PUBLIC / str(image.get("thumb"))
    if not thumb.is_file():
        err(f"{label}: thumb missing: {thumb}")


def check_attribution_fields(a: dict, label: str, rights_basis: str) -> None:
    for key in ("author", "license", "sourceUrl", "creditLine", "checkedAt"):
        if not a.get(key):
            err(f"{label}: attribution.{key} empty")
    if not str(a.get("sourceUrl", "")).startswith("https://"):
        err(f"{label}: sourceUrl is not https")
    if not a.get("licenseUrl") and rights_basis not in ("public-domain",):
        err(f"{label}: licenseUrl missing for {rights_basis}")
    if a.get("sourceUrl", "").find("commons.wikimedia.org") < 0:
        warn(f"{label}: non-Commons source; verify attribution manually")


def check_index() -> tuple[dict, list[dict]]:
    if not INDEX.exists():
        err(f"missing index: {INDEX}")
        return {}, []
    index = read_json(INDEX, {})
    templates = index.get("templates") or []
    source_schema = index_schema_from_source()
    if source_schema != INDEX_SCHEMA_VERSION:
        err(f"src/catalog.ts schemaVersion={source_schema} != python constant {INDEX_SCHEMA_VERSION}")
    if index.get("schemaVersion") != source_schema:
        err(f"schemaVersion expected {source_schema}, got {index.get('schemaVersion')}")
    model = feature_model_from_source()
    if index.get("featureModel") != model:
        err(f"feature model mismatch: index={index.get('featureModel')} runtime={model}")
    fingerprint = str(index.get("buildFingerprint") or "")
    if not re.fullmatch(r"[0-9a-f]{64}", fingerprint):
        err(f"index.buildFingerprint is not a SHA-256: {fingerprint!r}")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00", str(index.get("generatedAt") or "")):
        err(f"index.generatedAt is not a stable UTC timestamp: {index.get('generatedAt')!r}")
    counts = index.get("counts") or {}
    if counts.get("templates") != len(templates):
        err(f"counts.templates={counts.get('templates')} but rows={len(templates)}")
    if counts.get("cameraReady") != len(templates):
        err("only camera-ready rows may enter the public index")
    if counts.get("verifiedMemeCount") != len(templates):
        err(f"counts.verifiedMemeCount={counts.get('verifiedMemeCount')} but unique templates={len(templates)}")
    panels_total = sum(len(t.get("panels") or []) for t in templates)
    refs_total = sum(len(t.get("references") or []) for t in templates)
    if counts.get("panels") != panels_total:
        err(f"counts.panels={counts.get('panels')} but panels={panels_total}")
    if counts.get("references") != refs_total:
        err(f"counts.references={counts.get('references')} but references={refs_total}")
    concepts = {t.get("conceptId") or t.get("family") or t.get("id") for t in templates}
    if counts.get("concepts") != len(concepts):
        err(f"counts.concepts={counts.get('concepts')} but concepts={len(concepts)}")
    # Content checksum must cover exactly the stable part of the index.
    stable = {
        "schemaVersion": index.get("schemaVersion"),
        "featureModel": index.get("featureModel"),
        "generatedAt": index.get("generatedAt"),
        "weightsVersion": index.get("weightsVersion"),
        "buildFingerprint": index.get("buildFingerprint"),
        "counts": counts,
        "templates": templates,
    }
    if index.get("contentSha256") != sha256_json(stable):
        err("index contentSha256 does not match schemaVersion/featureModel/generatedAt/fingerprint/counts/templates")
    ids: set[str] = set()
    former_ids: dict[str, str] = {}
    previews: set[str] = set()
    variant_ids: set[str] = set()
    panel_ids: set[str] = set()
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
        check_attribution_fields(t.get("attribution") or {}, tid, t.get("rightsBasis", ""))
        for fid in t.get("formerIds") or []:
            if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{2,63}", str(fid)):
                err(f"{tid}: unstable former id {fid!r}")
            if fid in former_ids and former_ids[fid] != tid:
                err(f"former id {fid!r} claimed by {former_ids[fid]} and {tid}")
            former_ids[fid] = tid
        cats = t.get("categories") or []
        if not cats or any(c not in CATEGORIES for c in cats):
            err(f"{tid}: bad categories {cats}")
        modes = t.get("modes") or []
        if not modes or any(m not in MODES for m in modes):
            err(f"{tid}: bad modes {modes}")
        if "find" not in modes:
            err(f"{tid}: must be available in find mode")
        if not str(t.get("conceptId") or "").strip():
            err(f"{tid}: conceptId is empty")
        if t.get("canonicalSource") is not True:
            err(f"{tid}: published row is not marked canonicalSource")
        if t.get("sequenceMode") not in ("none", "ordered-panels"):
            err(f"{tid}: bad sequenceMode {t.get('sequenceMode')!r}")
        roles = t.get("roles") or []
        role_ids = {r.get("roleId") for r in roles}
        if not roles or len(role_ids) != len(roles) or any(not rid for rid in role_ids):
            err(f"{tid}: bad roles {roles}")
        for variant in t.get("sourceVariants") or []:
            vid = variant.get("id")
            if not vid:
                err(f"{tid}: sourceVariants entry without id")
            elif vid == tid:
                err(f"{tid}: sourceVariants contains the published row itself")
            elif variant.get("duplicateOf") != tid:
                err(f"{tid}: sourceVariants {vid} duplicateOf={variant.get('duplicateOf')!r}")
            else:
                variant_ids.add(vid)
        family_counts[t.get("family", "")] = family_counts.get(t.get("family", ""), 0) + 1
        image = t.get("image") or {}
        valid_image(image, tid)
        preview = image.get("preview")
        if not preview or preview in previews:
            err(f"{tid}: duplicate/missing preview {preview}")
        previews.add(preview)
        refs = t.get("references") or []
        if not refs:
            err(f"{tid}: no publishable references")
        ref_by_id: dict[str, dict] = {}
        primary_matches = False
        for ref in refs:
            rid = ref.get("id")
            if not rid or rid in ref_by_id:
                err(f"{tid}: duplicate/empty reference id {rid}")
                continue
            ref_by_id[rid] = ref
            check_attribution_fields(ref.get("attribution") or {}, f"{tid}/{rid}", t.get("rightsBasis", ""))
            valid_image(ref.get("image") or {}, f"{tid}/{rid}", require_bytes=True)
            ref_preview = (ref.get("image") or {}).get("preview")
            if ref_preview in previews and ref_preview != preview:
                err(f"{tid}/{rid}: reference preview reused: {ref_preview}")
            previews.add(ref_preview)
            if ref_preview == preview:
                primary_matches = True
        if not primary_matches:
            err(f"{tid}: primary image does not match any reference preview")
        panels = t.get("panels") or []
        if not panels:
            err(f"{tid}: no reference panels")
        if t.get("panelCount") != len(panels):
            err(f"{tid}: panelCount={t.get('panelCount')} but panels={len(panels)}")
        for pi, panel in enumerate(panels):
            rid = panel.get("referenceId")
            if rid not in ref_by_id:
                err(f"{tid}/{pi}: panel references unknown reference {rid!r}")
                continue
            panel_id = str(panel.get("panelId") or "")
            if not panel_id:
                err(f"{tid}/{pi}: panelId is empty")
            elif panel_id in panel_ids:
                err(f"{tid}/{pi}: duplicate panelId {panel_id}")
            panel_ids.add(panel_id)
            if panel.get("order") != pi + 1:
                err(f"{tid}/{pi}: panel order={panel.get('order')!r}, expected {pi + 1}")
            role_id = panel.get("roleId")
            if role_id not in role_ids:
                err(f"{tid}/{pi}: roleId {role_id!r} is not in roles")
            role_subset = panel.get("roleIds") or []
            if not role_subset or any(x not in role_ids for x in role_subset):
                err(f"{tid}/{pi}: bad roleIds {role_subset}")
            elif role_id not in role_subset:
                err(f"{tid}/{pi}: roleId {role_id!r} missing from roleIds")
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
            source_sha = panel.get("sourceSha256")
            if source_sha != (ref_by_id[rid].get("sourceSha256")):
                err(f"{tid}/{pi}: panel sourceSha256 does not match its reference")
            expected_fp = panel_fingerprint(source_sha or "", box, model)
            if panel.get("jobFingerprint") != expected_fp:
                err(f"{tid}/{pi}: jobFingerprint does not match source+box+model")
            if panel.get("featureSha256") != sha256_json(features):
                err(f"{tid}/{pi}: featureSha256 does not match features")
            if panel.get("featureKey") not in {None, ""}:
                # The key is per reference and per panel position, not per
                # referenceIndex; accept any stable key under this reference.
                if not str(panel.get("featureKey")).startswith(f"{tid}:{rid}:"):
                    warn(f"{tid}/{pi}: featureKey {panel.get('featureKey')} does not belong to reference {rid}")
    for fid in former_ids:
        if fid in ids:
            err(f"former id {fid!r} is also a live template id")
    leaked = variant_ids & ids
    if leaked:
        err(f"merged variant id(s) also published as canonical rows: {sorted(leaked)}")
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
    by_key = {r.get("key"): r for r in rows if r.get("sourceSha256")}
    seen_source: dict[str, str] = {}
    for t in templates:
        for i, panel in enumerate(t.get("panels") or []):
            key = panel.get("featureKey") or f"{t['id']}:{panel.get('referenceId')}:{i}"
            fr = by_key.get(key)
            if not fr:
                err(f"feature cache missing {key}")
                continue
            if fr.get("sourceSha256") != panel.get("sourceSha256"):
                err(f"{key}: feature cache source checksum mismatch")
            if fr.get("jobFingerprint") != panel.get("jobFingerprint"):
                err(f"{key}: feature cache crop/model fingerprint mismatch")
            if fr.get("featureModel") != model:
                err(f"{key}: feature cache model mismatch")
            src = str(fr.get("sourcePath") or "")
            if "synthetic" in src or "/tests/" in src or src.startswith("tests/"):
                err(f"{key}: public feature row comes from a synthetic/test source: {src}")
            sha = fr.get("sourceSha256")
            if sha:
                if sha in seen_source and seen_source[sha] != t["id"]:
                    err(f"same source image published as {seen_source[sha]} and {t['id']}")
                seen_source[sha] = t["id"]


def check_report(index: dict, templates: list[dict]) -> dict:
    if not REPORT.exists():
        err(f"missing report: {REPORT}")
        return {}
    report = read_json(REPORT, {})
    counts = report.get("counts") or {}
    required = {
        "curatedSources",
        "preparedTemplates",
        "preparedRows",
        "preparedReferences",
        "downloadedFiles",
        "dedupedRows",
        "duplicateRowsMerged",
        "reviewBlockedRows",
        "references",
        "templates",
        "verifiedMemeCount",
        "conceptGroups",
        "concepts",
        "cameraReady",
        "preparedPanels",
        "panels",
        "candidateRegistry",
        "unresolvedDedupePairs",
        "excluded",
        "gapToTarget",
        "target",
    }
    missing = sorted(required - set(counts))
    if missing:
        err(f"report counts missing keys: {missing}")
    if report.get("reportSchemaVersion") != REPORT_SCHEMA_VERSION:
        err(f"reportSchemaVersion expected {REPORT_SCHEMA_VERSION}, got {report.get('reportSchemaVersion')}")
    if report.get("indexSchemaVersion") != index.get("schemaVersion"):
        err("report indexSchemaVersion != index schemaVersion")
    if report.get("featureModel") != index.get("featureModel"):
        err("report featureModel != index featureModel")
    if report.get("buildFingerprint") != index.get("buildFingerprint"):
        err("report buildFingerprint != index buildFingerprint")
    if report.get("generatedAt") != index.get("generatedAt"):
        err("report generatedAt != index generatedAt")
    if counts.get("cameraReady") != len(templates):
        err(f"report cameraReady={counts.get('cameraReady')} != index {len(templates)}")
    if counts.get("verifiedMemeCount") != len(templates):
        err("report verifiedMemeCount != index templates")
    if counts.get("templates") != len(templates):
        err("report templates != index templates")
    if counts.get("target") != TARGET_TEMPLATES:
        err("report target is not 1000")
    if counts.get("gapToTarget") != max(0, TARGET_TEMPLATES - len(templates)):
        err("report gapToTarget is inconsistent")
    if report.get("contentSha256") != index.get("contentSha256"):
        err("report contentSha256 != index contentSha256")
    if counts.get("downloadedFiles", 0) > counts.get("preparedReferences", 0):
        err("report downloadedFiles exceeds preparedReferences")
    if counts.get("dedupedRows") != counts.get("preparedRows", 0) - counts.get("duplicateRowsMerged", 0):
        err("report dedupedRows != preparedRows - duplicateRowsMerged")
    if counts.get("preparedPanels", 0) < counts.get("panels", 0):
        err("report preparedPanels is smaller than published panels")
    if counts.get("excluded") != len(report.get("excluded") or []):
        err("report counts.excluded != excluded list length")
    if counts.get("unresolvedDedupePairs") != len(report.get("reviewPairs") or []):
        err("report counts.unresolvedDedupePairs != reviewPairs length")
    if sum((report.get("excludedByReason") or {}).values()) != counts.get("excluded"):
        err("report excludedByReason does not add up to counts.excluded")
    if sum((report.get("licenses") or {}).values()) != len(templates):
        err("report license counts do not add up to published templates")
    if counts.get("candidateRegistry") != int(
        (read_json(ROOT / "data" / "candidates" / "imgflip_top100.json", {}) or {}).get("count") or 0
    ):
        err("report candidateRegistry does not match the candidate registry file")
    if report.get("samples") != len((read_json(SAMPLES, {}) or {}).get("shots") or []):
        err("report sample count does not match public/samples/index.json")
    attribution = report.get("attribution") or {}
    if attribution.get("cameraReadyRows") != len(templates):
        err("report attribution.cameraReadyRows is inconsistent")
    if attribution.get("sampleRows") != report.get("samples"):
        err("report attribution.sampleRows is inconsistent")
    if str(counts.get("cameraReady")) not in str(report.get("statement", "")):
        err("report statement does not state cameraReady")
    if str(counts.get("gapToTarget")) not in str(report.get("statement", "")):
        err("report statement does not state gapToTarget")
    history = report.get("history") or {}
    if history.get("verifiedMemeCount") != len(templates):
        err("report history.verifiedMemeCount != index templates")
    if history.get("gap") != counts.get("gapToTarget"):
        err("report history.gap != counts.gapToTarget")
    unresolved = report.get("reviewPairs") or []
    for pair in unresolved:
        if any(t["id"] in (pair.get("a"), pair.get("b")) for t in templates):
            err(f"unresolved dedupe pair leaked into index: {pair.get('a')} / {pair.get('b')}")
    published = {t["id"] for t in templates}
    excluded_ids = {e.get("id") for e in report.get("excluded") or []}
    for duplicate in report.get("duplicates") or []:
        if duplicate.get("id") in published:
            err(f"merged duplicate row leaked into index: {duplicate.get('id')}")
    for override in report.get("cameraReadyExclusions") or []:
        oid = override.get("id")
        if oid in published:
            err(f"camera-ready exclusion {oid} is still published")
        if not any(e.get("id") == oid and e.get("reason") == override.get("reason") for e in report.get("excluded") or []):
            err(f"camera-ready exclusion {oid} is not reported in excluded")
    dedupe = report.get("dedupe") or {}
    dedupe_counts = dedupe.get("counts") or {}
    if dedupe_counts.get("groups") != len(dedupe.get("groups") or []):
        err("dedupe.counts.groups is inconsistent")
    if dedupe_counts.get("duplicates") != len(report.get("duplicates") or []):
        err("dedupe.counts.duplicates is inconsistent")
    if dedupe_counts.get("reviewPairs") != len(unresolved):
        err("dedupe.counts.reviewPairs is inconsistent")
    if dedupe_counts.get("decisionsApplied") != len(dedupe.get("decisionsApplied") or []):
        err("dedupe.counts.decisionsApplied is inconsistent")
    for group in dedupe.get("groups") or []:
        canonical = group.get("canonicalId")
        if canonical not in group.get("memberIds", []):
            err(f"dedupe group {canonical}: canonical is not a member")
        if group.get("publishable") and canonical not in published and canonical not in excluded_ids:
            err(f"dedupe group {canonical}: publishable canonical is neither published nor reported excluded")
    baseline = read_json(BASELINE, {})
    baseline_ids = set(baseline.get("ids") or [])
    if baseline_ids:
        ids = {t["id"] for t in templates}
        expected_added = sorted(ids - baseline_ids)
        expected_removed = sorted(baseline_ids - ids)
        if sorted(history.get("added") or []) != expected_added:
            err("report history.added does not match baseline vs index")
        if sorted(x.get("id") for x in (history.get("removed") or [])) != expected_removed:
            err("report history.removed does not match baseline vs index")
        if history.get("historicalGap") != int(baseline.get("historicalGap", 0)):
            err("report history.historicalGap != catalog_baseline.json")
    if len(templates) < TARGET_TEMPLATES:
        warn(
            f"target not met: {len(templates)} camera-ready, "
            f"{TARGET_TEMPLATES - len(templates)} short. This is reported, not hidden."
        )
    handoff = read_json(A1_HANDOFF, {})
    if not handoff:
        warn("data/a1_handoff.json missing; run catalog:build")
    else:
        if (handoff.get("counts") or {}).get("accepted") != len(templates):
            err("a1_handoff accepted count != index templates")
        if (handoff.get("counts") or {}).get("verifiedMemeCount") != len(templates):
            err("a1_handoff verifiedMemeCount != index templates")
    if PUBLIC_REPORT.exists():
        if read_json(PUBLIC_REPORT, {}) != report:
            err("public/data/catalog-report.json is not the same machine-readable report as data/report.json")
    else:
        err("missing public/data/catalog-report.json")
    return report


def check_attribution(templates: list[dict], report: dict) -> None:
    if not ATTR.exists():
        err("missing public/attribution.html")
        return
    text = ATTR.read_text(encoding="utf-8")
    meta = dict(re.findall(r'<meta name="meme-mirror:([^"]+)" content="([^"]*)"', text))
    expected_meta = {
        "camera-ready": str(len(templates)),
        "panels": str(sum(len(t.get("panels") or []) for t in templates)),
        "references": str(sum(len(t.get("references") or []) for t in templates)),
        "samples": str(report.get("samples", "")),
        "report-schema": str(REPORT_SCHEMA_VERSION),
        "index-schema": str(index_schema_from_source()),
        "feature-model": feature_model_from_source(),
        "build-fingerprint": str(report.get("buildFingerprint", "")),
    }
    for key, expected in expected_meta.items():
        if meta.get(key) != expected:
            err(f"attribution meta {key}={meta.get(key)!r}, expected {expected!r}")
    if '<html lang="mn">' not in text:
        err("attribution page lang is not mn")
    for t in templates:
        anchor = f'id="{t["id"]}"'
        if text.count(anchor) != 1:
            err(f"attribution page anchor {t['id']} occurs {text.count(anchor)} times (expected 1)")
        if t["attribution"]["sourceUrl"] not in text:
            err(f"attribution page missing source URL for {t['id']}")
        if t["attribution"]["author"] and t["attribution"]["author"] not in text:
            err(f"attribution page missing author for {t['id']}")
        if t["attribution"]["license"] and t["attribution"]["license"] not in text:
            err(f"attribution page missing license for {t['id']}")
        if t["attribution"]["checkedAt"] and t["attribution"]["checkedAt"] not in text:
            err(f"attribution page missing checked date for {t['id']}")
        for ref in t.get("references") or []:
            if ref["attribution"]["sourceUrl"] not in text:
                err(f"attribution page missing source URL for {t['id']}/{ref['id']}")
    for sample in (read_json(SAMPLES, {}) or {}).get("shots") or []:
        if sample.get("sourceUrl") and sample["sourceUrl"] not in text:
            err(f"attribution page missing sample source URL {sample.get('id')}")
    note = (
        f"{report.get('counts', {}).get('verifiedMemeCount')} өвөрмөц камерт бэлэн мем, "
        f"{report.get('counts', {}).get('references')} лавлах"
    )
    if note not in text:
        err("attribution page does not contain the reported meme/reference counts")


def check_decisions(report: dict) -> None:
    curated = read_json(CURATED, {}) or {}
    ids = {str(s.get("templateId")) for s in curated.get("sources") or []}
    try:
        decisions, applied = load_decisions(DECISIONS, known_ids=ids)
    except Exception as exc:
        err(f"invalid dedupe decisions file: {exc}")
        return
    report_decisions = (report.get("dedupe") or {}).get("decisionsApplied") or []
    if len(report_decisions) != len(applied):
        err(f"report decisionsApplied={len(report_decisions)} but file has {len(applied)}")
    for row in applied:
        key = pair_key(row["a"], row["b"])
        if key not in decisions:
            err(f"dedupe decision {key} not reloadable")
        if row.get("canonical") and row.get("decision") != "same":
            err(f"dedupe decision {key}: canonical on a different decision")
    for row in report_decisions:
        if row.get("decision") not in ("same", "different"):
            err(f"report decision has bad value: {row.get('decision')!r}")
        if not row.get("reason"):
            err(f"report decision {row.get('a')} / {row.get('b')} has no reason")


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
    index_path = ROOT / "public" / "data" / "index.json"
    if index_path.exists():
        size = index_path.stat().st_size
        print(f"index bytes: {size} ({size / 1024:.1f} KiB)")
        if size > 8_000_000:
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
    parser.add_argument("--expect-content-sha", default="", help="Fail unless the published index has this content checksum")
    parser.add_argument("--json", action="store_true", help="Print the verification result as JSON")
    parser.add_argument("--json-out", default="", help="Write the verification result to this path")
    args = parser.parse_args()
    index, templates = check_index()
    check_features(templates)
    report = check_report(index, templates)
    check_attribution(templates, report)
    check_decisions(report)
    check_public_hygiene()
    if args.dist_base:
        check_dist(args.dist_base)
    if args.expect_content_sha and index.get("contentSha256") != args.expect_content_sha:
        err(f"contentSha256 {index.get('contentSha256')} != expected {args.expect_content_sha}")
    strict_failed = bool(args.strict_target and len(templates) < TARGET_TEMPLATES)
    ok = not errors and not strict_failed
    payload = {
        "ok": ok,
        "generatedAt": index.get("generatedAt"),
        "contentSha256": index.get("contentSha256"),
        "buildFingerprint": index.get("buildFingerprint"),
        "featureModel": index.get("featureModel"),
        "indexSchemaVersion": index.get("schemaVersion"),
        "cameraReady": len(templates),
        "references": index.get("counts", {}).get("references", 0),
        "panels": index.get("counts", {}).get("panels", 0),
        "gapToTarget": max(0, TARGET_TEMPLATES - len(templates)),
        "strictTarget": bool(args.strict_target),
        "strictTargetFailed": strict_failed,
        "errors": errors,
        "warnings": warnings,
    }
    if args.json_out:
        Path(args.json_out).write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=1))
    else:
        print(
            f"Catalog: {len(templates)} verified memes, "
            f"{index.get('counts', {}).get('references', 0)} references, "
            f"{index.get('counts', {}).get('panels', 0)} panels"
        )
        if errors:
            print(f"FAIL: {len(errors)} error(s)")
            for e in errors:
                print("  ✗", e)
        for w in warnings:
            print("  !", w)
        if strict_failed:
            print("FAIL: --strict-target requires 1000")
        elif ok:
            print("OK: index, previews, attribution, rights, aliases and checksums are consistent.")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
