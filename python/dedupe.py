"""Auditable dedupe grouping for catalog source rows.

The rules are intentionally conservative:

* an identical SHA-256 always merges;
* near-identical pHashes (full, mirror, centre-crop variants) merge;
* borderline pairs are sent to review and never deleted;
* an explicit `variantOf` edge merges two rows;
* `data/dedupe_decisions.json` can settle a borderline pair;
* a review edge between two otherwise separate groups blocks the whole groups
  until it is decided, because publishing either side could duplicate an image.

Every group records why it exists, which source was chosen as canonical, and
which variants were merged. The published index only contains a canonical row
from a publishable group.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from common import BuildError, hamming, min_hash_distance, read_json

DECISION_VALUES = ("same", "different")


def pair_key(a: str, b: str) -> str:
    return "|".join(sorted([a, b]))


def normalize_decisions(raw: Any, known_ids: set[str] | None = None) -> tuple[dict[str, dict], list[dict]]:
    """Validate and key the manual decisions file.

    Returns (by_pair_key, applied_rows). A decision must say same/different,
    include a reason and a reviewer, and may name a canonical source. Duplicate
    or self-referential decisions are build errors, not silently ignored data.
    """
    if raw is None:
        return {}, []
    if isinstance(raw, dict):
        rows = raw.get("decisions") or []
    elif isinstance(raw, list):
        rows = raw
    else:
        raise BuildError("dedupe decisions must be a list or an object with a decisions list")
    out: dict[str, dict] = {}
    applied: list[dict] = []
    for index, item in enumerate(rows):
        if not isinstance(item, dict):
            raise BuildError(f"dedupe decision #{index} is not an object")
        a, b = str(item.get("a") or "").strip(), str(item.get("b") or "").strip()
        if not a or not b:
            raise BuildError(f"dedupe decision #{index} needs both a and b")
        if a == b:
            raise BuildError(f"dedupe decision #{index} compares {a} with itself")
        decision = str(item.get("decision") or "").strip()
        if decision not in DECISION_VALUES:
            raise BuildError(f"dedupe decision {a} / {b}: decision must be same or different")
        reason = str(item.get("reason") or "").strip()
        if not reason:
            raise BuildError(f"dedupe decision {a} / {b}: missing reason")
        by = str(item.get("by") or "agent").strip()
        canonical = str(item.get("canonical") or "").strip()
        if canonical:
            if decision != "same":
                raise BuildError(f"dedupe decision {a} / {b}: canonical only applies to a same decision")
            if canonical not in (a, b):
                raise BuildError(f"dedupe decision {a} / {b}: canonical {canonical} is not one of the pair")
        if known_ids is not None:
            unknown = [x for x in (a, b) if x not in known_ids]
            if unknown:
                raise BuildError(f"dedupe decision {a} / {b}: unknown template id(s) {unknown}")
        key = pair_key(a, b)
        if key in out:
            raise BuildError(f"duplicate dedupe decision for {key}")
        row = {
            "a": a,
            "b": b,
            "decision": decision,
            "reason": reason,
            "by": by,
            "reviewedAt": str(item.get("reviewedAt") or ""),
        }
        if canonical:
            row["canonical"] = canonical
        out[key] = row
        applied.append(row)
    return out, applied


def load_decisions(path, known_ids: set[str] | None = None) -> tuple[dict[str, dict], list[dict]]:
    raw = read_json(path, {"decisions": []})
    return normalize_decisions(raw, known_ids=known_ids)


@dataclass
class DedupePair:
    a: str
    b: str
    distance: int
    label: str
    kind: str
    status: str  # same | review | different
    auto: bool
    reason: str = ""
    by: str = ""
    canonical: str | None = None

    @property
    def key(self) -> str:
        return pair_key(self.a, self.b)

    def as_dict(self) -> dict:
        data = {
            "a": self.a,
            "b": self.b,
            "key": self.key,
            "distance": self.distance,
            "label": self.label,
            "kind": self.kind,
            "status": self.status,
            "auto": self.auto,
        }
        if self.reason:
            data["reason"] = self.reason
        if self.by:
            data["by"] = self.by
        if self.canonical:
            data["canonical"] = self.canonical
        return data


@dataclass
class DedupeResult:
    canonical: list[dict]
    duplicates: list[dict]
    review_pairs: list[dict]
    resolved_pairs: list[dict]
    groups: list[dict]
    decisions_applied: list[dict]
    conflicts: list[dict]
    unmatched_decisions: list[dict] = field(default_factory=list)
    blocked_ids: set[str] = field(default_factory=set)

    def counts(self) -> dict:
        return {
            "groups": len(self.groups),
            "duplicates": len(self.duplicates),
            "reviewPairs": len(self.review_pairs),
            "resolvedPairs": len(self.resolved_pairs),
            "decisionsApplied": len(self.decisions_applied),
            "conflicts": len(self.conflicts),
            "blockedRows": len(self.blocked_ids),
        }


def _is_crop_label(label: str) -> bool:
    return any(part.startswith("crop") for part in label.split(":"))


def _pair_reason(pair: DedupePair) -> str:
    if pair.kind == "exact":
        return "exact-sha256"
    if pair.kind == "variant-of":
        return f"variant-of:{pair.reason or 'explicit'}"
    if pair.kind == "decision":
        return f"decision:{pair.reason}"
    return f"pHash-{pair.kind}:{pair.label}"


class _UnionFind:
    def __init__(self, ids: list[str]):
        self.parent = {x: x for x in ids}

    def find(self, x: str) -> str:
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            # Lexicographic root keeps grouping deterministic.
            if ra < rb:
                self.parent[rb] = ra
            else:
                self.parent[ra] = rb

    def groups(self) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        for x in sorted(self.parent):
            out.setdefault(self.find(x), []).append(x)
        return out


def canonical_rank(row: dict, concept: str, canonical_hints: set[str] | None = None) -> tuple:
    """Deterministic canonical-source ordering used by both dedupe paths.

    Explicit `canonical: true` wins, then a canonical hint from the decisions
    file, then the row whose template ID is the concept anchor, then the largest
    source image, and finally the stable template ID.
    """
    hints = canonical_hints or set()
    tid = row["templateId"]
    explicit = 1 if row.get("canonical") is True else 0
    hinted = 1 if tid in hints else 0
    anchor = 1 if tid == concept else 0
    area = int(row.get("width") or 0) * int(row.get("height") or 0)
    # Highest explicit/hint/anchor first, then the largest source image, then ID.
    return (0 if explicit else 1, 0 if hinted else 1, 0 if anchor else 1, -area, tid)


def _bfs_edge(adjacency: dict[str, list[DedupePair]], start: str, goal: str) -> list[DedupePair]:
    if start == goal:
        return []
    queue: list[tuple[str, list[DedupePair]]] = [(start, [])]
    seen = {start}
    while queue:
        node, path = queue.pop(0)
        for edge in adjacency.get(node, []):
            other = edge.b if edge.a == node else edge.a
            if other in seen:
                continue
            next_path = path + [edge]
            if other == goal:
                return next_path
            seen.add(other)
            queue.append((other, next_path))
    return []


def dedupe_rows(
    rows: list[dict],
    cfg: dict,
    decisions: dict[str, dict] | list[dict] | None = None,
) -> DedupeResult:
    """Group rows into concepts and return every decision needed to audit them."""
    same_max = int(cfg.get("sameMax", 4))
    review_max = int(cfg.get("reviewMax", 18))
    crop_review_max = int(cfg.get("cropReviewMax", review_max))
    crop_same_max = int(cfg.get("cropSameMax", 2))
    if not (0 <= same_max <= 64 and 0 <= review_max <= 64):
        raise BuildError(f"dedupe thresholds out of range: sameMax={same_max}, reviewMax={review_max}")
    if review_max < same_max:
        raise BuildError("dedupe reviewMax must be >= sameMax")

    ids = [str(r["templateId"]) for r in rows]
    if len(ids) != len(set(ids)):
        raise BuildError(f"duplicate templateId in dedupe rows: {sorted({x for x in ids if ids.count(x) > 1})}")
    if decisions is None:
        decisions = {}
    if isinstance(decisions, list):
        decisions, _ = normalize_decisions(decisions, known_ids=set(ids))
    decisions = {pair_key(d["a"], d["b"]): d for d in decisions.values()} if decisions and all(
        isinstance(v, dict) and "a" in v and "b" in v for v in decisions.values()
    ) else decisions

    by_id = {r["templateId"]: r for r in rows}
    ordered = sorted(rows, key=lambda r: r["templateId"])
    uf = _UnionFind(sorted(ids))
    pairs: list[DedupePair] = []
    resolved_pairs: list[dict] = []
    decisions_applied: list[dict] = []
    conflicts: list[dict] = []
    unmatched_decisions: list[dict] = []
    used_decision_keys: set[str] = set()

    # Explicit variantOf targets that do not exist are a data error, surfaced
    # in the report rather than silently dropped.
    for row in ordered:
        target = row.get("variantOf")
        if target and target not in by_id:
            conflicts.append(
                {
                    "kind": "missing-variant-target",
                    "id": row["templateId"],
                    "target": target,
                    "detail": "variantOf points to a row that is not in curated_sources.json",
                }
            )

    for i, a in enumerate(ordered):
        for b in ordered[i + 1 :]:
            aid, bid = a["templateId"], b["templateId"]
            key = pair_key(aid, bid)
            decision = decisions.get(key)
            if decision:
                used_decision_keys.add(key)
            d, label = min_hash_distance(a.get("phash") or {}, b.get("phash") or {})
            if not a.get("phash") or not b.get("phash"):
                d, label = 64, ""

            # 1. Exact bytes always merge, even if the pHash is unavailable.
            if a.get("sourceSha256") and a.get("sourceSha256") == b.get("sourceSha256"):
                if decision and decision.get("decision") == "different":
                    conflicts.append(
                        {
                            "kind": "exact-sha-decision-conflict",
                            "a": aid,
                            "b": bid,
                            "detail": "exact SHA-256 cannot be manually marked different; it still merges",
                        }
                    )
                pair = DedupePair(aid, bid, 0, "sha256", "exact", "same", True, "exact-sha256")
                pairs.append(pair)
                uf.union(aid, bid)
                resolved_pairs.append(pair.as_dict())
                if decision:
                    decisions_applied.append({**decision, "outcome": "same", "effective": "exact-sha256"})
                continue

            explicit_variant = a.get("variantOf") == bid or b.get("variantOf") == aid
            if explicit_variant and decision and decision.get("decision") == "different":
                pair = DedupePair(
                    aid,
                    bid,
                    d,
                    label,
                    "conflict",
                    "review",
                    False,
                    reason="variantOf and decision=different conflict",
                )
                pairs.append(pair)
                conflicts.append(
                    {
                        "kind": "variant-decision-conflict",
                        "a": aid,
                        "b": bid,
                        "detail": "explicit variantOf says same but the decisions file says different",
                    }
                )
                decisions_applied.append({**decision, "outcome": "review", "effective": "conflict"})
                continue

            # 2. A manual decision is authoritative for non-exact pairs.
            if decision:
                if decision["decision"] == "same":
                    pair = DedupePair(
                        aid,
                        bid,
                        d,
                        label,
                        "decision",
                        "same",
                        False,
                        reason=decision.get("reason", ""),
                        by=decision.get("by", ""),
                        canonical=decision.get("canonical"),
                    )
                    uf.union(aid, bid)
                    resolved_pairs.append(pair.as_dict())
                else:
                    pair = DedupePair(
                        aid,
                        bid,
                        d,
                        label,
                        "decision",
                        "different",
                        False,
                        reason=decision.get("reason", ""),
                        by=decision.get("by", ""),
                    )
                pairs.append(pair)
                decisions_applied.append({**decision, "outcome": pair.status, "effective": "manual"})
                continue

            # 3. Explicit editorial variant relationship.
            if explicit_variant:
                pair = DedupePair(
                    aid,
                    bid,
                    d,
                    label,
                    "variant-of",
                    "same",
                    False,
                    reason=f"{aid if a.get('variantOf') == bid else bid} variantOf",
                )
                pairs.append(pair)
                uf.union(aid, bid)
                resolved_pairs.append(pair.as_dict())
                continue

            # 4. Perceptual hash rules.
            if d <= same_max:
                pair = DedupePair(aid, bid, d, label, "pHash", "same", True)
                pairs.append(pair)
                uf.union(aid, bid)
                resolved_pairs.append(pair.as_dict())
            else:
                limit = max(review_max, crop_review_max) if _is_crop_label(label) else review_max
                if d <= limit or d <= crop_same_max:
                    pairs.append(DedupePair(aid, bid, d, label, "pHash", "review", False))
                # Pairs above the review ceiling are treated as distinct memes.
                # They are not deleted: both rows remain in the catalog.

    # Decisions that do not match any current pair are data drift, not silence.
    for key, decision in decisions.items():
        if key not in used_decision_keys:
            unmatched_decisions.append(
                {
                    **decision,
                    "key": key,
                    "detail": "decision references a pair that is not present in the current curated rows",
                }
            )

    # A review edge that is already inside one union group is resolved by the
    # merge; only cross-group review edges block publication.
    unresolved: list[dict] = []
    for pair in pairs:
        if pair.status != "review":
            continue
        if uf.find(pair.a) == uf.find(pair.b):
            pair.status = "same"
            pair.reason = (pair.reason + "; " if pair.reason else "") + "resolved-by-transitive-merge"
            resolved_pairs.append(pair.as_dict())
        else:
            unresolved.append(pair.as_dict())

    group_members = uf.groups()
    group_block_reasons: dict[str, list[str]] = {root: [] for root in group_members}
    blocked_ids: set[str] = set()
    for pair in unresolved:
        ra, rb = uf.find(pair["a"]), uf.find(pair["b"])
        for root in (ra, rb):
            group_block_reasons[root].append(pair["key"])
            blocked_ids.update(group_members[root])

    canonical_hints: set[str] = {
        str(d["canonical"]) for d in decisions.values() if d.get("canonical")
    }
    adjacency: dict[str, list[DedupePair]] = {}
    for pair in pairs:
        if pair.status == "same":
            adjacency.setdefault(pair.a, []).append(pair)
            adjacency.setdefault(pair.b, []).append(pair)

    groups: list[dict] = []
    canonical_rows: list[dict] = []
    duplicates: list[dict] = []
    for root in sorted(group_members, key=lambda r: min(group_members[r])):
        member_ids = sorted(group_members[root])
        members = [by_id[x] for x in member_ids]

        explicit_concepts = {
            str(r["conceptId"]).strip()
            for r in members
            if str(r.get("conceptId") or "").strip()
        }
        families = {
            str(r["family"]).strip()
            for r in members
            if str(r.get("family") or "").strip()
        }
        concept_conflict = len(explicit_concepts) > 1 or (not explicit_concepts and len(families) > 1)

        if explicit_concepts:
            concept = sorted(explicit_concepts)[0]
        elif families:
            concept = sorted(families)[0]
        else:
            concept = member_ids[0]
        if concept_conflict:
            group_block_reasons[root].append("concept-conflict")
            conflicts.append(
                {
                    "kind": "concept-conflict",
                    "groupId": root,
                    "conceptIds": sorted(explicit_concepts or families),
                    "rows": member_ids,
                    "detail": "merged image variants declare different concept/family values",
                }
            )

        explicit_canonical = [r["templateId"] for r in members if r.get("canonical") is True]
        hints_in_group = sorted(canonical_hints & set(member_ids))
        if len(explicit_canonical) > 1 or len(hints_in_group) > 1:
            group_block_reasons[root].append("canonical-conflict")
            conflicts.append(
                {
                    "kind": "canonical-conflict",
                    "groupId": root,
                    "rows": member_ids,
                    "explicit": explicit_canonical,
                    "hints": hints_in_group,
                    "detail": "more than one row claims to be the canonical source",
                }
            )

        members.sort(key=lambda r: canonical_rank(r, concept, canonical_hints))
        canonical = members[0]
        canonical_id = canonical["templateId"]
        rule = "template-id" if len(members) == 1 else (
            "explicit-canonical" if explicit_canonical
            else "decision-canonical" if hints_in_group
            else "concept-anchor" if canonical_id == concept
            else "largest-source"
        )
        if explicit_canonical and explicit_canonical[0] != canonical_id:
            rule = "explicit-canonical"

        group_reviews = group_block_reasons[root]
        if group_reviews:
            status = "review"
        elif len(members) > 1:
            status = "merged"
        else:
            status = "single"
        publishable = status in ("single", "merged")
        blocked = not publishable
        if blocked:
            blocked_ids.update(member_ids)

        variants: list[dict] = []
        for duplicate in members[1:]:
            path = _bfs_edge(adjacency, canonical_id, duplicate["templateId"])
            if path:
                best = min(path, key=lambda p: (p.distance, p.key))
                reason = _pair_reason(best)
                via = [p.key for p in path]
                distance = best.distance
                label = best.label
            else:
                reason = "grouped"
                via = []
                distance = None
                label = ""
            variant = {
                "id": duplicate["templateId"],
                "duplicateOf": canonical_id,
                "groupId": canonical_id,
                "conceptId": concept,
                "reason": reason,
                "distance": distance,
                "label": label,
                "via": via,
                "published": publishable,
            }
            variants.append(variant)
            duplicates.append(variant)
        if publishable:
            canonical_rows.append(canonical)

        groups.append(
            {
                "groupId": canonical_id,
                "conceptId": concept,
                "canonicalId": canonical_id,
                "memberIds": member_ids,
                "status": status,
                "publishable": publishable,
                "canonicalSelection": {
                    "rule": rule,
                    "explicit": bool(explicit_canonical or hints_in_group),
                },
                "reviewPairs": sorted(set(group_reviews)),
                "variants": variants,
            }
        )

    # Keep the public index order independent of dict/set iteration.
    canonical_rows.sort(key=lambda r: (r["templateId"]))
    duplicates.sort(key=lambda d: (d["groupId"], d["id"]))
    unresolved.sort(key=lambda p: (p["a"], p["b"]))
    resolved_pairs.sort(key=lambda p: (p["a"], p["b"]))
    groups.sort(key=lambda g: g["canonicalId"])
    decisions_applied.sort(key=lambda d: pair_key(d["a"], d["b"]))

    return DedupeResult(
        canonical=canonical_rows,
        duplicates=duplicates,
        review_pairs=unresolved,
        resolved_pairs=resolved_pairs,
        groups=groups,
        decisions_applied=decisions_applied,
        conflicts=conflicts,
        unmatched_decisions=unmatched_decisions,
        blocked_ids=blocked_ids,
    )


def deduplicate(
    rows: list[dict],
    cfg: dict,
    decisions: dict | list | None = None,
) -> tuple[list[dict], list[dict], list[dict], list[dict]]:
    """Backward-compatible tuple wrapper: canonical, duplicates, review, resolved."""
    result = dedupe_rows(rows, cfg, decisions)
    return result.canonical, result.duplicates, result.review_pairs, result.resolved_pairs


def hamming_distance(a: str, b: str) -> int:
    """Hex hash helper kept for callers that store pHashes as strings."""
    return hamming(int(a, 16), int(b, 16))
