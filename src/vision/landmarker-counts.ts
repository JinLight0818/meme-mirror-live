/**
 * How many bodies the pose landmarker tracks per frame (B3).
 *
 * Live (VIDEO) frames track one body. The pose model is the expensive part of
 * a frame, and the live two-person scene reads the second person from their
 * face, which the American Gothic panels use (face signals only). Still images
 * keep the full count, because a photo can hold several bodies.
 */
export function poseCount(runningMode: "VIDEO" | "IMAGE", maxPeople: number): number {
  return runningMode === "IMAGE" ? maxPeople : 1;
}
