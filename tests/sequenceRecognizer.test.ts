import { describe, expect, it } from "vitest";
import { SequenceRecognizer } from "../src/vision/stabilizer";
import { searchCatalog } from "../src/vision/matcher";
import type {
  MemeTemplate,
  Observation,
  SearchIndex,
  SignalKey,
  SignalMap,
  TemplateSignalSet,
} from "../src/types";

function observation(signals: SignalMap): Observation {
  const quality: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) quality[key] = 0.95;
  return {
    capturedAt: 0,
    aspect: 1,
    faceCount: 1,
    facePresent: true,
    faceQuality: 0.9,
    faceBox: { x: 0.3, y: 0.2, w: 0.4, h: 0.5 },
    bodyVisible: true,
    handsInFrame: signals.handCheek !== undefined ? 1 : 0,
    signals,
    quality,
    raw: { faces: [], hands: [], poses: [] },
    notes: [],
  };
}

function features(signals: SignalMap, required: SignalKey[] = []): TemplateSignalSet {
  const weights: SignalMap = {};
  for (const key of Object.keys(signals) as SignalKey[]) weights[key] = 1;
  return { signals, weights, required, coverageMin: 0.5, similarityMin: 0.56, quality: 0.8 };
}

function sequenceTemplate(panels: { label: string; signals: SignalMap; required?: SignalKey[] }[]): MemeTemplate {
  return {
    id: "two-step-demo",
    name: "Two step demo",
    aliases: [],
    family: "two-step-demo",
    source: "curated-free",
    sourcePage: "https://example.test",
    image: { preview: "media/demo.webp", thumb: "media/demo-t.webp", width: 800, height: 600, aspect: 1.33, sha256: "x" },
    attribution: {
      author: "Test",
      license: "CC0",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
      sourceUrl: "https://example.test",
      creditLine: "Test",
      checkedAt: "2026-12-03",
    },
    rightsBasis: "cc0",
    rightsStatus: "cleared",
    categories: ["head"],
    modes: ["find"],
    panels: panels.map((p, i) => ({
      id: `two-step-demo:${i}`,
      step: i,
      actor: "a",
      box: [0, 0, 1, 1],
      label: p.label,
      features: features(p.signals, p.required),
    })),
    tags: [],
    notes: "",
    featureModel: "test",
    referenceQuality: 0.8,
    reviewedBy: "agent",
    reviewNotes: "",
    manualAdjustments: [],
    sequenceMode: "ordered-panels",
    personCount: 1,
  };
}

function indexOf(template: MemeTemplate): SearchIndex {
  return {
    schemaVersion: 1,
    featureModel: "test",
    generatedAt: new Date(0).toISOString(),
    weightsVersion: "test",
    counts: { templates: 1, cameraReady: 1, panels: template.panels.length, byCategory: {} },
    templates: [template],
  };
}

const first = observation({ smile: 0.15, handCheek: 0.92 });
const second = observation({ smile: 0.9, mouthOpen: 0.75 });

function demo() {
  return sequenceTemplate([
    { label: "эхний поз", signals: { smile: 0.15, handCheek: 0.92 }, required: ["handCheek"] },
    { label: "дараагийн поз", signals: { smile: 0.9, mouthOpen: 0.75 }, required: ["smile"] },
  ]);
}

function feed(
  machine: SequenceRecognizer,
  template: MemeTemplate,
  obs: Observation,
  times: number[],
  options: { sessionKey?: string; personPresent?: boolean } = {},
) {
  let state = machine.state;
  for (const t of times) state = machine.update(template, obs, t, options);
  return state;
}

describe("time-based two-step recognition", () => {
  it("goes first pose → next pose → complete only in order", () => {
    const t = demo();
    const s = new SequenceRecognizer({ holdMs: 400, minTransitionMs: 200, stepTimeoutMs: 3000 });
    expect(feed(s, t, first, [0, 200]).completedSteps).toBe(0);
    const step = feed(s, t, first, [450]);
    expect(step.completedSteps).toBe(1);
    expect(step.phase).toBe("step");
    expect(step.currentPanelId).toBe("two-step-demo:1");
    expect(feed(s, t, second, [600, 700, 1000]).completed).toBe(false);
    const done = feed(s, t, second, [1200]);
    expect(done.completed).toBe(true);
    expect(done.completedSteps).toBe(2);
    expect(done.phase).toBe("complete");
  });

  it("does not complete while the same pose is held", () => {
    const t = demo();
    const s = new SequenceRecognizer({ holdMs: 400, minTransitionMs: 200, stepTimeoutMs: 3000, maxFrameGapMs: 2000 });
    feed(s, t, first, [0, 450]);
    const held = feed(s, t, first, [600, 1000, 2000, 3000]);
    expect(held.completed).toBe(false);
    expect(held.completedSteps).toBe(1);
  });

  it("does not start on reverse order", () => {
    const t = demo();
    const s = new SequenceRecognizer({ holdMs: 400 });
    const state = feed(s, t, second, [0, 300, 700, 1200]);
    expect(state.completedSteps).toBe(0);
    expect(state.completed).toBe(false);
  });

  it("resets when a person disappears between the two poses", () => {
    const t = demo();
    const s = new SequenceRecognizer({ holdMs: 400, personGapMs: 500 });
    feed(s, t, first, [0, 450]);
    const gone = feed(s, t, observation({}), [700], { personPresent: false });
    expect(gone.phase).toBe("step");
    const expired = feed(s, t, observation({}), [1100], { personPresent: false });
    expect(expired.phase).toBe("expired");
    expect(expired.completedSteps).toBe(0);
  });

  it("resets on a camera/session change", () => {
    const t = demo();
    const s = new SequenceRecognizer({ holdMs: 400 });
    feed(s, t, first, [0, 450], { sessionKey: "camera-a" });
    const switched = feed(s, t, first, [500], { sessionKey: "camera-b" });
    expect(switched.phase).toBe("reset");
    expect(switched.completedSteps).toBe(0);
    expect(switched.reason).toContain("Камер");
  });

  it("cannot fake completion when FPS drops", () => {
    const t = demo();
    const s = new SequenceRecognizer({ holdMs: 400, maxFrameGapMs: 600 });
    let state = feed(s, t, first, [0]);
    state = feed(s, t, first, [1000]);
    expect(state.completed).toBe(false);
    expect(state.completedSteps).toBe(0);
    state = feed(s, t, second, [2000]);
    state = feed(s, t, second, [3000]);
    expect(state.completed).toBe(false);
  });

  it("expires when the next pose arrives too late", () => {
    const t = demo();
    const s = new SequenceRecognizer({ holdMs: 400, stepTimeoutMs: 1000, maxFrameGapMs: 2000 });
    feed(s, t, first, [0, 450]);
    const late = s.update(t, second, 1600);
    expect(late.phase).toBe("expired");
    expect(late.completed).toBe(false);
  });

  it("is not offered as a static find-mode result", () => {
    expect(searchCatalog(indexOf(demo()), first, 3)).toEqual([]);
  });

  it("reports the current step and one actionable advice", () => {
    const t = demo();
    const s = new SequenceRecognizer({ holdMs: 400 });
    const state = feed(s, t, observation({}), [0]);
    expect(state.completedSteps).toBe(0);
    expect(state.reason).toContain("1/2");
    expect(state.advice).toBeTruthy();
    expect(state.advice).not.toContain("Баруун");
  });

  it("assigns ordered steps to two different actors without swapping bodies", () => {
    const t = sequenceTemplate([
      { label: "A эхний поз", signals: { handCheek: 0.9 }, required: ["handCheek"] },
      { label: "B дараагийн поз", signals: { smile: 0.9 }, required: ["smile"] },
    ]);
    t.personCount = 2;
    t.panels[0].actor = "a";
    t.panels[1].actor = "b";
    const person = (id: string, x: number, signals: SignalMap) => {
      const obs = observation(signals);
      const box = { x: x - 0.1, y: 0.2, w: 0.2, h: 0.3 };
      obs.faceBox = box;
      return {
        id,
        faceIndex: 0,
        handIndices: [],
        poseIndex: null,
        faceBox: box,
        bodyBox: null,
        center: { x, y: 0.35 },
        observation: obs,
      };
    };
    const a = person("P1", 0.3, { handCheek: 0.95, smile: 0.1 });
    const b = person("P2", 0.7, { smile: 0.95, handCheek: 0.05 });
    const scene = observation({});
    scene.people = [a, b];
    scene.faceCount = 2;

    const s = new SequenceRecognizer({ holdMs: 300, minTransitionMs: 150, stepTimeoutMs: 3000 });
    expect(s.update(t, scene, 0).completedSteps).toBe(0);
    const first = s.update(t, scene, 350);
    expect(first.completedSteps).toBe(1);
    expect(first.actorIds.a).toBe("P1");
    const second = s.update(t, scene, 550);
    expect(second.completedSteps).toBe(1);
    const done = s.update(t, scene, 900);
    expect(done.completed).toBe(true);
    expect(done.actorIds).toMatchObject({ a: "P1", b: "P2" });
  });

  it("does not complete a two-actor sequence when the second actor is absent", () => {
    const t = sequenceTemplate([
      { label: "A", signals: { handCheek: 0.9 }, required: ["handCheek"] },
      { label: "B", signals: { smile: 0.9 }, required: ["smile"] },
    ]);
    t.personCount = 2;
    t.panels[0].actor = "a";
    t.panels[1].actor = "b";
    const aObs = observation({ handCheek: 0.95 });
    const a = {
      id: "P1",
      faceIndex: 0,
      handIndices: [],
      poseIndex: null,
      faceBox: { x: 0.2, y: 0.2, w: 0.2, h: 0.3 },
      bodyBox: null,
      center: { x: 0.3, y: 0.35 },
      observation: aObs,
    };
    const scene = observation({});
    scene.people = [a];
    scene.faceCount = 1;

    const s = new SequenceRecognizer({ holdMs: 300, minTransitionMs: 150, stepTimeoutMs: 2000 });
    s.update(t, scene, 0);
    expect(s.update(t, scene, 350).completedSteps).toBe(1);
    const done = s.update(t, scene, 600);
    expect(done.completed).toBe(false);
    expect(done.completedSteps).toBe(1);
  });
});
