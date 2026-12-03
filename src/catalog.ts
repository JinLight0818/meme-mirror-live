import { FEATURE_MODEL } from "./vision/features";
import type { MemeTemplate, SearchIndex } from "./types";

export const INDEX_SCHEMA_VERSION = 2;

export class CatalogError extends Error {
  constructor(
    message: string,
    readonly detail: string,
    readonly url: string,
  ) {
    super(message);
    this.name = "CatalogError";
  }
}

export function assetUrl(path: string, base = import.meta.env.BASE_URL): string {
  if (/^(https?:)?\/\//.test(path) || path.startsWith("data:")) return path;
  return `${base.replace(/\/?$/, "/")}${path.replace(/^\//, "")}`;
}

export function validateIndex(data: unknown, url: string): SearchIndex {
  const fail = (msg: string, detail: string) => {
    throw new CatalogError(msg, detail, url);
  };
  if (!data || typeof data !== "object") fail("Каталогийн индекс уншигдсангүй.", "Хариу нь JSON объект биш.");
  const index = data as SearchIndex;
  if (index.schemaVersion !== INDEX_SCHEMA_VERSION) {
    fail(
      "Каталогийн индексийн хувилбар таарахгүй байна.",
      `Хүлээгдэж байсан schemaVersion=${INDEX_SCHEMA_VERSION}, ирсэн=${String(index.schemaVersion)}. "npm run catalog:build" ажиллуулна уу.`,
    );
  }
  if (index.featureModel !== FEATURE_MODEL) {
    fail(
      "Каталог болон вебийн шинжийн загвар таарахгүй байна.",
      `Индекс: ${String(index.featureModel)}; веб: ${FEATURE_MODEL}. "npm run catalog:features" дараа нь "npm run catalog:build" ажиллуулна уу.`,
    );
  }
  if (!Array.isArray(index.templates)) fail("Каталогийн индекс гэмтсэн.", "templates массив байхгүй.");
  const ids = new Set<string>();
  const formerIds = new Map<string, string>();
  const paths = new Set<string>();
  for (const t of index.templates) {
    if (!t.id || ids.has(t.id)) fail("Каталогт давхардсан ID байна.", `ID: ${t.id || "(хоосон)"}`);
    ids.add(t.id);
    if (!t.image?.preview) fail("Каталогийн мөрөнд preview байхгүй.", `ID: ${t.id}`);
    if (paths.has(t.image.preview)) fail("Хоёр мөр ижил preview ашиглаж байна.", `Preview: ${t.image.preview}`);
    paths.add(t.image.preview);
    if (t.rightsStatus !== "cleared") {
      fail("Нийтлэх эрх нь баталгаажаагүй мөр индексэд орсон байна.", `ID: ${t.id}, төлөв: ${t.rightsStatus}`);
    }
    if (!t.panels?.length) fail("Лавлах шинжгүй мөр байна.", `ID: ${t.id}`);
    if (!t.modes?.length) fail("Ашиглах горимгүй мөр байна.", `ID: ${t.id}`);
    for (const fid of t.formerIds ?? []) {
      if (ids.has(fid) || formerIds.has(fid)) fail("Хуучин ID давхардаж байна.", `ID: ${t.id}, former: ${fid}`);
      formerIds.set(fid, t.id);
    }
    const refs = t.references ?? [];
    const refIds = new Set<string>();
    for (const ref of refs) {
      if (!ref.id || refIds.has(ref.id)) fail("Лавлах ID давхардсан байна.", `ID: ${t.id}, ref: ${ref.id || "(хоосон)"}`);
      refIds.add(ref.id);
      if (!ref.image?.preview) fail("Лавлах preview байхгүй байна.", `ID: ${t.id}, ref: ${ref.id}`);
      if (paths.has(ref.image.preview) && ref.image.preview !== t.image.preview) {
        fail("Лавлах preview давхардсан байна.", `ID: ${t.id}, ref: ${ref.id}`);
      }
      paths.add(ref.image.preview);
    }
    for (const panel of t.panels) {
      if (!panel.features?.signals || !Object.keys(panel.features.signals).length) {
        fail("Лавлах шинж хоосон байна.", `ID: ${t.id}, хэсэг: ${panel.label}`);
      }
      if (panel.referenceId && (!refs.length || !refIds.has(panel.referenceId))) {
        fail("Хэсэг нь байхгүй лавлахыг зааж байна.", `ID: ${t.id}, ref: ${panel.referenceId}`);
      }
    }
  }
  for (const fid of formerIds.keys()) {
    if (ids.has(fid)) fail("Хуучин ID одоогийн ID-тай давхардаж байна.", `former: ${fid}`);
  }
  if (!index.counts || index.counts.templates !== index.templates.length) {
    fail(
      "Индексийн тоо мөрүүдтэйгээ таарахгүй байна.",
      `counts.templates=${String(index.counts?.templates)}, бодит мөр=${index.templates.length}.`,
    );
  }
  return index;
}

export async function loadCatalog(base = import.meta.env.BASE_URL): Promise<SearchIndex> {
  const url = assetUrl("data/index.json", base);
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-cache" });
  } catch (e) {
    throw new CatalogError(
      "Каталогийн индекс татагдсангүй.",
      `Сүлжээний алдаа: ${(e as Error).message}. Файл: ${url}`,
      url,
    );
  }
  if (!response.ok) {
    throw new CatalogError(
      "Каталогийн индекс олдсонгүй.",
      `HTTP ${response.status} ${response.statusText}. Файл: ${url}`,
      url,
    );
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new CatalogError("Каталогийн индекс JSON биш байна.", `Файл: ${url}`, url);
  }
  return validateIndex(data, url);
}

export function resolveTemplateId(index: SearchIndex, id: string): string | undefined {
  const direct = index.templates.find((t) => t.id === id);
  if (direct) return direct.id;
  const historical = index.templates.find((t) => (t.formerIds ?? []).includes(id));
  if (historical) return historical.id;
  return undefined;
}

export function templateById(index: SearchIndex, id: string): MemeTemplate | undefined {
  const resolved = resolveTemplateId(index, id);
  return resolved ? index.templates.find((t) => t.id === resolved) : undefined;
}

export function featuredTemplates(index: SearchIndex, count = 3): MemeTemplate[] {
  const wanted = ["head", "hand_face", "upper_body"] as const;
  const picks: MemeTemplate[] = [];
  for (const category of wanted) {
    const found = index.templates.find(
      (t) =>
        t.categories.includes(category) &&
        t.modes.includes("mimic") &&
        !picks.some((p) => p.family === t.family),
    );
    if (found) picks.push(found);
  }
  for (const t of index.templates) {
    if (picks.length >= count) break;
    if (!picks.some((p) => p.id === t.id) && t.modes.includes("mimic")) picks.push(t);
  }
  return picks.slice(0, count);
}

/** Attribution links are local so a published site does not depend on a remote catalog. */
export function attributionHref(id: string, base = import.meta.env.BASE_URL): string {
  return `${assetUrl("attribution.html", base)}#${encodeURIComponent(id)}`;
}

export interface DemoShot {
  id: string;
  label: string;
  image: string;
  sourceUrl: string;
  license: string;
  author: string;
  note: string;
}

export async function loadDemoShots(base = import.meta.env.BASE_URL): Promise<DemoShot[]> {
  const url = assetUrl("samples/index.json", base);
  try {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) return [];
    const data = (await res.json()) as { shots?: DemoShot[] };
    return Array.isArray(data.shots) ? data.shots : [];
  } catch {
    return [];
  }
}
