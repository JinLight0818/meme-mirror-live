import { BODY_START, HANDS_START, VECTOR_SIZE, mirrorVector, type FeatureVector } from "./vector";

export { BODY_START, HANDS_START, VECTOR_SIZE, VECTOR_FEATURE_MODEL, deserializeVector } from "./vector";

export interface VectorWeights {
  face: number;
  body: number;
  hands: number;
}

const DEFAULT_WEIGHTS: VectorWeights = { face: 0.5, body: 0.35, hands: 0.15 };
const MISSING_PENALTY = 0.12;
const ENDS = [BODY_START, HANDS_START, VECTOR_SIZE] as const;
const STARTS = [0, BODY_START, HANDS_START] as const;

export interface VectorRow<T> {
  item: T;
  vector: FeatureVector;
}

export interface VectorMatch<T> {
  item: T;
  index: number;
  score: number;
  similarity: number;
  coverage: number;
  mirrored: boolean;
}

export interface VectorIndexOptions<T> {
  weights?: VectorWeights;
  groupKey?: (item: T) => string;
}

interface Score {
  score: number;
  similarity: number;
  coverage: number;
}

const measured = (value: number) => value === value; // NaN is the visibility mask.

export class VectorIndex<T> {
  private readonly values: Float32Array;
  private readonly faceMean = new Float32Array(BODY_START);
  private readonly items: T[];
  private readonly groups: number[][];
  private readonly weights: readonly number[];

  constructor(rows: readonly VectorRow<T>[], options: VectorIndexOptions<T> = {}) {
    const weights = options.weights ?? DEFAULT_WEIGHTS;
    this.weights = [weights.face, weights.body, weights.hands].map((weight, group) =>
      weight / (ENDS[group] - STARTS[group]));
    this.items = rows.map(({ item }) => item);
    this.values = new Float32Array(rows.length * VECTOR_SIZE * 2);
    const counts = new Uint32Array(BODY_START);

    // A reflection-invariant mean keeps the ranking independent of which
    // orientation happens to be more frequent in the catalog.
    for (const [index, { vector }] of rows.entries()) {
      const mirrored = mirrorVector(vector);
      const offset = index * VECTOR_SIZE * 2;
      this.values.set(vector, offset);
      this.values.set(mirrored, offset + VECTOR_SIZE);
      for (const part of [vector, mirrored]) {
        for (let i = 0; i < BODY_START; i++) {
          const value = part[i];
          if (!measured(value)) continue;
          this.faceMean[i] += value;
          counts[i]++;
        }
      }
    }
    for (let i = 0; i < BODY_START; i++) {
      if (counts[i]) this.faceMean[i] /= counts[i];
    }
    for (let offset = 0; offset < this.values.length; offset += VECTOR_SIZE) {
      this.normalizeFace(this.values, offset);
    }

    const groupKey = options.groupKey;
    if (groupKey) {
      const groups = new Map<string, number[]>();
      this.items.forEach((item, index) => {
        const key = groupKey(item);
        const group = groups.get(key);
        if (group) group.push(index);
        else groups.set(key, [index]);
      });
      this.groups = Array.from(groups.values());
    } else {
      this.groups = this.items.map((_, index) => [index]);
    }
  }

  search(query: FeatureVector, limit = 3): VectorMatch<T>[] {
    if (limit <= 0) return [];
    const normalized = this.normalizeQuery(query);
    const results: VectorMatch<T>[] = [];
    const direct: Score = { score: -1, similarity: 0, coverage: 0 };
    const reflected: Score = { ...direct };
    for (const group of this.groups) {
      let best: VectorMatch<T> | undefined;
      for (const index of group) {
        const offsets = index * VECTOR_SIZE * 2;
        this.scoreVariant(normalized, offsets, direct);
        this.scoreVariant(normalized, offsets + VECTOR_SIZE, reflected);
        const mirrored = reflected.score > direct.score;
        const result = mirrored ? reflected : direct;
        const minimum = best?.score ?? (results.length === limit ? results[limit - 1].score : -1);
        if (result.score < 0 || result.score <= minimum) continue;
        best = { ...result, item: this.items[index], index, mirrored };
      }
      if (!best) continue;
      const slot = results.findIndex((existing) => existing.score < best.score);
      if (slot < 0) results.push(best);
      else results.splice(slot, 0, best);
      if (results.length > limit) results.pop();
    }
    return results;
  }

  score(query: FeatureVector, index: number): VectorMatch<T> | null {
    if (!Number.isInteger(index) || index < 0 || index >= this.items.length) return null;
    const normalized = this.normalizeQuery(query);
    const offset = index * VECTOR_SIZE * 2;
    const direct: Score = { score: -1, similarity: 0, coverage: 0 };
    const reflected: Score = { ...direct };
    this.scoreVariant(normalized, offset, direct);
    this.scoreVariant(normalized, offset + VECTOR_SIZE, reflected);
    const mirrored = reflected.score > direct.score;
    const result = mirrored ? reflected : direct;
    return result.score < 0 ? null : { ...result, item: this.items[index], index, mirrored };
  }

  private normalizeFace(values: FeatureVector, offset: number): void {
    let sumSquared = 0;
    for (let i = 0; i < BODY_START; i++) {
      const value = values[offset + i];
      if (!measured(value)) continue;
      const centered = value - this.faceMean[i];
      values[offset + i] = centered;
      sumSquared += centered * centered;
    }
    if (sumSquared < 1e-12) return;
    const scale = 1 / Math.sqrt(sumSquared);
    for (let i = 0; i < BODY_START; i++) values[offset + i] *= scale;
  }

  private normalizeQuery(query: FeatureVector): FeatureVector {
    const normalized = query.slice();
    this.normalizeFace(normalized, 0);
    return normalized;
  }

  private scoreVariant(query: FeatureVector, offset: number, out: Score): void {
    let weightedSimilarity = 0;
    let visible = 0;
    let missing = 0;
    const values = this.values;
    for (let group = 0; group < STARTS.length; group++) {
      const weight = this.weights[group];
      if (weight <= 0) continue;
      let shared = 0;
      let absent = 0;
      let dot = 0;
      let qNorm2 = 0;
      let rNorm2 = 0;
      for (let i = STARTS[group]; i < ENDS[group]; i++) {
        const r = values[offset + i];
        if (!measured(r)) continue;
        const q = query[i];
        if (!measured(q)) {
          absent++;
          continue;
        }
        shared++;
        dot += q * r;
        qNorm2 += q * q;
        rNorm2 += r * r;
      }
      missing += absent * weight;
      if (shared === 0) continue;
      let similarity: number;
      if (group === 0) {
        const denom = Math.sqrt(qNorm2 * rNorm2);
        similarity = denom > 1e-9 ? Math.max(0, Math.min(1, 0.5 + 0.5 * dot / denom)) : 0.5;
      } else {
        // Positions, curls and unit direction components use a scale-sensitive
        // distance. The dot product gives squared distance on the shared mask.
        const distance = Math.sqrt(Math.max(0, qNorm2 + rNorm2 - 2 * dot) / shared);
        similarity = Math.exp(-2 * distance);
      }
      const sharedWeight = shared * weight;
      weightedSimilarity += sharedWeight * similarity;
      visible += sharedWeight;
    }
    if (visible <= 0) {
      out.score = -1;
      return;
    }
    out.similarity = weightedSimilarity / visible;
    out.coverage = visible / (visible + missing);
    out.score = 100 * Math.max(0, out.similarity - MISSING_PENALTY * (1 - out.coverage));
  }
}
