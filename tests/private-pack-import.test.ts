import { describe, expect, it } from "vitest";
import {
  MAX_CONSECUTIVE_ERRORS,
  PackImport,
  isSupportedImage,
  type ImportDeps,
  type ImportProgress,
  type NewMeme,
} from "../src/private-pack/import";
import { isNearDuplicate, mirrorGrey, pHash, type HashPair } from "../src/private-pack/hash";
import { PackStorageFullError, type PackStatus } from "../src/private-pack/store";
import type { TemplateSignalSet } from "../src/types";

type Kind = "meme" | "no-pose" | "too-few" | "unreadable";
interface FakeFile {
  name: string;
  sha: string;
  kind: Kind;
  grey: Float64Array;
}
interface FakePrepared {
  width: number;
  height: number;
  hashes: HashPair;
  file: FakeFile;
}

const FEATURES: TemplateSignalSet = {
  signals: { smile: 0.8, eyeOpen: 0.6, browRaise: 0.5 },
  weights: { smile: 1.2, eyeOpen: 0.6, browRaise: 0.7 },
  required: ["smile", "eyeOpen"],
  coverageMin: 0.5,
  similarityMin: 0.56,
  quality: 0.9,
};

/** Distinct synthetic greyscale images (seeded noise, so unrelated seeds never look alike). */
function grey(seed: number): Float64Array {
  let s = (seed * 2654435761) >>> 0;
  const g = new Float64Array(32 * 32);
  for (let i = 0; i < g.length; i++) {
    s = (Math.imul(s ^ (s >>> 13), 0x5bd1e995) + 0x9e3779b9) >>> 0;
    g[i] = (s % 25600) / 100;
  }
  return g;
}

function file(name: string, sha: string, kind: Kind, g: Float64Array): FakeFile {
  return { name, sha, kind, grey: g };
}

function harness(options: { saveFailsAt?: number } = {}) {
  const memes = new Map<string, NewMeme<FakePrepared>>();
  const tombstones = new Map<string, Exclude<PackStatus, "meme">>();
  const calls = { prepare: 0, analyse: 0, save: 0, released: 0 };
  let saveNumber = 0;
  const deps: ImportDeps<FakeFile, FakePrepared> = {
    digest: async (f) => f.sha,
    knownStatus: (sha) => (memes.has(sha) ? "meme" : (tombstones.get(sha) ?? null)),
    memeCount: () => memes.size,
    prepare: async (f) => {
      calls.prepare++;
      if (f.kind === "unreadable") throw new Error("decode failed");
      return { width: 32, height: 32, hashes: { hash: pHash(f.grey), mirror: pHash(mirrorGrey(f.grey)) }, file: f };
    },
    isDuplicate: (p) => [...memes.values()].some((m) => isNearDuplicate(p.hashes, m.hashes)),
    analyse: async (p) => {
      calls.analyse++;
      if (p.file.kind === "no-pose") return { kind: "no-pose" };
      if (p.file.kind === "too-few") return { kind: "too-few" };
      return { kind: "meme", categories: ["head"], features: FEATURES };
    },
    thumbnail: async () => ({ type: "image/webp", data: new ArrayBuffer(16) }),
    save: async (meme) => {
      calls.save++;
      saveNumber++;
      if (options.saveFailsAt === saveNumber) throw new PackStorageFullError();
      memes.set(meme.sha, meme);
    },
    saveTombstone: async (sha, status) => {
      tombstones.set(sha, status);
    },
    release: () => {
      calls.released++;
    },
    now: () => 1000,
  };
  return { deps, memes, tombstones, calls };
}

function run(
  h: ReturnType<typeof harness>,
  items: FakeFile[],
  options: { limit?: number; unsupported?: number; onProgress?: (p: ImportProgress, importer: PackImport<FakeFile, FakePrepared>) => void } = {},
) {
  const events: ImportProgress[] = [];
  let importer!: PackImport<FakeFile, FakePrepared>;
  importer = new PackImport<FakeFile, FakePrepared>(
    h.deps,
    (p) => {
      events.push(p);
      options.onProgress?.(p, importer);
    },
    options.limit,
  );
  const done = importer.start(
    items.map((f) => ({ file: f, name: f.name })),
    options.unsupported ?? 0,
  );
  return { importer, events, done };
}

describe("import outcomes", () => {
  it("adds distinct memes and reports progress in order", async () => {
    const h = harness();
    const { importer, events, done } = run(h, [
      file("a.jpg", "sa", "meme", grey(1)),
      file("b.jpg", "sb", "meme", grey(2)),
      file("c.jpg", "sc", "meme", grey(3)),
    ]);
    await done;
    expect(importer.snapshot).toMatchObject({ state: "done", total: 3, processed: 3, added: 3, duplicates: 0 });
    const processed = events.map((e) => e.processed);
    expect(processed).toEqual([...processed].sort((a, b) => a - b));
    expect(h.memes.size).toBe(3);
  });

  it("treats an exact re-import as a duplicate and does no work", async () => {
    const h = harness();
    await run(h, [file("a.jpg", "sa", "meme", grey(1))]).done;
    const before = { ...h.calls };
    const second = run(h, [file("a.jpg", "sa", "meme", grey(1))]);
    await second.done;
    expect(second.importer.snapshot).toMatchObject({ state: "done", duplicates: 1, added: 0 });
    expect(h.calls.prepare).toBe(before.prepare);
    expect(h.calls.analyse).toBe(before.analyse);
  });

  it("merges a mirrored copy into the stored meme without analysing it", async () => {
    const h = harness();
    const original = grey(4);
    const { importer, done } = run(h, [
      file("orig.jpg", "so", "meme", original),
      file("flipped.jpg", "sf", "meme", mirrorGrey(original)),
    ]);
    await done;
    expect(importer.snapshot).toMatchObject({ added: 1, duplicates: 1 });
    expect(h.calls.analyse).toBe(1);
    expect(h.tombstones.get("sf")).toBe("duplicate");
  });

  it("remembers no-pose and too-few files so a re-import skips them", async () => {
    const h = harness();
    await run(h, [file("empty.jpg", "sn", "no-pose", grey(5)), file("thin.jpg", "st", "too-few", grey(6))]).done;
    const again = run(h, [file("empty.jpg", "sn", "no-pose", grey(5)), file("thin.jpg", "st", "too-few", grey(6))]);
    await again.done;
    expect(again.importer.snapshot).toMatchObject({ noPose: 1, tooFew: 1, added: 0 });
    expect(h.calls.analyse).toBe(2);
  });

  it("counts an unreadable file as an error and retries it on the next import", async () => {
    const h = harness();
    const first = run(h, [file("broken.jpg", "sx", "unreadable", grey(7))]);
    await first.done;
    expect(first.importer.snapshot).toMatchObject({ errors: 1, processed: 1, state: "done" });
    expect(h.tombstones.has("sx")).toBe(false);
    const prepareBefore = h.calls.prepare;
    await run(h, [file("broken.jpg", "sx", "unreadable", grey(7))]).done;
    expect(h.calls.prepare).toBe(prepareBefore + 1);
  });

  it("cancel stops before the next file, and resume finishes without repeating work", async () => {
    const h = harness();
    const items = [1, 2, 3, 4, 5].map((n) => file(`m${n}.jpg`, `s${n}`, "meme", grey(10 + n)));
    let cancelOnce = true;
    const { importer, done } = run(h, items, {
      onProgress: (p, imp) => {
        // Cancel once, after the second file; resume() emits the same counts again.
        if (cancelOnce && p.processed === 2 && p.state === "running") {
          cancelOnce = false;
          imp.cancel();
        }
      },
    });
    await done;
    expect(importer.snapshot).toMatchObject({ state: "cancelled", processed: 2, added: 2 });
    const resumed = importer.resume();
    expect(resumed).not.toBeNull();
    await resumed;
    expect(importer.snapshot).toMatchObject({ state: "done", processed: 5, added: 5 });
    expect(h.calls.analyse).toBe(5);
    expect(h.memes.size).toBe(5);
  });

  it("stops at the pack limit and leaves the rest unprocessed", async () => {
    const h = harness();
    const { importer, done } = run(
      h,
      [1, 2, 3, 4].map((n) => file(`m${n}.jpg`, `s${n}`, "meme", grey(20 + n))),
      { limit: 2 },
    );
    await done;
    expect(importer.snapshot).toMatchObject({ state: "full", added: 2, processed: 2 });
    expect(h.memes.size).toBe(2);
  });

  it("stops on a storage error without storing a partial meme", async () => {
    const h = harness({ saveFailsAt: 2 });
    const { importer, done } = run(h, [1, 2, 3].map((n) => file(`m${n}.jpg`, `s${n}`, "meme", grey(30 + n))));
    await done;
    expect(importer.snapshot).toMatchObject({ state: "storage-full", added: 1, processed: 1 });
    expect(h.memes.has("s2")).toBe(false);
    expect(h.memes.has("s3")).toBe(false);
  });

  it("stops after repeated errors so a broken model does not run through the whole batch", async () => {
    const h = harness();
    const items = Array.from({ length: MAX_CONSECUTIVE_ERRORS + 3 }, (_, i) => file(`b${i}.jpg`, `e${i}`, "unreadable", grey(40 + i)));
    const { importer, done } = run(h, items);
    await done;
    expect(importer.snapshot).toMatchObject({ state: "failed", errors: MAX_CONSECUTIVE_ERRORS, processed: MAX_CONSECUTIVE_ERRORS });
  });

  it("carries the count of unsupported files through", async () => {
    const h = harness();
    const { importer, done } = run(h, [file("a.jpg", "sa", "meme", grey(1))], { unsupported: 4 });
    await done;
    expect(importer.snapshot.unsupported).toBe(4);
  });
});

describe("supported file types", () => {
  it("accepts jpg, png and webp by MIME type, or by extension when the type is empty", () => {
    expect(isSupportedImage("a.jpg", "image/jpeg")).toBe(true);
    expect(isSupportedImage("a.png", "image/png")).toBe(true);
    expect(isSupportedImage("photo", "image/webp")).toBe(true);
    expect(isSupportedImage("a.JPEG", "")).toBe(true);
    expect(isSupportedImage("a.webp", "")).toBe(true);
  });

  it("rejects other formats", () => {
    expect(isSupportedImage("a.gif", "")).toBe(false);
    expect(isSupportedImage("a.png", "image/gif")).toBe(false);
    expect(isSupportedImage("x.heic", "image/heic")).toBe(false);
    expect(isSupportedImage("notes.txt", "text/plain")).toBe(false);
  });
});
