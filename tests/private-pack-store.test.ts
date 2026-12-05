import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { ThumbUrlCache } from "../src/private-pack/blob-cache";
import { PackStorageFullError, PackStore, asStorageError, type PackMeta } from "../src/private-pack/store";
import { FEATURE_MODEL } from "../src/vision/features";

function meta(sha: string, status: PackMeta["status"] = "meme"): PackMeta {
  return {
    sha,
    status,
    name: status === "meme" ? `Мем ${sha}` : "",
    createdAt: 1_700_000_000_000,
    featureModel: FEATURE_MODEL,
    extractorVersion: "private-pack-1",
    width: 480,
    height: 320,
    hash: [1, 2],
    mirror: [3, 4],
    categories: ["head"],
    features: status === "meme" ? { signals: { smile: 0.8 }, weights: { smile: 1.2 }, required: ["smile"], coverageMin: 0.5, similarityMin: 0.56, quality: 0.9 } : null,
    thumbType: status === "meme" ? "image/webp" : "",
    bytes: 100,
  };
}

const bytes = (n: number) => new Uint8Array([n, n + 1, n + 2]).buffer;

describe("PackStore", () => {
  it("stores metadata and thumbnails, and reads them back", async () => {
    const store = await PackStore.open(new IDBFactory());
    await store.write(meta("aa"), { sha: "aa", type: "image/webp", data: bytes(7) });
    const all = await store.readAllMeta();
    expect(all.map((m) => m.sha)).toEqual(["aa"]);
    expect(all[0]).not.toHaveProperty("data");
    const thumb = await store.readThumb("aa");
    expect(thumb?.type).toBe("image/webp");
    expect(Array.from(new Uint8Array(thumb!.data))).toEqual([7, 8, 9]);
    store.close();
  });

  it("a tombstone has no thumbnail and replaces an earlier one", async () => {
    const store = await PackStore.open(new IDBFactory());
    await store.write(meta("bb"), { sha: "bb", type: "image/webp", data: bytes(1) });
    await store.write(meta("bb", "duplicate"), null);
    expect(await store.readThumb("bb")).toBeUndefined();
    expect((await store.readAllMeta())[0]?.status).toBe("duplicate");
    store.close();
  });

  it("keeps the pack across a reopen, as after a page reload", async () => {
    const factory = new IDBFactory();
    const first = await PackStore.open(factory);
    await first.write(meta("cc"), { sha: "cc", type: "image/webp", data: bytes(2) });
    first.close();
    const second = await PackStore.open(factory);
    expect((await second.readAllMeta()).map((m) => m.sha)).toEqual(["cc"]);
    second.close();
  });

  it("clear removes every record and thumbnail", async () => {
    const store = await PackStore.open(new IDBFactory());
    await store.write(meta("dd"), { sha: "dd", type: "image/webp", data: bytes(3) });
    await store.clear();
    expect(await store.readAllMeta()).toEqual([]);
    expect(await store.readThumb("dd")).toBeUndefined();
    store.close();
  });

  it("maps a quota error to a clear storage-full error and passes other errors through", () => {
    const quota = Object.assign(new Error("full"), { name: "QuotaExceededError" });
    expect(asStorageError(quota)).toBeInstanceOf(PackStorageFullError);
    expect((asStorageError(quota) as Error).message).toContain("хүрэлцэхгүй");
    const other = new Error("boom");
    expect(asStorageError(other)).toBe(other);
  });
});

describe("ThumbUrlCache", () => {
  function cache(max: number, missing: string[] = []) {
    const loads: string[] = [];
    const revoked: string[] = [];
    let n = 0;
    const c = new ThumbUrlCache(
      async (sha) => {
        loads.push(sha);
        return missing.includes(sha) ? null : new Blob([sha]);
      },
      max,
      () => `blob:test/${++n}`,
      (url) => revoked.push(url),
    );
    return { c, loads, revoked };
  }

  it("loads each thumbnail once even when requested twice at the same time", async () => {
    const { c, loads } = cache(12);
    const [a, b] = await Promise.all([c.url("x"), c.url("x")]);
    expect(a).toBe(b);
    expect(loads).toEqual(["x"]);
  });

  it("evicts the least recently used URL and revokes it", async () => {
    const { c, revoked } = cache(2);
    const first = await c.url("a");
    await c.url("b");
    expect(c.peek("a")).toBe(first); // touch a, so b becomes the oldest
    await c.url("c");
    expect(revoked).toEqual(["blob:test/2"]);
    expect(c.size).toBe(2);
    expect(c.peek("a")).not.toBeNull();
  });

  it("returns null for a missing thumbnail and creates no URL", async () => {
    const { c } = cache(12, ["gone"]);
    expect(await c.url("gone")).toBeNull();
    expect(c.size).toBe(0);
  });

  it("clear revokes every URL", async () => {
    const { c, revoked } = cache(12);
    await c.url("p");
    await c.url("q");
    c.clear();
    expect(revoked.sort()).toEqual(["blob:test/1", "blob:test/2"]);
    expect(c.size).toBe(0);
  });
});
