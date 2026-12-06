import { existsSync } from "node:fs";
import { arch, cpus, loadavg, platform, release } from "node:os";
import puppeteer from "puppeteer-core";

export function openBenchmarkBrowser() {
  const path = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find((candidate) => candidate && existsSync(candidate));
  if (!path) throw new Error("Chrome/Chromium not found. Set CHROME_PATH.");
  return puppeteer.launch({
    executablePath: path,
    headless: true,
    args: [
      "--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage",
      "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--mute-audio",
    ],
  });
}

export async function startBenchmarkLab(browser, baseUrl) {
  const page = await browser.newPage();
  const url = new URL("tools.html?vector=1&cpu=1", baseUrl);
  await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForFunction("window.__MM_READY__ === true || !!window.__MM_ERROR__", { timeout: 120_000 });
  const model = await page.evaluate(() => ({
    error: window.__MM_ERROR__,
    featureModel: window.__MM__?.vectorFeatureModel,
    delegate: window.__MM__?.activeDelegate,
  }));
  if (model.error || !model.featureModel) throw new Error(model.error ?? "Vector feature lab failed to start");
  return {
    page,
    metadata: {
      browser: await browser.version(),
      headless: true,
      graphics: "SwiftShader",
      delegate: model.delegate,
      runningMode: "IMAGE",
      featureModel: model.featureModel,
    },
  };
}

export function machine() {
  const processors = cpus();
  return {
    os: `${platform()} ${release()} ${arch()}`,
    cpu: processors[0]?.model ?? null,
    logicalCpus: processors.length,
  };
}

export function loadSample() {
  return { at: new Date().toISOString(), loadAverage: loadavg() };
}
