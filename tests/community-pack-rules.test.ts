import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The committed community pack obeys the build rules, checked on the committed files, so a pack.json
 * that was not rebuilt after a rule change fails here. The rules live in scripts/build-community-pack.mjs.
 */
const read = (path: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"));

const signals = read("../src/signals.json") as Record<string, { characteristic?: number }>;
const pack = read("../public/data/pack.json") as {
  items: { id: string; features: { signals: Record<string, number> } }[];
};
const removals = read("../public/data/removals.json") as { removed: { id: string }[] };

describe("community pack build rules (committed files)", () => {
  it("every item has at least two reference signals at or above their characteristic", () => {
    expect(pack.items.length).toBeGreaterThan(0);
    for (const item of pack.items) {
      const count = Object.entries(signals).filter(([key, def]) => {
        const value = item.features.signals[key];
        return typeof value === "number" && value >= (def.characteristic ?? 0.5);
      }).length;
      expect(count, item.id).toBeGreaterThanOrEqual(2);
    }
  });

  it("no item is listed in removals.json", () => {
    const removed = new Set(removals.removed.map((r) => r.id));
    for (const item of pack.items) expect(removed.has(item.id), item.id).toBe(false);
  });
});
