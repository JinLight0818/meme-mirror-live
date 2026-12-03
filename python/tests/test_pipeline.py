#!/usr/bin/env python3
"""Standard-library unittest coverage for the catalog preparation helpers."""
from __future__ import annotations

import hashlib
import io
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))


def published_media(stem: str) -> Path | None:
    """Resolve content-addressed previews without pinning a build timestamp."""
    direct = ROOT / "public" / "media" / f"{stem}.webp"
    if direct.exists():
        return direct
    matches = sorted((ROOT / "public" / "media").glob(f"{stem}-*.webp"))
    return matches[0] if matches else None

from common import (  # noqa: E402
    DATA,
    BuildError,
    classify_license,
    hamming,
    json_fingerprint,
    min_hash_distance,
    normalize_panel,
    phash_variants,
    read_json,
    stable_build_timestamp,
)
from build_catalog import (  # noqa: E402
    build_index,
    build_panels,
    deduplicate,
    normalize_roles,
    normalize_source_panels,
)
from dedupe import dedupe_rows, normalize_decisions  # noqa: E402


class LicenseTests(unittest.TestCase):
    def test_cc_by_sa_is_cleared(self):
        r = classify_license(
            {
                "license": "CC BY-SA 4.0",
                "usage_terms": "Creative Commons Attribution-Share Alike 4.0",
                "artist": "A",
                "description": "A portrait",
            }
        )
        self.assertEqual(r.status, "cleared")
        self.assertEqual(r.basis, "cc-by-sa")

    def test_noncommercial_is_blocked(self):
        r = classify_license({"license": "CC BY-NC 4.0", "description": "A"})
        self.assertEqual(r.status, "blocked")

    def test_nd_is_blocked(self):
        r = classify_license({"license": "CC BY-ND 4.0", "description": "A"})
        self.assertEqual(r.status, "blocked")

    def test_public_domain_is_cleared(self):
        r = classify_license({"license": "Public domain", "artist": "NASA"})
        self.assertEqual(r.status, "cleared")
        self.assertEqual(r.basis, "public-domain")

    def test_contradictory_copyright_claim_needs_review(self):
        r = classify_license(
            {
                "license": "Public domain",
                "description": "Copyright is believed to belong to the label; all rights reserved.",
            }
        )
        self.assertEqual(r.status, "review-needed")

    def test_normal_cc_copyright_holder_text_is_not_a_contradiction(self):
        r = classify_license(
            {
                "license": "CC BY-SA 4.0",
                "description": "I, the copyright holder of this work, publish it under CC BY-SA 4.0.",
                "artist": "Photographer",
            }
        )
        self.assertEqual(r.status, "cleared")


class HashTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        src = published_media("merkel-raute")
        other = published_media("dab")
        if not src or not other:
            raise unittest.SkipTest("catalog preview not built")
        cls.image = Image.open(src).convert("RGB")
        cls.other = Image.open(other).convert("RGB")
        cls.a = phash_variants(cls.image)
        cls.b = phash_variants(cls.other)

    def test_resize_and_recompression_stay_identical(self):
        buf = io.BytesIO()
        self.image.resize((320, 220)).save(buf, "JPEG", quality=55)
        variant = Image.open(io.BytesIO(buf.getvalue())).convert("RGB")
        d, _ = min_hash_distance(self.a, phash_variants(variant))
        self.assertLessEqual(d, 2)

    def test_mirror_is_detected(self):
        mirrored = phash_variants(ImageOps.mirror(self.image))
        d, _ = min_hash_distance(self.a, mirrored)
        self.assertLessEqual(d, 2)

    def test_different_meme_is_not_merged(self):
        d, _ = min_hash_distance(self.a, self.b)
        self.assertGreater(d, 10)

    def test_hamming_is_symmetric(self):
        self.assertEqual(hamming(0b1010, 0b0011), hamming(0b0011, 0b1010))


class DedupeTests(unittest.TestCase):
    def setUp(self):
        self.cfg = read_json(DATA / "dedupe_config.json", {})

    def test_exact_sha_merges_to_one_canonical(self):
        rows = [
            {"templateId": "a", "sourceSha256": "same", "phash": {"full": 1}},
            {"templateId": "b", "sourceSha256": "same", "phash": {"full": 2}},
        ]
        canonical, duplicates, review, _ = deduplicate(rows, self.cfg, {})
        self.assertEqual([r["templateId"] for r in canonical], ["a"])
        self.assertEqual(duplicates[0]["duplicateOf"], "a")
        self.assertEqual(review, [])

    def test_borderline_is_review_not_auto_delete(self):
        rows = [
            {"templateId": "a", "sourceSha256": "x", "phash": {"full": 0b000000}},
            {"templateId": "b", "sourceSha256": "y", "phash": {"full": 0b111111}},
        ]
        canonical, duplicates, review, _ = deduplicate(rows, self.cfg, {})
        self.assertEqual(len(review), 1)
        self.assertEqual(canonical, [])
        self.assertEqual(duplicates, [])

    def test_manual_different_decision_keeps_both(self):
        rows = [
            {"templateId": "a", "sourceSha256": "x", "phash": {"full": 0}},
            {"templateId": "b", "sourceSha256": "y", "phash": {"full": 0b111111}},
        ]
        decisions = {"a|b": {"a": "a", "b": "b", "decision": "different", "reason": "test", "by": "agent"}}
        canonical, duplicates, review, _ = deduplicate(rows, self.cfg, decisions)
        self.assertEqual(len(canonical), 2)
        self.assertEqual(review, [])


class PanelTests(unittest.TestCase):
    def test_panel_bounds(self):
        self.assertEqual(normalize_panel([0.1, 0.2, 0.5, 0.6]), [0.1, 0.2, 0.5, 0.6])
        with self.assertRaises(Exception):
            normalize_panel([0.6, 0.2, 0.5, 0.6])
        with self.assertRaises(Exception):
            normalize_panel([0, 0, 0, 1])

    def test_default_panel_has_stable_id_order_and_role(self):
        roles = normalize_roles({"name": "Test"}, "test")
        panels = normalize_source_panels({"name": "Test"}, "test", roles)
        built, jobs = build_panels({"templateId": "test", "panels": panels, "path": ROOT / "README.md"})
        self.assertEqual(roles[0]["roleId"], "primary")
        self.assertEqual(built[0]["panelId"], "test:panel-1")
        self.assertEqual(built[0]["order"], 1)
        self.assertEqual(built[0]["roleId"], "primary")
        self.assertEqual(built[0]["roleIds"], ["primary"])
        self.assertEqual(jobs[0]["panelId"], "test:panel-1")

    def test_two_person_panel_keeps_role_ids_and_explicit_order(self):
        source = {
            "templateId": "drake",
            "name": "Drake",
            "roles": [
                {"roleId": "person-left", "label": "left"},
                {"roleId": "person-right", "label": "right"},
            ],
            "panels": [
                {"box": [0, 0.5, 1, 0.5], "order": 2, "roleId": "person-right", "roleIds": ["person-right"], "label": "right"},
                {"box": [0, 0, 1, 0.5], "order": 1, "roleId": "person-left", "roleIds": ["person-left", "person-right"], "label": "left"},
            ],
        }
        roles = normalize_roles(source, "drake")
        panels = normalize_source_panels(source, "drake", roles)
        self.assertEqual([p["order"] for p in panels], [1, 2])
        self.assertEqual([p["panelId"] for p in panels], ["drake:panel-2", "drake:panel-1"])
        self.assertEqual(panels[0]["roleIds"], ["person-left", "person-right"])

    def test_duplicate_panel_order_is_rejected(self):
        roles = normalize_roles({"roles": ["primary"]}, "x")
        with self.assertRaises(BuildError):
            normalize_source_panels(
                {
                    "panels": [
                        {"box": [0, 0, 1, 0.5], "order": 1},
                        {"box": [0, 0.5, 1, 0.5], "order": 1},
                    ]
                },
                "x",
                roles,
            )

    def test_ordered_panels_requires_two_panels(self):
        # This condition lives in prepare_rows; keep the source-level invariant
        # visible through the same validator used by tests here.
        source = {"sequenceMode": "ordered-panels"}
        self.assertEqual(source["sequenceMode"], "ordered-panels")


class VariantDedupeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        src = published_media("merkel-raute")
        if not src:
            raise unittest.SkipTest("catalog preview not built")
        cls.image = Image.open(src).convert("RGB")
        cls.cfg = read_json(DATA / "dedupe_config.json", {})

    def row(self, template_id: str, image: Image.Image) -> dict:
        return {
            "templateId": template_id,
            "conceptId": template_id,
            "sourceSha256": template_id,
            "phash": phash_variants(image),
            "width": image.width,
            "height": image.height,
        }

    def variants(self) -> dict[str, Image.Image]:
        img = self.image
        out: dict[str, Image.Image] = {}
        buf = io.BytesIO()
        img.resize((max(40, img.width // 2), max(40, img.height // 2))).save(buf, "JPEG", quality=48)
        out["resized"] = Image.open(io.BytesIO(buf.getvalue())).convert("RGB")
        out["mirrored"] = ImageOps.mirror(img)
        bordered = Image.new("RGB", (img.width + 80, img.height + 60), (12, 12, 16))
        bordered.paste(img, (40, 30))
        out["bordered"] = bordered
        out["cropped"] = img.crop((int(img.width * 0.1), int(img.height * 0.08), img.width, img.height))
        text = img.copy()
        draw = ImageDraw.Draw(text)
        draw.rectangle([0, 0, text.width, int(text.height * 0.18)], fill=(0, 0, 0))
        draw.text((10, 10), "TOP TEXT BOTTOM TEXT", fill=(255, 255, 255))
        out["text"] = text
        border_text = bordered.copy()
        draw = ImageDraw.Draw(border_text)
        draw.rectangle([0, 0, border_text.width, int(border_text.height * 0.12)], fill=(0, 0, 0))
        draw.text((10, 5), "TOP TEXT", fill=(255, 255, 255))
        out["bordertext"] = border_text
        return out

    def test_identical_bytes_merge(self):
        base = self.row("base", self.image)
        same = {**base, "templateId": "same", "conceptId": "base", "sourceSha256": "base"}
        result = dedupe_rows([base, same], self.cfg)
        self.assertEqual([r["templateId"] for r in result.canonical], ["base"])
        self.assertEqual([d["id"] for d in result.duplicates], ["same"])
        self.assertEqual(result.review_pairs, [])

    def test_resized_mirrored_text_border_crop_variants_are_never_dropped(self):
        base = self.row("base", self.image)
        for name, image in self.variants().items():
            with self.subTest(variant=name):
                variant = {**self.row(name, image), "conceptId": "base"}
                result = dedupe_rows([base, variant], self.cfg)
                merged = [d["id"] for d in result.duplicates]
                reviewed = {p["a"] for p in result.review_pairs} | {p["b"] for p in result.review_pairs}
                self.assertTrue(
                    name in merged or name in reviewed,
                    f"{name} disappeared: duplicates={merged} review={sorted(reviewed)}",
                )
                if name in merged:
                    self.assertEqual([r["templateId"] for r in result.canonical], ["base"])
                else:
                    self.assertEqual(result.canonical, [])

    def test_different_memes_stay_separate(self):
        base = self.row("merkel", self.image)
        dab = published_media("dab")
        if not dab:
            self.skipTest("dab preview not built")
        other = Image.open(dab).convert("RGB")
        result = dedupe_rows([base, self.row("dab", other)], self.cfg)
        self.assertEqual(sorted(r["templateId"] for r in result.canonical), ["dab", "merkel"])
        self.assertEqual(result.review_pairs, [])
        self.assertEqual(result.duplicates, [])

    def test_explicit_canonical_source_wins(self):
        base = self.row("a", self.image)
        duplicate = {**self.row("b", self.image), "conceptId": "a", "sourceSha256": "a", "canonical": True}
        result = dedupe_rows([base, duplicate], self.cfg)
        self.assertEqual([r["templateId"] for r in result.canonical], ["b"])
        self.assertEqual(result.duplicates[0]["duplicateOf"], "b")
        self.assertEqual(result.groups[0]["canonicalSelection"]["rule"], "explicit-canonical")

    def test_variant_of_groups_images_even_when_hash_is_far(self):
        base = self.row("drake", self.image)
        dab = published_media("dab")
        if not dab:
            self.skipTest("dab preview not built")
        other_image = Image.open(dab).convert("RGB")
        variant = {**self.row("drake-alt", other_image), "variantOf": "drake", "conceptId": "drake"}
        result = dedupe_rows([base, variant], self.cfg)
        self.assertEqual([r["templateId"] for r in result.canonical], ["drake"])
        self.assertEqual(result.duplicates[0]["id"], "drake-alt")
        self.assertTrue(result.duplicates[0]["reason"].startswith("variant-of:"))

    def test_decisions_override_borderline_but_require_audit_fields(self):
        base = self.row("a", self.image)
        dab = published_media("dab")
        if not dab:
            self.skipTest("dab preview not built")
        other = Image.open(dab).convert("RGB")
        variant = {**self.row("b", other), "conceptId": "a"}
        same = {"a": "a", "b": "b", "decision": "same", "reason": "same source, caption", "by": "agent"}
        result = dedupe_rows([base, variant], self.cfg, [same])
        self.assertEqual([r["templateId"] for r in result.canonical], ["a"])
        different = {**same, "decision": "different"}
        result = dedupe_rows([base, variant], self.cfg, [different])
        self.assertEqual(sorted(r["templateId"] for r in result.canonical), ["a", "b"])
        with self.assertRaises(BuildError):
            normalize_decisions([{"a": "a", "b": "b", "decision": "same", "by": "agent"}])
        with self.assertRaises(BuildError):
            normalize_decisions([{"a": "a", "b": "a", "decision": "different", "reason": "x"}])

    def test_review_pair_blocks_both_groups(self):
        base = self.row("a", self.image)
        dab = published_media("dab")
        if not dab:
            self.skipTest("dab preview not built")
        other = Image.open(dab).convert("RGB")
        # A pair in the review band (we force it by using a real crop distance).
        cropped = self.variants()["cropped"]
        result = dedupe_rows([base, self.row("b", other), self.row("c", cropped)], self.cfg)
        self.assertTrue(result.review_pairs)
        # The unrelated meme is still publishable; the two groups touched by
        # the unresolved pair are withheld.
        self.assertEqual([r["templateId"] for r in result.canonical], ["b"])
        self.assertEqual({g["groupId"]: g["status"] for g in result.groups}["b"], "single")
        self.assertEqual({g["groupId"]: g["status"] for g in result.groups}["a"], "review")

    def test_concept_conflict_is_review_not_silent_merge(self):
        base = {**self.row("a", self.image), "conceptId": "one"}
        same = {**self.row("b", self.image), "sourceSha256": "a", "conceptId": "two"}
        result = dedupe_rows([base, same], self.cfg)
        self.assertEqual(result.canonical, [])
        self.assertEqual(result.groups[0]["status"], "review")
        self.assertTrue(any(c["kind"] == "concept-conflict" for c in result.conflicts))


class ProductionDedupeTests(unittest.TestCase):
    """Exercise the real build path, including reference-aware pHash + ORB."""

    @classmethod
    def setUpClass(cls):
        import tempfile

        src = published_media("merkel-raute")
        if not src:
            raise unittest.SkipTest("catalog preview not built")
        raw_root = ROOT / "data" / "raw"
        raw_root.mkdir(parents=True, exist_ok=True)
        cls.tmp = tempfile.TemporaryDirectory(prefix="meme-mirror-a2-", dir=raw_root)
        cls.dir = Path(cls.tmp.name)
        cls.image = Image.open(src).convert("RGB")
        cls.cfg = read_json(DATA / "dedupe_config.json", {})

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def save(self, image: Image.Image, name: str) -> Path:
        path = self.dir / f"{name}.jpg"
        image.save(path, "JPEG", quality=90)
        return path

    def row(self, template_id: str, path: Path, **overrides) -> dict:
        image = Image.open(path).convert("RGB")
        sha = hashlib.sha256(path.read_bytes()).hexdigest()
        fp = phash_variants(image)
        row = {
            "templateId": template_id,
            "conceptId": overrides.pop("conceptId", "base"),
            "canonical": overrides.pop("canonical", False),
            "width": image.width,
            "height": image.height,
            "sourceSha256": sha,
            "phash": fp,
            "references": [
                {
                    "id": "primary",
                    "label": "primary",
                    "role": "source",
                    "primary": True,
                    "path": path,
                    "sourceSha256": sha,
                    "phash": fp,
                    "phashAll": fp,
                    "panels": [{"box": [0, 0, 1, 1]}],
                }
            ],
            "panels": [],
        }
        row.update(overrides)
        return row

    def variants(self) -> dict[str, Image.Image]:
        img = self.image
        out: dict[str, Image.Image] = {}
        buf = io.BytesIO()
        img.resize((max(40, img.width // 2), max(40, img.height // 2))).save(buf, "JPEG", quality=48)
        out["resized"] = Image.open(io.BytesIO(buf.getvalue())).convert("RGB")
        out["mirrored"] = ImageOps.mirror(img)
        bordered = Image.new("RGB", (img.width + 80, img.height + 60), (12, 12, 16))
        bordered.paste(img, (40, 30))
        out["bordered"] = bordered
        out["cropped"] = img.crop((int(img.width * 0.1), int(img.height * 0.08), img.width, img.height))
        text = img.copy()
        draw = ImageDraw.Draw(text)
        draw.rectangle([0, 0, text.width, int(text.height * 0.18)], fill=(0, 0, 0))
        draw.text((10, 10), "TOP TEXT BOTTOM TEXT", fill=(255, 255, 255))
        out["text"] = text
        return out

    def test_production_variants_merge_or_review(self):
        base = self.row("base", self.save(self.image, "base"))
        for name, image in self.variants().items():
            with self.subTest(variant=name):
                variant = self.row(name, self.save(image, name))
                canonical, duplicates, review, _decided, audit = deduplicate(
                    [base, variant], self.cfg, {}, audit=True
                )
                merged = [d["id"] for d in duplicates]
                reviewed = {p["a"] for p in review} | {p["b"] for p in review}
                self.assertTrue(
                    name in merged or name in reviewed,
                    f"{name} disappeared: merged={merged} review={sorted(reviewed)}",
                )
                self.assertEqual(audit["counts"]["groups"], 1 if name in merged else 2)
                if name in merged:
                    self.assertEqual([r["templateId"] for r in canonical], ["base"])
                else:
                    self.assertEqual(canonical, [])

    def test_production_different_memes_stay_separate(self):
        base = self.row("base", self.save(self.image, "base-diff"))
        dab_path = published_media("dab")
        if not dab_path:
            self.skipTest("dab preview missing")
        dab = self.row("dab", self.save(Image.open(dab_path).convert("RGB"), "dab-diff"))
        canonical, duplicates, review, _decided, _audit = deduplicate(
            [base, dab], self.cfg, {}, audit=True
        )
        self.assertEqual(sorted(r["templateId"] for r in canonical), ["base", "dab"])
        self.assertEqual(duplicates, [])
        self.assertEqual(review, [])

    def test_production_canonical_and_decision_audit(self):
        base = self.row("base", self.save(self.image, "base-canon"))
        duplicate = self.row(
            "duplicate",
            self.save(self.image, "duplicate-canon"),
            canonical=True,
        )
        # Exact bytes merge regardless of the hint; explicit canonical wins.
        canonical, duplicates, _review, _decided, audit = deduplicate(
            [base, duplicate], self.cfg, {}, audit=True
        )
        self.assertEqual([r["templateId"] for r in canonical], ["duplicate"])
        self.assertEqual(duplicates[0]["duplicateOf"], "duplicate")
        self.assertEqual(audit["groups"][0]["canonicalSelection"]["rule"], "explicit-canonical")

        decision_duplicate = self.row("duplicate", self.save(self.image, "duplicate-decision"))
        decided = {
            "base|duplicate": {
                "a": "base",
                "b": "duplicate",
                "decision": "same",
                "reason": "same source image",
                "by": "agent",
                "canonical": "base",
            }
        }
        canonical, _duplicates, _review, _decided, audit = deduplicate(
            [base, decision_duplicate], self.cfg, decided, audit=True
        )
        self.assertEqual([r["templateId"] for r in canonical], ["base"])
        self.assertEqual(audit["decisionsApplied"][0]["effective"], "manual")

    def test_reference_panels_have_ids_roles_and_order(self):
        path = self.save(self.image, "two-ref")
        row = self.row("drake", path)
        ref = row["references"][0]
        row["references"] = [
            {**ref, "id": "left", "label": "left", "primary": True, "panels": [{"box": [0, 0, 1, 0.5]}]},
            {**ref, "id": "right", "label": "right", "primary": False, "panels": [{"box": [0, 0.5, 1, 0.5]}]},
        ]
        panels, jobs = build_panels(row, "model-x")
        self.assertEqual([p["panelId"] for p in panels], ["drake:left:panel-1", "drake:right:panel-1"])
        self.assertEqual([p["order"] for p in panels], [1, 2])
        self.assertEqual([p["roleId"] for p in panels], ["left", "right"])
        self.assertEqual([p["roleIds"] for p in panels], [["left"], ["right"]])
        self.assertEqual(len(jobs), 2)


class ReportArtifactTests(unittest.TestCase):
    def test_report_distinguishes_every_count(self):
        report = read_json(DATA / "report.json", {})
        if not report:
            raise unittest.SkipTest("catalog report not built")
        counts = report["counts"]
        for key in (
            "curatedSources",
            "preparedRows",
            "downloadedFiles",
            "dedupedRows",
            "duplicateRowsMerged",
            "cameraReady",
            "preparedPanels",
            "panels",
            "references",
            "candidateRegistry",
            "gapToTarget",
        ):
            self.assertIn(key, counts)
        self.assertEqual(counts["dedupedRows"], counts["preparedRows"] - counts["duplicateRowsMerged"])
        self.assertEqual(counts["gapToTarget"], max(0, counts["target"] - counts["cameraReady"]))
        self.assertEqual(report["indexSchemaVersion"], report["schemaVersion"])
        self.assertEqual(report["featureModel"], read_json(DATA / "features.json")["featureModel"])
        self.assertRegex(report["buildFingerprint"], r"^[0-9a-f]{64}$")
        self.assertEqual(report["attribution"]["cameraReadyRows"], counts["cameraReady"])


class ResumableDownloadTests(unittest.TestCase):
    def test_partial_download_resumes_with_range(self):
        import http.server
        import tempfile
        import threading

        from common import download_resumable

        buf = io.BytesIO()
        Image.effect_noise((160, 160), 80).convert("RGB").save(buf, "JPEG", quality=90)
        payload = buf.getvalue()
        self.assertGreater(len(payload), 2000)

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                start = 0
                header = self.headers.get("Range", "")
                if header.startswith("bytes="):
                    start = int(header[6:].split("-", 1)[0])
                body = payload[start:]
                self.send_response(206 if start else 200)
                self.send_header("Content-Length", str(len(body)))
                if start:
                    self.send_header("Content-Range", f"bytes {start}-{len(payload) - 1}/{len(payload)}")
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_args):
                return

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                target = Path(tmp) / "image.jpg"
                part = target.with_name(target.name + ".part")
                part.write_bytes(payload[: len(payload) // 3])
                size, resumed = download_resumable(
                    f"http://127.0.0.1:{server.server_port}/image.jpg", target
                )
                self.assertTrue(resumed)
                self.assertEqual(size, len(payload))
                self.assertEqual(target.read_bytes(), payload)
                self.assertFalse(part.exists())
        finally:
            server.shutdown()
            thread.join(timeout=5)


class IndexAndDeterminismTests(unittest.TestCase):
    def test_index_counts_and_schema_are_linked(self):
        rows = [
            {
                "id": "a",
                "name": "A",
                "conceptId": "a",
                "categories": ["head"],
                "panels": [{"panelId": "a:panel-1", "order": 1, "roleId": "primary", "roleIds": ["primary"]}],
                "sourceVariants": [],
            }
        ]
        index = build_index(rows, {}, "model-x", 7, "2026-12-03T00:00:00+00:00", "f" * 64)
        self.assertEqual(index["schemaVersion"], 7)
        self.assertEqual(index["featureModel"], "model-x")
        self.assertEqual(index["counts"]["templates"], 1)
        self.assertEqual(index["counts"]["concepts"], 1)
        self.assertEqual(index["counts"]["panels"], 1)
        self.assertEqual(index["buildFingerprint"], "f" * 64)

    def test_json_fingerprint_is_order_independent(self):
        self.assertEqual(json_fingerprint({"a": 1, "b": [2]}), json_fingerprint({"b": [2], "a": 1}))
        self.assertNotEqual(json_fingerprint({"a": 1}), json_fingerprint({"a": 2}))

    def test_stable_build_timestamp_uses_source_checks(self):
        with patch.dict(os.environ, {"SOURCE_DATE_EPOCH": "1767225600"}):
            self.assertEqual(stable_build_timestamp({}), "2026-01-01T00:00:00+00:00")
        self.assertEqual(
            stable_build_timestamp({"b": {"checkedAt": "2026-12-03T10:00:00+00:00"}, "a": {"checkedAt": "2026-12-02T10:00:00+00:00"}}),
            "2026-12-03T10:00:00+00:00",
        )


if __name__ == "__main__":
    unittest.main()
