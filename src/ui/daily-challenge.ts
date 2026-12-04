import type { MemeTemplate, SearchIndex } from "../types";

/**
 * Deterministic daily challenge. Same local day + same catalog version must
 * produce the same task order in every browser. The shared URL carries the
 * challenge id and the catalog version only; the sequence is re-derived from
 * those two values, never trusted from the URL.
 */
export const DAILY_LINK_PARAM = "daily";
export const DAILY_VERSION_PARAM = "cv";
export const DAILY_TASK_COUNT = 3;

export interface DailyChallenge {
  id: string;
  date: string;
  catalogVersion: string;
  templateIds: string[];
}

export type ChallengeStatus = "ok" | "stale" | "invalid" | "empty";

export interface ResolvedChallenge {
  status: ChallengeStatus;
  challenge?: DailyChallenge;
  message: string;
  /** True when the challenge is valid but belongs to another day. */
  old?: boolean;
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

export function hashString(value: string): string {
  let hash = FNV_OFFSET;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(36).padStart(6, "0");
}

export function localDateKey(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function catalogVersion(index: SearchIndex): string {
  const ids = index.templates.map((t) => t.id).sort().join(",");
  return hashString(
    [index.generatedAt, index.featureModel, String(index.counts?.templates ?? index.templates.length), ids].join("|"),
  ).slice(0, 8);
}

/** Tasks are upper-body friendly so a player without visible legs can finish. */
export function dailyPool(index: SearchIndex): MemeTemplate[] {
  const seen = new Set<string>();
  return index.templates
    .filter((t) => t.modes.includes("mimic") && t.panels.length > 0)
    .filter((t) => !t.categories.includes("full_body"))
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .filter((t) => {
      const key = t.family || t.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededOrder<T>(items: T[], seed: number): T[] {
  const out = items.slice();
  const random = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function challengeForDate(
  index: SearchIndex,
  date: string,
  version = catalogVersion(index),
  requested = DAILY_TASK_COUNT,
): DailyChallenge | null {
  const pool = dailyPool(index);
  if (!pool.length) return null;
  const count = Math.max(1, Math.min(requested, pool.length));
  const seed = Number.parseInt(hashString(`${date}|${version}|${pool.map((t) => t.id).join(",")}`), 36);
  const picked = seededOrder(pool, seed).slice(0, count);
  const templateIds = picked.map((t) => t.id);
  return {
    id: `${date}-${hashString(`${date}|${version}|${templateIds.join(",")}`).slice(0, 6)}`,
    date,
    catalogVersion: version,
    templateIds,
  };
}

export function todayChallenge(index: SearchIndex, date = new Date()): DailyChallenge | null {
  return challengeForDate(index, localDateKey(date));
}

export function challengeUrl(
  challenge: Pick<DailyChallenge, "id" | "catalogVersion">,
  location: Pick<Location, "href"> = window.location,
): string {
  const url = new URL(location.href);
  url.searchParams.set(DAILY_LINK_PARAM, challenge.id);
  url.searchParams.set(DAILY_VERSION_PARAM, challenge.catalogVersion);
  url.hash = "";
  return url.toString();
}

export function resolveChallenge(
  index: SearchIndex,
  id: string | null,
  version: string | null,
  today = localDateKey(),
): ResolvedChallenge {
  if (!id || !version) {
    return {
      status: "invalid",
      message: "Линкэд сорилын ID эсвэл каталогийн хувилбар дутуу байна.",
    };
  }
  const currentVersion = catalogVersion(index);
  if (version !== currentVersion) {
    return {
      status: "stale",
      message:
        `Энэ линк каталогийн өөр хувилбарт (${version}) зориулагдсан. ` +
        `Одоогийн хувилбар ${currentVersion}. Сорилын дараалал өөрчлөгдсөн тул ` +
        "хуучин линкээр ижил даалгавар гарахгүй.",
    };
  }
  const match = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]{4,10})$/.exec(id);
  if (!match) {
    return {
      status: "invalid",
      message: "Сорилын ID буруу форматтай байна. Линкийг бүтнээр нь хуулж нээгээрэй.",
    };
  }
  const date = match[1];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00`))) {
    return { status: "invalid", message: "Сорилын огноо танигдсангүй." };
  }
  const expected = challengeForDate(index, date, currentVersion);
  if (!expected) {
    return {
      status: "empty",
      message: "Энэ каталогт өдрийн сорилд ашиглах боломжтой мем байхгүй байна.",
    };
  }
  if (expected.id !== id) {
    return {
      status: "invalid",
      message:
        "Сорилын ID одоогийн каталогийн агуулгатай тохирохгүй байна. " +
        "Хуучин эсвэл өөрчлөгдсөн линк байж болно.",
    };
  }
  const old = date !== today;
  return {
    status: "ok",
    challenge: expected,
    old,
    message: old ? `Энэ нь ${date} өдрийн сорил. Өнөөдрийн сорилыг мөн эхлүүлж болно.` : "",
  };
}

export function challengeTemplates(index: SearchIndex, challenge: DailyChallenge): MemeTemplate[] {
  return challenge.templateIds
    .map((id) => index.templates.find((t) => t.id === id))
    .filter((t): t is MemeTemplate => !!t);
}
