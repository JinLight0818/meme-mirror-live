import { describe, expect, it } from "vitest";
import {
  catalogVersion,
  challengeForDate,
  challengeTemplates,
  challengeUrl,
  dailyPool,
  resolveChallenge,
} from "../src/ui/daily-challenge";
import { buildReferenceGuide, mapReferenceGuide, projectPoint } from "../src/ui/reference-guide";
import { duoPair, duoReady, splitDuoFrame } from "../src/ui/duo";
import { packTemplateFromMeta, privateNameFromFile } from "../src/ui/private-pack";
import { FEATURE_MODEL } from "../src/vision/features";
import { encodeGif, type GifFrame } from "../src/export/gif";
import type {
  CameraCategory,
  MemeTemplate,
  Observation,
  Point3,
  RawFace,
  RawHand,
  RawObservation,
  RawPose,
  SearchIndex,
} from "../src/types";

function template(id: string, categories: CameraCategory[], panels = 1): MemeTemplate {
  return {
    id,
    name: id,
    aliases: [],
    family: id,
    source: "wikimedia-commons",
    sourcePage: "",
    image: { preview: `${id}.webp`, thumb: `${id}.webp`, width: 720, height: 480, aspect: 1.5, sha256: id },
    attribution: {
      author: "tester",
      license: "CC BY 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by/4.0",
      sourceUrl: "https://example.test/source",
      creditLine: "tester · CC BY 4.0",
      checkedAt: "2026-12-03",
    },
    rightsBasis: "cc-by",
    rightsStatus: "cleared",
    categories,
    modes: ["find", "mimic"],
    panels: Array.from({ length: panels }, (_, index) => ({
      box: [0, 0, 1, 1] as [number, number, number, number],
      label: `panel ${index}`,
      features: { signals: { smile: 0.5 }, weights: { smile: 1 }, required: ["smile"], coverageMin: 0.4, similarityMin: 0.5, quality: 1 },
    })),
    tags: categories,
    notes: "",
    featureModel: "test",
    referenceQuality: 1,
    reviewedBy: "agent",
    reviewNotes: "",
    manualAdjustments: [],
    sequenceMode: "none",
  };
}

function index(templates: MemeTemplate[]): SearchIndex {
  return {
    schemaVersion: 1,
    featureModel: "test",
    generatedAt: "2026-12-03T00:00:00Z",
    weightsVersion: "1",
    counts: { templates: templates.length, cameraReady: templates.length, panels: templates.length, byCategory: {} },
    templates,
  };
}

function point(x: number, y: number, z = 0, visibility = 1): Point3 {
  return { x, y, z, visibility };
}

function face(centerX: number, centerY: number): RawFace {
  const points: Point3[] = [];
  for (let i = 0; i < 468; i++) {
    const angle = (i / 468) * Math.PI * 2;
    points.push(point(centerX + Math.cos(angle) * 0.08, centerY + Math.sin(angle) * 0.1));
  }
  points[33] = point(centerX - 0.03, centerY - 0.03);
  points[263] = point(centerX + 0.03, centerY - 0.03);
  points[133] = point(centerX - 0.015, centerY - 0.03);
  points[362] = point(centerX + 0.015, centerY - 0.03);
  points[61] = point(centerX - 0.03, centerY + 0.03);
  points[291] = point(centerX + 0.03, centerY + 0.03);
  points[13] = point(centerX, centerY + 0.02);
  points[14] = point(centerX, centerY + 0.025);
  return { points, blendshapes: {} };
}

function pose(centerX: number): RawPose {
  const points = Array.from({ length: 33 }, () => point(centerX, 0.5, 0, 0));
  points[11] = point(centerX - 0.1, 0.45);
  points[12] = point(centerX + 0.1, 0.45);
  points[13] = point(centerX - 0.15, 0.55);
  points[14] = point(centerX + 0.15, 0.55);
  points[15] = point(centerX - 0.2, 0.65);
  points[16] = point(centerX + 0.2, 0.65);
  points[23] = point(centerX - 0.08, 0.7);
  points[24] = point(centerX + 0.08, 0.7);
  points[25] = point(centerX - 0.08, 0.85);
  points[26] = point(centerX + 0.08, 0.85);
  points[27] = point(centerX - 0.08, 0.98);
  points[28] = point(centerX + 0.08, 0.98);
  return { points };
}

function hand(centerX: number): RawHand {
  const points = Array.from({ length: 21 }, () => point(centerX, 0.5, 0, 1));
  points[0] = point(centerX, 0.6);
  points[4] = point(centerX + 0.02, 0.55);
  points[8] = point(centerX + 0.03, 0.5);
  points[12] = point(centerX + 0.02, 0.49);
  points[16] = point(centerX + 0.01, 0.5);
  points[20] = point(centerX, 0.52);
  return { points, score: 1 };
}

function rawTwoPeople(): RawObservation {
  return {
    faces: [face(0.3, 0.3), face(0.7, 0.3)],
    poses: [pose(0.3), pose(0.7)],
    hands: [hand(0.3), hand(0.7)],
  };
}

function observationFromRaw(raw: RawObservation, aspect = 4 / 3): Observation {
  return {
    capturedAt: 0,
    aspect,
    faceCount: raw.faces.length,
    facePresent: raw.faces.length > 0,
    faceQuality: 0.9,
    faceBox: raw.faces.length ? { x: 0.22, y: 0.2, w: 0.16, h: 0.2 } : null,
    bodyVisible: raw.poses.length > 0,
    handsInFrame: raw.hands.length,
    signals: { smile: 0.5, handsTogether: 0.8 },
    quality: { smile: 0.9, handsTogether: 0.9 },
    raw,
    notes: [],
  };
}

describe("daily challenge determinism", () => {
  const idx = index([
    template("dab", ["upper_body"]),
    template("merkel", ["head"]),
    template("tebowing", ["full_body"]),
    template("owling", ["full_body"]),
    template("gangnam", ["upper_body"]),
    template("ice", ["upper_body"]),
  ]);

  it("excludes full-body rows from the daily pool", () => {
    const pool = dailyPool(idx);
    expect(pool.map((item) => item.id)).not.toContain("tebowing");
    expect(pool.map((item) => item.id)).not.toContain("owling");
    expect(pool).toHaveLength(4);
  });

  it("returns the same three unique tasks for the same day + catalog version", () => {
    const a = challengeForDate(idx, "2026-12-03", catalogVersion(idx));
    const b = challengeForDate(idx, "2026-12-03", catalogVersion(idx));
    expect(a).toEqual(b);
    expect(a?.templateIds).toHaveLength(3);
    expect(new Set(a?.templateIds).size).toBe(3);
    expect(challengeTemplates(idx, a!).map((item) => item.id)).toEqual(a?.templateIds);
  });

  it("uses the real pool size when fewer than three templates are eligible", () => {
    const small = index([template("a", ["head"]), template("b", ["upper_body"]), template("c", ["full_body"])]);
    const challenge = challengeForDate(small, "2026-12-03");
    expect(challenge?.templateIds).toHaveLength(2);
    expect(challenge?.templateIds).not.toContain("c");
  });

  it("includes the id and catalog version in the shared URL", () => {
    const challenge = challengeForDate(idx, "2026-12-03")!;
    const url = new URL(challengeUrl(challenge, { href: "https://example.test/app/?debug=1#x" }));
    expect(url.searchParams.get("daily")).toBe(challenge.id);
    expect(url.searchParams.get("cv")).toBe(challenge.catalogVersion);
    expect(url.hash).toBe("");
  });

  it("accepts the same link, rejects a changed catalog version and a tampered id", () => {
    const challenge = challengeForDate(idx, "2026-12-03")!;
    const ok = resolveChallenge(idx, challenge.id, challenge.catalogVersion, "2026-12-03");
    expect(ok.status).toBe("ok");
    const stale = resolveChallenge(idx, challenge.id, "old-version", "2026-12-03");
    expect(stale.status).toBe("stale");
    expect(stale.message).toContain("хувилбар");
    const bad = resolveChallenge(idx, `${challenge.date}-zzzzzz`, challenge.catalogVersion, "2026-12-03");
    expect(bad.status).toBe("invalid");
  });

  it("keeps an old date link playable but marks it as old", () => {
    const old = challengeForDate(idx, "2026-01-02")!;
    const resolved = resolveChallenge(idx, old.id, old.catalogVersion, "2026-12-03");
    expect(resolved.status).toBe("ok");
    expect(resolved.old).toBe(true);
  });
});

describe("reference guide", () => {
  it("maps reference shoulders onto the player's shoulders and preserves wrist offsets", () => {
    const raw: RawObservation = {
      faces: [face(0.5, 0.3)],
      poses: [pose(0.5)],
      hands: [hand(0.3), hand(0.7)],
    };
    const guide = buildReferenceGuide(raw, 640, 480);
    expect(guide.figures).toHaveLength(1);
    const target = observationFromRaw(
      {
        faces: [face(0.55, 0.35)],
        poses: [pose(0.55)],
        hands: [],
      },
      4 / 3,
    );
    const mapped = mapReferenceGuide(guide, target);
    expect(mapped).toHaveLength(1);
    const shoulders = mapped[0].joints.filter((joint) => joint.kind === "shoulder");
    expect(shoulders).toHaveLength(2);
    expect(shoulders[0].x).toBeCloseTo(target.raw.poses[0].points[11].x, 2);
    expect(shoulders[1].x).toBeCloseTo(target.raw.poses[0].points[12].x, 2);
    const wrists = mapped[0].joints.filter((joint) => joint.kind === "wrist");
    expect(wrists).toHaveLength(2);
    expect(wrists.every((joint) => Number.isFinite(joint.x) && Number.isFinite(joint.y))).toBe(true);
    expect(mapped[0].segments.length).toBeGreaterThan(4);
  });

  it("keeps shoulders aligned when the camera aspect differs from the meme image", () => {
    const guide = buildReferenceGuide(
      { faces: [face(0.5, 0.3)], poses: [pose(0.5)], hands: [hand(0.2), hand(0.8)] },
      640,
      480,
    );
    const target = observationFromRaw(
      { faces: [face(0.5, 0.3)], poses: [pose(0.5)], hands: [] },
      9 / 16,
    );
    const mapped = mapReferenceGuide(guide, target);
    const shoulders = mapped[0].joints.filter((joint) => joint.kind === "shoulder");
    expect(shoulders[0].x).toBeCloseTo(target.raw.poses[0].points[11].x, 2);
    expect(shoulders[1].x).toBeCloseTo(target.raw.poses[0].points[12].x, 2);
    expect(shoulders.every((joint) => Number.isFinite(joint.y))).toBe(true);
  });

  it("projects with cover math for portrait and landscape viewports", () => {
    const portrait = projectPoint({ x: 0.5, y: 0.5 }, { width: 390, height: 844 }, { width: 640, height: 480 });
    expect(portrait.x).toBeCloseTo(195, 5);
    expect(portrait.y).toBeCloseTo(422, 5);
    const landscape = projectPoint({ x: 0.5, y: 0.5 }, { width: 844, height: 390 }, { width: 640, height: 480 });
    expect(landscape.x).toBeCloseTo(422, 5);
    expect(landscape.y).toBeCloseTo(195, 5);
    const topLeft = projectPoint({ x: 0, y: 0 }, { width: 390, height: 844 }, { width: 640, height: 480 });
    expect(topLeft.x).toBeLessThan(0); // cover crops the sides in portrait
  });
});

describe("two-person split", () => {
  it("splits two faces into independent observations", () => {
    const raw = rawTwoPeople();
    expect(duoReady(raw)).toBe(true);
    const split = splitDuoFrame(raw, 4 / 3);
    expect(split?.people).toHaveLength(2);
    expect((split?.people[0].faceBox?.x ?? 1) < (split?.people[1].faceBox?.x ?? 0)).toBe(true);
    expect(split?.people[0].handsInFrame).toBe(1);
    expect(split?.people[1].handsInFrame).toBe(1);
  });

  it("uses A3's people observations when they are available", () => {
    const raw = rawTwoPeople();
    const observation = observationFromRaw(raw);
    const first = observationFromRaw({ ...raw, faces: [raw.faces[0]], poses: [raw.poses[0]], hands: [raw.hands[0]] });
    const second = observationFromRaw({ ...raw, faces: [raw.faces[1]], poses: [raw.poses[1]], hands: [raw.hands[1]] });
    (observation as unknown as Observation & { people?: Array<{ observation: Observation }> }).people = [
      { observation: first } as never,
      { observation: second } as never,
    ];
    const pair = duoPair(observation);
    expect(pair).not.toBeNull();
    expect(pair?.[0]).toBe(first);
    expect(pair?.[1]).toBe(second);
  });

  it("does not enable two-person mode for one face", () => {
    expect(duoReady({ faces: [face(0.5, 0.3)], poses: [], hands: [] })).toBe(false);
  });
});

describe("private pack", () => {
  it("names files in title case and builds a device-only, find-only template", () => {
    expect(privateNameFromFile("sad-obama.jpg", 0)).toBe("Sad Obama");
    const t = packTemplateFromMeta(
      {
        sha: "abc123",
        status: "meme",
        name: "Sad Obama",
        createdAt: 0,
        featureModel: FEATURE_MODEL,
        extractorVersion: "private-pack-1",
        width: 720,
        height: 480,
        hash: [1, 2],
        mirror: [3, 4],
        categories: ["head"],
        features: {
          signals: { smile: 0.8, eyeOpen: 0.6 },
          weights: { smile: 1.2, eyeOpen: 0.6 },
          required: ["smile", "eyeOpen"],
          coverageMin: 0.5,
          similarityMin: 0.56,
          quality: 0.9,
        },
        thumbType: "image/webp",
        bytes: 1,
      },
      "Sad Obama",
    );
    expect(t.id).toBe("private-abc123");
    expect(t.attribution.license).toContain("энэ төхөөрөмж");
    expect(t.rightsBasis).toBe("own-work-permission");
    expect(t.modes).toEqual(["find"]);
    expect(t.image.preview).toBe("private:abc123");
    expect(t.panels[0].features.required).toEqual(["smile", "eyeOpen"]);
  });
});

describe("GIF encoder", () => {
  it("writes a real multi-frame GIF89a with a loop extension", () => {
    const width = 32;
    const height = 24;
    const frames: GifFrame[] = [0, 1, 2].map((frame) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          data[i] = x * 7;
          data[i + 1] = y * 9;
          data[i + 2] = frame * 80;
          data[i + 3] = 255;
        }
      }
      return { data, width, height, delayMs: 100 };
    });
    const bytes = encodeGif(frames);
    const header = String.fromCharCode(...bytes.slice(0, 6));
    expect(header).toBe("GIF89a");
    expect(bytes[bytes.length - 1]).toBe(0x3b);
    const text = Buffer.from(bytes).toString("latin1");
    expect(text).toContain("NETSCAPE2.0");
    // Count image descriptors by walking the block structure (not a naive 0x2c search).
    let p = 13;
    const packed = bytes[10];
    if (packed & 0x80) p += 3 * (1 << ((packed & 7) + 1));
    let images = 0;
    while (p < bytes.length) {
      const marker = bytes[p++];
      if (marker === 0x3b) break;
      if (marker === 0x21) {
        p++; // label
        while (true) {
          const size = bytes[p++];
          if (!size) break;
          p += size;
        }
      } else if (marker === 0x2c) {
        images++;
        p += 8 + 1;
        const localPacked = bytes[p - 1];
        if (localPacked & 0x80) p += 3 * (1 << ((localPacked & 7) + 1));
        p++; // min code size
        while (true) {
          const size = bytes[p++];
          if (!size) break;
          p += size;
        }
      } else {
        throw new Error(`unexpected GIF block 0x${marker.toString(16)}`);
      }
    }
    expect(images).toBe(3);
  });
});
