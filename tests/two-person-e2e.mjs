#!/usr/bin/env node
/** Two-person scene path with the public-domain American Gothic reference.
 * The image is fed through the same file-demo path as a still camera frame;
 * this is a self-reference pipeline check, not a two-human accuracy study. */
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startPagesServer } from "../scripts/pages-server.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const index = JSON.parse(readFileSync(resolve(root, "public/data/index.json"), "utf8"));
const template = index.templates.find((t) => t.id === "american-gothic");
if (!template) {
  console.log("SKIP: american-gothic is not in the published catalog");
  process.exit(0);
}
const image = resolve(root, "public", template.image.preview);
if (!existsSync(image)) throw new Error(`missing ${image}`);
const port = Number(process.env.TWO_PERSON_PORT || 4206);
const base = process.env.TEST_BASE || "/meme-mirror-live/";
const server = await startPagesServer({ dist: resolve(root, "dist"), base, port });
let browser;
try {
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The demo button lives on the full page only (?full=1); the default page is the simple mirror.
  await page.goto(`${server.url}?full=1`, { waitUntil: "networkidle2" });
  await page.waitForFunction(() => document.querySelector("#heroCount")?.textContent !== "—");
  await page.click("#demoBtn");
  await page.waitForSelector("#demoDialog[open]");
  const input = await page.$("#demoFile");
  await input.uploadFile(image);
  await page.waitForFunction(() => {
    const title = document.querySelector("#resultContent .result-title")?.textContent ?? "";
    const status = document.querySelector("#statusText")?.textContent ?? "";
    return title === "American Gothic" || status.includes("итгэлтэй тохирол") || status.includes("алдаа");
  }, { timeout: 180_000 });
  const result = await page.evaluate(() => ({
    title: document.querySelector("#resultContent .result-title")?.textContent ?? "",
    score: document.querySelector("#resultContent .score-value")?.textContent ?? "",
    reason: document.querySelector("#resultContent .reason")?.textContent ?? "",
    chips: [...document.querySelectorAll("#resultContent .chip")].map((x) => x.textContent),
    highlights: document.querySelectorAll(".panel-highlight").length,
  }));
  console.log(JSON.stringify({ result, errors }, null, 2));
  if (result.title !== "American Gothic") throw new Error("two-person scene did not match American Gothic");
  if (!/2 хүн/.test(result.chips.join(" "))) throw new Error("two-person chip missing");
  if (result.highlights < 2) throw new Error("both role panels were not highlighted");
  if (!/Хоёр хүний дүр/.test(result.reason)) throw new Error("two-person reason missing");
  if (errors.length) throw new Error(`runtime errors: ${errors.slice(0, 3).join(" | ")}`);
  console.log("Two-person scene path OK");
} finally {
  await browser?.close();
  await server.close();
}
