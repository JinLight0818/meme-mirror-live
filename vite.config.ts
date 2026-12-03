import { defineConfig } from "vite";

// GitHub Pages serves a project site under /<repo>/. Local dev stays at /.
// Override for a custom base path or a user site with BASE_PATH=/.
const base = process.env.BASE_PATH || "/meme-mirror-live/";

export default defineConfig(({ command }) => ({
  base: command === "build" ? base : "/",
  server: { port: 5173, strictPort: false },
  preview: { port: 4173, strictPort: false },
  worker: { format: "iife" },
  build: {
    target: "es2022",
    assetsInlineLimit: 4096,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
}));
