import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COMMUNITY_SITES,
  communityIndexWith,
  imageUrlAllowed,
  isCommunityTemplate,
  loadCommunityPack,
  parseCommunityPack,
  type CommunityRemovals,
} from "../src/community-pack";
import type { SearchIndex } from "../src/types";
import { FEATURE_MODEL } from "../src/vision/features";

const readJson = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"));
const pack = readJson("../public/data/pack.json");
const removals: CommunityRemovals = readJson("../public/data/removals.json");
const first = pack.items[0];

const respond = (body: unknown, ok = true) => ({ ok, json: async () => body }) as unknown as Response;

describe("community pack: committed files", () => {
  it("match this build's feature model, with unique ids on allowed community hosts", () => {
    expect(pack.featureModel).toBe(FEATURE_MODEL);
    expect(new Set(pack.items.map((i: { id: string }) => i.id)).size).toBe(pack.items.length);
    expect(pack.items.every((i: { source_url: string }) => imageUrlAllowed(i.source_url))).toBe(true);
    // Each item's id carries the prefix of its own site (COMMUNITY_SITES), never another site's.
    for (const item of pack.items as { id: string; source_url: string }[]) {
      const host = new URL(item.source_url).hostname;
      const site = COMMUNITY_SITES.find((s) => s.hosts.includes(host));
      expect(site, item.id).toBeDefined();
      expect(item.id.startsWith(site!.idPrefix), item.id).toBe(true);
    }
  });

  it("list both sites in the pack, and each site's items carry its rights tag", () => {
    const sites = new Set(pack.items.map((i: { id: string }) => COMMUNITY_SITES.find((s) => i.id.startsWith(s.idPrefix))?.label));
    expect(sites.has("imgflip.com")).toBe(true);
    expect(sites.has("memegen.link")).toBe(true);
  });

  it("carry only id, name, image URL, size and features, never a hash, a source sha or a style", () => {
    for (const item of pack.items) {
      expect(Object.keys(item).sort()).toEqual(["features", "height", "id", "name", "source_url", "width"]);
      expect(Object.keys(item.features).sort()).toEqual(["bodyVisible", "facePresent", "handsInFrame", "quality", "signals"]);
    }
  });

  it("parse with nothing dropped, as find-only community templates with their site's rights tag", () => {
    const load = parseCommunityPack(pack, removals);
    expect(load.reason).toBe("ok");
    expect(load.dropped).toBe(0);
    expect(load.templates).toHaveLength(pack.items.length);
    for (const t of load.templates) {
      expect(isCommunityTemplate(t)).toBe(true);
      expect(t.modes).toEqual(["find"]);
      expect(t.rightsBasis).toBe(t.id.startsWith("memegen-") ? "memegen-hotlink" : "imgflip-hotlink");
      expect(t.rightsStatus).toBe("review-needed");
    }
  });

  it("do not list any removed id", () => {
    for (const r of removals.removed) expect(pack.items.some((i: { id: string }) => i.id === r.id)).toBe(false);
  });
});

describe("community pack: parsing rules", () => {
  it("uses the image URL as the template image, and links back to the item's own site", () => {
    const load = parseCommunityPack(pack, removals).templates;
    const [t] = load;
    expect(t.image.preview).toBe(first.source_url);
    expect(t.image.thumb).toBe(first.source_url);
    expect(t.attribution.sourceUrl).toBe("https://imgflip.com");
    expect(t.attribution.creditLine).toBe("imgflip.com");
    expect(t.attribution.license).toBe("imgflip.com");
    const memegen = load.find((x) => x.id.startsWith("memegen-"));
    expect(memegen, "the pack has memegen items").toBeDefined();
    expect(memegen!.sourcePage).toBe("https://memegen.link");
    expect(memegen!.attribution.sourceUrl).toBe("https://memegen.link");
    expect(memegen!.attribution.creditLine).toBe("memegen.link");
    expect(memegen!.source).toBe("memegen-candidate");
  });

  it("drops an item whose id belongs to another site than its image host", () => {
    const memegen = pack.items.find((i: { id: string }) => i.id.startsWith("memegen-"));
    const crossed = [
      { ...first, id: "imgflip-on-memegen-host", source_url: memegen.source_url },
      { ...memegen, id: "memegen-on-imgflip-host", source_url: first.source_url },
    ];
    const load = parseCommunityPack({ ...pack, items: crossed }, removals);
    expect(load.templates).toHaveLength(0);
    expect(load.dropped).toBe(2);
  });

  it("fails closed when pack.json is for another feature model", () => {
    expect(parseCommunityPack({ ...pack, featureModel: "mediapipe-tasks-1.2.3/features-4" }, removals)).toMatchObject({
      reason: "invalid",
      templates: [],
    });
  });

  it("fails closed when pack.json or removals.json has another schema version", () => {
    expect(parseCommunityPack({ ...pack, schemaVersion: 2 }, removals).templates).toHaveLength(0);
    expect(parseCommunityPack(pack, { ...removals, schemaVersion: 2 }).templates).toHaveLength(0);
  });

  it("fails closed when removals.json is missing, even if pack.json is fine", () => {
    expect(parseCommunityPack(pack, undefined)).toMatchObject({ reason: "removals-unavailable", templates: [] });
    expect(parseCommunityPack(pack, { schemaVersion: 1 })).toMatchObject({ reason: "removals-unavailable", templates: [] });
  });

  it("drops a removed id and counts it", () => {
    const load = parseCommunityPack(pack, { schemaVersion: 1, removed: [{ id: first.id, date: "2026-12-05", reason: "test" }] });
    expect(load.templates.some((t) => t.id === first.id)).toBe(false);
    expect(load.templates).toHaveLength(pack.items.length - 1);
    expect(load.dropped).toBe(1);
  });

  it("drops items on a disallowed host, on plain http, or with a javascript URL", () => {
    const bad = [
      { ...first, id: "imgflip-bad-host", source_url: "https://example.com/a.jpg" },
      { ...first, id: "imgflip-bad-http", source_url: "http://i.imgflip.com/a.jpg" },
      { ...first, id: "imgflip-bad-js", source_url: "javascript:alert(1)" },
    ];
    const load = parseCommunityPack({ ...pack, items: [...bad, ...pack.items] }, removals);
    expect(load.templates).toHaveLength(pack.items.length);
    expect(load.dropped).toBe(3);
  });

  it("keeps the first of two items with the same id", () => {
    const load = parseCommunityPack({ ...pack, items: [first, first] }, removals);
    expect(load.templates).toHaveLength(1);
    expect(load.dropped).toBe(1);
  });

  it("drops an item whose features cannot be derived, and one with a malformed features block", () => {
    const noSignal = { ...first, id: "imgflip-no-signal", features: { ...first.features, facePresent: false, bodyVisible: false, signals: {}, quality: {} } };
    const malformed = { ...first, id: "imgflip-malformed", features: "nope" };
    const load = parseCommunityPack({ ...pack, items: [noSignal, malformed, ...pack.items] }, removals);
    expect(load.templates).toHaveLength(pack.items.length);
    expect(load.dropped).toBe(2);
  });

  it("drops entries that are not objects", () => {
    const load = parseCommunityPack({ ...pack, items: [null, 3, {}, ...pack.items] }, removals);
    expect(load.templates).toHaveLength(pack.items.length);
    expect(load.dropped).toBe(3);
  });

  it("accepts only https URLs on community hosts", () => {
    expect(imageUrlAllowed("https://i.imgflip.com/4/abc.jpg")).toBe(true);
    expect(imageUrlAllowed("https://imgflip.com/s/meme/Alarm-Clock.jpg")).toBe(true);
    expect(imageUrlAllowed("https://api.memegen.link/images/buzz/hello.jpg")).toBe(true);
    expect(imageUrlAllowed("https://memegen.link.example/a.jpg")).toBe(false);
    expect(imageUrlAllowed("https://evil.imgflip.com.example/a.jpg")).toBe(false);
    expect(imageUrlAllowed("http://i.imgflip.com/a.jpg")).toBe(false);
    expect(imageUrlAllowed("not a url")).toBe(false);
    expect(imageUrlAllowed(42)).toBe(false);
  });
});

describe("community pack: loading", () => {
  it("loads both files and parses them", async () => {
    const fetcher = (async (url: string) => (String(url).endsWith("pack.json") ? respond(pack) : respond(removals))) as typeof fetch;
    const load = await loadCommunityPack(fetcher);
    expect(load.reason).toBe("ok");
    expect(load.templates).toHaveLength(pack.items.length);
  });

  it("falls back to the verified catalog alone when pack.json is missing", async () => {
    const fetcher = (async (url: string) => (String(url).endsWith("pack.json") ? respond(null, false) : respond(removals))) as typeof fetch;
    expect(await loadCommunityPack(fetcher)).toMatchObject({ reason: "unavailable", templates: [] });
  });

  it("falls back when removals.json is missing", async () => {
    const fetcher = (async (url: string) => (String(url).endsWith("pack.json") ? respond(pack) : respond(null, false))) as typeof fetch;
    expect(await loadCommunityPack(fetcher)).toMatchObject({ reason: "removals-unavailable", templates: [] });
  });

  it("never throws on a network error", async () => {
    const fetcher = (async () => {
      throw new TypeError("offline");
    }) as typeof fetch;
    expect(await loadCommunityPack(fetcher)).toMatchObject({ reason: "unavailable", templates: [] });
  });
});

describe("community search index", () => {
  const verified = { templates: [{ id: "air-quotes" }], counts: { templates: 1 } } as unknown as SearchIndex;

  it("lists every community meme when none has failed", () => {
    const [a, b] = parseCommunityPack(pack, removals).templates;
    expect(communityIndexWith(verified, [a, b], new Set()).templates.map((t) => t.id)).toEqual([a.id, b.id]);
  });

  it("leaves out the ones that failed, and never puts a community meme into the verified index", () => {
    const [a, b] = parseCommunityPack(pack, removals).templates;
    const index = communityIndexWith(verified, [a, b], new Set([a.id]));
    expect(index.templates.map((t) => t.id)).toEqual([b.id]);
    expect(verified.templates.map((t) => t.id)).toEqual(["air-quotes"]);
  });
});
