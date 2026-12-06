import type { RawObservation } from "../types";
import type { VisionDelegate } from "./delegate";
import type { ModelGating } from "./model-gating";
import type { WebglTransfers } from "./webgl-transfers";

/** Options shared by the vision worker and the main-thread fallback. */
export interface DetectorOptions {
  /** One-person mode: do not ask MediaPipe for a second face/hand/pose. */
  maxPeople: number;
  /** "auto" probes WebGL; false forces the CPU delegate. */
  useGpu: boolean;
  /** Cached hand landmarks are reused for at most this long. */
  handMaxAgeMs: number;
  engine?: "v1" | "v2";
  modelGating?: ModelGating;
  /** Profiling only. Requires a locally provisioned model asset. */
  holistic?: boolean;
  profileWebgl?: boolean;
}

export interface ResourceEntry {
  name: string;
  initiatorType: string;
  durationMs: number;
  transferSize: number;
  encodedBodySize: number;
}

export interface InitRequest {
  type: "init";
  base: string;
  options: DetectorOptions;
  /**
   * Pack worker: load only the IMAGE-mode still landmarkers, which are created on the
   * first still. The camera VIDEO models are skipped, so a pack worker never shares
   * a frame queue with the camera.
   */
  stillOnly?: boolean;
}

export interface FrameRequest {
  type: "frame";
  id: number;
  sessionId: number;
  frameSeq: number;
  capturedAt: number;
  bitmap: ImageBitmap;
  width: number;
  height: number;
  runHands: boolean;
  /**
   * A still image (demo upload, evaluation) instead of a live camera frame.
   * Stills run in IMAGE mode and never read or write the camera hand cache.
   */
  still?: boolean;
}

export interface ResetRequest {
  type: "reset";
  sessionId: number;
}

export interface CloseRequest {
  type: "close";
}

export type WorkerRequest = InitRequest | FrameRequest | ResetRequest | CloseRequest;

export interface ProgressResponse {
  type: "progress";
  stage: string;
  detail?: string;
  done?: boolean;
}

export interface ReadyResponse {
  type: "ready";
  loadMs: number;
  delegate: VisionDelegate;
  warnings: string[];
  hand: boolean;
  resources: ResourceEntry[];
  offscreenCanvas: boolean;
  pipeline?: "separate" | "holistic";
}

export interface ResultResponse {
  type: "result";
  id: number;
  sessionId: number;
  frameSeq: number;
  capturedAt: number;
  inferenceMs: number;
  timings: ModelTimings;
  /** Epoch-relative performance clock, so window and worker can be compared. */
  receivedAt: number;
  returnedAt: number;
  handsRan: boolean;
  handsAgeMs: number;
  observation: RawObservation;
}

export interface ModelTimings {
  faceMs: number;
  poseMs: number;
  handMs: number;
  faceRan: boolean;
  poseRan: boolean;
  combined?: boolean;
  glTransfers?: WebglTransfers;
}

export const epochNow = (): number => performance.timeOrigin + performance.now();

export interface ErrorResponse {
  type: "error";
  id?: number;
  sessionId?: number;
  stage: string;
  message: string;
  detail?: string;
}

export type WorkerResponse = ProgressResponse | ReadyResponse | ResultResponse | ErrorResponse;
