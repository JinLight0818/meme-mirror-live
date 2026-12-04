export interface CachedHands<T> {
  hands: T[];
  /** Age of `hands` at the frame that read them; 0 when there are none. */
  ageMs: number;
}

/**
 * Hand landmarks from the last successful hand-model run. Frames that skip the
 * hand model reuse them and report their true age, so quality can fade stale
 * hands. A failed run stores nothing, so its frame still ages the old hands.
 */
export class HandCache<T> {
  private hands: T[] = [];
  private capturedAt: number | null = null;

  store(hands: T[], capturedAt: number): void {
    this.hands = hands;
    this.capturedAt = capturedAt;
  }

  read(now: number, maxAgeMs: number): CachedHands<T> {
    if (this.capturedAt === null || !this.hands.length) return { hands: [], ageMs: 0 };
    const ageMs = Math.max(0, now - this.capturedAt);
    if (ageMs > maxAgeMs) {
      this.clear();
      return { hands: [], ageMs: 0 };
    }
    return { hands: this.hands, ageMs };
  }

  clear(): void {
    this.hands = [];
    this.capturedAt = null;
  }
}
