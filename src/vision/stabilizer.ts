import { STABILITY } from "../config";
import type { SearchResult } from "../types";

export interface StabilizerOutput {
  result: SearchResult | null;
  changed: boolean;
  cleared: boolean;
  pending: boolean;
}

interface Pending {
  key: string;
  since: number;
  lastSeen: number;
  score: number;
}

/**
 * Prevents the meme panel from flickering between near-equal candidates.
 * A challenger must be consistently on top for `holdMs` and beat the active
 * meme by `minMargin` before it replaces it. No candidate is ever invented.
 */
export class MatchStabilizer {
  private active: SearchResult | null = null;
  private activeSince = 0;
  private lastSwitch = 0;
  private lastPersonAt = 0;
  private lastEligibleAt = 0;
  private pending: Pending | null = null;
  private lastChangedAt = 0;

  reset(): void {
    this.active = null;
    this.activeSince = 0;
    this.lastSwitch = 0;
    this.lastPersonAt = 0;
    this.lastEligibleAt = 0;
    this.pending = null;
    this.lastChangedAt = 0;
  }

  get current(): SearchResult | null {
    return this.active;
  }

  update(candidates: SearchResult[], now: number, personPresent: boolean): StabilizerOutput {
    if (personPresent) this.lastPersonAt = now;
    else if (this.active && now - this.lastPersonAt > STABILITY.clearAfterMs) {
      this.active = null;
      this.pending = null;
      this.lastChangedAt = now;
      return { result: null, changed: true, cleared: true, pending: false };
    }

    const top = candidates[0] ?? null;
    if (!top) {
      this.pending = null;
      if (this.active && now - this.lastEligibleAt > STABILITY.lowConfidenceClearMs) {
        this.active = null;
        this.lastChangedAt = now;
        return { result: null, changed: true, cleared: true, pending: false };
      }
      return { result: this.active, changed: false, cleared: false, pending: false };
    }
    this.lastEligibleAt = now;

    if (this.active && this.sameCandidate(this.active, top)) {
      this.active = { ...top, template: this.active.template };
      this.pending = null;
      return { result: this.active, changed: false, cleared: false, pending: false };
    }

    const key = `${top.template.id}:${top.panelIndex}`;
    if (!this.pending || this.pending.key !== key) {
      this.pending = { key, since: now, lastSeen: now, score: top.score };
    } else {
      this.pending.lastSeen = now;
      this.pending.score = top.score;
    }

    if (!this.active) {
      if (now - this.pending.since >= STABILITY.holdMs) {
        this.active = top;
        this.activeSince = now;
        this.lastSwitch = now;
        this.pending = null;
        this.lastChangedAt = now;
        return { result: this.active, changed: true, cleared: false, pending: false };
      }
      return { result: null, changed: false, cleared: false, pending: true };
    }

    const margin = top.score - this.active.score;
    const held = now - this.pending.since >= STABILITY.holdMs;
    const cooled = now - this.lastSwitch >= STABILITY.switchCooldownMs;
    const better = margin >= STABILITY.minMargin;
    if (held && cooled && better) {
      this.active = top;
      this.activeSince = now;
      this.lastSwitch = now;
      this.pending = null;
      this.lastChangedAt = now;
      return { result: this.active, changed: true, cleared: false, pending: false };
    }

    // Keep the previous meme during the short decision window. This is
    // deliberate: the UI shows the last stable match, never a random one.
    return { result: this.active, changed: false, cleared: false, pending: true };
  }

  private sameCandidate(a: SearchResult, b: SearchResult): boolean {
    return a.template.id === b.template.id && a.panelIndex === b.panelIndex;
  }

  get timings() {
    return {
      activeSince: this.activeSince,
      lastSwitch: this.lastSwitch,
      lastChangedAt: this.lastChangedAt,
    };
  }
}
