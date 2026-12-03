/**
 * Presentation-only contract for ordered multi-step memes.
 *
 * A3's sequence recognizer owns the state machine; this module deliberately
 * accepts its public `SequenceUpdate`-shaped fields and turns them into a
 * small, testable view model. Nothing here invents a completed step: if the
 * caller has no sequence state, this module is not used.
 */

export type OrderedStepPhase = "idle" | "holding" | "awaiting-next" | "completed";

export interface OrderedStepProgress {
  /** Number of panels that must be shown in order. */
  totalSteps: number;
  /** Steps already completed in order. */
  completedSteps: number;
  /** Panel index the recognizer expects next, or null when nothing is expected. */
  expectedPanelIndex: number | null;
  /** 0..1 continuous hold progress for the current step. */
  holdProgress: number;
  completed: boolean;
  phase?: OrderedStepPhase;
}

export interface OrderedStepViewModel {
  /** Short visible label, e.g. "Алхам 1/2" or "Бүх алхам бэлэн". */
  label: string;
  /** One sentence of guidance. */
  detail: string;
  /** 0..100 for a progress element. */
  percent: number;
  /** 1-based step number, or totalSteps when complete. */
  stepNumber: number;
  completed: boolean;
}

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

/**
 * Build a UI model from sequence state. Returns null for a normal, single-panel
 * mimic target so callers can leave the existing UI untouched.
 */
export function orderedStepViewModel(
  progress: OrderedStepProgress | null,
  panelLabels: readonly string[] = [],
): OrderedStepViewModel | null {
  if (!progress) return null;
  const total = Math.floor(progress.totalSteps);
  if (!Number.isFinite(total) || total < 2) return null;
  const completedSteps = clamp(Math.floor(progress.completedSteps), 0, total);
  const completed = progress.completed || completedSteps >= total;
  const stepNumber = completed ? total : Math.min(total, completedSteps + 1);
  const hold = Number.isFinite(progress.holdProgress) ? clamp(progress.holdProgress, 0, 1) : 0;
  const percent = completed ? 100 : Math.round(((completedSteps + hold) / total) * 100);
  const expectedLabel =
    progress.expectedPanelIndex !== null ? panelLabels[progress.expectedPanelIndex] : undefined;

  if (completed) {
    return {
      label: `${total}/${total} алхам бэлэн`,
      detail: "Дараалсан байрлал бүрэн ажиглагдлаа.",
      percent: 100,
      stepNumber,
      completed: true,
    };
  }

  const detail = expectedLabel
    ? `Дараагийн байрлал: ${expectedLabel}.`
    : progress.phase === "awaiting-next"
      ? "Дараагийн байрлалыг хүлээж байна."
      : "Байрлалаа тогтвортой бариарай.";

  return {
    label: `Алхам ${stepNumber}/${total}`,
    detail,
    percent,
    stepNumber,
    completed: false,
  };
}
