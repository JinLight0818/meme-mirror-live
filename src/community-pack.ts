import { assetUrl } from "./catalog";
import { buildPackPanel } from "./private-pack/features";
import { FEATURE_MODEL } from "./vision/features";
import type { MemeTemplate, QualityMap, SearchIndex, SignalMap } from "./types";

/**
 * Community pack: memes from other sites, shown by hotlink. This site does not host any of
 * their images. public/data/pack.json holds each meme's signals and its image URL, and the
 * browser loads the image from that host when the meme is shown. The sites are listed in
 * COMMUNITY_SITES; a shown meme links back to its own site.
 *
 * The verified catalog is separate: its index, its licence rules and catalog:verify are
 * not changed by anything in this file. Community memes are searched only by the camera,
 * in the same ranking as the verified memes (see docs/blended-ranking.md).
 *
 * Imgflip's terms allow an Imgflip-hosted image to be embedded on another site when the
 * page links back to imgflip.com. memegen.link is hotlinked by owner decision (2026-12-06);
 * its terms were not re-checked for this change.
 *
 * Fail closed: if pack.json or removals.json cannot be read, or removals.json is missing,
 * or pack.json was built for another feature model, no community meme is searched and the
 * verified catalog runs alone.
 */

export const COMMUNITY_PACK_SCHEMA = 1;
export const COMMUNITY_TERMS_URL = "https://imgflip.com/terms";
/** Shown once under a community meme, next to its link back to the site. */
export const COMMUNITY_NOTE = "Зарим мем imgflip.com, memegen.link-ээс ачаалагдана";

interface CommunitySite {
  /** The site a shown meme links back to (MemeTemplate.sourcePage). */
  url: string;
  /** The link text (MemeTemplate.attribution.creditLine). */
  label: string;
  /** Prefix of the pack ids from this site. */
  idPrefix: string;
  /** Image hosts this site's pack items may use. */
  hosts: readonly string[];
  source: MemeTemplate["source"];
  rightsBasis: MemeTemplate["rightsBasis"];
  author: string;
  license: string;
  licenseUrl: string;
  checkedAt: string;
}

/** scripts/build-community-pack.mjs uses the same hosts and prefixes. */
export const COMMUNITY_SITES: readonly CommunitySite[] = [
  {
    url: "https://imgflip.com",
    label: "imgflip.com",
    idPrefix: "imgflip-",
    hosts: ["i.imgflip.com", "imgflip.com"],
    source: "imgflip-candidate",
    rightsBasis: "imgflip-hotlink",
    author: "Imgflip",
    license: "imgflip.com",
    licenseUrl: COMMUNITY_TERMS_URL,
    checkedAt: "2026-12-05",
  },
  {
    url: "https://memegen.link",
    label: "memegen.link",
    idPrefix: "memegen-",
    hosts: ["api.memegen.link"],
    source: "memegen-candidate",
    rightsBasis: "memegen-hotlink",
    author: "not recorded",
    license: "not checked (owner decision, 2026-12-06)",
    licenseUrl: "https://memegen.link",
    checkedAt: "2026-12-06",
  },
];

export const COMMUNITY_TEMPLATE_PREFIXES: readonly string[] = COMMUNITY_SITES.map((site) => site.idPrefix);

/** The site for an image host, or null when the host is not a community host. */
function siteOfHost(hostname: string): CommunitySite | null {
  return COMMUNITY_SITES.find((site) => site.hosts.includes(hostname)) ?? null;
}
/**
 * Hosts a community image URL may use. scripts/build-community-pack.mjs uses the same list.
 * Anything else is dropped, so pack.json cannot point the page at another site.
 */
const ALLOWED_IMAGE_HOSTS: ReadonlySet<string> = new Set(COMMUNITY_SITES.flatMap((site) => site.hosts));

export interface CommunityPackItem {
  id: string;
  name: string;
  source_url: string;
  width: number;
  height: number;
  features: {
    facePresent: boolean;
    bodyVisible: boolean;
    handsInFrame: number;
    signals: SignalMap;
    quality: QualityMap;
  };
}

export interface CommunityPackFile {
  schemaVersion: number;
  featureModel: string;
  items: CommunityPackItem[];
}

export interface CommunityRemovals {
  schemaVersion: number;
  removed: { id: string; date: string; reason: string }[];
}

export type CommunityLoadReason = "ok" | "unavailable" | "invalid" | "removals-unavailable";

export interface CommunityLoad {
  templates: MemeTemplate[];
  reason: CommunityLoadReason;
  /** Items skipped while parsing: bad shape, disallowed host, removed, duplicate id, or no usable features. */
  dropped: number;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function isCommunityTemplate(template: Pick<MemeTemplate, "id">): boolean {
  return COMMUNITY_TEMPLATE_PREFIXES.some((prefix) => template.id.startsWith(prefix));
}

/** True for an https URL on an allowed Imgflip host. */
export function imageUrlAllowed(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && ALLOWED_IMAGE_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function communityTemplate(
  item: CommunityPackItem,
  site: CommunitySite,
  categories: MemeTemplate["categories"],
  features: MemeTemplate["panels"][number]["features"],
): MemeTemplate {
  return {
    id: item.id,
    name: item.name,
    aliases: [],
    family: item.id,
    source: site.source,
    sourcePage: site.url,
    image: {
      preview: item.source_url,
      thumb: item.source_url,
      width: item.width,
      height: item.height,
      aspect: item.width / Math.max(1, item.height),
      sha256: "",
    },
    attribution: {
      author: site.author,
      license: site.license,
      licenseUrl: site.licenseUrl,
      sourceUrl: site.url,
      creditLine: site.label,
      checkedAt: site.checkedAt,
    },
    rightsBasis: site.rightsBasis,
    rightsStatus: "review-needed",
    categories,
    modes: ["find"],
    panels: [{ box: [0, 0, 1, 1], label: site.label, features }],
    tags: [site.label, ...categories],
    notes: "",
    featureModel: FEATURE_MODEL,
    referenceQuality: features.quality,
    reviewedBy: "none",
    reviewNotes: `${site.label} дээр хостлогдсон зураг холбоосоор харагдана. Зургийг энэ сайт хадгалахгүй.`,
    manualAdjustments: [],
    sequenceMode: "none",
  };
}

/**
 * The site a pack item belongs to: its image host must be a community host, and its id must
 * carry that site's prefix, so an item cannot pair one site's id with another site's image.
 */
function siteOfItem(id: string, sourceUrl: unknown): CommunitySite | null {
  if (typeof sourceUrl !== "string") return null;
  let host: string;
  try {
    host = new URL(sourceUrl).hostname;
  } catch {
    return null;
  }
  const site = siteOfHost(host);
  return site && id.startsWith(site.idPrefix) ? site : null;
}

/** One pack item as a search template, or null when its shape or features are unusable. */
function itemTemplate(raw: unknown): MemeTemplate | null {
  if (!isObject(raw) || typeof raw.id !== "string") return null;
  const site = siteOfItem(raw.id, raw.source_url);
  if (!site) return null;
  if (typeof raw.name !== "string" || !raw.name.trim() || !imageUrlAllowed(raw.source_url)) return null;
  if (!isFiniteNumber(raw.width) || !isFiniteNumber(raw.height) || raw.width <= 0 || raw.height <= 0) return null;
  const f = raw.features;
  if (!isObject(f) || typeof f.facePresent !== "boolean" || typeof f.bodyVisible !== "boolean") return null;
  if (!isFiniteNumber(f.handsInFrame) || !isObject(f.signals) || !isObject(f.quality)) return null;
  const item = raw as unknown as CommunityPackItem;
  // The same derivation the personal pack and the catalog rules use. A meme with no usable
  // face or body signal is dropped here, the same way a personal photo is rejected.
  const derived = buildPackPanel({
    facePresent: f.facePresent,
    bodyVisible: f.bodyVisible,
    handsInFrame: f.handsInFrame,
    signals: f.signals as SignalMap,
    quality: f.quality as QualityMap,
  });
  if (!derived.ok) return null;
  return communityTemplate(item, site, derived.categories, derived.features);
}

/**
 * Turns parsed pack.json and removals.json into search templates. Pure: the caller fetches
 * the files. A removed id is never returned, and nothing is returned unless removals.json
 * was read successfully.
 */
export function parseCommunityPack(packData: unknown, removalData: unknown): CommunityLoad {
  if (!isObject(packData) || packData.schemaVersion !== COMMUNITY_PACK_SCHEMA || !Array.isArray(packData.items)) {
    return { templates: [], reason: "invalid", dropped: 0 };
  }
  if (packData.featureModel !== FEATURE_MODEL) {
    return { templates: [], reason: "invalid", dropped: 0 };
  }
  if (!isObject(removalData) || removalData.schemaVersion !== COMMUNITY_PACK_SCHEMA || !Array.isArray(removalData.removed)) {
    return { templates: [], reason: "removals-unavailable", dropped: 0 };
  }
  const removed = new Set<string>();
  for (const entry of removalData.removed) {
    if (isObject(entry) && typeof entry.id === "string") removed.add(entry.id);
  }

  const seen = new Set<string>();
  const templates: MemeTemplate[] = [];
  let dropped = 0;
  for (const raw of packData.items) {
    const id = isObject(raw) && typeof raw.id === "string" ? raw.id : null;
    if (id === null || seen.has(id) || removed.has(id)) {
      dropped++;
      continue;
    }
    seen.add(id);
    const template = itemTemplate(raw);
    if (template) templates.push(template);
    else dropped++;
  }
  return { templates, reason: "ok", dropped };
}

/** Fetches pack.json and removals.json from this site. Never throws: any failure means no community memes. */
export async function loadCommunityPack(fetcher: typeof fetch = fetch): Promise<CommunityLoad> {
  try {
    const [packRes, removalRes] = await Promise.all([fetcher(assetUrl("data/pack.json")), fetcher(assetUrl("data/removals.json"))]);
    if (!packRes.ok) return { templates: [], reason: "unavailable", dropped: 0 };
    if (!removalRes.ok) return { templates: [], reason: "removals-unavailable", dropped: 0 };
    const [packData, removalData] = await Promise.all([packRes.json(), removalRes.json()]);
    return parseCommunityPack(packData, removalData);
  } catch {
    return { templates: [], reason: "unavailable", dropped: 0 };
  }
}

/**
 * The community memes that have not failed to load this session, as a search index with the
 * verified index's other fields. The camera ranks them together with the verified memes (see
 * handleObservation in src/ui/app.ts). The verified index is not changed.
 */
export function communityIndexWith(
  base: SearchIndex,
  community: readonly MemeTemplate[],
  unavailable: ReadonlySet<string>,
): SearchIndex {
  return { ...base, templates: community.filter((t) => !unavailable.has(t.id)) };
}
