import { DISPLAY_GATE } from "../config";
import type { MemeTemplate, SearchResult } from "../types";

/**
 * Ordered, multi-panel meme recognition (for example a two-step "Drake"
 * template). This is deliberately a pure state machine: it consumes one
 * panel match per camera frame and never looks at pixels, timers or the DOM.
 *
 * Semantics:
 * - Panels must be observed in the configured order.
 * - Every step has to be held continuously for `holdMs`.
 * - After a step completes, the next step must start before `timeoutMs`.
 * - A person leaving the frame, a future step appearing too early, or an
 *   already-consumed step being shown again resets the sequence.
 * - A previous step (the one that was just completed) may still be visible
 *   during the transition; it is ignored rather than treated as progress.
 *   This prevents a natural slow pose change from erasing the sequence while
 *   still making "hold the first panel forever" impossible to complete.
 */

export type SequencePhase = "idle" | "holding" | "awaiting-next" | "completed";

export type SequenceResetReason =
  | "person-left"
  | "timeout"
  | "out-of-order"
  | "reverse"
  | "manual";

export type SequenceEvent = "step-completed" | "sequence-completed" | "reset";

export interface OrderedSequenceOptions {
  /** Ordered panel indices, e.g. [0, 1] for a two-panel meme. */
  steps: number[];
  /** Continuous hold required for each step. Default 600 ms. */
  holdMs?: number;
  /** Time allowed between one step completing and the next starting. Default 3500 ms. */
  timeoutMs?: number;
  /** Minimum panel score (0–100) that counts as an eligible step observation. */
  minScore?: number;
}

export interface SequenceFrame {
  /** Panel index chosen by the single-person matcher, or null when nothing matched. */
  panelIndex: number | null;
  /** 0–100 panel score from the single-person matcher. */
  score: number;
  /** Whether a person is still in frame. Defaults to true. */
  personPresent?: boolean;
}

export interface SequenceUpdate {
  phase: SequencePhase;
  /** Number of steps completed in order (0..steps.length). */
  completedSteps: number;
  /** Next panel expected, or null once the sequence is complete. */
  expectedPanelIndex: number | null;
  /** Panel currently being held, if any. */
  heldPanelIndex: number | null;
  /** 0..1 progress of the current continuous hold. */
  holdProgress: number;
  completed: boolean;
  events: SequenceEvent[];
  resetReason?: SequenceResetReason;
}

const DEFAULT_HOLD_MS = 600;
const DEFAULT_TIMEOUT_MS = 3500;

function validateOptions(options: OrderedSequenceOptions): {
  steps: number[];
  holdMs: number;
  timeoutMs: number;
  minScore: number;
} {
  const steps = options.steps.slice();
  if (steps.length < 2) throw new RangeError("Ordered sequence needs at least two steps.");
  for (const step of steps) {
    if (!Number.isInteger(step) || step < 0) {
      throw new RangeError(`Sequence panel indices must be non-negative integers (got ${step}).`);
    }
  }
  if (new Set(steps).size !== steps.length) {
    throw new RangeError("Sequence panel indices must be unique.");
  }
  const holdMs = options.holdMs ?? DEFAULT_HOLD_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minScore = options.minScore ?? DISPLAY_GATE.minScore;
  if (!(holdMs > 0)) throw new RangeError("holdMs must be positive.");
  if (!(timeoutMs > 0)) throw new RangeError("timeoutMs must be positive.");
  if (!(minScore >= 0 && minScore <= 100)) throw new RangeError("minScore must be within 0..100.");
  return { steps, holdMs, timeoutMs, minScore };
}

export class OrderedSequenceMachine {
  private readonly steps: number[];
  private readonly holdMs: number;
  private readonly timeoutMs: number;
  private readonly minScore: number;

  private nextStep = 0;
  private holdPanel: number | null = null;
  private holdSince = 0;
  private deadline: number | null = null;
  private completed = false;
  private lastUpdateAt = -Infinity;

  constructor(options: OrderedSequenceOptions) {
    const valid = validateOptions(options);
    this.steps = valid.steps;
    this.holdMs = valid.holdMs;
    this.timeoutMs = valid.timeoutMs;
    this.minScore = valid.minScore;
  }

  /** Explicit restart (for example when the UI stops the camera). */
  reset(now = this.lastUpdateAt): SequenceUpdate {
    if (!Number.isFinite(now)) now = 0;
    return this.resetInternal("manual", now);
  }

  update(frame: SequenceFrame, now: number): SequenceUpdate {
    if (!Number.isFinite(now)) throw new RangeError("Sequence time must be finite.");
    if (now < this.lastUpdateAt) throw new RangeError("Sequence time must not go backwards.");
    this.lastUpdateAt = now;

    const personPresent = frame.personPresent ?? true;
    if (!personPresent) {
      // A person leaving always clears progress, including a completed latch.
      if (this.isActive()) return this.resetInternal("person-left", now);
      return this.output([]);
    }

    if (this.deadline !== null && now >= this.deadline) {
      return this.resetInternal("timeout", now);
    }

    if (this.completed) {
      const finalPanel = this.steps[this.steps.length - 1];
      const panel = frame.panelIndex;
      // Keep the completion while the final pose is held (or briefly unseen).
      // Showing another ordered panel afterwards is a reversal.
      if (panel !== null && panel !== finalPanel && frame.score >= this.minScore) {
        return this.resetInternal("reverse", now);
      }
      return this.output([]);
    }

    const expected = this.steps[this.nextStep];
    const panel = frame.panelIndex;
    const matchedPosition = panel === null ? -1 : this.steps.indexOf(panel);
    const strong = frame.score >= this.minScore;

    if (strong && matchedPosition >= 0 && matchedPosition !== this.nextStep) {
      // The immediately previous step can remain visible while the person
      // transitions; it neither advances nor resets the sequence.
      if (matchedPosition === this.nextStep - 1) {
        this.clearHold();
        return this.output([]);
      }
      return this.resetInternal(matchedPosition < this.nextStep ? "reverse" : "out-of-order", now);
    }

    const eligible = strong && panel === expected;
    if (!eligible) {
      this.clearHold();
      return this.output([]);
    }

    if (this.holdPanel !== expected) {
      this.holdPanel = expected;
      this.holdSince = now;
    }

    if (now - this.holdSince < this.holdMs) {
      return this.output([]);
    }

    // Step completed.
    this.nextStep += 1;
    this.holdPanel = null;
    this.holdSince = 0;

    if (this.nextStep >= this.steps.length) {
      this.completed = true;
      this.deadline = null;
      return this.output(["step-completed", "sequence-completed"]);
    }

    this.deadline = now + this.timeoutMs;
    return this.output(["step-completed"]);
  }

  private isActive(): boolean {
    return this.completed || this.nextStep > 0 || this.holdPanel !== null;
  }

  private clearHold(): void {
    this.holdPanel = null;
    this.holdSince = 0;
  }

  private resetInternal(reason: SequenceResetReason, now: number): SequenceUpdate {
    this.nextStep = 0;
    this.clearHold();
    this.deadline = null;
    this.completed = false;
    this.lastUpdateAt = Math.max(this.lastUpdateAt, now);
    return this.output(["reset"], reason);
  }

  private output(events: SequenceEvent[], resetReason?: SequenceResetReason): SequenceUpdate {
    const completed = this.completed;
    const holdProgress =
      completed
        ? 1
        : this.holdPanel === null
          ? 0
          : Math.max(0, Math.min(1, (this.lastUpdateAt - this.holdSince) / this.holdMs));

    let phase: SequencePhase;
    if (completed) phase = "completed";
    else if (this.holdPanel !== null) phase = "holding";
    else if (this.nextStep > 0) phase = "awaiting-next";
    else phase = "idle";

    return {
      phase,
      completedSteps: this.nextStep,
      expectedPanelIndex: completed ? null : this.steps[this.nextStep] ?? null,
      heldPanelIndex: this.holdPanel,
      holdProgress,
      completed,
      events,
      ...(resetReason ? { resetReason } : {}),
    };
  }
}

/** Adapt a normal single-person search result to one sequence frame. */
export function sequenceInputFromSearchResult(
  result: SearchResult | null | undefined,
  personPresent = true,
): SequenceFrame {
  if (!personPresent) return { panelIndex: null, score: 0, personPresent: false };
  if (!result) return { panelIndex: null, score: 0, personPresent: true };
  return { panelIndex: result.panelIndex, score: result.score, personPresent: true };
}

/**
 * Panel order for templates that opt into `sequenceMode: "ordered-panels"`.
 * The catalog schema already carries this field; until the index has real
 * two-panel rows this returns [] for every existing template.
 */
export function orderedPanelIndices(template: MemeTemplate): number[] {
  if (template.sequenceMode !== "ordered-panels") return [];
  return template.panels
    .map((panel, index) => ({ index, step: panel.step ?? index }))
    .sort((a, b) => a.step - b.step || a.index - b.index)
    .map((entry) => entry.index);
}

/** Ordered stable panel IDs, falling back to `<templateId>:<panelIndex>`. */
export function orderedPanelIds(template: MemeTemplate): string[] {
  if (template.sequenceMode !== "ordered-panels") return [];
  return orderedPanelIndices(template).map(
    (panelIndex) => template.panels[panelIndex]?.id ?? `${template.id}:${panelIndex}`,
  );
}

/** Build a machine for a template, or null when the template is not ordered. */
export function sequenceMachineForTemplate(
  template: MemeTemplate,
  options: Omit<OrderedSequenceOptions, "steps"> = {},
): OrderedSequenceMachine | null {
  const steps = orderedPanelIndices(template);
  if (steps.length < 2) return null;
  return new OrderedSequenceMachine({ ...options, steps });
}
