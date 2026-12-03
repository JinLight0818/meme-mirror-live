import {
  attributionHref,
  CatalogError,
  assetUrl,
  featuredTemplates,
  loadCatalog,
  loadDemoShots,
  type DemoShot,
} from "../catalog";
import { CATEGORY_LABELS, DETECTION, MIMIC, SIGNALS, STABILITY } from "../config";
import type { MemeTemplate, Observation, SearchIndex, SearchResult } from "../types";
import { extractObservation, FEATURE_MODEL } from "../vision/features";
import { bestFrame, mimicAdvice, pickMimicTarget, scoreTemplate, searchCatalog, debugCandidates, type MimicFraming } from "../vision/matcher";
import { MatchStabilizer } from "../vision/stabilizer";
import { VisionError, type LoadProgress } from "../vision/detector";
import { selectDetectionProfile } from "../vision/performance";
import { VisionCancelledError, VisionRuntime } from "../vision/runtime";
import type { FrameTracking } from "../types";

type Mode = "find" | "mimic";
type CameraState = "idle" | "starting" | "loading-models" | "live" | "error";

interface MimicSample {
  observation: Observation;
  score: number;
  at: number;
}

interface MimicState {
  target: MemeTemplate;
  phase: "ready" | "countdown" | "capture" | "done";
  countdownEnd: number;
  captureEnd: number;
  samples: MimicSample[];
  best: MimicSample | null;
  bestSnapshot: string | null;
  lastSampleAt: number;
  captureStartedAt: number;
  timer: number | null;
}

const $ = <T extends HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);
const esc = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const fmt = (n: number) => Math.round(n).toLocaleString("mn-MN");
const percentile = (values: number[], p: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
};
const summarize = (values: number[]) =>
  values.length
    ? {
        n: values.length,
        mean: values.reduce((a, b) => a + b, 0) / values.length,
        p50: percentile(values, 50),
        p95: percentile(values, 95),
        max: Math.max(...values),
      }
    : { n: 0, mean: null, p50: null, p95: null, max: null };

const LOCK_ICON = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M8 10V7a4 4 0 0 1 8 0v3" stroke="currentColor" stroke-width="1.8"/></svg>`;

export class MemeMirrorApp {
  private root: HTMLElement;
  private index: SearchIndex | null = null;
  private indexError: CatalogError | null = null;
  private demoShots: DemoShot[] = [];
  private mode: Mode = "find";
  private cameraState: CameraState = "idle";
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private runtime: VisionRuntime | null = null;
  private runtimePromise: Promise<VisionRuntime | null> | null = null;
  private detectionCanvas: HTMLCanvasElement | null = null;
  private firstMatchLatency = 0;
  private firstReliableMatchAt = 0;
  private visionError: string | null = null;
  private stabilizer = new MatchStabilizer();
  private raf = 0;
  private lastInfer = 0;
  private inferInterval: number = DETECTION.intervalMs;
  private inferencePending = false;
  private sessionId = 0;
  private frameSeq = 0;
  private demoSeq = 0;
  private inputWidth: number = DETECTION.inputMaxWidth;
  private inputCeiling: number = DETECTION.inputMaxWidth;
  private handEveryNth: number = DETECTION.handEveryNthFrame;
  private slowStreak = 0;
  private fastStreak = 0;
  private lastBackoffAt = 0;
  private inferenceTimes: number[] = [];
  private rafFrames = 0;
  private rafFps = 0;
  private rafWindowStartedAt = 0;
  private lastRafAt = 0;
  private rafGaps: number[] = [];
  private longTasks: number[] = [];
  private cameraRequestedAt = 0;
  private cameraReadyAt = 0;
  private modelsReadyAt = 0;
  private loadStartedAt = 0;
  private loadStages: { stage: string; atMs: number; detail?: string }[] = [];
  private personTrackSeq = 0;
  private personTrackId: string | null = null;
  private lastPersonSeenAt = 0;
  private frameLog: FrameTracking[] = [];
  private lastObservation: Observation | null = null;
  private activeResult: SearchResult | null = null;
  private latestCandidates: SearchResult[] = [];
  private lastPreviewFrame = 0;
  private previewFrames = 0;
  private previewFps = 0;
  private inferFrames = 0;
  private inferFps = 0;
  private lastStatsAt = 0;
  private lastResultChangeAt = 0;
  private lastMatchAt = 0;
  private cameraStartedAt = 0;
  private mimic: MimicState | null = null;
  private recentMimic: string[] = [];
  private mimicFraming: MimicFraming = "upper";
  private lastRenderedResultKey = "";
  private lastNoMatchKey = "";
  private lastStatusText = "";
  private debug = new URLSearchParams(location.search).has("debug");
  private demoImage: HTMLCanvasElement | null = null;
  private demoBusy = false;
  private modelProgress: LoadProgress | null = null;
  private rvfcHandle: number | null = null;
  private toastTimer: number | null = null;
  private exportUrl: string | null = null;
  private destroyed = false;

  constructor(root: HTMLElement) {
    this.root = root;
    const profile = selectDetectionProfile({
      viewportWidth: window.innerWidth,
      devicePixelRatio: window.devicePixelRatio,
    });
    this.inputWidth = profile.inputMaxWidth;
    this.inputCeiling = profile.inputMaxWidth;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          this.longTasks.push(entry.duration);
          if (this.longTasks.length > 200) this.longTasks.shift();
        }
      }).observe({ entryTypes: ["longtask"] });
    } catch {
      // Long-task observation is optional (Safari).
    }
  }

  async init(): Promise<void> {
    this.renderShell();
    this.bindShell();
    await this.loadCatalogAndShots();
    this.renderExamples();
    this.renderInitialPanel();
    this.updateHeroStat();
    if (this.debug) this.renderDebug();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="shell">
        <header class="topbar">
          <a class="brand" href="./" aria-label="Meme Mirror нүүр">
            <span class="brand-mark" aria-hidden="true">◉</span>
            <span>Meme Mirror</span>
          </a>
          <nav aria-label="Туслах цэс">
            <button class="ghost-btn" id="aboutBtn" type="button">Хэрхэн ажилладаг вэ?</button>
          </nav>
        </header>

        <section class="hero" aria-labelledby="heroTitle">
          <div>
            <p class="eyebrow">Камер + мем + нэг агшин</p>
            <h1 id="heroTitle">Камерын өмнө хөдөл.<br />Танд ойр мем гарна.</h1>
            <p>Инээмсэглэ, гараа өргө, толгойгоо хазайлга. Камерын харагдацтай зэрэгцэн хамгийн ойр мем, яагаад таарсныг нь харуулна. Микрофон шаардахгүй.</p>
          </div>
          <aside class="hero-stat" aria-label="Каталогийн төлөв">
            <strong id="heroCount">—</strong>
            <span>камерт бэлэн мем<br /><span id="heroSub">индекс ачаалж байна</span></span>
          </aside>
        </section>

        <main>
          <section class="workspace" aria-label="Камер ба мемийн талбар">
            <div class="column">
              <div class="camera-card">
                <div class="camera-frame" id="cameraFrame">
                  <video id="video" playsinline muted aria-label="Камерын урьдчилж харах дүрс"></video>
                  <canvas class="overlay" id="overlay" aria-hidden="true"></canvas>
                  <div class="camera-empty" id="cameraEmpty">
                    <span class="big" aria-hidden="true">◉</span>
                    <h2>Камер асаахад бэлэн</h2>
                    <p>Камер зөвхөн та товч дарсны дараа асна. Хажуугийн жишээ мемүүдээс ямар хөдөлгөөн хайдагийг харна уу.</p>
                  </div>
                  <div class="camera-badge" id="cameraBadge"><span class="dot"></span><span id="cameraBadgeText">Камер унтарсан</span></div>
                  <div class="countdown" id="countdown" role="timer" aria-live="off" hidden><strong id="countdownNum">3</strong><span id="countdownLabel">Бэлэн болоорой</span></div>
                </div>
                <div class="camera-controls">
                  <button class="primary-btn" id="startBtn" type="button">Камер асаах</button>
                  <button class="danger-btn" id="stopBtn" type="button" hidden>Камер унтраах</button>
                  <select id="cameraSelect" aria-label="Камер сонгох" hidden></select>
                  <button class="secondary-btn" id="demoBtn" type="button">Камергүй турших</button>
                </div>
              </div>
              <p class="privacy-line">${LOCK_ICON}<span>Камерын дүрс таны төхөөрөмж дээр боловсруулагдана. Видео, зураг сервер рүү илгээгдэхгүй. Микрофон ашиглахгүй.</span></p>
              <div class="status-line" id="statusLine" role="status" aria-live="polite"><span class="dot"></span><span id="statusText">Камер асаахыг хүлээж байна.</span></div>
              <div class="debug-panel" id="debugPanel" hidden></div>
            </div>

            <div class="column">
              <div class="examples" id="examples">
                <div class="examples-head"><h3>Жишээ хөдөлгөөн</h3><span>Зөвшөөрөлтэй эх зургууд</span></div>
                <div class="example-strip" id="exampleStrip"></div>
              </div>
              <div class="meme-card">
                <div class="mode-tabs" role="tablist" aria-label="Горим">
                  <button class="mode-tab" id="findTab" role="tab" aria-selected="true" aria-controls="memePanel" type="button">Мемээ ол</button>
                  <button class="mode-tab" id="mimicTab" role="tab" aria-selected="false" aria-controls="memePanel" type="button">Мемийг дуурай</button>
                </div>
                <div class="meme-body" id="memePanel" role="tabpanel">
                  <div class="result-visual" id="resultVisual">
                    <div class="placeholder"><span class="glyph" aria-hidden="true">☺</span><strong>Таны мем энд гарна</strong><span>«Мемээ ол» горимд хамгийн ойр тохирол харагдана.</span></div>
                  </div>
                  <div id="resultContent"></div>
                </div>
              </div>
            </div>
          </section>

          <section class="how" aria-label="Хэрхэн ажилладаг">
            <article><h3>1. Зөвшөөрөл</h3><p>Камер зөвхөн таны товчны дараа асна. Бүх шинжилгээ браузер дотор MediaPipe-аар хийгдэнэ.</p></article>
            <article><h3>2. Хөдөлгөөн</h3><p>Нүүр, гар, биеийн байрлалыг ижил шинжийн хэлээр гаргаж, каталогтой харьцуулна. Нэр, нас, хүйс таахгүй.</p></article>
            <article><h3>3. Тогтвортой үр дүн</h3><p>Ойролцоо хоёр мем хооронд сэгсрэхгүйн тулд шинэ тэргүүлэгч тодорхой хугацаанд тогтворжсоны дараа л солигдоно.</p></article>
          </section>
        </main>

        <footer>
          <span>Камерын дүрс төхөөрөмж дээр боловсруулагдана. Код MIT; зураг бүрийн лиценз тусад нь.</span>
          <nav aria-label="Доод цэс">
            <a href="${esc(assetUrl("attribution.html"))}" target="_blank" rel="noopener">Зургийн эх сурвалж</a>
            <button class="text-btn" id="aboutBtn2" type="button">Арга, хязгаарлалт</button>
            <a href="${esc(assetUrl("data/catalog-report.json"))}" target="_blank" rel="noopener">Каталогийн тайлан</a>
            <a href="https://github.com/JinLight0818/meme-mirror-live" target="_blank" rel="noopener">GitHub</a>
          </nav>
        </footer>
      </div>

      <dialog id="attributionDialog" aria-labelledby="attrTitle">
        <div class="dialog-head"><h2 id="attrTitle">Эх сурвалж ба лиценз</h2><button class="text-btn" data-close-dialog type="button">Хаах</button></div>
        <div class="dialog-body" id="attrBody"></div>
      </dialog>

      <dialog id="aboutDialog" aria-labelledby="aboutTitle">
        <div class="dialog-head"><h2 id="aboutTitle">Хэрхэн ажилладаг, юуг мэдэхгүй вэ?</h2><button class="text-btn" data-close-dialog type="button">Хаах</button></div>
        <div class="dialog-body" id="aboutBody"></div>
      </dialog>

      <dialog id="demoDialog" aria-labelledby="demoTitle">
        <div class="dialog-head"><h2 id="demoTitle">Камергүйгээр турших</h2><button class="text-btn" data-close-dialog type="button">Хаах</button></div>
        <div class="dialog-body">
          <p>Зөвшөөрөлтэй жишээ зураг сонгох эсвэл өөрийн зураг оруулна уу. Энэ нь камерын оронд ижил хайлтын кодыг дуудна. Зураг сервер рүү илгээгдэхгүй.</p>
          <div class="shot-grid" id="shotGrid"></div>
          <details class="tips" id="sampleCredits" style="margin-top:10px"><summary>Жишээ зургуудын эх сурвалж</summary></details>
          <div class="upload-row">
            <label class="small-btn secondary-btn" for="demoFile">Зураг сонгох<input class="sr-only" id="demoFile" type="file" accept="image/*" /></label>
            <span id="demoStatus" role="status" aria-live="polite"></span>
          </div>
          <p id="demoNote" class="privacy-line">${LOCK_ICON}<span>Жишээ зургууд нь каталогийн зөвшөөрөлтэй эхүүдээс авсан. Хүний бичлэг биш.</span></p>
        </div>
      </dialog>

      <div class="sr-only" id="resultAnnounce" role="status" aria-live="polite"></div>
      <div class="toast" id="toast" hidden role="status" aria-live="polite"></div>
    `;
    this.video = $("#video", this.root);
    this.canvas = $("#overlay", this.root);
  }

  private bindShell(): void {
    $("#startBtn", this.root)?.addEventListener("click", () => void this.startCamera());
    $("#stopBtn", this.root)?.addEventListener("click", () => this.stopCamera("Камер унтарлаа."));
    $("#demoBtn", this.root)?.addEventListener("click", () => void this.openDemo());
    $("#findTab", this.root)?.addEventListener("click", () => this.setMode("find"));
    $("#mimicTab", this.root)?.addEventListener("click", () => this.setMode("mimic"));
    $("#aboutBtn", this.root)?.addEventListener("click", () => this.openAbout());
    $("#aboutBtn2", this.root)?.addEventListener("click", () => this.openAbout());
    $("#cameraSelect", this.root)?.addEventListener("change", (e) => {
      const deviceId = (e.target as HTMLSelectElement).value;
      if (!deviceId) return;
      this.stopCamera("Камер солигдож байна…", false);
      void this.startCamera(deviceId);
    });
    for (const el of this.root.querySelectorAll("[data-close-dialog]")) {
      el.addEventListener("click", () => (el.closest("dialog") as HTMLDialogElement)?.close());
    }
    $("#demoFile", this.root)?.addEventListener("change", (e) => void this.handleFile(e));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && this.stream) {
        this.stopCamera("Таб идэвхгүй болсон тул камер унтарлаа. Камер автоматаар дахин асахгүй.");
      }
    });
    window.addEventListener("pagehide", () => this.dispose());
    this.updateModeTabs();
  }

  private async loadCatalogAndShots(): Promise<void> {
    try {
      this.index = await loadCatalog();
      document.title = `Meme Mirror — ${this.index.counts.cameraReady} мем`;
    } catch (e) {
      this.indexError = e instanceof CatalogError ? e : new CatalogError("Каталог ачаалагдсангүй.", String(e), "");
      this.renderCatalogError(this.indexError);
    }
    this.demoShots = await loadDemoShots();
  }

  private async openDemo(): Promise<void> {
    const dialog = $("#demoDialog", this.root) as HTMLDialogElement;
    const grid = $("#shotGrid", this.root);
    if (grid) {
      if (!this.demoShots.length) {
        grid.innerHTML = `<p class="tips">Жишээ зураг бэлтгэгдээгүй байна. Доорхоос өөрийн зургаа сонгож болно.</p>`;
      } else {
        grid.innerHTML = this.demoShots
          .map(
            (s) => `<button class="shot-card" type="button" data-shot="${esc(s.id)}">
              <img src="${esc(assetUrl(s.image))}" alt="" loading="lazy" />
              <span>${esc(s.label)}<br /><small>${esc(s.author)} · ${esc(s.license)}</small></span>
            </button>`,
          )
          .join("");
        for (const btn of grid.querySelectorAll<HTMLButtonElement>("[data-shot]")) {
          btn.addEventListener("click", () => {
            const shot = this.demoShots.find((s) => s.id === btn.dataset.shot);
            dialog.close();
            if (shot) void this.runDemoImage(assetUrl(shot.image), shot.label);
          });
        }
        const credits = document.getElementById("sampleCredits");
        if (credits) {
          credits.innerHTML =
            "<summary>Жишээ зургуудын эх сурвалж</summary>" +
            this.demoShots
              .map(
                (s) =>
                  `<p><a href="${esc(s.sourceUrl)}" target="_blank" rel="noopener">${esc(s.label)}</a> — ${esc(
                    s.author,
                  )}, ${esc(s.license)}</p>`,
              )
              .join("");
        }
      }
    }
    if (dialog.showModal && !dialog.open) dialog.showModal();
    void this.ensureDetector();
  }

  private async handleFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const dialog = $("#demoDialog", this.root) as HTMLDialogElement | null;
    dialog?.close();
    const url = URL.createObjectURL(file);
    try {
      await this.runDemoImage(url, file.name || "Оруулсан зураг");
    } finally {
      URL.revokeObjectURL(url);
      input.value = "";
    }
  }

  private async runDemoImage(url: string, label: string): Promise<void> {
    if (!this.index) {
      this.setStatus("Каталог ачаалагдаагүй тул хайлт хийх боломжгүй.", "error");
      return;
    }
    if (this.demoBusy) return;
    this.demoBusy = true;
    this.setStatus(`«${label}» зургийг боловсруулж байна…`, "loading");
    try {
      const runtime = await this.ensureDetector();
      if (!runtime) return;
      const img = await this.loadImage(url);
      const canvas = document.createElement("canvas");
      const max = 960;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context үүсгэж чадсангүй.");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const capturedAt = performance.now();
      const result = await runtime.detect(canvas, capturedAt, {
        runHands: true,
        frameSeq: ++this.demoSeq,
      });
      const observation = extractObservation(result.raw, canvas.width / canvas.height, result.capturedAt);
      observation.tracking = {
        sessionId: this.sessionId,
        frameSeq: result.frameSeq,
        source: "demo",
        personTrackId: `demo-${this.sessionId}-${result.frameSeq}`,
        capturedAt: result.capturedAt,
      };
      this.lastObservation = observation;
      if (this.mode === "mimic" && this.mimic) {
        const scored = scoreTemplate(this.mimic.target, observation);
        const snapshot = canvas.toDataURL("image/jpeg", 0.8);
        const now = performance.now();
        this.mimic.phase = "done";
        this.mimic.samples = [{ observation, score: scored.best.score, at: now }];
        this.mimic.best = this.mimic.samples[0];
        this.mimic.bestSnapshot = snapshot;
        this.mimic.captureStartedAt = now;
        this.mimic.captureEnd = now + MIMIC.durationMs;
        this.renderMimicDone(this.mimic, {
          observation,
          score: scored.best.score,
          advice: mimicAdvice(this.mimic.target, observation),
        });
        this.setStatus("Жишээ зураг дээр зорилтот мемтэй харьцууллаа. Энэ нь хүний бичлэг биш.", "ok");
        return;
      }
      const results = searchCatalog(this.index, observation, 3);
      this.latestCandidates = results;
      if (results.length) {
        this.showResult(results[0], `${results[0].reason} «${label}» зургаар туршсан; амьд камер биш.`);
        this.setStatus("Зураг дээр бодит хайлт ажиллалаа.", "ok");
      } else {
        this.activeResult = null;
        this.lastRenderedResultKey = "";
        this.renderNoMatch(observation, results);
        this.setStatus("Энэ зурган дээр хангалттай итгэлтэй тохирол олдсонгүй.", "error");
      }
    } catch (e) {
      console.error(e);
      this.setStatus(
        e instanceof VisionError ? `${e.message} (${e.stage})` : `Зураг боловсруулахад алдаа гарлаа: ${(e as Error).message}`,
        "error",
      );
    } finally {
      this.demoBusy = false;
    }
  }

  private loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Зургийг нээж чадсангүй."));
      img.src = url;
    });
  }

  private ensureDetector(): Promise<VisionRuntime | null> {
    if (this.runtime?.isReady) return Promise.resolve(this.runtime);
    if (this.runtimePromise) return this.runtimePromise;
    this.runtimePromise = this.loadDetector().finally(() => {
      this.runtimePromise = null;
    });
    return this.runtimePromise;
  }

  private async loadDetector(): Promise<VisionRuntime | null> {
    this.cameraState = "loading-models";
    this.modelProgress = null;
    this.loadStages = [];
    this.loadStartedAt = performance.now();
    this.setStatus("Харааны загварууд ачаалж байна…", "loading", true);
    this.updateCameraControls();
    const runtime = new VisionRuntime({
      maxPeople: DETECTION.maxPeople,
      handMaxAgeMs: DETECTION.handMaxAgeMs,
      search: location.search,
    });
    try {
      await runtime.load(import.meta.env.BASE_URL, (p) => {
        this.modelProgress = p;
        this.loadStages.push({ stage: p.stage, atMs: performance.now() - this.loadStartedAt, detail: p.detail });
        if (p.stage !== "ready") this.setStatus(p.detail ?? "Загвар ачаалж байна…", "loading", true);
      });
      this.modelsReadyAt = performance.now();
      this.runtime = runtime;
      this.cameraState = "idle";
      this.updateCameraControls();
      this.setStatus("Харааны загварууд бэлэн.", "ok");
      if (runtime.warnings.length) this.toast(runtime.warnings[0]);
      return runtime;
    } catch (e) {
      this.cameraState = "error";
      this.updateCameraControls();
      runtime.close();
      const err = e as VisionError;
      console.error(err);
      this.visionError = `${err.message ?? "Загвар ачаалагдсангүй."} ${err.detail ?? ""} Камергүй турших эсвэл хуудсыг дахин ачаална уу.`;
      this.setStatus(this.visionError, "error");
      return null;
    }
  }

  private async startCamera(deviceId?: string): Promise<void> {
    if (!this.index) {
      this.setStatus("Каталог ачаалагдаагүй байна. Эхлээд каталогийн алдааг засна уу.", "error");
      return;
    }
    if (this.cameraState === "starting" || this.cameraState === "live") return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setStatus("Энэ браузер камерын API дэмжихгүй байна. Камергүй туршихыг ашиглана уу.", "error");
      return;
    }
    const sessionId = ++this.sessionId;
    const profile = selectDetectionProfile({
      viewportWidth: window.innerWidth,
      devicePixelRatio: window.devicePixelRatio,
    });
    this.cameraState = "starting";
    this.cameraRequestedAt = performance.now();
    this.cameraReadyAt = 0;
    this.firstMatchLatency = 0;
    this.firstReliableMatchAt = 0;
    this.frameSeq = 0;
    this.frameLog = [];
    this.inferencePending = false;
    this.inferenceTimes = [];
    this.rafGaps = [];
    this.slowStreak = 0;
    this.fastStreak = 0;
    this.lastBackoffAt = 0;
    this.inputCeiling = profile.inputMaxWidth;
    this.inputWidth = profile.inputMaxWidth;
    this.inferInterval = DETECTION.intervalMs;
    this.handEveryNth = DETECTION.handEveryNthFrame;
    this.personTrackSeq = 0;
    this.personTrackId = null;
    this.lastPersonSeenAt = 0;
    this.frameLog = [];
    this.stabilizer.reset();
    this.activeResult = null;
    this.latestCandidates = [];
    this.lastObservation = null;
    this.lastRenderedResultKey = "";
    this.setStatus("Камерын зөвшөөрөл асууж байна…", "loading", true);
    this.updateCameraControls();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 960 } }
          : { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 960 } },
      });
    } catch (e) {
      if (sessionId !== this.sessionId) return;
      this.cameraState = "error";
      this.updateCameraControls();
      this.setStatus(this.cameraErrorMessage(e), "error");
      return;
    }
    if (document.visibilityState === "hidden" || sessionId !== this.sessionId) {
      for (const track of stream.getTracks()) track.stop();
      this.cameraState = "idle";
      this.updateCameraControls();
      if (sessionId === this.sessionId) {
        this.setStatus("Таб идэвхгүй үед камер асахгүй. Дахин товчлоорой.", "default");
      }
      return;
    }
    this.stream = stream;
    const video = this.video;
    if (!video) return;
    video.srcObject = stream;
    $("#cameraFrame", this.root)?.classList.add("is-live");
    try {
      await video.play();
    } catch {
      if (sessionId === this.sessionId) {
        this.setStatus("Камерын дүрсийг эхлүүлж чадсангүй. Дахин товчлоод үзээрэй.", "error");
        this.stopCamera("Камерын дүрсийг эхлүүлж чадсангүй.");
      }
      return;
    }
    await this.populateCameras();
    const runtime = await this.ensureDetector();
    if (!runtime) {
      const detail = this.visionError ?? "Загвар ачаалагдаагүй тул камер унтарлаа.";
      this.stopCamera("", false);
      this.setStatus(detail, "error");
      return;
    }
    if (sessionId !== this.sessionId || this.stream !== stream) {
      for (const track of stream.getTracks()) track.stop();
      if (this.stream === stream) this.stream = null;
      return;
    }
    runtime.setSession(sessionId);
    $("#cameraBadgeText", this.root)!.textContent = "Камер асаалттай";
    document.body.classList.add("is-live");
    this.cameraState = "live";
    this.cameraReadyAt = performance.now();
    this.cameraStartedAt = this.cameraReadyAt;
    this.setStatus("Камер бэлэн. Нүүрээ харуулаад хөдөлж эхэл.", "ok");
    this.updateCameraControls();
    this.startPreviewFps();
    this.lastInfer = 0;
    this.lastRafAt = 0;
    this.rafWindowStartedAt = 0;
    this.rafFrames = 0;
    this.raf = requestAnimationFrame(this.loop);
    this.renderInitialPanel();
  }

  private cameraErrorMessage(e: unknown): string {
    const name = (e as DOMException)?.name ?? "";
    switch (name) {
      case "NotAllowedError":
      case "PermissionDeniedError":
        return "Камерын зөвшөөрөл өгөгдөөгүй. Хөтчийн хаягийн мөрний камерын дүрсэн дээр дараад зөвшөөрөх эсвэл «Камергүй турших»-ийг ашиглана уу.";
      case "NotFoundError":
      case "DevicesNotFoundError":
        return "Камер олдсонгүй. Төхөөрөмж дээр камер байхгүй бол «Камергүй турших»-ийг ашиглана уу.";
      case "NotReadableError":
      case "TrackStartError":
        return "Камерыг өөр апп ашиглаж байна. Бусад аппыг хаагаад дахин оролдоно уу.";
      case "OverconstrainedError":
        return "Сонгосон камер тохиромжгүй байна. Өөр камер сонгох эсвэл дахин оролдоно уу.";
      case "SecurityError":
        return "Камер ашиглахын тулд HTTPS эсвэл localhost шаардлагатай.";
      default:
        return `Камер асаахад алдаа гарлаа: ${(e as Error)?.message ?? "тодорхойгүй алдаа"}. Камергүй туршихыг ашиглаж болно.`;
    }
  }

  private async populateCameras(): Promise<void> {
    const select = $("#cameraSelect", this.root) as HTMLSelectElement | null;
    if (!select) return;
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
      select.innerHTML = devices
        .map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Камер ${i + 1}`)}</option>`)
        .join("");
      select.hidden = devices.length < 2;
      const active = this.stream?.getVideoTracks()[0]?.getSettings().deviceId;
      if (active) select.value = active;
    } catch {
      select.hidden = true;
    }
  }

  private startPreviewFps(): void {
    this.previewFrames = 0;
    this.previewFps = 0;
    this.lastPreviewFrame = performance.now();
    const video = this.video as (HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }) | null;
    if (!video || !video.requestVideoFrameCallback) return;
    const tick = () => {
      this.previewFrames++;
      const now = performance.now();
      if (now - this.lastPreviewFrame >= 1000) {
        this.previewFps = Math.round((this.previewFrames * 1000) / (now - this.lastPreviewFrame));
        this.previewFrames = 0;
        this.lastPreviewFrame = now;
        if (this.debug) this.renderDebug();
      }
      if (this.stream) this.rvfcHandle = video.requestVideoFrameCallback!(tick);
    };
    this.rvfcHandle = video.requestVideoFrameCallback(tick);
  }

  private loop = (): void => {
    if (!this.stream || this.destroyed) return;
    const now = performance.now();
    if (this.lastRafAt) {
      this.rafGaps.push(now - this.lastRafAt);
      if (this.rafGaps.length > 600) this.rafGaps.shift();
    }
    this.lastRafAt = now;
    if (!this.rafWindowStartedAt) this.rafWindowStartedAt = now;
    this.rafFrames++;
    if (now - this.rafWindowStartedAt >= 1000) {
      this.rafFps = Math.round((this.rafFrames * 1000) / (now - this.rafWindowStartedAt));
      this.rafFrames = 0;
      this.rafWindowStartedAt = now;
      this.inferFps = this.inferFrames;
      this.inferFrames = 0;
      if (this.debug) this.renderDebug();
    }

    const video = this.video;
    if (video && video.readyState >= 2 && !this.inferencePending && now - this.lastInfer >= this.inferInterval) {
      const sessionId = this.sessionId;
      const frameSeq = ++this.frameSeq;
      const runHands =
        !!this.runtime?.hasHands &&
        (frameSeq === 1 || frameSeq % Math.max(1, this.handEveryNth) === 0);
      this.inferencePending = true;
      this.lastInfer = now;
      void this.inferFrame(video, sessionId, frameSeq, now, runHands);
    }
    this.drawOverlay();
    if (this.mimic && this.mimic.phase !== "ready" && this.mimic.phase !== "done") this.updateCountdownUi(now);
    this.raf = requestAnimationFrame(this.loop);
  };

  private async inferFrame(
    video: HTMLVideoElement,
    sessionId: number,
    frameSeq: number,
    capturedAt: number,
    runHands: boolean,
  ): Promise<void> {
    let source: ImageBitmap | HTMLCanvasElement | null = null;
    let width = 0;
    let height = 0;
    try {
      const runtime = this.runtime;
      if (!runtime || sessionId !== this.sessionId) return;
      const prepared = await this.prepareFrame(video, runtime.activeMode === "worker");
      if (!prepared) return;
      source = prepared.source;
      width = prepared.width;
      height = prepared.height;
      if (sessionId !== this.sessionId) {
        if (source instanceof ImageBitmap) source.close();
        return;
      }
      const result = await runtime.detect(source, capturedAt, { runHands, frameSeq });
      if (sessionId !== this.sessionId) return;
      const observation = extractObservation(result.raw, width / Math.max(1, height), result.capturedAt);
      observation.tracking = {
        sessionId,
        frameSeq,
        source: "camera",
        personTrackId: this.trackPerson(observation, result.capturedAt),
        capturedAt: result.capturedAt,
      };
      this.frameLog.push(observation.tracking);
      if (this.frameLog.length > 30) this.frameLog.shift();
      this.lastObservation = observation;
      this.inferFrames++;
      this.recordInference(result.inferenceMs, width, height, runHands);
      this.handleObservation(observation, result.capturedAt);
      if (!this.firstMatchLatency && this.activeResult) {
        this.firstMatchLatency = performance.now() - this.cameraRequestedAt;
        this.firstReliableMatchAt = performance.now();
      }
    } catch (e) {
      if (e instanceof VisionCancelledError) return;
      console.error("inference", e);
      if (this.cameraState === "live" && sessionId === this.sessionId) {
        this.setStatus("Кадр боловсруулахад алдаа гарлаа. Камерыг унтрааж дахин асаана уу.", "error");
      }
    } finally {
      if (source instanceof ImageBitmap) {
        try {
          source.close();
        } catch {
          // The worker owns a transferred bitmap and closes it after inference.
        }
      }
      if (sessionId === this.sessionId) this.inferencePending = false;
    }
  }

  private async prepareFrame(
    video: HTMLVideoElement,
    forWorker: boolean,
  ): Promise<{ source: ImageBitmap | HTMLCanvasElement; width: number; height: number } | null> {
    if (!video.videoWidth || !video.videoHeight) return null;
    const scale = Math.min(1, this.inputWidth / video.videoWidth);
    const width = Math.max(2, Math.round(video.videoWidth * scale));
    const height = Math.max(2, Math.round(video.videoHeight * scale));
    if (forWorker) {
      try {
        const bitmap = await createImageBitmap(video, {
          resizeWidth: width,
          resizeHeight: height,
          resizeQuality: "low",
        });
        return { source: bitmap, width: bitmap.width, height: bitmap.height };
      } catch {
        // Fall through to the canvas path; runtime will transfer a bitmap copy.
      }
    }
    const canvas = this.detectionFrame(video);
    return canvas ? { source: canvas, width: canvas.width, height: canvas.height } : null;
  }

  private recordInference(ms: number, width: number, height: number, handsRan: boolean): void {
    this.inferenceTimes.push(ms);
    if (this.inferenceTimes.length > 600) this.inferenceTimes.shift();
    if (this.debug) {
      const panel = $("#debugPanel", this.root);
      if (panel) panel.dataset.lastInference = `${ms.toFixed(1)}ms ${width}x${height} hands=${handsRan ? "on" : "cached"}`;
    }
    // Judge headroom from a rolling window, not one warm-up frame. A single
    // 300 ms frame must not shrink the input for the rest of the session.
    const recent = this.inferenceTimes.slice(-24);
    const p50 = percentile(recent, 50) ?? ms;
    const p95 = percentile(recent, 95) ?? ms;
    if (recent.length >= 16 && p95 > 200 && p50 > 120) {
      this.slowStreak++;
      this.fastStreak = 0;
    } else if (recent.length >= 24 && p50 < DETECTION.fastInferenceMs && p95 < 140) {
      this.fastStreak++;
      this.slowStreak = 0;
    } else {
      this.slowStreak = 0;
      this.fastStreak = 0;
    }
    if (
      this.slowStreak >= DETECTION.slowFramesBeforeBackoff &&
      performance.now() - this.lastBackoffAt > DETECTION.backoffCooldownMs
    ) {
      this.slowStreak = 0;
      this.lastBackoffAt = performance.now();
      this.backOffLoad();
    } else if (this.fastStreak >= DETECTION.fastFramesBeforeRecovery) {
      this.fastStreak = 0;
      this.recoverLoad();
    }
  }

  private backOffLoad(): void {
    const profile = selectDetectionProfile({
      viewportWidth: window.innerWidth,
      devicePixelRatio: window.devicePixelRatio,
      lastInferenceMs: DETECTION.slowInferenceMs + 1,
      currentWidth: this.inputWidth,
      currentInterval: this.inferInterval,
    });
    const lower = [...DETECTION.inputWidthSteps].reverse().find((w) => w < this.inputWidth);
    this.inputWidth = Math.max(DETECTION.minInputMaxWidth, lower ?? DETECTION.minInputMaxWidth);
    this.inferInterval = Math.min(
      DETECTION.maxIntervalMs,
      Math.max(this.inferInterval + 20, profile.intervalMs),
    );
    if (this.handEveryNth < DETECTION.maxHandEveryNthFrame) this.handEveryNth++;
    if (this.debug) {
      console.info("[adaptive] backoff", {
        inputWidth: this.inputWidth,
        intervalMs: this.inferInterval,
        handEveryNth: this.handEveryNth,
        p50: percentile(this.inferenceTimes.slice(-24), 50),
        p95: percentile(this.inferenceTimes.slice(-24), 95),
      });
      this.renderDebug();
    }
  }

  private recoverLoad(): void {
    this.inferInterval = Math.max(DETECTION.minIntervalMs, this.inferInterval - 10);
    if (this.handEveryNth > DETECTION.handEveryNthFrame) {
      this.handEveryNth--;
      return;
    }
    const steps = DETECTION.inputWidthSteps;
    const next = steps.find((w) => w > this.inputWidth) ?? steps[steps.length - 1];
    this.inputWidth = Math.min(this.inputCeiling, next);
    if (this.debug) {
      console.info("[adaptive] recover", {
        inputWidth: this.inputWidth,
        intervalMs: this.inferInterval,
        handEveryNth: this.handEveryNth,
      });
    }
  }

  private trackPerson(observation: Observation, now: number): string | null {
    const present = observation.facePresent || observation.bodyVisible;
    if (!present) {
      if (now - this.lastPersonSeenAt > STABILITY.clearAfterMs) this.personTrackId = null;
      return this.personTrackId;
    }
    if (!this.personTrackId || now - this.lastPersonSeenAt > STABILITY.clearAfterMs) {
      this.personTrackId = `P${++this.personTrackSeq}`;
    }
    this.lastPersonSeenAt = now;
    return this.personTrackId;
  }

  public getMetrics(): Record<string, unknown> {
    const runtime = this.runtime;
    const resources = runtime?.getResourceEntries() ?? [];
    const bytes = resources.reduce((sum, r) => sum + (r.transferSize || 0), 0);
    const encodedBytes = resources.reduce((sum, r) => sum + (r.encodedBodySize || 0), 0);
    const byType: Record<string, number> = {};
    for (const r of resources) {
      const ext = r.name.split("?")[0].split(".").pop()?.toLowerCase() || "other";
      byType[ext] = (byType[ext] ?? 0) + (r.transferSize || 0);
    }
    return {
      schema: 1,
      featureModel: FEATURE_MODEL,
      sessionId: this.sessionId,
      lastFrameSeq: this.frameSeq,
      cameraState: this.cameraState,
      runtime: {
        mode: runtime?.activeMode ?? null,
        workerSupported: runtime?.supported ?? null,
        delegate: runtime?.activeDelegate ?? null,
        hasHands: runtime?.hasHands ?? null,
        loadMs: runtime?.loadMs ?? null,
        stages: runtime?.getLoadStages() ?? this.loadStages,
        warnings: runtime?.warnings ?? [],
      },
      camera: {
        requestedAt: this.cameraRequestedAt || null,
        modelsReadyAt: this.modelsReadyAt || null,
        readyAt: this.cameraReadyAt || null,
        cameraReadyMs: this.cameraReadyAt ? this.cameraReadyAt - this.cameraRequestedAt : null,
        firstMatchMs: this.firstMatchLatency || null,
        firstReliableMatchAt: this.firstReliableMatchAt || null,
        firstReliableMatchMs: this.firstReliableMatchAt
          ? this.firstReliableMatchAt - this.cameraRequestedAt
          : null,
        firstMatchAfterReadyMs:
          this.firstReliableMatchAt && this.cameraReadyAt
            ? this.firstReliableMatchAt - this.cameraReadyAt
            : null,
      },
      perf: {
        previewFps: this.previewFps,
        inferFps: this.inferFps,
        rafFps: this.rafFps,
        intervalMs: this.inferInterval,
        inputWidth: this.inputWidth,
        handEveryNth: this.handEveryNth,
        inference: summarize(this.inferenceTimes),
        rafGap: summarize(this.rafGaps),
        longTasks: {
          n: this.longTasks.length,
          totalMs: this.longTasks.reduce((a, b) => a + b, 0),
          maxMs: this.longTasks.length ? Math.max(...this.longTasks) : 0,
        },
      },
      network: {
        resources: resources.length,
        bytes,
        encodedBytes,
        byType,
        entries: resources.map((r) => ({
          path: r.name.replace(location.origin, ""),
          bytes: r.transferSize || 0,
          encodedBytes: r.encodedBodySize || 0,
          initiator: r.initiatorType,
        })),
      },
      tracking: {
        sessionId: this.sessionId,
        lastFrameSeq: this.frameSeq,
        personTrackId: this.personTrackId,
        recentFrames: this.frameLog.slice(),
      },
    };
  }

  private handleObservation(observation: Observation, now: number): void {
    if (!this.index) return;
    if (this.mode === "find") {
      const candidates = searchCatalog(this.index, observation, 3);
      this.latestCandidates = candidates;
      const person = observation.facePresent || observation.bodyVisible;
      const out = this.stabilizer.update(candidates, now, person);
      if (out.result) {
        const key = `${out.result.template.id}:${out.result.panelIndex}`;
        if (out.changed || key !== this.lastRenderedResultKey) {
          this.showResult(out.result, this.stableReason(out.result, observation));
          this.lastRenderedResultKey = key;
        }
        this.activeResult = out.result;
        this.updateLiveStatus("match", observation, candidates, out.pending);
      } else {
        this.activeResult = null;
        if (!person) {
          this.renderNoMatch(observation, candidates);
          this.updateLiveStatus("no-person", observation, candidates, out.pending);
        } else if (out.cleared) {
          this.renderNoMatch(observation, candidates);
          this.updateLiveStatus("weak", observation, candidates, false);
        } else {
          this.activeResult = null;
          this.renderNoMatch(observation, candidates);
          this.updateLiveStatus(candidates.length ? "pending" : "weak", observation, candidates, out.pending);
        }
        this.lastRenderedResultKey = "";
      }
      if (out.cleared) this.activeResult = null;
    } else if (this.mimic) {
      this.updateMimic(observation, now);
    }
  }

  private stableReason(result: SearchResult, observation: Observation): string {
    if (result.reason) return result.reason;
    if (observation.facePresent) return "Нүүр, биеийн байрлал ойролцоо байна.";
    return "Биеийн байрлал ойролцоо байна.";
  }

  private updateLiveStatus(
    kind: "match" | "pending" | "weak" | "no-person",
    observation: Observation,
    candidates: SearchResult[],
    pending: boolean,
  ): void {
    if (this.mode === "mimic") return;
    let text = "";
    let state: "default" | "ok" | "error" = "default";
    if (kind === "no-person") {
      text = "Нүүрээ камерт бүтнээр харуулна уу. Кадрын голд ойрхон зогсоорой.";
    } else if (kind === "match") {
      text = pending ? "Шинэ тохирол тогтворжиж байна…" : "Тохирол олдлоо. Хөдөлгөөнөө бариарай.";
      state = "ok";
    } else if (kind === "pending") {
      text = "Тохирлыг тогтворжуулж байна…";
    } else {
      text = this.weakTip(observation, candidates);
    }
    if (text !== this.lastStatusText) {
      this.setStatus(text, state);
      this.lastStatusText = text;
    }
  }

  private weakTip(observation: Observation, candidates: SearchResult[]): string {
    if (!observation.facePresent && !observation.bodyVisible) return "Нүүрээ камерт харуулна уу.";
    if (observation.facePresent && observation.handsInFrame === 0 && candidates.length) {
      return "Гараа камертаа бүтнээр харуулаарай. Зарим мем гар-нүүрний байрлал шаарддаг.";
    }
    if (observation.facePresent && (observation.faceBox?.h ?? 1) < 0.12) return "Камераас арай ойртож, нүүрээ тод харуулна уу.";
    return "Одоохондоо ойр мем олдсонгүй. Баяр хөөр, гайхшрал эсвэл гараа өргөх зэргээр оролдоод үзээрэй.";
  }

  private setMode(mode: Mode): void {
    if (mode === this.mode) return;
    if (this.stream) this.stopCamera("Горим солигдсон тул камер унтарлаа.", false);
    this.mode = mode;
    document.body.classList.toggle("is-mimic", mode === "mimic");
    this.activeResult = null;
    this.stabilizer.reset();
    this.lastRenderedResultKey = "";
    this.lastStatusText = "";
    this.updateModeTabs();
    if (mode === "find") {
      this.clearMimicTimer();
      this.mimic = null;
      this.setStatus("«Мемээ ол» горим. Камер асаагаад чөлөөтэй хөдөл.", "default");
      this.renderInitialPanel();
    } else {
      this.setStatus("«Мемийг дуурай» горим. Эхлээд нэг мем сонгоно.", "default");
      this.prepareMimic();
    }
    this.updateHeroStat();
  }

  private updateModeTabs(): void {
    const find = $("#findTab", this.root);
    const mimic = $("#mimicTab", this.root);
    if (!find || !mimic) return;
    find.setAttribute("aria-selected", String(this.mode === "find"));
    mimic.setAttribute("aria-selected", String(this.mode === "mimic"));
  }

  private prepareMimic(framing: MimicFraming = this.mimicFraming): void {
    if (!this.index) return;
    this.mimicFraming = framing;
    this.clearMimicTimer();
    const target = pickMimicTarget(this.index, this.recentMimic, framing);
    if (!target) {
      this.mimic = null;
      this.renderNoMatch(null, []);
      this.setStatus("Дуурайх мем олдсонгүй. Каталогт нүүр эсвэл гар-нүүрний мем нэмэгдээгүй байна.", "error");
      return;
    }
    this.recentMimic.push(target.id, target.family);
    this.recentMimic = this.recentMimic.slice(-10);
    this.mimic = {
      target,
      phase: "ready",
      countdownEnd: 0,
      captureEnd: 0,
      samples: [],
      best: null,
      bestSnapshot: null,
      lastSampleAt: 0,
      captureStartedAt: 0,
      timer: null,
    };
    this.renderMimicReady();
    this.clearOverlay();
  }

  private startMimicCapture(): void {
    if (!this.mimic) return;
    if (!this.stream || this.cameraState !== "live") {
      this.setStatus("Эхлээд камераа асаана уу. Камергүй бол «Камергүй турших»-ээр жишээ зургаар шалгаж болно.", "error");
      return;
    }
    const m = this.mimic;
    m.phase = "countdown";
    m.samples = [];
    m.best = null;
    m.bestSnapshot = null;
    m.countdownEnd = performance.now() + MIMIC.countdownMs;
    m.captureEnd = 0;
    m.lastSampleAt = 0;
    this.renderMimicCapture();
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = false;
    this.setStatus("Бэлэн болоорой. 3 секундын дараа 5 секунд дуурайна.", "default");
    this.clearMimicTimer();
    m.timer = window.setTimeout(() => {
      if (!this.mimic) return;
      this.mimic.phase = "capture";
      this.mimic.captureStartedAt = performance.now();
      this.mimic.captureEnd = this.mimic.captureStartedAt + MIMIC.durationMs;
      this.setStatus("Одоо дуурай! 5 секунд.", "ok");
      this.renderMimicCapture();
    }, MIMIC.countdownMs);
  }

  private updateMimic(observation: Observation, now: number): void {
    const m = this.mimic;
    if (!m || m.phase !== "capture") return;
    if (now - m.lastSampleAt < MIMIC.sampleIntervalMs) return;
    m.lastSampleAt = now;
    const scored = scoreTemplate(m.target, observation);
    const sample: MimicSample = { observation, score: scored.best.score, at: now };
    m.samples.push(sample);
    if (!m.best || sample.score > m.best.score) {
      m.best = sample;
      m.bestSnapshot = this.captureSnapshot();
    }
    const live = $("#liveScore", this.root);
    if (live) live.textContent = `${Math.round(scored.best.score)}/100`;
    if (now >= m.captureEnd) this.finishMimic();
  }

  private finishMimic(): void {
    const m = this.mimic;
    if (!m) return;
    this.clearMimicTimer();
    m.phase = "done";
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = true;
    if (!m.best) {
      this.setStatus("Кадр боловсруулагдсангүй. Камерын гэрэл, зайг шалгаад дахин оролдоно уу.", "error");
      this.renderMimicReady();
      return;
    }
    const best = bestFrame(m.target, m.samples.map((s) => ({ observation: s.observation, score: s.score })));
    this.setStatus(
      best && best.score >= MIMIC.passScore ? "Сайн дуурайлт! Үр дүнгээ харна уу." : "Дуурайлт болов. Сайжруулах зөвлөмжийг харна уу.",
      best && best.score >= MIMIC.passScore ? "ok" : "default",
    );
    this.renderMimicDone(m, best);
    m.bestSnapshot = m.bestSnapshot;
  }

  private captureSnapshot(): string | null {
    const video = this.video;
    if (!video || !video.videoWidth) return null;
    const canvas = document.createElement("canvas");
    const w = 640;
    const h = Math.round((video.videoHeight / video.videoWidth) * w);
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, w, h);
    ctx.restore();
    try {
      return canvas.toDataURL("image/jpeg", 0.78);
    } catch {
      return null;
    }
  }

  private clearMimicTimer(): void {
    if (this.mimic?.timer) {
      window.clearTimeout(this.mimic.timer);
      this.mimic.timer = null;
    }
  }

  private updateCountdownUi(now: number): void {
    if (!this.mimic) return;
    const el = $("#countdownNum", this.root);
    const label = $("#countdownLabel", this.root);
    if (!el || !label) return;
    if (this.mimic.phase === "countdown") {
      const left = Math.max(1, Math.ceil((this.mimic.countdownEnd - now) / 1000));
      el.textContent = String(left);
      label.textContent = "Бэлэн болоорой";
    } else if (this.mimic.phase === "capture") {
      const left = Math.max(0, (this.mimic.captureEnd - now) / 1000);
      el.textContent = left.toFixed(1);
      label.textContent = "Дуурайж байна";
    }
  }

  private renderMimicReady(): void {
    if (!this.mimic || !this.index) return;
    document.body.classList.add("has-result");
    const t = this.mimic.target;
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    visual.innerHTML = `<img src="${esc(assetUrl(t.image.preview))}" alt="${esc(t.name)} мем" />`;
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title">${esc(t.name)}</h2><p class="result-aliases">${esc(t.aliases.slice(0, 2).join(" · ") || t.tags.slice(0, 2).join(" · "))}</p></div>
        <div class="score-box"><div class="score-value">${esc(CATEGORY_LABELS[t.categories[0]] ?? "мем")}</div><span class="score-label">${t.panels.length > 1 ? `${t.panels.length} хэсэгтэй` : "нэг байрлал"}</span></div>
      </div>
      <div class="mimic-instruction">Энэ мемийг 5 секундийн турш дуурайна. Бэлэн болмогц «Бэлэн» товчийг дар. Камерт зөвхөн нүүрээ харуулж байвал бүтэн бие шаардахгүй.</div>
      <p class="reason">${esc(this.mimicInstruction(t))}</p>
      <div class="frame-row" role="group" aria-label="Камерын хүрээ сонгох">
        <span>Камерын хүрээ:</span>
        <button class="chip ${this.mimicFraming === "head" ? "accent" : ""}" id="frameHead" type="button">Нүүр / гар-нүүр</button>
        <button class="chip ${this.mimicFraming === "upper" ? "accent" : ""}" id="frameUpper" type="button">Дээд бие</button>
        <button class="chip ${this.mimicFraming === "full" ? "accent" : ""}" id="frameFull" type="button">Бүтэн бие</button>
      </div>
      <div class="button-row">
        <button class="primary-btn" id="mimicStart" type="button">${this.cameraState === "live" ? "Бэлэн — 5 секунд" : "Камер асааж эхлэх"}</button>
        <button class="secondary-btn" id="mimicNext" type="button">Өөр мем</button>
        <button class="secondary-btn" id="mimicDemo" type="button">Жишээ зургаар турших</button>
      </div>
      <div class="chip-row"><span class="chip accent">Төстэй байдлын оноо гарна</span><span class="chip">Зөвхөн таны төхөөрөмж дээр</span></div>
      <div class="tips"><strong>Зөвлөмж:</strong> Гэрэл нүүр рүүгээ тусч, камер тогтвортой байх нь сайнаар нөлөөлнө. Бүтэн биеийн мем сонговол камераас ухарч хөлөө харуулна уу.</div>
    `;
    $("#mimicStart", this.root)?.addEventListener("click", async () => {
      if (this.cameraState !== "live") {
        await this.startCamera();
        if ((this.cameraState as CameraState) === "live") this.startMimicCapture();
        return;
      }
      this.startMimicCapture();
    });
    $("#mimicNext", this.root)?.addEventListener("click", () => this.prepareMimic());
    $("#mimicDemo", this.root)?.addEventListener("click", () => void this.openDemo());
    $("#frameHead", this.root)?.addEventListener("click", () => this.prepareMimic("head"));
    $("#frameUpper", this.root)?.addEventListener("click", () => this.prepareMimic("upper"));
    $("#frameFull", this.root)?.addEventListener("click", () => this.prepareMimic("full"));
    this.updateHeroStat();
  }

  private mimicInstruction(t: MemeTemplate): string {
    const required = t.panels[0]?.features.required ?? [];
    if (required.length) {
      const phrases = required.slice(0, 3).map((k) => SIGNALS[k]?.label ?? k);
      return `Гол дохио: ${phrases.join(", ")}.`;
    }
    return t.notes || "Мемийн байрлалыг аль болох ойр дуурайна уу.";
  }

  private renderMimicCapture(): void {
    if (!this.mimic) return;
    const content = $("#resultContent", this.root);
    if (!content) return;
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title">${esc(this.mimic.target.name)}</h2><p class="result-aliases">Одоо дуурай</p></div>
        <div class="score-box"><div class="score-value" id="liveScore">—<small>/100</small></div><span class="score-label">төстэй байдлын оноо</span></div>
      </div>
      <div class="mimic-instruction">Камерынхаа өмнө мемитэй ижил байрлалд ороод 5 секунд бариарай. Кадраас гарвал тооцохгүй.</div>
      <div class="tips"><strong>Агшин бүр:</strong> хамгийн сайн кадрыг л хадгална. Бусад кадр санах ойд үлдэхгүй.</div>
    `;
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = false;
  }

  private renderMimicDone(m: MimicState, best: { observation: Observation; score: number; advice: string } | null): void {
    const t = m.target;
    const content = $("#resultContent", this.root);
    const visual = $("#resultVisual", this.root);
    if (!content || !visual) return;
    visual.innerHTML = `<img src="${esc(assetUrl(t.image.preview))}" alt="${esc(t.name)} мем" />`;
    const score = best ? Math.round(best.score) : 0;
    const at = m.best && m.captureStartedAt ? Math.max(0, Math.min(MIMIC.durationMs / 1000, (m.best.at - m.captureStartedAt) / 1000)) : 0;
    const summary =
      score >= MIMIC.passScore
        ? "Сайн дуурайлт! Одоо дараагийн мемээр үргэлжлүүлээрэй."
        : "Дуурайлт болов. Доорх нэг зөвлөмжийг дагаад дахин оролдоорой.";
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title">${esc(t.name)}</h2><p class="result-aliases">Хамгийн сайн агшин${m.best ? ` · ${at.toFixed(1)} сек` : ""}</p></div>
        <div class="score-box"><div class="score-value">${score}<small>/100</small></div><span class="score-label">төстэй байдлын оноо</span></div>
      </div>
      <div class="mimic-result">
        <figure class="snapshot"><img src="${esc(m.bestSnapshot ?? assetUrl(t.image.thumb))}" alt="Таны хамгийн сайн агшин" /><figcaption>Таны агшин</figcaption></figure>
        <figure class="snapshot"><img src="${esc(assetUrl(t.image.preview))}" alt="${esc(t.name)}" /><figcaption>Зорилтот мем</figcaption></figure>
      </div>
      <p class="reason">${esc(summary)}</p>
      <div class="button-row">
        <button class="primary-btn" id="mimicRetry" type="button">Дахин дуурайх</button>
        <button class="secondary-btn" id="mimicNext" type="button">Өөр мем</button>
        <button class="secondary-btn" id="mimicExport" type="button">PNG татах</button>
        <button class="secondary-btn" id="mimicAttr" type="button">Эх сурвалж</button>
      </div>
      <div class="tips"><strong>Нэг зөвлөмж:</strong> ${esc(best?.advice ?? "Гэрэлтэй газарт, камер тогтвортой байлгаарай.")}</div>
    `;
    $("#mimicRetry", this.root)?.addEventListener("click", () => {
      this.mimic!.phase = "ready";
      this.renderMimicReady();
    });
    $("#mimicNext", this.root)?.addEventListener("click", () => this.prepareMimic());
    $("#mimicExport", this.root)?.addEventListener("click", () => void this.exportPng());
    $("#mimicAttr", this.root)?.addEventListener("click", () => this.openAttribution(t));
    const announce = $("#resultAnnounce", this.root);
    if (announce) announce.textContent = `${t.name}. Төстэй байдлын оноо ${score} зуугаас. ${best?.advice ?? ""}`;
  }

  private showResult(result: SearchResult, statusReason: string): void {
    document.body.classList.add("has-result");
    this.lastNoMatchKey = "";
    const t = result.template;
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    const panel = t.panels[result.panelIndex] ?? t.panels[0];
    visual.innerHTML = `
      <img src="${esc(assetUrl(t.image.preview))}" alt="${esc(t.name)} мем" />
      ${
        panel.box[2] < 0.99 || panel.box[3] < 0.99
          ? `<span class="panel-highlight" style="left:${panel.box[0] * 100}%;top:${panel.box[1] * 100}%;width:${panel.box[2] * 100}%;height:${panel.box[3] * 100}%"></span>`
          : ""
      }
    `;
    const others = this.latestCandidates.filter((r) => r.template.id !== t.id);
    content.innerHTML = `
      <div class="result-meta">
        <div>
          <h2 class="result-title">${esc(t.name)}</h2>
          <p class="result-aliases">${esc(t.aliases.slice(0, 2).join(" · ") || CATEGORY_LABELS[t.categories[0]] || "мем")}</p>
        </div>
        <div class="score-box" aria-label="Төстэй байдлын оноо ${result.score} зуугаас">
          <div class="score-value">${result.score}<small>/100</small></div>
          <span class="score-label">төстэй байдлын оноо</span>
        </div>
      </div>
      <p class="reason">${esc(statusReason || result.reason)}</p>
      <div class="chip-row">
        ${t.categories.map((c) => `<span class="chip accent">${esc(CATEGORY_LABELS[c])}</span>`).join("")}
        <span class="chip">${esc(t.attribution.license)}</span>
        <span class="chip">${t.panels.length > 1 ? `${t.panels.length} хэсэг` : "нэг лавлах"}</span>
      </div>
      ${others.length ? `<details class="next-matches"><summary><span>Дараагийн ${others.length} тохирол</span><span>нээх ▾</span></summary><div class="next-list">${others
        .map(
          (o) => `<div class="next-item"><img src="${esc(assetUrl(o.template.image.thumb))}" alt="" loading="lazy" /><div><strong>${esc(o.template.name)}</strong><span>${esc(o.reason)}</span></div><span class="next-score">${o.score}</span></div>`,
        )
        .join("")}</div></details>` : ""}
      <div class="result-actions">
        <button class="secondary-btn small-btn" id="resultAttr" type="button">Эх сурвалж ба лиценз</button>
        <a class="secondary-btn small-btn" href="${esc(attributionHref(t.id))}" target="_blank" rel="noopener">Бүх attribution</a>
        ${this.mode === "find" && t.modes.includes("mimic") ? `<button class="secondary-btn small-btn" id="mimicFromResult" type="button">Энийг дуурайх</button>` : ""}
      </div>
    `;
    $("#resultAttr", this.root)?.addEventListener("click", () => this.openAttribution(t));
    $("#mimicFromResult", this.root)?.addEventListener("click", () => {
      this.mode = "mimic";
      this.updateModeTabs();
      this.mimic = {
        target: t,
        phase: "ready",
        countdownEnd: 0,
        captureEnd: 0,
        samples: [],
        best: null,
        bestSnapshot: null,
        lastSampleAt: 0,
        captureStartedAt: 0,
        timer: null,
      };
      this.renderMimicReady();
    });
    this.lastMatchAt = performance.now();
    const announce = $("#resultAnnounce", this.root);
    if (announce) announce.textContent = `${t.name}. Төстэй байдлын оноо ${result.score} зуугаас. ${statusReason || result.reason}`;
    if (this.debug) this.renderDebug();
  }

  private renderNoMatch(observation: Observation | null, candidates: SearchResult[]): void {
    document.body.classList.remove("has-result");
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    const face = observation?.facePresent;
    const hands = observation?.handsInFrame ?? 0;
    const pending = candidates.length > 0;
    const noMatchKey = `${face ? "face" : "no-face"}:${hands > 0 ? "hands" : "no-hands"}:${pending ? "pending" : "none"}`;
    if (this.lastNoMatchKey === noMatchKey && this.lastRenderedResultKey === "") return;
    this.lastNoMatchKey = noMatchKey;
    visual.innerHTML = `<div class="placeholder"><span class="glyph" aria-hidden="true">${face ? "◎" : "◌"}</span><strong>${face ? "Одоохондоо тохирол олдсонгүй" : "Нүүрээ камерт харуулна уу"}</strong><span>${face ? (hands ? "Байрлалаа арай удаан бариад үзээрэй." : "Гараа бүтнээр харуулаарай.") : "Камерын голд, гэрэлтэй газар зогсоорой."}</span></div>`;
    content.innerHTML = `
      <div class="empty-result">
        <h3>${face ? "Хөдөлгөөнөө үргэлжлүүлээрэй" : "Камер хүлээж байна"}</h3>
        <p>${pending ? "Ойролцоо мем байна. Гэхдээ итгэлтэй болохын тулд байрлалаа тогтвортой барих хэрэгтэй." : "Инээмсэглэх, гараа өргөх, толгойгоо хазайлгах зэргээр оролдоод үзээрэй. Систем таныг танихгүй, зөвхөн байрлалыг харьцуулна."}</p>
      </div>
      <div class="tips"><strong>Идэвхтэй горим:</strong> Мемээ ол. Тохирол олдоход энэ талбайд зураг, нэр, яагаад таарсныг харуулна.</div>
    `;
    this.activeResult = null;
    this.lastRenderedResultKey = "";
  }

  private renderInitialPanel(): void {
    if (this.mode !== "find") return;
    document.body.classList.remove("has-result");
    this.lastNoMatchKey = "";
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    visual.innerHTML = `<div class="placeholder"><span class="glyph" aria-hidden="true">☺</span><strong>Таны мем энд гарна</strong><span>Камер асаагаад хөдөл. Хамгийн ойр мем зэрэгцээ гарна.</span></div>`;
    content.innerHTML = `
      <div class="empty-result">
        <h3>Эхлэхэд бэлэн</h3>
        <p>Камерын зөвшөөрөл асуухад «Зөвшөөрөх» дарна уу. Дараа нь нүүрээ харуулаад инээмсэглэх, гараа өргөх, толгойгоо хазайлгах зэргээр оролдоорой.</p>
      </div>
      <div class="tips"><strong>Анхаар:</strong> Энэ нь таны хэн болохыг танихгүй. Зөвхөн нүүр, гар, биеийн байрлалын харагдах шинжийг каталогийн лавлахтай харьцуулна.</div>
    `;
    this.activeResult = null;
  }

  private renderExamples(): void {
    const strip = $("#exampleStrip", this.root);
    if (!strip) return;
    if (!this.index || !this.index.templates.length) {
      strip.innerHTML = `<div class="tips" style="grid-column:1/-1">Каталог ачаалагдсангүй. README-ийн каталог бэлтгэх командыг ажиллуулна уу.</div>`;
      return;
    }
    const picks = featuredTemplates(this.index, 3);
    strip.innerHTML = picks
      .map(
        (t) => `<div class="example-card"><img src="${esc(assetUrl(t.image.thumb))}" alt="${esc(t.name)}" loading="lazy" /><span>${esc(t.name)}</span></div>`,
      )
      .join("");
  }

  private updateHeroStat(): void {
    const count = $("#heroCount", this.root);
    const sub = $("#heroSub", this.root);
    if (!count) return;
    if (!this.index) {
      count.textContent = "—";
      if (sub) sub.textContent = "каталог ачаалагдсангүй";
      return;
    }
    count.textContent = fmt(this.index.counts.cameraReady);
    if (sub) sub.textContent = `нийт ${fmt(this.index.counts.templates)} лавлах мем`;
  }

  private setStatus(text: string, kind: "default" | "loading" | "ok" | "error" = "default", spinner = false): void {
    const line = $("#statusLine", this.root);
    const label = $("#statusText", this.root);
    if (!line || !label) return;
    line.classList.toggle("is-error", kind === "error");
    line.classList.toggle("is-ok", kind === "ok");
    label.textContent = text;
    line.querySelector(".status-spinner")?.remove();
    if (spinner || kind === "loading") {
      const s = document.createElement("span");
      s.className = "status-spinner";
      s.setAttribute("aria-hidden", "true");
      line.prepend(s);
    }
    if (kind === "error") this.lastStatusText = text;
  }

  private updateCameraControls(): void {
    const start = $("#startBtn", this.root) as HTMLButtonElement | null;
    const stop = $("#stopBtn", this.root) as HTMLButtonElement | null;
    const select = $("#cameraSelect", this.root) as HTMLSelectElement | null;
    const live = this.cameraState === "live";
    const starting = this.cameraState === "starting" || this.cameraState === "loading-models";
    if (start) {
      start.hidden = live || starting;
      start.disabled = starting;
      start.textContent = this.cameraState === "error" ? "Дахин оролдох" : "Камер асаах";
    }
    if (stop) stop.hidden = !live;
    if (select) select.disabled = starting;
    const badge = $("#cameraBadgeText", this.root);
    if (!badge) return;
    if (starting) badge.textContent = "Ачаалж байна…";
    else if (live) badge.textContent = "Камер асаалттай";
    else if (this.cameraState === "error") badge.textContent = "Камерын алдаа";
    else badge.textContent = "Камер унтарсан";
  }

  private stopCamera(message = "Камер унтарлаа.", render = true): void {
    const closedSession = ++this.sessionId;
    this.runtime?.setSession(closedSession);
    this.clearMimicTimer();
    if (this.mimic) this.mimic.phase = "ready";
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    const video = this.video as (HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }) | null;
    if (video && this.rvfcHandle !== null && video.cancelVideoFrameCallback) {
      video.cancelVideoFrameCallback(this.rvfcHandle);
      this.rvfcHandle = null;
    }
    if (video) {
      video.pause();
      video.srcObject = null;
    }
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.inferencePending = false;
    this.cameraRequestedAt = 0;
    this.cameraReadyAt = 0;
    this.firstMatchLatency = 0;
    this.firstReliableMatchAt = 0;
    this.personTrackId = null;
    this.lastPersonSeenAt = 0;
    this.rafFps = 0;
    this.lastRafAt = 0;
    this.rafWindowStartedAt = 0;
    this.lastObservation = null;
    this.activeResult = null;
    this.latestCandidates = [];
    this.stabilizer.reset();
    if (this.detectionCanvas) {
      this.detectionCanvas.getContext("2d")?.clearRect(0, 0, this.detectionCanvas.width, this.detectionCanvas.height);
      this.detectionCanvas = null;
    }
    if (this.mimic) {
      this.mimic.samples = [];
      this.mimic.best = null;
      this.mimic.bestSnapshot = null;
      this.mimic.phase = "ready";
    }
    this.lastRenderedResultKey = "";
    this.clearOverlay();
    $("#cameraFrame", this.root)?.classList.remove("is-live");
    document.body.classList.remove("is-live", "has-result");
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = true;
    this.cameraState = "idle";
    this.updateCameraControls();
    if (render) {
      this.setStatus(message, "default");
      if (this.mode === "find") this.renderInitialPanel();
      else if (this.mimic) this.renderMimicReady();
    }
  }

  private clearOverlay(): void {
    const canvas = this.canvas;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
  }

  private detectionFrame(video: HTMLVideoElement): HTMLCanvasElement | null {
    if (!video.videoWidth || !video.videoHeight) return null;
    const max = this.inputWidth;
    const scale = Math.min(1, max / video.videoWidth);
    const w = Math.max(2, Math.round(video.videoWidth * scale));
    const h = Math.max(2, Math.round(video.videoHeight * scale));
    if (!this.detectionCanvas) this.detectionCanvas = document.createElement("canvas");
    const canvas = this.detectionCanvas;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: false });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    return canvas;
  }

  private drawOverlay(): void {
    const video = this.video;
    const canvas = this.canvas;
    const frame = $("#cameraFrame", this.root);
    if (!video || !canvas || !frame) return;
    const rect = frame.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const wantW = Math.round(rect.width * dpr);
    const wantH = Math.round(rect.height * dpr);
    if (canvas.width !== wantW || canvas.height !== wantH) {
      canvas.width = wantW;
      canvas.height = wantH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    if (!this.stream || !this.lastObservation || !video.videoWidth) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.max(rect.width / vw, rect.height / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const dx = (rect.width - dw) / 2;
    const dy = (rect.height - dh) / 2;
    const px = (p: { x: number; y: number }) => [dx + p.x * dw, dy + p.y * dh] as const;
    const obs = this.lastObservation;
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = "rgba(244,197,66,0.55)";
    ctx.fillStyle = "rgba(244,197,66,0.75)";
    for (const face of obs.raw.faces) {
      if (face.points.length < 400) continue;
      const box = obs.faceBox;
      if (box && face === obs.raw.faces[0]) {
        const [x, y] = px({ x: box.x, y: box.y });
        ctx.strokeStyle = "rgba(244,197,66,0.72)";
        ctx.strokeRect(x, y, box.w * dw, box.h * dh);
      }
      for (const idx of [33, 263, 13, 14]) {
        const p = face.points[idx];
        if (!p) continue;
        const [x, y] = px(p);
        ctx.beginPath();
        ctx.arc(x, y, 1.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (const hand of obs.raw.hands) {
      for (const idx of [0, 4, 8, 12, 16, 20]) {
        const p = hand.points[idx];
        if (!p) continue;
        const [x, y] = px(p);
        ctx.fillStyle = "rgba(139,209,124,0.8)";
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (const pose of obs.raw.poses) {
      const pairs = [
        [11, 12],
        [11, 13],
        [13, 15],
        [12, 14],
        [14, 16],
        [11, 23],
        [12, 24],
        [23, 24],
      ];
      ctx.strokeStyle = "rgba(140,170,255,0.35)";
      for (const [a, b] of pairs) {
        const pa = pose.points[a];
        const pb = pose.points[b];
        if (!pa || !pb) continue;
        if ((pa.visibility ?? 0) < 0.4 || (pb.visibility ?? 0) < 0.4) continue;
        const [x1, y1] = px(pa);
        const [x2, y2] = px(pb);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }
  }

  private openAttribution(t: MemeTemplate): void {
    const dialog = $("#attributionDialog", this.root) as HTMLDialogElement;
    const body = $("#attrBody", this.root);
    if (!body) return;
    const a = t.attribution;
    body.innerHTML = `
      <h3 style="margin:0 0 6px;font-size:18px">${esc(t.name)}</h3>
      <p>${esc(t.notes)}</p>
      <div class="legal-list">
        <div class="legal-item"><strong>Зохиогч:</strong> ${esc(a.author || "эх сурвалжид тодорхойгүй")}</div>
        <div class="legal-item"><strong>Лиценз:</strong> ${esc(a.license)} ${a.licenseUrl ? `· <a href="${esc(a.licenseUrl)}" target="_blank" rel="noopener">лицензийн текст</a>` : ""}</div>
        <div class="legal-item"><strong>Эх хуудас:</strong> <a href="${esc(a.sourceUrl)}" target="_blank" rel="noopener">${esc(a.sourceUrl)}</a></div>
        <div class="legal-item"><strong>Attribution:</strong> ${esc(a.creditLine)}</div>
        <div class="legal-item"><strong>Шалгасан:</strong> ${esc(a.checkedAt)}</div>
        <div class="legal-item"><strong>Нийтлэх үндэслэл:</strong> ${esc(t.rightsBasis)} · ${esc(t.rightsStatus)}</div>
      </div>
    `;
    dialog.showModal();
  }

  private openAbout(): void {
    const dialog = $("#aboutDialog", this.root) as HTMLDialogElement;
    const body = $("#aboutBody", this.root);
    if (!body) return;
    const counts = this.index?.counts;
    body.innerHTML = `
      <p>Meme Mirror нь камерын урсгалыг зөвхөн таны төхөөрөмж дээр боловсруулна. MediaPipe Face, Hand, Pose Landmarker-аар харагдах шинж гаргаж, каталогийн лавлах шинжтэй харьцуулна. Зураг, видео сервер рүү илгээгдэхгүй; API key, нэвтрэлт, төлбөртэй AI үйлчилгээ байхгүй.</p>
      <p><strong>Юуг таахгүй вэ:</strong> хүний хэн болох, нас, хүйс, үндэс угсаа, зан чанар, дотоод сэтгэл хөдлөлийг танихгүй. Зөвхөн ам, нүд, хөмсөг, толгой, гар, биеийн геометрийн байрлалыг харьцуулна.</p>
      <p><strong>Оноо:</strong> «төстэй байдлын оноо» 0–100 нь каталогийн лавлахтай харагдах шинжийн ойролцоо байдлыг илэрхийлнэ. Энэ нь магадлал эсвэл таны хэн болохын магадлал биш.</p>
      <p><strong>Харагдах байдал:</strong> Хөл харагдахгүй байхад зөвхөн хөлийн хөдөлгөөнөөр ялгарах мем хүчтэй тохирол болохгүй. Ширээний ард суусан хүний хөлийг «буруу» гэж оноохгүй.</p>
      <p><strong>Каталог:</strong> ${counts ? `${fmt(counts.templates)} нийтлэгдсэн лавлах, ${fmt(counts.cameraReady)} камерт бэлэн.` : "индекс ачаалагдаагүй."} Зөвхөн эх сурвалж, лиценз, давхардлын шалгалт, лавлах шинж бүрэн хангасан мөрүүд орно. Эрх нь тодорхойгүй мемийг нийтлэхгүй.</p>
      <p><strong>Одоогийн хязгаарлалт:</strong> MediaPipe-ийн нэг агшны байрлалаас хөдөлгөөний чиглэлийг мэдэхгүй. Хоёр алхамт мемийг зөвхөн хэсгийн дарааллаар тусгайлан дэмжинэ. Хоёр хүний горим, GIF/WebM экспорт нь үндсэн урсгалын дараах нэмэлт юм.</p>
      <p><a href="${esc(assetUrl("attribution.html"))}" target="_blank" rel="noopener">Бүх зургийн эх сурвалж, attribution</a> · <a href="${esc(assetUrl("data/catalog-report.json"))}" target="_blank" rel="noopener">Каталогийн бүрэн тайлан (JSON)</a></p>
    `;
    dialog.showModal();
  }

  private async exportPng(): Promise<void> {
    if (!this.mimic || !this.mimic.bestSnapshot) {
      this.toast("Экспортлох агшин байхгүй байна.");
      return;
    }
    const t = this.mimic.target;
    const snapshot = this.mimic.bestSnapshot;
    const score = this.mimic.best?.score ?? 0;
    try {
      // Lazy chunk: the PNG encoder is not downloaded until this button click.
      const { createMimicPng } = await import("./png-export");
      const blob = await createMimicPng({ snapshot, template: t, score });
      if (this.exportUrl) URL.revokeObjectURL(this.exportUrl);
      const url = URL.createObjectURL(blob);
      this.exportUrl = url;
      const a = document.createElement("a");
      a.href = url;
      a.download = `meme-mirror-${t.id}.png`;
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        if (this.exportUrl === url) this.exportUrl = null;
      }, 4000);
      this.toast("PNG татагдлаа. Сервер рүү илгээгээгүй.");
    } catch (e) {
      console.error(e);
      this.toast(`PNG үүсгэхэд алдаа гарлаа: ${(e as Error).message}`);
    }
  }

  /**
   * Local-only evaluation hook (?eval=1). It runs the same detector + ranking
   * as the demo flow, but returns all candidates instead of changing the UI.
   * No image or observation is sent to a server.
   */
  public async evaluateImage(dataUrl: string): Promise<{
    observation: {
      capturedAt: number;
      aspect: number;
      facePresent: boolean;
      bodyVisible: boolean;
      handsInFrame: number;
      signals: Observation["signals"];
      tracking: FrameTracking;
    };
    candidates: { id: string; name: string; score: number; eligible: boolean }[];
  }> {
    if (!this.index) throw new Error("Каталог ачаалагдаагүй.");
    if (this.demoBusy) throw new Error("Өөр зураг боловсруулж байна.");
    this.demoBusy = true;
    try {
      const runtime = await this.ensureDetector();
      if (!runtime) throw new Error(this.visionError || "Загвар ачаалагдсангүй.");
      const img = await this.loadImage(dataUrl);
      const canvas = document.createElement("canvas");
      const max = 960;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context үүсгэж чадсангүй.");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const result = await runtime.detect(canvas, performance.now(), {
        runHands: true,
        frameSeq: ++this.demoSeq,
      });
      const observation = extractObservation(result.raw, canvas.width / canvas.height, result.capturedAt);
      const tracking: FrameTracking = {
        sessionId: this.sessionId,
        frameSeq: result.frameSeq,
        source: "demo",
        personTrackId: `eval-${this.sessionId}-${result.frameSeq}`,
        capturedAt: result.capturedAt,
      };
      observation.tracking = tracking;
      const candidates = debugCandidates(this.index, observation, 10).map((c) => ({
        id: c.id,
        name: c.name,
        score: c.score,
        eligible: c.eligible,
      }));
      return {
        observation: {
          capturedAt: observation.capturedAt,
          aspect: observation.aspect,
          facePresent: observation.facePresent,
          bodyVisible: observation.bodyVisible,
          handsInFrame: observation.handsInFrame,
          signals: observation.signals,
          tracking,
        },
        candidates,
      };
    } finally {
      this.demoBusy = false;
    }
  }

  private renderCatalogError(error: CatalogError): void {
    const content = $("#resultContent", this.root);
    const visual = $("#resultVisual", this.root);
    if (visual) {
      visual.innerHTML = `<div class="placeholder"><span class="glyph">!</span><strong>Каталог ачаалагдсангүй</strong><span>Индексийн алдааг доорх мэдээллээр шалгана уу.</span></div>`;
    }
    if (content) {
      content.innerHTML = `
        <div class="empty-result"><h3>Индексийн оношилгоо</h3><p>${esc(error.message)}</p></div>
        <div class="debug-panel">${esc(error.detail)}\n${esc(error.url)}</div>
        <div class="tips"><strong>Засвар:</strong> Репод <code>npm run catalog:build</code>, дараа нь <code>npm run dev</code> ажиллуулна уу. Нийтэлсэн сайт дээр <code>BASE_PATH</code> болон Pages-ийн дэд зам тохирч байгаа эсэхийг шалгана уу.</div>
      `;
    }
    this.setStatus("Каталог ачаалагдаагүй. Камер асаах боломжгүй.", "error");
    const start = $("#startBtn", this.root) as HTMLButtonElement | null;
    if (start) start.disabled = true;
  }

  private renderDebug(): void {
    const panel = $("#debugPanel", this.root);
    if (!panel) return;
    panel.hidden = !this.debug;
    if (!this.debug) return;
    const obs = this.lastObservation;
    const cands = this.index && obs ? debugCandidates(this.index, obs, 6) : [];
    panel.textContent = [
      `model=${FEATURE_MODEL}`,
      `backend=${this.runtime?.activeMode ?? "-"}/${this.runtime?.activeDelegate ?? "-"} hand=${this.runtime?.hasHands ? "on" : "off"} workerSupported=${this.runtime?.supported ?? "-"}`,
      `previewFPS=${this.previewFps} inferFPS=${this.inferFps} rafFPS=${this.rafFps} interval=${this.inferInterval | 0}ms input=${this.inputWidth} handEvery=${this.handEveryNth} firstMatch=${this.firstMatchLatency ? `${(this.firstMatchLatency / 1000).toFixed(1)}s` : "—"}`,
      `faces=${obs?.faceCount ?? 0} hands=${obs?.handsInFrame ?? 0} body=${obs?.bodyVisible ? "yes" : "no"}`,
      `signals=${obs ? Object.entries(obs.signals).map(([k, v]) => `${k}=${(v as number).toFixed(2)}`).join(" ") : "-"}`,
      `index=${this.index?.counts.templates ?? 0} cameraReady=${this.index?.counts.cameraReady ?? 0}`,
      ...cands.map((c) => `${c.eligible ? "✓" : " "} ${c.score} ${c.name} cov=${c.coverage.toFixed(2)} sim=${c.similarity.toFixed(2)}`),
    ].join("\n");
  }

  private toast(text: string): void {
    const el = $("#toast", this.root);
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      el.hidden = true;
    }, 3600);
  }

  private dispose(): void {
    this.destroyed = true;
    if (this.stream) for (const track of this.stream.getTracks()) track.stop();
    this.stream = null;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.clearMimicTimer();
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    if (this.exportUrl) {
      URL.revokeObjectURL(this.exportUrl);
      this.exportUrl = null;
    }
    const video = this.video;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
    this.runtime?.close();
    this.runtime = null;
    this.destroyed = true;
  }
}
