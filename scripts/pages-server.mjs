import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

/**
 * Serve dist/ under the same /<repo>/ prefix GitHub Pages uses. This is the
 * production-subpath test; Vite preview alone serves at the domain root.
 */
export async function startPagesServer({ dist = resolve("dist"), base = "/meme-mirror-live/", port = 4173 } = {}) {
  if (!existsSync(join(dist, "index.html"))) throw new Error(`No production build at ${dist}. Run npm run build.`);
  const prefix = base.endsWith("/") ? base : `${base}/`;
  const distRoot = resolve(dist);
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      let pathname = decodeURIComponent(url.pathname);
      if (!pathname.startsWith(prefix)) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end(`Not found. This build is served under ${prefix}`);
        return;
      }
      let rel = pathname.slice(prefix.length);
      if (!rel || rel.endsWith("/")) rel += "index.html";
      const safe = normalize(rel).replace(/^(\.\.[/\\])+/, "");
      let file = join(distRoot, safe);
      if (file !== distRoot && !file.startsWith(`${distRoot}${sep}`)) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      if (!existsSync(file) || !statSync(file).isFile()) {
        // Single-page fallback, like GitHub Pages for unknown routes.
        file = join(distRoot, "index.html");
      }
      const ext = extname(file).toLowerCase();
      const type = MIME[ext] || "application/octet-stream";
      // Hashed JS/CSS and versioned model/WASM/media files are safe to cache.
      // HTML and JSON stay revalidated so a new deploy is visible immediately.
      const cacheable = [".js", ".css", ".webp", ".png", ".wasm", ".task", ".svg", ".ico"].includes(ext);
      res.writeHead(200, {
        "content-type": type,
        "cache-control": cacheable ? "public, max-age=31536000, immutable" : "no-cache",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      createReadStream(file).pipe(res);
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end(String(e));
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  return {
    url: `http://127.0.0.1:${actualPort}${prefix}`,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}
