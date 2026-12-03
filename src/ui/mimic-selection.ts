import { pickMimicTarget, type MimicFraming } from "../vision/matcher";
import type { MemeTemplate, SearchIndex } from "../types";

export interface MimicPick {
  target: MemeTemplate;
  /** IDs to carry into the next pick. */
  recentIds: string[];
}

/**
 * Pick a mimic target without repeating an ID until the eligible pool has
 * been used. `pickMimicTarget` already prefers fresh targets, but with a
 * small catalog it falls back to the full pool; this wrapper detects that
 * fallback, starts a new cycle, and still avoids the meme that is currently
 * on screen.
 */
export function pickNonRepeatingMimic(
  index: SearchIndex,
  recentIds: readonly string[],
  framing: MimicFraming,
  random: () => number = Math.random,
): MimicPick | null {
  let recent = recentIds.slice(-30);
  let target = pickMimicTarget(index, recent, framing, random);
  if (!target) return null;

  if (recent.includes(target.id)) {
    const previousId = recent[recent.length - 1];
    recent = previousId ? [previousId] : [];
    target = pickMimicTarget(index, recent, framing, random);
    if (!target) return null;
  }

  recent.push(target.id);
  return { target, recentIds: recent.slice(-30) };
}
