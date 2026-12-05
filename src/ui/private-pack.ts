import type { PackMeta } from "../private-pack/store";
import type { MemeTemplate } from "../types";
import { FEATURE_MODEL } from "../vision/features";

/** Template IDs and image references for memes in the personal pack. */
export const PACK_TEMPLATE_PREFIX = "private-";
export const PACK_REF_PREFIX = "private:";
/** Longest display name. Longer names are cut so the result card stays on one line. */
export const PACK_NAME_MAX = 48;
/** Shown until a pack thumbnail is loaded from IndexedDB, so no broken-image icon flashes. */
export const PACK_BLANK_IMAGE = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

export function isPackTemplate(template: Pick<MemeTemplate, "id">): boolean {
  return template.id.startsWith(PACK_TEMPLATE_PREFIX);
}

/** Image reference of a pack meme. The UI resolves it to a blob URL from IndexedDB. */
export function packRef(sha: string): string {
  return `${PACK_REF_PREFIX}${sha}`;
}

export function isPackRef(ref: string): boolean {
  return ref.startsWith(PACK_REF_PREFIX);
}

export function packShaFromRef(ref: string): string {
  return ref.slice(PACK_REF_PREFIX.length);
}

/**
 * "sad-obama.jpg" → "Sad Obama". Separators become spaces and each word starts
 * with a capital letter. Falls back to a numbered name when nothing is left.
 */
export function privateNameFromFile(fileName: string, index = 0): string {
  const base = fileName
    .replace(/\.[^.]+$/, "")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = base
    .split(" ")
    .filter(Boolean)
    .map((word) => word.charAt(0).toLocaleUpperCase() + word.slice(1));
  const name = Array.from(words.join(" ")).slice(0, PACK_NAME_MAX).join("").trim();
  return name || `Миний мем ${index + 1}`;
}

/**
 * A pack meme as a search template. It has one panel with the catalog-equivalent
 * features and is only usable in find mode: the mimic flow needs published
 * reference images, which a personal meme does not have.
 */
export function packTemplateFromMeta(meta: PackMeta, name: string): MemeTemplate {
  if (!meta.features) throw new Error("Хувийн мемд шинжийн мэдээлэл байхгүй байна.");
  const id = `${PACK_TEMPLATE_PREFIX}${meta.sha}`;
  const categories = meta.categories.length ? meta.categories : (["head"] as MemeTemplate["categories"]);
  const checkedAt = new Date(meta.createdAt).toISOString().slice(0, 10);
  return {
    id,
    name,
    aliases: [],
    family: id,
    source: "curated-free",
    sourcePage: "",
    image: {
      preview: packRef(meta.sha),
      thumb: packRef(meta.sha),
      width: meta.width,
      height: meta.height,
      aspect: meta.width / Math.max(1, meta.height),
      sha256: meta.sha,
    },
    attribution: {
      author: "Таны зураг",
      license: "Зөвхөн энэ төхөөрөмж",
      licenseUrl: "",
      sourceUrl: "",
      creditLine: "Таны зураг · зөвхөн энэ төхөөрөмж · нийтлэхгүй",
      checkedAt,
    },
    rightsBasis: "own-work-permission",
    rightsStatus: "cleared",
    categories,
    modes: ["find"],
    panels: [{ box: [0, 0, 1, 1], label: "хувийн зураг", features: meta.features }],
    tags: ["private", ...categories],
    notes: "Энэ зураг зөвхөн таны браузерт боловсруулагдсан. Сервер рүү илгээгдээгүй, нийтийн каталогид орохгүй.",
    featureModel: FEATURE_MODEL,
    referenceQuality: meta.features.quality,
    reviewedBy: "none",
    reviewNotes: "Хэрэглэгчийн өөрийн зураг. Нийтийн каталогийн лиценз, зохиогчийн мэдээлэл хамаарахгүй.",
    manualAdjustments: [],
    sequenceMode: "none",
  };
}
