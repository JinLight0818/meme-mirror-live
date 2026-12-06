import { describe, expect, it } from "vitest";
import type { MemeTemplate, SearchResult } from "../src/types";
import { rankCandidates } from "../src/vision/ranking";
import { CameraVectorCatalog } from "../src/vision/vector-catalog";
import { VECTOR_SIZE } from "../src/vision/engine-v2/vector";

const base = Float32Array.from({ length: VECTOR_SIZE }, (_, i) => 0.5 + 0.4 * Math.sin(i * 0.37));

/** The base vector with a deterministic perturbation; a larger `noise` lowers the raw score. */
function variant(noise: number, seed: number): Float32Array {
  const vector = Float32Array.from(base);
  for (let i = 0; i < VECTOR_SIZE; i++) vector[i] += noise * Math.cos((i + 1) * seed);
  return vector;
}

const template = (id: string) => ({ id, name: id, modes: ["find"], panels: [] }) as unknown as MemeTemplate;

describe("camera vector catalog pool", () => {
  // Six community memes match the query closely; one verified meme matches less well, so it is
  // seventh on raw score and a verified bonus must be able to move it up.
  const rows = [
    ...[1, 2, 3, 4, 5, 6].map((seed) => ({ id: `imgflip-${seed}`, vector: variant(0.001, seed) })),
    { id: "verified-meme", vector: variant(0.05, 7) },
  ];
  const templates = rows.map(({ id }) => template(id));
  const catalog = new CameraVectorCatalog(rows, templates);

  it("a raw top-N search can drop a verified meme, so the pool must not be cut before the bonus", () => {
    expect(catalog.search(base, 6).map((r) => r.template.id)).not.toContain("verified-meme");
    expect(catalog.search(base, catalog.size).map((r) => r.template.id)).toContain("verified-meme");
  });

  it("a verified meme that was cut from a raw top-N pool wins with a bonus that covers the gap", () => {
    const all: SearchResult[] = catalog.search(base, catalog.size);
    const verified = all.find((r) => r.template.id === "verified-meme")!;
    const community = all.filter((r) => r.template.id.startsWith("imgflip-"));
    const gap = (community[0].rankScore ?? community[0].score) - (verified.rankScore ?? verified.score);
    expect(gap).toBeGreaterThan(0);
    const bonus = Math.ceil(gap) + 1;
    expect(bonus).toBeLessThanOrEqual(20);
    const ranked = rankCandidates([[verified], community], bonus);
    expect(ranked[0].template.id).toBe("verified-meme");
    // A community meme never gets the bonus, so the community order is unchanged.
    const kept = ranked.filter((r) => r.template.id.startsWith("imgflip-")).map((r) => r.template.id);
    expect(kept).toEqual(community.slice(0, kept.length).map((r) => r.template.id));
  });
});
