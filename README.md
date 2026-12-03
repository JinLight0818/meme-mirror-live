# Meme Mirror — камерын өмнөх мем

**Веб:** https://jinlight0818.github.io/meme-mirror-live/  
**Репо:** https://github.com/JinLight0818/meme-mirror-live  
**Deploy:** ![Pages](https://github.com/JinLight0818/meme-mirror-live/actions/workflows/pages.yml/badge.svg)

Камерын өмнө хөдлөхөд таны нүүр, гар, биеийн байрлалтай хамгийн ойр мемийг хажууд нь харуулах, бүх боловсруулалтыг браузер дотор хийх статик веб.

![Meme Mirror-ийн ажиллагаа](docs/demo.gif)

> Дээрх GIF нь **Chrome-ийн fake camera**-д `N3S 7413` зургийг видео болгон өгсөн туршилт. Хүний амьд вебкамер биш; зургийн зөвшөөрөл, лиценз attribution хуудсанд байна. Бодит хүний дуурайлтын бичлэг энэ репод байхгүй.

## Юу ажиллаж байна

- **Мемээ ол** — камерын урсгалаас нүүр, гар, биеийн байрлалыг гаргаж, каталогийн лавлах шинжтэй харьцуулна. Идэвхтэй мем нь ойролцоо өрсөлдөгчтэйгээ сэгсрэхгүйн тулд тодорхой хугацаанд тогтворжсоны дараа солигдоно. Хажууд нь зураг, нэр, «Яагаад таарсан» гэсэн нэг мөр, `71/100` хэлбэрийн **төстэй байдлын оноо** гарна. Дараагийн хоёр тохирлыг нээж харна.
- **Мемийг дуурай** — нэг мем үзүүлж, «Бэлэн» товчны дараа 3 секундын бэлтгэл, 5 секундын дуурайлт авна. Хамгийн сайн агшин, нэг сайжруулах зөвлөмж, зорилтот мемтэй зэрэгцсэн кадрыг үзүүлнэ. Ойрхон үед нэг мемийг дахин дахин сонгохгүй.
- **Хоёр хүн** — камерт хоёр хүн байвал тусдаа түр зуурын ID-аар хянаж, хоёр дүртэй `American Gothic` загварыг хоёр талын байрлалтай харьцуулна. Хоёр хүний дүр/panel-ийг зураг дээр тодруулна.
- **Web Worker** — MediaPipe Face/Hand/Pose inference нь `vision-worker` дотор ажиллана; worker дэмжихгүй/ачаалагдахгүй үед main-thread fallback. UI-ийн тооцоолол, preview FPS хэвээр.
- **Камергүй турших** — зөвшөөрөлтэй жишээ зургаар эсвэл өөрийн зургаар ижил хайлтын кодыг ажиллуулна. Зураг сервер рүү илгээгдэхгүй.
- **PNG + WebM экспорт** — PNG нь таны агшин ба зорилтот мемийг нэг зураг болгоно. WebM нь зөвхөн 5 секундын камерын оролдлогыг `MediaRecorder`-оор бодитоор бичнэ; формат/өргөтгөлийг худлаа солихгүй. GIF байхгүй.
- Камер зөвхөн товчны дараа асна. Микрофон хэзээ ч хүсэхгүй. Таб нуугдах, камер солих, горим солих, «Камер унтраах» үед track, timer, overlay, recorder, түр зураг цэвэрлэгдэнэ. Камер автоматаар дахин асахгүй.

## Тоонууд (2026-12-04)

| Хэмжигдэхүүн | Утга |
|---|---:|
| Камерт бэлэн, нийтэлсэн өөр template ID | **18** |
| Бэлтгэсэн, эрх нь шалгагдсан загвар | 19 |
| Нийтэлсэн panel / reference | 19 / 18 |
| Татсан, шалгасан эх файл | 19 |
| Давхардал нэгтгэсэн мөр | 0 |
| Шийдэгдээгүй давхардлын хос | 0 |
| Imgflip-ийн эрх тодорхойгүй нэр дэвшигч (нийтлээгүй) | 100 |
| 1000-ийн зорилтоос зөрүү | **982** |

Энэ бол **туршилтын хувилбар**. «1000 файл татсан» гэж ажлыг хаа агүй; программ өөрөө `public/data/index.json`, `data/report.json`-оос дээрх тоог гаргадаг. Нийтэлсэн ID:

```text
american-gothic, batmanning, cheek-heart, dab, einstein-tongue, facepalm,
gangnam-style, heart-hands, hide-the-pain-harold, ice-bucket-challenge,
merkel-raute, mic-drop, owling, planking, shrug, slav-squat, tebowing, voguing
```

`t-pose` эх нь эрх, лицензийн шалгалтад тэнцсэн ч fursuit хувцасны full-body pose landmark хангалттай гарсангүй тул **камерт бэлэн тоонд ороогүй**. Хиймэл координат зохиож, худал «бэлэн» гэж тэмдэглээгүй. `hide-the-pain-harold` нь мемын баатар Андраш Аратогийн **өөр, зөвшөөрөлтэй хөрөг**; анхны сток кадр биш гэдгийг `notes`-д бичсэн. `american-gothic` нь public-domain уран зураг бөгөөд хоёр хүний позын загвар.

### Яагаад 1000 болоогүй вэ?

1000 гэдэг нь «1000 файл» биш: ялгаатай ID, батлагдсан эх, ашиглах боломжтой зураг, шийдэгдсэн давхардал, бодит лавлах шинж, нийтлэх үндэслэл бүгд таарсан мем байх ёстой. Одоогийн эх сурвалжийн бодит хязгаар:

- Wikimedia Commons-ийн мем/поз-ын категориуд, 35 source candidate, 19 эх. Ихэнх алдартай мемийн эх зураг нь зохиогчийн эрхтэй, эсвэл зөвхөн fair-use screenshot.
- Imgflip-ийн албан ёсны API зөвхөн 100 загвар буцаадаг; API нь зургийг дахин нийтлэх эрх өгдөггүй. Тэдгээрийг `data/candidates/imgflip_top100.json`-д «эрх тодорхойгүй нэр дэвшигч» болгон хадгалсан, вебт оруулаагүй.
- A1-ийн нэр илрүүлэлт 2,330 MetaMeme/Imgflip нэр олсон ч эдгээр нь **нэр**; зургийн нийтлэх эрхгүй. 35 эх нэр дэвшигчээс 19 нь эрх/файл/давхардлын шат дамжсаны дараа үлдсэн.
- Нэг зургийн 30 орчуулга, augmentation, placeholder, зөвхөн линк, эвдэрсэн холбоосыг тооцохгүй. Тиймээс 1000 хүрэхэд шаардлагатай ~982 эхийн **эрх, давхардлын шийдвэр, эсвэл камерт харагдах лавлах шинж** дутуу байна.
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
npm run catalog:benchmark  # catalog benchmark (optional)
npm test                   # TypeScript unit tests
npm run test:python        # Python pipeline tests (35)
npm run test:e2e           # production build + browser smoke
node tests/fake-camera-e2e.mjs     # real video path with fake camera
node tests/two-person-e2e.mjs      # American Gothic scene path
```

## Хэрхэн харьцуулдаг вэ

Камер болон каталог хоёул **нэг `FEATURE_MODEL`** (`mediapipe-tasks-1.2.3/features-4`) болон нэг `src/signals.json` ашиглана. Python нь зураг бэлтгэхэд, браузер нь амьд камерт ажиллана; лавлах шинжийг Python дахин бичихгүй, Chrome доторх ижил TypeScript кодоор гаргана.

- Нүүр: инээмсэглэл, амны нээлт, хөмсөг, нүдний нээлт, уруул, толгойн хазайлт. MediaPipe blendshape + геометр.
- Гар-нүүр: долоовор/дунд хуруу, алганы төвөөс шанаа, ам, эрүү, чих, дух, хамар хүртэлх зайг нүүрний өргөнөөр нормчилно. «Хуруу шанаанд», «ам руу», «чихэнд», «эрүүнд» гэж тусад нь.
- Бие: мөр, тохой, бугуй, ташаа, өвдөг, шагай. Өнцөг, хазайлт, мөрний төв ба харагдах масштабаар нормчилсон зай. Сууж/тайрагдсан үед хөл харагдахгүй нь «буруу» биш; зөвхөн хөл шаардсан мем хүчтэй тохирол болохгүй.
- Хоёр гар нийлсэн, нэг гар хажуу тийш, гар толгойд, бие хэвтээ, өвдөг бөхийсөн зэрэг вирусын позуудад зориулсан шинж.
- Толин тусгал: directional `lean`, `headTilt`, `shoulderTilt`-ийг хоёр чиглэлээр туршиж, хамгийн сайн тохирлыг авна. Preview болон тооцооны координатыг тусдаа шалгана.
- Итгэл: `similarity` (хэр ойр), `coverage` (хичнээн шаардлагатай шинж харагдав), `quality` (илрүүлэлтийн чанар) гэсэн 3 тусдаа хэмжигдэхүүн. Илрээгүй шаардлагатай шинж байвал coverage шийтгэгдэж, зөвхөн ам харагдсанаар хоёр гар шаардсан мем түрүүлэхгүй. Оноо нь **магадлал биш**; UI дээр «төстэй байдлын оноо X/100» гэж бичнэ.
- Тогтвортой байдал: шинэ тэргүүлэгч 650ms тогтворжсон, өмнөхөөс 5+ оноо илүү, 800ms cooldown өнгөрсний дараа л солигдоно. Хүн кадраас гарвал 900ms дараа цэвэрлэнэ. Хуучин кадр шинэ үр дүнг дарж бичихгүй; кадрууд дараалалд хуримтлагдахгүй.
- **Дараалсан хоёр алхам** (`SequenceRecognizer`) ба **хоёр хүний scene** (`PersonTracker`, `scene.ts`) код, unit test-тэй. Нийтэлсэн каталогт одоогоор **нэг ч ordered-panel эх байхгүй**; тиймээс тоглоомын дараалсан горимыг бодит мемээр ажиллуулсан гэж хэлэхгүй. `American Gothic` л бодит хоёр хүний загвар.

## Тестийн бодит үр дүн

| Шалгалт | Үр дүн |
|---|---|
| `npm test` | **126/126 OK**, 1 benchmark тест skip |
| `npm run test:python` | **35/35 OK** |
| `catalog:verify` | 18 нийтлэгдсэн мем, 19 panel, license/attribution/preview OK; 982-ын зөрүү warning |
| Browser E2E | 18 template; demo Merkel **71/100**; mimic **72/100**; 390×844 layout OK; camera cleanup OK |
| Fake camera live | Merkel-Raute **69/100**; video track live; worker runtime; stop → `srcObject=null` |
| Two-person E2E | American Gothic **70/100**, `man 78/100`, `woman 62/100`, 2 panel highlight, 2 хүн chip |
| Web Worker | `vision=worker`, backend CPU, preview 15 FPS, inference 5 FPS, эхний тохирол 0.7 сек (headless fake camera) |
| WebM | Final fake-camera export: 102,472 байт, EBML `1a45dfa3`; Chrome 157 MediaRecorder, MIME/сэтгэгдэл шалгагдсан |
| PNG | 752,233 байт, `89504e470d0a1a0a` PNG гарын үсэг; зөвхөн товчны дараа browser дотор |

**Хүний амьд вебкамер/100 хүний сорил хийгдээгүй.** Хүний зөвшөөрөлтэй бичлэг байхгүй тул Top-1/Top-3, ангиллын үр дүнг зохиогоогүй. Бүх баталгаа нь: фото лавлах + browser extraction, fake camera видео, синтетик landmark/sequence/scene тест, file upload scene тест. Хүний дуурайлтын протоколыг тусад нь хийх шаардлагатай.

## GitHub Pages

`.github/workflows/pages.yml` нь `main` руу push бүрд `npm ci → npm test → test:python → build → catalog:verify → Pages artifact → deploy` хийнэ. Репогийн нэр `meme-mirror-live` тул production base path `/meme-mirror-live/`. JS, CSS, WASM, model, worker, индекс, WebP бүгд ижил дэд зам дор байгааг `npm run preview`, browser E2E, fake-camera E2E болон live HTTPS шалгалтаар батална.

## Attribution, лиценз

- `public/attribution.html` — мем бүрийн зохиогч, лиценз, эх хуудас, checked date, өөрчлөлт; 6 жишээ зургийн attribution.
- `public/data/index.json` — машинд уншигдах attribution, `rightsBasis`, `references`, `panels`, `roles`.
- `data/report.json` — тоо, хасагдсан шалтгаан, dedupe audit, schema fingerprint.
- `NOTICE.md` — код MIT, зургийн лиценз тусдаа, MediaPipe Apache-2.0.
- Бүрэн эх зургийг `public/`-д тавихгүй; зөвхөн 720px WebP preview, 320px thumb. CC BY/CC BY-SA preview-ийг attribution-той нийтэлнэ.

## Хязгаарлалт

1. **Каталог 18** — 1000 биш; яг 982 зөрүү. Шалтгааныг дээрх ба `data/report.json`-оос харна.
2. **Дараалсан хоёр алхамт нийтлэгдсэн мем байхгүй** — `SequenceRecognizer` код/тест байгаа ч бодит эх ороогүй; UI hook идэвхгүй.
3. **Хоёр хүн** — зөвхөн `American Gothic`; хоёр хүний биеийн pose биш, нүүр/толгойн шинжээр; биеийн бүтэн relational геометрийг бодит хүний хоёр хүнээр туршаагүй.
4. **Нэг агшин** — байрлал өөрчлөгдөж байгаа эсэхийг таахгүй; хөдөлгөөний чиглэл, хурд, эргэлтийг оноодоггүй.
5. **WebM** — зөвхөн Chrome/MediaRecorder дэмжсэн орчинд; Safari-д PNG fallback. GIF байхгүй.
6. **Worker** — MediaPipe worker, search/stabilizer main thread; хурд нь төхөөрөмжөөс хамаарна. Headless хэмжилт нь утасны FPS биш.
7. **Бодит төхөөрөмж** — iPhone/Safari, Android камер, өөр гэрэл/зай/хувцасны сорил хийгдээгүй.
8. **t-pose** — fursuit эхээс pose landmark гарсангүй тул хасагдсан. `planking` одоо бодит bookstore эхээр бэлэн.

## Судалгааны эх сурвалж

- MetaMeme — https://aclanthology.org/2025.naacl-srw.35/ · https://github.com/BenLambright/Meme-template-classification
- Imgflip API — https://imgflip.com/api (зөвхөн 100 загвар; дахин нийтлэх эрх өгөхгүй)
- Wikimedia Commons API — https://commons.wikimedia.org/w/api.php
- MediaPipe Face/Hand/Pose Landmarker — https://ai.google.dev/edge/mediapipe/solutions/vision
- GitHub Pages — https://docs.github.com/en/pages
- Жишээ архитектур — https://github.com/umaarmirzaa/meme-mirror · https://github.com/kristelTech/make_me_a_meme

Асуудал, эрхийн мэдэгдэл: GitHub issue эсвэл `public/attribution.html` дээрх эх сурвалжаар холбогдоно уу.
