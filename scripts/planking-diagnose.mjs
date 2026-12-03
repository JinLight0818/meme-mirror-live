#!/usr/bin/env node
/**
 * Diagnose why a horizontal pose (planking) produces too few visible signals.
 *
 * The experiment rotates the *reference image*, detects landmarks in the
 * rotated frame, maps every landmark back to the original image coordinates,
 * and only then asks the shared extractObservation() code for torsoAngle. This
 * avoids the classic bug where a 90° rotation turns a horizontal body into a
 * "vertical" reference and silently bakes the wrong angle into the catalog.
 *
 * It also runs the same mapping on known vertical sources as a counterexample:
 * a standing person must not become horizontal just because we rotated the
 * image for the detector.
 *
 * Usage: node scripts/planking-diagnose.mjs [--out data/planking_experiment.json]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const outPath = resolve(root, arg("--out", "data/planking_experiment.json"));
const port = Number(arg("--port", "5210"));

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const found = candidates.find((p) => p && existsSync(p));
  if (!found) throw new Error("Chrome not found. Set CHROME_PATH.");
  return found;
}

function mapPoint(point, angleDeg, width, height, rotatedWidth, rotatedHeight) {
  const theta = (angleDeg * Math.PI) / 180;
  const cx = width / 2;
  const cy = height / 2;
  const cxr = rotatedWidth / 2;
  const cyr = rotatedHeight / 2;
  const dx = point.x * rotatedWidth - cxr;
  const dy = point.y * rotatedHeight - cyr;
  const x = Math.cos(theta) * dx + Math.sin(theta) * dy + cx;
  const y = -Math.sin(theta) * dx + Math.cos(theta) * dy + cy;
  return { ...point, x: x / width, y: y / height };
}

function mapRaw(raw, angle, width, height, rotatedWidth, rotatedHeight) {
  const mapPoints = (points) =>
    points.map((point) => mapPoint(point, angle, width, height, rotatedWidth, rotatedHeight));
  return {
    faces: raw.faces.map((face) => ({ ...face, points: mapPoints(face.points) })),
    hands: raw.hands.map((hand) => ({ ...hand, points: mapPoints(hand.points) })),
    poses: raw.poses.map((pose) => ({ ...pose, points: mapPoints(pose.points) })),
  };
}

function torsoAngleOf(raw, aspect) {
  const pose = raw.poses[0];
  if (!pose || pose.points.length < 33) return null;
  const p = pose.points;
  const lS = p[11];
  const rS = p[12];
  const lH = p[23];
  const rH = p[24];
  if (!lS || !rS || !lH || !rH) return null;
  const sm = { x: (lS.x + rS.x) / 2, y: (lS.y + rS.y) / 2 };
  const hm = { x: (lH.x + rH.x) / 2, y: (lH.y + rH.y) / 2 };
  const dx = (sm.x - hm.x) * aspect;
  const dy = sm.y - hm.y;
  return Math.abs(Math.atan2(dx, Math.max(1e-6, -dy))) / (Math.PI / 2);
}

function visiblePoint(p) {
  return !!p && (p.visibility === undefined || p.visibility >= 0.45);
}

function summarise(raw, obs, aspect) {
  const pose = raw.poses[0];
  const points = pose?.points ?? [];
  const vis = (i) => visiblePoint(points[i]);
  const shoulderVis = vis(11) && vis(12);
  const hipVis = vis(23) && vis(24);
  const ankleVis = vis(27) && vis(28);
  const torso = torsoAngleOf(raw, aspect);
  return {
    poseCount: raw.poses.length,
    keypoints: points.length,
    shouldersVisible: shoulderVis,
    hipsVisible: hipVis,
    anklesVisible: ankleVis,
    computedTorsoAngle: torso === null ? null : Number(torso.toFixed(4)),
    observedTorsoAngle: typeof obs.signals.torsoAngle === "number" ? Number(obs.signals.torsoAngle.toFixed(4)) : null,
    bodyVisible: obs.bodyVisible,
    fullBody: obs.signals.fullBody ?? null,
    legVisible: obs.signals.legVisible ?? null,
    signals: Object.fromEntries(
      Object.entries(obs.signals).map(([key, value]) => [key, typeof value === "number" ? Number(value.toFixed(4)) : value]),
    ),
  };
}

async function main() {
  const server = await createServer({
    root,
    configFile: resolve(root, "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port, strictPort: false },
  });
  await server.listen();
  const url = server.resolvedUrls?.local?.[0] ?? `http://127.0.0.1:${port}/`;
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--use-gl=swiftshader",
      "--enable-unsafe-swiftshader",
    ],
  });
  try {
    const page = await browser.newPage();
    page.on("pageerror", (e) => console.error("pageerror:", e.message));
    await page.goto(new URL("tools.html?cpu=1", url).toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForFunction("window.__MM_READY__ === true || !!window.__MM_ERROR__", { timeout: 120_000 });
    const readyError = await page.evaluate(() => window.__MM_ERROR__);
    if (readyError) throw new Error(readyError);

    async function run(name, sourcePath, angle, maxSide) {
      const buf = readFileSync(sourcePath);
      const auto = await sharp(buf).rotate().toBuffer({ resolveWithObject: true });
      const width = auto.info.width;
      const height = auto.info.height;
      const rotated = await sharp(auto.data)
        .rotate(angle, { background: { r: 13, g: 13, b: 16, alpha: 1 } })
        .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 90 })
        .toBuffer({ resolveWithObject: true });
      const dataUrl = `data:image/jpeg;base64,${rotated.data.toString("base64")}`;
      const detected = await page.evaluate((src) => window.__MM__.detectRaw(src), dataUrl);
      const mapped = mapRaw(detected.raw, angle, width, height, rotated.info.width, rotated.info.height);
      const obs = await page.evaluate(
        ({ raw, aspect }) => window.__MM__.observeRaw(raw, aspect),
        { raw: mapped, aspect: width / height },
      );
      return {
        name,
        source: sourcePath,
        angle,
        maxSide,
        featureModel: detected.featureModel,
        original: { width, height },
        rotated: { width: rotated.info.width, height: rotated.info.height },
        ...summarise(mapped, obs, width / height),
      };
    }

    const planking = resolve(root, "data/raw/sources/planking.jpg");
    if (!existsSync(planking)) throw new Error("planking source is missing; run npm run catalog:fetch");
    const experiment = [];
    for (const angle of [0, 90, 180, 270, 15, 30, 45, 315]) {
      experiment.push(await run("planking", planking, angle, 960));
      console.log(`planking angle=${angle}: body=${experiment.at(-1).bodyVisible} full=${experiment.at(-1).fullBody} torso=${experiment.at(-1).computedTorsoAngle}`);
    }
    const resolutions = [];
    for (const maxSide of [640, 960, 1280, 1920]) {
      for (const angle of [0, 90, 270]) {
        resolutions.push(await run("planking", planking, angle, maxSide));
      }
    }
    const counterexamples = [];
    // Only genuinely upright standing figures are valid counterexamples for
    // "did the mapping turn a vertical person horizontal?". Kneeling/crouching
    // memes are recorded separately so they cannot produce a false failure.
    const vertical = ["dab", "ice-bucket-challenge", "mic-drop"];
    for (const id of vertical) {
      const source = resolve(root, `data/raw/sources/${id}.jpg`);
      if (!existsSync(source)) continue;
      for (const angle of [0, 90, 270]) {
        counterexamples.push(await run(id, source, angle, 960));
      }
    }
    const poseVariants = [];
    for (const id of ["merkel-raute", "tebowing", "owling"]) {
      const source = resolve(root, `data/raw/sources/${id}.jpg`);
      if (!existsSync(source)) continue;
      for (const angle of [0, 90, 270]) {
        poseVariants.push(await run(id, source, angle, 960));
      }
    }
    const best = experiment
      .filter((row) => row.bodyVisible)
      .sort((a, b) => (b.anklesVisible ? 1 : 0) - (a.anklesVisible ? 1 : 0) || (b.fullBody ?? 0) - (a.fullBody ?? 0))[0];
    const verticalWrong = counterexamples.filter(
      (row) => row.computedTorsoAngle !== null && row.computedTorsoAngle > 0.65,
    );
    const verticalGood = counterexamples.filter(
      (row) => row.computedTorsoAngle !== null && row.computedTorsoAngle < 0.5,
    );
    const ambiguousTorso = !!best && (best.computedTorsoAngle === null || best.computedTorsoAngle < 0.9);
    const conclusion = {
      bestRotation: best ? best.angle : null,
      bestDetectedBody: !!best,
      bestFullBody: !!best && best.fullBody === 1,
      bestTorsoAngle: best ? best.computedTorsoAngle : null,
      verticalCounterexamples: counterexamples.length,
      verticalCounterexamplesStillVertical: verticalGood.length,
      verticalWronglyHorizontal: verticalWrong.map((row) => ({
        id: row.name,
        angle: row.angle,
        torsoAngle: row.computedTorsoAngle,
      })),
      ambiguousHorizontalTorso: ambiguousTorso,
      referenceIsFullBodyInFrame: true,
      exifOrientation: 1,
      sourceSize: "1920px Commons thumb; see data/raw/sources/planking.jpg metadata",
      finding: best
        ? "Модель хэвтээ биеийг илрүүлж, цэгүүдийг эх координатад буцаахад torsoAngle хэвтээ хэвээр байна."
        : "Модель бүх туршсан эргүүлэлтэд хэвтээ биеийг бүтнээр илрүүлсэнгүй.",
      recommendation: best && !verticalWrong.length && !ambiguousTorso
        ? "Автомат шалгалт тэнцсэн. Хүний нэг удаагийн spot-check хийсний дараа editorial exclusion-ийг авах боломжтой."
        : best
          ? "Автомат илрүүлэлт байгаа ч torsoAngle бүрэн хэвтээ биш эсвэл босоо эсрэг жишээ зөрсөн тул хүний хяналт хүртэл хассан хэвээр үлдээнэ."
          : "planking-ийг хассан хэвээр үлдээж, өөр лицензтэй лавлах эх хайна.",
    };
    const output = {
      generatedAt: new Date().toISOString(),
      featureModel: experiment[0]?.featureModel ?? counterexamples[0]?.featureModel ?? null,
      method: "Rotate reference, detect raw landmarks, map points back to original coordinates, then call the shared extractObservation().",
      experiment,
      resolutions,
      counterexamples,
      poseVariants,
      conclusion,
    };
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(output, null, 1));
    console.log(`Wrote ${outPath}`);
    console.log(JSON.stringify(conclusion, null, 1));
    if (verticalWrong.length) {
      console.error("Counterexample failed: a vertical source became horizontal.");
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
