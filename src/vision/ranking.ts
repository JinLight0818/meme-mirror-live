import { RANKING } from "../config";
import { isCommunityTemplate } from "../community-pack";
import type { SearchResult } from "../types";

/**
 * Ranking points: the true score, plus the verified bonus for every meme that is
 * not from the community pack. Without a bonus, this is the score.
 */
export function rankPoints(result: SearchResult): number {
  return result.rankScore ?? result.score;
}

export function resultKey(result: SearchResult): string {
  return `${result.template.id}:${result.panelIndex}`;
}

/**
 * One ranking for every eligible candidate. `groups` are in tie-break order
 * (scene, verified, community): on a tie the earlier group stays first.
 */
export function rankCandidates(
  groups: readonly (readonly SearchResult[])[],
  bonus: number = RANKING.verifiedBonus,
): SearchResult[] {
  const all: SearchResult[] = [];
  for (const group of groups) {
    for (const result of group) {
      all.push({ ...result, rankScore: result.score + (isCommunityTemplate(result.template) ? 0 : bonus) });
    }
  }
  all.sort((a, b) => rankPoints(b) - rankPoints(a));
  return all.slice(0, RANKING.poolSize);
}

/**
 * Among the candidates within `band` ranking points of the top, the first one not
 * shown in the last `windowMs` leads. The order of the rest is kept, and nothing
 * moves when the top is itself fresh or no band-mate is. This only chooses the
 * candidate; the stabilizer still decides whether the screen switches.
 */
export function diversify(
  ranked: readonly SearchResult[],
  shownAt: ReadonlyMap<string, number>,
  now: number,
  band: number = RANKING.diversityBand,
  windowMs: number = RANKING.diversityWindowMs,
): SearchResult[] {
  if (ranked.length < 2) return [...ranked];
  const top = rankPoints(ranked[0]);
  const fresh = ranked.find((result) => {
    if (rankPoints(result) < top - band) return false;
    const at = shownAt.get(resultKey(result));
    return at === undefined || now - at >= windowMs;
  });
  if (!fresh || fresh === ranked[0]) return [...ranked];
  return [fresh, ...ranked.filter((result) => result !== fresh)];
}

/** Records the meme on screen this frame, so the diversity rule can see it. */
export function markShown(shownAt: Map<string, number>, shown: SearchResult | null, now: number): void {
  if (shown) shownAt.set(resultKey(shown), now);
}
