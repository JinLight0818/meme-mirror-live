/**
 * Share of inference frames that should run the hand model, given what the app actually
 * did during a run. Used by worker-e2e.mjs.
 *
 * The app dispatches frame j right after frame j-1 completes. Hands run on frame j when
 *   - (j - 1) % cadence === 0, where the cadence follows the inference interval. The app
 *     adapts that interval from its own inference p95, so the cadence can change mid-run; or
 *   - the cached hands are older than the refresh age (shouldRunHands).
 * The expectation simulates both rules from the sample times. The cadence rule alone is
 * wrong when frames are slow, because the refresh rule then adds hand runs.
 *
 * trace: samples in time order, each { t, inferTotal, handTotal, cadence }. t is the page
 * clock in ms; the rest come from the app's metrics. A camera restart resets the counters, so
 * only samples after the last reset count.
 *
 * Returns null when the trace has no usable frames.
 */

/** DETECTION.handMaxAgeMs × DETECTION.handRefreshFraction in src/config.ts (1200 × 0.6). */
export const HAND_REFRESH_MS = 720;

export function handShareFromTrace(trace, refreshMs = HAND_REFRESH_MS) {
  let samples = [];
  for (const sample of trace) {
    if (samples.length && sample.inferTotal < samples[samples.length - 1].inferTotal) samples = [];
    samples.push(sample);
  }

  // The baseline is the first completed frame, so every later dispatch time is known.
  const base = samples.findIndex((s) => s.inferTotal >= 1);
  if (base < 0 || base >= samples.length - 1) return null;
  const first = samples[base];
  const last = samples[samples.length - 1];
  const frames = last.inferTotal - first.inferTotal;
  if (frames <= 0 || !Number.isFinite(first.t) || !Number.isFinite(last.t)) return null;

  // Frame 1 ran hands about one frame before the baseline, so estimate its time that way.
  const spacing = (last.t - first.t) / frames;
  let lastHandsAt = first.t - spacing;

  let cadenceOnly = 0;
  let modelHands = 0;
  const cadenceFrames = {};
  let k = base;
  for (let j = first.inferTotal + 1; j <= last.inferTotal; j++) {
    // Frame j was dispatched once frame j-1 had completed. The first sample that shows j-1
    // completed gives the dispatch time and the cadence that completion left in effect.
    while (samples[k].inferTotal < j - 1) k++;
    const { cadence, t } = samples[k];
    if (!(cadence >= 1) || !Number.isFinite(t)) return null;

    cadenceOnly += 1 / cadence;
    const runs = t - lastHandsAt > refreshMs || (j - 1) % cadence === 0;
    if (runs) {
      modelHands++;
      lastHandsAt = t;
    }
    cadenceFrames[cadence] = (cadenceFrames[cadence] ?? 0) + 1;
  }

  const actualHands = last.handTotal - first.handTotal;
  return {
    frames,
    actualHands,
    actualShare: actualHands / frames,
    cadenceOnlyShare: cadenceOnly / frames,
    expectedHands: modelHands,
    expectedShare: modelHands / frames,
    cadenceFrames,
  };
}
