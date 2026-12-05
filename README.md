# Meme Mirror — камерын өмнөх мем

**Веб:** https://jinlight0818.github.io/meme-mirror-live/  
**Репо:** https://github.com/JinLight0818/meme-mirror-live  
**Deploy:** ![Pages](https://github.com/JinLight0818/meme-mirror-live/actions/workflows/pages.yml/badge.svg)

Камерын өмнө хөдлөхөд таны нүүр, гар, биеийн байрлалтай хамгийн ойр мемийг хажууд нь харуулах, бүх боловсруулалтыг браузер дотор хийх статик веб.

![Meme Mirror-ийн ажиллагаа](docs/demo.gif)

> Дээрх GIF нь **Chrome-ийн fake camera**-д `N3S 7413` зургийг видео болгон өгсөн туршилт. Хүний амьд вебкамер биш; зургийн зөвшөөрөл, лиценз attribution хуудсанд байна. Бодит хүний дуурайлтын бичлэг энэ репод байхгүй.

## Юу ажиллаж байна

- **Мемээ ол** — камерын урсгалаас нүүр, гар, биеийн байрлалыг гаргаж, каталогийн лавлах шинжтэй харьцуулна. Идэвхтэй мем нь ойролцоо өрсөлдөгчтэйгээ сэгсрэхгүйн тулд тодорхой хугацаанд тогтворжсоны дараа солигдоно. Хажууд нь зураг, нэр, «Яагаад таарсан» гэсэн нэг мөр, `78/100` хэлбэрийн **төстэй байдлын оноо** гарна. Дараагийн хоёр тохирлыг нээж харна.
- **Мемийг дуурай** — нэг мем үзүүлж, «Бэлэн» товчны дараа 3 секундын бэлтгэл, 5 секундын дуурайлт авна. Хамгийн сайн агшин, нэг сайжруулах зөвлөмж, зорилтот мемтэй зэрэгцсэн кадрыг үзүүлнэ. Ойрхон үед нэг мемийг дахин дахин сонгохгүй.
- **Хоёр хүн** — камерт хоёр хүн байвал тусдаа түр зуурын ID-аар хянаж, хоёр дүртэй `American Gothic` загварыг хоёр талын байрлалтай харьцуулна. Хоёр хүний дүр/panel-ийг зураг дээр тодруулна.
- **Web Worker** — MediaPipe Face/Hand/Pose inference нь `vision-worker` дотор ажиллана; worker дэмжихгүй/ачаалагдахгүй үед main-thread fallback. UI-ийн тооцоолол, preview FPS хэвээр.
- WASM болон гурван загвар зэрэг татагдаж, SHA-256 хувилбараар шалгасан файлууд браузерын Cache Storage-д хадгалагдана. Графикууд MediaPipe-ийн дундын төлөвөөс шалтгаалан дараалан эхэлнэ; кэш ашиглах боломжгүй үед сүлжээнээс ачаална.
- **Камергүй турших** — зөвшөөрөлтэй жишээ зургаар эсвэл өөрийн зургаар ижил хайлтын кодыг ажиллуулна. Зураг сервер рүү илгээгдэхгүй.
- **PNG + WebM + GIF экспорт** — PNG нэг кадр, WebM нь 5 секундын камерын оролдлогыг `MediaRecorder`-оор, GIF нь A4-ийн жинхэнэ олон кадртай encoder-оор үүснэ. Бүгд зөвхөн таны товчны дараа, browser дотор; формат/өргөтгөлийг худлаа солихгүй.
- **Өдрийн 3** — өдрийн огноо + каталогийн хувилбараар тодорхойлогддог 3 мем; линкээр хуваалцаж, 3 даалгаврын дараа локал дүн гарна. Энэ нь хүний судалгааны Top-1/Top-3 биш.
- Камер зөвхөн товчны дараа асна. Микрофон хэзээ ч хүсэхгүй. Таб нуугдах, камер солих, горим солих, «Камер унтраах» үед track, timer, overlay, recorder, түр зураг цэвэрлэгдэнэ. Камер автоматаар дахин асахгүй.

## Тоонууд (2026-12-04)

| Хэмжигдэхүүн | Утга |
|---|---:|
| Камерт бэлэн, нийтэлсэн өөр template ID | **25** |
| Бэлтгэсэн, эрх нь шалгагдсан загвар | 26 |
| Нийтэлсэн panel / reference | 26 / 25 |
| Татсан, шалгасан эх файл | 26 |
| Давхардал нэгтгэсэн мөр | 0 |
| Шийдэгдээгүй давхардлын хос | 0 |
| Imgflip-ийн эрх тодорхойгүй нэр дэвшигч (нийтлээгүй) | 100 |
| 1000-ийн зорилтоос зөрүү | **975** |

Энэ бол **туршилтын хувилбар**. «1000 файл татсан» гэж ажлыг хаа агүй; программ өөрөө `public/data/index.json`, `data/report.json`-оос дээрх тоог гаргадаг. Нийтэлсэн ID:

```text
air-quotes, american-gothic, batmanning, cheek-heart, dab, duck-face,
einstein-tongue, facepalm, finger-heart, gangnam-style, heart-hands,
hide-the-pain-harold, ice-bucket-challenge, jazz-hands, jojo-pose, kamehameha,
merkel-raute, mic-drop, nae-nae, owling, planking, shrug, slav-squat,
tebowing, voguing
```

A2-ын долоон шинэ ID: `duck-face`, `finger-heart`, `nae-nae`, `kamehameha`, `jojo-pose`, `air-quotes`, `jazz-hands`. Эдгээр нь бүгд индексэд байна. `american-gothic` нь хоёр дүр/хоёр panel-тайгаа хадгалагдсан.

**Тооллын задаргаа:** `cameraReady=25`; үүнээс **танигдсан эх/субъекттой 5** (`american-gothic`, `einstein-tongue`, `hide-the-pain-harold`, `mic-drop`, `tebowing`) ба **зөвхөн поз/үйлдлийн лавлахтай 20**. Эх зургийн эх 2 (`american-gothic`, `einstein-tongue`), мемын субъект/ижил хүний лавлагаа 3. `t-pose` нь pose landmark гарсангүй тул нийтлэгдээгүй. Дэлгэрэнгүй: `data/catalog_breakdown.json`; `npm run catalog:breakdown` дахин үүсгэнэ.

`t-pose` эх нь эрх, лицензийн шалгалтад тэнцсэн ч fursuit хувцасны full-body pose landmark хангалттай гарсангүй тул **камерт бэлэн тоонд ороогүй**. Хиймэл координат зохиож, худал «бэлэн» гэж тэмдэглээгүй. `hide-the-pain-harold` нь мемын баатар Андраш Аратогийн **өөр, зөвшөөрөлтэй хөрөг**; анхны сток кадр биш гэдгийг `notes`-д бичсэн. `american-gothic` нь public-domain уран зураг бөгөөд хоёр хүний позын загвар. A2-ын 7 нэмэлт ID болон American Gothic-ыг нэгтгэсний дараа `cameraReady=25`.

### Яагаад 1000 болоогүй вэ?

1000 гэдэг нь «1000 файл» биш: ялгаатай ID, батлагдсан эх, ашиглах боломжтой зураг, шийдэгдсэн давхардал, бодит лавлах шинж, нийтлэх үндэслэл бүгд таарсан мем байх ёстой. Одоогийн эх сурвалжийн бодит хязгаар:

- Wikimedia Commons-ийн мем/поз-ын категориуд, 35 source candidate, 26 эх. Ихэнх алдартай мемийн эх зураг нь зохиогчийн эрхтэй, эсвэл зөвхөн fair-use screenshot.
- Imgflip-ийн албан ёсны API зөвхөн 100 загвар буцаадаг; API нь зургийг дахин нийтлэх эрх өгдөггүй. Тэдгээрийг `data/candidates/imgflip_top100.json`-д «эрх тодорхойгүй нэр дэвшигч» болгон хадгалсан, вебт оруулаагүй.
- A1-ийн нэр илрүүлэлт 2,330 MetaMeme/Imgflip нэр олсон ч эдгээр нь **нэр**; зургийн нийтлэх эрхгүй. 35 эх нэр дэвшигчээс 26 нь эрх/файл/давхардлын шат дамжсаны дараа үлдсэн (25 нь нийтлэгдсэн).
- Нэг зургийн 30 орчуулга, augmentation, placeholder, зөвхөн линк, эвдэрсэн холбоосыг тооцохгүй. Тиймээс 1000 хүрэхэд шаардлагатай ~975 эхийн **эрх, давхардлын шийдвэр, эсвэл камерт харагдах лавлах шинж** дутуу байна.
- Хуулийн хувьд эргэлзээтэй «public domain» шошгыг автоматаар хүлээж авахгүй. Жишээ нь Commons дээрх Drake Hotline Bling файл «Public domain» гэсэн ч тайлбар нь эрхийг гуравдагч этгээдэд хамааруулж байсан тул **review-needed** болж, каталогт ороогүй.

Илүү их эх нэмэхэд `data/curated_sources.json`-д эх нэмээд `npm run catalog:build` ажиллуулна. 1000 болгохын тулд зөвшөөрөлтэй эх сурвалж эсвэл эрх эзэмшигчийн зөвшөөрөл шаардлагатай.

## Эхлүүлэх

Шалгасан орчин: **Node 24.23.0, npm 11.21.3, Python 3.12.16, Google Chrome 157.0.8103.38, Linux**. Windows командуудыг энэ Linux орчинд гүйцэтгэж шалгах боломжгүй; стандарт PowerShell/Node 24 + Chrome 157-д зориулсан.

### Зөвхөн веб (каталог бэлэн, дахин зураг татахгүй)

Windows PowerShell:

```powershell
git clone https://github.com/JinLight0818/meme-mirror-live.git
cd meme-mirror-live
npm ci
npm run dev
```

Windows дээр Python шаардлагатай үед:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:CHROME_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe"
npm run catalog:build
npm run catalog:verify
```

Linux/macOS:

```bash
git clone https://github.com/JinLight0818/meme-mirror-live.git
cd meme-mirror-live
npm ci
npm run dev
```

`npm run dev` нь зөвхөн MediaPipe-ийн model/WASM-ийг `public/` руу нэг удаа татна (эсвэл кэшээс шалгана). Каталогийн WebP зураг, индекс репод бэлэн байгаа тул Python, Chrome, API key шаардахгүй. `http://127.0.0.1:5173/` нээнэ.

### Production build ба GitHub Pages-ийн дэд зам

```bash
npm run build
npm run preview
```

`npm run preview` нь `dist/`-ийг `http://127.0.0.1:4173/meme-mirror-live/` гэсэн **репогийн нэртэй ижил дэд зам** дор үйлчилнэ. Өөр репо/хэрэглэгчийн сайт бол:

```bash
BASE_PATH=/another-repo/ npm run build
npm run preview
```

### Каталог бэлтгэх, шинэ мем нэмэх

```bash
python3.12 -m venv .venv
source .venv/bin/activate          # Windows: .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
export CHROME_PATH=/usr/bin/google-chrome   # Windows: $env:CHROME_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe"

npm run catalog:build
npm run catalog:verify
```

`catalog:build` дарааллаар:

1. `data/curated_sources.json`-д заасан Commons файлуудын лиценз, зохиогч, эх хуудсыг татна.
2. Зөвхөн зөвшөөрөгдсөн лицензтэй файлыг `data/raw/sources/` руу татна (энэ фолдер gitignored; бүрэн эх зураг нийтлэгдэхгүй). `.part` + HTTP Range-аар тасалдсан таталтыг үргэлжлүүлнэ.
3. SHA-256 + 8×8 DCT pHash (full, mirror, 90/75/55% crop) + боломжтой бол ORB/RANSAC геометрийн шалгалтаар давхардлыг шийднэ. Хилийн хосыг `data/dedupe_decisions.json`-гүйгээр нийтлэхгүй; `data/review/index.html`-д зэрэгцүүлнэ.
4. `scripts/extract-features.mjs` нь **браузер дахьтай яг ижил** `extractObservation()` кодыг Chrome дотор ажиллуулж лавлах шинж гаргана (`features-4`).
5. 720px WebP preview, 320px thumb, `public/data/index.json` (schema 2), `public/attribution.html`, `data/report.json` үүсгэнэ. Дараалсан build нь тогтвортой fingerprint/checksum-тай.

Тусдаа командууд:

```bash
npm run catalog:fetch      # metadata + source download
npm run catalog:features   # browser extraction only (manifest from build)
npm run catalog:build -- --skip-fetch   # cached sources/features
npm run catalog:review     # unresolved dedupe pairs + review page
npm run catalog:verify     # index, license, preview, attribution, counts
npm run catalog:breakdown  # cameraReady / known-source / pose-only counts
npm run catalog:benchmark  # catalog benchmark (optional)
npm test                   # TypeScript unit tests
npm run test:python        # Python pipeline tests (35)
npm run test:e2e           # production build + browser smoke
node tests/fake-camera-e2e.mjs     # real video path with fake camera
node tests/worker-e2e.mjs          # worker + forced main-thread fallback
node tests/two-person-e2e.mjs      # American Gothic scene path
node tests/daily-gif-e2e.mjs       # A4 daily 3 + real GIF
npm run test:e2e:all               # browser + fake camera + worker + two-person + daily/GIF
npm run eval:holdout               # public photo holdout, not human study
npm run bench:hands                # hand cadence A/B on the production worker (headless CPU)
```

## Хэрхэн харьцуулдаг вэ

Камер болон каталог хоёул **нэг `FEATURE_MODEL`** (`mediapipe-tasks-1.2.3/features-4`) болон нэг `src/signals.json` ашиглана. Python нь зураг бэлтгэхэд, браузер нь амьд камерт ажиллана; лавлах шинжийг Python дахин бичихгүй, Chrome доторх ижил TypeScript кодоор гаргана.

- Нүүр: инээмсэглэл, амны нээлт, хөмсөг, нүдний нээлт, уруул, толгойн хазайлт. MediaPipe blendshape + геометр.
- Гар-нүүр: долоовор/дунд хуруу, алганы төвөөс шанаа, ам, эрүү, чих, дух, хамар хүртэлх зайг нүүрний өргөнөөр нормчилно. «Хуруу шанаанд», «ам руу», «чихэнд», «эрүүнд» гэж тусад нь.
- Бие: мөр, тохой, бугуй, ташаа, өвдөг, шагай. Өнцөг, хазайлт, мөрний төв ба харагдах масштабаар нормчилсон зай. Сууж/тайрагдсан үед хөл харагдахгүй нь «буруу» биш; зөвхөн хөл шаардсан мем хүчтэй тохирол болохгүй.
- Хоёр гар нийлсэн, нэг гар хажуу тийш, гар толгойд, бие хэвтээ, өвдөг бөхийсөн зэрэг вирусын позуудад зориулсан шинж.
- Толин тусгал: directional `lean`, `headTilt`, `shoulderTilt`-ийг хоёр чиглэлээр туршиж, хамгийн сайн тохирлыг авна. Preview болон тооцооны координатыг тусдаа шалгана.
- Итгэл: `similarity` (хэр ойр), `coverage` (хичнээн шаардлагатай шинж харагдав), `quality` (илрүүлэлтийн чанар) гэсэн 3 тусдаа хэмжигдэхүүн. Илрээгүй шаардлагатай шинж байвал coverage шийтгэгдэж, зөвхөн ам харагдсанаар хоёр гар шаардсан мем түрүүлэхгүй. Оноо нь **магадлал биш**; UI дээр «төстэй байдлын оноо X/100» гэж бичнэ.
- Тогтвортой байдал: шинэ тэргүүлэгч нь сүүлийн 10 кадрын дотор ≥3 удаа, ≥30% хувиар top-1 байж, ≥250ms хугацаанд нотлогдож, 500ms cooldown өнгөрч, **одоогийн кадрын оноогоор** идэвхтэй мемээс ≥5 илүү байвал солигдоно. Тэргүүлэгч дараагийн болон идэвхтэй мемээс ≥12 оноогоор илүү байгаа ≥3 дараалсан ажиглалт нь ≥240ms үргэлжилж, 400ms cooldown өнгөрвөл эрт батлагдана. Идэвхтэй мемийн оноо кадр бүрт шинэчлэгдэнэ. Хүн кадраас гарвал 900ms дараа цэвэрлэнэ.
- Камерын inference-ийн сүүлийн 24 хүртэлх хугацааны p95-ийг 20 хэмжилтийн дараа ашиглан 90–280ms интервал сонгоно. `?debug=1` нь backend, inference FPS/p95, интервал, загвар ачаалсан хугацаа болон runtime бэлэн болсноос хойших эхний тохирлын хугацааг харуулна. Товчноос үр дүн хүртэл камер эхлэх, ачаалах болон inference-ийн хугацаа нэмэгдэнэ.
- **Дараалсан хоёр алхам** (`SequenceRecognizer`) ба **хоёр хүний scene** (`PersonTracker`, `scene.ts`) код, unit test-тэй. Нийтэлсэн каталогт одоогоор **нэг ч ordered-panel эх байхгүй**; тиймээс тоглоомын дараалсан горимыг бодит мемээр ажиллуулсан гэж хэлэхгүй. `American Gothic` л бодит хоёр хүний загвар.

## Тестийн бодит үр дүн

| Шалгалт | Үр дүн |
|---|---|
| `npm test` | **162 passed**, 2 skipped (benchmark, simulation: `BENCH=1`, `SIM=1`) |
| `npm run test:python` | **35/35 passed** |
| `catalog:verify` | 25 мем, 26 panel/25 reference, license/attribution/preview OK; 975 gap warning |
| `npm run test:e2e` | 25 template; demo Merkel **78/100**, mimic **81/100**, mobile OK, camera cleanup OK |
| Fake camera live | worker, Merkel-Raute **75/100**; track live, stop → `srcObject=null` |
| Two-person | American Gothic **70/100** (`man 78`, `woman 62`), 2 highlight, 2 хүн chip |
| A4 daily | 3/3 tasks, summary, share link; GIF **1,497,420 байт**, `GIF89a` |
| A5 worker | `vision=worker`, preview **15–16 FPS**, inference **6–9 FPS**, input 480–640px, first match 0.7–0.8 сек, search **0.2–0.3 ms**; `?worker=0` → main-thread |
| Main-thread cost (headless CPU, n=34) | featureMs **0.22** (p95 0.5), searchMs **0.33** (p95 1.2), stabilizeMs **0.04** (p95 0.1) |
| Hand cadence A/B (`bench:hands`, 3 runs, n=150/160) | mean inferenceMs **84.9–89.2 → 65.0–68.9** (−22.4…−23.4%); p95 ойролцоо (88–95 мс), tail сайжраагүй |
| PNG / WebM / GIF | PNG `89504e47`; WebM EBML `1a45dfa3`; GIF `474946383961` |
| Live Pages | 25 template, 26 panel, **62 asset** шалгасан, 0 failure; HTTPS 200 |

**Round 3 (2026-12-04):** гарын кэш (720ms-ээс хуучирвал дахин ажиллуулна; хуучирсан гарын шинжийн quality буурна; worker нь алдаатай кадрт гарын насыг худлаа 0 гэж мэдэгддэггүй болсон), идэвхтэй мемийн бодит оноо, цонхон дээрх шилжилт, удаан төхөөрөмжийн завсрын засвар. Хэмжилт: `mainThreadMs` (`npm run test:e2e:worker`), `npm run bench:hands` (hand cadence A/B), `SIM=1 npx vitest run tests/stability-sim.test.ts` (шилжилтийн симуляци, бодит камер биш). Holdout (`3667cd8`): strict Top-1 **0/9**, Top-3 **2/9**. Өмнө бичсэн «1/9» нь дарааллаас хамаарсан суурь хэмжилт байсан (`docs/metrics.md`).

### Held-out Dab / Gangnam / Ice confusion

`data/eval/holdout-public.json` нь 9 **нийтийн, зөвшөөрөлтэй** фото; лавлах эсвэл камерын demo биш. Бүгд нэг удаагийн photo-action stress test; хүний судалгаа биш. `data/eval/holdout-result.json`-д бүрэн үр дүн.

| Зорилтот | Клип | Strict Top-1 | Strict Top-3 | Гол андуурсан top-1 |
|---|---:|---:|---:|---|
| Dab | 3 | 0/3 | 0/3 | Batmanning, Air Quotes, Nae Nae |
| Gangnam Style | 3 | 0/3 | 0/3 | Nae Nae (2), Shrug |
| Ice Bucket Challenge | 3 | 0/3 | 2/3 | Air Quotes, Slav Squat, Nae Nae |
| **Нийт** | **9** | **0/9 (0%)** | **2/9 (22.2%)** | — |

Хэмжилт: `3667cd8` дээр, `data/eval/holdout-result.json`. 9 клип бүгд `upper_body` ангилалтай. Энэ нь **сул үр дүн**: `nae-nae` нь 9 клипийн 4-т top-1 болсон. Dab, Gangnam, Ice-ийн андуурал, `armExtendedSide`-ийн дутагдал зэргийг `docs/metrics.md`-ийн Фаз 2-т тайлбарласан. Энэ бол 9 клипийн жижиг багц; статистик баталгаа биш. Үүнийг 3×5 хүний сорил гэж нэрлэхгүй.

**3 хүн × 5 мем хүний сорил хийгдээгүй.** `data/eval/local/`-д зөвшөөрөлтэй хүний бичлэг байхгүй; зөвхөн нийтийн holdout фото байна. Top-1/Top-3-ыг зохиогоогүй.

## GitHub Pages

`.github/workflows/pages.yml` нь `main` руу push бүрд `npm ci → npm test → test:python → build → catalog:verify → Pages artifact → deploy` хийнэ. Репогийн нэр `meme-mirror-live` тул production base path `/meme-mirror-live/`. JS, CSS, WASM, model, worker, индекс, WebP бүгд ижил дэд зам дор байгааг `npm run preview`, browser E2E, fake-camera E2E болон live HTTPS шалгалтаар батална.

## Attribution, лиценз

- `public/attribution.html` — мем бүрийн зохиогч, лиценз, эх хуудас, checked date, өөрчлөлт; 6 жишээ зургийн attribution.
- `public/data/index.json` — машинд уншигдах attribution, `rightsBasis`, `references`, `panels`, `roles`.
- `data/report.json` — тоо, хасагдсан шалтгаан, dedupe audit, schema fingerprint.
- `NOTICE.md` — код MIT, зургийн лиценз тусдаа, MediaPipe Apache-2.0.
- Бүрэн эх зургийг `public/`-д тавихгүй; зөвхөн 720px WebP preview, 320px thumb. CC BY/CC BY-SA preview-ийг attribution-той нийтэлнэ.

## Хязгаарлалт

1. **Каталог 25** — 1000 биш; яг 975 зөрүү. Шалтгааныг дээрх ба `data/report.json`-оос харна.
2. **Дараалсан хоёр алхамт нийтлэгдсэн мем байхгүй** — `SequenceRecognizer` код/тест байгаа ч бодит эх ороогүй; UI hook идэвхгүй.
3. **Хоёр хүн** — зөвхөн `American Gothic`; хоёр хүний биеийн pose биш, нүүр/толгойн шинжээр; биеийн бүтэн relational геометрийг бодит хүний хоёр хүнээр туршаагүй.
4. **Нэг агшин** — байрлал өөрчлөгдөж байгаа эсэхийг таахгүй; хөдөлгөөний чиглэл, хурд, эргэлтийг оноодоггүй.
5. **GIF/WebM** — GIF нь бодит олон кадртай; WebM зөвхөн MediaRecorder дэмжсэн орчинд; Safari-д PNG/GIF fallback.
6. **Worker** — MediaPipe worker, search/stabilizer main thread; хурд нь төхөөрөмжөөс хамаарна. Headless хэмжилт нь утасны FPS биш.
7. **Бодит төхөөрөмж** — iPhone/Safari, Android камер, өөр гэрэл/зай/хувцасны сорил хийгдээгүй.
9. **Удаан төхөөрөмж** — нэг observation ~700ms байвал цонхны 10 кадр ~7 секунд болж, p=0.40 flicker 3 секундэд шилжих магадлал 27% (90–283ms-д 86–99%). Шилжилтийн нотолгоо (≥3 кадр) нь ийм хурдтай 3 секундэд багтахгүй.
10. **Domain gap** — holdout strict Top-1 0/9, Top-3 2/9 (`3667cd8`); scoring-ийн шинж өөрчлөгдөөгүй. Dab/Gangnam/Ice-ийг таних нь дутуу (`docs/metrics.md`, Фаз 2).
11. **shoulderTilt (B2)** — каталогийн 22 лавлахын 21 нь ±1-д наалдсан. Засвар `exp/b2-shoulder-tilt` салбарт байгаа; holdout-ийн non-regression хангаагүй (MRR 0.173 → 0.143) тул `fix/master-plan`-д нэвтрээгүй (`docs/metrics.md`).
8. **t-pose** — fursuit эхээс pose landmark гарсангүй тул хасагдсан. `planking` одоо бодит bookstore эхээр бэлэн.

## Судалгааны эх сурвалж

- MetaMeme — https://aclanthology.org/2025.naacl-srw.35/ · https://github.com/BenLambright/Meme-template-classification
- Imgflip API — https://imgflip.com/api (зөвхөн 100 загвар; дахин нийтлэх эрх өгөхгүй)
- Wikimedia Commons API — https://commons.wikimedia.org/w/api.php
- MediaPipe Face/Hand/Pose Landmarker — https://ai.google.dev/edge/mediapipe/solutions/vision
- GitHub Pages — https://docs.github.com/en/pages
- Жишээ архитектур — https://github.com/umaarmirzaa/meme-mirror · https://github.com/kristelTech/make_me_a_meme

Асуудал, эрхийн мэдэгдэл: GitHub issue эсвэл `public/attribution.html` дээрх эх сурвалжаар холбогдоно уу.
