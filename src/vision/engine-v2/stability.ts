import { STABILITY } from "../../config";
import type { SearchResult } from "../../types";
import type { StabilizerOutput } from "../stabilizer";
import { VECTOR_SIZE, type FeatureVector } from "./vector";

const alpha = (hz: number, seconds: number) => 1 / (1 + 1 / (2 * Math.PI * hz * seconds));

/** One Euro filter with an independent position and velocity for each visible dimension. */
export class VectorFilter {
  private readonly filtered = new Float32Array(VECTOR_SIZE).fill(NaN);
  private readonly previous = new Float32Array(VECTOR_SIZE);
  private readonly velocity = new Float32Array(VECTOR_SIZE);
  private previousAt: number | null = null;

  constructor(private readonly minCutoff = 1.5, private readonly beta = 2.5) {}

  reset(): void {
    this.filtered.fill(NaN);
    this.previousAt = null;
  }

  update(vector: FeatureVector, now: number): FeatureVector {
    const elapsed = this.previousAt === null ? 0 : now - this.previousAt;
    this.previousAt = now;
    const dt = elapsed / 1000;
    const derivativeAlpha = alpha(1, dt);
    for (let i = 0; i < VECTOR_SIZE; i++) {
      const value = vector[i];
      const old = this.filtered[i];
      if (!Number.isFinite(value) || !Number.isFinite(old) || elapsed <= 0 || elapsed > 500) {
        this.filtered[i] = value;
        this.velocity[i] = 0;
      } else {
        const derivative = (value - this.previous[i]) / dt;
        this.velocity[i] += derivativeAlpha * (derivative - this.velocity[i]);
        const positionAlpha = alpha(this.minCutoff + this.beta * Math.abs(this.velocity[i]), dt);
        this.filtered[i] += positionAlpha * (value - old);
      }
      this.previous[i] = value;
    }
    return this.filtered.slice();
  }
}

const DEFAULT_MARGIN = 3;
const DEFAULT_HOLD_MS = 110;
const RECENCY_MS = 30_000;

interface VectorStabilizerOptions {
  margin?: number;
  holdMs?: number;
}

const key = (result: SearchResult) => `${result.template.id}:${result.panelIndex}`;
const points = (result: SearchResult) => result.rankScore ?? result.score;

export class VectorStabilizer {
  private active: SearchResult | null = null;
  private activeSince = 0;
  private lastSwitch = 0;
  private lastChangedAt = 0;
  private lastPersonAt = 0;
  private lastEligibleAt = 0;
  private lastFrameAt: number | null = null;
  private frameInterval = 0;
  private challenger: { key: string; since: number } | null = null;
  private readonly shownAt = new Map<string, number>();
  private readonly margin: number;
  private readonly holdMs: number;

  constructor({ margin = DEFAULT_MARGIN, holdMs = DEFAULT_HOLD_MS }: VectorStabilizerOptions = {}) {
    this.margin = margin;
    this.holdMs = holdMs;
  }

  get current(): SearchResult | null {
    return this.active;
  }

  get timings() {
    return { activeSince: this.activeSince, lastSwitch: this.lastSwitch, lastChangedAt: this.lastChangedAt };
  }

  reset(): void {
    this.active = null;
    this.activeSince = 0;
    this.lastSwitch = 0;
    this.lastChangedAt = 0;
    this.lastPersonAt = 0;
    this.lastEligibleAt = 0;
    this.lastFrameAt = null;
    this.frameInterval = 0;
    this.challenger = null;
    this.shownAt.clear();
  }

  update(
    candidates: SearchResult[],
    now: number,
    personPresent: boolean,
    activeScore: number | null = null,
  ): StabilizerOutput {
    if (this.lastFrameAt !== null) {
      const interval = now - this.lastFrameAt;
      if (interval <= 0 || interval > Math.max(500, 3 * (this.frameInterval || 700))) {
        this.challenger = null;
        this.frameInterval = 0;
      } else {
        this.frameInterval = this.frameInterval ? (3 * this.frameInterval + interval) / 4 : interval;
      }
    }
    this.lastFrameAt = now;
    if (personPresent) this.lastPersonAt = now;
    if (personPresent && candidates.length) this.lastEligibleAt = now;
    if (this.active && (now - this.lastPersonAt > STABILITY.clearAfterMs ||
      now - this.lastEligibleAt > STABILITY.lowConfidenceClearMs)) {
      this.active = null;
      this.lastChangedAt = now;
      this.challenger = null;
      return { result: null, changed: true, cleared: true, pending: false };
    }

    if (this.active) {
      const matching = candidates.find((candidate) => key(candidate) === key(this.active!));
      if (matching) this.active = matching;
      else if (activeScore !== null) this.active = { ...this.active, score: activeScore, rankScore: activeScore };
      this.shownAt.set(this.active.template.id, now);
    }

    const top = personPresent ? candidates[0] : undefined;
    const minimum = this.active ? points(this.active) + this.margin : -Infinity;
    if (!top || points(top) < minimum || (this.active && key(top) === key(this.active))) {
      this.challenger = null;
      return this.state(false);
    }

    // Every diversifying candidate must meet the same margin and hold as
    // the winner. A steady pose cannot rotate results merely because time passed.
    const bandFloor = Math.max(minimum, points(top) - this.margin);
    const choice = candidates.find((candidate) => {
      if (points(candidate) < bandFloor || (this.active && key(candidate) === key(this.active))) return false;
      const shown = this.shownAt.get(candidate.template.id);
      return shown === undefined || now - shown >= RECENCY_MS;
    }) ?? top;
    const choiceKey = key(choice);
    if (this.challenger?.key !== choiceKey) this.challenger = { key: choiceKey, since: now };
    if (now - this.challenger.since < this.holdMs) return this.state(true);

    this.active = choice;
    this.activeSince = now;
    this.lastSwitch = now;
    this.lastChangedAt = now;
    this.shownAt.set(choice.template.id, now);
    this.challenger = null;
    return { result: choice, changed: true, cleared: false, pending: false };
  }

  private state(pending: boolean): StabilizerOutput {
    return { result: this.active, changed: false, cleared: false, pending };
  }
}
