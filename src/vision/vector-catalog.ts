import { assetUrl } from "../catalog";
import type { MemeTemplate, SearchResult } from "../types";
import { VectorIndex, type VectorMatch } from "./engine-v2/index";
import { deserializeVector, VECTOR_FEATURE_MODEL, type FeatureVector } from "./engine-v2/vector";

interface CatalogVector {
  id: string;
  referenceId?: string;
  vector: FeatureVector;
}

interface VectorTemplate {
  template: MemeTemplate;
  panelIndex: number;
}

export async function loadVectorCatalog(): Promise<CatalogVector[] | null> {
  try {
    const response = await fetch(assetUrl("data/vectors.json"));
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.featureModel !== VECTOR_FEATURE_MODEL || !Array.isArray(data.rows)) return null;
    const rows: CatalogVector[] = [];
    const keys = new Set<string>();
    for (const row of data.rows) {
      if (typeof row?.id !== "string" || !row.id ||
          (row.referenceId !== undefined && typeof row.referenceId !== "string")) return null;
      const vector = deserializeVector(row.vector);
      if (!vector) return null;
      const key = JSON.stringify([row.id, row.referenceId]);
      if (keys.has(key)) return null;
      keys.add(key);
      rows.push({ id: row.id, referenceId: row.referenceId, vector });
    }
    return rows.length ? rows : null;
  } catch {
    return null;
  }
}

/** Joins local vectors to the same templates and licensing metadata used by v1. */
export class CameraVectorCatalog {
  private readonly index: VectorIndex<VectorTemplate>;
  private readonly positions = new Map<string, number[]>();
  readonly size: number;

  constructor(vectors: readonly CatalogVector[], templates: readonly MemeTemplate[]) {
    const byId = new Map(templates.map((template) => [template.id, template]));
    const rows: { item: VectorTemplate; vector: FeatureVector }[] = [];
    for (const { id, referenceId, vector } of vectors) {
      const template = byId.get(id);
      if (!template?.modes.includes("find")) continue;
      const reference = referenceId && template.references?.find((item) => item.id === referenceId);
      const panelIndex = reference ? reference.panels[0] ?? 0 : 0;
      const positions = this.positions.get(id) ?? [];
      positions.push(rows.length);
      this.positions.set(id, positions);
      rows.push({ item: { template, panelIndex }, vector });
    }
    this.index = new VectorIndex(rows, { groupKey: ({ template }) => template.id });
    this.size = this.positions.size;
  }

  search(vector: FeatureVector, limit: number): SearchResult[] {
    return this.index.search(vector, limit).map(toResult);
  }

  score(vector: FeatureVector, id: string): number | null {
    let best: number | null = null;
    for (const position of this.positions.get(id) ?? []) {
      const score = this.index.score(vector, position)?.score;
      if (score !== undefined) best = Math.max(score, best ?? score);
    }
    return best;
  }
}

function toResult(match: VectorMatch<VectorTemplate>): SearchResult {
  return {
    ...match.item,
    score: Math.round(match.score),
    rankScore: match.score,
    similarity: match.similarity,
    coverage: match.coverage,
    quality: match.coverage,
    missingRequired: [],
    topSignals: [],
    mirrored: match.mirrored,
    reason: "",
  };
}
