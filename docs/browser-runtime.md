# A5 — Browser runtime, worker inference, хэмжилт ба E2E

Энэ баримт нь `feat/browser-runtime` салбарын A5 ажлын үр дүн. Бүх тоо нь **нэг Linux машин дээрх headless Chrome + 640×480 Y4M fake camera** хэмжилт; бодит утасны FPS биш.

## Орчин ба fixture

- Node 24.23.0, npm 11.21.3, Python 3.12.16
- Google Chrome 157.0.8103.38, headless, SwiftShader (`--use-gl=swiftshader`)
- Input: `640×480`, 15 fps Y4M; эх нь `public/samples/merkel-demo.webp` (CC BY 3.0, өөр хүний Merkel-Raute зураг)
- Shared host load average during the final paired run: ~3.7
- Суурь commit: `903c794ba6e2ae44fe3c58a86de98da540875172`

Энэ fixture нь **хүний амьд бичлэг биш**. Human imitation study-тай хольж болохгүй.

## Архитектур

### Нэг л detector, хоёр горим

`src/vision/runtime.ts` нь `VisionRuntime`:

1. `Worker` + `OffscreenCanvas` + `ImageBitmap` + `createImageBitmap` байгаа эсэхийг шалгана.
2. Боломжтой бол `vision-worker.ts`-ийг classic IIFE worker болгон ачаална. MediaPipe WASM loader `importScripts()` ашигладаг тул production worker classic; dev дээр Vite module worker + `importScripts` shim.
3. Worker ачаалагдаагүй/алдаатай бол **зөвхөн дараа нь** main-thread `VisionDetector` руу шилжинэ. Хоёр detector зэрэг ачаалагдахгүй.
4. `?worker=0` нь main-thread-ийг албаар сонгоно. `?cpu=1` нь CPU delegate.

Worker болон main-thread хоёулаа ижил `src/vision/landmarks.ts` mapping, `extractObservation()`, `searchCatalog()` ашиглана.

### Нэг кадр, хоцорсон кадрыг хаях

- App дээр `inferencePending` флаг; зөвхөн нэг frame in-flight.
- Worker message дараалал нь нэг frame-ийг л боловсруулна; дараагийн frame нь өмнөх хариу ирсний дараа л явна.
- `sessionId` нь camera start/stop/switch/visibility-hidden бүрд өснө. `VisionRuntime.setSession()` хуучин pending-ийг `VisionCancelledError`-оор цуцалж, worker руу `reset` илгээнэ.
- Хуучин сешний хариу `sessionId` таарахгүй бол UI-д хүрэхгүй; ImageBitmap-ийг worker хариуны дараа `close()` хийнэ.

### Нэг хүний горим ба ачааллын зохицуулалт

- `DETECTION.maxPeople = 1`: face/pose модель нэг хүн асууна. Гар нь `numHands = 2` — нэг хүний хоёр гар (Merkel-Raute, dab) шаардлагатай.
- Input ladder: `640 → 512 → 448 → 384` (mobile ceiling 480); `minInputMaxWidth=360`.
- Inference interval: `90–280 ms`.
- Hand refinement: эхлээд 2 frame тутамд, ачааллтай үед 4 хүртэл; алгасcан кадрт сүүлийн hand landmark-ийг `handMaxAgeMs=1200` хүртэл дахин ашиглана.
- Шийдвэр нь сүүлийн 24 inference-ийн `p50`/`p95` дээр суурилна; нэг удаагийн warm-up frame буруу backoff хийхгүй. Backoff хооронд 2.5 сек cooldown.
- Backoff: input нэг шат буурна, interval +20ms, hand cadence +1.
- Recovery: interval −10ms, дараа нь hand cadence −1, дараа нь input нэг шат өснө.

### Нөөц чөлөөлөлт

- Worker руу шилжүүлсэн `ImageBitmap`-ийг inference дууссаны дараа worker `close()`; main-thread замд app `close()`.
- Camera track-ууд `stop()`; `video.srcObject=null`; `requestVideoFrameCallback` цуцлагдана.
- `setTimeout` (mimic countdown, toast), `requestAnimationFrame`, worker pending, detection canvas, overlay, mimic samples/snapshot цэвэрлэгдэнэ.
- PNG export-ийн blob URL 4 секундын дараа эсвэл `dispose()` үед `revokeObjectURL`.
- Recording buffer байхгүй: GIF/WebM/MediaRecorder ашиглахгүй, зөвхөн PNG.
- `pagehide`/`dispose()` үед runtime `close()`, worker `terminate()`, detector `close()`.

## Хэмжилтийн хүснэгт

Суурь `main` vs A5 worker. Хоёр хэмжилт ижил машин, Chrome, fixture, 12 секундын sample цонх. `camera-ready` = товч дарснаас «Камер бэлэн» хүртэл (модель ачаалалт орно). `first match` = товч дарснаас эхний тогтворжсон үр дүн хүртэл.

| Үзүүлэлт | Main cold | Worker cold | Main warm | Worker warm |
|---|---:|---:|---:|---:|
| Camera-ready | 1525 ms | **905 ms** | 1447 ms | **872 ms** |
| First reliable match (click) | 1795 ms | **1679 ms** | 1706 ms | **1674 ms** |
| First match after camera-ready | 685 ms | 792 ms | 664 ms | 818 ms |
| Preview FPS (rVFC) | 11 | **15** | 9 | **15** |
| Inference FPS | 4 | **9** | 6 | **9** |
| Inference p50 | 156.5 ms | **78.7 ms** | 116.7 ms | **83.2 ms** |
| Inference p95 | 280.6 ms | **149.2 ms** | 190.8 ms | **140.9 ms** |
| Main-thread rAF FPS | 22.6 | **60** | 20.4 | **60** |
| rAF gap p95 | 183 ms | **16.7 ms** | 150 ms | **16.7 ms** |
| Long tasks (12 s) | 9927 ms | **117 ms** | 10999 ms | **0 ms** |
| Pulled bytes (cold) | 32.70 MB | 32.77 MB | — | — |
| Warm transfer | 21.5 KB | 0 B* | 21.5 KB | 0 B* |

\* Worker warm resource entries show 0 transferred bytes; the page still revalidates HTML/JSON (~21.5 KB CDP). Cold bytes include HTML/JS/CSS, worker 159.7 KB, WASM 14.67 MB, three model files 17.36 MB, index, 3 thumbs and one full preview.

### Дүгнэлт

- Гол ашиг нь **main thread jank арилсан**: rAF 22→60, long task 9.9 s→0.1 s, rAF p95 183→16.7 ms.
- Inference p50/p95 мөн ~2 дахин сайжирсан, гэхдээ энэ нь зөвхөн Worker-ийн ач холбогдол биш: нэг хүний face/pose config, hand cadence, WASM fetch coalescing, host load зэрэг хамт нөлөөлсөн.
- `first match after camera-ready` нь worker дээр бага зэрэг удаан (792/818 ms vs 685/664 ms): `createImageBitmap` + `postMessage` overhead. Харин camera-ready болон click-ээс эхлэх нийт хугацаа мэдэгдэхүйц бага.
- Earlier less-loaded runs measured baseline preview 10–11 FPS, inference 6–11 FPS, p50 87–95 ms; shared-host load explains the spread. Тиймээс зөвхөн нэг тоог биш, cold/warm хоёрыг хамт тайлагнасан.

## E2E (production build, `/meme-mirror-live/`)

Команд:

```bash
npm run build
E2E_DIST=/tmp/opencode/a5-final-dist2 E2E_PORT=4297 FAKE_E2E_PORT=4197 npm run test:e2e
```

`npm run test:e2e` дарааллаар:

1. `tests/browser-smoke.mjs`
2. `tests/fake-camera-e2e.mjs`
3. `tests/runtime-e2e.mjs`

Үр дүн (2026-12-04):

- `browser-smoke`: OK; demo 60/100, mimic demo 62/100, fake camera live 60/100, mobile 390×844 overflow 0, stop cleanup OK.
- `fake-camera-e2e`: OK; track `live`, Merkel-Raute 60/100.
- `runtime-e2e`: OK; 94–95 GET, 0 POST, 0 WebSocket; runtime errors 0.
- `npm test`: 32/32 OK.
- `npm run test:python`: 14/14 OK.
- `npm run catalog:verify`: 6/6 OK; 994 gap warning.
- `npm run build`: OK; worker 159.72 KB, lazy PNG 1.69 KB, main 253.75 KB (gzip 76.01 KB).

`runtime-e2e` шалгасан зүйл:

- HTML/main JS/worker/WASM/3 model/index/WebP бүгд `/meme-mirror-live/` дэд зам дор, зөв content-type, WASM `\0asm`, model ZIP, WebP RIFF/WEBP.
- Worker ачаалагдсан, зөвхөн нэг удаа; 3 model тус бүр нэг удаа; WASM нэг transfer (fetch cache); `network.entries` бүгд base path дотор.
- Frame metadata: `sessionId` ижил, `frameSeq` хатуу өсөх, `capturedAt` монотон, `personTrackId` `P1`.
- Камер зөвхөн `#startBtn` дарахад; `getUserMedia({audio:false,...})` нэг удаа; эхний render дээр 3 thumb л татсан, бүх preview биш.
- Stop: `video.srcObject=null`, track `ended`, автоматаар дахин асахгүй.
- Tab hidden: stream/track cleanup, дахин камер асахгүй.
- Camera switch: хоёр дахь төхөөрөмжийн ID-г mock `enumerateDevices`-ээр симуляц хийсэн; хуучин track ended, session ID өссөн. **Бодит хоёр дахь камер байхгүй.**
- Worker блоклогдоход main-thread fallback ажиллаж Merkel-Raute 60/100; `?worker=0` мөн OK.
- Camera denied / not found: ойлгомжтой монгол мессеж, stream үлдэхгүй, demo dialog нээгдэнэ.
- Model/WASM fetch тасархад: ойлгомжтой error, spinner үлдэхгүй, stream cleanup.
- PNG export: `png-export-*.js` lazy chunk нэг удаа, PNG signature `89 50 4E 47`, 0.7–0.85 MB (тухайн кадр/мемээс хамаарна; жишээ run 840,654 ба 706,661 байт).
- Mobile 390×844: `scrollWidth=390`, camera top 47, meme top 423; landscape 844×390: overflow 0, camera top 288.6. Эдгээр нь **Chromium viewport emulation**, Android/iPhone hardware биш.
- Network privacy: бүх request GET, same-origin, base path дотор, POST body 0, WebSocket 0.

## A3 / A4-д өгөх интерфэйс

### A3 (pose matching)

`Observation` дээр нэмэгдсэн:

```ts
observation.tracking = {
  sessionId: 3,          // camera start/stop/switch бүрд өснө
  frameSeq: 42,          // session дотор 1-ээс эхэлж өснө
  source: "camera",      // эсвэл "demo"
  personTrackId: "P1",   // session-local түр ID; хэн болохыг илэрхийлэхгүй
  capturedAt: 12345.67,  // performance.now(), монотон
};
```

`window.__memeMirror.metrics().tracking.recentFrames` нь сүүлийн 30 frame-ийн ижил metadata-г буцаана. E2E нь дараалал, монотон байдал, session тасралтгүй байдлыг шалгасан.

A3-ийн `PersonTracker` олон хүний `P1/P2` ID өгвөл `personTrackId`-г тэр ID-гаар сольж болно; гэрээ нь «session-local, biometric биш» хэвээр.

### A4 (game experience)

Шинэ async интерфэйс:

```ts
import { VisionRuntime } from "../src/vision/runtime";

const runtime = new VisionRuntime({ maxPeople: 1, handMaxAgeMs: 1200 });
await runtime.load(import.meta.env.BASE_URL, (p) => console.log(p.stage));
const result = await runtime.detect(canvasOrBitmap, performance.now(), {
  runHands: true,
  frameSeq,
});
// result.raw -> extractObservation(result.raw, aspect, result.capturedAt)
```

- `runtime.activeMode`: `"worker" | "main-thread"`.
- `runtime.activeDelegate`: `"GPU" | "CPU"`.
- `runtime.warnings`, `runtime.supported`, `runtime.loadMs`.
- `runtime.setSession(sessionId)` — camera lifecycle бүрд.
- `runtime.close()` — pagehide.
- Хуучин синхрон `VisionDetector.detect(source, timestamp)` хэвээр, `src/tools/extract.ts` эвдрэхгүй.
- `?worker=0` нь fallback adapter туршихад; `?cpu=1` нь CPU delegate.

## Хүний дуурайлтын үнэлгээ

Хүний зөвшөөрөлтэй бичлэг энэ орчинд байхгүй. Тиймээс **Top-1/Top-3 хүний судалгааны дүн байхгүй**.

Оронд нь:

```bash
npm run build
npm run eval:mimic -- --manifest data/eval/local/manifest.json --consent-confirmed --out /tmp/meme-eval.json
```

- `scripts/evaluate-mimic.mjs`: нэг клип = нэг trial; кадруудыг мем тус бүрийн max score-оор нэгтгээд нэг удаа эрэмбэлнэ. Кадр бүрийг тусдаа хүн гэж тоолохгүй.
- Manifest: `selected`, `acceptable`, `visibleBody`, `category`, `frames` эсвэл `video`.
- Гаралт: strict/acceptable Top-1/Top-3, ангилал тус бүрээр; клип болон кадрын тоо тусдаа.
- `data/eval/example-manifest.json` нь зөвхөн нийтийн demo зураг; жишээ ажиллуулахад: strict Top-1 75%, strict Top-3 100% (4 клип). Энэ нь **хүний судалгаа биш**.
- `data/eval/README.md` ба `.gitignore` нь локал бичлэгийг commit-оос хамгаална.

Тайлангийн ялгаа:

| Эх | Үр дүн | Тайлбар |
|---|---|---|
| Public demo fixtures | 4 клип, strict Top-1 75%, Top-3 100% | Нийтийн CC зураг; хүний судалгаа биш |
| Fake camera live | Merkel-Raute 60/100 | Нэг CC зураг Y4M; хүний бичлэг биш |
| Synthetic/unit | 32/32 OK | Landmark/feature/matcher синтетик тест |
| Human consented | — | Материал байхгүй; Top-1/Top-3 хийгээгүй |

## Хязгаарлалт

1. Бодит Android Chrome/iPhone Safari hardware байхгүй; зөвхөн Chromium viewport emulation.
2. Хоёр дахь камер нь mock ID; бодит camera switch hardware дээр шалгаагүй.
3. Хүний зөвшөөрөлтэй бичлэг байхгүй; human Top-1/Top-3 байхгүй.
4. Headless SwiftShader нь утасны GPU биш; FPS-ийг утасны баталгаа гэж үзэхгүй.
5. MediaPipe Tasks нэг WASM binary-ийг task бүрд дахин instantiating хийдэг; сүлжээний давхардлыг fetch cache-ээр арилгасан ч CPU/RAM дээр 3 graph ажиллана.
6. GIF/WebM/MediaRecorder байхгүй; зөвхөн PNG.
