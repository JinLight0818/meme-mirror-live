import versions from "./asset-versions.json";

type FetchLike = typeof fetch;
const cacheName = "meme-mirror-vision-assets-v1";
const wasmInFlight = new Map<string, Promise<ArrayBuffer>>();
let installed = false;
let originalFetch: FetchLike | null = null;

function absolute(url: string): string {
  return new URL(url, globalThis.location.href).href;
}

async function sha256(buffer: ArrayBuffer): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Version keys and validate persistent bytes against the build's SHA-256.
 * Cache Storage is optional: blocked storage, private mode and quota errors
 * must not prevent the normal network path from working.
 */
export async function fetchVisionAsset(url: string, version: string, fetcher: FetchLike = fetch): Promise<ArrayBuffer> {
  const assetUrl = absolute(url);
  const key = new URL(assetUrl);
  key.searchParams.set("__meme_mirror_sha256", version);
  let storage: Cache | null = null;
  try {
    if (globalThis.crypto?.subtle && globalThis.caches) storage = await caches.open(cacheName);
  } catch {
    // Storage can be unavailable even when the API exists.
  }
  if (storage) {
    try {
      const cached = await storage.match(key.href);
      if (cached) {
        const bytes = await cached.arrayBuffer();
        if (await sha256(bytes) === version) return bytes;
        await storage.delete(key.href);
      }
    } catch {
      storage = null;
    }
  }
  // The same versioned URL also prevents a stale HTTP cache from serving an
  // older deployment after the model or WASM changes at a stable path.
  const response = await fetcher(key.href);
  if (!response.ok) throw new Error(`Asset fetch failed: HTTP ${response.status} (${assetUrl})`);
  const bytes = await response.arrayBuffer();
  const actual = await sha256(bytes);
  if (actual !== null && actual !== version) throw new Error(`Asset SHA-256 mismatch: ${assetUrl}`);
  if (storage && actual === version) {
    try {
      await storage.put(key.href, new Response(bytes));
    } catch {
      // Quota and cache permission failures do not block inference.
    }
  }
  return bytes;
}

/** Coalesce the three MediaPipe graph fetches and use the persistent cache. */
export function installWasmFetchCache(target: { fetch: FetchLike }): void {
  if (installed) return;
  installed = true;
  const original = target.fetch.bind(target);
  originalFetch = original;
  target.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    const name = new URL(url, globalThis.location.href).pathname.split("/").pop() as keyof typeof versions;
    if (method !== "GET" || !/^vision_wasm_(module_)?internal\.wasm$/.test(name) || !versions[name]) {
      return original(input, init);
    }
    const key = absolute(url);
    let pending = wasmInFlight.get(key);
    if (!pending) {
      pending = fetchVisionAsset(key, versions[name], original);
      void pending.catch(() => wasmInFlight.delete(key));
      wasmInFlight.set(key, pending);
    }
    return pending.then((buffer) => new Response(buffer, { headers: { "content-type": "application/wasm" } }));
  }) as FetchLike;
}

/** Start the binary request while the three model downloads are in flight. */
export async function prefetchWasm(url: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`WASM fetch failed: HTTP ${response.status}`);
  await response.arrayBuffer();
}

export function startModelFetches(root: string): {
  face: Promise<ArrayBuffer>; pose: Promise<ArrayBuffer>; hand: Promise<ArrayBuffer>;
} {
  const start = (name: "face_landmarker.task" | "pose_landmarker_lite.task" | "hand_landmarker.task") => {
    const promise = fetchVisionAsset(`${root}models/${name}`, versions[name]);
    // A later model can fail while an earlier graph is still initializing.
    void promise.catch(() => {});
    return promise;
  };
  return { face: start("face_landmarker.task"), pose: start("pose_landmarker_lite.task"), hand: start("hand_landmarker.task") };
}

/** Release the in-memory WASM buffer when the runtime is disposed. */
export function clearWasmFetchCache(target: { fetch: FetchLike }): void {
  wasmInFlight.clear();
  if (installed && originalFetch) target.fetch = originalFetch;
  installed = false;
  originalFetch = null;
}
