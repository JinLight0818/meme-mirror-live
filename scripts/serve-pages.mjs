#!/usr/bin/env node
import { startPagesServer } from "./pages-server.mjs";

const base = process.env.BASE_PATH || "/meme-mirror-live/";
const port = Number(process.env.PORT || 4173);
const server = await startPagesServer({ base, port });
console.log(`Production build under GitHub Pages subpath:\n  ${server.url}\nCtrl+C to stop.`);
