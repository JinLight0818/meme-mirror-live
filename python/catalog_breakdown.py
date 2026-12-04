#!/usr/bin/env python3
"""Separate camera-ready rows into source-linked memes and pose/action references.
The distinction comes from each curated source's provenance.imageRole, not from
image similarity. It never changes the public index or inflates the count.
"""
from __future__ import annotations
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
index = json.loads((ROOT / "public/data/index.json").read_text())
curated = json.loads((ROOT / "data/curated_sources.json").read_text())["sources"]
roles = {s["templateId"]: (s.get("provenance") or {}).get("imageRole", "unknown") for s in curated}
source_linked_roles = {"origin", "origin-subject", "same-subject-reference", "licensed-subject-portrait"}
published = [t["id"] for t in index["templates"]]
known = [tid for tid in published if roles.get(tid) in source_linked_roles]
pose = [tid for tid in published if tid not in known]
origin = [tid for tid in published if roles.get(tid) == "origin"]
subject = [tid for tid in published if roles.get(tid) in {"origin-subject", "same-subject-reference", "licensed-subject-portrait"}]
out = {
    "generatedAt": index.get("generatedAt"),
    "cameraReady": len(published),
    "knownSourceMeme": {"count": len(known), "ids": known, "roles": {tid: roles[tid] for tid in known}},
    "poseOrActionReferenceOnly": {"count": len(pose), "ids": pose},
    "breakdown": {
        "originImage": {"count": len(origin), "ids": origin},
        "knownSubjectReference": {"count": len(subject), "ids": subject},
        "poseOrActionOnly": {"count": len(pose), "ids": pose},
    },
    "excluded": [e.get("id") for e in json.loads((ROOT / "data/report.json").read_text()).get("excluded", [])],
    "note": "A pose/action reference is a licensed photo of a person doing the meme, not the original copyrighted source image. It is still a valid camera reference, but it is counted separately from source-linked rows.",
}
(ROOT / "data/catalog_breakdown.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
print(json.dumps({k: out[k] for k in ("cameraReady", "knownSourceMeme", "poseOrActionReferenceOnly", "breakdown", "excluded")}, ensure_ascii=False, indent=1))
