import { DISPLAY_GATE, STABILITY } from "../config";
import type {
  MemeTemplate,
  Observation,
  PersonObservation,
  ScoredPanel,
  SequencePhase,
  SequenceState,
  SequenceStep,
  SearchResult,
} from "../types";
import {
  actorOf,
  orderedTemplatePanels,
  panelAdvice,
  panelEligible,
  panelIdOf,
  scoreTemplate,
  templateActors,
} from "./matcher";

export interface StabilizerOutput {
  result: SearchResult | null;
  changed: boolean;
  cleared: boolean;
  pending: boolean;
}

interface Challenge {
  /** Accumulated time this key has spent on top, including interrupted runs. */
  supportMs: number;
}

/**
 * Prevents the meme panel from flickering between near-equal candidates.
 * A challenger must accumulate `holdMs` of top-1 support (interruptions decay)
 * and beat the active meme's current score by `minMargin`. No candidate is
 * ever invented, and an active meme's old score is never treated as current.
 */
export class MatchStabilizer {
  private active: SearchResult | null = null;
  private activeSince = 0;
  private lastSwitch = 0;
  private lastPersonAt = 0;
  private lastEligibleAt = 0;
  private challenges = new Map<string, Challenge>();
  private lastUpdateAt: number | null = null;
  private lastChangedAt = 0;

  reset(): void {
    this.active = null;
    this.activeSince = 0;
    this.lastSwitch = 0;
    this.lastPersonAt = 0;
    this.lastEligibleAt = 0;
    this.challenges.clear();
    this.lastUpdateAt = null;
    this.lastChangedAt = 0;
  }

  get current(): SearchResult | null {
    return this.active;
  }

  update(candidates: SearchResult[], now: number, personPresent: boolean): StabilizerOutput {
    const dt = this.lastUpdateAt !== null ? Math.max(0, Math.min(1000, now - this.lastUpdateAt)) : 0;
    this.lastUpdateAt = now;

    if (personPresent) this.lastPersonAt = now;
    else if (this.active && now - this.lastPersonAt > STABILITY.clearAfterMs) {
      this.active = null;
      this.challenges.clear();
      this.lastChangedAt = now;
      return { result: null, changed: true, cleared: true, pending: false };
    }

    // The active meme's score must reflect the current frame, even when it is
    // no longer the top candidate. Otherwise an early high score can block a
    // better challenger forever. If it fell out of the candidate list, decay
    // it rather than pretending the old score is still current.
    if (this.active) {
      const current = candidates.find((c) => this.sameCandidate(this.active!, c));
      if (current) {
        this.active = { ...current, template: this.active.template };
      } else if (dt > 0) {
        this.active = {
          ...this.active,
          score: Math.max(0, this.active.score - (dt / 1000) * STABILITY.activeScoreDecayPerSecond),
        };
      }
    }

    const top = candidates[0] ?? null;
    if (!top) {
      this.decayChallenges(dt, null);
      if (this.active && now - this.lastEligibleAt > STABILITY.lowConfidenceClearMs) {
        this.active = null;
        this.lastChangedAt = now;
        return { result: null, changed: true, cleared: true, pending: false };
      }
      return { result: this.active, changed: false, cleared: false, pending: this.challenges.size > 0 };
    }
    this.lastEligibleAt = now;

    if (this.active && this.sameCandidate(this.active, top)) {
      this.active = { ...top, template: this.active.template };
      // Do not erase a challenger's interrupted support merely because the
      // active meme won one frame. It still has to accumulate the full hold.
      this.decayChallenges(dt, null);
      return { result: this.active, changed: false, cleared: false, pending: false };
    }

    const key = `${top.template.id}:${top.panelIndex}`;
    this.decayChallenges(dt, key);
    const challenge = this.challenges.get(key) ?? { supportMs: 0 };
    challenge.supportMs += dt;
    this.challenges.set(key, challenge);

    if (!this.active) {
      if (challenge.supportMs >= STABILITY.holdMs) {
        this.active = top;
        this.activeSince = now;
        this.lastSwitch = now;
        this.challenges.clear();
        this.lastChangedAt = now;
        return { result: this.active, changed: true, cleared: false, pending: false };
      }
      return { result: null, changed: false, cleared: false, pending: true };
    }

    const margin = top.score - this.active.score;
    const held = challenge.supportMs >= STABILITY.holdMs;
    const cooled = now - this.lastSwitch >= STABILITY.switchCooldownMs;
    const better = margin >= STABILITY.minMargin;
    if (held && cooled && better) {
      this.active = top;
      this.activeSince = now;
      this.lastSwitch = now;
      this.challenges.clear();
      this.lastChangedAt = now;
      return { result: this.active, changed: true, cleared: false, pending: false };
    }

    // Keep the previous meme during the short decision window. This is
    // deliberate: the UI shows the last stable match, never a random one.
    return { result: this.active, changed: false, cleared: false, pending: true };
  }

  private decayChallenges(dt: number, keepKey: string | null): void {
    if (dt <= 0) return;
    for (const [key, challenge] of this.challenges) {
      if (key === keepKey) continue;
      challenge.supportMs = Math.max(0, challenge.supportMs - dt * STABILITY.challengerDecayRatio);
      if (challenge.supportMs <= 0) this.challenges.delete(key);
    }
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

export interface TrackedPerson extends PersonObservation {
  firstSeenAt: number;
  lastSeenAt: number;
  hits: number;
  velocity: { x: number; y: number };
}

export interface PersonTrackerOptions {
  /** Keep a missing track only this long; it never contributes a match while missing. */
  ttlMs?: number;
  /** Maximum normalized distance for a re-association after prediction. */
  maxDistance?: number;
}

/**
 * Short-term, session-local person tracker. IDs are not identity: reset() at
 * camera stop/mode change and all temporary IDs disappear. Matching is based on
 * face/body position, size and motion only, never face shape.
 */
export class PersonTracker {
  private tracks = new Map<string, TrackedPerson>();
  private nextId = 1;
  private readonly ttlMs: number;
  private readonly maxDistance: number;

  constructor(options: PersonTrackerOptions = {}) {
    this.ttlMs = options.ttlMs ?? 900;
    this.maxDistance = options.maxDistance ?? 0.28;
  }

  reset(): void {
    this.tracks.clear();
    this.nextId = 1;
  }

  get activeIds(): string[] {
    return [...this.tracks.keys()];
  }

  update(observation: Observation, now: number): TrackedPerson[] {
    const incoming = this.peopleFromObservation(observation);
    const tracks = [...this.tracks.values()];
    const assignment = this.assign(tracks, incoming, now);
    const usedTracks = new Set<string>();
    const out: TrackedPerson[] = [];

    for (let i = 0; i < incoming.length; i++) {
      const person = incoming[i];
      const trackId = assignment[i];
      if (trackId) {
        const track = this.tracks.get(trackId)!;
        const dx = person.center.x - track.center.x;
        const dy = person.center.y - track.center.y;
        track.velocity = { x: 0.65 * track.velocity.x + 0.35 * dx, y: 0.65 * track.velocity.y + 0.35 * dy };
        Object.assign(track, person, {
          id: track.id,
          firstSeenAt: track.firstSeenAt,
          lastSeenAt: now,
          hits: track.hits + 1,
        });
        usedTracks.add(track.id);
        out.push(track);
      } else {
        const id = `person-${this.nextId++}`;
        const track: TrackedPerson = {
          ...person,
          id,
          firstSeenAt: now,
          lastSeenAt: now,
          hits: 1,
          velocity: { x: 0, y: 0 },
        };
        this.tracks.set(id, track);
        usedTracks.add(id);
        out.push(track);
      }
    }

    for (const [id, track] of [...this.tracks]) {
      if (!usedTracks.has(id) && now - track.lastSeenAt > this.ttlMs) this.tracks.delete(id);
    }
    return out;
  }

  private peopleFromObservation(observation: Observation): PersonObservation[] {
    if (observation.people?.length) return observation.people;
    if (!observation.facePresent && !observation.bodyVisible) return [];
    const box = observation.faceBox;
    return [
      {
        id: "face-0",
        faceIndex: 0,
        handIndices: [],
        poseIndex: null,
        faceBox: box,
        bodyBox: null,
        center: box ? { x: box.x + box.w / 2, y: box.y + box.h / 2 } : { x: 0.5, y: 0.5 },
        observation,
      },
    ];
  }

  private assign(tracks: TrackedPerson[], people: PersonObservation[], now: number): (string | null)[] {
    if (!tracks.length) return people.map(() => null);
    const costs = people.map((person) =>
      tracks.map((track) => {
        const predicted = {
          x: track.center.x + track.velocity.x * Math.max(0, Math.min(2, (now - track.lastSeenAt) / 100)),
          y: track.center.y + track.velocity.y * Math.max(0, Math.min(2, (now - track.lastSeenAt) / 100)),
        };
        const distance = Math.hypot(person.center.x - predicted.x, person.center.y - predicted.y);
        const size = Math.abs((person.faceBox?.w ?? 0.2) - (track.faceBox?.w ?? 0.2));
        const iou =
          person.faceBox && track.faceBox
            ? (() => {
                const a = person.faceBox;
                const b = track.faceBox;
                const x1 = Math.max(a.x, b.x);
                const y1 = Math.max(a.y, b.y);
                const x2 = Math.min(a.x + a.w, b.x + b.w);
                const y2 = Math.min(a.y + a.h, b.y + b.h);
                const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
                const union = a.w * a.h + b.w * b.h - inter;
                return union > 0 ? inter / union : 0;
              })()
            : 0;
        return distance + size * 0.35 + (1 - iou) * 0.1;
      }),
    );

    let best: (string | null)[] = people.map(() => null);
    let bestCost = Infinity;
    const current: (string | null)[] = [];
    const used = new Set<number>();
    const visit = (personIndex: number) => {
      if (personIndex === people.length) {
        let sum = 0;
        for (let i = 0; i < people.length; i++) {
          const trackIndex = current[i] === null ? -1 : tracks.findIndex((t) => t.id === current[i]);
          sum += trackIndex < 0 ? 0.45 : costs[i][trackIndex];
        }
        if (sum < bestCost) {
          bestCost = sum;
          best = current.slice();
        }
        return;
      }
      current[personIndex] = null;
      visit(personIndex + 1);
      for (let ti = 0; ti < tracks.length; ti++) {
        if (used.has(ti)) continue;
        if (costs[personIndex][ti] > this.maxDistance) continue;
        used.add(ti);
        current[personIndex] = tracks[ti].id;
        visit(personIndex + 1);
        current[personIndex] = null;
        used.delete(ti);
      }
    };
    visit(0);
    return best;
  }
}

export interface SequenceTiming {
  holdMs: number;
  minTransitionMs: number;
  stepTimeoutMs: number;
  maxFrameGapMs: number;
  personGapMs: number;
  releaseScore: number;
  doneHoldMs: number;
}

export const SEQUENCE_TIMING: SequenceTiming = {
  /** A pose must be held this long before its step is accepted. */
  holdMs: 420,
  /** The previous pose must visibly release before the next one can count. */
  minTransitionMs: 240,
  /** Whole sequence deadline after the first accepted step. */
  stepTimeoutMs: 4200,
  /** A frame gap larger than this is treated as a camera/FPS discontinuity. */
  maxFrameGapMs: 900,
  /** People may blink out briefly; longer than this resets the sequence. */
  personGapMs: 900,
  /** Previous panel must fall below this before the next step can be accepted. */
  releaseScore: 42,
  /** Completed state is kept visible this long before the UI may reset it. */
  doneHoldMs: 1400,
} as const;

export interface SequenceOptions {
  sessionKey?: string;
  personId?: string;
  personPresent?: boolean;
}

/**
 * Time-based recognizer for a two-step (ordered-panels) meme.
 *
 * It never looks at panel 2 before panel 1, never advances while the previous
 * pose is still held, and resets on a camera/session change, a large frame gap,
 * a non-monotonic timestamp, or a person leaving for too long. A slow FPS can
 * therefore lose a valid attempt, but cannot invent a completed one.
 */
export class SequenceRecognizer {
  private templateId = "";
  private sessionKey = "";
  private phase: SequencePhase = "idle";
  private completedSteps = 0;
  private startedAt = 0;
  private updatedAt = 0;
  private completedAt: number | null = null;
  private stepEnteredAt = 0;
  private candidateSince: number | null = null;
  private awaitingRelease = false;
  private lastPersonAt = 0;
  private lastUpdateAt = 0;
  private hasUpdate = false;
  private actorIds: Record<string, string> = {};
  private stepScores: number[] = [];
  private lastScore = 0;
  private statusReason = "";
  private panels: { panelIndex: number; step: number }[] = [];
  private readonly timing: SequenceTiming;

  constructor(timing: Partial<SequenceTiming> = {}) {
    this.timing = { ...SEQUENCE_TIMING, ...timing };
  }

  reset(): void {
    this.templateId = "";
    this.sessionKey = "";
    this.phase = "idle";
    this.completedSteps = 0;
    this.startedAt = 0;
    this.updatedAt = 0;
    this.completedAt = null;
    this.stepEnteredAt = 0;
    this.candidateSince = null;
    this.awaitingRelease = false;
    this.lastPersonAt = 0;
    this.lastUpdateAt = 0;
    this.hasUpdate = false;
    this.actorIds = {};
    this.stepScores = [];
    this.lastScore = 0;
    this.statusReason = "";
    this.panels = [];
  }

  get state(): SequenceState {
    return this.snapshot(null, 0, "");
  }

  update(
    template: MemeTemplate,
    observation: Observation,
    now: number,
    options: SequenceOptions = {},
  ): SequenceState {
    if (template.sequenceMode !== "ordered-panels" || template.panels.length < 2) {
      this.reset();
      this.statusReason = "Энэ мем дараалсан алхамгүй.";
      return this.snapshot(template, 0, "Дараалсан хоёр поз шаардлагатай.");
    }

    const signature = template.panels.map((p, i) => panelIdOf(template, i)).join("|");
    const previousTemplate = this.templateId;
    if (this.templateId && this.templateId !== `${template.id}@${signature}`) {
      this.resetInternal("reset", "Өөр мем сонгогдсон тул дараалал эхнээс эхэлнэ.");
    }
    this.templateId = `${template.id}@${signature}`;
    this.panels = orderedTemplatePanels(template);

    const sessionKey = options.sessionKey ?? "";
    const sessionChanged = !!this.sessionKey && !!sessionKey && this.sessionKey !== sessionKey;
    if (sessionChanged) {
      this.resetInternal("reset", "Камер/сесс солигдсон тул дараалал эхнээс эхэлнэ.");
    }
    this.sessionKey = sessionKey || this.sessionKey;

    const timeWentBack = this.hasUpdate && now < this.lastUpdateAt;
    const frameGap = this.hasUpdate && now - this.lastUpdateAt > this.timing.maxFrameGapMs;
    if (timeWentBack) {
      this.resetInternal("reset", "Хугацаа буруу дараалсан тул дараалал эхнээс эхэлнэ.");
    } else if (frameGap) {
      this.resetInternal("reset", "Кадрын завсар урт байсан тул дараалал эхнээс эхэлнэ.");
    }
    this.lastUpdateAt = now;
    this.updatedAt = now;
    this.hasUpdate = true;
    if (previousTemplate && previousTemplate !== this.templateId) {
      return this.snapshot(template, 0, "Эхний позоос эхлээрэй.");
    }
    if (sessionChanged || timeWentBack || frameGap) {
      return this.snapshot(template, 0, "Эхний позоос эхлээрэй.");
    }

    const personPresent = options.personPresent ?? (observation.facePresent || observation.bodyVisible);
    if (personPresent) {
      if (!this.lastPersonAt) this.startedAt = now;
      this.lastPersonAt = now;
    } else if (this.lastPersonAt && now - this.lastPersonAt > this.timing.personGapMs) {
      this.resetInternal("expired", "Хүн кадраас гарсан тул дараалал цуцлагдлаа.");
      return this.snapshot(template, 0, "Хүн кадраас гарсан. Эхнээс эхлээрэй.");
    }

    if (this.phase === "complete") {
      return this.snapshot(template, this.completedSteps - 1, "");
    }

    const expected = this.panels[Math.min(this.completedSteps, this.panels.length - 1)];
    const actor = actorOf(template, expected.panelIndex);
    if (options.personId) this.actorIds[actor] = options.personId;
    const panel = this.panelForActor(template, observation, expected.panelIndex, actor);
    const pass = !!panel && panelEligible(panel);
    const score = panel ? Math.round(panel.score) : 0;
    this.lastScore = score;

    if (this.completedSteps === 0) {
      if (!pass) {
        this.candidateSince = null;
        this.phase = "idle";
        this.statusReason = `1/${this.panels.length} алхам: ${template.panels[expected.panelIndex].label}.`;
        return this.snapshot(template, expected.panelIndex, panelAdvice(template, observation, expected.panelIndex));
      }
      if (this.candidateSince === null) this.candidateSince = now;
      if (now - this.candidateSince < this.timing.holdMs) {
        this.phase = "collecting";
        this.statusReason = `1/${this.panels.length} алхам тогтворжиж байна…`;
        return this.snapshot(template, expected.panelIndex, "Позоо бариарай.");
      }
      this.acceptStep(template, score, now);
      if (this.completedSteps >= this.panels.length) {
        this.phase = "complete";
        this.completedAt = now;
        this.statusReason = "Хоёр алхам бүрэн таарлаа.";
      } else {
        this.phase = "step";
        this.statusReason = `1/${this.panels.length} алхам батлагдлаа. Дараагийн позоо барина уу.`;
      }
      return this.snapshot(template, expected.panelIndex, this.phase === "complete" ? null : this.nextStepAdvice(template, observation));
    }

    // Between steps: a time gap, a premature jump, or holding the previous pose
    // must not advance the sequence.
    if (now - this.stepEnteredAt > this.timing.stepTimeoutMs) {
      this.resetInternal("expired", "Дараагийн поз хэт оройтсон тул дараалал цуцлагдлаа.");
      return this.snapshot(template, expected.panelIndex, "Хугацаа хэтэрлээ. Эхнээс эхлээрэй.");
    }

    const previous = this.panels[this.completedSteps - 1];
    const previousPanel = this.panelForActor(
      template,
      observation,
      previous.panelIndex,
      actorOf(template, previous.panelIndex),
    );
    const previousScore = previousPanel?.score ?? 0;
    if (this.awaitingRelease) {
      const cooled = now - this.stepEnteredAt >= this.timing.minTransitionMs;
      if (!cooled || previousScore >= this.timing.releaseScore) {
        this.phase = "step";
        this.statusReason = `Өмнөх позоо тавиад, ${this.completedSteps + 1}/${this.panels.length} алхам руу шилжинэ үү.`;
        return this.snapshot(template, expected.panelIndex, this.nextStepAdvice(template, observation));
      }
      this.awaitingRelease = false;
    }

    if (!pass) {
      this.candidateSince = null;
      this.phase = "step";
      this.statusReason = `${this.completedSteps + 1}/${this.panels.length} алхам хүлээж байна: ${template.panels[expected.panelIndex].label}.`;
      return this.snapshot(template, expected.panelIndex, panelAdvice(template, observation, expected.panelIndex));
    }
    if (this.candidateSince === null) this.candidateSince = now;
    if (now - this.candidateSince < this.timing.holdMs) {
      this.phase = "collecting";
      this.statusReason = `${this.completedSteps + 1}/${this.panels.length} алхам тогтворжиж байна…`;
      return this.snapshot(template, expected.panelIndex, "Позоо бариарай.");
    }

    this.acceptStep(template, score, now);
    if (this.completedSteps >= this.panels.length) {
      this.phase = "complete";
      this.completedAt = now;
      this.statusReason = "Хоёр алхам бүрэн таарлаа.";
      return this.snapshot(template, expected.panelIndex, null);
    }
    this.phase = "step";
    this.statusReason = `${this.completedSteps}/${this.panels.length} алхам батлагдлаа. Дараагийн позоо барина уу.`;
    return this.snapshot(template, expected.panelIndex, this.nextStepAdvice(template, observation));
  }

  /**
   * Score one ordered panel against the person assigned to that panel's actor.
   * A single-actor template keeps the old primary-observation behaviour; a
   * two-actor template uses the per-person split and never swaps a missing
   * actor onto the remaining body.
   */
  private panelForActor(
    template: MemeTemplate,
    observation: Observation,
    panelIndex: number,
    actor: string,
  ): ScoredPanel | null {
    const actors = templateActors(template);
    if (actors.length <= 1) {
      return scoreTemplate(template, observation).panels[panelIndex] ?? null;
    }
    const people = observation.people ?? [];
    if (!people.length) return null;

    const mapped = this.actorIds[actor];
    let person = mapped ? people.find((p) => p.id === mapped) : undefined;
    if (mapped && !person) return null;
    if (!person) {
      const reserved = new Set(
        Object.entries(this.actorIds)
          .filter(([a]) => a !== actor)
          .map(([, id]) => id),
      );
      let best: { person: PersonObservation; panel: ScoredPanel } | null = null;
      for (const candidate of people) {
        if (reserved.has(candidate.id)) continue;
        const scored = scoreTemplate(template, candidate.observation).panels[panelIndex];
        if (!scored) continue;
        if (!best || scored.score > best.panel.score) best = { person: candidate, panel: scored };
      }
      if (!best) return null;
      person = best.person;
      this.actorIds[actor] = person.id;
    }
    return scoreTemplate(template, person.observation).panels[panelIndex] ?? null;
  }

  private acceptStep(template: MemeTemplate, score: number, now: number): void {
    this.stepScores[this.completedSteps] = score;
    this.completedSteps++;
    this.stepEnteredAt = now;
    this.candidateSince = null;
    if (this.completedSteps >= this.panels.length) {
      this.awaitingRelease = false;
      return;
    }
    const previousActor = actorOf(template, this.panels[this.completedSteps - 1].panelIndex);
    const nextActor = actorOf(template, this.panels[this.completedSteps].panelIndex);
    // With two different actors, the first person's pose can stay held while
    // the second person performs the next step. Same-actor sequences still
    // require the previous pose to visibly release.
    this.awaitingRelease = previousActor === nextActor;
  }

  private nextStepAdvice(template: MemeTemplate, observation: Observation): string {
    if (this.completedSteps >= this.panels.length) return "Дараалал дууссан.";
    const expected = this.panels[this.completedSteps];
    const actor = actorOf(template, expected.panelIndex);
    const person =
      observation.people?.find((p) => p.id === this.actorIds[actor]) ??
      observation.people?.[0] ??
      null;
    const target = person?.observation ?? observation;
    return panelAdvice(template, target, expected.panelIndex);
  }

  private resetInternal(phase: SequencePhase, reason: string): void {
    this.phase = phase;
    this.completedSteps = 0;
    this.startedAt = 0;
    this.completedAt = null;
    this.stepEnteredAt = 0;
    this.candidateSince = null;
    this.awaitingRelease = false;
    this.lastPersonAt = 0;
    this.actorIds = {};
    this.stepScores = [];
    this.lastScore = 0;
    this.statusReason = reason;
  }

  private snapshot(template: MemeTemplate | null, panelIndex: number, advice: string | null): SequenceState {
    const current = template
      ? this.phase === "complete"
        ? this.panels[this.panels.length - 1]
        : this.panels[Math.min(this.completedSteps, this.panels.length - 1)]
      : null;
    const expectedIndex = current?.panelIndex ?? panelIndex;
    const steps: SequenceStep[] = template
      ? this.panels.map((p, i) => ({
          index: i,
          panelIndex: p.panelIndex,
          panelId: panelIdOf(template, p.panelIndex),
          actor: actorOf(template, p.panelIndex),
          label: template.panels[p.panelIndex].label,
          score: i < this.completedSteps ? this.stepScores[i] ?? 0 : i === this.completedSteps ? this.lastScore : 0,
          passed: i < this.completedSteps,
        }))
      : [];
    return {
      templateId: template?.id ?? this.templateId,
      phase: this.phase,
      completedSteps: this.completedSteps,
      totalSteps: template?.panels.length ?? this.panels.length,
      stepIndex: expectedIndex,
      currentPanelId: template ? panelIdOf(template, expectedIndex) : null,
      currentActor: template ? actorOf(template, expectedIndex) : "a",
      score: this.lastScore,
      completed: this.phase === "complete",
      reason: this.statusReason,
      advice,
      startedAt: this.startedAt,
      updatedAt: this.updatedAt,
      completedAt: this.completedAt,
      actorIds: { ...this.actorIds },
      holdProgress:
        this.phase === "complete"
          ? 1
          : this.candidateSince !== null
            ? Math.max(0, Math.min(1, (this.updatedAt - this.candidateSince) / this.timing.holdMs))
            : 0,
      steps,
    };
  }
}

// Keep the gate import meaningful for consumers reading this module's timing.
export const SEQUENCE_MIN_SCORE = DISPLAY_GATE.minScore;
