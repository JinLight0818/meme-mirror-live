import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { PackStore } from "../src/private-pack/store";
import { PACK_EXTRACTOR_VERSION, PrivatePack, type MemeInput } from "../src/private-pack/manager";
import { mirrorGrey, pHash, type HashPair } from "../src/private-pack/hash";
import { isPackTemplate, isPackRef, packShaFromRef, packTemplateFromMeta, privateNameFromFile } from "../src/ui/private-pack";
import type { SearchIndex, TemplateSignalSet } from "../src/types";
import { FEATURE_MODEL } from "../src/vision/features";

const FEATURES: TemplateSignalSet = {
  signals: { smile: 0.8, eyeOpen: 0.6, browRaise: 0.5 },
  weights: { smile: 1.2, eyeOpen: 0.6, browRaise: 0.7 },
  required: ["smile", "eyeOpen"],
  coverageMin: 0.5,
  similarityMin: 0.56,
  quality: 0.9,
};

function greyOf(seed: number): Float64Array {
  let s = (seed * 2654435761) >>> 0;
  const g = new Float64Array(1024);
  for (let i = 0; i < g.length; i++) {
    s = (Math.imul(s ^ (s >>> 13), 0x5bd1e995) + 0x9e3779b9) >>> 0;
    g[i] = (s % 25600) / 100;
  }
  return g;
}

function hashesOf(seed: number): HashPair {
  const g = greyOf(seed);
  return { hash: pHash(g), mirror: pHash(mirrorGrey(g)) };
}

function memeInput(sha: string, name: string, seed: number, createdAt = 1_700_000_000_000): MemeInput {
  return {
    sha,
    name,
    createdAt,
    width: 640,
    height: 480,
    hashes: hashesOf(seed),
    categories: ["head"],
    features: FEATURES,
    thumb: { type: "image/webp", data: new Uint8Array([1, 2, 3]).buffer },
  };
}

const BASE: SearchIndex = {
  schemaVersion: 2,
  featureModel: FEATURE_MODEL,
  generatedAt: "2026-12-01T00:00:00Z",
  weightsVersion: "w1",
  counts: { templates: 1, cameraReady: 1, panels: 1, byCategory: {} },
  templates: [
    {
      id: "public-1",
      name: "Public one",
      aliases: [],
      family: "public-1",
      source: "wikimedia-commons",
      sourcePage: "",
      image: { preview: "p.webp", thumb: "t.webp", width: 1, height: 1, aspect: 1, sha256: "x" },
      attribution: { author: "a", license: "CC0", licenseUrl: "", sourceUrl: "", creditLine: "", checkedAt: "2026-12-01" },
      rightsBasis: "cc0",
      rightsStatus: "cleared",
      categories: ["head"],
      modes: ["find", "mimic"],
      panels: [{ box: [0, 0, 1, 1], label: "a", features: FEATURES }],
      tags: [],
      notes: "",
      featureModel: FEATURE_MODEL,
      referenceQuality: 0.9,
      reviewedBy: "operator",
      reviewNotes: "",
      manualAdjustments: [],
      sequenceMode: "none",
    },
  ],
};

async function freshPack(factory = new IDBFactory(), mix = false): Promise<PrivatePack> {
  const pack = new PrivatePack(() => PackStore.open(factory), { mix });
  await pack.load();
  return pack;
}

describe("file names", () => {
  it("turns a file name into a readable meme name", () => {
    expect(privateNameFromFile("sad-obama.jpg", 0)).toBe("Sad Obama");
    expect(privateNameFromFile("my photo.png", 0)).toBe("My Photo");
    expect(privateNameFromFile("IMG_2041.JPG", 0)).toBe("IMG 2041");
    expect(privateNameFromFile("баяр_шоо.webp", 0)).toBe("Баяр Шоо");
    expect(privateNameFromFile("...jpg", 2)).toBe("Миний мем 3");
  });

  it("cuts long names to the display limit", () => {
    const name = privateNameFromFile(`${"a".repeat(80)}.jpg`, 0);
    expect(Array.from(name).length).toBe(48);
  });
});

describe("pack templates", () => {
  it("is find-only, uses pack image references and keeps the features", () => {
    const meta = {
      sha: "abc123",
      status: "meme" as const,
      name: "Sad Obama",
      createdAt: Date.UTC(2026, 11, 5),
      featureModel: FEATURE_MODEL,
      extractorVersion: PACK_EXTRACTOR_VERSION,
      width: 640,
      height: 480,
      hash: [1, 2] as [number, number],
      mirror: [3, 4] as [number, number],
      categories: ["head" as const],
      features: FEATURES,
      thumbType: "image/webp",
      bytes: 10,
    };
    const t = packTemplateFromMeta(meta, "Sad Obama");
    expect(t.id).toBe("private-abc123");
    expect(isPackTemplate(t)).toBe(true);
    expect(t.modes).toEqual(["find"]);
    expect(isPackRef(t.image.preview)).toBe(true);
    expect(packShaFromRef(t.image.preview)).toBe("abc123");
    expect(t.panels[0]?.features).toEqual(FEATURES);
    expect(t.attribution.license).toContain("энэ төхөөрөмж");
  });
});

describe("PrivatePack", () => {
  it("saves a meme, then reports its status, duplicates and template", async () => {
    const factory = new IDBFactory();
    const pack = await freshPack(factory);
    expect(pack.usableCount()).toBe(0);
    await pack.saveMeme(memeInput("s1", "Sad Obama", 1));
    expect(pack.usableCount()).toBe(1);
    expect(pack.knownStatus("s1")).toBe("meme");
    expect(pack.isNearDuplicate(hashesOf(1))).toBe(true);
    expect(pack.isNearDuplicate(hashesOf(2))).toBe(false);
    expect(pack.templates().map((t) => t.name)).toEqual(["Sad Obama"]);
  });

  it("survives a reload with the same storage", async () => {
    const factory = new IDBFactory();
    await (await freshPack(factory)).saveMeme(memeInput("s2", "Kermit", 3));
    const reloaded = await freshPack(factory);
    expect(reloaded.usableCount()).toBe(1);
    expect(reloaded.templates()[0]?.name).toBe("Kermit");
  });

  it("gives equal names distinct suffixes, because the matcher treats equal names as one meme", async () => {
    const pack = await freshPack();
    await pack.saveMeme(memeInput("n1", "Sad Obama", 4, 1));
    await pack.saveMeme(memeInput("n2", "Sad Obama", 5, 2));
    expect(pack.templates().map((t) => t.name)).toEqual(["Sad Obama", "Sad Obama (2)"]);
  });

  it("searches only the pack by default, and the pack plus public memes when mix is on", async () => {
    const pack = await freshPack();
    expect(pack.searchIndex(BASE)).toBe(BASE);
    await pack.saveMeme(memeInput("m1", "Mine", 6));
    expect(pack.personalOnly()).toBe(true);
    expect(pack.searchIndex(BASE)?.templates.map((t) => t.id)).toEqual(["private-m1"]);
    pack.setMix(true);
    expect(pack.personalOnly()).toBe(false);
    expect(pack.searchIndex(BASE)?.templates.map((t) => t.id)).toEqual(["public-1", "private-m1"]);
    expect(pack.searchIndex(BASE)).toBe(pack.searchIndex(BASE));
  });

  it("ignores records from an older extractor, so they are processed again", async () => {
    const factory = new IDBFactory();
    const store = await PackStore.open(factory);
    await store.write(
      {
        sha: "old",
        status: "meme",
        name: "Old",
        createdAt: 1,
        featureModel: FEATURE_MODEL,
        extractorVersion: "private-pack-0",
        width: 1,
        height: 1,
        hash: [1, 1],
        mirror: [1, 1],
        categories: ["head"],
        features: FEATURES,
        thumbType: "image/webp",
        bytes: 1,
      },
      { sha: "old", type: "image/webp", data: new Uint8Array([0]).buffer },
    );
    store.close();
    const pack = await freshPack(factory);
    expect(pack.knownStatus("old")).toBeNull();
    expect(pack.usableCount()).toBe(0);
    expect(pack.searchIndex(BASE)).toBe(BASE);
  });

  it("clear removes the pack from this device", async () => {
    const factory = new IDBFactory();
    const pack = await freshPack(factory);
    await pack.saveMeme(memeInput("c1", "Gone", 7));
    await pack.clear();
    expect(pack.usableCount()).toBe(0);
    expect((await freshPack(factory)).usableCount()).toBe(0);
  });

  it("records a tombstone so the same file is not processed again", async () => {
    const pack = await freshPack();
    await pack.saveTombstone("t1", "no-pose");
    expect(pack.knownStatus("t1")).toBe("no-pose");
    expect(pack.usableCount()).toBe(0);
  });
});
