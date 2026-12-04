import { createHash, webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchVisionAsset } from "../src/vision/fetch-cache";
import { summarizeDelegates } from "../src/vision/delegate";

const hash = (data: string) => createHash("sha256").update(data).digest("hex");

afterEach(() => vi.unstubAllGlobals());

describe("versioned vision asset cache", () => {
  it("reuses verified bytes, replaces corrupt entries and separates versions", async () => {
    vi.stubGlobal("location", new URL("https://example.test/meme-mirror-live/"));
    vi.stubGlobal("crypto", webcrypto);
    const entries = new Map<string, Response>();
    const storage = {
      match: async (key: string) => entries.get(key)?.clone(),
      put: async (key: string, value: Response) => { entries.set(key, value.clone()); },
      delete: async (key: string) => entries.delete(key),
    };
    vi.stubGlobal("caches", { open: async () => storage });
    const fetcher = vi.fn(async () => new Response("first"));
    const url = "/models/face.task";
    const version = hash("first");
    await fetchVisionAsset(url, version, fetcher as unknown as typeof fetch);
    await fetchVisionAsset(url, version, fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const key = [...entries.keys()][0];
    entries.set(key, new Response("corrupt"));
    await fetchVisionAsset(url, version, fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const nextFetcher = vi.fn(async () => new Response("second"));
    await fetchVisionAsset(url, hash("second"), nextFetcher as unknown as typeof fetch);
    expect(entries.size).toBe(2);
    expect(nextFetcher).toHaveBeenCalledTimes(1);
    await expect(fetchVisionAsset(url, hash("other"), nextFetcher as unknown as typeof fetch)).rejects.toThrow("SHA-256 mismatch");
  });

  it.each(["blocked", "quota"])("uses the network when storage is %s", async (failure) => {
    vi.stubGlobal("location", new URL("https://example.test/"));
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("caches", { open: async () => {
      if (failure === "blocked") throw new Error("denied");
      return { match: async () => undefined, put: async () => { throw new Error("quota"); } };
    } });
    const fetcher = vi.fn(async () => new Response("network"));
    const data = await fetchVisionAsset("/models/face.task", hash("network"), fetcher as unknown as typeof fetch);
    expect(new TextDecoder().decode(data)).toBe("network");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("backend diagnostics", () => {
  it("reports all successfully loaded models", () => {
    expect(summarizeDelegates(new Set(["GPU"]))).toBe("GPU");
    expect(summarizeDelegates(new Set(["CPU"]))).toBe("CPU");
    expect(summarizeDelegates(new Set(["GPU", "CPU"]))).toBe("mixed");
  });
});
