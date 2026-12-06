import {
  attributionHref,
  CatalogError,
  assetUrl,
  featuredTemplates,
  loadCatalog,
  loadDemoShots,
  type DemoShot,
} from "../catalog";
import { cameraEngine, cameraStabilityOptions, CATEGORY_LABELS, DETECTION, FIRST_LOAD_MB, MIMIC, PRELOAD, RANKING, SIGNALS } from "../config";
import type { FrameTracking, MemeTemplate, Observation, SearchIndex, SearchResult } from "../types";
import { extractObservation, FEATURE_MODEL } from "../vision/features";
import { communityIndexWith, COMMUNITY_NOTE, isCommunityTemplate, loadCommunityPack, type CommunityLoad } from "../community-pack";
import { PrivatePack } from "../private-pack/manager";
import { PACK_BLANK_IMAGE, isPackRef, isPackTemplate, packShaFromRef } from "./private-pack";
import { mountPackPanel, packButtonHtml, type PackPanelHandle } from "./private-pack-panel";
import { bestFrame, mimicAdvice, scoreTemplate, searchCatalog, debugCandidates, type MimicFraming } from "../vision/matcher";
import { MatchStabilizer, SequenceRecognizer } from "../vision/stabilizer";
import { diversify, markShown, rankCandidates, rankPoints } from "../vision/ranking";
import { SceneTracker, sceneTemplateFromMeme, searchScene } from "../vision/scene";
import { VisionError, type LoadProgress } from "../vision/detector";
import { VisionCancelledError, VisionRuntime, type FrameResult } from "../vision/runtime";
import { CameraVectorCatalog, loadVectorCatalog } from "../vision/vector-catalog";
import { VectorFilter, VectorStabilizer } from "../vision/engine-v2/stability";
import { extractVector, VECTOR_FEATURE_MODEL, type FeatureVector } from "../vision/engine-v2/vector";
import { adaptDetectionProfile, handCadence, RollingStats, selectDetectionProfile, shouldRunHands } from "../vision/performance";
import {
  captureProgress,
  countdownAnnouncement,
  countdownNumber,
  exportFileName,
  formatBytes,
  isWebmMime,
  modelStagePercent,
  pickWebmMime,
} from "./game-utils";
import { pickNonRepeatingMimic } from "./mimic-selection";
import { orderedStepViewModel, type OrderedStepProgress } from "./ordered-steps";
import {
  challengeTemplates,
  challengeUrl,
  localDateKey,
  resolveChallenge,
  todayChallenge,
  DAILY_LINK_PARAM,
  DAILY_VERSION_PARAM,
  type DailyChallenge,
} from "./daily-challenge";
import { buildShortLoop } from "../export/short-loop";

type Mode = "find" | "mimic";
type CameraState = "idle" | "requesting" | "loading-models" | "live" | "error";
type CameraErrorContext = "camera" | "model" | null;
type EvaluationScope = "verified" | "all";

type FrameProfile = FrameResult["timings"] & {
  frameSeq: number;
  capturedAt: number;
  inferenceMs: number;
  handsRan: boolean;
  width: number;
  height: number;
  captureMs: number;
  featureMs: number;
  searchMs: number;
  renderMs: number;
};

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
  /** Where the best snapshot came from. WebM is only offered for camera runs. */
  captureSource: "camera" | "image";
}

interface DailyState {
  challenge: DailyChallenge;
  templates: MemeTemplate[];
  index: number;
  results: { name: string; score: number; targetId: string }[];
}

interface RecordingSession {
  recorder: MediaRecorder;
  chunks: Blob[];
  keep: boolean;
  mime: string;
}

const $ = <T extends HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);
const esc = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const fmt = (n: number) => Math.round(n).toLocaleString("mn-MN");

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
  private visionError: string | null = null;
  private stabilizer = new MatchStabilizer();
  private readonly engine = cameraEngine(location.search);
  private readonly useVideoFrames = this.engine === "v2" && new URLSearchParams(location.search).get("capture") !== "legacy";
  private readonly decodePreloads = this.engine === "v2" && new URLSearchParams(location.search).get("decode") !== "0";
  private readonly vectorFilter = new VectorFilter();
  private readonly vectorStabilizer = new VectorStabilizer(cameraStabilityOptions(location.search));
  private vectorRows: Awaited<ReturnType<typeof loadVectorCatalog>> = null;
  private verifiedVectors: CameraVectorCatalog | null = null;
  private publicVectors: { version: number; catalog: CameraVectorCatalog } | null = null;
  private personalIndex: { source: SearchIndex; index: SearchIndex } | null = null;
  private readonly profileFrames = new URLSearchParams(location.search).has("profile");
  private readonly frameProfile: FrameProfile[] = [];
  private sequenceRecognizer = new SequenceRecognizer();
  private sceneTracker = new SceneTracker();
  private raf = 0;
  private lastInfer = 0;
  private inferInterval: number = DETECTION.intervalMs;
  private inputWidth: number = DETECTION.inputMaxWidth;
  private actualInputWidth = 0;
  private busy = false;
  private sessionId = 0;
  private frameSeq = 0;
  private demoSeq = 0;
  private personTrackId: string | null = null;
  private lastObservation: Observation | null = null;
  private activeResult: SearchResult | null = null;
  private latestCandidates: SearchResult[] = [];
  private lastPreviewFrame = 0;
  private previewFrames = 0;
  private previewFps = 0;
  private inferFrames = 0;
  private inferFps = 0;
  private inferTotal = 0;
  private handTotal = 0;
  private handsAgeMs = 0;
  private lastHandsRunAt: number | null = null;
  private featureStats = new RollingStats();
  private searchStats = new RollingStats();
  private stabilizeStats = new RollingStats();
  private inferStats = new RollingStats(24);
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
  private lastCountdownAnnouncement = "";
  private debug = new URLSearchParams(location.search).has("debug");
  /** Default page: camera and the closest meme only. `?full=1` restores the full page. */
  private readonly simple = new URLSearchParams(location.search).get("full") !== "1";
  private readonly preloaded = new Map<string, HTMLImageElement>();
  private readonly decoded = new WeakSet<HTMLImageElement>();
  /** The personal meme pack. Its memes are searched in place of, or next to, the public catalog. */
  private readonly pack = PrivatePack.inBrowser();
  /** Community memes (Imgflip hotlink), searched by the camera only. See src/community-pack.ts. */
  private community: MemeTemplate[] = [];
  private communityReason = "unavailable";
  private communityByUrl = new Map<string, string>();
  /** Community memes whose image failed to load this session. They leave the camera search. */
  private readonly communityUnavailable = new Set<string>();
  private communityVersion = 0;
  private communityIndexCache: { base: SearchIndex; version: number; index: SearchIndex } | null = null;
  /** Camera search counts for the community share measurement (see metrics()). */
  private readonly searchCounts = { frames: 0, communityPool: 0, communityShown: 0, communityScoreSum: 0, diversified: 0 };
  /** When each meme was last on screen, for the 30-second diversity rule. Cleared with the stabilizer. */
  private readonly shownAt = new Map<string, number>();
  private packPanel: PackPanelHandle | null = null;
  private demoImage: HTMLCanvasElement | null = null;
  private demoBusy = false;
  private modelProgress: LoadProgress | null = null;
  private rvfcHandle: number | null = null;
  private overlayResize: ResizeObserver | null = null;
  private overlaySize: { width: number; height: number } | null = null;
  private toastTimer: number | null = null;
  private destroyed = false;
  private cameraToken = 0;
  private cameraErrorText: string | null = null;
  private cameraErrorContext: CameraErrorContext = null;
  private recording: RecordingSession | null = null;
  private recordingBlob: Blob | null = null;
  private recordingMime = "";
  private recordingError: string | null = null;
  private orderedStepProgress: OrderedStepProgress | null = null;
  private daily: DailyState | null = null;
  private dailyBusy = false;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    this.renderShell();
    this.bindShell();
    const frame = $("#cameraFrame", this.root);
    if (this.engine === "v2" && frame && typeof ResizeObserver === "function") {
      this.overlayResize = new ResizeObserver(([entry]) => {
        this.overlaySize = entry.contentRect;
        this.drawOverlay();
      });
      this.overlayResize.observe(frame);
    }
    this.packPanel = mountPackPanel(this.root, this.pack, import.meta.env.BASE_URL);
    void this.pack.load();
    this.renderCameraState();
    this.updateCameraControls();
    await this.loadCatalogAndShots();
    this.renderExamples();
    this.renderInitialPanel();
    this.updateHeroStat();
    if (this.debug) this.renderDebug();
  }

  private renderShell(): void {
    document.body.classList.toggle("simple-mode", this.simple);
    this.root.innerHTML = `
      <div class="shell">
        <header class="topbar">
          <a class="brand" href="./" aria-label="Meme Mirror нүүр">
            <span class="brand-mark" aria-hidden="true">◉</span>
            <span>Meme Mirror</span>
          </a>
          <nav aria-label="Туслах цэс">
            <button class="ghost-btn" id="dailyBtn" type="button">Өдрийн 3</button>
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
                <div class="camera-frame" id="cameraFrame" role="group" aria-label="Камерын харагдац">
                  <video id="video" playsinline muted aria-label="Камерын урьдчилж харах дүрс"></video>
                  <canvas class="overlay" id="overlay" aria-hidden="true"></canvas>
                  <div class="camera-empty" id="cameraEmpty">
                    <span class="big" aria-hidden="true">◉</span>
                    <h2>Камер асаахад бэлэн</h2>
                    <p>Камер зөвхөн та товч дарсны дараа асна. Хажуугийн жишээ мемүүдээс ямар хөдөлгөөн хайдагийг харна уу.</p>
                  </div>
                  <div class="camera-state" id="cameraStatePanel" role="status" aria-live="polite" hidden>
                    <div class="camera-state-card">
                      <span class="camera-state-kicker" id="cameraStateKicker">Төлөв</span>
                      <h2 id="cameraStateTitle">Камер бэлэн болж байна</h2>
                      <p id="cameraStateText"></p>
                      <div class="camera-progress" id="cameraProgress" hidden>
                        <div class="camera-progress-track" aria-hidden="true"><span id="cameraProgressFill"></span></div>
                        <span class="camera-progress-label" id="cameraProgressLabel" role="progressbar" aria-label="Загвар ачааллын явц" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">0%</span>
                      </div>
                      <div class="camera-state-actions" id="cameraStateActions" hidden>
                        <button class="primary-btn" id="cameraRetryBtn" type="button">Дахин оролдох</button>
                        <button class="secondary-btn" id="cameraDemoBtn" type="button">Камергүй турших</button>
                      </div>
                    </div>
                  </div>
                  <div class="full-body-guide" id="fullBodyGuide" aria-hidden="true">
                    <span>Толгой</span><span>Хөл</span>
                  </div>
                  <div class="camera-badge" id="cameraBadge"><span class="dot"></span><span id="cameraBadgeText">Камер унтарсан</span></div>
                  <div class="framing-badge" id="framingBadge" hidden>Бүтэн бие · толгой, хөл кадрт</div>
                  <div class="countdown" id="countdown" aria-hidden="true" hidden><strong id="countdownNum">3</strong><span id="countdownLabel">Бэлэн болоорой</span></div>
                </div>
                <div class="camera-controls">
                  <button class="primary-btn" id="startBtn" type="button">Камер асаах</button>
                  <button class="danger-btn" id="stopBtn" type="button" hidden>Камер унтраах</button>
                  <select id="cameraSelect" aria-label="Камер сонгох" hidden></select>
                  <button class="secondary-btn" id="demoBtn" type="button">Камергүй турших</button>
                  ${packButtonHtml()}
                </div>
              </div>
              <p class="privacy-line">${LOCK_ICON}<span>Камерын дүрс таны төхөөрөмж дээр боловсруулагдана. Видео, зураг сервер рүү илгээгдэхгүй. Микрофон ашиглахгүй.</span></p>
              <div class="status-line" id="statusLine" role="status" aria-live="polite" aria-atomic="true"><span class="dot"></span><span id="statusText">Камер асаахыг хүлээж байна.</span></div>
              <div class="debug-panel" id="debugPanel" hidden></div>
            </div>

            <div class="column">
              <div class="examples" id="examples">
                <div class="examples-head"><h3>Жишээ хөдөлгөөн</h3><span>Зөвшөөрөлтэй эх зургууд</span></div>
                <div class="example-strip" id="exampleStrip"></div>
              </div>
              <div class="meme-card">
                <div class="daily-bar" id="dailyBar" hidden></div>
                <div class="mode-tabs" role="tablist" aria-label="Горим">
                  <button class="mode-tab" id="findTab" role="tab" aria-selected="true" aria-controls="memePanel" type="button">Мемээ ол</button>
                  <button class="mode-tab" id="mimicTab" role="tab" aria-selected="false" aria-controls="memePanel" type="button">Мемийг дуурай</button>
                </div>
                <div class="meme-body" id="memePanel" role="tabpanel">
                  <div class="result-visual" id="resultVisual">
                    <div class="placeholder"><span class="glyph" aria-hidden="true">☺</span><strong>Таны мем энд гарна</strong><span>«Мемээ ол» горимд хамгийн ойр тохирол харагдана.</span></div>
                  </div>
                  <div id="resultContent"></div>
                  <button class="simple-credit" id="simpleCredit" type="button" hidden></button>
                  <a class="simple-credit" id="simpleSource" href="https://imgflip.com" target="_blank" rel="noopener" hidden>imgflip.com</a>
                  <span class="simple-note" id="simpleSourceNote" hidden>${COMMUNITY_NOTE}</span>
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
      <div class="sr-only" id="countdownAnnounce" role="status" aria-live="polite" aria-atomic="true"></div>
      <div class="toast" id="toast" hidden role="status" aria-live="polite"></div>
    `;
    this.video = $("#video", this.root);
    this.canvas = $("#overlay", this.root);
  }

  private bindShell(): void {
    $("#startBtn", this.root)?.addEventListener("click", () => void this.startCamera());
    $("#stopBtn", this.root)?.addEventListener("click", () => {
      if (this.cameraState === "live") this.stopCamera("Камер унтарлаа.");
      else if (this.cameraState === "requesting" || this.cameraState === "loading-models") {
        this.stopCamera("Камерын эхлэл цуцлагдлаа. Камер автоматаар дахин асахгүй.");
      }
    });
    $("#demoBtn", this.root)?.addEventListener("click", () => void this.openDemo());
    // Image errors do not bubble, so this listens in the capture phase. Only community images carry an id.
    this.root.addEventListener(
      "error",
      (event) => {
        const target = event.target;
        if (target instanceof HTMLImageElement && target.dataset.communityId) this.markCommunityUnavailable(target.dataset.communityId);
      },
      true,
    );
    $("#cameraRetryBtn", this.root)?.addEventListener("click", () => void this.startCamera());
    $("#cameraDemoBtn", this.root)?.addEventListener("click", () => void this.openDemo());
    $("#findTab", this.root)?.addEventListener("click", () => this.setMode("find"));
    $("#mimicTab", this.root)?.addEventListener("click", () => this.setMode("mimic"));
    this.bindTabKeyboard();
    $("#dailyBtn", this.root)?.addEventListener("click", () => this.startDaily());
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
      if (document.visibilityState !== "hidden") return;
      if (this.cameraState === "requesting" || this.cameraState === "loading-models" || this.stream) {
        this.stopCamera("Таб идэвхгүй болсон тул камер унтарлаа. Камер автоматаар дахин асахгүй.");
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (this.root.querySelector("dialog[open]")) return;
      if (this.cameraState === "live" || this.cameraState === "requesting" || this.cameraState === "loading-models") {
        e.preventDefault();
        this.stopCamera("Камер унтарлаа (Escape). Камер автоматаар дахин асахгүй.");
      }
    });
    window.addEventListener("pagehide", () => this.dispose());
    this.updateModeTabs();
  }

  private bindTabKeyboard(): void {
    const tabs = [$("#findTab", this.root), $("#mimicTab", this.root)];
    for (const tab of tabs) {
      tab?.addEventListener("keydown", (event) => {
        if (!(event instanceof KeyboardEvent)) return;
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next =
          event.key === "Home"
            ? "find"
            : event.key === "End"
              ? "mimic"
              : this.mode === "find"
                ? "mimic"
                : "find";
        this.setMode(next);
        $(next === "find" ? "#findTab" : "#mimicTab", this.root)?.focus();
      });
    }
  }

  private async loadCatalogAndShots(): Promise<void> {
    // Started first so it loads alongside the catalog. It never rejects: any failure means the verified catalog alone.
    const community = loadCommunityPack();
    const vectors = this.engine === "v2" ? loadVectorCatalog() : null;
    try {
      this.index = await loadCatalog();
      document.title = `Meme Mirror — ${this.index.counts.cameraReady} мем`;
    } catch (e) {
      this.indexError = e instanceof CatalogError ? e : new CatalogError("Каталог ачаалагдсангүй.", String(e), "");
      this.renderCatalogError(this.indexError);
    }
    this.demoShots = await loadDemoShots();
    this.setCommunity(await community);
    this.vectorRows = await vectors;
    if (this.index && this.vectorRows) this.verifiedVectors = new CameraVectorCatalog(this.vectorRows, this.index.templates);
    this.publicVectorCatalog();
    this.initDailyFromUrl();
  }

  private initDailyFromUrl(): void {
    if (!this.index) return;
    const params = new URLSearchParams(location.search);
    const id = params.get(DAILY_LINK_PARAM);
    const version = params.get(DAILY_VERSION_PARAM);
    if (!id && !version) return;
    const resolved = resolveChallenge(this.index, id, version, localDateKey());
    if (resolved.status !== "ok" || !resolved.challenge) {
      this.setStatus(resolved.message, "error");
      return;
    }
    this.startDaily(resolved.challenge);
    if (resolved.old) this.toast(resolved.message);
  }

  private startDaily(challenge: DailyChallenge | null = null): void {
    if (!this.index) return;
    const selected = challenge ?? todayChallenge(this.index);
    if (!selected) {
      this.setStatus("Өдрийн сорилд ашиглах мем олдсонгүй.", "error");
      return;
    }
    const templates = challengeTemplates(this.index, selected);
    if (!templates.length) {
      this.setStatus("Өдрийн сорилд ашиглах мем олдсонгүй.", "error");
      return;
    }
    this.daily = { challenge: selected, templates, index: 0, results: [] };
    this.renderDailyBar();
    this.clearMimicTimer();
    this.openMimicFor(templates[0]);
    this.setStatus(
      `Өдрийн сорил: ${templates.length} мем. 1/${templates.length} эхэллээ.`,
      "default",
    );
  }

  private clearDaily(): void {
    this.daily = null;
    this.renderDailyBar();
  }

  private renderDailyBar(): void {
    const bar = $("#dailyBar", this.root);
    if (!bar) return;
    if (!this.daily) {
      bar.hidden = true;
      bar.innerHTML = "";
      return;
    }
    const d = this.daily;
    const n = d.templates.length;
    const done = d.results.length;
    const url = challengeUrl(d.challenge);
    bar.hidden = false;
    bar.innerHTML = `
      <span class="daily-bar-title">Өдрийн 3 · ${esc(d.challenge.date)} · ${done}/${n}</span>
      <button class="chip-action" id="dailyShare" type="button">Линк хуулах</button>
      <button class="chip-action" id="dailyExit" type="button">Гарах</button>
      <input class="sr-only" id="dailyLink" readonly value="${esc(url)}" aria-label="Өдрийн сорилын линк" />
    `;
    $("#dailyShare", this.root)?.addEventListener("click", () => void this.copyDailyLink(url));
    $("#dailyExit", this.root)?.addEventListener("click", () => {
      this.clearDaily();
      this.setMode("find");
    });
  }

  private async copyDailyLink(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      this.toast("Өдрийн сорилын линк хуулагдлаа.");
    } catch {
      const input = $("#dailyLink", this.root) as HTMLInputElement | null;
      input?.select();
      this.toast("Линкийг гараар хуулна уу.");
    }
  }

  private recordDailyResult(m: MimicState, score: number): void {
    if (!this.daily) return;
    const targetId = m.target.id;
    const entry = { name: m.target.name, score: Math.round(score), targetId };
    const existing = this.daily.results.findIndex((r) => r.targetId === targetId);
    if (existing >= 0) this.daily.results[existing] = entry;
    else this.daily.results.push(entry);
    this.daily.results = this.daily.results.slice(0, this.daily.templates.length);
    this.renderDailyBar();
  }

  private advanceDaily(): void {
    const d = this.daily;
    if (!d) {
      this.prepareMimic();
      return;
    }
    if (d.index + 1 >= d.templates.length) {
      this.renderDailySummary();
      return;
    }
    d.index++;
    this.openMimicFor(d.templates[d.index]);
    this.setStatus(`Өдрийн сорил: ${d.index + 1}/${d.templates.length}.`, "default");
  }

  private renderDailySummary(): void {
    this.updateSimpleCredit(null);
    const d = this.daily;
    if (!d) return;
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    document.body.classList.add("has-result");
    const total = d.results.reduce((sum, r) => sum + r.score, 0);
    visual.innerHTML = `<div class="placeholder"><span class="glyph" aria-hidden="true">✓</span><strong>Өдрийн 3 дууслаа</strong><span>${esc(d.challenge.date)} · каталог ${esc(d.challenge.catalogVersion)}</span></div>`;
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title">Өдрийн 3 дууслаа</h2><p class="result-aliases">${d.templates.length} мем · нийлбэр ${Math.round(total)}</p></div>
        <div class="score-box"><div class="score-value">${Math.round(total / Math.max(1, d.results.length))}<small>/100</small></div><span class="score-label">дундаж төстэй байдлын оноо</span></div>
      </div>
      <ol class="daily-results">${d.templates
        .map((t) => {
          const r = d.results.find((x) => x.targetId === t.id);
          return `<li><span>${esc(t.name)}</span><strong>${r ? `${r.score}/100` : "—"}</strong></li>`;
        })
        .join("")}</ol>
      <div class="button-row">
        <button class="primary-btn" id="dailyAgain" type="button">Дахин эхлэх</button>
        <button class="secondary-btn" id="dailyShare" type="button">Линк хуулах</button>
        <button class="secondary-btn" id="dailyExit2" type="button">Үндсэн горим</button>
      </div>
      <div class="tips"><strong>Анхаар:</strong> энэ нь өдрийн сорилын локал дүн; хүний судалгааны Top-1/Top-3 биш.</div>
    `;
    $("#dailyAgain", this.root)?.addEventListener("click", () => this.startDaily(d.challenge));
    $("#dailyShare", this.root)?.addEventListener("click", () => void this.copyDailyLink(challengeUrl(d.challenge)));
    $("#dailyExit2", this.root)?.addEventListener("click", () => {
      this.clearDaily();
      this.setMode("find");
    });
    this.renderDailyBar();
    this.setStatus("Өдрийн 3 дууслаа. Дүнгээ харна уу.", "ok");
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
    if (file.type && !file.type.startsWith("image/")) {
      this.setStatus("Зөвхөн зургийн файл сонгоно уу (JPEG, PNG, WebP).", "error");
      input.value = "";
      return;
    }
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
    if (this.stream || this.cameraState === "requesting" || this.cameraState === "loading-models") {
      this.stopCamera("Жишээ зураг ашиглаж байна. Камер унтарлаа.", false);
    }
    this.discardRecording();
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
      const demoSession = ++this.sessionId;
      runtime.setSession(demoSession);
      const result = await runtime.detect(canvas, capturedAt, {
        runHands: true,
        frameSeq: ++this.demoSeq,
        still: true,
      });
      const observation = extractObservation(result.raw, canvas.width / canvas.height, result.capturedAt);
      observation.tracking = {
        sessionId: demoSession,
        frameSeq: result.frameSeq,
        source: "demo",
        personTrackId: `demo-${demoSession}-${result.frameSeq}`,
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
        this.mimic.captureSource = "image";
        this.renderMimicDone(this.mimic, {
          observation,
          score: scored.best.score,
          advice: mimicAdvice(this.mimic.target, observation),
        });
        this.setStatus("Жишээ зураг дээр зорилтот мемтэй харьцууллаа. Энэ нь хүний бичлэг биш.", "ok");
        return;
      }
      const single = searchCatalog(this.index, observation, 3);
      const scene = this.sceneCandidate(observation, result.capturedAt);
      const results = scene ? [scene, ...single].sort((a, b) => b.score - a.score) : single;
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

  /** Read-only runtime metrics used by the browser E2E/debug harness. */
  getMetrics(): Record<string, unknown> {
    return {
      featureModel: this.vectorRows ? VECTOR_FEATURE_MODEL : FEATURE_MODEL,
      engine: this.engine,
      vectorCatalogReady: !!this.verifiedVectors?.size,
      frameProfile: this.profileFrames ? this.frameProfile : undefined,
      cameraState: this.cameraState,
      visionMode: this.runtime?.activeMode ?? null,
      backend: this.runtime?.activeDelegate ?? null,
      modelPipeline: this.runtime?.activePipeline ?? null,
      // backend=CPU with gpuRequested=true means the GPU delegate failed; warnings says why.
      gpuRequested: !window.location.search.includes("cpu=1"),
      warnings: this.runtime?.warnings ?? [],
      handsModel: this.runtime?.hasHands ?? false,
      workerSupported: typeof Worker !== "undefined",
      sessionId: this.sessionId,
      inputWidth: this.actualInputWidth || this.inputWidth,
      inferInterval: this.inferInterval,
      previewFps: this.previewFps,
      inferFps: this.inferFps,
      inferTotal: this.inferTotal,
      handTotal: this.handTotal,
      loadMs: this.runtime?.loadMs ?? null,
      firstMatchMs: this.firstMatchLatency || null,
      featureMs: this.featureStats.summary(),
      searchMs: this.searchStats.summary(),
      stabilizeMs: this.stabilizeStats.summary(),
      inferMs: this.inferStats.summary(),
      handCadence: handCadence(this.inferInterval),
      handsAgeMs: this.handsAgeMs,
      templates: this.index?.counts.templates ?? 0,
      cameraReady: this.index?.counts.cameraReady ?? 0,
      communityLoaded: this.community.length,
      communityReason: this.communityReason,
      communityUnavailable: this.communityUnavailable.size,
      communityUnavailableIds: [...this.communityUnavailable],
      communitySearchable: this.communityIndex()?.templates.length ?? 0,
      searchFrames: this.searchCounts.frames,
      communityPoolFrames: this.searchCounts.communityPool,
      diversifiedFrames: this.searchCounts.diversified,
      latestRanking: this.latestCandidates.slice(0, 3).map((r) => ({
        id: r.template.id,
        score: r.score,
        rank: rankPoints(r),
        signals: r.topSignals.slice(0, 4).map((s) => ({ key: s.key, contribution: +s.contribution.toFixed(3), similarity: +s.similarity.toFixed(2) })),
      })),
      communityShownFrames: this.searchCounts.communityShown,
      communityScoreMean: this.searchCounts.communityShown
        ? Math.round((this.searchCounts.communityScoreSum / this.searchCounts.communityShown) * 10) / 10
        : null,
      resultId: this.activeResult?.template.id ?? null,
      packMemes: this.pack.usableCount(),
      packPersonalOnly: this.pack.personalOnly(),
      packMix: this.pack.mix,
      packMs: {
        prepare: this.pack.timings.prepare.summary(),
        analyse: this.pack.timings.analyse.summary(),
        thumbnail: this.pack.timings.thumbnail.summary(),
        save: this.pack.timings.save.summary(),
      },
      packThumbs: { cached: this.pack.thumbs.size, loads: this.pack.thumbs.loads },
      personCount: this.lastObservation?.people?.length ?? 0,
    };
  }

  /**
   * Evaluate one still through the same detector/features/search path used by
   * the live camera, without changing the visible result panel. Used only by
   * the local evaluation harness.
   */
  async evaluateImage(dataUrl: string, { scope = "verified" }: { scope?: EvaluationScope } = {}): Promise<{
    observation: { facePresent: boolean; bodyVisible: boolean; handsInFrame: number; faceCount: number };
    candidates: { id: string; score: number; panelIndex: number }[];
  }> {
    if (!this.index) throw new Error("Каталог ачаалагдаагүй.");
    const runtime = await this.ensureDetector();
    if (!runtime) throw new Error("Харааны загвар ачаалагдаагүй.");
    const img = await this.loadImage(dataUrl);
    const canvas = document.createElement("canvas");
    const max = 960;
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context үүсгэж чадсангүй.");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const demoSession = ++this.sessionId;
    runtime.setSession(demoSession);
    const result = await runtime.detect(canvas, performance.now(), {
      runHands: true,
      frameSeq: ++this.demoSeq,
      still: true,
    });
    const observation = extractObservation(result.raw, canvas.width / canvas.height, result.capturedAt);
    const summary = {
      facePresent: observation.facePresent,
      bodyVisible: observation.bodyVisible,
      handsInFrame: observation.handsInFrame,
      faceCount: observation.faceCount,
    };
    if (this.engine === "v2") {
      const catalog = scope === "all" ? this.publicVectorCatalog() : this.verifiedVectors;
      if (!catalog?.size) throw new Error("features-6 vector catalog unavailable");
      const vector = extractVector(result.raw, observation.aspect, { observation });
      const matches = vector ? catalog.search(vector, 10) : [];
      return {
        observation: summary,
        candidates: matches.map((m) => ({ id: m.template.id, score: rankPoints(m), panelIndex: m.panelIndex })),
      };
    }
    const ranked = scope === "all"
      ? rankCandidates([searchCatalog(this.index, observation, 3), this.communityResults(observation)])
      : searchCatalog(this.index, observation, 5);
    const candidates = ranked.map((r) => ({
      id: r.template.id,
      score: r.score,
      panelIndex: r.panelIndex,
    }));
    if (scope === "all") return { observation: summary, candidates };
    const debug = debugCandidates(this.index, observation, 10).map((c) => ({ id: c.id, score: c.score, panelIndex: 0 }));
    const merged = new Map<string, { id: string; score: number; panelIndex: number }>();
    for (const c of [...candidates, ...debug]) {
      const prev = merged.get(c.id);
      if (!prev || c.score > prev.score) merged.set(c.id, c);
    }
    return {
      observation: summary,
      candidates: [...merged.values()].sort((a, b) => b.score - a.score),
    };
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
    this.modelProgress = null;
    this.setStatus("Харааны загварууд ачаалж байна…", "loading", true);
    this.renderCameraState();
    const runtime = new VisionRuntime({
      maxPeople: this.engine === "v1" || !this.simple || new URLSearchParams(location.search).get("people") === "2"
        ? DETECTION.maxPeople : 1,
      handMaxAgeMs: DETECTION.handMaxAgeMs,
      search: location.search,
      engine: this.engine,
    });
    try {
      await runtime.load(import.meta.env.BASE_URL, (p) => {
        this.modelProgress = p;
        if (p.stage !== "ready") this.setStatus(p.detail ?? "Загвар ачаалж байна…", "loading", true);
        if (this.cameraState === "loading-models") this.renderCameraState();
      });
      if (this.destroyed) {
        runtime.close();
        return null;
      }
      this.runtime = runtime;
      if (this.cameraState === "error" && this.cameraErrorContext === "model") {
        this.cameraErrorText = null;
        this.cameraErrorContext = null;
        this.cameraState = "idle";
        this.renderCameraState();
        this.updateCameraControls();
      }
      this.setStatus("Харааны загварууд бэлэн.", "ok");
      if (runtime.warnings.length) this.toast(runtime.warnings[0]);
      return runtime;
    } catch (e) {
      runtime.close();
      const err = e as VisionError;
      console.error(err);
      this.visionError = `${err.message ?? "Загвар ачаалагдсангүй."} ${err.detail ?? ""} Хуудсыг дахин ачаална уу.`;
      this.setCameraError(this.visionError, "model");
      return null;
    }
  }

  private async startCamera(deviceId?: string): Promise<void> {
    if (!this.index) {
      this.setStatus("Каталог ачаалагдаагүй байна. Эхлээд каталогийн алдааг засна уу.", "error");
      return;
    }
    if (this.cameraState === "requesting" || this.cameraState === "loading-models" || this.cameraState === "live") return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setCameraError("Энэ браузер камерын API дэмжихгүй байна. Камергүй туршихыг ашиглана уу.", "camera");
      return;
    }
    const token = ++this.cameraToken;
    const sessionId = ++this.sessionId;
    const profile = selectDetectionProfile({
      viewportWidth: window.innerWidth,
      devicePixelRatio: window.devicePixelRatio,
    });
    this.inputWidth = profile.inputMaxWidth;
    this.actualInputWidth = 0;
    this.inferInterval = this.engine === "v2" ? 0 : profile.intervalMs;
    this.frameSeq = 0;
    this.demoSeq = 0;
    this.inferTotal = 0;
    this.inferFrames = 0;
    this.inferFps = 0;
    this.lastStatsAt = 0;
    this.handTotal = 0;
    this.handsAgeMs = 0;
    this.lastHandsRunAt = null;
    this.featureStats.reset();
    this.searchStats.reset();
    this.stabilizeStats.reset();
    this.inferStats.reset();
    this.frameProfile.length = 0;
    this.personTrackId = `person-${sessionId}-primary`;
    this.sceneTracker.reset();
    this.cameraState = "requesting";
    this.cameraErrorText = null;
    this.cameraErrorContext = null;
    this.visionError = null;
    this.modelProgress = null;
    this.firstMatchLatency = 0;
    this.resetStabilizer();
    this.activeResult = null;
    this.latestCandidates = [];
    this.lastObservation = null;
    this.lastRenderedResultKey = "";
    this.lastStatusText = "";
    this.setStatus("Камерын зөвшөөрөл асууж байна…", "loading", true);
    this.renderCameraState();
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
      if (token !== this.cameraToken) return;
      this.setCameraError(this.cameraErrorMessage(e), "camera");
      return;
    }
    if (token !== this.cameraToken || this.destroyed) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    if (document.visibilityState === "hidden") {
      for (const track of stream.getTracks()) track.stop();
      this.cameraState = "idle";
      this.renderCameraState();
      this.updateCameraControls();
      this.setStatus("Таб идэвхгүй үед камер асахгүй. Дахин товчлоорой.", "default");
      return;
    }
    const video = this.video;
    if (!video) {
      for (const track of stream.getTracks()) track.stop();
      this.setCameraError("Камерын харагдах талбар олдсонгүй. Хуудсыг дахин ачаална уу.", "camera");
      return;
    }
    this.stream = stream;
    video.srcObject = stream;
    $("#cameraFrame", this.root)?.classList.add("is-live");
    document.body.classList.add("is-live");
    try {
      await video.play();
    } catch {
      if (token !== this.cameraToken) {
        this.stopCamera("", false);
        return;
      }
      this.stopCamera("", false);
      this.setCameraError("Камерын дүрсийг эхлүүлж чадсангүй. Дахин товчлоод үзээрэй.", "camera");
      return;
    }
    if (token !== this.cameraToken) {
      this.stopCamera("", false);
      return;
    }
    this.cameraState = "loading-models";
    this.renderCameraState();
    this.updateCameraControls();
    this.setStatus("Камерын дүрс бэлэн. Харааны загварууд ачаалж байна…", "loading", true);
    await this.populateCameras();
    const runtime = await this.ensureDetector();
    if (token !== this.cameraToken || this.destroyed) {
      this.stopCamera("", false);
      return;
    }
    if (!runtime) {
      const detail = this.cameraErrorText ?? this.visionError ?? "Загвар ачаалагдаагүй тул камер унтарлаа.";
      this.stopCamera("", false, true);
      this.setStatus(detail, "error");
      if (this.mode === "mimic" && this.mimic?.phase === "ready") this.renderMimicReady();
      return;
    }
    runtime.setSession(sessionId);
    this.cameraState = "live";
    this.cameraStartedAt = performance.now();
    this.cameraErrorText = null;
    this.cameraErrorContext = null;
    this.busy = false;
    this.setStatus("Камер бэлэн. Нүүрээ харуулаад хөдөлж эхэл.", "ok");
    this.renderCameraState();
    this.updateCameraControls();
    this.startPreviewFps();
    this.lastInfer = 0;
    this.raf = requestAnimationFrame(this.loop);
    if (this.mode === "find") this.renderInitialPanel();
    else if (this.mimic?.phase === "ready") this.renderMimicReady();
  }

  private setCameraError(text: string, context: CameraErrorContext): void {
    this.cameraErrorText = text;
    this.cameraErrorContext = context;
    this.cameraState = "error";
    this.renderCameraState();
    this.updateCameraControls();
    this.setStatus(text, "error");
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
      case "AbortError":
        return "Камерын эхлэл цуцлагдлаа. Дахин товчлоорой.";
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
      if (this.useVideoFrames) this.detectCameraFrame(video, now);
      if (this.stream) this.rvfcHandle = video.requestVideoFrameCallback!(tick);
    };
    this.rvfcHandle = video.requestVideoFrameCallback(tick);
  }

  private loop = (): void => {
    if (!this.stream || this.destroyed) return;
    const now = performance.now();
    if (this.video && (!this.useVideoFrames || !this.video.requestVideoFrameCallback)) {
      this.detectCameraFrame(this.video, now);
    }
    if (!this.overlayResize) this.drawOverlay();
    if (this.mimic?.phase === "capture" && now >= this.mimic.captureEnd) this.finishMimic();
    if (this.mimic && (this.mimic.phase === "countdown" || this.mimic.phase === "capture")) {
      this.updateCountdownUi(now);
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  private detectCameraFrame(video: HTMLVideoElement, now: number): void {
    const runtime = this.runtime;
    if (!runtime || video.readyState < 2 || this.busy || now - this.lastInfer < this.inferInterval) return;
    const captureStarted = performance.now();
    const frame = this.useVideoFrames ? video : this.detectionFrame(video);
    if (!frame) return;
    const captureMs = performance.now() - captureStarted;
    this.busy = true;
    const session = this.sessionId;
    const frameSeq = ++this.frameSeq;
    const handsAgeMs = this.lastHandsRunAt === null ? Infinity : now - this.lastHandsRunAt;
    const runHands = shouldRunHands(frameSeq, this.inferInterval, handsAgeMs, DETECTION.handMaxAgeMs);
    this.lastInfer = now;
    runtime
      .detect(frame, now, { frameSeq, runHands, resizeWidth: this.inputWidth })
      .then((result) => {
        if (this.destroyed || !this.stream || this.sessionId !== session) return;
        const featureStarted = performance.now();
        const observation = extractObservation(
          result.raw,
          result.width / Math.max(1, result.height),
          result.capturedAt,
          [],
          { handsAgeMs: result.handsAgeMs },
        );
        const vector = this.vectorRows && this.mode === "find" && !this.pack.personalOnly()
          ? extractVector(result.raw, observation.aspect, { observation, handsAgeMs: result.handsAgeMs })
          : null;
        const filtered = vector ? this.vectorFilter.update(vector, result.capturedAt) : null;
        if (!filtered) this.vectorFilter.reset();
        const featureMs = performance.now() - featureStarted;
        this.featureStats.push(featureMs);
        observation.tracking = {
          sessionId: session,
          frameSeq: result.frameSeq,
          source: "camera",
          personTrackId: observation.facePresent || observation.bodyVisible ? this.personTrackId : null,
        };
        this.lastObservation = observation;
        this.inferFrames++;
        this.inferTotal++;
        this.actualInputWidth = result.width;
        this.inferStats.push(result.inferenceMs);
        this.handsAgeMs = result.handsAgeMs;
        if (result.handsRan) {
          this.handTotal++;
          this.lastHandsRunAt = result.capturedAt;
        }
        const timings = this.profileFrames ? { searchMs: 0, renderMs: 0 } : undefined;
        this.handleObservation(observation, result.capturedAt, filtered, timings);
        if (this.overlayResize) {
          const started = performance.now();
          this.drawOverlay();
          if (timings) timings.renderMs += performance.now() - started;
        }
        if (timings) {
          this.frameProfile.push({
            ...result.timings,
            ...timings,
            frameSeq,
            capturedAt: result.capturedAt,
            inferenceMs: result.inferenceMs,
            handsRan: result.handsRan,
            width: result.width,
            height: result.height,
            captureMs,
            featureMs,
          });
          if (this.frameProfile.length > 1024) this.frameProfile.shift();
        }
        if (!this.firstMatchLatency && this.activeResult) {
          this.firstMatchLatency = performance.now() - this.cameraStartedAt;
        }
        if (this.engine === "v1") {
          const profile = adaptDetectionProfile({
            viewportWidth: window.innerWidth,
            devicePixelRatio: window.devicePixelRatio,
            currentWidth: this.inputWidth,
            currentInterval: this.inferInterval,
          }, this.inferStats.summary());
          this.inputWidth = profile.inputMaxWidth;
          this.inferInterval = profile.intervalMs;
        }
      })
      .catch((e: unknown) => {
        if (e instanceof VisionCancelledError || this.sessionId !== session) return;
        console.error("inference", e);
        if (this.cameraState === "live") {
          this.setStatus("Кадр боловсруулахад алдаа гарлаа. Камерыг унтрааж дахин асаана уу.", "error");
        }
      })
      .finally(() => {
        if (this.sessionId === session) this.busy = false;
      });
    if (now - this.lastStatsAt > 1000) {
      this.inferFps = this.inferFrames;
      this.inferFrames = 0;
      this.lastStatsAt = now;
      if (this.debug) this.renderDebug();
    }
  }

  private handleObservation(
    observation: Observation,
    now: number,
    vector: FeatureVector | null,
    timings?: { searchMs: number; renderMs: number },
  ): void {
    if (!this.index) return;
    if (this.mode === "find") {
      const searchStarted = performance.now();
      // One ranking for all candidates: the verified catalog (personal memes included) and the community
      // pack (Imgflip) compete. A verified meme gets RANKING.verifiedBonus ranking points, a community meme
      // none; the screen shows the true score. A personal-only search has no community candidates.
      const personalOnly = this.pack.personalOnly();
      const verifiedIndex = this.pack.searchIndex(this.index) ?? this.index;
      const scene = personalOnly ? null : this.sceneCandidate(observation, now);
      const catalog = personalOnly ? null : this.publicVectorCatalog();
      const vectorMode = !!catalog?.size;
      // Every template is searched before ranking: a raw top-N cut would drop a verified meme before its
      // bonus could lift it. rankCandidates keeps RANKING.poolSize after the bonus.
      const publicResults = catalog && vector
        ? catalog.search(vector, catalog.size).filter((r) => r.template.id !== scene?.template.id)
        : [];
      const community = !vectorMode && !personalOnly ? this.communityResults(observation) : [];
      const verified = vectorMode
        ? this.personalResults(verifiedIndex, observation)
        : searchCatalog(verifiedIndex, observation, 3);
      this.searchCounts.frames++;
      if (community.length || publicResults.some((r) => isCommunityTemplate(r.template))) this.searchCounts.communityPool++;
      const sceneResults = scene ? [scene] : [];
      // Vector results carry the raw score as rankScore, so they must go through rankCandidates
      // to receive the verified bonus. Community memes stay bonus-free inside rankCandidates.
      const ranked = rankCandidates(vectorMode
        ? [sceneResults, verified, publicResults]
        : [sceneResults, verified, community]);
      const candidates = vectorMode ? ranked : diversify(ranked, this.shownAt, now);
      if (candidates[0] !== ranked[0]) this.searchCounts.diversified++;
      const searchMs = performance.now() - searchStarted;
      this.searchStats.push(searchMs);
      if (timings) timings.searchMs = searchMs;
      this.latestCandidates = candidates;
      const person = !!vector || observation.facePresent || observation.bodyVisible;
      const stabilizeStarted = performance.now();
      const active = this.vectorStabilizer.current;
      const activeScore = active && !active.sceneAssignments && !isPackTemplate(active.template) && catalog && vector
        ? catalog.score(vector, active.template.id) ?? 0
        : this.activeScoreOf(observation, active);
      const out = vectorMode
        ? this.vectorStabilizer.update(candidates, now, person, activeScore)
        : this.stabilizer.update(candidates, now, person, this.activeScoreOf(observation, this.stabilizer.current));
      if (!vectorMode) markShown(this.shownAt, out.result, now);
      this.stabilizeStats.push(performance.now() - stabilizeStarted);
      const renderStarted = performance.now();
      this.preloadTop(candidates);
      if (out.result) {
        const key = `${out.result.template.id}:${out.result.panelIndex}`;
        if (out.changed || key !== this.lastRenderedResultKey) {
          this.showResult(out.result, this.stableReason(out.result, observation));
          this.lastRenderedResultKey = key;
        }
        this.activeResult = out.result;
        if (isCommunityTemplate(out.result.template)) {
          this.searchCounts.communityShown++;
          this.searchCounts.communityScoreSum += out.result.score;
        }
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
      if (timings) timings.renderMs = performance.now() - renderStarted;
    } else if (this.mimic) {
      this.updateMimic(observation, now);
    }
  }

  /**
   * The visible meme's score on this frame, so a stale score cannot hold or
   * trigger a switch. Scene matches need the whole scene and keep their last score.
   */
  private activeScoreOf(observation: Observation, active: SearchResult | null): number | null {
    if (!active || active.sceneAssignments) return null;
    const panel = scoreTemplate(active.template, observation).panels[active.panelIndex];
    return panel ? Math.round(panel.score) : null;
  }

  private sceneCandidate(observation: Observation, now: number): SearchResult | null {
    if (!this.index || (observation.people?.length ?? 0) < 2) return null;
    const templates = this.index.templates
      .filter((t) => (t.personCount ?? 1) > 1)
      .map(sceneTemplateFromMeme)
      .filter((t): t is NonNullable<typeof t> => !!t);
    if (!templates.length) return null;
    const scene = this.sceneTracker.update(observation, now);
    const match = searchScene(scene, templates, 1)[0];
    if (!match) return null;
    const first = match.assignments[0];
    const meme = this.index.templates.find((t) => t.id === match.template.id);
    if (!meme) return null;
    return {
      template: meme,
      panelIndex: first.panelIndex,
      score: match.score,
      similarity: match.similarity,
      coverage: match.coverage,
      quality: match.quality,
      missingRequired: [],
      topSignals: [],
      mirrored: match.mirrored,
      reason: `Хоёр хүний дүр: ${match.assignments.map((a) => `${a.roleId} ${Math.round(a.score)}/100`).join(", ")}.`,
      evidence: [],
      sceneAssignments: match.assignments.map((a) => ({
        roleId: a.roleId,
        personId: a.personId,
        panelIndex: a.panelIndex,
        score: a.score,
      })),
    };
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
    if (mode === this.mode) {
      if (this.daily) this.clearDaily();
      return;
    }
    this.clearDaily();
    if (this.stream || this.cameraState === "requesting" || this.cameraState === "loading-models") {
      this.stopCamera("Горим солигдсон тул камер унтарлаа.", false);
    }
    this.mode = mode;
    document.body.classList.toggle("is-mimic", mode === "mimic");
    this.activeResult = null;
    this.resetStabilizer();
    this.lastRenderedResultKey = "";
    this.lastStatusText = "";
    this.updateModeTabs();
    if (mode === "find") {
      this.clearMimicTimer();
      this.mimic = null;
      this.discardRecording();
      this.applyFramingClass(null);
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
    const panel = $("#memePanel", this.root);
    if (!find || !mimic) return;
    find.setAttribute("aria-selected", String(this.mode === "find"));
    mimic.setAttribute("aria-selected", String(this.mode === "mimic"));
    find.setAttribute("tabindex", this.mode === "find" ? "0" : "-1");
    mimic.setAttribute("tabindex", this.mode === "mimic" ? "0" : "-1");
    panel?.setAttribute("aria-labelledby", this.mode === "find" ? "findTab" : "mimicTab");
  }

  private prepareMimic(framing: MimicFraming = this.mimicFraming): void {
    if (!this.index) return;
    this.mimicFraming = framing;
    this.clearMimicTimer();
    this.discardRecording();
    this.orderedStepProgress = null;
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = true;
    const pick = pickNonRepeatingMimic(this.index, this.recentMimic, framing);
    if (!pick) {
      this.mimic = null;
      this.applyFramingClass(null);
      this.renderNoMatch(null, []);
      this.setStatus("Дуурайх мем олдсонгүй. Каталогт нүүр эсвэл гар-нүүрний мем нэмэгдээгүй байна.", "error");
      return;
    }
    const target = pick.target;
    this.recentMimic = pick.recentIds;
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
      captureSource: "camera",
    };
    this.applyFramingClass(target);
    this.renderMimicReady();
    this.resetSequenceProgress();
    this.clearOverlay();
  }

  private applyFramingClass(target: MemeTemplate | null): void {
    const full = !!target && (this.mimicFraming === "full" || target.categories.includes("full_body"));
    document.body.classList.toggle("is-full-body", this.mode === "mimic" && full);
    const badge = $("#framingBadge", this.root);
    if (badge) badge.hidden = !(this.mode === "mimic" && full);
  }

  private startMimicCapture(): void {
    const m = this.mimic;
    if (!m) return;
    if (m.phase === "countdown" || m.phase === "capture") return;
    if (this.cameraState === "requesting" || this.cameraState === "loading-models") {
      this.setStatus("Камер бэлэн болохыг хүлээнэ үү.", "loading", true);
      return;
    }
    if (!this.stream || this.cameraState !== "live") {
      this.setStatus("Эхлээд камераа асаана уу. Камергүй бол «Камергүй турших»-ээр жишээ зургаар шалгаж болно.", "error");
      return;
    }
    this.discardRecording();
    this.lastCountdownAnnouncement = "";
    this.resetSequenceProgress();
    m.phase = "countdown";
    m.samples = [];
    m.best = null;
    m.bestSnapshot = null;
    m.captureSource = "camera";
    m.countdownEnd = performance.now() + MIMIC.countdownMs;
    m.captureEnd = 0;
    m.lastSampleAt = 0;
    this.renderMimicCapture();
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = false;
    this.setStatus("Бэлэн болоорой. 3 секундын дараа 5 секунд дуурайна.", "default");
    this.clearMimicTimer();
    this.updateCountdownUi(performance.now());
    m.timer = window.setTimeout(() => {
      if (this.mimic !== m || m.phase !== "countdown") return;
      m.timer = null;
      m.phase = "capture";
      m.captureStartedAt = performance.now();
      m.captureEnd = m.captureStartedAt + MIMIC.durationMs;
      this.startRecording();
      this.setStatus("Одоо дуурай! 5 секунд.", "ok");
      this.renderMimicCapture();
      this.updateCountdownUi(performance.now());
    }, MIMIC.countdownMs);
  }

  private updateMimic(observation: Observation, now: number): void {
    const m = this.mimic;
    if (!m || m.phase !== "capture") return;
    if (now >= m.captureEnd) {
      this.finishMimic();
      return;
    }
    if (now - m.lastSampleAt < MIMIC.sampleIntervalMs) return;
    m.lastSampleAt = now;
    const scored = scoreTemplate(m.target, observation);
    const sample: MimicSample = { observation, score: scored.best.score, at: now };
    m.samples.push(sample);
    if (m.target.sequenceMode === "ordered-panels") {
      const state = this.sequenceRecognizer.update(m.target, observation, now, {
        sessionKey: String(this.sessionId),
        personId: observation.tracking?.personTrackId ?? "primary",
        personPresent: observation.facePresent || observation.bodyVisible,
      });
      this.setOrderedStepProgress({
        totalSteps: state.totalSteps,
        completedSteps: state.completedSteps,
        expectedPanelIndex: state.stepIndex,
        holdProgress: state.holdProgress ?? 0,
        completed: state.completed,
        phase:
          state.phase === "collecting"
            ? "holding"
            : state.phase === "step"
              ? "awaiting-next"
              : state.phase === "complete"
                ? "completed"
                : "idle",
      });
    }
    const snapshot = this.captureSnapshot();
    if ((!m.best || sample.score > m.best.score) && snapshot) {
      m.best = sample;
      m.bestSnapshot = snapshot;
    }
    const live = $("#liveScore", this.root);
    if (live) live.textContent = `${Math.round(scored.best.score)}/100`;
    if (now >= m.captureEnd) this.finishMimic();
  }

  private finishMimic(): void {
    const m = this.mimic;
    if (!m || m.phase !== "capture") return;
    this.clearMimicTimer();
    m.phase = "done";
    this.stopRecording(true);
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = true;
    this.lastCountdownAnnouncement = "";
    if (!m.best || !m.bestSnapshot) {
      this.discardRecording();
      m.phase = "ready";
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
    const m = this.mimic;
    if (!m) return;
    const el = $("#countdownNum", this.root);
    const label = $("#countdownLabel", this.root);
    if (!el || !label) return;
    const phase = m.phase === "countdown" ? "countdown" : m.phase === "capture" ? "capture" : null;
    if (!phase) return;
    const end = phase === "countdown" ? m.countdownEnd : m.captureEnd;
    const remaining = Math.max(0, end - now);
    el.textContent = countdownNumber(phase, remaining);
    label.textContent = phase === "countdown" ? "Бэлэн болоорой" : "Дуурайж байна";
    $("#countdown", this.root)?.classList.toggle("is-capture", phase === "capture");
    const progress = $("#captureProgress", this.root);
    const fill = $("#captureProgressFill", this.root);
    if (progress && fill) {
      const value = phase === "capture" ? captureProgress(remaining, MIMIC.durationMs) : 0;
      progress.hidden = phase !== "capture";
      fill.style.width = `${Math.round(value * 100)}%`;
      progress.setAttribute("aria-valuenow", String(Math.round(value * 100)));
    }
    const message = countdownAnnouncement(phase, remaining);
    if (message !== this.lastCountdownAnnouncement) {
      const live = $("#countdownAnnounce", this.root);
      if (live) live.textContent = message;
      this.lastCountdownAnnouncement = message;
    }
  }

  private mimicStartLabel(): string {
    if (this.cameraState === "live") return "Бэлэн — 5 секунд";
    if (this.cameraState === "requesting" || this.cameraState === "loading-models") return "Камер бэлэн болж байна…";
    if (this.cameraState === "error") return "Камерыг дахин асаах";
    return "Камер асааж эхлэх";
  }

  private resetSequenceProgress(): void {
    this.sequenceRecognizer.reset();
    this.setOrderedStepProgress(null);
    const target = this.mimic?.target;
    if (target?.sequenceMode === "ordered-panels" && target.panels.length > 1) {
      this.setOrderedStepProgress({
        totalSteps: target.panels.length,
        completedSteps: 0,
        expectedPanelIndex: 0,
        holdProgress: 0,
        completed: false,
        phase: "idle",
      });
    }
  }

  private renderMimicReady(): void {
    this.updateSimpleCredit(null);
    if (!this.mimic || !this.index) return;
    document.body.classList.add("has-result");
    const t = this.mimic.target;
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    const full = this.mimicFraming === "full" || t.categories.includes("full_body");
    const cameraBusy = this.cameraState === "requesting" || this.cameraState === "loading-models";
    const startLabel = this.mimicStartLabel();
    visual.innerHTML = `<img src="${esc(assetUrl(t.image.preview))}" alt="${esc(t.name)} мем" />`;
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title">${esc(t.name)}</h2><p class="result-aliases">${esc(t.aliases.slice(0, 2).join(" · ") || t.tags.slice(0, 2).join(" · "))}</p></div>
        <div class="score-box"><div class="score-value">${esc(CATEGORY_LABELS[t.categories[0]] ?? "мем")}</div><span class="score-label">${t.panels.length > 1 ? `${t.panels.length} хэсэгтэй` : "нэг байрлал"}</span></div>
      </div>
      <div class="mimic-instruction">3 секунд бэлтгэл, дараа нь 5 секунд дуурайлт. Бэлэн болмогц «Бэлэн — 5 секунд» товчийг дар. Камерт зөвхөн нүүрээ харуулж байвал бүтэн бие шаардахгүй.</div>
      <div class="ordered-steps" id="mimicSteps" hidden></div>
      <p class="reason">${esc(this.mimicInstruction(t))}</p>
      ${full ? `<div class="full-body-note"><strong>Бүтэн биеийн хүрээ:</strong> камераас 2–3 алхам ухарч, толгой болон хөл хоёулаа кадрт багтах ёстой.</div>` : ""}
      <div class="frame-row" role="group" aria-label="Камерын хүрээ сонгох">
        <span>Камерын хүрээ:</span>
        <button class="chip ${this.mimicFraming === "head" ? "accent" : ""}" id="frameHead" type="button" aria-pressed="${this.mimicFraming === "head"}">Нүүр / гар-нүүр</button>
        <button class="chip ${this.mimicFraming === "upper" ? "accent" : ""}" id="frameUpper" type="button" aria-pressed="${this.mimicFraming === "upper"}">Дээд бие</button>
        <button class="chip ${this.mimicFraming === "full" ? "accent" : ""}" id="frameFull" type="button" aria-pressed="${this.mimicFraming === "full"}">Бүтэн бие</button>
      </div>
      <div class="button-row">
        <button class="primary-btn" id="mimicStart" type="button" ${cameraBusy ? "disabled" : ""}>${startLabel}</button>
        <button class="secondary-btn" id="mimicNext" type="button">Өөр мем</button>
        <button class="secondary-btn" id="mimicDemo" type="button">Жишээ зургаар турших</button>
      </div>
      <div class="chip-row"><span class="chip accent">Төстэй байдлын оноо гарна</span><span class="chip">5 секунд</span><span class="chip">Зөвхөн таны төхөөрөмж дээр</span></div>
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
    this.renderOrderedStepProgress();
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
    const full = document.body.classList.contains("is-full-body");
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title">${esc(this.mimic.target.name)}</h2><p class="result-aliases">${full ? "Бүтэн бие · толгой, хөл кадрт" : "Одоо дуурай"}</p></div>
        <div class="score-box"><div class="score-value" id="liveScore">—<small>/100</small></div><span class="score-label">төстэй байдлын оноо</span></div>
      </div>
      <div class="mimic-instruction">Камерынхаа өмнө мемитэй ижил байрлалд ороод 5 секунд бариарай. Кадраас гарвал тооцохгүй.</div>
      <div class="ordered-steps" id="mimicSteps" hidden></div>
      <div class="capture-progress" id="captureProgress" role="progressbar" aria-label="Дуурайлтын явц" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" hidden><span id="captureProgressFill"></span></div>
      <div class="tips"><strong>Агшин бүр:</strong> хамгийн сайн кадрыг л хадгална. Бусад кадр санах ойд үлдэхгүй. Видео сервер рүү явахгүй.</div>
    `;
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = false;
    this.renderOrderedStepProgress();
  }

  private renderMimicDone(m: MimicState, best: { observation: Observation; score: number; advice: string } | null): void {
    this.updateSimpleCredit(null);
    const t = m.target;
    const content = $("#resultContent", this.root);
    const visual = $("#resultVisual", this.root);
    if (!content || !visual) return;
    document.body.classList.add("has-result");
    visual.innerHTML = `<img src="${esc(assetUrl(t.image.preview))}" alt="${esc(t.name)} мем" />`;
    const score = best ? Math.round(best.score) : 0;
    if (this.daily) this.recordDailyResult(m, score);
    const nextLabel = this.daily
      ? this.daily.index + 1 >= this.daily.templates.length
        ? "Дүгнэлт"
        : `Дараагийн · ${this.daily.index + 2}/${this.daily.templates.length}`
      : "Өөр мем";
    const at = m.best && m.captureStartedAt ? Math.max(0, Math.min(MIMIC.durationMs / 1000, (m.best.at - m.captureStartedAt) / 1000)) : 0;
    const summary =
      score >= MIMIC.passScore
        ? "Сайн дуурайлт! Одоо дараагийн мемээр үргэлжлүүлээрэй."
        : "Дуурайлт болов. Доорх нэг зөвлөмжийг дагаад дахин оролдоорой.";
    const canOfferWebm = m.captureSource === "camera" && this.webmRecorderSupported();
    const webmControl = canOfferWebm
      ? `<button class="secondary-btn" id="mimicExportWebm" type="button" disabled>WebM бэлтгэж байна…</button>`
      : "";
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title">${esc(t.name)}</h2><p class="result-aliases">Хамгийн сайн агшин${m.captureSource === "camera" && m.best ? ` · ${at.toFixed(1)} сек` : ""}${m.captureSource === "image" ? " · жишээ зураг" : ""}</p></div>
        <div class="score-box" aria-label="Төстэй байдлын оноо ${score} зуугаас"><div class="score-value">${score}<small>/100</small></div><span class="score-label">төстэй байдлын оноо</span></div>
      </div>
      <div class="mimic-result">
        <figure class="snapshot"><img src="${esc(m.bestSnapshot ?? assetUrl(t.image.thumb))}" alt="Таны хамгийн сайн агшин" /><figcaption>Таны агшин</figcaption></figure>
        <figure class="snapshot"><img src="${esc(assetUrl(t.image.preview))}" alt="${esc(t.name)}" /><figcaption>Зорилтот мем</figcaption></figure>
      </div>
      <p class="reason">${esc(summary)}</p>
      <div class="ordered-steps" id="mimicSteps" hidden></div>
      <div class="button-row">
        <button class="primary-btn" id="mimicRetry" type="button">Дахин дуурайх</button>
        <button class="secondary-btn" id="mimicNext" type="button">${esc(nextLabel)}</button>
        <button class="secondary-btn" id="mimicExport" type="button">PNG татах</button>
        <button class="secondary-btn" id="mimicExportGif" type="button">GIF татах</button>
        ${webmControl}
        <button class="secondary-btn" id="mimicAttr" type="button">Эх сурвалж</button>
      </div>
      <p class="export-note" id="webmNote">${esc(this.webmStatusNote(m))}</p>
      <div class="tips"><strong>Нэг зөвлөмж:</strong> ${esc(best?.advice ?? "Гэрэлтэй газарт, камер тогтвортой байлгаарай.")}</div>
    `;
    $("#mimicRetry", this.root)?.addEventListener("click", () => {
      this.discardRecording();
      this.mimic!.phase = "ready";
      this.renderMimicReady();
    });
    $("#mimicNext", this.root)?.addEventListener("click", () => {
      if (this.daily) this.advanceDaily();
      else this.prepareMimic();
    });
    $("#mimicExport", this.root)?.addEventListener("click", () => void this.exportPng());
    $("#mimicExportGif", this.root)?.addEventListener("click", () => void this.exportGif());
    $("#mimicExportWebm", this.root)?.addEventListener("click", () => void this.exportWebm());
    $("#mimicAttr", this.root)?.addEventListener("click", () => this.openAttribution(t));
    this.updateWebmControl();
    this.renderOrderedStepProgress();
    const announce = $("#resultAnnounce", this.root);
    if (announce) {
      announce.textContent = `${t.name}. Төстэй байдлын оноо ${score} зуугаас. ${best?.advice ?? ""} ${
        canOfferWebm ? "WebM бичлэг мөн бэлэн болж байна." : ""
      }`;
    }
  }

  private webmRecorderSupported(): boolean {
    if (typeof MediaRecorder === "undefined") return false;
    try {
      return pickWebmMime((mime) => MediaRecorder.isTypeSupported(mime)) !== null;
    } catch {
      return false;
    }
  }

  private webmStatusNote(m: MimicState): string {
    if (this.recordingError) return this.recordingError;
    if (m.captureSource === "image") {
      return "Жишээ зургаар WebM видео үүсэхгүй; PNG татах боломжтой.";
    }
    if (typeof MediaRecorder === "undefined") {
      return "Энэ браузер MediaRecorder дэмжихгүй тул WebM үүсгэхгүй; PNG татах боломжтой.";
    }
    if (!this.webmRecorderSupported()) {
      return "Энэ браузер WebM бичлэг дэмжихгүй байна (жишээ нь зарим Safari). PNG татах боломжтой.";
    }
    if (this.recordingBlob) return `WebM бэлэн · ${formatBytes(this.recordingBlob.size)} · зөвхөн төхөөрөмж дээр.`;
    if (this.recording) return "5 секундын оролдлогыг локалаар бичиж байна…";
    return "5 секундын оролдлогыг локалаар бичиж, зөвхөн таны товчны дараа WebM болгон татна.";
  }

  /**
   * Clean UI hook for A3's ordered-sequence recognizer. It only displays state
   * that the recognizer provides; it never advances a step on its own.
   */
  setOrderedStepProgress(progress: OrderedStepProgress | null): void {
    this.orderedStepProgress = progress;
    this.renderOrderedStepProgress();
  }

  private renderOrderedStepProgress(): void {
    const host = $("#mimicSteps", this.root);
    if (!host) return;
    const labels = this.mimic?.target.panels.map((panel) => panel.label) ?? [];
    const view = orderedStepViewModel(this.orderedStepProgress, labels);
    if (!view) {
      host.hidden = true;
      host.innerHTML = "";
      return;
    }
    host.hidden = false;
    host.innerHTML = `
      <div class="ordered-steps-head"><strong>${esc(view.label)}</strong><span>${view.percent}%</span></div>
      <div class="ordered-steps-track" role="progressbar" aria-label="Дараалсан алхмын явц" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${view.percent}"><span style="width:${view.percent}%"></span></div>
      <p>${esc(view.detail)}</p>
    `;
  }

  private updateWebmControl(): void {
    const btn = $("#mimicExportWebm", this.root) as HTMLButtonElement | null;
    const note = $("#webmNote", this.root);
    if (btn) {
      if (this.recordingBlob) {
        btn.disabled = false;
        btn.textContent = "WebM татах";
        btn.removeAttribute("title");
      } else if (this.recording) {
        btn.disabled = true;
        btn.textContent = "WebM бэлтгэж байна…";
        btn.title = "5 секундын бичлэг дуусахыг хүлээнэ үү.";
      } else if (this.recordingError) {
        btn.disabled = true;
        btn.textContent = "WebM боломжгүй";
        btn.title = this.recordingError;
      } else {
        btn.disabled = true;
        btn.textContent = "WebM татах";
      }
    }
    if (note && this.mimic) note.textContent = this.webmStatusNote(this.mimic);
  }

  private startRecording(): void {
    this.discardRecording();
    if (!this.stream) {
      this.recordingError = "Камерын урсгал байхгүй тул WebM бичлэг үүсгэхгүй.";
      this.updateWebmControl();
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      this.recordingError = "Энэ браузер MediaRecorder дэмжихгүй тул WebM үүсгэхгүй; PNG татах боломжтой.";
      this.updateWebmControl();
      return;
    }
    const mime = pickWebmMime((type) => MediaRecorder.isTypeSupported(type));
    if (!mime) {
      this.recordingError = "Энэ браузер WebM бичлэг дэмжихгүй байна (жишээ нь зарим Safari). PNG татах боломжтой.";
      this.updateWebmControl();
      return;
    }
    try {
      const recorder = new MediaRecorder(this.stream, {
        mimeType: mime,
        videoBitsPerSecond: 2_500_000,
      });
      const session: RecordingSession = { recorder, chunks: [], keep: false, mime };
      this.recording = session;
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data.size > 0) session.chunks.push(event.data);
      };
      recorder.onerror = () => {
        session.keep = false;
        this.recordingError = "WebM бичих үед алдаа гарлаа. PNG татах боломжтой.";
        if (this.recording === session) this.recording = null;
        this.updateWebmControl();
      };
      recorder.onstop = () => {
        if (this.recording !== session) return;
        this.recording = null;
        if (session.keep) {
          const type = recorder.mimeType || session.mime;
          if (session.chunks.length && isWebmMime(type)) {
            this.recordingBlob = new Blob(session.chunks, { type });
            this.recordingMime = type;
          } else {
            this.recordingError = "WebM бичлэг үүсгэж чадсангүй. PNG татах боломжтой.";
          }
        }
        this.updateWebmControl();
      };
      recorder.start(250);
    } catch (e) {
      console.error("MediaRecorder", e);
      this.recording = null;
      this.recordingError = "Энэ төхөөрөмж дээр WebM бичлэг эхлүүлж чадсангүй. PNG татах боломжтой.";
      this.updateWebmControl();
    }
  }

  private stopRecording(keep: boolean): void {
    const session = this.recording;
    if (!session) return;
    session.keep = keep;
    if (session.recorder.state === "inactive") {
      this.recording = null;
      this.updateWebmControl();
      return;
    }
    try {
      session.recorder.stop();
    } catch (e) {
      console.error("MediaRecorder stop", e);
      this.recording = null;
      if (keep) this.recordingError = "WebM бичлэг зогсооход алдаа гарлаа. PNG татах боломжтой.";
      this.updateWebmControl();
    }
  }

  private discardRecording(): void {
    const session = this.recording;
    this.recording = null;
    this.recordingBlob = null;
    this.recordingMime = "";
    this.recordingError = null;
    if (session) {
      session.keep = false;
      session.recorder.onstop = null;
      session.recorder.onerror = null;
      session.recorder.ondataavailable = null;
      try {
        if (session.recorder.state !== "inactive") session.recorder.stop();
      } catch {
        // The stream may already be gone; dropping the blob is enough.
      }
    }
    this.updateWebmControl();
  }

  /** An image for a template. Pack images are filled in from IndexedDB by fillPackImages(). */
  private imageTag(ref: string, alt: string, attrs = ""): string {
    if (isPackRef(ref)) {
      return `<img data-pack-sha="${esc(packShaFromRef(ref))}" src="${PACK_BLANK_IMAGE}" alt="${esc(alt)}" ${attrs} />`;
    }
    const communityId = this.communityByUrl.get(ref);
    const id = communityId ? ` data-community-id="${esc(communityId)}"` : "";
    return `<img src="${esc(assetUrl(ref))}" alt="${esc(alt)}"${id} ${attrs} />`;
  }

  /** The community memes that have not failed to load this session, as a search index. Cached per version. */
  private communityIndex(): SearchIndex | null {
    if (!this.index) return null;
    const cached = this.communityIndexCache;
    if (cached && cached.base === this.index && cached.version === this.communityVersion) return cached.index;
    const index = communityIndexWith(this.index, this.community, this.communityUnavailable);
    this.communityIndexCache = { base: this.index, version: this.communityVersion, index };
    return index;
  }

  /** Top community candidates for this frame. None while the pack is missing (or the personal pack is searched alone). */
  private communityResults(observation: Observation): SearchResult[] {
    const community = this.communityIndex();
    return community ? searchCatalog(community, observation, 3) : [];
  }

  private publicVectorCatalog(): CameraVectorCatalog | null {
    if (!this.index || !this.vectorRows) return null;
    if (this.publicVectors?.version === this.communityVersion) return this.publicVectors.catalog;
    const templates = [...this.index.templates, ...(this.communityIndex()?.templates ?? [])];
    const catalog = new CameraVectorCatalog(this.vectorRows, templates);
    this.publicVectors = { version: this.communityVersion, catalog };
    return catalog;
  }

  private personalResults(index: SearchIndex, observation: Observation): SearchResult[] {
    if (index === this.index) return [];
    if (this.personalIndex?.source !== index) {
      this.personalIndex = { source: index, index: { ...index, templates: index.templates.filter(isPackTemplate) } };
    }
    return searchCatalog(this.personalIndex.index, observation, 3);
  }

  /** Clears the stabilizer and the diversity record together. */
  private resetStabilizer(): void {
    this.stabilizer.reset();
    this.vectorStabilizer.reset();
    this.vectorFilter.reset();
    this.shownAt.clear();
  }

  private setCommunity(load: CommunityLoad): void {
    this.community = load.templates;
    this.communityReason = load.reason;
    this.communityByUrl = new Map(load.templates.map((t): [string, string] => [t.image.preview, t.id]));
    this.communityVersion++;
  }

  /** A community image that fails to load leaves the camera search for the rest of this session. */
  private markCommunityUnavailable(id: string): void {
    if (this.communityUnavailable.has(id)) return;
    this.communityUnavailable.add(id);
    this.communityVersion++;
  }

  /** The link back to the meme's own site, and the one-line note about where images load from. */
  private communitySourceLink(t: MemeTemplate): string {
    return `<a class="secondary-btn small-btn" href="${esc(t.sourcePage)}" target="_blank" rel="noopener">${esc(t.attribution.creditLine)}</a><span class="community-note">${esc(COMMUNITY_NOTE)}</span>`;
  }

  /** Sets the source of pack images under `root` from their thumbnails. A failed read keeps the blank image. */
  private fillPackImages(root: ParentNode): void {
    root.querySelectorAll<HTMLImageElement>("img[data-pack-sha]").forEach((img) => {
      const sha = img.dataset.packSha ?? "";
      this.pack.thumbs
        .url(sha)
        .then((url) => {
          if (url && img.isConnected) img.src = url;
        })
        .catch(() => undefined);
    });
  }

  /** Start fetching the top candidates' previews so a switch paints from cache. */
  private preloadTop(results: SearchResult[]): void {
    for (const [rank, r] of results.slice(0, PRELOAD.topN).entries()) {
      // Legacy fetches just one community preview. The decode experiment warms all three.
      if (!this.decodePreloads && rank > 0 && isCommunityTemplate(r.template)) continue;
      if (isPackTemplate(r.template)) {
        this.pack.thumbs.url(packShaFromRef(r.template.image.preview)).then((url) => {
          if (url && this.decodePreloads) this.preloadUrl(url);
        }).catch(() => undefined);
        continue;
      }
      const url = assetUrl(r.template.image.preview);
      this.preloadUrl(url, isCommunityTemplate(r.template) ? r.template.id : undefined);
    }
  }

  private preloadUrl(url: string, communityId?: string): void {
    if (this.preloaded.has(url)) return;
    const img = new Image();
    img.decoding = "async";
    if (communityId) img.onerror = () => this.markCommunityUnavailable(communityId);
    img.src = url;
    if (this.decodePreloads && typeof img.decode === "function") {
      void img.decode().then(() => this.decoded.add(img), () => undefined);
    }
    this.preloaded.set(url, img);
    if (this.preloaded.size > PRELOAD.maxCached) {
      const oldest = this.preloaded.keys().next().value;
      if (oldest !== undefined) this.preloaded.delete(oldest);
    }
  }

  /** Simple page: one credit line under the meme (licence is required), opens the full attribution. */
  private updateSimpleCredit(t: MemeTemplate | null): void {
    const credit = $("#simpleCredit", this.root) as HTMLButtonElement | null;
    const source = $("#simpleSource", this.root) as HTMLAnchorElement | null;
    const note = $("#simpleSourceNote", this.root) as HTMLElement | null;
    const community = !!t && isCommunityTemplate(t);
    // A community meme shows a link back to its own site in place of the licence button, with one line on where the image loads from.
    if (source) source.hidden = !community || !this.simple;
    if (note) note.hidden = !community || !this.simple;
    if (source && t && community) {
      source.href = t.sourcePage;
      source.textContent = t.attribution.creditLine;
    }
    if (!credit) return;
    if (!t || community) {
      credit.hidden = true;
      credit.onclick = null;
      credit.disabled = false;
      return;
    }
    credit.hidden = !this.simple;
    if (isPackTemplate(t)) {
      // The user's own photo has no published licence to show, so the line is plain text.
      credit.textContent = "Таны зураг · зөвхөн энэ төхөөрөмж";
      credit.onclick = null;
      credit.disabled = true;
      return;
    }
    credit.disabled = false;
    credit.textContent = `${t.attribution.license} · ${t.attribution.author} · эх сурвалж`;
    credit.onclick = () => this.openAttribution(t);
  }

  private showResult(result: SearchResult, statusReason: string): void {
    document.body.classList.add("has-result");
    this.lastNoMatchKey = "";
    const t = result.template;
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    const panel = t.panels[result.panelIndex] ?? t.panels[0];
    const highlightBoxes = result.sceneAssignments?.length
      ? result.sceneAssignments
          .map((a) => t.panels[a.panelIndex]?.box)
          .filter((box): box is [number, number, number, number] => !!box)
      : [panel.box];
    visual.innerHTML = `
      ${this.imageTag(t.image.preview, `${t.name} мем`)}
      ${highlightBoxes
        .filter((box) => box[2] < 0.99 || box[3] < 0.99)
        .map(
          (box) =>
            `<span class="panel-highlight" style="left:${box[0] * 100}%;top:${box[1] * 100}%;width:${box[2] * 100}%;height:${box[3] * 100}%"></span>`,
        )
        .join("")}
    `;
    if (this.decodePreloads && !isPackTemplate(t)) {
      const ready = this.preloaded.get(assetUrl(t.image.preview));
      const image = visual.querySelector("img");
      if (ready && image && this.decoded.has(ready)) {
        ready.alt = image.alt;
        if (image.dataset.communityId) ready.dataset.communityId = image.dataset.communityId;
        image.replaceWith(ready);
      }
    }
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
        ${result.sceneAssignments?.length ? `<span class="chip accent">${result.sceneAssignments.length} хүн</span>` : ""}
      </div>
      ${others.length ? `<details class="next-matches"><summary><span>Дараагийн ${others.length} тохирол</span><span>нээх ▾</span></summary><div class="next-list">${others
        .map(
          (o) => `<div class="next-item">${this.imageTag(o.template.image.thumb, "", 'loading="lazy"')}<div><strong>${esc(o.template.name)}</strong><span>${esc(o.reason)}</span>${isCommunityTemplate(o.template) ? `<a class="community-link" href="${esc(o.template.sourcePage)}" target="_blank" rel="noopener">${esc(o.template.attribution.creditLine)}</a>` : ""}</div><span class="next-score">${o.score}</span></div>`,
        )
        .join("")}</div></details>` : ""}
      ${isPackTemplate(t) ? "" : isCommunityTemplate(t) ? `<div class="result-actions">${this.communitySourceLink(t)}</div>` : `<div class="result-actions">
        <button class="secondary-btn small-btn" id="resultAttr" type="button">Эх сурвалж ба лиценз</button>
        <a class="secondary-btn small-btn" href="${esc(attributionHref(t.id))}" target="_blank" rel="noopener">Бүх attribution</a>
        ${this.mode === "find" && t.modes.includes("mimic") ? `<button class="secondary-btn small-btn" id="mimicFromResult" type="button">Энийг дуурайх</button>` : ""}
      </div>`}
    `;
    this.fillPackImages(visual);
    this.fillPackImages(content);
    $("#resultAttr", this.root)?.addEventListener("click", () => this.openAttribution(t));
    $("#mimicFromResult", this.root)?.addEventListener("click", () => this.openMimicFor(t));
    this.updateSimpleCredit(t);
    this.lastMatchAt = performance.now();
    const announce = $("#resultAnnounce", this.root);
    if (announce) announce.textContent = `${t.name}. Төстэй байдлын оноо ${result.score} зуугаас. ${statusReason || result.reason}`;
    if (this.debug) this.renderDebug();
  }

  private openMimicFor(target: MemeTemplate): void {
    if (this.mode !== "mimic") {
      this.mode = "mimic";
      document.body.classList.add("is-mimic");
      this.activeResult = null;
      this.resetStabilizer();
      this.lastRenderedResultKey = "";
      this.updateModeTabs();
    }
    this.clearMimicTimer();
    this.discardRecording();
    this.orderedStepProgress = null;
    if (!this.recentMimic.includes(target.id)) this.recentMimic.push(target.id);
    this.mimicFraming = target.categories.includes("full_body")
      ? "full"
      : target.categories.includes("upper_body")
        ? "upper"
        : "head";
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
      captureSource: "camera",
    };
    this.applyFramingClass(target);
    this.renderMimicReady();
    this.resetSequenceProgress();
    this.updateHeroStat();
  }

  private renderNoMatch(observation: Observation | null, candidates: SearchResult[]): void {
    this.updateSimpleCredit(null);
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
    this.updateSimpleCredit(null);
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
    const busy = this.cameraState === "requesting" || this.cameraState === "loading-models";
    const error = this.cameraState === "error";
    if (start) {
      start.hidden = live || busy;
      start.disabled = busy || !!this.indexError;
      start.textContent = error ? "Дахин оролдох" : "Камер асаах";
    }
    if (stop) {
      stop.hidden = !(live || busy);
      stop.textContent = live ? "Камер унтраах" : "Цуцлах";
    }
    if (select) select.disabled = busy || !live;
    if (this.mode === "mimic" && this.mimic?.phase === "ready") {
      const mimicStart = $("#mimicStart", this.root) as HTMLButtonElement | null;
      if (mimicStart) {
        mimicStart.disabled = busy;
        mimicStart.textContent = this.mimicStartLabel();
      }
    }
    const badge = $("#cameraBadge", this.root);
    const badgeText = $("#cameraBadgeText", this.root);
    badge?.classList.toggle("is-error", error);
    badge?.classList.toggle("is-busy", busy);
    if (!badgeText) return;
    if (this.cameraState === "requesting") badgeText.textContent = "Зөвшөөрөл хүлээж байна…";
    else if (this.cameraState === "loading-models") badgeText.textContent = "Загвар ачаалж байна…";
    else if (live) badgeText.textContent = "Камер асаалттай";
    else if (error) badgeText.textContent = "Камерын алдаа";
    else badgeText.textContent = "Камер унтарсан";
  }

  private renderCameraState(): void {
    const panel = $("#cameraStatePanel", this.root);
    const empty = $("#cameraEmpty", this.root);
    const frame = $("#cameraFrame", this.root);
    if (!panel || !empty) return;
    const state = this.cameraState;
    const live = state === "live";
    const busy = state === "requesting" || state === "loading-models";
    const error = state === "error";
    frame?.setAttribute("aria-busy", String(busy));
    frame?.classList.toggle("is-error", error);
    empty.hidden = state !== "idle" || !!this.cameraErrorText;
    if (live || state === "idle") {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    panel.classList.toggle("is-error", error);
    panel.setAttribute("role", error ? "alert" : "status");
    panel.setAttribute("aria-live", error ? "assertive" : "polite");
    const kicker = $("#cameraStateKicker", this.root);
    const title = $("#cameraStateTitle", this.root);
    const text = $("#cameraStateText", this.root);
    const progress = $("#cameraProgress", this.root);
    const fill = $("#cameraProgressFill", this.root);
    const label = $("#cameraProgressLabel", this.root);
    const actions = $("#cameraStateActions", this.root);
    if (!kicker || !title || !text || !progress || !fill || !label || !actions) return;
    actions.hidden = !error;
    if (error) {
      kicker.textContent = "Алдаа";
      title.textContent = "Камер асаах боломжгүй";
      text.textContent = this.cameraErrorText ?? "Шалтгаан тодорхойгүй. Камергүй турших эсвэл хуудсыг дахин ачаална уу.";
      progress.hidden = true;
      return;
    }
    if (state === "requesting") {
      kicker.textContent = "Зөвшөөрөл";
      title.textContent = "Камерын зөвшөөрөл хүлээж байна";
      text.textContent = "Хөтчийн цонхноос «Зөвшөөрөх» дарна уу. Микрофон хэзээ ч хүсэхгүй.";
      progress.hidden = true;
      return;
    }
    kicker.textContent = "Загвар";
    title.textContent = "Харааны загвар ачаалж байна";
    text.textContent =
      this.modelProgress?.detail ?? `Эхний удаа ~${FIRST_LOAD_MB} МБ (gzip) загвар татна. Дараа нь хөтчийн кэшээс ачаална.`;
    const percent = modelStagePercent(this.modelProgress?.stage);
    progress.hidden = false;
    fill.style.width = `${percent}%`;
    label.textContent = `${percent}%`;
    label.setAttribute("aria-valuenow", String(percent));
  }

  private stopCamera(message = "Камер унтарлаа.", render = true, preserveError = false): void {
    this.cameraToken++;
    this.clearMimicTimer();
    this.discardRecording();
    this.orderedStepProgress = null;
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
    this.busy = false;
    this.cameraStartedAt = 0;
    this.lastObservation = null;
    this.activeResult = null;
    this.latestCandidates = [];
    this.resetStabilizer();
    if (this.detectionCanvas) {
      this.detectionCanvas.getContext("2d")?.clearRect(0, 0, this.detectionCanvas.width, this.detectionCanvas.height);
      this.detectionCanvas = null;
    }
    this.sequenceRecognizer.reset();
    this.sceneTracker.reset();
    this.orderedStepProgress = null;
    if (this.mimic) {
      this.mimic.samples = [];
      this.mimic.best = null;
      this.mimic.bestSnapshot = null;
      this.mimic.phase = "ready";
    }
    this.lastRenderedResultKey = "";
    this.lastStatusText = "";
    this.lastCountdownAnnouncement = "";
    this.clearOverlay();
    $("#cameraFrame", this.root)?.classList.remove("is-live");
    document.body.classList.remove("is-live", "has-result");
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = true;
    const captureProgress = $("#captureProgress", this.root);
    if (captureProgress) captureProgress.hidden = true;
    if (!preserveError) {
      this.cameraErrorText = null;
      this.cameraErrorContext = null;
    }
    this.cameraState = preserveError && this.cameraErrorText ? "error" : "idle";
    this.renderCameraState();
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
    if (!video || !canvas) return;
    const rect = this.overlayResize ? this.overlaySize : $("#cameraFrame", this.root)?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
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
      <p><strong>Одоогийн хязгаарлалт:</strong> MediaPipe-ийн нэг агшны байрлалаас хөдөлгөөний чиглэлийг мэдэхгүй. Хоёр алхамт дараалсан мемийн код/тест байгаа ч нийтэлсэн дараалсан эх байхгүй. Хоёр хүний горимд <em>American Gothic</em> загвар байна. PNG, 5 секундын WebM, GIF экспорт зөвхөн таны товчны дараа, browser дотор үүснэ.</p>
      <p><a href="${esc(assetUrl("attribution.html"))}" target="_blank" rel="noopener">Бүх зургийн эх сурвалж, attribution</a> · <a href="${esc(assetUrl("data/catalog-report.json"))}" target="_blank" rel="noopener">Каталогийн бүрэн тайлан (JSON)</a></p>
    `;
    dialog.showModal();
  }

  private downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  private async exportGif(): Promise<void> {
    const m = this.mimic;
    if (!m?.bestSnapshot) {
      this.toast("GIF болгох агшин байхгүй байна.");
      return;
    }
    if (this.dailyBusy) {
      this.toast("Экспорт үүсэж байна. Түр хүлээнэ үү.");
      return;
    }
    this.dailyBusy = true;
    try {
      const t = m.target;
      this.setStatus("GIF кадр үүсгэж байна…", "loading");
      const result = await buildShortLoop({
        format: "gif",
        userSnapshot: m.bestSnapshot,
        targetImageUrl: assetUrl(t.image.preview),
        targetName: t.name,
        targetAuthor: t.attribution.author,
        targetLicense: t.attribution.license,
        targetSource: t.attribution.sourceUrl,
        score: Math.round(m.best?.score ?? 0),
        showScore: true,
        showAttribution: true,
        liveVideo: null,
      });
      this.downloadBlob(result.blob, exportFileName(t.id, "gif"));
      this.setStatus(`GIF татагдлаа · ${formatBytes(result.blob.size)} · ${result.frames ?? 0} кадр.`, "ok");
    } catch (e) {
      console.error(e);
      this.setStatus(`GIF үүсгэхэд алдаа гарлаа: ${(e as Error).message}`, "error");
    } finally {
      this.dailyBusy = false;
    }
  }

  private async exportPng(): Promise<void> {
    if (!this.mimic || !this.mimic.bestSnapshot) {
      this.toast("Экспортлох агшин байхгүй байна.");
      return;
    }
    const t = this.mimic.target;
    try {
      const [targetImg, shotImg] = await Promise.all([
        this.loadImage(assetUrl(t.image.preview)),
        this.loadImage(this.mimic.bestSnapshot),
      ]);
      const canvas = document.createElement("canvas");
      const W = 1400;
      const H = 900;
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context алга.");
      ctx.fillStyle = "#101014";
      ctx.fillRect(0, 0, W, H);
      const drawFit = (img: HTMLImageElement, x: number, y: number, w: number, h: number) => {
        const r = Math.min(w / img.naturalWidth, h / img.naturalHeight);
        const iw = img.naturalWidth * r;
        const ih = img.naturalHeight * r;
        ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
      };
      drawFit(shotImg, 40, 90, 640, 560);
      drawFit(targetImg, 720, 90, 640, 560);
      ctx.fillStyle = "#f5f2e9";
      ctx.font = "700 34px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText("Meme Mirror", 40, 54);
      ctx.font = "600 18px ui-sans-serif, system-ui, sans-serif";
      ctx.fillStyle = "#a8a6b0";
      ctx.fillText(t.name, 720, 690);
      ctx.fillStyle = "#f4c542";
      ctx.font = "800 44px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText(`${Math.round(this.mimic.best?.score ?? 0)}/100`, 40, 710);
      ctx.fillStyle = "#a8a6b0";
      ctx.font = "400 14px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText("төстэй байдлын оноо · төхөөрөмж дээр боловсруулсан · " + new Date().toLocaleDateString("mn-MN"), 40, 740);
      ctx.fillText(`Эх сурвалж: ${t.attribution.sourceUrl}`, 40, 764);
      ctx.fillText(`${t.attribution.license} · ${t.attribution.author}`, 40, 786);
      ctx.fillStyle = "#7d7b87";
      ctx.fillText("PNG нь зөвхөн таны төхөөрөмж дээр үүссэн. Сервер рүү илгээгээгүй.", 40, 830);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("PNG үүсгэж чадсангүй.");
      this.downloadBlob(blob, exportFileName(t.id, "png"));
      this.toast("PNG татагдлаа. Сервер рүү илгээгээгүй.");
    } catch (e) {
      console.error(e);
      this.toast(`PNG үүсгэхэд алдаа гарлаа: ${(e as Error).message}`);
    }
  }

  private async exportWebm(): Promise<void> {
    const m = this.mimic;
    const blob = this.recordingBlob;
    if (!m || m.captureSource !== "camera" || !blob) {
      this.toast("WebM бичлэг бэлэн болоогүй байна. PNG татах боломжтой.");
      return;
    }
    const type = blob.type || this.recordingMime;
    if (!isWebmMime(type)) {
      this.toast("Файл жинхэнэ WebM биш тул татахгүй. PNG ашиглана уу.");
      return;
    }
    try {
      this.downloadBlob(blob, exportFileName(m.target.id, "webm"));
      this.toast(`WebM татагдлаа (${formatBytes(blob.size)}). Сервер рүү илгээгээгүй.`);
    } catch (e) {
      console.error(e);
      this.toast(`WebM татахад алдаа гарлаа: ${(e as Error).message}`);
    }
  }

  private renderCatalogError(error: CatalogError): void {
    this.updateSimpleCredit(null);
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
    this.updateCameraControls();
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
      `vision=${this.runtime?.activeMode ?? "-"} backend=${this.runtime?.activeDelegate ?? "-"} hand=${this.runtime?.hasHands ? "on" : "off"}`,
      `previewFPS=${this.previewFps} inferFPS=${this.inferFps} interval=${this.inferInterval | 0}ms inferP95=${this.inferStats.summary().p95.toFixed(0)}ms load=${this.runtime ? `${this.runtime.loadMs.toFixed(0)}ms` : "—"} input=${this.inputWidth}px firstMatch=${this.firstMatchLatency ? `${this.firstMatchLatency.toFixed(0)}ms` : "—"} handEvery=${handCadence(this.inferInterval)} handsRan=${this.handTotal}/${this.inferTotal} handsAge=${this.handsAgeMs.toFixed(0)}ms feat=${this.featureStats.summary().mean.toFixed(2)}ms search=${this.searchStats.summary().mean.toFixed(2)}ms stab=${this.stabilizeStats.summary().mean.toFixed(2)}ms`,
      `faces=${obs?.faceCount ?? 0} hands=${obs?.handsInFrame ?? 0} people=${obs?.people?.length ?? 0} body=${obs?.bodyVisible ? "yes" : "no"}`,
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
    this.overlayResize?.disconnect();
    this.packPanel?.destroy();
    this.cameraToken++;
    if (this.stream) for (const track of this.stream.getTracks()) track.stop();
    this.stream = null;
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
    }
    if (this.raf) cancelAnimationFrame(this.raf);
    this.clearMimicTimer();
    this.discardRecording();
    this.runtime?.close();
    this.runtime = null;
  }
}
