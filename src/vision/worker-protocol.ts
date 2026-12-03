import type {
  MemeTemplate,
  Observation,
  SearchIndex,
  SearchResult,
  SignalKey,
} from "../types";

/**
 * Small wire format for the matching worker. Sending full MemeTemplate objects
 * for every frame would clone the catalog on every result; only IDs and the
 * scored fields cross the boundary.
 */
export type MatchObservation = Pick<
  Observation,
  | "capturedAt"
  | "aspect"
  | "faceCount"
  | "facePresent"
  | "faceQuality"
  | "faceBox"
  | "bodyVisible"
  | "handsInFrame"
  | "signals"
  | "quality"
>;

export interface WorkerSignalContribution {
  key: SignalKey;
  contribution: number;
  similarity: number;
}

export interface WorkerCandidate {
  templateId: string;
  panelIndex: number;
  score: number;
  similarity: number;
  coverage: number;
  quality: number;
  missingRequired: SignalKey[];
  topSignals: WorkerSignalContribution[];
  mirrored: boolean;
  reason: string;
}

export interface WorkerInit {
  type: "init";
  index: SearchIndex;
}

export interface WorkerSearch {
  type: "search";
  requestId: number;
  observation: MatchObservation;
  limit: number;
}

export type WorkerRequest = WorkerInit | WorkerSearch;

export interface WorkerReady {
  type: "ready";
  featureModel: string;
  templates: number;
}

export interface WorkerResult {
  type: "result";
  requestId: number;
  candidates: WorkerCandidate[];
}

export interface WorkerFailure {
  type: "error";
  requestId?: number;
  message: string;
}

export type WorkerResponse = WorkerReady | WorkerResult | WorkerFailure;

export function toMatchObservation(observation: Observation): MatchObservation {
  return {
    capturedAt: observation.capturedAt,
    aspect: observation.aspect,
    faceCount: observation.faceCount,
    facePresent: observation.facePresent,
    faceQuality: observation.faceQuality,
    faceBox: observation.faceBox,
    bodyVisible: observation.bodyVisible,
    handsInFrame: observation.handsInFrame,
    signals: observation.signals,
    quality: observation.quality,
  };
}

export function toObservation(match: MatchObservation): Observation {
  return {
    ...match,
    raw: { faces: [], hands: [], poses: [] },
    notes: [],
  };
}

export function compactCandidate(result: SearchResult): WorkerCandidate {
  return {
    templateId: result.template.id,
    panelIndex: result.panelIndex,
    score: result.score,
    similarity: result.similarity,
    coverage: result.coverage,
    quality: result.quality,
    missingRequired: result.missingRequired,
    topSignals: result.topSignals,
    mirrored: result.mirrored,
    reason: result.reason,
  };
}

export function hydrateCandidates(
  index: SearchIndex,
  candidates: WorkerCandidate[],
): SearchResult[] {
  const byId = new Map<string, MemeTemplate>(index.templates.map((t) => [t.id, t]));
  const out: SearchResult[] = [];
  for (const candidate of candidates) {
    const template = byId.get(candidate.templateId);
    if (!template) continue;
    out.push({
      template,
      panelIndex: candidate.panelIndex,
      score: candidate.score,
      similarity: candidate.similarity,
      coverage: candidate.coverage,
      quality: candidate.quality,
      missingRequired: candidate.missingRequired,
      topSignals: candidate.topSignals,
      mirrored: candidate.mirrored,
      reason: candidate.reason,
    });
  }
  return out;
}
