"""Shared helpers for the catalog build. Standard library + Pillow + numpy."""
from __future__ import annotations

import hashlib
import html
import io
import json
import math
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

import numpy as np
from PIL import Image, ImageOps

# Bump whenever the published index shape or the reference-feature contract
# changes. The web runtime refuses to load an index with another version.
INDEX_SCHEMA_VERSION = 2
# Local geometry is only consulted for close perceptual-hash candidates. A
# random 64-bit pHash pair sits around 32 bits, so keeping this near the manual
# review band avoids running ORB on unrelated catalog rows.
LOCAL_VERIFY_MAX = 22

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
RAW = DATA / "raw"
PUBLIC = ROOT / "public"
MEDIA = PUBLIC / "media"
SAMPLES = PUBLIC / "samples"
SIGNALS_JSON = ROOT / "src" / "signals.json"
TARGET_TEMPLATES = 1000
UA = "meme-mirror-live/0.2 (catalog build; contact: munkhjin067@gmail.com)"
TODAY = datetime.now(timezone.utc).strftime("%Y-%m-%d")


class BuildError(RuntimeError):
    pass


def read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def canonical_json(value: Any) -> str:
    """Stable JSON bytes for checksums: sorted keys, compact separators."""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sha256_json(value: Any) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def panel_fingerprint(source_sha256: str, box: Iterable[float], feature_model: str) -> str:
    """Identify one source crop + feature model. Used by the browser cache.

    Box values are fixed-precision strings so Python and Node produce identical
    JSON bytes (``0.0`` in Python vs ``0`` in JavaScript would otherwise differ).
    """
    return sha256_json(
        {
            "sourceSha256": source_sha256,
            "box": [f"{float(x):.5f}" for x in box],
            "featureModel": feature_model,
        }
    )


def exif_orientation(path: Path) -> int:
    try:
        with Image.open(path) as im:
            return int(im.getexif().get(274, 1) or 1)
    except Exception:
        return 1


def oriented_size(path: Path) -> tuple[int, int]:
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im)
        return im.width, im.height


def strip_html(value: str | None) -> str:
    if not value:
        return ""
    value = re.sub(r"<[^>]+>", " ", value)
    value = html.unescape(value)
    return re.sub(r"\s+", " ", value).strip()


def esc(value: Any) -> str:
    return html.escape(str(value or ""), quote=True)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def load_signal_defs() -> dict[str, dict]:
    return read_json(SIGNALS_JSON, {})


def feature_model_from_source() -> str:
    text = (ROOT / "src" / "vision" / "features.ts").read_text(encoding="utf-8")
    match = re.search(r'FEATURE_MODEL\s*=\s*"([^"]+)"', text)
    if not match:
        raise BuildError("Could not find FEATURE_MODEL in src/vision/features.ts")
    return match.group(1)


def index_schema_from_source() -> int:
    """Read the schema version the web runtime validates against.

    Keeping this in one place means the build cannot silently publish a schema
    the UI will reject.
    """
    text = (ROOT / "src" / "catalog.ts").read_text(encoding="utf-8")
    match = re.search(r"INDEX_SCHEMA_VERSION\s*=\s*(\d+)", text)
    if not match:
        raise BuildError("Could not find INDEX_SCHEMA_VERSION in src/catalog.ts")
    return int(match.group(1))


def stable_build_timestamp(meta: dict[str, dict] | None = None) -> str:
    """Deterministic timestamp derived from the checked source metadata.

    A normal build should produce the same index twice when its inputs did not
    change. `SOURCE_DATE_EPOCH` (the reproducible-builds convention) wins when
    set; otherwise the newest rights-check timestamp is used.
    """
    epoch = os.environ.get("SOURCE_DATE_EPOCH")
    if epoch:
        try:
            return datetime.fromtimestamp(int(epoch), tz=timezone.utc).isoformat(timespec="seconds")
        except (TypeError, ValueError):
            raise BuildError(f"SOURCE_DATE_EPOCH is not a valid epoch: {epoch!r}")
    checked = [
        str(entry.get("checkedAt"))
        for entry in (meta or {}).values()
        if entry.get("checkedAt")
    ]
    if checked:
        return max(checked)
    # No wall clock fallback: unstable output is worse than an obviously old one.
    return "1970-01-01T00:00:00+00:00"


def stable_timestamp_from_iso(value: str | None, fallback: str = "1970-01-01T00:00:00+00:00") -> str:
    if not value:
        return fallback
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return fallback
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat(timespec="seconds")


def json_fingerprint(value: Any) -> str:
    """Stable SHA-256 over canonical JSON. Used to prove which inputs built a catalog."""
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return sha256_bytes(raw)


# ---------------------------------------------------------------------------
# License classification


ALLOWED_PD = re.compile(r"public domain|\bpd\b|cc0|no known copyright", re.I)
ALLOWED_CC = re.compile(r"\bcc[ -]?by(-sa)?[ -]?\d|creative commons attribution", re.I)
NON_COMMERCIAL = re.compile(r"\b(nc|non[- ]?commercial)\b", re.I)
NO_DERIV = re.compile(r"\b(nd|no[- ]?deriv(ative)?s?)\b", re.I)
CONTRADICTION = re.compile(
    r"all rights reserved|believed to belong|fair use|non[- ]free|copyright(ed)? by|©|\(c\)\s*\d{4}",
    re.I,
)


@dataclass
class LicenseCheck:
    status: str  # cleared | review-needed | blocked
    basis: str
    reason: str


def classify_license(meta: dict) -> LicenseCheck:
    lic = strip_html(meta.get("license"))
    usage = strip_html(meta.get("usage_terms"))
    text = f"{lic} {usage}".strip()
    if not text:
        return LicenseCheck("review-needed", "blocked", "Лицензийн мэдээлэл хоосон.")
    desc = strip_html(meta.get("description")) + " " + strip_html(meta.get("artist")) + " " + strip_html(meta.get("credit"))
    if NON_COMMERCIAL.search(text):
        return LicenseCheck("blocked", "blocked", "NC (арилжааны бус) лиценз нь нээлттэй каталогт тохиромжгүй.")
    if NO_DERIV.search(text):
        return LicenseCheck("blocked", "blocked", "ND (өөрчлөлт хориглох) лиценз нь preview бэлтгэхэд тохиромжгүй.")
    if CONTRADICTION.search(desc):
        return LicenseCheck("review-needed", "blocked", "Лицензийн шошго болон эх тайлбар хоорондоо зөрчилтэй.")
    if str(meta.get("copyrighted", "")).lower() == "true" and ALLOWED_PD.search(text):
        return LicenseCheck("review-needed", "blocked", "Public domain гэсэн ч copyrighted=true гэж тэмдэглэгдсэн.")
    if ALLOWED_PD.search(text):
        return LicenseCheck("cleared", "public-domain" if "cc0" not in text.lower() else "cc0", "Public domain / CC0.")
    if ALLOWED_CC.search(text):
        basis = "cc-by-sa" if re.search(r"share[- ]?alike|-sa", text, re.I) else "cc-by"
        return LicenseCheck("cleared", basis, f"CC лиценз: {lic}")
    if "gfdl" in text.lower():
        return LicenseCheck("review-needed", "blocked", "GFDL-only лиценз; attribution нөхцөлийг тусад нь шалгах шаардлагатай.")
    return LicenseCheck("review-needed", "blocked", f"Танигдаагүй лиценз: {lic}")


# ---------------------------------------------------------------------------
# Perceptual hashing


def _dct_matrix(n: int) -> np.ndarray:
    k = np.arange(n)[:, None]
    x = np.arange(n)[None, :]
    d = np.cos(np.pi * (2 * x + 1) * k / (2 * n)) * math.sqrt(2.0 / n)
    d[0, :] = d[0, :] / math.sqrt(2.0)
    return d


_DCT32 = _dct_matrix(32)


def _gray_array(image: Image.Image, size: int = 32) -> np.ndarray:
    img = ImageOps.exif_transpose(image).convert("L").resize((size, size), Image.Resampling.LANCZOS)
    return np.asarray(img, dtype=np.float64)


def _phash_from_gray(gray: np.ndarray) -> int:
    coeff = _DCT32 @ gray @ _DCT32.T
    low = coeff[:8, :8].flatten()
    med = np.median(low[1:])
    bits = 0
    for i, v in enumerate(low):
        if v > med:
            bits |= 1 << i
    return bits


def phash_variants(image: Image.Image) -> dict[str, int]:
    """Full, mirrored, and center-crop hashes. Lower min distance handles borders/text."""
    img = ImageOps.exif_transpose(image).convert("RGB")
    w, h = img.size
    out: dict[str, int] = {}
    out["full"] = _phash_from_gray(_gray_array(img))
    out["mirror"] = _phash_from_gray(_gray_array(ImageOps.mirror(img)))
    for name, frac in (("crop90", 0.90), ("crop75", 0.75), ("crop55", 0.55)):
        cw, ch = max(8, int(w * frac)), max(8, int(h * frac))
        left, top = (w - cw) // 2, (h - ch) // 2
        crop = img.crop((left, top, left + cw, top + ch))
        out[name] = _phash_from_gray(_gray_array(crop))
    return out


def hamming(a: int, b: int) -> int:
    return (a ^ b).bit_count()


def min_hash_distance(a: dict[str, int], b: dict[str, int]) -> tuple[int, str]:
    best = (65, "")
    for ak, av in a.items():
        for bk, bv in b.items():
            d = hamming(av, bv)
            if d < best[0]:
                best = (d, f"{ak}:{bk}")
    return best


def _gray_for_match(path: Path, max_side: int = 640) -> np.ndarray | None:
    try:
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im).convert("L")
            im.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
            return np.asarray(im, dtype=np.uint8)
    except Exception:
        return None


def local_match(path_a: Path, path_b: Path, max_side: int = 640) -> dict:
    """ORB + RANSAC homography evidence for a borderline candidate pair.

    A strong match means the two pixels share many local features in a
    consistent geometric transform. This is what separates "same meme with a
    caption, frame or different aspect ratio" from "two different memes that
    happen to have the same pose". The function degrades to
    ``available: false`` when OpenCV is missing, so the caller can keep the
    previous pHash-only behaviour instead of silently merging.
    """
    try:
        import cv2
    except Exception:
        return {"available": False, "reason": "opencv-unavailable"}
    a = _gray_for_match(path_a, max_side)
    b = _gray_for_match(path_b, max_side)
    if a is None or b is None:
        return {"available": False, "reason": "unreadable-image"}
    try:
        orb = cv2.ORB_create(nfeatures=2000, scaleFactor=1.2, nlevels=8, fastThreshold=10)
        kp_a, des_a = orb.detectAndCompute(a, None)
        kp_b, des_b = orb.detectAndCompute(b, None)
    except Exception as exc:
        return {"available": False, "reason": f"orb-error:{exc}"}
    if des_a is None or des_b is None or len(kp_a) < 12 or len(kp_b) < 12:
        return {
            "available": False,
            "reason": "insufficient-keypoints",
            "keypoints": [len(kp_a or []), len(kp_b or [])],
        }
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
    try:
        pairs = matcher.knnMatch(des_a, des_b, k=2)
    except Exception as exc:
        return {"available": False, "reason": f"match-error:{exc}"}
    good = [m for m, n in pairs if n is not None and m.distance < 0.78 * n.distance]
    out: dict[str, Any] = {
        "available": True,
        "keypoints": [len(kp_a), len(kp_b)],
        "good": len(good),
        "inliers": 0,
        "inlierRatio": 0.0,
        "det": 0.0,
        "inlierArea": 0.0,
        "strong": False,
    }
    if len(good) < 8:
        return out
    src = np.float32([kp_a[m.queryIdx].pt for m in good]).reshape(-1, 2)
    dst = np.float32([kp_b[m.trainIdx].pt for m in good]).reshape(-1, 2)
    try:
        h, mask = cv2.findHomography(src, dst, cv2.RANSAC, 4.0, maxIters=2000, confidence=0.995)
    except Exception as exc:
        out["reason"] = f"homography-error:{exc}"
        return out
    if h is None or mask is None:
        return out
    inliers = int(mask.sum())
    ratio = inliers / max(1, len(good))
    det = float(abs(np.linalg.det(h[:2, :2]))) if np.isfinite(h).all() else 0.0
    pts = src[mask.ravel() == 1]
    area = 0.0
    if len(pts) >= 3:
        hull = cv2.convexHull(pts.reshape(-1, 1, 2))
        area = float(cv2.contourArea(hull)) / max(1.0, a.shape[0] * a.shape[1])
    # A sane same-scene homography shrinks/expands moderately and is supported
    # across a meaningful part of the frame. Degenerate line-like solutions
    # (determinant near zero, tiny inlier hull) are explicitly rejected.
    strong = (
        len(good) >= 30
        and inliers >= 20
        and ratio >= 0.55
        and 0.08 <= det <= 12.0
        and area >= 0.06
    )
    out.update(
        {
            "inliers": inliers,
            "inlierRatio": round(ratio, 4),
            "det": round(det, 4),
            "inlierArea": round(area, 4),
            "strong": strong,
        }
    )
    return out


# ---------------------------------------------------------------------------
# Images


def make_preview(source: Path, out: Path, max_side: int, quality: int = 82) -> tuple[int, int, int]:
    with Image.open(source) as img:
        img = ImageOps.exif_transpose(img)
        if img.mode in ("RGBA", "LA", "P"):
            bg = Image.new("RGB", img.size, (13, 13, 16))
            rgba = img.convert("RGBA")
            bg.paste(rgba, mask=rgba.getchannel("A"))
            img = bg
        else:
            img = img.convert("RGB")
        img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
        out.parent.mkdir(parents=True, exist_ok=True)
        q = quality
        while True:
            img.save(out, "WEBP", quality=q, method=4)
            if out.stat().st_size <= 260_000 or q <= 58:
                break
            q -= 6
        return img.width, img.height, out.stat().st_size


def normalize_panel(box: Iterable[float]) -> list[float]:
    vals = [max(0.0, min(1.0, float(x))) for x in box]
    if len(vals) != 4:
        raise BuildError(f"Panel box must have 4 values: {box}")
    x, y, w, h = vals
    if w <= 0.02 or h <= 0.02 or x + w > 1.001 or y + h > 1.001:
        raise BuildError(f"Invalid panel box: {box}")
    return [round(x, 5), round(y, 5), round(w, 5), round(h, 5)]


def source_references(source: dict) -> list[dict]:
    """Normalize legacy one-file sources and newer multi-reference sources.

    A reference is one publishable source image. A template may have several
    references (left/right Drake panels, a recognisable alternate frame, …) and
    each reference may contain one or more panel boxes. The template ID stays
    the identity; panel/reference additions never create a second counter row.
    """
    raw = source.get("references")
    if raw:
        refs: list[dict] = []
        for i, item in enumerate(raw):
            rid = str(item.get("id") or f"ref{i + 1}")
            if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,31}", rid):
                raise BuildError(f"Invalid reference id {rid!r} in {source.get('templateId')}")
            refs.append(
                {
                    **item,
                    "id": rid,
                    "file": item["file"],
                    "label": item.get("label") or rid,
                    "role": item.get("role") or "reference",
                    "panels": item.get("panels") or [{"box": [0, 0, 1, 1], "label": "бүтэн кадр"}],
                }
            )
        if not any(r.get("primary") for r in refs):
            # Prefer an explicit source frame, otherwise the first reference.
            src = next((r for r in refs if r.get("role") == "source"), refs[0])
            src["primary"] = True
        if sum(1 for r in refs if r.get("primary")) > 1:
            raise BuildError(f"Multiple primary references in {source.get('templateId')}")
        return refs
    return [
        {
            "id": "primary",
            "file": source["file"],
            "label": source.get("label") or "бүтэн кадр",
            "role": "source",
            "primary": True,
            "panels": source.get("panels") or [{"box": [0, 0, 1, 1], "label": "бүтэн кадр"}],
        }
    ]


def reference_meta_key(template_id: str, ref: dict, refs: list[dict] | None = None) -> str:
    if (refs is None and ref.get("id") == "primary") or (refs is not None and len(refs) == 1):
        return template_id
    return f"{template_id}::{ref['id']}"


def reference_slug(template_id: str, ref: dict, refs: list[dict] | None = None) -> str:
    if (refs is None and ref.get("id") == "primary") or (refs is not None and len(refs) == 1):
        return template_id
    return f"{template_id}__{ref['id']}"


# ---------------------------------------------------------------------------
# HTTP


def http_json(url: str, retries: int = 4) -> dict:
    last: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as res:
                return json.load(res)
        except Exception as exc:
            last = exc
            time.sleep(1.5 + attempt * 3)
    raise BuildError(f"HTTP JSON failed: {url}\n{last}")


def http_bytes(url: str, retries: int = 4) -> bytes:
    last: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as res:
                return res.read()
        except Exception as exc:
            last = exc
            time.sleep(2 + attempt * 4)
    raise BuildError(f"Image download failed: {url}\n{last}")


def download_resumable(url: str, target: Path, retries: int = 4) -> tuple[int, bool]:
    """Download to `target` through a `.part` file, resuming with HTTP Range.

    Returns (bytes, resumed). A complete valid image replaces the target
    atomically, so a killed build never leaves a truncated file at the final
    path. Corrupt partial files are discarded instead of being resumed forever.
    """
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_name(target.name + ".part")
    last: Exception | None = None
    for attempt in range(retries):
        existing = part.stat().st_size if part.exists() else 0
        headers = {"User-Agent": UA}
        if existing:
            headers["Range"] = f"bytes={existing}-"
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=120) as res:
                status = getattr(res, "status", 200)
                if existing and status == 206:
                    mode = "ab"
                else:
                    # Server ignored Range or this is a fresh download.
                    existing = 0
                    mode = "wb"
                with part.open(mode) as fh:
                    while True:
                        chunk = res.read(1024 * 256)
                        if not chunk:
                            break
                        fh.write(chunk)
        except urllib.error.HTTPError as exc:
            if exc.code == 416 and part.exists() and part.stat().st_size >= 2000:
                # Our partial file already covers the whole remote object.
                pass
            else:
                last = exc
                time.sleep(2 + attempt * 4)
                continue
        except Exception as exc:
            last = exc
            time.sleep(2 + attempt * 4)
            continue
        if not part.exists() or part.stat().st_size < 2000:
            last = BuildError(f"downloaded file is suspiciously small: {part.stat().st_size if part.exists() else 0} bytes")
            continue
        try:
            with Image.open(part) as im:
                im.verify()
        except Exception as exc:
            last = exc
            part.unlink(missing_ok=True)
            continue
        part.replace(target)
        return target.stat().st_size, bool(existing)
    raise BuildError(f"Image download failed after {retries} attempts: {url}\n{last}")


def commons_api(params: dict) -> dict:
    params = {"format": "json", "formatversion": "2", "maxlag": "5", **params}
    return http_json("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(params))


def imageinfo_for_titles(titles: list[str], width: int = 1600) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for i in range(0, len(titles), 40):
        batch = titles[i : i + 40]
        data = commons_api(
            {
                "action": "query",
                "titles": "|".join(batch),
                "prop": "imageinfo",
                "iiprop": "url|size|mime|sha1|extmetadata",
                "iiurlwidth": str(width),
                "iiextmetadatafilter": "LicenseShortName|LicenseUrl|UsageTerms|Artist|Credit|ImageDescription|DateTimeOriginal|Attribution|AttributionRequired|Copyrighted|Restrictions|License",
            }
        )
        for page in data.get("query", {}).get("pages", []):
            info = (page.get("imageinfo") or [{}])[0]
            meta = info.get("extmetadata", {}) if info else {}
            out[page.get("title", "")] = {
                "title": page.get("title"),
                "pageid": page.get("pageid"),
                "page": info.get("descriptionurl"),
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
        time.sleep(0.3)
    return out
