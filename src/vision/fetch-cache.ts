type FetchLike = typeof fetch;

const cache = new Map<string, Promise<ArrayBuffer>>();
let installed = false;
let originalFetch: FetchLike | null = null;

/**
 * MediaPipe Tasks creates one GraphRunner per landmarker. Each runner fetches
 * the same 14 MB WASM binary again, even though the response is cacheable.
 * Coalesce those identical same-origin fetches so a cold camera start pulls the
 * binary once. This does not touch model files, images, or any other request.
 */
export function installWasmFetchCache(target: { fetch: FetchLike }): void {
  if (installed) return;
  installed = true;
  const original = target.fetch.bind(target);
  originalFetch = original;
  target.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    if (method !== "GET" || !/\/vision_wasm_(module_)?internal\.wasm(\?|$)/.test(url)) {
      return original(input, init);
    }
    let pending = cache.get(url);
    if (!pending) {
      pending = original(input, init).then(async (response) => {
        if (!response.ok) throw new Error(`WASM fetch failed: HTTP ${response.status}`);
        return response.arrayBuffer();
      });
      pending.catch(() => cache.delete(url));
      cache.set(url, pending);
    }
    return pending.then(
      (buffer) =>
        new Response(buffer, {
          status: 200,
          headers: { "content-type": "application/wasm" },
        }),
    );
  }) as FetchLike;
}

/** Release the cached 14 MB WASM buffer when the runtime is disposed. */
export function clearWasmFetchCache(target: { fetch: FetchLike }): void {
  cache.clear();
  if (installed && originalFetch) target.fetch = originalFetch;
  installed = false;
  originalFetch = null;
}
