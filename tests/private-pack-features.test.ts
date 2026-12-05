import { describe, expect, it } from "vitest";
import {
  PACK_COVERAGE_MIN,
  PACK_SIMILARITY_MIN,
  buildPackPanel,
  deriveCatalogFeatures,
  inferPackCategories,
} from "../src/private-pack/features";
import type { Observation, QualityMap, SignalMap } from "../src/types";

function observation(partial: { signals?: SignalMap; quality?: QualityMap } & Partial<Observation>): Observation {
  return {
    capturedAt: 0,
    aspect: 1,
    faceCount: 1,
    facePresent: true,
    faceQuality: 0.9,
    faceBox: null,
    bodyVisible: false,
    handsInFrame: 0,
    signals: {},
    quality: {},
    raw: { faces: [], hands: [], poses: [] },
    notes: [],
    ...partial,
  } as Observation;
}

describe("catalog-equivalent panel features", () => {
  it("keeps face signals with quality >= 0.28 and requires the two strongest characteristic ones", () => {
    const o = observation({
      signals: { smile: 0.8, mouthOpen: 0.6, eyeOpen: 0.4, browRaise: 0.1 },
      quality: { smile: 0.9, mouthOpen: 0.5, eyeOpen: 0.5, browRaise: 0.2 },
    });
    const result = deriveCatalogFeatures(o, ["head"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.features.signals).sort()).toEqual(["eyeOpen", "mouthOpen", "smile"]);
    // eyeOpen (0.4) is below its characteristic threshold, so only smile and mouthOpen can be required.
    expect(result.features.required).toEqual(["smile", "mouthOpen"]);
    expect(result.features.coverageMin).toBe(PACK_COVERAGE_MIN);
    expect(result.features.similarityMin).toBe(PACK_SIMILARITY_MIN);
    expect(result.features.weights.smile).toBe(1.2);
    expect(result.features.quality).toBe(0.9);
  });

  it("applies the hand thresholds: zone signals from 0.28, other hand signals from 0.42", () => {
    const o = observation({
      signals: { smile: 0.8, eyeOpen: 0.5, handCheek: 0.3, pointing: 0.3, palmOpen: 0.5 },
      quality: { smile: 0.9, eyeOpen: 0.5, handCheek: 0.3, pointing: 0.3, palmOpen: 0.3 },
    });
    const result = deriveCatalogFeatures(o, ["head", "hand_face"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // pointing (0.3) is below the 0.42 threshold for the other hand signals; palmOpen (0.5) passes it.
    expect(Object.keys(result.features.signals).sort()).toEqual(["eyeOpen", "handCheek", "palmOpen", "smile"]);
  });

  it("keeps pose signals only for body framings, and leg signals only for full_body", () => {
    const o = observation({
      signals: { smile: 0.8, eyeOpen: 0.6, armRaise: 0.7, legVisible: 0.9 },
      quality: { smile: 0.9, eyeOpen: 0.6, armRaise: 0.8, legVisible: 0.9 },
    });
    const head = deriveCatalogFeatures(o, ["head"]);
    expect(head.ok).toBe(false);
    const upper = deriveCatalogFeatures(o, ["upper_body"]);
    expect(upper.ok && Object.keys(upper.features.signals)).toContain("armRaise");
    expect(upper.ok && Object.keys(upper.features.signals)).not.toContain("legVisible");
    const full = deriveCatalogFeatures(o, ["full_body"]);
    expect(full.ok && Object.keys(full.features.signals)).toContain("legVisible");
  });

  it("rejects a panel with fewer than three visible signals", () => {
    const o = observation({ signals: { smile: 0.8, eyeOpen: 0.6 }, quality: { smile: 0.9, eyeOpen: 0.6 } });
    expect(deriveCatalogFeatures(o, ["head"])).toEqual({ ok: false, reason: "too-few-visible-signals" });
  });

  it("rejects hand_face without a hand signal and full_body without legs", () => {
    const o = observation({
      signals: { smile: 0.8, eyeOpen: 0.6, browRaise: 0.5 },
      quality: { smile: 0.9, eyeOpen: 0.6, browRaise: 0.5 },
    });
    expect(deriveCatalogFeatures(o, ["head", "hand_face"])).toEqual({ ok: false, reason: "hand-face-without-hand-signal" });
    expect(deriveCatalogFeatures(o, ["full_body"])).toEqual({ ok: false, reason: "full-body-without-legs" });
  });

  it("falls back to a simpler framing before rejecting a photo", () => {
    const o = observation({
      facePresent: true,
      handsInFrame: 1,
      signals: { smile: 0.8, eyeOpen: 0.6, browRaise: 0.5 },
      quality: { smile: 0.9, eyeOpen: 0.6, browRaise: 0.5 },
    });
    expect(inferPackCategories(o)).toEqual(["head", "hand_face"]);
    const built = buildPackPanel(o);
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.categories).toEqual(["head"]);
  });

  it("orders equal required scores by key name, descending, as the Python builder does", () => {
    const o = observation({
      signals: { smile: 0.5, mouthOpen: 0.6, eyeOpen: 0.6 },
      quality: { smile: 0.9, mouthOpen: 0.9, eyeOpen: 0.9 },
    });
    const result = deriveCatalogFeatures(o, ["head"]);
    expect(result.ok && result.features.required).toEqual(["smile", "mouthOpen"]);
  });

  it("infers framing from the observation", () => {
    expect(inferPackCategories(observation({ signals: { fullBody: 0.5 } }))).toEqual(["full_body"]);
    expect(inferPackCategories(observation({ handsInFrame: 1 }))).toEqual(["head", "hand_face"]);
    expect(inferPackCategories(observation({ facePresent: false, bodyVisible: true }))).toEqual(["upper_body"]);
    expect(inferPackCategories(observation({ facePresent: false, bodyVisible: false }))).toEqual(["head"]);
  });
});
