import { describe, expect, it } from "vitest";
import {
  OrderedSequenceMachine,
  orderedPanelIds,
  orderedPanelIndices,
  sequenceInputFromSearchResult,
  sequenceMachineForTemplate,
} from "../src/vision/sequence";
import type { MemeTemplate, SearchResult } from "../src/types";

const OPTS = { steps: [0, 1], holdMs: 500, timeoutMs: 2000, minScore: 50 };

function frame(panelIndex: number | null, score = 80, personPresent = true) {
  return { panelIndex, score, personPresent };
}

describe("ordered two-panel sequence", () => {
  it("completes only after both panels are held in order", () => {
    const s = new OrderedSequenceMachine(OPTS);
    expect(s.update(frame(0), 0)).toMatchObject({
      phase: "holding",
      completedSteps: 0,
      expectedPanelIndex: 0,
      heldPanelIndex: 0,
      completed: false,
    });
    expect(s.update(frame(0), 250).holdProgress).toBeCloseTo(0.5);
    expect(s.update(frame(0), 499).completedSteps).toBe(0);

    const first = s.update(frame(0), 500);
    expect(first.events).toEqual(["step-completed"]);
    expect(first.completedSteps).toBe(1);
    expect(first.phase).toBe("awaiting-next");
    expect(first.expectedPanelIndex).toBe(1);
    expect(first.completed).toBe(false);

    expect(s.update(frame(1), 600).phase).toBe("holding");
    expect(s.update(frame(1), 1099).completed).toBe(false);
    const second = s.update(frame(1), 1100);
    expect(second.events).toEqual(["step-completed", "sequence-completed"]);
    expect(second.completed).toBe(true);
    expect(second.completedSteps).toBe(2);
    expect(second.expectedPanelIndex).toBeNull();
    expect(second.holdProgress).toBe(1);
  });

  it("never completes while the first panel is held forever", () => {
    const s = new OrderedSequenceMachine(OPTS);
    s.update(frame(0), 0);
    expect(s.update(frame(0), 500).completedSteps).toBe(1);
    for (const t of [600, 900, 1500, 2200]) {
      const out = s.update(frame(0), t);
      expect(out.completed).toBe(false);
      expect(out.completedSteps).toBe(1);
      expect(out.events).not.toContain("sequence-completed");
    }
  });

  it("resets when a later panel appears before the first step", () => {
    const s = new OrderedSequenceMachine(OPTS);
    const out = s.update(frame(1, 90), 0);
    expect(out.phase).toBe("idle");
    expect(out.completedSteps).toBe(0);
    expect(out.events).toEqual(["reset"]);
    expect(out.resetReason).toBe("out-of-order");
  });

  it("resets on reversal after the sequence completed", () => {
    const s = new OrderedSequenceMachine(OPTS);
    s.update(frame(0), 0);
    s.update(frame(0), 500);
    s.update(frame(1), 600);
    expect(s.update(frame(1), 1100).completed).toBe(true);

    const out = s.update(frame(0, 90), 1200);
    expect(out.completed).toBe(false);
    expect(out.completedSteps).toBe(0);
    expect(out.events).toEqual(["reset"]);
    expect(out.resetReason).toBe("reverse");
  });

  it("times out when the next step does not arrive in time", () => {
    const s = new OrderedSequenceMachine(OPTS);
    s.update(frame(0), 0);
    s.update(frame(0), 500);
    expect(s.update(frame(null), 2499).phase).toBe("awaiting-next");
    const out = s.update(frame(null), 2500);
    expect(out.events).toEqual(["reset"]);
    expect(out.resetReason).toBe("timeout");
    expect(out.expectedPanelIndex).toBe(0);
  });

  it("resets when the person leaves, even mid-hold or after completion", () => {
    const mid = new OrderedSequenceMachine(OPTS);
    mid.update(frame(0), 0);
    mid.update(frame(0), 250);
    const left = mid.update(frame(0, 80, false), 300);
    expect(left.events).toEqual(["reset"]);
    expect(left.resetReason).toBe("person-left");
    expect(left.completedSteps).toBe(0);

    const done = new OrderedSequenceMachine(OPTS);
    done.update(frame(0), 0);
    done.update(frame(0), 500);
    done.update(frame(1), 600);
    expect(done.update(frame(1), 1100).completed).toBe(true);
    const cleared = done.update(frame(null, 0, false), 1200);
    expect(cleared.completed).toBe(false);
    expect(cleared.resetReason).toBe("person-left");
  });

  it("requires a continuous hold; a dropped frame restarts the timer", () => {
    const s = new OrderedSequenceMachine(OPTS);
    s.update(frame(0), 0);
    s.update(frame(0), 250);
    s.update(frame(null), 300);
    s.update(frame(0), 400);
    expect(s.update(frame(0), 899).completedSteps).toBe(0);
    expect(s.update(frame(0), 900).completedSteps).toBe(1);
  });

  it("ignores panel observations below the score gate", () => {
    const s = new OrderedSequenceMachine(OPTS);
    for (const t of [0, 300, 600, 900]) {
      const out = s.update(frame(0, 49), t);
      expect(out.phase).toBe("idle");
      expect(out.holdProgress).toBe(0);
    }
    expect(s.update(frame(0, 80), 1000).phase).toBe("holding");
    expect(s.update(frame(0, 80), 1499).completedSteps).toBe(0);
    expect(s.update(frame(0, 80), 1500).completedSteps).toBe(1);
  });

  it("allows the just-completed panel during the transition but not earlier steps", () => {
    const s = new OrderedSequenceMachine({ ...OPTS, steps: [0, 1, 2] });
    s.update(frame(0), 0);
    expect(s.update(frame(0), 500).completedSteps).toBe(1);

    // Panel 0 is the immediate predecessor; holding it must not reset or complete.
    const still = s.update(frame(0), 700);
    expect(still.events).toEqual([]);
    expect(still.completedSteps).toBe(1);
    expect(still.completed).toBe(false);

    // Panel 2 before panel 1 is out of order.
    const early = s.update(frame(2), 800);
    expect(early.resetReason).toBe("out-of-order");
    expect(early.completedSteps).toBe(0);
  });

  it("resets when returning to an earlier step after advancing further", () => {
    const s = new OrderedSequenceMachine({ ...OPTS, steps: [0, 1, 2] });
    s.update(frame(0), 0);
    s.update(frame(0), 500); // step 0 done
    s.update(frame(1), 600);
    expect(s.update(frame(1), 1100).completedSteps).toBe(2); // step 1 done

    const backToPrevious = s.update(frame(1), 1200);
    expect(backToPrevious.resetReason).toBeUndefined();
    expect(backToPrevious.completedSteps).toBe(2);

    const backTwo = s.update(frame(0), 1300);
    expect(backTwo.resetReason).toBe("reverse");
    expect(backTwo.completedSteps).toBe(0);
  });

  it("keeps completion latched while the final panel remains", () => {
    const s = new OrderedSequenceMachine(OPTS);
    s.update(frame(0), 0);
    s.update(frame(0), 500);
    s.update(frame(1), 600);
    expect(s.update(frame(1), 1100).completed).toBe(true);
    const held = s.update(frame(1, 95), 1400);
    expect(held.completed).toBe(true);
    expect(held.events).toEqual([]);
    expect(held.phase).toBe("completed");
  });

  it("adapts SearchResult and template helpers without changing legacy behavior", () => {
    const result = {
      panelIndex: 1,
      score: 73,
      template: { id: "x" } as MemeTemplate,
      similarity: 0.8,
      coverage: 0.8,
      quality: 0.8,
      missingRequired: [],
      topSignals: [],
      mirrored: false,
      reason: "",
    } satisfies SearchResult;
    expect(sequenceInputFromSearchResult(result)).toEqual({
      panelIndex: 1,
      score: 73,
      personPresent: true,
    });
    expect(sequenceInputFromSearchResult(result, false).personPresent).toBe(false);
    expect(sequenceInputFromSearchResult(null)).toEqual({
      panelIndex: null,
      score: 0,
      personPresent: true,
    });

    const template = {
      id: "seq",
      sequenceMode: "ordered-panels",
      panels: [{}, {}],
    } as unknown as MemeTemplate;
    expect(orderedPanelIndices(template)).toEqual([0, 1]);
    expect(orderedPanelIds(template)).toEqual(["seq:0", "seq:1"]);
    expect(sequenceMachineForTemplate(template, { holdMs: 500, timeoutMs: 1000 })).toBeInstanceOf(
      OrderedSequenceMachine,
    );
    expect(sequenceMachineForTemplate({ ...template, sequenceMode: "none" })).toBeNull();

    const reordered = {
      id: "seq",
      sequenceMode: "ordered-panels",
      panels: [
        { id: "second", step: 1 },
        { id: "first", step: 0 },
      ],
    } as unknown as MemeTemplate;
    expect(orderedPanelIndices(reordered)).toEqual([1, 0]);
    expect(orderedPanelIds(reordered)).toEqual(["first", "second"]);
  });

  it("rejects malformed sequence definitions", () => {
    expect(() => new OrderedSequenceMachine({ steps: [0] })).toThrow(/two steps/);
    expect(() => new OrderedSequenceMachine({ steps: [0, 0] })).toThrow(/unique/);
    expect(() => new OrderedSequenceMachine({ steps: [0, -1] })).toThrow(/non-negative/);
    expect(() => new OrderedSequenceMachine({ steps: [0, 1], holdMs: 0 })).toThrow(/holdMs/);
    expect(() => new OrderedSequenceMachine({ steps: [0, 1], timeoutMs: -1 })).toThrow(/timeoutMs/);
  });

  it("rejects time going backwards", () => {
    const s = new OrderedSequenceMachine(OPTS);
    s.update(frame(0), 500);
    expect(() => s.update(frame(0), 400)).toThrow(/backwards/);
  });

  it("manual reset clears progress", () => {
    const s = new OrderedSequenceMachine(OPTS);
    s.update(frame(0), 0);
    s.update(frame(0), 500);
    const out = s.reset(600);
    expect(out.completedSteps).toBe(0);
    expect(out.resetReason).toBe("manual");
    expect(out.events).toEqual(["reset"]);
  });

  it("does not emit events for a person leaving while idle", () => {
    const s = new OrderedSequenceMachine(OPTS);
    const out = s.update(frame(null, 0, false), 0);
    expect(out.events).toEqual([]);
    expect(out.phase).toBe("idle");
  });
});
