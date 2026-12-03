import {
  attributionHref,
  CatalogError,
  assetUrl,
  featuredTemplates,
  loadCatalog,
  loadDemoShots,
  type DemoShot,
} from "../catalog";
import { CATEGORY_LABELS, DETECTION, MIMIC, SIGNALS } from "../config";
import type { MemeTemplate, Observation, ScoredPanel, SearchIndex, SearchResult } from "../types";
import { extractObservation, FEATURE_MODEL } from "../vision/features";
import { scoreTemplate, searchCatalog, debugCandidates, type MimicFraming } from "../vision/matcher";
import { MatchStabilizer } from "../vision/stabilizer";
import { VisionError, type LoadProgress } from "../vision/detector";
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
import { createDetectionPort, type DetectionPort } from "./detection-port";
import { createExplanationPort, type ExplanationPort } from "./explanation-port";
import {
  catalogVersion,
  challengeForDate,
  challengeTemplates,
  challengeUrl,
  DAILY_LINK_PARAM,
  DAILY_VERSION_PARAM,
  localDateKey,
  resolveChallenge,
  todayChallenge,
  type DailyChallenge,
  type ResolvedChallenge,
} from "./daily-challenge";
import {
  buildReferenceGuide,
  drawReferenceGuide,
  mapReferenceGuide,
  type MappedFigure,
  type ReferenceGuide,
} from "./reference-guide";
import { duoPair, duoReadyFor } from "./duo";
import { privateNameFromFile, privateTemplateFromObservation, type PrivatePackItem } from "./private-pack";
import {
  buildShortLoop,
  defaultExportFormat,
  webmMime,
  type ExportFormat,
  type ExportResult,
} from "../export/short-loop";
import { orderedStepViewModel, type OrderedStepProgress } from "./ordered-steps";

type Mode = "find" | "mimic" | "daily";
type CameraState = "idle" | "requesting" | "loading-models" | "live" | "error";
type CameraErrorContext = "camera" | "model" | null;
type MimicSource = "catalog" | "daily" | "sequence" | "pack";

interface MimicSample {
  observation: Observation;
  score: number;
  at: number;
  /** Second player in a two-person capture. */
  second?: { observation: Observation; score: number };
}

interface MimicStep {
  target: MemeTemplate;
  panelIndex: number;
  label: string;
}

interface MimicStepResult {
  step: MimicStep;
  best: MimicSample | null;
  advice: string;
  snapshot: string | null;
}

interface MimicState {
  target: MemeTemplate;
  source: MimicSource;
  phase: "ready" | "countdown" | "capture" | "step-done" | "done";
  countdownEnd: number;
  captureEnd: number;
  samples: MimicSample[];
  best: MimicSample | null;
  bestSnapshot: string | null;
  best2: MimicSample | null;
  bestSnapshot2: string | null;
  steps: MimicStep[];
  stepIndex: number;
  stepResults: MimicStepResult[];
  duo: boolean;
  characterIndex: number;
  dailyIndex?: number;
  packItemId?: string;
  lastSampleAt: number;
  captureStartedAt: number;
  timer: number | null;
  /** Where the best snapshot came from. WebM is only offered for camera runs. */
  captureSource: "camera" | "image";
}

interface DailyResult {
  templateId: string;
  name: string;
  score: number;
  duo?: [number, number];
}

interface DailyGameState {
  challenge: DailyChallenge;
  templates: MemeTemplate[];
  taskIndex: number;
  results: DailyResult[];
  fromLink: boolean;
}

interface ExportPrefs {
  format: ExportFormat;
  showScore: boolean;
  showAttribution: boolean;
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
  private detector: DetectionPort | null = null;
  private detectorPromise: Promise<DetectionPort | null> | null = null;
  private explanations: ExplanationPort = createExplanationPort();
  private detectionCanvas: HTMLCanvasElement | null = null;
  private firstMatchLatency = 0;
  private visionError: string | null = null;
  private stabilizer = new MatchStabilizer();
  private raf = 0;
  private lastInfer = 0;
  private inferInterval: number = DETECTION.intervalMs;
  private busy = false;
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
  private lastCountdownAnnouncement = "";
  private debug = new URLSearchParams(location.search).has("debug");
  private demoImage: HTMLCanvasElement | null = null;
  private demoBusy = false;
  private modelProgress: LoadProgress | null = null;
  private rvfcHandle: number | null = null;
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
  private guideEnabled = false;
  private guideCache = new Map<string, ReferenceGuide | null>();
  private activeGuide: ReferenceGuide | null = null;
  private guideTargetId = "";
  private guideLoading = false;
  private selectedFigure = 0;
  private mappedGuide: MappedFigure[] = [];
  private duoObservations: [Observation, Observation] | null = null;
  private daily: DailyGameState | null = null;
  private dailyResolved: ResolvedChallenge | null = null;
  private privatePack: PrivatePackItem[] = [];
  private privatePackCounter = 0;
  private packPlayed = new Set<string>();
  private exportPrefs = new Map<string, ExportPrefs>();
  private exportBusy = false;
  private lastExportResult: ExportResult | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    this.renderShell();
    this.bindShell();
    this.renderCameraState();
    this.updateCameraControls();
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
            <button class="ghost-btn" id="packBadge" type="button" hidden>Миний багц: 0</button>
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
                  <button class="guide-toggle" id="guideToggle" type="button" aria-pressed="false" hidden>Лавлах хүрээ</button>
                  <div class="countdown" id="countdown" aria-hidden="true" hidden><strong id="countdownNum">3</strong><span id="countdownLabel">Бэлэн болоорой</span></div>
                </div>
                <div class="camera-controls">
                  <button class="primary-btn" id="startBtn" type="button">Камер асаах</button>
                  <button class="danger-btn" id="stopBtn" type="button" hidden>Камер унтраах</button>
                  <select id="cameraSelect" aria-label="Камер сонгох" hidden></select>
                  <button class="secondary-btn" id="demoBtn" type="button">Камергүй турших</button>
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
                <div class="mode-tabs" role="tablist" aria-label="Горим">
                  <button class="mode-tab" id="findTab" role="tab" aria-selected="true" aria-controls="memePanel" type="button">Мемээ ол</button>
                  <button class="mode-tab" id="mimicTab" role="tab" aria-selected="false" aria-controls="memePanel" type="button">Мемийг дуурай</button>
                  <button class="mode-tab" id="dailyTab" role="tab" aria-selected="false" aria-controls="memePanel" type="button">Өдрийн 3</button>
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
            <button class="text-btn" id="packFooterBtn" type="button">Миний багц</button>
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

      <dialog id="packDialog" aria-labelledby="packTitle">
        <div class="dialog-head"><h2 id="packTitle">Миний зурагтай тоглох</h2><button class="text-btn" data-close-dialog type="button">Хаах</button></div>
        <div class="dialog-body">
          <p>Зөвхөн зөвшөөрөлтэй зургуудаа сонго. Зургийг энэ браузер дотор боловсруулж, түр хувийн багц үүсгэнэ. Сервер рүү илгээгдэхгүй, нийтийн каталогийн тоонд орохгүй, таб хаагдахад устана.</p>
          <div class="pack-topline">
            <strong id="packCount">Миний багц: 0 зураг</strong>
            <span>Нийтийн каталог: <span id="packPublicCount">—</span></span>
          </div>
          <label class="consent-line"><input type="checkbox" id="packConsent" /> Би эдгээр зургийг өөрийн эрхээр эсвэл зөвшөөрөлтэйгээр ашиглаж байна.</label>
          <div class="upload-row">
            <label class="small-btn secondary-btn" for="packFiles">Зургууд сонгох<input class="sr-only" id="packFiles" type="file" accept="image/*" multiple /></label>
            <button class="primary-btn small-btn" id="packBuild" type="button" disabled>Багц үүсгэх</button>
            <span id="packStatus" role="status" aria-live="polite"></span>
          </div>
          <ul class="pack-list" id="packList"></ul>
          <div class="button-row">
            <button class="primary-btn" id="packPlay" type="button" disabled>Багцаар тоглох</button>
            <button class="secondary-btn" id="packClear" type="button" disabled>Багц устгах</button>
          </div>
          <p class="privacy-line">${LOCK_ICON}<span>Зураг бүр зөвхөн санах ойд үлдэнэ. Текст санал, гараар нэмсэн поз ашиглахгүй; зөвхөн энэ зургаас гарсан харагдах шинж.</span></p>
        </div>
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
    $("#cameraRetryBtn", this.root)?.addEventListener("click", () => void this.startCamera());
    $("#cameraDemoBtn", this.root)?.addEventListener("click", () => void this.openDemo());
    $("#findTab", this.root)?.addEventListener("click", () => this.setMode("find"));
    $("#mimicTab", this.root)?.addEventListener("click", () => this.setMode("mimic"));
    $("#dailyTab", this.root)?.addEventListener("click", () => this.setMode("daily"));
    $("#guideToggle", this.root)?.addEventListener("click", () => void this.toggleGuide());
    $("#packFooterBtn", this.root)?.addEventListener("click", () => this.openPackDialog());
    $("#packBadge", this.root)?.addEventListener("click", () => this.openPackDialog());
    this.bindTabKeyboard();
    this.bindPackControls();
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
      if (e.key === "Escape") {
        if (this.root.querySelector("dialog[open]")) return;
        if (this.mimic && (this.mimic.phase === "countdown" || this.mimic.phase === "capture")) {
          e.preventDefault();
          this.cancelMimicCapture("Дуурайлт цуцлагдлаа.");
          return;
        }
        if (this.cameraState === "live" || this.cameraState === "requesting" || this.cameraState === "loading-models") {
          e.preventDefault();
          this.stopCamera("Камер унтарлаа (Escape). Камер автоматаар дахин асахгүй.");
        }
        return;
      }
      if (
        (e.code === "Space" || e.key === "Enter") &&
        document.activeElement === document.body &&
        this.mimic?.phase === "ready" &&
        (this.mode === "mimic" || this.mode === "daily")
      ) {
        e.preventDefault();
        const start = $("#mimicStart", this.root) as HTMLButtonElement | null;
        if (start && !start.disabled) start.click();
      }
    });
    window.addEventListener("pagehide", () => this.dispose());
    this.updateModeTabs();
  }

  private bindTabKeyboard(): void {
    const tabs: Array<{ mode: Mode; id: string }> = [
      { mode: "find", id: "#findTab" },
      { mode: "mimic", id: "#mimicTab" },
      { mode: "daily", id: "#dailyTab" },
    ];
    for (const tab of tabs) {
      $(tab.id, this.root)?.addEventListener("keydown", (event) => {
        if (!(event instanceof KeyboardEvent)) return;
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const current = tabs.findIndex((item) => item.mode === this.mode);
        const index =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : (current + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
        const next = tabs[index];
        this.setMode(next.mode);
        $(next.id, this.root)?.focus();
      });
    }
  }

  private bindPackControls(): void {
    const files = $("#packFiles", this.root) as HTMLInputElement | null;
    const consent = $("#packConsent", this.root) as HTMLInputElement | null;
    const build = $("#packBuild", this.root) as HTMLButtonElement | null;
    const update = () => {
      if (build) build.disabled = !consent?.checked || !files?.files?.length;
    };
    files?.addEventListener("change", update);
    consent?.addEventListener("change", update);
    build?.addEventListener("click", () => void this.buildPrivatePack());
    $("#packPlay", this.root)?.addEventListener("click", () => this.startPackPlay());
    $("#packClear", this.root)?.addEventListener("click", () => this.clearPrivatePack());
    $("#packList", this.root)?.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-pack-remove]");
      if (!button) return;
      this.removePackItem(button.dataset.packRemove ?? "");
    });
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
    if (this.index) {
      this.updateDailyTabLabel();
      this.updatePackUi();
      this.initDailyFromUrl();
    }
  }

  private openPackDialog(): void {
    if (this.stream) this.stopCamera("Хувийн багц бэлтгэж байна. Камер унтарлаа.");
    this.updatePackUi();
    const dialog = $("#packDialog", this.root) as HTMLDialogElement | null;
    if (dialog && !dialog.open) dialog.showModal();
  }

  private updatePackUi(): void {
    const count = $("#packCount", this.root);
    const publicCount = $("#packPublicCount", this.root);
    const list = $("#packList", this.root);
    const play = $("#packPlay", this.root) as HTMLButtonElement | null;
    const clear = $("#packClear", this.root) as HTMLButtonElement | null;
    const badge = $("#packBadge", this.root) as HTMLButtonElement | null;
    if (count) count.textContent = `Миний багц: ${this.privatePack.length} зураг`;
    if (publicCount) publicCount.textContent = this.index ? `${fmt(this.index.counts.cameraReady)} мем` : "—";
    if (badge) {
      badge.hidden = this.privatePack.length === 0;
      const compact = window.matchMedia?.("(max-width: 760px)").matches ?? false;
      badge.textContent = compact ? `Багц: ${this.privatePack.length}` : `Миний багц: ${this.privatePack.length}`;
      badge.setAttribute("aria-label", `Миний багц: ${this.privatePack.length} зураг. Нээх`);
    }
    if (play) play.disabled = this.privatePack.length === 0;
    if (clear) clear.disabled = this.privatePack.length === 0;
    if (!list) return;
    if (!this.privatePack.length) {
      list.innerHTML = `<li class="pack-empty">Одоогоор хувийн зураг байхгүй. Зөвшөөрөлтэй зургаа сонгоод багц үүсгэнэ үү.</li>`;
      return;
    }
    list.innerHTML = this.privatePack
      .map(
        (item) => `<li class="pack-item" data-pack-item="${esc(item.id)}">
          <img src="${esc(item.objectUrl)}" alt="" />
          <span><strong>${esc(item.name)}</strong><small>${item.width}×${item.height} · зөвхөн энэ session</small></span>
          <button class="text-btn" type="button" data-pack-remove="${esc(item.id)}" aria-label="${esc(item.name)}-г багцаас хасах">Хасах</button>
        </li>`,
      )
      .join("");
  }

  private async buildPrivatePack(): Promise<void> {
    const filesInput = $("#packFiles", this.root) as HTMLInputElement | null;
    const consent = $("#packConsent", this.root) as HTMLInputElement | null;
    const status = $("#packStatus", this.root);
    const files = Array.from(filesInput?.files ?? []);
    if (!files.length) {
      this.toast("Эхлээд зургуудаа сонгоно уу.");
      return;
    }
    if (!consent?.checked) {
      this.toast("Зөвшөөрлийн нүдийг тэмдэглэнэ үү.");
      return;
    }
    if (this.privatePack.length + files.length > 6) {
      this.toast("Нэг түр багцад хамгийн ихдээ 6 зураг байна.");
      return;
    }
    if (status) status.textContent = "Зургуудыг браузер дотор боловсруулж байна…";
    const detector = await this.ensureDetector();
    if (!detector) {
      if (status) status.textContent = "Загвар ачаалагдаагүй тул багц үүсгэж чадсангүй.";
      return;
    }
    let added = 0;
    let skipped = 0;
    for (const file of files) {
      if (!file.type.startsWith("image/") || file.size > 12 * 1024 * 1024) {
        skipped++;
        continue;
      }
      const objectUrl = URL.createObjectURL(file);
      try {
        const image = await this.loadImage(objectUrl);
        const scale = Math.min(1, 960 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(2, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(2, Math.round(image.naturalHeight * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas context алга.");
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        const raw = detector.detect(canvas, performance.now());
        const observation = extractObservation(raw, canvas.width / canvas.height, performance.now());
        if (!observation.facePresent && !observation.bodyVisible) {
          skipped++;
          URL.revokeObjectURL(objectUrl);
          continue;
        }
        this.privatePackCounter++;
        const id = `private-${Date.now().toString(36)}-${this.privatePackCounter}`;
        const template = privateTemplateFromObservation({
          id,
          name: privateNameFromFile(file.name, this.privatePackCounter),
          objectUrl,
          width: canvas.width,
          height: canvas.height,
          observation,
        });
        this.privatePack.push({
          id,
          name: template.name,
          objectUrl,
          width: canvas.width,
          height: canvas.height,
          createdAt: Date.now(),
          template,
        });
        added++;
      } catch (e) {
        console.warn("private pack", e);
        URL.revokeObjectURL(objectUrl);
        skipped++;
      }
      if (status) status.textContent = `${added} нэмэгдлээ${skipped ? `, ${skipped} алгассан` : ""}…`;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (filesInput) filesInput.value = "";
    if (status) {
      status.textContent = `${added} зураг нэмэгдлээ${skipped ? `, ${skipped} зураг хүн/бие илрээгүй тул алгассан` : ""}. Багц нийтийн каталогийн тоонд орохгүй.`;
    }
    this.updatePackUi();
  }

  private removePackItem(id: string): void {
    const item = this.privatePack.find((entry) => entry.id === id);
    if (item) URL.revokeObjectURL(item.objectUrl);
    this.privatePack = this.privatePack.filter((entry) => entry.id !== id);
    this.packPlayed.delete(id);
    if (this.mimic?.packItemId === id) {
      this.mimic = null;
      this.setMode("find");
    }
    this.updatePackUi();
  }

  private clearPrivatePack(): void {
    for (const item of this.privatePack) URL.revokeObjectURL(item.objectUrl);
    this.privatePack = [];
    this.packPlayed.clear();
    if (this.mimic?.source === "pack") {
      this.mimic = null;
      this.setMode("find");
    }
    const status = $("#packStatus", this.root);
    if (status) status.textContent = "Хувийн багц устлаа. Зургууд сервер рүү яваагүй.";
    this.updatePackUi();
  }

  private startPackPlay(): void {
    if (!this.privatePack.length) {
      this.toast("Эхлээд хувийн багц үүсгэнэ үү.");
      return;
    }
    const dialog = $("#packDialog", this.root) as HTMLDialogElement | null;
    dialog?.close();
    this.packPlayed.clear();
    this.mode = "mimic";
    document.body.classList.add("is-mimic");
    document.body.classList.remove("is-daily");
    this.updateModeTabs();
    this.startNextPackItem();
  }

  private startNextPackItem(): void {
    const item = this.privatePack.find((entry) => !this.packPlayed.has(entry.id));
    if (!item) {
      this.toast(`Хувийн багц дууслаа · ${this.privatePack.length} зураг. Багцаа устгах эсвэл дахин эхлүүлнэ үү.`);
      this.mimic = null;
      this.setMode("find");
      return;
    }
    this.packPlayed.add(item.id);
    this.clearMimicTimer();
    this.discardRecording();
    this.mimic = this.createMimic(item.template, "pack", { packItemId: item.id });
    this.applyFramingClass(item.template);
    this.setStatus(`Хувийн багц · ${this.packPlayed.size}/${this.privatePack.length}. ${item.name}`, "default");
    this.renderMimicReady();
  }

  private async openDemo(): Promise<void> {
    if (this.mode === "daily" && !this.mimic) this.setMode("find");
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
      const detector = await this.ensureDetector();
      if (!detector) return;
      const img = await this.loadImage(url);
      const canvas = document.createElement("canvas");
      const max = 960;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context үүсгэж чадсангүй.");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const raw = detector.detect(canvas, performance.now());
      const observation = extractObservation(raw, canvas.width / canvas.height, performance.now());
      this.lastObservation = observation;
      if ((this.mode === "mimic" || this.mode === "daily") && this.mimic) {
        const step = this.mimic.steps[this.mimic.stepIndex] ?? {
          target: this.mimic.target,
          panelIndex: 0,
          label: this.mimic.target.name,
        };
        const scored = scoreTemplate(step.target, observation);
        const panel = scored.panels[step.panelIndex] ?? scored.best;
        const score = panel?.score ?? 0;
        const advice = this.explanations.advice(step.target, observation, step.panelIndex);
        const snapshot = canvas.toDataURL("image/jpeg", 0.8);
        const now = performance.now();
        this.mimic.phase = "done";
        this.mimic.samples = [{ observation, score, at: now }];
        this.mimic.best = this.mimic.samples[0];
        this.mimic.bestSnapshot = snapshot;
        this.mimic.captureStartedAt = now;
        this.mimic.captureEnd = now + MIMIC.durationMs;
        this.mimic.captureSource = "image";
        this.renderMimicDone(this.mimic, {
          observation,
          score,
          advice,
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

  private imageSrc(target: Pick<MemeTemplate, "image">): string {
    const path = target.image.preview;
    return /^(blob:|data:|https?:)/.test(path) ? path : assetUrl(path);
  }

  private thumbSrc(target: Pick<MemeTemplate, "image">): string {
    const path = target.image.thumb;
    return /^(blob:|data:|https?:)/.test(path) ? path : assetUrl(path);
  }

  private loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Зургийг нээж чадсангүй."));
      img.src = url;
    });
  }

  private ensureDetector(): Promise<DetectionPort | null> {
    if (this.detector?.ready) return Promise.resolve(this.detector);
    if (this.detectorPromise) return this.detectorPromise;
    this.detectorPromise = this.loadDetector().finally(() => {
      this.detectorPromise = null;
    });
    return this.detectorPromise;
  }

  private async loadDetector(): Promise<DetectionPort | null> {
    this.modelProgress = null;
    this.setStatus("Харааны загварууд ачаалж байна…", "loading", true);
    this.renderCameraState();
    const detector = createDetectionPort();
    try {
      await detector.load(import.meta.env.BASE_URL, (p) => {
        this.modelProgress = p;
        if (p.stage !== "ready") this.setStatus(p.detail ?? "Загвар ачаалж байна…", "loading", true);
        if (this.cameraState === "loading-models") this.renderCameraState();
      });
      if (this.destroyed) {
        detector.close();
        return null;
      }
      this.detector = detector;
      if (this.cameraState === "error" && this.cameraErrorContext === "model") {
        this.cameraErrorText = null;
        this.cameraErrorContext = null;
        this.cameraState = "idle";
        this.renderCameraState();
        this.updateCameraControls();
      }
      this.setStatus("Харааны загварууд бэлэн.", "ok");
      if (detector.warnings.length) this.toast(detector.warnings[0]);
      return detector;
    } catch (e) {
      detector.close();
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
    this.cameraState = "requesting";
    this.cameraErrorText = null;
    this.cameraErrorContext = null;
    this.visionError = null;
    this.modelProgress = null;
    this.firstMatchLatency = 0;
    this.stabilizer.reset();
    this.activeResult = null;
    this.latestCandidates = [];
    this.lastObservation = null;
    this.lastRenderedResultKey = "";
    this.lastStatusText = "";
    this.inferInterval = DETECTION.intervalMs;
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
    const detector = await this.ensureDetector();
    if (token !== this.cameraToken || this.destroyed) {
      this.stopCamera("", false);
      return;
    }
    if (!detector) {
      const detail = this.cameraErrorText ?? this.visionError ?? "Загвар ачаалагдаагүй тул камер унтарлаа.";
      this.stopCamera("", false, true);
      this.setStatus(detail, "error");
      if (this.mode === "mimic" && this.mimic?.phase === "ready") this.renderMimicReady();
      return;
    }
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
    else if (this.mode === "daily" && !this.mimic) this.renderDailyView();
    else if (this.mimic?.phase === "ready") this.renderMimicReady();
    this.updateGuideToggle();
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
      if (this.stream) this.rvfcHandle = video.requestVideoFrameCallback!(tick);
    };
    this.rvfcHandle = video.requestVideoFrameCallback(tick);
  }

  private loop = (): void => {
    if (!this.stream || this.destroyed) return;
    const now = performance.now();
    const video = this.video;
    if (video && video.readyState >= 2 && !this.busy && now - this.lastInfer >= this.inferInterval) {
      this.busy = true;
      const started = performance.now();
      try {
        const frame = this.detectionFrame(video);
        if (!frame) throw new Error("video frame not ready");
        const raw = this.detector!.detect(frame, now);
        const observation = extractObservation(raw, frame.width / Math.max(1, frame.height), now);
        this.lastObservation = observation;
        this.inferFrames++;
        this.handleObservation(observation, now);
        if (!this.firstMatchLatency && this.activeResult) {
          this.firstMatchLatency = now - this.cameraStartedAt;
        }
      } catch (e) {
        console.error("inference", e);
        if (this.cameraState === "live") {
          this.setStatus("Кадр боловсруулахад алдаа гарлаа. Камерыг унтрааж дахин асаана уу.", "error");
        }
      } finally {
        const dt = performance.now() - started;
        if (dt > 210) this.inferInterval = Math.min(DETECTION.maxIntervalMs, this.inferInterval + 20);
        else if (dt < 90) this.inferInterval = Math.max(DETECTION.minIntervalMs, this.inferInterval - 10);
        this.busy = false;
      }
      this.lastInfer = now;
      if (now - this.lastStatsAt > 1000) {
        this.inferFps = this.inferFrames;
        this.inferFrames = 0;
        this.lastStatsAt = now;
        if (this.debug) this.renderDebug();
      }
    }
    this.drawOverlay();
    if (this.mimic?.phase === "capture" && now >= this.mimic.captureEnd) this.finishMimic();
    if (this.mimic && (this.mimic.phase === "countdown" || this.mimic.phase === "capture")) {
      this.updateCountdownUi(now);
    }
    this.raf = requestAnimationFrame(this.loop);
  };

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
        this.updateGuideToggle();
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
      this.updateGuideToggle();
    } else if (this.mode === "mimic" || this.mode === "daily") {
      if (this.mimic) {
        if (this.mimic.phase === "ready") this.refreshDuoControl();
        this.updateMimic(observation, now);
      }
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
    if (this.mode === "mimic" || this.mode === "daily") return;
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
      if (mode === "daily") this.renderDailyView();
      return;
    }
    if (this.stream || this.cameraState === "requesting" || this.cameraState === "loading-models") {
      this.stopCamera("Горим солигдсон тул камер унтарлаа.", false);
    }
    this.mode = mode;
    document.body.classList.toggle("is-mimic", mode === "mimic");
    document.body.classList.toggle("is-daily", mode === "daily");
    this.activeResult = null;
    this.stabilizer.reset();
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
    } else if (mode === "mimic") {
      this.setStatus("«Мемийг дуурай» горим. Эхлээд нэг мем сонгоно.", "default");
      this.prepareMimic();
    } else {
      this.clearMimicTimer();
      this.mimic = null;
      this.discardRecording();
      this.applyFramingClass(null);
      this.setStatus("Өдрийн сорил. Нэг линкээр найзуудтайгаа ижил даалгавар тоглоно.", "default");
      this.renderDailyView();
    }
    this.updateHeroStat();
  }

  private updateModeTabs(): void {
    const tabs: Array<{ mode: Mode; id: string }> = [
      { mode: "find", id: "findTab" },
      { mode: "mimic", id: "mimicTab" },
      { mode: "daily", id: "dailyTab" },
    ];
    const panel = $("#memePanel", this.root);
    for (const tab of tabs) {
      const el = $(`#${tab.id}`, this.root);
      if (!el) continue;
      const active = this.mode === tab.mode;
      el.setAttribute("aria-selected", String(active));
      el.setAttribute("tabindex", active ? "0" : "-1");
    }
    panel?.setAttribute("aria-labelledby", `${this.mode}Tab`);
  }

  private initDailyFromUrl(): void {
    if (!this.index) return;
    const params = new URLSearchParams(location.search);
    const id = params.get(DAILY_LINK_PARAM);
    const version = params.get(DAILY_VERSION_PARAM);
    if (!id && !version) return;
    this.dailyResolved = resolveChallenge(this.index, id, version);
    this.mode = "daily";
    document.body.classList.add("is-daily");
    document.body.classList.remove("is-mimic");
    this.updateModeTabs();
    this.setStatus(
      this.dailyResolved.status === "ok"
        ? this.dailyResolved.message || "Хуваалсан өдрийн сорил ачаалагдлаа."
        : this.dailyResolved.message,
      this.dailyResolved.status === "ok" ? "ok" : "error",
    );
    this.renderDailyView();
  }

  private loadTodayChallenge(): void {
    this.dailyResolved = null;
    this.daily = null;
    const params = new URLSearchParams(location.search);
    params.delete(DAILY_LINK_PARAM);
    params.delete(DAILY_VERSION_PARAM);
    const url = new URL(location.href);
    url.search = params.toString();
    history.replaceState(null, "", url.toString());
    this.renderDailyView();
  }

  private updateDailyTabLabel(): void {
    if (!this.index) return;
    const tab = $("#dailyTab", this.root);
    if (!tab) return;
    const pool = this.index.templates.filter(
      (t) => t.modes.includes("mimic") && t.panels.length > 0 && !t.categories.includes("full_body"),
    );
    const count = Math.min(3, pool.length);
    tab.textContent = count ? `Өдрийн ${count}` : "Өдрийн";
    const link = $("#dailyTab", this.root) as HTMLButtonElement | null;
    if (link) link.title = count ? `Өдрийн ${count} мем` : "Өдрийн сорилд бэлэн мем байхгүй";
  }

  private dailyState(): DailyGameState | null {
    if (!this.index) return null;
    if (this.daily) return this.daily;
    const challenge =
      this.dailyResolved?.status === "ok" && this.dailyResolved.challenge
        ? this.dailyResolved.challenge
        : todayChallenge(this.index);
    if (!challenge) return null;
    const templates = challengeTemplates(this.index, challenge);
    if (!templates.length) return null;
    return {
      challenge,
      templates,
      taskIndex: 0,
      results: [],
      fromLink: new URLSearchParams(location.search).has(DAILY_LINK_PARAM),
    };
  }

  private renderDailyView(): void {
    if (!this.index) {
      this.setStatus("Каталог ачаалагдаагүй тул өдрийн сорил нээх боломжгүй.", "error");
      return;
    }
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    document.body.classList.remove("has-result");
    document.body.classList.add("is-daily");
    const resolved = this.dailyResolved;
    if (resolved && resolved.status !== "ok") {
      const title =
        resolved.status === "stale"
          ? "Хуучин линк байна"
          : resolved.status === "empty"
            ? "Сорилд мем байхгүй"
            : "Сорилын линк буруу байна";
      visual.innerHTML = `<div class="placeholder"><span class="glyph" aria-hidden="true">⚠</span><strong>${esc(title)}</strong><span>Линкийн ID эсвэл каталогийн хувилбар тохирохгүй байна.</span></div>`;
      content.innerHTML = `
        <div class="daily-view">
          <span class="chip accent">Өдрийн сорил</span>
          <h2 class="daily-title">${esc(title)}</h2>
          <p class="reason">${esc(resolved.message)}</p>
          <div class="tips"><strong>Яагаад гарах вэ?</strong> Сорилын дараалал нь каталогийн хувилбар болон өдрөөр тодорхойлогдоно. Каталог шинэчлэгдсэн бол хуучин линк ижил даалгавар өгөхгүй.</div>
          <div class="button-row">
            <button class="primary-btn" id="dailyUseToday" type="button">Өнөөдрийн сорил эхлэх</button>
            <button class="secondary-btn" id="dailyBackFind" type="button">Үндсэн горим</button>
          </div>
        </div>
      `;
      $("#dailyUseToday", this.root)?.addEventListener("click", () => this.loadTodayChallenge());
      $("#dailyBackFind", this.root)?.addEventListener("click", () => this.setMode("find"));
      this.updateHeroStat();
      return;
    }

    if (this.daily && this.daily.results.length >= this.daily.templates.length) {
      this.renderDailySummary();
      return;
    }
    const state = this.dailyState();
    if (!state) {
      visual.innerHTML = `<div class="placeholder"><span class="glyph" aria-hidden="true">◌</span><strong>Өдрийн сорилд бэлэн мем байхгүй</strong><span>Каталогт дуурайх боломжтой мем нэмэгдээгүй байна.</span></div>`;
      content.innerHTML = `<div class="daily-view"><h2 class="daily-title">Өдрийн сорил</h2><p class="reason">Одоогоор өдрийн сорилд ашиглах мем байхгүй байна.</p><button class="secondary-btn" id="dailyBackFind" type="button">Үндсэн горим</button></div>`;
      $("#dailyBackFind", this.root)?.addEventListener("click", () => this.setMode("find"));
      return;
    }
    const challenge = state.challenge;
    const templates = state.templates;
    const count = templates.length;
    const url = challengeUrl(challenge);
    const old = resolved?.old;
    visual.innerHTML = `
      <div class="daily-visual">
        <span class="daily-number">${count}</span>
        <span class="daily-caption">мем · нэг өдөр · нэг линк</span>
        <div class="daily-mini-thumbs">${templates
          .map((t) => `<img src="${esc(this.thumbSrc(t))}" alt="" loading="lazy" />`)
          .join("")}</div>
      </div>
    `;
    content.innerHTML = `
      <div class="daily-view">
        <div class="daily-head">
          <div>
            <span class="chip accent">Өдрийн сорил · ${esc(challenge.date)}</span>
            <h2 class="daily-title">Өдрийн ${count} мем</h2>
          </div>
          <span class="daily-version">каталог ${esc(challenge.catalogVersion)}</span>
        </div>
        <p class="reason">Нэг линк нээсэн хүн ижил даалгаврыг өөрийн камераар тоглоно. Ижил өдөр, ижил каталогийн хувилбарт дараалал ижил байна. Нэг тоглолтод нэг мем давтагдахгүй.</p>
        ${old ? `<div class="tips"><strong>Хуучин өдрийн сорил:</strong> энэ линк ${esc(challenge.date)}-ны өдрийнх. Өнөөдрийн сорилыг мөн эхлүүлж болно.</div>` : ""}
        <div class="daily-task-list" aria-label="Өдрийн даалгаврын дараалал">
          ${templates
            .map(
              (t, index) =>
                `<div class="daily-task" data-daily-task="${esc(t.id)}"><span class="daily-task-num">${index + 1}</span><img src="${esc(this.thumbSrc(t))}" alt="" loading="lazy" /><span class="daily-task-name">${esc(t.name)}</span></div>`,
            )
            .join("")}
        </div>
        <div class="button-row">
          <button class="primary-btn" id="dailyStart" type="button">${old ? "Энэ сорилыг тоглох" : "Өнөөдрийн сорилыг эхлэх"}</button>
          ${old ? '<button class="secondary-btn" id="dailyTodayBtn" type="button">Өнөөдрийн сорил</button>' : ""}
          <button class="secondary-btn" id="dailyPackOpen" type="button">Миний зурагтай тоглох</button>
        </div>
        <details class="daily-share">
          <summary>Хуваалцах линк ба сорилын ID</summary>
          <div class="share-row">
            <input id="dailyLinkValue" readonly value="${esc(url)}" aria-label="Өдрийн сорилын линк" />
            <button class="secondary-btn small-btn" id="dailyCopy" type="button">Хуулах</button>
          </div>
          <p>Линкэд сорилын ID <code>${esc(challenge.id)}</code> болон каталогийн хувилбар <code>${esc(challenge.catalogVersion)}</code> байна. Видео, камер сервер рүү явахгүй.</p>
        </details>
      </div>
    `;
    $("#dailyStart", this.root)?.addEventListener("click", () => this.startDailyChallenge());
    $("#dailyTodayBtn", this.root)?.addEventListener("click", () => this.loadTodayChallenge());
    $("#dailyPackOpen", this.root)?.addEventListener("click", () => this.openPackDialog());
    $("#dailyCopy", this.root)?.addEventListener("click", () => void this.copyDailyLink());
    this.updateHeroStat();
  }

  private async copyDailyLink(): Promise<void> {
    const input = $("#dailyLinkValue", this.root) as HTMLInputElement | null;
    const value = input?.value || (this.dailyState() ? challengeUrl(this.dailyState()!.challenge) : "");
    if (!value) {
      this.toast("Хуулах линк байхгүй байна.");
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      this.toast("Сорилын линк хуулагдлаа.");
    } catch {
      input?.select();
      this.toast("Линкийг гараар хуулна уу.");
    }
  }

  private startDailyChallenge(): void {
    if (!this.index) return;
    const state = this.dailyState();
    if (!state) {
      this.setStatus("Өдрийн сорилд бэлэн мем байхгүй байна.", "error");
      return;
    }
    this.daily = { ...state, taskIndex: 0, results: [] };
    this.mode = "daily";
    this.updateModeTabs();
    this.startDailyTask(0);
  }

  private startDailyTask(index: number): void {
    const daily = this.daily;
    if (!daily) return;
    const target = daily.templates[index];
    if (!target) {
      this.renderDailySummary();
      return;
    }
    daily.taskIndex = index;
    this.clearMimicTimer();
    this.discardRecording();
    this.mimic = this.createMimic(target, "daily", { dailyIndex: index });
    this.applyFramingClass(target);
    this.setStatus(`Өдрийн сорил ${index + 1}/${daily.templates.length}. ${target.name}`, "default");
    this.renderMimicReady();
  }

  private renderDailySummary(): void {
    const daily = this.daily;
    const content = $("#resultContent", this.root);
    const visual = $("#resultVisual", this.root);
    if (!daily || !content || !visual) return;
    this.mimic = null;
    this.applyFramingClass(null);
    document.body.classList.remove("has-result");
    const total = daily.results.reduce((sum, result) => sum + result.score, 0);
    const max = daily.results.length * 100;
    const url = challengeUrl(daily.challenge);
    visual.innerHTML = `<div class="daily-summary-visual"><span class="daily-number">${daily.results.length}</span><span class="daily-caption">сорил дууслаа</span><strong>${total}/${max}</strong><span>нийт оноо</span></div>`;
    content.innerHTML = `
      <div class="daily-view">
        <span class="chip accent">Өдрийн сорил · ${esc(daily.challenge.date)}</span>
        <h2 class="daily-title">Өдрийн сорил дууслаа</h2>
        <p class="reason">${daily.results.length}/${daily.templates.length} сорил · нийт ${total}/${max} оноо. Одоо линкээ найзууд руугаа явуулбал тэд ижил даалгаврыг өөрсдийн камераар тоглоно.</p>
        <ol class="daily-result-list">
          ${daily.results
            .map(
              (result, index) =>
                `<li><span>${index + 1}</span><strong>${esc(result.name)}</strong><span class="daily-result-score">${result.duo ? `${result.duo[0]} · ${result.duo[1]}` : result.score}<small>/100</small></span></li>`,
            )
            .join("")}
        </ol>
        <div class="share-row">
          <input id="dailyLinkValue" readonly value="${esc(url)}" aria-label="Өдрийн сорилын линк" />
          <button class="secondary-btn small-btn" id="dailyCopy" type="button">Линк хуулах</button>
        </div>
        <div class="button-row">
          <button class="primary-btn" id="dailyRestart" type="button">Дахин тоглох</button>
          <button class="secondary-btn" id="dailyBackFind" type="button">Мемээ ол руу</button>
        </div>
        <p class="tips">Ижил линк, ижил каталогийн хувилбар → ижил дараалал. Хуучин каталогийн линк нээвэл яагаад тохирохгүй байгааг тайлбарлана.</p>
      </div>
    `;
    $("#dailyCopy", this.root)?.addEventListener("click", () => void this.copyDailyLink());
    $("#dailyRestart", this.root)?.addEventListener("click", () => this.startDailyChallenge());
    $("#dailyBackFind", this.root)?.addEventListener("click", () => this.setMode("find"));
    const announce = $("#resultAnnounce", this.root);
    if (announce) announce.textContent = `Өдрийн сорил дууслаа. ${daily.results.length} сорил, нийт ${total} оноо.`;
  }

  private recordDailyResult(result: DailyResult): void {
    if (!this.daily) return;
    this.daily.results = this.daily.results.filter((item) => item.templateId !== result.templateId);
    this.daily.results.push(result);
  }

  private prepareMimic(framing: MimicFraming = this.mimicFraming): void {
    if (!this.index) return;
    if (framing === "full" && this.cameraState === "live" && !this.legsVisible()) {
      this.setStatus(
        "Хөл камерт бүтнээр харагдахгүй байна. Камераас ухарч хөлөө харуулах эсвэл «Дээд бие» хүрээ сонгоно уу.",
        "error",
      );
      return;
    }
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
    this.mimic = this.createMimic(target, "catalog");
    this.applyFramingClass(target);
    this.renderMimicReady();
    this.clearOverlay();
  }

  private createMimic(
    target: MemeTemplate,
    source: MimicSource,
    options: { steps?: MimicStep[]; dailyIndex?: number; packItemId?: string } = {},
  ): MimicState {
    return {
      target,
      source,
      phase: "ready",
      countdownEnd: 0,
      captureEnd: 0,
      samples: [],
      best: null,
      bestSnapshot: null,
      best2: null,
      bestSnapshot2: null,
      steps: options.steps ?? this.stepsForTarget(target),
      stepIndex: 0,
      stepResults: [],
      duo: false,
      characterIndex: this.selectedFigure,
      dailyIndex: options.dailyIndex,
      packItemId: options.packItemId,
      lastSampleAt: 0,
      captureStartedAt: 0,
      timer: null,
      captureSource: "camera",
    };
  }

  private stepsForTarget(target: MemeTemplate): MimicStep[] {
    if (target.sequenceMode === "ordered-panels" && target.panels.length > 1) {
      return target.panels.map((panel, index) => ({
        target,
        panelIndex: index,
        label: panel.label || `Алхам ${index + 1}`,
      }));
    }
    return [{ target, panelIndex: 0, label: target.name }];
  }

  private legsVisible(): boolean {
    const signals = this.lastObservation?.signals;
    return !!signals && ((signals.legVisible ?? 0) > 0.35 || (signals.fullBody ?? 0) > 0.5);
  }

  private applyFramingClass(target: MemeTemplate | null): void {
    const full = !!target && (this.mimicFraming === "full" || target.categories.includes("full_body"));
    const gameMode = this.mode === "mimic" || this.mode === "daily";
    document.body.classList.toggle("is-full-body", gameMode && full);
    const badge = $("#framingBadge", this.root);
    if (badge) badge.hidden = !(gameMode && full);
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
    if (m.duo && !duoReadyFor(this.lastObservation)) {
      this.toast("Хоёр тоглогч хоёулаа камерт зэрэг харагдах ёстой. Дахин оролдоно уу.");
      this.setStatus("Хоёр хүн камерт зэрэг харагдах үед «Найзтайгаа дуурай» ажиллана.", "error");
      return;
    }
    this.discardRecording();
    this.lastCountdownAnnouncement = "";
    m.phase = "countdown";
    m.samples = [];
    m.best = null;
    m.bestSnapshot = null;
    m.best2 = null;
    m.bestSnapshot2 = null;
    m.captureSource = "camera";
    m.countdownEnd = performance.now() + MIMIC.countdownMs;
    m.captureEnd = 0;
    m.lastSampleAt = 0;
    this.duoObservations = null;
    this.renderMimicCapture();
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = false;
    this.setStatus(
      m.duo
        ? "Бэлэн болоорой. Хоёр тоглогч зэрэг дуурайна."
        : "Бэлэн болоорой. 3 секундын дараа 5 секунд дуурайна.",
      "default",
    );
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

  private scoreStep(step: MimicStep, observation: Observation): { score: number; panel: ScoredPanel | null } {
    const scored = scoreTemplate(step.target, observation);
    const panel = scored.panels[step.panelIndex] ?? scored.best ?? null;
    return { score: panel?.score ?? 0, panel };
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
    const step = m.steps[m.stepIndex] ?? { target: m.target, panelIndex: 0, label: m.target.name };
    if (m.duo) {
      const duo = duoPair(observation);
      const live = $("#liveScore", this.root);
      if (!duo) {
        this.duoObservations = null;
        if (live) live.textContent = "Хоёр хүн хүлээж байна";
        return;
      }
      this.duoObservations = duo;
      const first = this.scoreStep(step, duo[0]);
      const second = this.scoreStep(step, duo[1]);
      const sample: MimicSample = {
        observation: duo[0],
        score: first.score,
        at: now,
        second: { observation: duo[1], score: second.score },
      };
      m.samples.push(sample);
      const snapshot = this.captureSnapshotFor(duo[0]);
      if ((!m.best || sample.score > m.best.score) && snapshot) {
        m.best = sample;
        m.bestSnapshot = snapshot;
      }
      const snapshot2 = this.captureSnapshotFor(duo[1]);
      if ((!m.best2 || (sample.second?.score ?? 0) > m.best2.score) && snapshot2) {
        m.best2 = sample;
        m.bestSnapshot2 = snapshot2;
      }
      if (live) live.textContent = `Т1 ${Math.round(first.score)} · Т2 ${Math.round(second.score)}`;
    } else {
      this.duoObservations = null;
      const scored = this.scoreStep(step, observation);
      const sample: MimicSample = { observation, score: scored.score, at: now };
      m.samples.push(sample);
      const snapshot = this.captureSnapshotFor(observation);
      if ((!m.best || sample.score > m.best.score) && snapshot) {
        m.best = sample;
        m.bestSnapshot = snapshot;
      }
      const live = $("#liveScore", this.root);
      if (live) live.textContent = `${Math.round(scored.score)}/100`;
    }
    if (now >= m.captureEnd) this.finishMimic();
  }

  private finishMimic(): void {
    const m = this.mimic;
    if (!m || m.phase !== "capture") return;
    this.clearMimicTimer();
    this.stopRecording(true);
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = true;
    this.lastCountdownAnnouncement = "";
    this.duoObservations = null;
    if (!m.best || !m.bestSnapshot || (m.duo && (!m.best2 || !m.bestSnapshot2))) {
      this.discardRecording();
      m.phase = "ready";
      this.setStatus(
        m.duo
          ? "Хоёр тоглогчийн кадр бүрэн боловсруулагдсангүй. Хоёулаа камерт бүтнээр харагдаад дахин оролдоно уу."
          : "Кадр боловсруулагдсангүй. Камерын гэрэл, зайг шалгаад дахин оролдоно уу.",
        "error",
      );
      this.renderMimicReady();
      return;
    }
    const step = m.steps[m.stepIndex] ?? { target: m.target, panelIndex: 0, label: m.target.name };
    const advice = this.explanations.advice(step.target, m.best.observation, step.panelIndex);
    const best = { observation: m.best.observation, score: m.best.score, advice, at: m.best.at };
    m.stepResults.push({ step, best, advice, snapshot: m.bestSnapshot });
    const moreSteps = m.stepIndex < m.steps.length - 1;
    if (moreSteps) {
      m.phase = "step-done";
      this.setStatus(
        `Алхам ${m.stepIndex + 1}/${m.steps.length} бүртгэгдлээ. Дараагийн байрлалд ороорой.`,
        "ok",
      );
      this.renderMimicStepDone(m);
      return;
    }
    m.phase = "done";
    if (m.source === "daily") {
      this.recordDailyResult({
        templateId: step.target.id,
        name: step.target.name,
        score: Math.round(best.score),
        duo: m.duo ? [Math.round(m.best?.score ?? 0), Math.round(m.best2?.score ?? 0)] : undefined,
      });
    }
    this.setStatus(
      best.score >= MIMIC.passScore ? "Сайн дуурайлт! Үр дүнгээ харна уу." : "Дуурайлт болов. Сайжруулах зөвлөмжийг харна уу.",
      best.score >= MIMIC.passScore ? "ok" : "default",
    );
    this.renderMimicDone(m, best);
  }

  private captureSnapshotFor(observation: Observation | null): string | null {
    const video = this.video;
    if (!video || !video.videoWidth) return null;
    const sw = video.videoWidth;
    const sh = video.videoHeight;
    let crop = { x: 0, y: 0, w: 1, h: 1 };
    const face = observation?.faceBox;
    if (face) {
      const cx = face.x + face.w / 2;
      const cy = face.y + face.h / 2;
      const width = Math.min(1, Math.max(0.3, face.w * 2.6));
      const height = Math.min(1, Math.max(0.3, face.h * 3.4));
      crop = {
        x: Math.max(0, Math.min(1 - width, cx - width / 2)),
        y: Math.max(0, Math.min(1 - height, cy - height * 0.42)),
        w: width,
        h: height,
      };
    }
    const cropW = Math.max(1, Math.round(crop.w * sw));
    const cropH = Math.max(1, Math.round(crop.h * sh));
    const w = 420;
    const h = Math.max(1, Math.round((cropH / cropW) * w));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, Math.round(crop.x * sw), Math.round(crop.y * sh), cropW, cropH, 0, 0, w, h);
    ctx.restore();
    try {
      return canvas.toDataURL("image/jpeg", 0.8);
    } catch {
      return null;
    }
  }

  private cancelMimicCapture(message: string): void {
    const m = this.mimic;
    if (!m) return;
    this.clearMimicTimer();
    this.discardRecording();
    m.phase = "ready";
    m.samples = [];
    m.best = null;
    m.bestSnapshot = null;
    m.best2 = null;
    m.bestSnapshot2 = null;
    this.duoObservations = null;
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = true;
    this.lastCountdownAnnouncement = "";
    this.setStatus(message, "default");
    this.renderMimicReady();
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

  private renderMimicReady(): void {
    const m = this.mimic;
    if (!m || !this.index) return;
    document.body.classList.add("has-result");
    const step = m.steps[m.stepIndex] ?? { target: m.target, panelIndex: 0, label: m.target.name };
    const t = step.target;
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    const full = this.mimicFraming === "full" || t.categories.includes("full_body");
    const cameraBusy = this.cameraState === "requesting" || this.cameraState === "loading-models";
    const startLabel = this.mimicStartLabel();
    const panel = t.panels[step.panelIndex] ?? t.panels[0];
    const duoSupported = !full && m.steps.length === 1;
    const duoAvailable = this.duoAvailable();
    if (!m.duo) this.duoObservations = null;
    const sequenceAvailable = m.steps.length === 1 && !full && this.hasSecondCompatibleTarget(t);
    const daily = this.daily;
    const sourceChip =
      m.source === "daily" && daily
        ? `Өдрийн сорил ${daily.taskIndex + 1}/${daily.templates.length}`
        : m.source === "pack"
          ? `Хувийн багц · ${this.packPlayed.size}/${this.privatePack.length}`
          : m.steps.length > 1
            ? `${m.steps.length} алхамт сорил`
            : "";
    visual.innerHTML = `
      <figure class="result-figure" data-template-id="${esc(t.id)}">
        <img src="${esc(this.imageSrc(t))}" alt="${esc(t.name)} мем" />
        <span class="panel-box is-active ${panel.box[0] <= 0.001 && panel.box[1] <= 0.001 && panel.box[2] >= 0.999 && panel.box[3] >= 0.999 ? "is-full" : ""}" style="left:${panel.box[0] * 100}%;top:${panel.box[1] * 100}%;width:${panel.box[2] * 100}%;height:${panel.box[3] * 100}%"><span class="panel-tag">${full ? "Бүтэн кадр" : "Энэ хэсгийг дуурай"}</span></span>
      </figure>
    `;
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title">${esc(t.name)}</h2><p class="result-aliases">${esc(t.aliases.slice(0, 2).join(" · ") || t.tags.slice(0, 2).join(" · "))}</p></div>
        <div class="score-box"><div class="score-value">${esc(CATEGORY_LABELS[t.categories[0]] ?? "мем")}</div><span class="score-label">${t.panels.length > 1 ? `${t.panels.length} хэсэгтэй` : "нэг байрлал"}</span></div>
      </div>
      ${sourceChip ? `<div class="chip-row"><span class="chip accent">${esc(sourceChip)}</span>${m.source === "pack" ? '<span class="chip">Нийтийн каталогт орохгүй</span>' : ""}</div>` : ""}
      ${this.stepProgressMarkup(m)}
      <div class="mimic-instruction">${m.steps.length > 1 ? `Одоо <strong>${m.stepIndex + 1}-р алхам</strong>: ${esc(step.label)}. ` : ""}${this.cameraState === "live" ? "Камер бэлэн. Бэлэн болмогц «Бэлэн — 5 секунд» товчийг дар." : "Эхлээд камер асаа. Камер бэлэн болсны дараа «Бэлэн — 5 секунд» товчийг дар."} 3 секунд бэлтгэл, дараа нь 5 секунд дуурайлт.</div>
      <div class="ordered-steps" id="mimicSteps" hidden></div>
      <p class="reason">${esc(this.mimicInstruction(t, step.panelIndex))}</p>
      ${full ? `<div class="full-body-note"><strong>Бүтэн биеийн хүрээ:</strong> камераас 2–3 алхам ухарч, толгой болон хөл хоёулаа кадрт багтах ёстой.</div>` : ""}
      <div class="frame-row" role="group" aria-label="Камерын хүрээ сонгох">
        <span>Камерын хүрээ:</span>
        <button class="chip ${this.mimicFraming === "head" ? "accent" : ""}" id="frameHead" type="button" aria-pressed="${this.mimicFraming === "head"}">Нүүр / гар-нүүр</button>
        <button class="chip ${this.mimicFraming === "upper" ? "accent" : ""}" id="frameUpper" type="button" aria-pressed="${this.mimicFraming === "upper"}">Дээд бие</button>
        <button class="chip ${this.mimicFraming === "full" ? "accent" : ""}" id="frameFull" type="button" aria-pressed="${this.mimicFraming === "full"}" ${this.cameraState === "live" && !this.legsVisible() ? 'title="Хөл камерт харагдахгүй байна"' : ""}>Бүтэн бие</button>
      </div>
      <div class="mode-actions">
        <button class="chip-action ${m.duo ? "accent" : ""}" id="duoBtn" type="button" aria-pressed="${m.duo}" ${!duoSupported || (!duoAvailable && !m.duo) ? "disabled" : ""}>${m.duo ? "Хоёр тоглогчтой" : "Найзтайгаа дуурай"}</button>
        <button class="chip-action" id="mimicSequence" type="button" ${!sequenceAvailable ? "disabled" : ""}>2 алхамт сорил</button>
        <span class="mode-hint" id="duoNote">${this.duoNote(duoSupported, duoAvailable, m.duo)}</span>
      </div>
      <div class="button-row">
        <button class="primary-btn" id="mimicStart" type="button" ${cameraBusy ? "disabled" : ""}>${startLabel}</button>
        <button class="secondary-btn" id="mimicNext" type="button">${m.source === "daily" ? "Өдрийн сорил руу" : m.source === "pack" ? "Дараагийн хувийн зураг" : "Өөр мем"}</button>
        <button class="secondary-btn" id="mimicDemo" type="button">Жишээ зургаар турших</button>
      </div>
      <div class="chip-row"><span class="chip accent">Төстэй байдлын оноо гарна</span><span class="chip">5 секунд</span><span class="chip">Зөвхөн таны төхөөрөмж дээр</span>${m.duo ? '<span class="chip">Т1 / Т2 тусдаа оноо</span>' : ""}</div>
      <div class="tips"><strong>Зөвлөмж:</strong> Гэрэл нүүр рүүгээ тусч, камер тогтвортой байх нь сайнаар нөлөөлнө. «Лавлах хүрээ» асаалттай бол мөр, бугуйн байрлалыг нимгэн шугамаар харуулна.</div>
    `;
    $("#mimicStart", this.root)?.addEventListener("click", async () => {
      if (this.cameraState !== "live") {
        // Start the camera and return to the ready screen. This gives the
        // player time to enable two-person mode or the reference frame before
        // the five-second capture starts.
        await this.startCamera();
        return;
      }
      this.startMimicCapture();
    });
    $("#mimicNext", this.root)?.addEventListener("click", () => {
      if (m.source === "daily") {
        this.mimic = null;
        this.renderDailyView();
      } else if (m.source === "pack") {
        this.startNextPackItem();
      } else {
        this.prepareMimic();
      }
    });
    $("#mimicDemo", this.root)?.addEventListener("click", () => void this.openDemo());
    $("#frameHead", this.root)?.addEventListener("click", () => this.prepareMimic("head"));
    $("#frameUpper", this.root)?.addEventListener("click", () => this.prepareMimic("upper"));
    $("#frameFull", this.root)?.addEventListener("click", () => this.prepareMimic("full"));
    $("#duoBtn", this.root)?.addEventListener("click", () => this.toggleDuo());
    $("#mimicSequence", this.root)?.addEventListener("click", () => this.startTwoStepChallenge());
    const personCount = (t as MemeTemplate & { personCount?: number }).personCount ?? 0;
    if (personCount > 1 || (this.guideCache.get(t.id)?.figures.length ?? 0) > 1) {
      void this.ensureReferenceGuide(t).then(() => this.decorateResultFigure(t, step.panelIndex));
    }
    this.renderOrderedStepProgress();
    this.updateGuideToggle();
    this.updateHeroStat();
  }

  private stepProgressMarkup(m: MimicState): string {
    if (m.steps.length < 2) return "";
    return `<div class="step-progress" aria-label="Алхмын явц">${m.steps
      .map((step, index) => {
        const state = index < m.stepIndex ? "is-done" : index === m.stepIndex ? "is-current" : "";
        return `<span class="step-chip ${state}"><b>${index + 1}</b><span>${esc(step.label)}</span>${index < m.stepIndex ? '<i aria-hidden="true">✓</i>' : ""}</span>`;
      })
      .join("")}</div>`;
  }

  private duoNote(supported: boolean, available: boolean, active: boolean): string {
    if (!supported) return "Бүтэн бие эсвэл олон алхамт сорилд хоёр тоглогчийн горим хаалттай.";
    if (active && available) return "Хоёр тоглогч зэрэг дуурайна. Оноо тус тусад нь гарна.";
    if (active) return "Хоёр тоглогч хоёулаа камерт харагдах ёстой.";
    if (!this.detector?.supportsDuo) return "Энэ детектор хоёр хүн ялгах боломжгүй.";
    if (this.cameraState !== "live") return "Камер асаагаад хоёр хүн зэрэг харагдуулбал нээгдэнэ.";
    if (!available) return "Одоо нэг хүн харагдаж байна. Хоёр хүн камерт зэрэг зогсоорой.";
    return "Хоёр хүн илэрлээ. Товшоод хамт дуурайна.";
  }

  private duoAvailable(): boolean {
    return !!this.detector?.supportsDuo && this.cameraState === "live" && duoReadyFor(this.lastObservation);
  }

  private refreshDuoControl(): void {
    const m = this.mimic;
    if (!m || m.phase !== "ready") return;
    const button = $("#duoBtn", this.root) as HTMLButtonElement | null;
    const note = $("#duoNote", this.root);
    if (!button || !note) return;
    const full = this.mimicFraming === "full" || m.target.categories.includes("full_body");
    const supported = !full && m.steps.length === 1;
    const available = this.duoAvailable();
    button.disabled = !supported || (!available && !m.duo);
    button.setAttribute("aria-pressed", String(m.duo));
    button.textContent = m.duo ? "Хоёр тоглогчтой" : "Найзтайгаа дуурай";
    button.classList.toggle("accent", m.duo);
    note.textContent = this.duoNote(supported, available, m.duo);
    if (m.duo && this.lastObservation) this.duoObservations = duoPair(this.lastObservation);
  }

  private toggleDuo(): void {
    const m = this.mimic;
    if (!m) return;
    if (m.duo) {
      m.duo = false;
      this.duoObservations = null;
      this.renderMimicReady();
      return;
    }
    if (!this.duoAvailable()) {
      this.toast("Хоёр хүн камерт зэрэг харагдах ёстой.");
      return;
    }
    m.duo = true;
    m.steps = [m.steps[m.stepIndex] ?? this.stepsForTarget(m.target)[0]];
    m.stepIndex = 0;
    m.characterIndex = 0;
    this.duoObservations = this.lastObservation ? duoPair(this.lastObservation) : null;
    this.renderMimicReady();
    this.toast("Хоёр тоглогчийн горим. Т1, Т2 тусдаа оноотой.");
  }

  private hasSecondCompatibleTarget(t: MemeTemplate): boolean {
    if (!this.index) return false;
    const full = t.categories.includes("full_body");
    return this.index.templates.some(
      (other) =>
        other.id !== t.id &&
        other.modes.includes("mimic") &&
        other.panels.length > 0 &&
        (full || !other.categories.includes("full_body")),
    );
  }

  private startTwoStepChallenge(): void {
    const m = this.mimic;
    if (!m || !this.index) return;
    const first = m.steps[m.stepIndex] ?? this.stepsForTarget(m.target)[0];
    const pool = this.index.templates
      .filter(
        (t) =>
          t.id !== first.target.id &&
          t.modes.includes("mimic") &&
          t.panels.length > 0 &&
          (first.target.categories.includes("full_body") || !t.categories.includes("full_body")),
      )
      .sort((a, b) => a.id.localeCompare(b.id));
    const secondTarget = pool[Math.floor(Math.random() * pool.length)];
    if (!secondTarget) {
      this.toast("Хоёр алхамт сорилд өөр мем байхгүй байна.");
      return;
    }
    m.steps = [
      { ...first, label: first.label || first.target.name },
      { target: secondTarget, panelIndex: 0, label: secondTarget.name },
    ];
    m.stepIndex = 0;
    m.stepResults = [];
    m.phase = "ready";
    m.duo = false;
    m.source = "sequence";
    this.setStatus("2 алхамт сорил: эхлээд 1-р байрлал, дараа нь 2-р байрлал.", "default");
    this.renderMimicReady();
  }

  private mimicInstruction(t: MemeTemplate, panelIndex = 0): string {
    const required = t.panels[panelIndex]?.features.required ?? [];
    if (required.length) {
      const phrases = required.slice(0, 3).map((k) => SIGNALS[k]?.label ?? k);
      return `Гол дохио: ${phrases.join(", ")}.`;
    }
    return t.notes || "Мемийн байрлалыг аль болох ойр дуурайна уу.";
  }

  private renderMimicCapture(): void {
    const m = this.mimic;
    if (!m) return;
    const content = $("#resultContent", this.root);
    if (!content) return;
    const step = m.steps[m.stepIndex] ?? { target: m.target, panelIndex: 0, label: m.target.name };
    const full = document.body.classList.contains("is-full-body");
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title">${esc(step.target.name)}</h2><p class="result-aliases">${full ? "Бүтэн бие · толгой, хөл кадрт" : m.duo ? "Хоёр тоглогч · Т1 / Т2" : "Одоо дуурай"}${m.steps.length > 1 ? ` · ${m.stepIndex + 1}/${m.steps.length}` : ""}</p></div>
        <div class="score-box"><div class="score-value" id="liveScore" aria-hidden="true">—<small>/100</small></div><span class="score-label">төстэй байдлын оноо</span></div>
      </div>
      ${this.stepProgressMarkup(m)}
      <div class="mimic-instruction">${m.duo ? "Хоёр тоглогч зэрэг байрлалд орж 5 секунд бариарай. Т1, Т2 тусдаа оноотой." : "Камерынхаа өмнө мемитэй ижил байрлалд ороод 5 секунд бариарай. Кадраас гарвал тооцохгүй."}</div>
      <div class="ordered-steps" id="mimicSteps" hidden></div>
      <div class="capture-progress" id="captureProgress" role="progressbar" aria-label="Дуурайлтын явц" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" hidden><span id="captureProgressFill"></span></div>
      <div class="button-row">
        <button class="secondary-btn small-btn" id="mimicCancel" type="button">Цуцлах (Esc)</button>
      </div>
      <div class="tips"><strong>Агшин бүр:</strong> хамгийн сайн кадрыг л хадгална. Оноо тасралтгүй шинэчлэгдэх боловч дэлгэц уншигч зөвхөн эцсийн дүнг зарлана. Видео сервер рүү явахгүй.</div>
    `;
    $("#mimicCancel", this.root)?.addEventListener("click", () => this.cancelMimicCapture("Дуурайлт цуцлагдлаа."));
    const countdown = $("#countdown", this.root);
    if (countdown) countdown.hidden = false;
    this.renderOrderedStepProgress();
  }

  private renderMimicStepDone(m: MimicState): void {
    const result = m.stepResults[m.stepResults.length - 1];
    if (!result) return;
    const step = result.step;
    const content = $("#resultContent", this.root);
    const visual = $("#resultVisual", this.root);
    if (!content || !visual) return;
    document.body.classList.add("has-result");
    const panel = step.target.panels[step.panelIndex] ?? step.target.panels[0];
    visual.innerHTML = `
      <figure class="result-figure" data-template-id="${esc(step.target.id)}">
        <img src="${esc(this.imageSrc(step.target))}" alt="${esc(step.target.name)} мем" />
        <span class="panel-box is-active ${panel.box[2] >= 0.999 && panel.box[3] >= 0.999 ? "is-full" : ""}" style="left:${panel.box[0] * 100}%;top:${panel.box[1] * 100}%;width:${panel.box[2] * 100}%;height:${panel.box[3] * 100}%"><span class="panel-tag">Алхам ${m.stepIndex + 1}</span></span>
      </figure>
    `;
    const score = Math.round(result.best?.score ?? 0);
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title" tabindex="-1">Алхам ${m.stepIndex + 1}/${m.steps.length} дууслаа</h2><p class="result-aliases">${esc(step.label)}</p></div>
        <div class="score-box"><div class="score-value">${score}<small>/100</small></div><span class="score-label">энэ алхмын оноо</span></div>
      </div>
      ${this.stepProgressMarkup(m)}
      <div class="mimic-result">
        <figure class="snapshot"><img src="${esc(result.snapshot ?? this.thumbSrc(step.target))}" alt="Алхмын хамгийн сайн агшин" /><figcaption>Таны агшин</figcaption></figure>
        <figure class="snapshot"><img src="${esc(this.imageSrc(step.target))}" alt="${esc(step.target.name)}" /><figcaption>Зорилтот мем</figcaption></figure>
      </div>
      <div class="advice-card"><strong>Дараагийн нэг хөдөлгөөн:</strong> ${esc(result.advice)}</div>
      <div class="button-row">
        <button class="primary-btn" id="mimicStepNext" type="button">Дараагийн алхам</button>
        <button class="secondary-btn" id="mimicStepRetry" type="button">Дахин энэ алхам</button>
        <button class="secondary-btn" id="mimicStepCancel" type="button">Болих</button>
      </div>
    `;
    $("#mimicStepNext", this.root)?.addEventListener("click", () => {
      if (!this.mimic) return;
      this.mimic.stepIndex = Math.min(this.mimic.steps.length - 1, this.mimic.stepIndex + 1);
      this.mimic.phase = "ready";
      this.mimic.samples = [];
      this.mimic.best = null;
      this.mimic.bestSnapshot = null;
      this.mimic.best2 = null;
      this.mimic.bestSnapshot2 = null;
      this.renderMimicReady();
    });
    $("#mimicStepRetry", this.root)?.addEventListener("click", () => {
      if (!this.mimic) return;
      this.mimic.stepResults.pop();
      this.mimic.phase = "ready";
      this.mimic.samples = [];
      this.mimic.best = null;
      this.mimic.bestSnapshot = null;
      this.renderMimicReady();
    });
    $("#mimicStepCancel", this.root)?.addEventListener("click", () => {
      this.mimic = null;
      this.prepareMimic();
    });
    this.renderOrderedStepProgress();
    const announce = $("#resultAnnounce", this.root);
    if (announce) announce.textContent = `Алхам ${m.stepIndex + 1} дууслаа. Оноо ${score} зуугаас. ${result.advice}`;
  }

  private renderMimicDone(m: MimicState, best: { observation: Observation; score: number; advice: string } | null): void {
    const step = m.steps[m.stepIndex] ?? { target: m.target, panelIndex: 0, label: m.target.name };
    const t = step.target;
    const content = $("#resultContent", this.root);
    const visual = $("#resultVisual", this.root);
    if (!content || !visual) return;
    document.body.classList.add("has-result");
    const panel = t.panels[step.panelIndex] ?? t.panels[0];
    visual.innerHTML = `
      <figure class="result-figure" data-template-id="${esc(t.id)}">
        <img src="${esc(this.imageSrc(t))}" alt="${esc(t.name)} мем" />
        <span class="panel-box is-active ${panel.box[2] >= 0.999 && panel.box[3] >= 0.999 ? "is-full" : ""}" style="left:${panel.box[0] * 100}%;top:${panel.box[1] * 100}%;width:${panel.box[2] * 100}%;height:${panel.box[3] * 100}%"><span class="panel-tag">${m.steps.length > 1 ? `Алхам ${m.stepIndex + 1}` : "Зорилтот мем"}</span></span>
      </figure>
    `;
    const score = best ? Math.round(best.score) : 0;
    const score2 = m.duo ? Math.round(m.best2?.score ?? 0) : null;
    const at = m.best && m.captureStartedAt ? Math.max(0, Math.min(MIMIC.durationMs / 1000, (m.best.at - m.captureStartedAt) / 1000)) : 0;
    const sourceLabel =
      m.source === "daily" && this.daily
        ? `Өдрийн сорил ${this.daily.taskIndex + 1}/${this.daily.templates.length}`
        : m.source === "pack"
          ? `Хувийн багц · нийтэд орохгүй`
          : m.steps.length > 1
            ? `${m.steps.length} алхамт сорил`
            : "";
    const signals = this.matchedSignalLabels(t, best?.observation ?? m.best?.observation ?? null, step.panelIndex);
    const summary =
      score >= MIMIC.passScore
        ? "Сайн дуурайлт! Хамгийн сайн агшин, зорилтот мем, таарсан шинжийг доор харна уу."
        : "Дуурайлт болов. Хамгийн ойр кадр ба нэг засах хөдөлгөөнийг доор харна уу.";
    const snapshots = m.duo
      ? `<div class="mimic-result trio">
          <figure class="snapshot"><img src="${esc(m.bestSnapshot ?? this.thumbSrc(t))}" alt="Тоглогч 1-ийн хамгийн сайн агшин" /><figcaption>Тоглогч 1 · ${score}</figcaption></figure>
          <figure class="snapshot"><img src="${esc(m.bestSnapshot2 ?? this.thumbSrc(t))}" alt="Тоглогч 2-ийн хамгийн сайн агшин" /><figcaption>Тоглогч 2 · ${score2}</figcaption></figure>
          <figure class="snapshot"><img src="${esc(this.imageSrc(t))}" alt="${esc(t.name)}" /><figcaption>Зорилтот мем</figcaption></figure>
        </div>`
      : `<div class="mimic-result">
          <figure class="snapshot"><img src="${esc(m.bestSnapshot ?? this.thumbSrc(t))}" alt="Таны хамгийн сайн агшин" /><figcaption>Таны агшин</figcaption></figure>
          <figure class="snapshot"><img src="${esc(this.imageSrc(t))}" alt="${esc(t.name)}" /><figcaption>Зорилтот мем</figcaption></figure>
        </div>`;
    const stepList =
      m.stepResults.length > 1
        ? `<ol class="step-result-list">${m.stepResults
            .map(
              (result, index) =>
                `<li><span>${index + 1}</span><strong>${esc(result.step.label)}</strong><span>${Math.round(result.best?.score ?? 0)}/100</span></li>`,
            )
            .join("")}</ol>`
        : "";
    const nextLabel =
      m.source === "daily"
        ? this.daily && this.daily.taskIndex + 1 < this.daily.templates.length
          ? `Дараагийн сорил (${this.daily.taskIndex + 2}/${this.daily.templates.length})`
          : "Өдрийн дүн"
        : m.source === "pack"
          ? "Дараагийн хувийн зураг"
          : m.steps.length > 1
            ? "Дараагийн мем"
            : "Дараагийн мем";
    content.innerHTML = `
      <div class="result-meta">
        <div><h2 class="result-title" tabindex="-1">${esc(t.name)}</h2><p class="result-aliases">${sourceLabel ? `${esc(sourceLabel)} · ` : ""}Хамгийн сайн агшин${m.captureSource === "camera" && m.best ? ` · ${at.toFixed(1)} сек` : ""}${m.captureSource === "image" ? " · жишээ зураг" : ""}</p></div>
        <div class="score-box" aria-label="Төстэй байдлын оноо ${score} зуугаас"><div class="score-value">${m.duo ? `Т1 ${score}` : score}<small>/100</small></div><span class="score-label">${m.duo ? `Т2 ${score2}/100` : "төстэй байдлын оноо"}</span></div>
      </div>
      ${this.stepProgressMarkup(m)}
      ${snapshots}
      <p class="reason">${esc(summary)}</p>
      ${signals.length ? `<div class="chip-row signals"><span class="chip accent">Таарсан шинж</span>${signals.map((label) => `<span class="chip">${esc(label)}</span>`).join("")}</div>` : ""}
      <div class="advice-card"><strong>Дараагийн нэг хөдөлгөөн:</strong> ${esc(best?.advice ?? "Гэрэлтэй газарт, камер тогтвортой байлгаарай.")}</div>
      ${stepList}
      <div class="ordered-steps" id="mimicSteps" hidden></div>
      <div class="button-row">
        <button class="primary-btn" id="mimicRetry" type="button">Дахин оролдох</button>
        <button class="secondary-btn" id="mimicNext" type="button">${esc(nextLabel)}</button>
        <button class="secondary-btn" id="mimicExport" type="button">PNG татах</button>
        <button class="secondary-btn" id="mimicAttr" type="button">Эх сурвалж</button>
      </div>
      ${this.exportPanelMarkup(t, m)}
      <div class="tips"><strong>Экспорт:</strong> PNG үргэлж ажиллана. WebM нь дэмжигдсэн кодлогчтой үед, GIF нь жинхэнэ олон кадртайгаар үүснэ. Бүгд зөвхөн таны товчны дараа, төхөөрөмж дээр үүснэ.</div>
    `;
    $("#mimicRetry", this.root)?.addEventListener("click", () => {
      this.discardRecording();
      m.phase = "ready";
      m.samples = [];
      m.best = null;
      m.bestSnapshot = null;
      m.best2 = null;
      m.bestSnapshot2 = null;
      if (m.source === "daily" && this.daily) {
        this.daily.results = this.daily.results.filter((result) => result.templateId !== t.id);
      }
      if (m.steps.length > 1) {
        m.stepIndex = 0;
        m.stepResults = [];
      } else {
        m.stepResults = [];
      }
      this.renderMimicReady();
    });
    $("#mimicNext", this.root)?.addEventListener("click", () => {
      if (m.source === "daily" && this.daily) {
        if (this.daily.taskIndex + 1 < this.daily.templates.length) {
          this.startDailyTask(this.daily.taskIndex + 1);
        } else {
          this.renderDailySummary();
        }
        return;
      }
      if (m.source === "pack") {
        this.startNextPackItem();
        return;
      }
      this.prepareMimic();
    });
    $("#mimicExport", this.root)?.addEventListener("click", () => void this.exportShort("png"));
    $("#mimicAttr", this.root)?.addEventListener("click", () => this.openAttribution(t));
    this.bindExportPanel(t, m);
    this.updateGuideToggle();
    this.renderOrderedStepProgress();
    const announce = $("#resultAnnounce", this.root);
    if (announce) {
      announce.textContent = `${t.name}. ${m.duo ? `Тоглогч 1 ${score}, тоглогч 2 ${score2} зуугаас.` : `Төстэй байдлын оноо ${score} зуугаас.`} ${best?.advice ?? ""}`;
    }
    const title = content.querySelector<HTMLElement>(".result-title");
    setTimeout(() => title?.focus({ preventScroll: true }), 0);
  }

  private matchedSignalLabels(t: MemeTemplate, observation: Observation | null, panelIndex: number): string[] {
    if (!observation) return [];
    const scored = scoreTemplate(t, observation);
    const panel = scored.panels[panelIndex] ?? scored.best;
    if (!panel) return [];
    return panel.topSignals
      .filter((signal) => signal.similarity >= 0.55)
      .slice(0, 3)
      .map((signal) => SIGNALS[signal.key]?.label ?? signal.key);
  }

  private attributionRequired(t: MemeTemplate): boolean {
    if (t.rightsBasis === "own-work-permission" && t.image.sha256 === "private-session") return true;
    return /CC[ -]BY/i.test(t.attribution.license);
  }

  private exportPrefsFor(t: MemeTemplate): ExportPrefs {
    const existing = this.exportPrefs.get(t.id);
    if (existing) return existing;
    const prefs: ExportPrefs = {
      format: defaultExportFormat(),
      showScore: true,
      showAttribution: this.attributionRequired(t),
    };
    this.exportPrefs.set(t.id, prefs);
    return prefs;
  }

  private exportPanelMarkup(t: MemeTemplate, m: MimicState): string {
    const prefs = this.exportPrefsFor(t);
    const mime = webmMime();
    const required = this.attributionRequired(t);
    const formatButton = (format: ExportFormat, label: string, disabled = false) =>
      `<button type="button" role="radio" class="export-format ${prefs.format === format ? "is-selected" : ""}" data-export-format="${format}" aria-checked="${prefs.format === format}" ${disabled ? "disabled" : ""}>${label}</button>`;
    return `
      <div class="export-panel" id="exportPanel" data-export-owner="${esc(t.id)}">
        <div class="export-head"><strong>Богино давталт</strong><span>2.4 сек · камер + мем зэрэгцээ</span></div>
        <div class="export-formats" role="radiogroup" aria-label="Экспортын формат">
          ${formatButton("webm", "WebM", !mime)}
          ${formatButton("gif", "GIF")}
          ${formatButton("png", "PNG")}
        </div>
        <div class="export-toggles">
          <label><input type="checkbox" id="exportScore" ${prefs.showScore ? "checked" : ""} /> Оноо харуулах</label>
          <label><input type="checkbox" id="exportAttr" ${prefs.showAttribution || required ? "checked" : ""} ${required ? "disabled" : ""} /> Attribution${required ? " (лицензээр заавал)" : ""}</label>
        </div>
        <div class="export-actions">
          <button class="primary-btn small-btn" id="exportGo" type="button">${prefs.format === "png" ? "PNG татах" : prefs.format === "gif" ? "GIF үүсгэх" : "WebM үүсгэх"}</button>
          <span id="exportStatus" role="status" aria-live="polite"></span>
        </div>
        <p class="export-credit" id="exportAttribution">${esc(t.name)} · ${esc(t.attribution.author)} · ${esc(t.attribution.license)}${t.attribution.sourceUrl ? ` · ${esc(t.attribution.sourceUrl)}` : ""}</p>
        <p class="export-note">${mime ? "WebM кодлогч илэрлээ." : "Энэ браузер WebM дэмжихгүй — GIF эсвэл PNG сонгоно уу."} GIF жинхэнэ олон кадртай (10 fps). PNG нэг кадр.</p>
      </div>
    `;
  }

  private bindExportPanel(t: MemeTemplate, m: MimicState): void {
    const prefs = this.exportPrefsFor(t);
    const panel = $("#exportPanel", this.root);
    if (!panel) return;
    const updateButton = () => {
      const go = $("#exportGo", this.root);
      if (!go) return;
      go.textContent = prefs.format === "png" ? "PNG татах" : prefs.format === "gif" ? "GIF үүсгэх" : "WebM үүсгэх";
      for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-export-format]")) {
        const selected = button.dataset.exportFormat === prefs.format;
        button.classList.toggle("is-selected", selected);
        button.setAttribute("aria-checked", String(selected));
      }
    };
    for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-export-format]")) {
      button.addEventListener("click", () => {
        const format = button.dataset.exportFormat as ExportFormat | undefined;
        if (!format) return;
        prefs.format = format;
        updateButton();
      });
    }
    $("#exportScore", this.root)?.addEventListener("change", (event) => {
      prefs.showScore = (event.target as HTMLInputElement).checked;
    });
    $("#exportAttr", this.root)?.addEventListener("change", (event) => {
      prefs.showAttribution = (event.target as HTMLInputElement).checked || this.attributionRequired(t);
    });
    $("#exportGo", this.root)?.addEventListener("click", () => void this.exportShort(prefs.format));
    updateButton();
    void m;
  }

  private async exportShort(format: ExportFormat): Promise<void> {
    const m = this.mimic;
    if (!m || !m.bestSnapshot) {
      this.toast("Экспортлох агшин байхгүй байна.");
      return;
    }
    if (this.exportBusy) {
      this.toast("Экспорт үүсэж байна. Түр хүлээнэ үү.");
      return;
    }
    const step = m.steps[m.stepIndex] ?? { target: m.target, panelIndex: 0, label: m.target.name };
    const t = step.target;
    const prefs = this.exportPrefsFor(t);
    prefs.format = format;
    const required = this.attributionRequired(t);
    const panel = $("#exportPanel", this.root);
    if (panel) {
      for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-export-format]")) {
        const selected = button.dataset.exportFormat === format;
        button.classList.toggle("is-selected", selected);
        button.setAttribute("aria-checked", String(selected));
      }
    }
    this.exportBusy = true;
    const status = $("#exportStatus", this.root);
    const go = $("#exportGo", this.root) as HTMLButtonElement | null;
    if (go) {
      go.disabled = true;
      go.textContent = format === "png" ? "PNG татах" : format === "gif" ? "GIF үүсгэх" : "WebM үүсгэх";
    }
    if (status) status.textContent = format === "png" ? "PNG үүсгэж байна…" : format === "gif" ? "GIF кадр авч байна…" : "WebM бичиж байна…";
    try {
      const result = await buildShortLoop({
        format,
        userSnapshot: m.bestSnapshot,
        targetImageUrl: this.imageSrc(t),
        targetName: t.name,
        targetAuthor: t.attribution.author,
        targetLicense: t.attribution.license,
        targetSource: t.attribution.sourceUrl,
        score: Math.round(m.best?.score ?? 0),
        showScore: prefs.showScore,
        showAttribution: prefs.showAttribution || required,
        // Export the captured best moment, never whoever happens to be in
        // front of the camera after the result appears.
        liveVideo: null,
        onProgress: (fraction, label) => {
          if (status) status.textContent = `${label} ${Math.round(fraction * 100)}%`;
        },
      });
      this.lastExportResult = result;
      this.downloadBlob(result.blob, exportFileName(t.id, result.extension));
      const detail = `${result.extension.toUpperCase()} татагдлаа · ${formatBytes(result.blob.size)} · ${result.durationMs ? `${(result.durationMs / 1000).toFixed(1)} сек` : "нэг кадр"}`;
      if (status) status.textContent = detail;
      this.toast(detail);
    } catch (e) {
      console.error(e);
      const message = (e as Error).message || "Экспорт үүсгэхэд алдаа гарлаа.";
      if (status) status.textContent = message;
      this.toast(message);
    } finally {
      this.exportBusy = false;
      if (go) go.disabled = false;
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

  private showResult(result: SearchResult, statusReason: string): void {
    document.body.classList.add("has-result");
    this.lastNoMatchKey = "";
    const t = result.template;
    const visual = $("#resultVisual", this.root);
    const content = $("#resultContent", this.root);
    if (!visual || !content) return;
    const panel = t.panels[result.panelIndex] ?? t.panels[0];
    const panelBoxes = t.panels
      .map((p, index) => {
        const active = index === result.panelIndex;
        const full = p.box[0] <= 0.001 && p.box[1] <= 0.001 && p.box[2] >= 0.999 && p.box[3] >= 0.999;
        return `<span class="panel-box ${active ? "is-active" : ""} ${full ? "is-full" : ""}" style="left:${p.box[0] * 100}%;top:${p.box[1] * 100}%;width:${p.box[2] * 100}%;height:${p.box[3] * 100}%"><span class="panel-tag">${active ? (full ? "Бүтэн кадр" : "Одоо энэ хэсэг") : `Хэсэг ${index + 1}`}</span></span>`;
      })
      .join("");
    visual.innerHTML = `
      <figure class="result-figure" data-template-id="${esc(t.id)}">
        <img src="${esc(this.imageSrc(t))}" alt="${esc(t.name)} мем" />
        ${panelBoxes}
        <span class="sr-only">Таарсан хэсэг: ${esc(panel.label)}.</span>
      </figure>
    `;
    const topCandidates = (this.latestCandidates.length ? this.latestCandidates : [result]).slice(0, 3);
    const matchCards = topCandidates
      .map((candidate, index) => {
        const current = candidate.template.id === t.id;
        return `<button class="match-card ${current ? "is-current" : ""}" type="button" role="listitem" data-match-id="${esc(candidate.template.id)}" data-match-panel="${candidate.panelIndex}" aria-label="${esc(candidate.template.name)}, ${candidate.score} зуугаас, энийг дуурайх">
          <span class="match-rank">${index + 1}</span>
          <img src="${esc(this.thumbSrc(candidate.template))}" alt="" loading="lazy" />
          <span class="match-copy"><strong>${esc(candidate.template.name)}</strong><span>${current ? "Одоогийн тохирол" : "Энийг дуурайх"}</span></span>
          <span class="match-score">${candidate.score}</span>
        </button>`;
      })
      .join("");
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
        <span class="chip">Таарсан: ${esc(panel.label)}</span>
      </div>
      <div class="top-matches-wrap">
        <div class="top-matches-head"><strong>Эхний ${topCandidates.length} тохирол</strong><span>Зургийг товшоод шууд дуурайна</span></div>
        <div class="top-matches" role="list" aria-label="Эхний ${topCandidates.length} тохирол">${matchCards}</div>
      </div>
      <div class="result-actions">
        <button class="secondary-btn small-btn" id="resultAttr" type="button">Эх сурвалж ба лиценз</button>
        <a class="secondary-btn small-btn" href="${esc(attributionHref(t.id))}" target="_blank" rel="noopener">Бүх attribution</a>
        ${this.mode === "find" && t.modes.includes("mimic") ? `<button class="secondary-btn small-btn" id="mimicFromResult" type="button">Энийг дуурайх</button>` : ""}
      </div>
    `;
    $("#resultAttr", this.root)?.addEventListener("click", () => this.openAttribution(t));
    $("#mimicFromResult", this.root)?.addEventListener("click", () => this.openMimicFor(t));
    for (const button of content.querySelectorAll<HTMLButtonElement>("[data-match-id]")) {
      button.addEventListener("click", () => {
        const target = this.index?.templates.find((item) => item.id === button.dataset.matchId);
        if (target) this.openMimicFor(target);
      });
    }
    this.lastMatchAt = performance.now();
    const announce = $("#resultAnnounce", this.root);
    if (announce) announce.textContent = `${t.name}. Төстэй байдлын оноо ${result.score} зуугаас. ${statusReason || result.reason}`;
    this.updateGuideToggle();
    const personCount = (t as MemeTemplate & { personCount?: number }).personCount ?? 0;
    if (this.guideEnabled || personCount > 1) {
      void this.ensureReferenceGuide(t).then(() => this.decorateResultFigure(t, result.panelIndex));
    }
    if (this.debug) this.renderDebug();
  }

  private openMimicFor(target: MemeTemplate): void {
    if (this.mode !== "mimic") {
      this.mode = "mimic";
      document.body.classList.add("is-mimic");
      this.activeResult = null;
      this.stabilizer.reset();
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
    this.mimic = this.createMimic(target, "catalog");
    this.applyFramingClass(target);
    this.renderMimicReady();
    this.updateHeroStat();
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
      this.modelProgress?.detail ?? "Эхний удаа 45 MB орчим татна. Дараа нь хөтчийн кэшээс ачаална.";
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
    this.stabilizer.reset();
    if (this.detectionCanvas) {
      this.detectionCanvas.getContext("2d")?.clearRect(0, 0, this.detectionCanvas.width, this.detectionCanvas.height);
      this.detectionCanvas = null;
    }
    if (this.mimic) {
      this.mimic.samples = [];
      this.mimic.best = null;
      this.mimic.bestSnapshot = null;
      this.mimic.best2 = null;
      this.mimic.bestSnapshot2 = null;
      this.mimic.phase = "ready";
    }
    this.duoObservations = null;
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
    this.updateGuideToggle();
    if (render) {
      this.setStatus(message, "default");
      if (this.mode === "find") this.renderInitialPanel();
      else if (this.mode === "daily" && !this.mimic) this.renderDailyView();
      else if (this.mimic) this.renderMimicReady();
    }
  }

  private activeGuideTarget(): { target: MemeTemplate; panelIndex: number } | null {
    if (this.mimic) {
      const step = this.mimic.steps[this.mimic.stepIndex] ?? { target: this.mimic.target, panelIndex: 0, label: this.mimic.target.name };
      return { target: step.target, panelIndex: step.panelIndex };
    }
    if (this.mode === "find" && this.activeResult) {
      return { target: this.activeResult.template, panelIndex: this.activeResult.panelIndex };
    }
    return null;
  }

  private updateGuideToggle(): void {
    const button = $("#guideToggle", this.root) as HTMLButtonElement | null;
    if (!button) return;
    const target = this.activeGuideTarget();
    const live = this.cameraState === "live" && !!this.stream;
    const compact = window.matchMedia?.("(max-width: 760px)").matches ?? false;
    button.hidden = !target || !live;
    button.disabled = !target || this.guideLoading;
    button.setAttribute("aria-pressed", String(this.guideEnabled));
    button.textContent = this.guideLoading
      ? compact
        ? "Хүрээ…"
        : "Лавлах хүрээ бэлтгэж…"
      : this.guideEnabled
        ? compact
          ? "Хүрээ асаалттай"
          : "Лавлах хүрээ асаалттай"
        : "Лавлах хүрээ";
    button.title = this.guideEnabled
      ? "Мөр, бугуйн лавлах хүрээг унтраах"
      : "Мөр, бугуйн байрлалыг нимгэн хүрээгээр харуулах";
    $("#cameraFrame", this.root)?.setAttribute("data-guide", this.guideEnabled ? "on" : "off");
    if (!live) {
      this.mappedGuide = [];
      this.activeGuide = null;
      this.guideTargetId = "";
    }
  }

  private async toggleGuide(): Promise<void> {
    const button = $("#guideToggle", this.root) as HTMLButtonElement | null;
    if (this.guideLoading) return;
    if (this.guideEnabled) {
      this.guideEnabled = false;
      this.mappedGuide = [];
      this.activeGuide = null;
      this.guideTargetId = "";
      this.updateGuideToggle();
      this.toast("Лавлах хүрээ унтарлаа.");
      return;
    }
    const active = this.activeGuideTarget();
    if (!active) {
      this.toast("Эхлээд тохирсон мем эсвэл дуурайх мем сонгоно уу.");
      return;
    }
    if (this.cameraState !== "live" || !this.stream) {
      this.toast("Лавлах хүрээг камер асаалттай үед л харж болно.");
      return;
    }
    this.guideLoading = true;
    this.updateGuideToggle();
    if (button) button.textContent = "Лавлах хүрээ бэлтгэж…";
    try {
      const guide = await this.ensureReferenceGuide(active.target);
      if (!guide) {
        this.toast("Энэ лавлах зураг дээр мөр, бугуй илрээгүй тул хүрээ үүсгэж чадсангүй.");
        return;
      }
      this.guideEnabled = true;
      this.guideTargetId = active.target.id;
      this.activeGuide = guide;
      this.selectedFigure = Math.min(this.selectedFigure, Math.max(0, guide.figures.length - 1));
      this.decorateResultFigure(active.target, active.panelIndex);
      this.toast("Лавлах хүрээ асаалттай. Мөр, бугуйн байрлалыг дагаарай.");
    } finally {
      this.guideLoading = false;
      this.updateGuideToggle();
    }
  }

  private ensureGuideForActive(): void {
    if (!this.guideEnabled || this.guideLoading) return;
    const active = this.activeGuideTarget();
    if (!active) return;
    if (this.guideTargetId === active.target.id) return;
    this.guideLoading = true;
    void this.ensureReferenceGuide(active.target).then((guide) => {
      this.activeGuide = guide;
      this.guideTargetId = active.target.id;
      this.guideLoading = false;
      this.updateGuideToggle();
    });
  }

  private async ensureReferenceGuide(t: MemeTemplate): Promise<ReferenceGuide | null> {
    if (this.guideCache.has(t.id)) {
      const cached = this.guideCache.get(t.id) ?? null;
      if (cached) this.activeGuide = cached;
      return cached;
    }
    const detector = this.detector?.ready ? this.detector : await this.ensureDetector();
    if (!detector) return null;
    try {
      const image = await this.loadImage(this.imageSrc(t));
      const scale = Math.min(1, 720 / Math.max(1, image.naturalWidth));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(2, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(2, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const raw = detector.detect(canvas, performance.now());
      const panelBox = t.panels[0]?.box ?? [0, 0, 1, 1];
      const guide = buildReferenceGuide(raw, canvas.width, canvas.height, panelBox);
      const usable = guide.figures.length > 0 ? guide : null;
      this.guideCache.set(t.id, usable);
      if (usable) this.activeGuide = usable;
      return usable;
    } catch (e) {
      console.warn("reference guide", e);
      this.guideCache.set(t.id, null);
      return null;
    }
  }

  private decorateResultFigure(t: MemeTemplate, panelIndex: number): void {
    const figure = $("#resultVisual .result-figure", this.root);
    if (!figure) return;
    figure.querySelectorAll(".figure-box").forEach((node) => node.remove());
    $("#resultContent .figure-picker", this.root)?.remove();
    const guide = this.guideCache.get(t.id);
    if (!guide || guide.figures.length < 2) return;
    this.selectedFigure = Math.min(this.selectedFigure, guide.figures.length - 1);
    const boxes = guide.figures
      .map((item, index) => {
        if (!item.faceBox) return "";
        const active = index === this.selectedFigure;
        return `<span class="figure-box ${active ? "is-active" : ""}" data-figure="${index}" style="left:${item.faceBox.x * 100}%;top:${item.faceBox.y * 100}%;width:${item.faceBox.w * 100}%;height:${item.faceBox.h * 100}%"><span>Дүр ${index + 1}</span></span>`;
      })
      .join("");
    figure.insertAdjacentHTML("beforeend", boxes);
    if (guide.figures.length > 1 && this.mode !== "find") {
      const picker = document.createElement("div");
      picker.className = "figure-picker";
      picker.setAttribute("role", "group");
      picker.setAttribute("aria-label", "Аль дүрийг дуурайх вэ?");
      picker.innerHTML = guide.figures
        .map(
          (_, index) =>
            `<button type="button" class="chip ${index === this.selectedFigure ? "accent" : ""}" data-figure-pick="${index}" aria-pressed="${index === this.selectedFigure}">Дүр ${index + 1}</button>`,
        )
        .join("");
      $("#resultContent", this.root)?.prepend(picker);
      for (const button of picker.querySelectorAll<HTMLButtonElement>("[data-figure-pick]")) {
        button.addEventListener("click", () => {
          this.selectedFigure = Number(button.dataset.figurePick) || 0;
          if (this.mimic) this.mimic.characterIndex = this.selectedFigure;
          for (const chip of picker.querySelectorAll<HTMLButtonElement>("[data-figure-pick]")) {
            const active = Number(chip.dataset.figurePick) === this.selectedFigure;
            chip.classList.toggle("accent", active);
            chip.setAttribute("aria-pressed", String(active));
          }
          this.decorateResultFigure(t, panelIndex);
        });
      }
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
    const max = DETECTION.inputMaxWidth;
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
    if (this.guideEnabled) this.ensureGuideForActive();
    const guideTarget = this.activeGuideTarget();
    if (this.guideEnabled && this.activeGuide && guideTarget && this.guideTargetId === guideTarget.target.id) {
      const mapped = mapReferenceGuide(
        this.activeGuide,
        obs,
        this.activeGuide.figures.length > 1 ? this.selectedFigure : undefined,
      );
      this.mappedGuide = mapped;
      drawReferenceGuide(
        ctx,
        mapped,
        { width: rect.width, height: rect.height },
        { width: vw, height: vh },
        {
          selectedFigure: this.activeGuide.figures.length > 1 ? this.selectedFigure : undefined,
          label: "Лавлах",
          flipText: true,
        },
      );
    } else {
      this.mappedGuide = [];
    }
    if (this.duoObservations) {
      const colors = ["rgba(244,197,66,0.95)", "rgba(110,168,255,0.95)"];
      this.duoObservations.forEach((person, index) => {
        const box = person.faceBox;
        if (!box) return;
        const [x, y] = px({ x: box.x, y: box.y });
        const w = box.w * dw;
        const h = box.h * dh;
        ctx.strokeStyle = colors[index] ?? colors[0];
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.strokeRect(x - 7, y - 7, w + 14, h + 14);
        const step = this.mimic?.steps[this.mimic.stepIndex];
        const score = step ? Math.round(this.scoreStep(step, person).score) : null;
        this.drawCanvasLabel(ctx, `Т${index + 1}${score !== null ? ` ${score}` : ""}`, x + w / 2, y - 12, colors[index] ?? colors[0]);
      });
    }
  }

  private drawCanvasLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
    // The canvas is mirrored with CSS to match the selfie preview. Counter-flip
    // labels so they stay readable after that mirror.
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(-1, 1);
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.font = "700 11px ui-sans-serif, system-ui, sans-serif";
    const width = ctx.measureText(text).width;
    ctx.fillStyle = "rgba(8,8,11,0.8)";
    ctx.fillRect(-width / 2 - 5, -14, width + 10, 15);
    ctx.fillStyle = color;
    ctx.fillText(text, 0, -3);
    ctx.restore();
  }

  private openAttribution(t: MemeTemplate): void {
    const dialog = $("#attributionDialog", this.root) as HTMLDialogElement;
    const body = $("#attrBody", this.root);
    if (!body) return;
    if (t.image.sha256 === "private-session") {
      body.innerHTML = `
        <h3 style="margin:0 0 6px;font-size:18px">${esc(t.name)}</h3>
        <p>Энэ зураг зөвхөн таны browser session дотор, таны сонгосон зөвшөөрөлтэй эх сурвалжаас боловсруулагдсан. Нийтийн каталогийн тоонд ороогүй, сервер рүү илгээгээгүй, хуудас хаагдахад устана.</p>
        <div class="legal-list">
          <div class="legal-item"><strong>Эрхийн үндэслэл:</strong> хэрэглэгчийн зөвшөөрөл · зөвхөн энэ төхөөрөмж</div>
          <div class="legal-item"><strong>Attribution:</strong> хувийн зураг тул нийтэд нийтлэхгүй</div>
          <div class="legal-item"><strong>Боловсруулалт:</strong> ${esc(t.featureModel)} · ${esc(t.notes)}</div>
        </div>
      `;
      dialog.showModal();
      return;
    }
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
      <p><strong>Тоглоомын горим:</strong> «Мемээ ол»-ын эхний 3 тохирлоос шууд дуурайх, 2 алхамт сорил, хоёр хүн зэрэг дуурайх (камерт 2 хүн харагдах үед), өдрийн 3 мем, түр хувийн багц ажиллана. Хоёр хүний горим ижил лавлах мемийг хоёулаа дуурайж, Т1/Т2-д тусдаа оноо өгнө; каталогт хоёр дүртэй лавлах мем одоогоор байхгүй.</p>
      <p><strong>Экспорт:</strong> PNG нэг кадр, GIF 640×360 жинхэнэ олон кадр (10 fps, 2.4 сек), WebM нь дэмжигдсэн кодлогчтой үед. Бүгд зөвхөн таны товчны дараа, browser дотор үүснэ; сервер рүү илгээгдэхгүй. CC BY/CC BY-SA лицензтэй мемд attribution заавал хэвээр үлдэнэ.</p>
      <p><strong>Одоогийн хязгаарлалт:</strong> MediaPipe-ийн нэг агшны байрлалаас хөдөлгөөний чиглэлийг мэдэхгүй. Олон хэсэгтэй мем одоогийн каталогт байхгүй тул 2 алхамт сорил нь хоёр тусдаа мемийг дараалан дуурайх хэлбэрээр ажиллана; A3-ын дараалсан panel recognizer-ийн hook бэлэн. Хувийн багц зөвхөн энэ browser session-д үлдэж, нийтийн каталогийн тоонд орохгүй.</p>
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
      `backend=${this.detector?.activeDelegate ?? "-"} hand=${this.detector?.hasHands ? "on" : "off"}`,
      `previewFPS=${this.previewFps} inferFPS=${this.inferFps} interval=${this.inferInterval | 0}ms firstMatch=${this.firstMatchLatency ? `${(this.firstMatchLatency / 1000).toFixed(1)}s` : "—"}`,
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
    for (const item of this.privatePack) URL.revokeObjectURL(item.objectUrl);
    this.privatePack = [];
    this.guideCache.clear();
    this.exportPrefs.clear();
    this.detector?.close();
    this.detector = null;
  }
}
