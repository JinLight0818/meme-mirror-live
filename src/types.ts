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
  /** Row-major MediaPipe facial transformation, when the detector requests it. */
  matrix?: number[];
}

export interface RawHand {
  points: Point3[];
  score: number;
  /**
   * MediaPipe's handedness label for the source frame. It is a detector label,
   * not identity. Optional so old detector/test fixtures keep working.
   */
  handedness?: "Left" | "Right" | string;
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
 * frameSeq starts at 1, capturedAt is a monotonic performance.now() value, and
 * personTrackId is a temporary label (never a biometric identity).
 */
export interface FrameTracking {
  sessionId: number;
  frameSeq: number;
  source: "camera" | "demo";
  personTrackId: string | null;
  /** Same monotonic performance.now() value as Observation.capturedAt. */
  capturedAt?: number;
}

/** Derived, comparable description of one live/sample frame. */
export interface Observation {
  capturedAt: number;
  /** Optional runtime metadata for pose/matcher consumers (A3). */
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
  /**
   * One entry per face in the frame, with only the hands/pose assigned to that
   * face. Absent in old fixtures and means "one person, primary signals".
   */
  people?: PersonObservation[];
  /** Detector handedness labels for hands in this observation, if supplied. */
  handLabels?: string[];
}

/**
 * Session-local person split. `id` is assigned by PersonTracker, never by face
 * shape and never persisted outside the camera session.
 */
export interface PersonObservation {
  id: string;
  faceIndex: number | null;
  handIndices: number[];
  poseIndex: number | null;
  faceBox: FaceBox | null;
  bodyBox: FaceBox | null;
  /** Frame-normalized [0, 1] center used only for short-term tracking. */
  center: { x: number; y: number };
  observation: Observation;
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
  /** Stable panel ID. Old indices fall back to `<templateId>:<panelIndex>`. */
  id?: string;
  /** Stable character/role ID within the template. Old indices mean "a". */
  actor?: string;
  /** 0-based step order for ordered sequences. Old indices use panelIndex. */
  step?: number;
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
  | "imgflip-hotlink"
  | "memegen-hotlink"
  | "blocked";

export type CameraCategory = "head" | "hand_face" | "upper_body" | "full_body";

export interface MemeTemplate {
  id: string;
  name: string;
  aliases: string[];
  /** Historical template IDs. Deep links resolve through these. */
  formerIds?: string[];
  family: string;
  source: "wikimedia-commons" | "curated-free" | "imgflip-candidate" | "memegen-candidate";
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
  /** Number of panels in the published template (A2 index schema 2). */
  panelCount?: number;
  /** Stable role labels emitted by the catalog builder. */
  roles?: { roleId: string; label: string }[];
  /** Stable concept key; old rows fall back to family/id. */
  conceptId?: string;
  /** True for the canonical source in a merged concept group. */
  canonicalSource?: boolean;
  /** Historical/merged source variants; never counted as extra templates. */
  sourceVariants?: {
    id: string;
    duplicateOf?: string;
    groupId?: string;
    conceptId?: string;
    reason?: string;
    evidence?: Record<string, unknown>;
    published?: boolean;
  }[];
  tags: string[];
  notes: string;
  featureModel: string;
  referenceQuality: number;
  reviewedBy: "operator" | "agent" | "none";
  reviewNotes: string;
  manualAdjustments: { signals: string[]; reason: string }[];
  sequenceMode: "none" | "ordered-panels";
  /** Number of visible characters. Old index rows mean one person. */
  personCount?: number;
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
    concepts?: number;
    preparedRows?: number;
    preparedReferences?: number;
    downloadedFiles?: number;
    dedupedRows?: number;
    duplicateRowsMerged?: number;
    reviewBlockedRows?: number;
    preparedPanels?: number;
    templatesWithMultipleRefs?: number;
    candidateRegistry?: number;
    gapToTarget?: number;
    target?: number;
    byCategory: Record<string, number>;
  };
  templates: MemeTemplate[];
}

export interface SignalEvidence {
  key: SignalKey;
  /** Reference value extracted from the template panel, 0..1. */
  reference: number;
  /** Live value after optional mirroring, 0..1. */
  observed: number;
  /** 0..1 closeness, `1 - |observed-reference| / tolerance`. */
  similarity: number;
  /** Absolute difference in signal units. */
  difference: number;
  /** True when the live signal was visible and above the quality floor. */
  reliable: boolean;
  status: "match" | "different" | "missing";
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
  /** Actual reference/live values behind the score, for "why" and advice. */
  evidence: SignalEvidence[];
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
  evidence?: SignalEvidence[];
  /** Two-person role/panel assignment chosen by the scene matcher. */
  sceneAssignments?: { roleId: string; personId: string; panelIndex: number; score: number }[];
  /**
   * Ranking points used by the camera: the score plus any verified bonus. `score`
   * stays the true score that is shown. Unset outside the camera ranking.
   */
  rankScore?: number;
}

/** Short-lived, frame-visible evidence between two people. */
export interface PersonRelation {
  from: string;
  to: string;
  /** Center distance divided by the average visible shoulder width. */
  distance: number;
  /** 0..1, closer than ~3 shoulder widths. */
  proximity: number;
  /** 0..1, head/face turned toward the other person. */
  facing: number;
  /** 0..1, an extended index finger points toward the other person. */
  pointing: number;
  /** 0..1, a hand is near the other person's face/body. */
  handToOther: number;
  /** Human-readable facts that are actually visible in this frame. */
  facts: string[];
  /** Image side of the target relative to the source person. */
  side?: "left" | "right" | "same";
  /** Image side of the source person relative to the target. */
  ownSide?: "left" | "right" | "same";
  /** Aspect-corrected normalized center offset. */
  dx?: number;
  dy?: number;
  /** Apparent size ratio target/source. */
  relativeSize?: number;
  /** Whether a hand landmark exists for pointing estimation. */
  pointingAvailable?: boolean;
  /** Whether a face exists for facing estimation. */
  facingAvailable?: boolean;
}

export interface PersonMatch {
  actor: string;
  personId: string;
  panelIndex: number;
  score: number;
  similarity: number;
  coverage: number;
  quality: number;
  eligible: boolean;
  missingRequired: SignalKey[];
  reason: string;
  mirrored: boolean;
}

export interface PeopleMatch {
  template: MemeTemplate;
  /** Mean role score, 0..100. */
  score: number;
  eligible: boolean;
  roles: PersonMatch[];
  relations: PersonRelation[];
  /** True when the best assignment reverses the people array order. */
  swapped: boolean;
  reason: string;
  advice: string;
}

export type SequencePhase = "idle" | "collecting" | "step" | "complete" | "expired" | "reset";

export interface SequenceStep {
  index: number;
  panelIndex: number;
  panelId: string;
  actor: string;
  label: string;
  score: number;
  passed: boolean;
}

export interface SequenceState {
  templateId: string;
  phase: SequencePhase;
  /** Number of fully accepted steps before this update. */
  completedSteps: number;
  totalSteps: number;
  /** 0-based expected panel, or the last panel once complete. */
  stepIndex: number;
  currentPanelId: string | null;
  currentActor: string;
  score: number;
  completed: boolean;
  reason: string;
  advice: string | null;
  startedAt: number;
  updatedAt: number;
  completedAt: number | null;
  /** Session-local person IDs mapped to stable template actors. */
  actorIds: Record<string, string>;
  /** 0..1 progress of the current continuous hold. */
  holdProgress: number;
  steps: SequenceStep[];
}

export interface CandidateDebug {
  id: string;
  name: string;
  score: number;
  similarity: number;
  coverage: number;
  eligible: boolean;
}
