import { DETECTION } from "../config";

export interface DetectionProfile {
  inputMaxWidth: number;
  intervalMs: number;
  reason: string;
}

/** Hand landmarks are stable enough to reuse for one skipped frame. */
export function handCadence(intervalMs: number): number {
  return intervalMs >= DETECTION.maxIntervalMs * 0.75
    ? DETECTION.maxHandEveryNthFrame
    : DETECTION.handEveryNthFrame;
}

export function shouldRunHands(frameSeq: number, intervalMs: number): boolean {
  const cadence = handCadence(intervalMs);
  return (Math.max(1, frameSeq) - 1) % cadence === 0;
}

export interface DetectionProfileInput {
  viewportWidth: number;
  devicePixelRatio?: number;
  lastInferenceMs?: number;
  currentWidth?: number;
  currentInterval?: number;
}

/**
 * Pick a conservative inference profile for the current viewport and measured
 * cost. The preview remains at native video rate; only the detector input and
 * inference cadence change. This is deliberately deterministic and testable.
 */
export function selectDetectionProfile(input: DetectionProfileInput): DetectionProfile {
  const dpr = input.devicePixelRatio ?? 1;
  const last = input.lastInferenceMs ?? 0;
  const width = input.currentWidth ?? (input.viewportWidth <= 700 ? 480 : DETECTION.inputMaxWidth);
  const interval = input.currentInterval ?? DETECTION.intervalMs;

  if (last > 230) {
    return {
      inputMaxWidth: Math.max(360, Math.min(width, 420)),
      intervalMs: Math.min(DETECTION.maxIntervalMs, interval + 30),
      reason: "slow-inference",
    };
  }
  if (last > 140) {
    return {
      inputMaxWidth: Math.max(420, Math.min(width, 480)),
      intervalMs: Math.min(DETECTION.maxIntervalMs, interval + 20),
      reason: "moderate-inference",
    };
  }
  if (last > 0 && last < 65 && interval > DETECTION.minIntervalMs) {
    return {
      inputMaxWidth: Math.min(640, width + 40),
      intervalMs: Math.max(DETECTION.minIntervalMs, interval - 10),
      reason: "headroom",
    };
  }
  if (input.viewportWidth <= 480 || dpr > 2.5) {
    return {
      inputMaxWidth: Math.min(width, 480),
      intervalMs: Math.max(DETECTION.minIntervalMs, interval),
      reason: "small-screen",
    };
  }
  return {
    inputMaxWidth: Math.min(640, Math.max(480, width)),
    intervalMs: Math.max(DETECTION.minIntervalMs, interval),
    reason: "default",
  };
}
