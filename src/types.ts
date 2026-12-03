/** Shared types for catalog, vision observations and matching. */

export interface Point3 {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface RawFace {
  points: Point3[];
  blendshapes: Record<string, number>;
}

export interface RawHand {
  points: Point3[];
  score: number;
}

export interface RawPose {
  points: Point3[];
}

/** Everything the detector produced for one frame. */
export interface RawObservation {
  faces: RawFace[];
  hands: RawHand[];
  poses: RawPose[];
}

export type SignalKey =
  | "smile"
  | "mouthOpen"
  | "browRaise"
  | "eyeOpen"
  | "pucker"
  | "frown"
  | "headTilt"
  | "handCheek"
  | "handMouth"
  | "handChin"
  | "handEar"
  | "handForehead"
  | "handNose"
  | "pointing"
  | "palmOpen"
  | "handRaised"
  | "handsBothRaised"
  | "handsTogether"
  | "armExtendedSide"
  | "handAcrossChest"
  | "handToHead"
  | "kneeBend"
  | "handsOnKnees"
  | "armRaise"
  | "lean"
  | "shoulderTilt"
  | "torsoAngle"
  | "handsOnHips"
  | "legVisible"
  | "fullBody";

export type SignalMap = Partial<Record<SignalKey, number>>;
export type QualityMap = Partial<Record<SignalKey, number>>;

export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Session-local frame metadata. sessionId changes on camera start/stop/switch,
 * frameSeq starts at 1, capturedAt is monotonic performance.now(), and
 * personTrackId is a temporary label (never a biometric identity).
 */
export interface FrameTracking {
  sessionId: number;
  frameSeq: number;
  source: "camera" | "demo";
  personTrackId: string | null;
}

/** Derived, comparable description of one live/sample frame. */
export interface Observation {
  capturedAt: number;
  /** Optional runtime metadata for pose/matcher consumers. */
  tracking?: FrameTracking;
  aspect: number;
  faceCount: number;
  facePresent: boolean;
  faceQuality: number;
  faceBox: FaceBox | null;
  bodyVisible: boolean;
  handsInFrame: number;
  signals: SignalMap;
  quality: QualityMap;
  raw: RawObservation;
  /** Convenience for the demo line; never used for identity. */
  notes: string[];
}

export interface TemplateSignalSet {
  signals: SignalMap;
  weights: SignalMap;
  required: SignalKey[];
  coverageMin: number;
  similarityMin: number;
  quality: number;
}

export interface TemplatePanel {
  /** Normalized crop box [x, y, w, h] of the source image. */
  box: [number, number, number, number];
  label: string;
  features: TemplateSignalSet;
  /** Which publishable source image this panel belongs to. */
  referenceId?: string;
  referenceIndex?: number;
  featureKey?: string;
  sourceSha256?: string;
  jobFingerprint?: string;
  featureSha256?: string;
}

export interface TemplateReference {
  id: string;
  label: string;
  role: string;
  file?: string;
  sourceSha256?: string;
  image: {
    preview: string;
    thumb: string;
    width: number;
    height: number;
    aspect: number;
    sha256: string;
  };
  attribution: Attribution;
  /** Indices into the template's flat panels array. */
  panels: number[];
  mergedFrom?: string;
}

export interface Attribution {
  author: string;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  creditLine: string;
  checkedAt: string;
}

export type RightsBasis =
  | "public-domain"
  | "cc0"
  | "cc-by"
  | "cc-by-sa"
  | "own-work-permission"
  | "blocked";

export type CameraCategory = "head" | "hand_face" | "upper_body" | "full_body";

export interface MemeTemplate {
  id: string;
  name: string;
  aliases: string[];
  /** Historical template IDs. Deep links resolve through these. */
  formerIds?: string[];
  family: string;
  source: "wikimedia-commons" | "curated-free" | "imgflip-candidate";
  sourcePage: string;
  image: {
    preview: string;
    thumb: string;
    width: number;
    height: number;
    aspect: number;
    sha256: string;
  };
  attribution: Attribution;
  rightsBasis: RightsBasis;
  rightsStatus: "cleared" | "review-needed" | "blocked";
  categories: CameraCategory[];
  modes: ("find" | "mimic")[];
  panels: TemplatePanel[];
  /** One template may publish several panels/references but counts once. */
  references?: TemplateReference[];
  tags: string[];
  notes: string;
  featureModel: string;
  referenceQuality: number;
  reviewedBy: "operator" | "agent" | "none";
  reviewNotes: string;
  manualAdjustments: { signals: string[]; reason: string }[];
  sequenceMode: "none" | "ordered-panels";
}

export interface SearchIndex {
  schemaVersion: number;
  featureModel: string;
  generatedAt: string;
  contentSha256?: string;
  weightsVersion: string;
  counts: {
    templates: number;
    cameraReady: number;
    panels: number;
    references?: number;
    verifiedMemeCount?: number;
    poseOnlyReady?: number;
    byCategory: Record<string, number>;
  };
  templates: MemeTemplate[];
}

export interface ScoredPanel {
  panelIndex: number;
  score: number;
  similarity: number;
  coverage: number;
  quality: number;
  missingRequired: SignalKey[];
  topSignals: { key: SignalKey; contribution: number; similarity: number }[];
  mirrored: boolean;
}

export interface ScoredTemplate {
  template: MemeTemplate;
  best: ScoredPanel;
  panels: ScoredPanel[];
  /** True when the score passes the catalog's display gate. */
  eligible: boolean;
}

export interface SearchResult {
  template: MemeTemplate;
  panelIndex: number;
  score: number;
  similarity: number;
  coverage: number;
  quality: number;
  missingRequired: SignalKey[];
  topSignals: { key: SignalKey; contribution: number; similarity: number }[];
  mirrored: boolean;
  reason: string;
}

export interface CandidateDebug {
  id: string;
  name: string;
  score: number;
  similarity: number;
  coverage: number;
  eligible: boolean;
}
