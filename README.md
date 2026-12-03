# Meme Mirror — камерын өмнөх мем

**Веб:** https://jinlight0818.github.io/meme-mirror-live/  
**Репо:** https://github.com/JinLight0818/meme-mirror-live  
**Deploy:** ![Pages](https://github.com/JinLight0818/meme-mirror-live/actions/workflows/pages.yml/badge.svg)

Камерын өмнө хөдлөхөд таны нүүр, гар, биеийн байрлалтай хамгийн ойр мемийг хажууд нь харуулах, бүх боловсруулалтыг браузер дотор хийх статик веб.

![Meme Mirror-ийн ажиллагаа](docs/demo.gif)

> Дээрх GIF нь **Chrome-ийн fake camera**-д `N3S 7413` зургийг видео болгон өгсөн туршилт. Хүний амьд вебкамер биш; зургийн зөвшөөрөл, лиценз attribution хуудсанд байна. Бодит хүний дуурайлтын бичлэг энэ репод байхгүй.

## Юу ажиллаж байна

- **Мемээ ол** — камерын урсгалаас нүүр, гар, биеийн байрлалыг тасралтгүй гаргаж, каталогийн лавлах шинжтэй харьцуулна. Inference нь Web Worker дотор; worker ачаалагдахгүй үед л main-thread fallback ажиллана. Зөвхөн нэг кадр боловсруулж, хоцорсон кадрыг хаяна. Идэвхтэй мем нь ойролцоо өрсөлдөгчтэйгээ сэгсрэхгүйн тулд тодорхой хугацаанд тогтворжсоны дараа солигдоно. Хажууд нь зураг, нэр, «Яагаад таарсан» гэсэн нэг мөр, «төстэй байдлын оноо 60/100» хэлбэрийн оноо гарна. Дараагийн хоёр тохирлыг нээж харна.
- **Мемийг дуурай** — нэг мем үзүүлж, «Бэлэн» товчны дараа 3 секундын бэлтгэл, 5 секундын дуурайлт авна. Хамгийн сайн агшин, нэг сайжруулах зөвлөмж, зорилтот мемтэй зэрэгцсэн кадрыг үзүүлнэ. Ойрхон үед нэг мемийг дахин дахин сонгохгүй.
- **Камергүй турших** — зөвшөөрөлтэй жишээ зургаар эсвэл өөрийн зургаар ижил хайлтын кодыг ажиллуулна. Зураг сервер рүү илгээгдэхгүй.
- **PNG экспорт** — зөвхөн хэрэглэгч товч дарсны дараа таны агшин ба зорилтот мемийг нэг PNG болгож татна. GIF/WebM экспорт одоогоор байхгүй.
- Камер зөвхөн товчны дараа асна. Микрофон хэзээ ч хүсэхгүй. Таб нуугдах, камер солих, горим солих, «Камер унтраах» үед track, timer, overlay, ImageBitmap, worker pending, түр URL цэвэрлэгдэнэ. Камер автоматаар дахин асахгүй.

## Тоонууд (2026-12-03)

| Хэмжигдэхүүн | Утга |
|---|---:|
| Камерт бэлэн, нийтэлсэн өөр template ID | **6** |
| Бэлтгэсэн, эрх нь шалгагдсан мөр | 7 |
| Нийтэлсэн panel | 6 |
| Татсан, шалгасан эх файл | 7 |
| Давхардал нэгтгэсэн мөр | 0 |
| Шийдэгдээгүй давхардлын хос | 0 |
| Imgflip-ийн эрх нь тодорхойгүй нэр дэвшигч (нийтлээгүй) | 100 |
| 1000-ийн зорилтоос зөрүү | **994** |

Энэ бол **туршилтын хувилбар**. «1000 файл татсан» гэж ажлыг хаа агүй; программ өөрөө `public/data/index.json`, `data/report.json`-оос дээрх тоог гаргадаг. Яг одоогийн 6 ID:

`merkel-raute`, `ice-bucket-challenge`, `tebowing`, `owling`, `dab`, `gangnam-style`.

`planking` эх файл нь эрх, лицензийн шалгалтад тэнцсэн ч хэвтээ биеийн pose landmark хангалттай гарсангүй тул **камерт бэлэн тоонд ороогүй**. Хиймэл координат зохиож, худал «бэлэн» гэж тэмдэглээгүй.

### Яагаад 1000 болоогүй вэ?

1000 гэдэг нь «1000 файл» биш: ялгаатай ID, батлагдсан эх, ашиглах боломжтой зураг, шийдэгдсэн давхардал, бодит лавлах шинж, нийтлэх үндэслэл бүгд таарсан мем байх ёстой. Одоогийн эх сурвалжийн бодит хязгаар:

- Wikimedia Commons-ийн мем-категориуд, 400 орчим метадата мөр, 7 сонгосон эх. Ихэнх алдартай мемийн эх зураг нь зохиогчийн эрхтэй, эсвэл зөвхөн fair-use screenshot.
- Imgflip-ийн албан ёсны API зөвхөн 100 загвар буцаадаг; API нь зургийг дахин нийтлэх эрх өгдөггүй. Тэдгээрийг зөвхөн `data/candidates/imgflip_top100.json`-д «эрх тодорхойгүй нэр дэвшигч» болгон хадгалсан, вебт оруулаагүй.
- MetaMeme судалгаанд 2,059 Imgflip загвар дурдагддаг ч репо/өгөгдөлд нь бүх зургийн нийтлэх эрх байхгүй.
- Нэг зургийн 30 орчуулга, augmentation, placeholder, зөвхөн линк, эвдэрсэн холбоосыг тооцохгүй гэж шийдсэн. Тиймээс 1000 хүрэхэд шаардлагатай ~994 эхийн **эрх, давхардлын шийдвэр, эсвэл камерт харагдах лавлах шинж** дутуу байна.
- Хуулийн хувьд эргэлзээтэй «public domain» шошгыг автоматаар хүлээж авахгүй. Жишээ нь Commons дээрх Drake Hotline Bling файл «Public domain» гэсэн ч тайлбар нь эрхийг гуравдагч этгээдэд хамааруулж байсан тул **review-needed** болж, каталогт ороогүй.

Илүү их эх сурвалж нэмэхэд `data/curated_sources.json`-д эх нэмээд `npm run catalog:build` ажиллуулна. 1000 болгохын тулд зөвшөөрөлтэй эх сурвалж эсвэл эрх эзэмшигчийн зөвшөөрөл шаардлагатай; код нь тэр өгөгдлийг шууд боловсруулах бэлэн.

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

PowerShell:

```powershell
$env:BASE_PATH="/another-repo/"
npm run build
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
2. Зөвхөн зөвшөөрөгдсөн лицензтэй файлыг `data/raw/sources/` руу татна (энэ фолдер gitignored; бүрэн эх зураг нийтлэгдэхгүй).
3. SHA-256 + 8×8 DCT pHash (full, mirror, 90/75/55% центр crop) + хилийн тохиолдлын review HTML-ээр давхардлыг шалгана.
4. `scripts/extract-features.mjs` нь **браузер дахьтай яг ижил** `extractObservation()` кодыг Chrome дотор ажиллуулж лавлах шинж гаргана.
5. 720px WebP preview, 320px thumb, `public/data/index.json`, `public/attribution.html`, `data/report.json` үүсгэнэ.

Дараах командуудыг тусдаа ажиллуулж болно:

```bash
npm run catalog:fetch      # metadata + source download
npm run catalog:features   # browser extraction only
npm run catalog:build -- --skip-fetch   # cached sources/features
npm run catalog:review     # unresolved dedupe pairs + review page
npm run catalog:verify     # index, license, preview, attribution, count
npm test                   # TypeScript unit tests (32)
npm run test:python        # Python pipeline tests (14)
npm run test:e2e           # production build + fake camera + worker/runtime/privacy E2E
```

Таталт тасарвал `catalog:fetch` кэшээс үргэлжлүүлнэ. Шинэ эх нэмэхдээ `curated_sources.json`-д `templateId`, `file`, `name`, `categories`, `required` зэргийг бөглөнө; `required` нь зөвхөн тухайн мемд үнэхээр харагдах ёстой шинж байх ёстой.

## Хэрхэн харьцуулдаг вэ

Камер болон каталог хоёул **нэг `FEATURE_MODEL`** (`mediapipe-tasks-1.2.3/features-3`) болон нэг `src/signals.json` ашиглана. Python нь зураг бэлтгэхэд, браузер нь амьд камерт ажиллана; лавлах шинжийг Python дахин бичихгүй, Chrome доторх ижил TypeScript кодоор гаргана.

- Нүүр: инээмсэглэл, амны нээлт, хөмсөг, нүдний нээлт, уруул, толгойн хазайлт. MediaPipe blendshape + геометр.
- Гар-нүүр: долоовор/дунд хуруу, алганы төвөөс шанаа, ам, эрүү, чих, дух, хамар хүртэлх зайг нүүрний өргөнөөр нормчилно. «Хуруу шанаанд», «ам руу», «чихэнд», «эрүүнд» гэж тусад нь.
- Бие: мөр, тохой, бугуй, ташаа, өвдөг, шагай. Өнцөг, хазайлт, мөрний төв ба харагдах масштабаар нормчилсон зай. Бүтэн бие харагдахгүй бол зөвхөн хөл шаардсан мем хүчтэй тохирол болохгүй; ширээний ард суусан хүний хөлийг «буруу» гэж оноохгүй.
- Хоёр гар нийлсэн (Merkel-Raute), нэг гар хажуу тийш (Dab), гар толгойд (Tebowing), бие хэвтээ (Planking) зэрэг вирусын позуудад зориулсан тусдаа шинж.
- Толин тусгал: directional `lean`, `headTilt`, `shoulderTilt`-ийг хоёр чиглэлээр туршиж, хамгийн сайн тохирлыг авна. Preview болон тооцооны координатыг тусдаа шалгана.
- Итгэл: `similarity` (хэр ойр), `coverage` (хичнээн шаардлагатай шинж харагдав), `quality` (илрүүлэлтийн чанар) гэсэн 3 тусдаа хэмжигдэхүүн. Илрээгүй шаардлагатай шинж байвал coverage шийтгэгдэж, зөвхөн ам харагдсанаар хоёр гар шаардсан мем түрүүлэхгүй. Оноо нь **магадлал биш**; UI дээр «төстэй байдлын оноо X/100» гэж бичнэ.
- Тогтвортой байдал: шинэ тэргүүлэгч 650ms тогтворжсон, өмнөхөөс 5+ оноо илүү, 800ms cooldown өнгөрсний дараа л солигдоно. Хүн кадраас гарвал 900ms дараа цэвэрлэнэ. Хуучин кадр шинэ үр дүнг дарж бичихгүй; кадрууд дараалалд хуримтлагдахгүй.
- Хоёр алхамт Drake маягийн дараалал, олон дүр, GIF/WebM экспорт нь энэ хувилбарт **байхгүй**. Үүнийг «хийсэн» гэж тэмдэглээгүй.

## Тестийн бодит үр дүн

Энэ орчинд ажиллуулсан:

| Шалгалт | Үр дүн |
|---|---|
| `npm test` | 32/32 OK |
| `npm run test:python` | 14/14 OK |
| `npm run catalog:verify` | 6/6 индекс, preview, license, attribution OK; 994 зөрүүг warning-оор мэдээлсэн |
| `npm run test:e2e` | `browser-smoke` OK; `fake-camera-e2e` OK; `runtime-e2e` OK (94–95 GET, 0 POST, 0 WebSocket). Worker inference, main-thread fallback, stop/hidden cleanup, camera denied/not-found, model fetch failure, lazy PNG export, mobile 390×844/landscape 844×390 emulation, production subpath asset/content шалгалт. |
| Fake camera live | Chrome 157 + 640×480 Y4M fixture; Merkel-Raute 60/100; camera-ready **0.9 сек**, first match **1.7 сек** (ачаалсан орчин, cold) |
| Worker vs main | preview 15 FPS vs 9–11; inference p50 79–83ms vs 92–157ms; p95 141–149ms vs 115–281ms; rAF 60 vs 20–23; 12 сек дэх long task 0–117ms vs 9.9–11.0 сек. Дэлгэрэнгүй: `docs/browser-runtime.md` |
| Live HTTPS | `https://jinlight0818.github.io/meme-mirror-live/` дээр fake camera-аар **Merkel-Raute 60/100**, console error 0; model, WASM, WebP бүгд 200 |
| PNG экспорт | `meme-mirror-merkel-raute.png`, 752,102 байт, `89 50 4E 47` PNG гарын үсэг; зөвхөн товчны дараа browser дотор үүссэн |
| Performance (headless) | Суурь: preview 9–11 FPS, inference 4–11 FPS, p50 92–157ms, p95 115–281ms. A5 Worker: preview 15 FPS, inference 9 FPS, p50 79–83ms, p95 141–149ms, rAF 60 FPS, long tasks ~0. Input 640px; headless SwiftShader, утасны бодит FPS биш. |

**Хүний дуурайлтын 100 сорил хийгдээгүй.** Хүний зөвшөөрөлтэй бичлэг энэ орчинд байхгүй тул Top-1/Top-3, ангилал тус бүрийн үр дүнг зохиогоогүй. Локал материал ирвэл `npm run eval:mimic -- --manifest <manifest.json> --consent-confirmed` ажиллуулна (`data/eval/README.md`, нэг клип = нэг trial). Оронд нь:
- синтетик landmark/feature unit тест;
- каталогийн зургийг өөрөө хайлгасан demo;
- өөр хүний ижил позтой зургийг fake camera-аар оруулсан live pipeline тест;
- хоосон fake camera-аар «Нүүрээ камерт харуулна уу» төлөв, алдаа, cleanup тест.

Хүний сорил хийхэд `README`-ийн аргачлалын дагуу зөвшөөрөлтэй бичлэг, тусдаа calibration/test багц, урьдчилан тэмдэглэсэн зорьсон/зөвшөөрөгдсөн өөр хариу хэрэгтэй.

## Камергүй турших

`Камергүй турших` товч нь 4 зөвшөөрөлтэй жишээ зураг (`public/samples/`) болон хэрэглэгчийн сонгосон зургийг ижил `extractObservation()` + `searchCatalog()` руу дамжуулна. Жишээ зургууд нь каталогийн мемүүдээс **өөр кадр**; гол зорилго нь камергүй хүнд pipeline-ийг туршуулах. Эдгээр нь хүний бичлэг биш.

## Нууцлал ба сигнал

- Видео, кадр, хүний нүүр сервер рүү явахгүй. Серверт зөвхөн статик HTML/JS/WASM/model/WebP/JSON байна.
- API key, нэвтрэлт, төлбөртэй AI, analytics, microphone байхгүй.
- MediaPipe model/WASM нь өөрийн домэйнээс ачаалагдана; нэг cold ачаалалтад браузер нэг WASM хувилбар (14.7 MB) + 3 model (17.4 MB) + JS/CSS/index (~1.5 MB) татна, нийт ~33 MB. Ижил WASM-ийг task бүрд дахин татахгүйгээр fetch cache нэгтгэнэ; дараа нь browser cache.
- Хүний хэн болох, нас, хүйс, үндэс угсаа, зан чанар, дотоод сэтгэл хөдлөлийг танихгүй. Зөвхөн геометр шинж.
- Хуудас нээхэд 1000 зураг татахгүй: эхлээд 3 жишээ, дараа нь идэвхтэй үр дүн + дараагийн жижиг thumb-ууд л ачаалагдана. Индекс нь бүх preview-ийг агуулахгүй, зөвхөн замыг агуулна.

## GitHub Pages

`.github/workflows/pages.yml` нь `main` руу push бүрд:

1. `npm ci`
2. `npm run build` (MediaPipe asset-уудыг checksum-той татна)
3. `npm test`, `npm run test:python`, `npm run catalog:verify`
4. `actions/upload-pages-artifact` + `actions/deploy-pages`

Репогийн нэр `meme-mirror-live` тул production base path нь `/meme-mirror-live/`. JS, CSS, WASM, model, worker, индекс, WebP бүгд ижил дэд зам дор байгааг `npm run preview` болон e2e шалгана. Хэрэв репо нэр өөр бол `BASE_PATH` тохируулна.

## Каталогийн бүтэц ба attribution

- `data/curated_sources.json` — гараар сонгосон эх файл, template ID, поз, шаардлагатай шинж.
- `data/report.json` — programaар гаргасан тоо, хасагдсан шалтгаан, unresolved pairs.
- `data/dedupe_calibration.json` — ижил/өөр хосуудын pHash зай, threshold-ийн үндэслэл.
- `public/data/index.json` — вебийн хайлтын индекс; зөвхөн эрх нь батлагдсан, камерт бэлэн мөр.
- `public/data/catalog-report.json` — нийтэд нээлттэй тооны тайлан.
- `public/attribution.html` — мем бүрийн зохиогч, лиценз, эх хуудас, өөрчлөлт, шалгасан огноо, жишээ зургуудын attribution.
- `public/media/*.webp` — зөвхөн 720px preview/320px thumb; бүрэн эх зураг репод байхгүй.
- Код: MIT (`LICENSE`). Зургийн лиценз тусдаа (`NOTICE.md`); индекс дэх `attribution`, `rightsBasis` талбараас харна.

Лицензийн шалгалт: CC0/Public Domain/CC BY/CC BY-SA-г л автоматаар нээлттэй гэж үзнэ. NC, ND, GFDL-only, эсвэл лиценз ба тайлбар зөрчилтэй мөрийг **blocked/review-needed** болгож, каталогт оруулахгүй. Attribution шаардлагатай бүх эх дээр зохиогч, лиценз, эх хуудас, өөрчилсөн эсэхийг бичнэ.

## Browser runtime-ийн дэлгэрэнгүй

Worker архитектур, interface, хэмжилтийн хүснэгт, E2E ба хүний үнэлгээний заавар: [`docs/browser-runtime.md`](docs/browser-runtime.md).

## Хязгаарлалт

1. **Каталог 6** — 1000 биш. Дэлгэрэнгүй шалтгаан, яг 994 зөрүүг дээрх ба `data/report.json`-оос харна.
2. **Нэг хүн** — хоёр хүн, хоёр дүр, харилцан заах/харах горим байхгүй. Илрүүлэлт нь хамгийн том нүүр/биеийг сонгоно.
3. **Статик нэг агшин** — байрлал өөрчлөгдөж байгаа эсэхийг таахгүй. Drake шиг заавал дараалсан хоёр алхамт мем, хөдөлгөөний чиглэл одоогоор дэмжигдэхгүй.
4. **PNG only** — GIF/WebM экспорт байхгүй. PNG нь зөвхөн товчны дараа, browser дотор үүснэ.
5. **Worker inference** — MediaPipe нь `OffscreenCanvas` бүхий classic worker дотор; нэг кадр л in-flight, хоцорсон кадр хаягдана. Worker ачаалагдахгүй эсвэл дэмжигдэхгүй үед main-thread fallback. Input 360–640px, adaptive 90–280ms interval, hand cadence 2–4.
6. **Бодит төхөөрөмж** — энэ орчинд зөвхөн Chrome 157 headless + fake camera. iPhone/Safari, Android-ийн бодит камер, өөр өнцөг/гэрэлд хийсэн хүний сорил байхгүй.
7. **Model load** — cold ~33 MB; удаан холболтод хэдэн секунд. Модель/WASM татагдахгүй бол ойлгомжтой error, spinner үлдэхгүй, камерын track цэвэрлэгдэнэ; demo мөн модель шаарддаг.
8. **Planking** — pose загвар хэвтээ биеийг бүрэн илрүүлж чадаагүй тул каталогт ороогүй. Үүнийг гараар «бэлэн» гэж тэмдэглээгүй.

## Судалгааны эх сурвалж

- MetaMeme судалгаа — https://aclanthology.org/2025.naacl-srw.35/
- MetaMeme репо — https://github.com/BenLambright/Meme-template-classification (2,059 Imgflip загвар; 100 зурагтай түүвэр; зургийн лиценз бүрэн биш)
- Imgflip API — https://imgflip.com/api (зөвхөн 100 загвар; дахин нийтлэх эрх өгөхгүй)
- Wikimedia Commons API — https://commons.wikimedia.org/w/api.php
- MediaPipe Face/Hand/Pose Landmarker — https://ai.google.dev/edge/mediapipe/solutions/vision
- GitHub Pages — https://docs.github.com/en/pages
- Жишээ архитектур — https://github.com/umaarmirzaa/meme-mirror, https://github.com/kristelTech/make_me_a_meme

Асуудал, эрхийн мэдэгдэл: GitHub issue эсвэл репогийн `attribution.html` дээрх эх сурвалжаар холбогдоно уу.
