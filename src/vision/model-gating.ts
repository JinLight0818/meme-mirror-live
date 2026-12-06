import type { Point3, RawFace, RawHand, RawObservation, RawPose } from "../types";
import { HandCache } from "./hand-cache";
import type { ModelTimings } from "./vision-protocol";

export type ModelGating = "off" | "visibility" | "alternate";

function inFrame(point: Point3 | undefined): boolean {
  return !!point && (point.visibility ?? 1) >= 0.3 && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
}

/** Experimental scheduling shared by the worker and the main-thread fallback. */
export class GatedVideoModels {
  private frame = 0;
  private poses: RawPose[] = [];
  private readonly handCache = new HandCache<RawHand>();

  reset(): void {
    this.frame = 0;
    this.poses = [];
    this.handCache.clear();
  }

  detect(options: {
    mode: Exclude<ModelGating, "off">;
    capturedAt: number;
    handMaxAgeMs: number;
    face: () => RawFace[];
    pose: () => RawPose[];
    hand?: () => RawHand[] | null;
  }): { observation: RawObservation; handsRan: boolean; handsAgeMs: number; timings: ModelTimings } {
    const frame = this.frame++;
    const faceStarted = performance.now();
    const faces = options.face();
    const faceMs = performance.now() - faceStarted;

    // A periodic pose probe recovers when a face-only feed widens to include shoulders.
    const shouldersVisible = this.poses.some(({ points }) => inFrame(points[11]) && inFrame(points[12]));
    const faceOnly = faces.length > 0 && !shouldersVisible;
    const poseSlot = options.mode !== "alternate" || frame % 2 === 0;
    const poseRan = poseSlot && (!faceOnly || frame % 4 === 0);
    let poseMs = 0;
    if (poseRan) {
      const started = performance.now();
      this.poses = options.pose();
      poseMs = performance.now() - started;
    }

    // When there's no pose, wrist visibility is unknown. Hand detection can
    // still find a hand held next to a close-up face in that case.
    const wristsHidden = this.poses.length > 0 && !this.poses.some(({ points }) => inFrame(points[15]) || inFrame(points[16]));
    if (wristsHidden) this.handCache.clear();
    let handMs = 0;
    let handsRan = false;
    const handSlot = options.mode !== "alternate" || !poseSlot;
    if (handSlot && !wristsHidden && options.hand) {
      const started = performance.now();
      const hands = options.hand();
      handMs = performance.now() - started;
      if (hands) {
        this.handCache.store(hands, options.capturedAt);
        handsRan = true;
      }
    }
    const cached = this.handCache.read(options.capturedAt, options.handMaxAgeMs);
    return {
      observation: { faces, poses: this.poses, hands: cached.hands },
      handsRan,
      handsAgeMs: cached.ageMs,
      timings: { faceMs, poseMs, handMs, faceRan: true, poseRan },
    };
  }
}
