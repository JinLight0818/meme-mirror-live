#!/usr/bin/env node
/** Download the public, licensed holdout photos into ignored data/raw/holdout
 * and write the local manifest used by scripts/evaluate-mimic.mjs. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = JSON.parse(readFileSync(join(root, "data/eval/holdout-public.json"), "utf8"));
const outDir = join(root, "data/raw/holdout");
mkdirSync(outDir, { recursive: true });
const clips = [];
for (const clip of source.clips) {
  const target = join(outDir, `${clip.id}.jpg`);
  if (!existsSync(target)) {
    const res = await fetch(clip.source.image, { redirect: "follow", headers: { "user-agent": "meme-mirror-live/0.2" } });
    if (!res.ok) throw new Error(`${clip.id}: HTTP ${res.status}`);
    writeFileSync(target, Buffer.from(await res.arrayBuffer()));
  }
  clips.push({
    ...clip,
    frames: [`../../raw/holdout/${clip.id}.jpg`],
    source: { ...clip.source, sha256: createHash("sha256").update(readFileSync(target)).digest("hex") },
  });
}
const local = {
  dataset: source.dataset,
  note: source.note,
  consent: "Public licensed photos; not human recordings and not a human-subject study.",
  clips,
};
const out = join(root, "data/eval/local/holdout-local.json");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(local, null, 1));
console.log(out);
