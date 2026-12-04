import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractObservation } from "../src/vision/features";
import { scoreTemplate } from "../src/vision/matcher";
import type {
  MemeTemplate,
  Observation,
  RawObservation,
  SignalKey,
  SignalMap,
  TemplateSignalSet,
} from "../src/types";

/**
 * B4: a strong, reliable gesture that the reference does not have used to be
 * ignored. These tests use real landmarks from one photo (numbers only, see
 * tests/fixtures/real). The reference copies the photo's own signals, so the
 * baseline has no extras and each change below is a known factor of the base.
 */
function realObservation(): Observation {
  const url = new URL("./fixtures/real/shrug.json", import.meta.url);
  const f = JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as {
    imageWidth: number;
    imageHeight: number;
    raw: RawObservation;
  };
  return extractObservation(f.raw, f.imageWidth / f.imageHeight, 0);
}

function withExtras(obs: Observation, extras: [SignalKey, number, number][]): Observation {
  const signals: SignalMap = { ...obs.signals };
  const quality: SignalMap = { ...obs.quality };
  for (const [key, value, q] of extras) {
    signals[key] = value;
    quality[key] = q;
  }
  return { ...obs, signals, quality };
}

/** A reference that copies every numeric signal of the photo except `drop`. */
function referenceFrom(obs: Observation, drop: SignalKey[] = []): SignalMap {
  const out: SignalMap = {};
  for (const [key, value] of Object.entries(obs.signals)) {
    if (typeof value === "number" && !drop.includes(key as SignalKey)) out[key as SignalKey] = value;
  }
  return out;
}

function template(signals: SignalMap, required: SignalKey[] = []): MemeTemplate {
  const weights: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) weights[key] = 1;
  const features: TemplateSignalSet = {
    signals,
    weights,
    required,
    coverageMin: 0.5,
    similarityMin: 0.56,
    quality: 0.8,
  };
  return {
    id: "penalty-test",
    name: "penalty",
    aliases: [],
    family: "penalty",
    source: "curated-free",
    sourcePage: "https://example.test",
    image: { preview: "x", thumb: "x", width: 1, height: 1, aspect: 1, sha256: "x" },
    attribution: {
      author: "t",
      license: "CC0",
      licenseUrl: "https://example.test",
      sourceUrl: "https://example.test",
      creditLine: "t",
      checkedAt: "2026-12-03",
    },
    rightsBasis: "cc0",
    rightsStatus: "cleared",
    categories: ["head"],
    modes: ["find"],
    panels: [{ box: [0, 0, 1, 1], label: "p", features }],
    tags: [],
    notes: "",
    featureModel: "test",
    referenceQuality: 0.8,
    reviewedBy: "agent",
    reviewNotes: "",
    manualAdjustments: [],
    sequenceMode: "none",
  };
}

describe("extra-signal penalty (B4)", () => {
  const obs = realObservation();
  const reference = template(referenceFrom(obs));
  const base = scoreTemplate(reference, obs).best.score;

  it("has a positive base score, so the ratios below are meaningful", () => {
    expect(base).toBeGreaterThan(20);
  });

  it("lowers the score by 5% for one strong, reliable gesture the reference lacks", () => {
    const score = scoreTemplate(reference, withExtras(obs, [["handCheek", 0.9, 0.95]])).best.score;
    expect(score).toBeCloseTo(base * 0.95, 6);
  });

  it("ignores a gesture below its characteristic value", () => {
    // handCheek characteristic is 0.42 in src/signals.json.
    const score = scoreTemplate(reference, withExtras(obs, [["handCheek", 0.2, 0.95]])).best.score;
    expect(score).toBeCloseTo(base, 9);
  });

  it("ignores a strong gesture whose quality is not reliable", () => {
    const score = scoreTemplate(reference, withExtras(obs, [["handCheek", 0.9, 0.2]])).best.score;
    expect(score).toBeCloseTo(base, 9);
  });

  it("caps the penalty at 15%", () => {
    const score = scoreTemplate(
      reference,
      withExtras(obs, [
        ["handCheek", 0.9, 0.95],
        ["handMouth", 0.9, 0.95],
        ["handChin", 0.9, 0.95],
        ["handEar", 0.9, 0.95],
      ]),
    ).best.score;
    expect(score).toBeCloseTo(base * 0.85, 6);
  });

  it("does not penalise a face expression the reference lacks", () => {
    const noSmile = template(referenceFrom(obs, ["smile"]));
    const before = scoreTemplate(noSmile, obs).best.score;
    const after = scoreTemplate(noSmile, withExtras(obs, [["smile", 0.9, 0.95]])).best.score;
    expect(after).toBeCloseTo(before, 9);
  });
});
