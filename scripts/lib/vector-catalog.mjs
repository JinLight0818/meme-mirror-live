import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsv } from "./pack-csv.mjs";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function vectorSources(publicDir, manifestPath, imagesDir) {
  const indexBytes = readFileSync(join(publicDir, "data/index.json"));
  const packBytes = readFileSync(join(publicDir, "data/pack.json"));
  const manifestBytes = readFileSync(manifestPath);
  const catalog = JSON.parse(indexBytes);
  const pack = JSON.parse(packBytes);
  const { removed } = JSON.parse(readFileSync(join(publicDir, "data/removals.json")));
  const removedIds = new Set(removed.map(({ id }) => id));
  const localBySource = new Map(parseCsv(manifestBytes.toString())
    .filter((row) => row["kept/rejected"] === "kept")
    .map((row) => [`${row.slug}\0${row.source_url}`, row]));

  const verified = catalog.templates.flatMap(({ id, references }) => references.map((ref) => ({
    id,
    referenceId: ref.id,
    path: join(publicDir, ref.image.preview),
    sourceSha256: ref.image.sha256,
    mime: "image/webp",
  })));
  const community = pack.items.filter(({ id }) => !removedIds.has(id)).map((item) => {
    const slug = /^(?:imgflip|memegen)-([a-z0-9_-]+)$/.exec(item.id)?.[1];
    const local = localBySource.get(`${slug}\0${item.source_url}`);
    if (!slug || !local) {
      throw new Error(`No matching source in the collector manifest for ${item.id}`);
    }
    return {
      id: item.id,
      path: join(imagesDir, `${slug}.jpg`),
      sourceSha256: local.sha256,
      mime: "image/jpeg",
    };
  });
  const jobs = [...verified, ...community];
  const keys = new Set();
  for (const job of jobs) {
    const key = `${job.id}/${job.referenceId ?? ""}`;
    if (keys.has(key)) throw new Error(`Duplicate vector input ${key}`);
    keys.add(key);
  }
  return {
    jobs,
    inventory: {
      verified: verified.length,
      community: community.length,
      references: jobs.length,
      indexSha256: sha256(indexBytes),
      packSha256: sha256(packBytes),
      sourceManifestSha256: sha256(manifestBytes),
    },
  };
}

export function sourceBytes(job) {
  const bytes = readFileSync(job.path);
  if (sha256(bytes) !== job.sourceSha256) throw new Error(`Source SHA-256 mismatch for ${job.id} (${job.path})`);
  return bytes;
}
