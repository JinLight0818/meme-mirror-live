#!/usr/bin/env python3
"""Standard-library unittest coverage for the catalog preparation helpers."""
from __future__ import annotations

import io
import sys
import unittest
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))

from common import (  # noqa: E402
    DATA,
    classify_license,
    hamming,
    min_hash_distance,
    normalize_panel,
    phash_variants,
    read_json,
)
from build_catalog import deduplicate  # noqa: E402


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
        src = ROOT / "public" / "media" / "merkel-raute.webp"
        if not src.exists():
            raise unittest.SkipTest("catalog preview not built")
        cls.image = Image.open(src).convert("RGB")
        cls.other = Image.open(ROOT / "public" / "media" / "dab.webp").convert("RGB")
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


if __name__ == "__main__":
    unittest.main()
