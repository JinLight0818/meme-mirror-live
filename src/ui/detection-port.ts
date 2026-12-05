import type { RawObservation } from "../types";
import { VisionDetector, type LoadProgress } from "../vision/detector";
import type { VisionDelegate } from "../vision/delegate";

/**
 * UI-facing detector contract. A5 can replace the legacy adapter with a new
 * runtime by setting `window.__memeMirrorDetectionFactory` before the app
 * boots, or by exporting a different `createDetectionPort()`. The old
 * single-person flow keeps using the same `detect(source, timestamp)` call.
 */
export interface DetectionPort {
  readonly ready: boolean;
  readonly hasHands: boolean;
  readonly supportsDuo: boolean;
  readonly activeDelegate: VisionDelegate;
  readonly warnings: string[];
  load(base: string, report: (progress: LoadProgress) => void): Promise<void>;
  detect(source: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement | ImageBitmap, timestamp?: number): RawObservation;
  close(): void;
}

export class LegacyDetectionAdapter implements DetectionPort {
  private detector = new VisionDetector();

  get ready(): boolean {
    return this.detector.ready;
  }

  get hasHands(): boolean {
    return this.detector.hasHands;
  }

  get supportsDuo(): boolean {
    // Live frames use numFaces=2 and numPoses=1 (B3); the second person is read from the face.
    return true;
  }

  get activeDelegate(): VisionDelegate {
    return this.detector.activeDelegate;
  }

  get warnings(): string[] {
    return this.detector.warnings;
  }

  load(base: string, report: (progress: LoadProgress) => void): Promise<void> {
    return this.detector.load(base, report);
  }

  detect(
    source: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement | ImageBitmap,
    timestamp = performance.now(),
  ): RawObservation {
    return this.detector.detect(source, timestamp);
  }

  close(): void {
    this.detector.close();
  }
}

declare global {
  interface Window {
    /** Optional A5 hook. It must implement DetectionPort. */
    __memeMirrorDetectionFactory?: () => DetectionPort;
  }
}

export function createDetectionPort(): DetectionPort {
  if (typeof window !== "undefined" && typeof window.__memeMirrorDetectionFactory === "function") {
    return window.__memeMirrorDetectionFactory();
  }
  return new LegacyDetectionAdapter();
}
