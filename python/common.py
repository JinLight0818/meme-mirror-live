"""Shared helpers for the catalog build. Standard library + Pillow + numpy."""
from __future__ import annotations

import hashlib
import html
import io
import json
import math
import re
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

import numpy as np
from PIL import Image, ImageOps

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
