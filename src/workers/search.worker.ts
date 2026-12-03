import type { SearchIndex } from "../types";
import { searchCatalog } from "../vision/matcher";
import {
  compactCandidate,
  toObservation,
  type WorkerRequest,
  type WorkerResponse,
} from "../vision/worker-protocol";

/**
 * Matching worker. The MediaPipe detector currently runs on the main thread
 * (its GPU delegate owns a WebGL context), while the catalog search, mirror
 * comparison and score normalisation are pure and can leave the paint path.
 */
let index: SearchIndex | null = null;

function respond(message: WorkerResponse, transfer: Transferable[] = []): void {
  (self as unknown as { postMessage: (m: WorkerResponse, t?: Transferable[]) => void }).postMessage(
    message,
    transfer,
  );
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  if (message.type === "init") {
    const loaded = message.index;
    index = loaded;
    respond({ type: "ready", featureModel: loaded.featureModel, templates: loaded.templates.length });
    return;
  }
  if (message.type === "search") {
    const current = index;
    if (!current) {
      respond({ type: "error", requestId: message.requestId, message: "search worker has no index" });
      return;
    }
    try {
      const observation = toObservation(message.observation);
      const results = searchCatalog(current, observation, Math.max(1, Math.min(10, message.limit)));
      respond({
        type: "result",
        requestId: message.requestId,
        candidates: results.map(compactCandidate),
      });
    } catch (error) {
      respond({
        type: "error",
        requestId: message.requestId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
};
