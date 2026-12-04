# Хэмжилтийн тэмдэглэл

Энэ файл нь үе шат бүрийн **өмнөх / дараах** бодит хэмжилтийг бичнэ. Бүх утга дараах командуудаар гарсан; тоо зохиогоогүй.

**Чухал:** доорх бүх хэмжилт нь **headless Chrome + software GL (swiftshader) + Chrome fake camera (Y4M)** дээр хийгдсэн. Энэ нь бодит утас, GPU, эсвэл хүний дуурайлтын сорил **биш**. Үүнийг бодит хүний сорил гэж хэзээ ч нэрлэхгүй.

## Орчин

| Зүйл | Утга |
|---|---|
| Суурь | `main` @ `93e1c39`; ажлын салбар `fix/master-plan` |
| OS / CPU / RAM | Linux 7.0.0-43-generic, Intel Core 5 120U (12 урсгал), 14 GB |
| Node | v24.23.0 (`engines: >=24`) |
| Python | 3.12.16 — `.venv` (requirements.txt). Системийн `python3` нь 3.14 байсан тул `npm` скриптэд PATH-д `.venv/bin`-ийг урдаа тавьсан |
| Chrome | Google Chrome 157.0.8103.38, headless |
| Команд ажиллуулсан орчин | Linux bash. Windows PowerShell дээр бүрэн ажиллуулж шалгаагүй |
| Ачаалал | Энэ машин дээр бусад програм (browser, IDE) зэрэг ажилладаг; load average ~2.3–3.0. Хэмжилтийн дунд ачаалал өөрчлөгдөж болно |
| Fake camera | `/tmp/meme-mirror-fake-camera.y4m` (Merkel-Raute demo-ээс үүссэн, 640×480) |
| Patch | `meme-mirror-fix.patch` олдсонгүй (repo болон `~/` доор хайсан) → `git apply` хийгдээгүй. B1 засварыг өөрөө хийсэн |

## Үе шат 0 — суурь (`main` @ `93e1c39`)

| Шалгалт | Команд | Үр дүн |
|---|---|---|
| Тест | `npm test` | 162 passed, 2 skipped (benchmark, simulation — `BENCH=1`, `SIM=1`) |
| Typecheck | `npx tsc --noEmit` | алдаагүй |
| Build | `npm run build` | алдаагүй |
| Каталог | `npm run catalog:verify` | 25 мем, 25 reference, 26 panel; 975 дутуу (тайлагдсан) |
| Worker e2e | `npm run test:e2e:worker` | vision=worker, delegate=CPU, hands cadence 2; main-thread: featureMs mean 0.24 / p95 0.7; searchMs mean 0.42 / p95 1.7; stabilizeMs mean 0.04 / p95 0.1; inferMs mean 101.6 / p95 162.5 (n=32) |
| Hand cadence A/B | `npm run bench:hands` (1 ажиллуулалт) | every-1: mean 94.0, p95 117.3 (n=150); every-2: mean 74.9, p95 110.6 (n=160); **−20.3%** mean inferenceMs |
| Holdout (public, 9 фото) | `npm run eval:holdout` | Strict Top-1 **1/9**, Top-3 **2/9**; `facePresent=false` **7/9** клип |
| Каталогийн self-match | `npm run eval:self-match` | Top-1 **10/25 (40.0%)**, Top-3 **12/25 (48.0%)** |
| Live (fake camera, `?debug=1`) | `npm run measure:live` | vision=worker, backend=CPU, hand=on; inferInterval=280ms, input=480px; inferFps 4, previewFps 15; inferMs mean 135.1 / p95 197.7 (n=120); firstMatch 724 ms |
| Fake camera E2E | `npm run test:e2e:camera` | Merkel-Raute 78/100, live track OK |

## Үе шат 0 — B1 засвар: still зургийг IMAGE горимоор (`fix/master-plan`)

**Асуудал (B1).** Демо зураг, үнэлгээний зураг (`evaluateImage`) нь камерын кадртай адил **VIDEO** горимын landmarker-ээр боловсрогдож байсан. VIDEO горим нь дуудлагын хооронд tracking төлөвөө хадгалдаг тул өмнөх зургийн байрлал дараагийн зургийн үр дүнд нөлөөлнө.

**Засвар.** Still зургийг `runtime.detect(..., { still: true })` гэж дуудаж, worker болон main-thread аль алинд нь IMAGE горимын landmarker тусдаа бүрдэлээр боловсруулдаг болсон. Камерын tracking төлөв огт хөндөгдөхгүй. Тусдаа бүрдлийг эхний still дээр л үүсгэдэг тул камераар ажиллах үед нэмэлт санах ой ордоггүй. Catalog-ийг `extract.ts` IMAGE горимоор гаргадаг тул мөн ижил тохиргоо (2 хүн) ашиглана.

### Баталгаа: үр дүн нь өмнөх зургаас хамаарах ёсгүй

`tests/still-isolation-e2e.mjs`: 8 каталогийн лавлах зургийг урагшаа, дараа нь урвуу дарааллаар ажиллуулж, зураг бүрийн үр дүн тохирч байх ёстой. Worker болон main-thread горимд тус тус.

| Build | Worker | Main-thread |
|---|---|---|
| Суурь (`93e1c39`) | **FAIL** — 8-аас 5 зураг дарааллаас хамаарсан (жишээ: `gangnam-style` урагшаа `nae-nae`, урвуугаар `gangnam-style`) | **FAIL** — ижил 5 зураг |
| Засвар | **OK** — 0 өөрчлөлт | **OK** — 0 өөрчлөлт |

### Holdout: суурийн 1/9 нь дарааллаас хамаарсан байсан

Holdout 9 клипийг урагшаа ба урвуугаар, клип бүрт шинэ хуудас нээж ажиллуулав:

| Build | Дараалал | Strict Top-1 | Top-3 | MRR | Дарааллаас хамаарсан клип |
|---|---|---:|---:|---:|---|
| Суурь | урагш (бүртгэгдсэн) | **1/9** | 2/9 | 0.226 | 8 / 9 |
| Суурь | урвуу | **0/9** | 1/9 | 0.136 | |
| Засвар | урагш | **0/9** | 2/9 | 0.173 | 0 |
| Засвар | урвуу | **0/9** | 2/9 | 0.173 | |

**Дүгнэлт:** суурийн «1/9» тоо нь клипийн дарааллаас хамаарсан, буруу хэмжилт байсан. Дарааллаас хамаарахгүй анхны зөв тоо нь **0/9 Top-1, 2/9 Top-3, MRR 0.173**. Энэ нь «holdout муудсан» гэдэг нь суурийн тоо хэмжилтийн алдаанаас үүдсэн гэсэн үг; загварын чанар буурсан гэж баталж байгаа биш. Гэхдээ зөрүү нь клипийн түвшинд нэг клип (`ice-holdout-seth`: rank 1 → 2) гэдгийг тайлагнав.

### Self-match: мөн дарааллаас хамаарсан

25 каталогийн лавлах зургийг урагш, урвуу дарааллаар (клип бүр шинэ хуудсанд):

| Build | Дараалал | Top-1 | Top-3 | Дарааллаас хамаарсан лавлах |
|---|---|---:|---:|---:|
| Суурь | урагш | 10/25 | 12/25 | |
| Суурь | урвуу | 14/25 | 18/25 | **17 / 25** |
| Засвар | урагш | 22/25 | 22/25 | |
| Засвар | урвуу | 22/25 | 22/25 | **0 / 25** |

### Өмнөх / дараах хүснэгт

| Хэмжигдэхүүн | Суурь (`93e1c39`) | Засвар (`fix/master-plan`) | Тэмдэглэл |
|---|---:|---:|---|
| Self-match Top-1 | 10/25 урагш, 14/25 урвуу (40.0% / 56.0%) | **22/25 (88.0%)**, урагш ба урвуу хоёулаа | Суурийн тоо дарааллаас хамаарсан; засварын тоо хамаарахгүй |
| Self-match Top-3 | 12/25 урагш, 18/25 урвуу | **22/25 (88.0%)**, урагш ба урвуу хоёулаа | |
| Holdout Strict Top-1 | 1/9 урагш, 0/9 урвуу | **0/9**, урагш ба урвуу хоёулаа | Суурийн тоо дарааллаас хамаарсан; дээрх хүснэгтийг үз |
| Holdout Top-3 | 2/9 урагш, 1/9 урвуу | 2/9 урагш ба урвуу хоёулаа | |
| Holdout MRR | 0.226 урагш, 0.136 урвуу | 0.173 урагш ба урвуу хоёулаа | |
| Holdout `facePresent=false` | 7/9 | 7/9 | **B1-ийн нүүр илрээгүй асуудал holdout дээр засагдаагүй.** Нүүр илрэхгүй шалтгаан өөр (жижиг нүүр / детектор) — Phase 2-т судална |
| Still эхний хүсэлт (worker) | — | ~2.1 с (нэг удаагийн) | IMAGE бүрдэл үүсгэх. Дараагийн still ~100 мс |
| Still эхний хүсэлт (main-thread) | — | ~1.9 с (нэг удаагийн) | Дараагийн still ~85–113 мс |

### Камерын зам (засварын нөлөө байхгүй гэж хэмжсэн)

Live зам өөрчлөгдөөгүй. 3 удаагийн ажиллуулалт, суурь болон засвар хоёуланд нь:

| Хэмжигдэхүүн | Суурь (3 ажиллуулалт) | Засвар (3 ажиллуулалт) |
|---|---|---|
| inferMs mean | 120.4 / 132.0 / 131.6 | 130.5 / 112.7 / 113.9 |
| inferMs p95 | 186.6 / 233.9 / 215.1 | 222.4 / 165.8 / 175.1 |
| inferFps | 4 / 4 / 4 | 4 / 4 / 4 |
| previewFps | 15 / 15 / 15 | 15 / 15 / 15 |
| firstMatch, мс | 850 / 775 / 712 | 780 / 690 / 762 |

Хоёр бүлгийн хэлбэлзэл давхцаж байгаа тул **ялгаа мэдэгдэхгүй** гэж дүгнэв (headless, ачаалалтай машин).

### Worker e2e (`npm run test:e2e:worker`)

Засварын дараа энэ тест **2 удаа дараалан амжилтгүй** болсон: `hands ran on 15/31 frames; cadence 4 expects about 1/4`. Өмнө нь (суурь болон засвар дээр, бага ачаалалтай үед) cadence 2 гарч тест тэнцэж байсан.

Суурь build-ийг **яг мөн адил ачаалалтай** үед дахин ажиллуулахад мөн адил амжилтгүй болсон (`hands ran on 15/31 frames; cadence 4`). Тиймээс шалтгаан нь засвар биш, **ачаалал** дээр adaptive profile-ийн cadence өөрчлөгдөж, тестийн ratio-г гажуулж байгаа юм. Ачаалал буурсаны дараа засварын build тэнцсэн (`Worker/fallback E2E OK`). Тестийн шалгалтыг сулруулаагүй; adaptive profile-ийг Phase 3-т засах шаардлагатай.

### Hand cadence A/B (`npm run bench:hands`)

| Build | every-1: mean / p95 (n=150) | every-2: mean / p95 (n=160) | Хэмнэлт |
|---|---:|---:|---:|
| Суурь (1 ажиллуулалт) | 94.0 / 117.3 | 74.9 / 110.6 | −20.3% |
| Засвар (эцсийн build, 1 ажиллуулалт) | 95.7 / 118.4 | 76.3 / 118.6 | −20.2% |

Хэмнэлт нь хоёр build дээр ойролцоо. Live зам өөрчлөгдөөгүй тул B1 засварын нөлөө гэж үзэхгүй.

## Фаз 1–3 (2026-12-04)

Орчин: Linux, Node v24.23.0, Python 3.12.16 (`.venv`). Windows PowerShell дээр ажиллуулаагүй. Бүх «headless / fake camera» тоо нь бодит хүний сорил биш.

### Фаз 1 — `atan2` ба ханалтын шалгалт

| Байршил | Томьёо | Дүгнэлт |
|---|---|---|
| `features.ts` shoulderTilt | `atan2(R12.y−L11.y, (R12.x−L11.x)·aspect)` | **B2.** Камер руу харсан хүнд landmark 12 зургийн зүүн талд → ±180°, ханасан. Засвар: `exp/b2-shoulder-tilt` (доор). |
| `features.ts` headTilt | `atan2(263.y−33.y, (263.x−33.x)·aspect)` | Зөв. Нэр нь зургийн зүүн/баруун (image-space). Каталогт −0.524…+0.705, ханаагүй. |
| `features.ts` мөрний дараах `else if` (≈154) | `atan2(mouth.x−eyeMid.x, max(1e-6, eyeMid.y−mouth.y))` | **Үхсэн код.** `eyeMid` нь хоёр нүд байгаа үед л үүсдэг тул `else if` хэзээ ч биелэхгүй. Өөрчлөөгүй. |
| `features.ts` torsoAngle | `\|atan2(dx, max(1e-6, −dy))\|/(π/2)` | Босоо биед `−dy>0` тул зөв. Толгойгоороо эргэсэн биед 1.0 (90°-т зориуд хязгаарласан). |
| `ui/reference-guide.ts` | `atan2(target)−atan2(source)` | Эргэлт үечилдэг тул алдаа биш. |
| `scripts/planking-diagnose.mjs` | torsoAngle-ийн хуулбар | Оношлогоо; апп-д ашиглагдахгүй. |

Мөн `IGNORED_REFERENCE_SIGNALS` repo-д огт байхгүй тул хасах зүйл алга (prompt-ийн B2 мөр буруу).

### Фаз 1 — каталогийн шинжийн тархалт (`features-4`, одоогийн `fix/master-plan`, 27 мөр)

| Шинж | n | min | max | std | Тэмдэглэл |
|---|---:|---:|---:|---:|---|
| shoulderTilt | 22 | −1.000 | 1.000 | 0.952 | **21/22 нь ±1** (B2) |
| frown | 16 | 0.000 | 0.017 | 0.004 | Ялгах чадваргүй |
| handForehead | 5 | 0 | 0 | 0 | Ялгах чадваргүй |
| handNose | 5 | 0.000 | 0.192 | 0.077 | Ялгах чадваргүй (ихэвчлэн 0) |
| fullBody | 8 | 1.000 | 1.000 | 0 | Бүх мөр 1.0 — ялгах чадваргүй |
| palmOpen | 11 | 0 | 1 | 0.498 | Хоёртын; 6/11 = 1 |
| handRaised | 22 | 0 | 1 | 0.466 | Хоёртын; 7/22 = 1 |
| handsBothRaised | 22 | 0 | 1 | 0.287 | Хоёртын; 2/22 = 1 |
| pointing | 11 | 0 | 1 | 0.287 | Хоёртын; 1/11 = 1 |
| armExtendedSide | 3 | 0.442 | 0.767 | 0.152 | Хамрах хүрээ маш бага |
| handAcrossChest | 9 | 0.135 | 0.706 | 0.191 | Хамрах хүрээ бага |
| handToHead | 7 | 0.192 | 0.626 | 0.159 | Хамрах хүрээ бага |
| headTilt | 16 | −0.524 | 0.705 | 0.285 | Ханаагүй |
| lean | 22 | −0.722 | 0.559 | 0.257 | Ханаагүй |
| torsoAngle | 22 | 0.000 | 1.000 | 0.283 | Ханаагүй |

Хоёртын шинжийг «ялгах чадваргүй» гэж тэмдэглээгүй: тэдгээр нь 0/1 утгатай, зарим лавлахад 1 байдаг. Харин `frown`, `handForehead`, `handNose`, `fullBody` нь бараг бүх лавлахад ижил утгатай.

### Фаз 1 — B2: засвар, туршилт, шийдвэр (`exp/b2-shoulder-tilt` → `fix/master-plan`, коммит `c3725a4` → `784f7cd`)

Засвар: нуруу-мөрийн шугамыг зургийн x-ээр эрэмбэлсэн (зүүн → баруун). `FEATURE_MODEL` → `features-5`, `EXTRACTOR_VERSION` → `browser-features-5`, каталогийг дахин гаргасан. **`fix/master-plan`-д нэгтгэсэн (`784f7cd`), эзний waiver-ээр.**

- Бодит зураг (`tests/fixtures/real/`, тоон landmark; зураг биш): shrug — өмнө +1.000, одоо −0.9°; mic-drop — өмнө +1.000, одоо −9.2°; hide-the-pain-harold — өмнө −1.000, одоо +8.9°. `tests/shoulder-tilt.test.ts` (3 тест) өмнөх томьёон дээр бүгд унаж, шинэ дээр тэнцсэн (баталсан).
- Каталог: ханасан 21/22 → 0/22. Шинэ хязгаар −0.367…+0.728. dab-ийн лавлах +0.728 (≈44°): зургийг харахад бие хажуу тийш ихээр хазайсан, мөр диагональ — физикийн хувьд боломжтой.
- `npm test` 165 тэнцсэн (2 skipped), `tsc`, `build`, `catalog:verify` ногоон (exp салбар).
- Self-match: **22/25 → 22/25**.
- Holdout: strict Top-1 **0/9 → 0/9**, Top-3 **2/9 → 2/9**, **MRR 0.1728 → 0.1426**. Өөрчлөгдсөн: `dab-holdout-fxc17` 9 → байхгүй; `gangnam-holdout-psy07` 9 → 10; `ice-holdout-doing` 4 → 10.
- Шалтгаан (нотолгоотой, баталсан эсэх тодорхойгүй): dab/gangnam/ice-ийн лавлахын shoulderTilt өмнө ±1 байсан тул «хоёулаа +1» мэт санамсаргүй тохирол оноо өгдөг байжээ. Одоо тэр алга болсон. 9 клипээр баталгаажаагүй.
- **Шийдвэр (эзэн, 2026-12-04): waiver.** Holdout-ийн non-regression шалгуурын MRR бууралтад эзэн waiver өгч, B2-ийг `fix/master-plan`-д нэгтгэв. Эзний шалтгаан: буурсан 3 клип өмнө нь 4–9-р байрт байсан; Top-1 ба Top-3 өөрчлөгдөөгүй; ±1 нь артефакт байсан. Гурав дахь зургийн багцаар дахин баталгаажуулаагүй; энэ нь waiver-ийн эрсдэл хэвээр байна.

### Фаз 1 — B3: live `numPoses` (`fix/master-plan`, коммит `784f7cd` дараа)

Өөрчлөлт: `src/vision/landmarker-counts.ts` → `poseCount(runningMode, maxPeople)`. Live (VIDEO) горимд pose-ийн тоо = **1**; IMAGE (still, catalog) горимд `maxPeople` хэвээр. Worker (`vision-worker.ts`) ба main-thread fallback (`detector.ts`) хоёуланд нь. `numFaces` ба `numHands` өөрчлөгдөөгүй. `tests/landmarker-counts.test.ts` (2 тест).

Баталгаа (`public/data/index.json`): American Gothic-ийн хоёр panel (эрэгтэй, эмэгтэй) тус бүр 7 шинжтэй, бүгд нүүрний шинж (smile, mouthOpen, browRaise, eyeOpen, pucker, frown, headTilt). Pose шинж байхгүй тул live `numPoses = 1` тэдгээрийн оноонд нөлөөлөхгүй.

Хэмжилт — **headless Chrome, fake camera, software GL, backend = CPU, worker горим. Бодит утас, GPU, хүний сорил биш.** `npm run measure:live`, тус бүр 3 удаа (`inferMs`, ms):

| | mean (3 удаа) | дундаж mean | p95 (3 удаа) | дундаж p95 | inferFps (бүхэл) |
|---|---|---|---|---|---|
| Өмнө (numPoses 2) | 71.5 / 74.6 / 75.5 | **73.9** | 102.3 / 109.6 / 107.1 | **106.3** | 11 / 10 / 10 |
| Дараа (numPoses 1) | 63.2 / 63.5 / 64.0 | **63.6** | 88.8 / 94.6 / 93.6 | **92.3** | 11 / 10 / 10 |

Дүгнэлт: headless CPU дээр mean ≈ 14%, p95 ≈ 13% буурсан. Гурван удаагийн хэмжилт; статистик баталгаа биш. FPS-ийн бүхэл тоо өөрчлөгдөөгүй; FPS-ийг илүү нарийвчлалтай хэмжээгүй.

Нөлөө (IMAGE, үнэлгээ — live-д хамаарахгүй): self-match **22/25 → 22/25** (ижил 3 алдаа). Holdout: strict Top-1 **0/9**, Top-3 **2/9**, MRR **0.1426 → 0.1426**; клип бүр өөрчлөгдөөгүй.

Эрсдэл (хэмжээгүй): live горимд хоёр дахь хүний бие илрэхгүй; хоёр хүний тохиолдолд зөвхөн нүүрний шинж үлдэнэ. Хоёр хүний body-тохирлын нарийвчлалыг **хэмжээгүй** (хоёр хүний сорил байхгүй).

### Каталогийн дахин гаргалтын аюулгүй байдал

Анхны `catalog:build` нь `data/raw/sources/`-д 26-гийн 7 эх л байхад 19 загварыг `no-metadata` гэж хасаж, нийтлэгдсэн 38 media файлыг (19 загварын 720px зураг + 320px thumb) **устгасан**. `git checkout` + шинэ untracked файл устгаж сэргээсэн. Эх хувь нь `R2` worktree (`80e846f`)-д байсан; түүнийг `data/raw/`-д хуулсны дараа build нь `public/data/index.json`-ийг байтаар яг давтсан (git diff 0). `data/raw/` нь gitignore-д байдаг тул эх хувийг зөвхөн дискэнд хадгална. `catalog:build` нь network fetch-ийг анхдагчаар ажиллуулдаг (`--skip-fetch` байхгүй бол).

### Фаз 1 — B5 ба B6

- **B5.** `npm run catalog:breakdown`: `cameraReady 25` = танигдсан эх/субъект **5** (origin 2: american-gothic, einstein-tongue; субъектын лавлах 3: hide-the-pain-harold, mic-drop, tebowing) + зөвхөн поз/үйлдлийн лавлах **20**. Тусдаа тайлан байгаа ч `counts.verifiedMemeCount` толгой тоо (25) хуваагдаагүй хэвээр. Тоолох логикийг өөрчлөөгүй.
- **B6.** Бодит камер руу харсан fixture нэмсэн (`tests/fixtures/real/`, `scripts/capture-raw-fixture.mjs`, `exp` салбар). Синтетик pose fixture-үүд (`features.test.ts`, `quality.test.ts`, `scene.test.ts`, `game-experience.test.ts`) landmark 11-ийг зургийн зүүн талд (x≈0.35–0.4) тавьсан, өөрөөр хэлбэл ар тал руу харсан байрлал. Тэдгээр нь B2-г илрүүлж чадаагүй. Гарын (21 цэгийн) fixture нь мөрний шинжид хамаарахгүй. Фixture-үүдийг өөрчлөөгүй: засварын дараа бүх тест тэнцсэн тул томьёо тэдгээрт хамаарахгүй.

### Фаз 2 — B4: confusion ба онош (засагдаагүй)

Holdout (`3667cd8`, `data/eval/holdout-result.json`):

| Клип | Хүлээгдсэн | Top-1 | Expected-ийн rank |
|---|---|---|---:|
| dab-holdout-soccer | dab | batmanning | — |
| dab-holdout-christian | dab | air-quotes | 4 |
| dab-holdout-fxc17 | dab | nae-nae | 9 |
| gangnam-holdout-psy07 | gangnam-style | nae-nae | 9 |
| gangnam-holdout-psy08 | gangnam-style | shrug | — |
| gangnam-holdout-korea | gangnam-style | nae-nae | — |
| ice-holdout-sister | ice-bucket-challenge | nae-nae | 3 |
| ice-holdout-doing | ice-bucket-challenge | air-quotes | 4 |
| ice-holdout-seth | ice-bucket-challenge | slav-squat | 2 |

- Self-match (22/25): dab, gangnam, ice, nae-nae, air-quotes — бүгд өөрийгөө top-1-ээр олсон. Алдаа гурав: american-gothic → duck-face; heart-hands → einstein-tongue; jojo-pose → gangnam-style.
- `nae-nae` нь holdout-ийн 9 клипийн **4-т** top-1 болсон.

**Код дээр баталсан шалтгаан:**

1. `scorePanel` (`src/vision/matcher.ts`) зөвхөн **лавлахад байгаа** дохиог тооцдог. Хэрэглэгчийн хийсэн, лавлахад байхгүй дохио ямар ч торгууль авдаггүй.
2. Dab-ийн лавлахад `armExtendedSide` байхгүй. Dab-ийн row-д `armExtendedSide` утга огт үүсээгүй (`undefined`), харин ice/nae-nae-д 0.77 / 0.76. Шалтгаан: `features.ts` нь `extended > 0.2` үед л утга тавьдаг, `extended` нь `level = |wrist.y − shoulder.y|/torso`-оор багасдаг. Dab-ийн гар дээш диагональ сунасан тул `level` том → шинж гарахгүй. Лавлахын builder биш, **шинжийн тодорхойлолт** л шалтгаан.

**Гипотез (туршаагүй):** `nae-nae` нь хамгийн олон лавлах шинжтэй (11) тул `specificity` коэффициент өндөр; `fullBody`, `handsBothRaised` зэрэг ялгах чадваргүй шинжүүд ижил утгатай тохирдог.

**Туршилт: илүүдэл дохионы торгууль** (`exp/b4-extra-signal-penalty`, коммит `21f27d7`; `fix/master-plan`-д **нэвтрээгүй**). Лавлахад байхгүй, characteristic-аас дээш, найдвартай (quality ≥ 0.45) гар/дохионы шинж бүрт −5%, дээд тал −15%. Нүүрний илэрхийлэл болон биеийн байрлал хамаарахгүй. Тогтмолуудыг туршилтаас өмнө тогтоосон. Gesture жагсаалтыг B4-ийн андуурлын шинжүүдээс сонгосон; тэр андуурлыг суурь holdout-оос уншсан тул энэ нь бага зэргийн тохируулгын ул мөр.

- Self-match: 22/25 → 22/25, ижил гурван алдаа.
- Holdout: strict Top-1 0/9 → 0/9, Top-3 2/9 → 2/9, MRR 0.1728 → 0.1875. `dab-holdout-fxc17` 9 → 7; `gangnam-holdout-psy08` байхгүй → 10; `gangnam-holdout-korea`-ийн буруу top-1 nae-nae → voguing (зөв клип хэвээр байхгүй).
- Гурав дахь хэмжүүр (тохируулгад ашиглаагүй шинэ зураг) байхгүй тул эзний дүрмийн дагуу **нэвтрүүлээгүй**. Хоёр боломжтой шалгалт нь тэнцсэн.

Хэрэгжээгүй: `armExtendedSide`-ийн тодорхойлолтын өөрчлөлт (dab-ийн гар дээш диагональ сунасан тул `level` нөхцөлд унадаг; `features.ts`); тохой/бугуйн хос шинж; нүүрний горим (Duck Face, Harold, Einstein, Facepalm). Санал: эхлээд `armExtendedSide`-ийн тодорхойлолт, дараа нь торгуулийн шинэ хэмжилт; гурав дахь зургийн багц бэлтгэх.

### Фаз 3 — хурд ба ажиллагаа

- **`startCamera`-ийн overwrite** (`app.ts`): `this.inferInterval = DETECTION.intervalMs;` устгасан (`a2c9cf3`). **Үр дүн: өөрчлөлт байхгүй.** `selectDetectionProfile` эхний дуудалтад `max(minIntervalMs 90, intervalMs 110) = 110` буцаадаг тул утга аль хэдийн 110 байсан. `test:e2e:camera` тэнцсэн (headless fake camera).
- **Debug.** `gpuRequested` ба `warnings` нэмсэн (`a2c9cf3`). `backend` (`activeDelegate`) нь өмнөөс GPU/CPU харуулдаг байсан. GPU → CPU fallback одоо `backend=CPU` + `gpuRequested=true` + шалтгаан (`warnings`)-аар харагдана.
- **Worker init 90 с timeout — өөрчлөөгүй.** Progress мессеж (`wasm`, `face`, `pose`, `hand`) нь модел бүрийн *өмнө* ирдэг, татаж байх үед биш. Stall таймер тавивал удаан сүлжээнд хэвийн татаж байгаа модел дээр хугацаа дуусч, main thread руу шилжиж, ижил моделийг дахин татна. Бодит төхөөрөмжийн татах хугацаа бидэнд байхгүй тул хэмжээгүйгээр өөрчлөхгүй.
- **B3 (numPoses) — нээлттэй.** Prompt-д «numPoses:1 болгосон» гэж бичсэн. Repo дээр: `DETECTION.maxPeople = 2` (`config.ts:95`) → app нь `maxPeople` дамжуулдаг → live дээр `numFaces = numPoses = 2`, `numHands = 2`. Засвар байхгүй (`meme-mirror-fix.patch` олдоогүй). Pose-ийн хурдны өөрчлөлт нь хоёр дахь хүний body-сигналыг хасна; хоёр хүний holdout байхгүй тул нарийвчлалыг хэмжих боломжгүй. Prompt-ийн дүрмээр pose өөрчлөлт бүр A/B + нарийвчлалын шалгалттай байх ёстой тул автоматаар өөрчлөөгүй.
- **WASM хувилбарын аудит** — хийгдээгүй.
- **Pose cadence A/B** — хийгдээгүй (нарийвчлалын хэмжилт cadence бүрт holdout ажиллуулах шаардлагатай; swiftshader-ийн хугацаа бодит төхөөрөмжийг илэрхийлэхгүй).
- **Worker e2e cadence тест (ачаалалд мэдрэмтгий)** — засаагүй. Дээрх «Worker e2e» хэсгийг үзнэ үү.

### Фаз 4 — мемийн сан

Камерт бэлэн: **25 / 1000** (`catalog:verify`: «975 short»). Шинэ эрхтэй эх нэмээгүй; нэр дэвшигчийн жагсаалт бэлтгээгүй. Үлдсэн 975-ыг одоогийн хэмжилтээр хаах боломжгүй.

### Фаз 5 — бодит хүний сорил

Хийгдээгүй. `data/eval/local/`-д зөвшөөрөлтэй хүний бичлэг байхгүй (зөвхөн `holdout-local.json`, нийтийн 9 фото). Top-1/Top-3 зохиогоогүй.

### B1–B6 төлөв

| # | Төлөв |
|---|---|
| B1 | Засагдсан (`3667cd8`), тесттэй (still-isolation e2e). Holdout суурь: **0/9** нь шинэ суурь (эзний шийдвэр). Өмнөх «1/9» нь дарааллаас хамаарсан байсан. |
| B2 | Засагдсан, `fix/master-plan`-д нэгтгэсэн (`784f7cd`), тесттэй. Holdout MRR 0.173 → 0.143 — **эзний waiver-ээр**. |
| B3 | Засагдсан: live (VIDEO) горимд `numPoses = 1` (`poseCount`), тесттэй; inferMs хэмжсэн (headless CPU, дээрх хүснэгт). Хоёр хүний body-тохирлын нарийвчлал **хэмжээгүй**. |
| B4 | Оношлогдсон. Одоогийн суурь дээр (`exp/b4-on-master-plan`, `e076412`): holdout MRR 0.1426 → 0.1315 (буурсан), 3-р сорил MRR +0.002 (ач холбогдолгүй). Adopt хийгээгүй; `fix/master-plan`-д **засагдаагүй**. |
| B5 | Хэсэгчлэн: тусдаа тайлан (`catalog:breakdown`) байгаа; толгой тоо (25) хуваагдаагүй. |
| B6 | Хэсэгчлэн: бодит fixture + тест (exp салбар). Синтетик ар-тал fixture-үүд үлдсэн; тэдгээр нь томьёог хамаардаггүй гэж баталсан. |

### Нээлттэй асуудлууд

- B2 waiver-ийн эрсдэл: holdout MRR 0.173 → 0.143 (9 клип). 3-р сорилд B1+B2+B3 хамтад (V1) origin/main-аас сайн; B2-ийг тусад нь шалгаагүй (Фаз 6).
- B3: live горимд хоёр дахь хүний body-шинж алга. Хоёр хүний тохирлын алдагдлыг хэмжээгүй.
- Holdout-ийн нүүр илрээгүй 7/9 — шалтгааныг судлаагүй.
- Worker e2e cadence тест ачаалалд мэдрэмтгий (`hands ran on 15/31 frames; cadence 4 expects about 1/4`) — adaptive profile-тай холбоотой; тестийг засаагүй.

## Фаз 6 — гурав дахь сорил, c/B4/E1, nae-nae (2026-12-04)

Орчин: headless Chrome, software GL, CPU. Бодит утас, GPU, хүний сорил биш. Вариант бүрийг **нэг харнесс** дээр ажиллуулсан (`scripts/evaluate-mimic.mjs`, `self-match.mjs`, `pages-server.mjs`, `fetch-holdout.mjs`, `f7459a0`-ийн хувилбар); вариант бүрт зөвхөн app-ийн код ялгаатай. Тоонууд гар бичсэн биш, result JSON-оос тооцоолсон (тооцоолох скрипт репозиторид байхгүй). MRR = mean(1/rank); эрэмбэд олдохгүй бол 0. Бүх ажиллуулалтад runtime error 0.

### Вариантууд

| Нэр | Commit | Агуулга |
|---|---|---|
| V0 | `3b8d6c3` (origin/main) | B1/B2/B3-гүй суурь, features-4 (зөвхөн 3-р сорил) |
| V1 | `4dcd8ff` (fix/master-plan; код `f7459a0`-тай ижил) | B1 + B2 + B3, features-5 |
| c | `f20cefc` (exp/c-arm-diagonal) | armExtendedSide диагональ гар, features-6 |
| B4 | `e076412` (exp/b4-on-master-plan) | илүүдэл дохионы торгууль |
| E1 | `a39b346` (exp/e-neutral-posture, локал) | тэг орчмын байрлалын шинжийг оноонд тооцохгүй (доорх) |

### Үр дүн

| Вариант | Holdout Top-1 / Top-3 | Holdout MRR | Self-match Top-1 / Top-3 | 3-р сорил, урагш: Top-1 / Top-3 / MRR | 3-р сорил, урвуу: Top-1 / Top-3 / MRR |
|---|---:|---:|---:|---:|---:|
| V0 | хэмжээгүй | — | — | 2/31 / 13/31 / 0.2716 | 3/31 / 14/31 / 0.3082 |
| V1 | 0/9 / 2/9 | 0.1426 | 22/25 / 22/25 | 4/31 / 13/31 / 0.3401 | 4/31 / 13/31 / 0.3401 |
| c | 0/9 / 2/9 | 0.1364 | 22/25 / 22/25 | 3/31 / 12/31 / 0.3326 | 3/31 / 12/31 / 0.3326 |
| B4 | 0/9 / 2/9 | 0.1315 | 22/25 / 22/25 | 4/31 / 13/31 / 0.3422 | 4/31 / 13/31 / 0.3422 |
| E1 | 0/9 / 2/9 | **0.1639** | 22/25 / 22/25 | **5/31 / 14/31 / 0.3716** | **5/31 / 14/31 / 0.3716** |

V1 нь өмнөх хэмжилттэй яг таарсан (holdout MRR 0.1426; self-match 22/25) — дахин үйлдвэрлэгдэж байна.

Клип тус бүрийн өөрчлөлт (V1-тэй харьцуулсан; «>10» = эхний 10-д байхгүй):

- **c, holdout:** dab-holdout-fxc17 >10 → 10; ice-holdout-doing 10 → 9; ice-holdout-seth 2 → 3; gangnam-holdout-psy07-ийн top-1 hide-the-pain-harold → kamehameha (rank 10 хэвээр).
- **c, 3-р сорил (урагш):** сайжирсан einstein-tongue-01 3→2, cheek-heart-03 8→7, air-quotes-02 5→4, dab-01 3→2; муудсан shrug-01 1→2, slav-squat-01 3→5.
- **B4, holdout:** ice-holdout-doing 10 → >10 (ганц өөрчлөлт).
- **B4, 3-р сорил (урагш):** сайжирсан dab-01 3→2, kamehameha-02 3→2; муудсан duck-face-01 2→3, facepalm-01 10→>10.
- **E1, holdout:** gangnam-holdout-psy07 10→8, gangnam-holdout-psy08 >10→10, ice-holdout-doing 10→6. Бүгд сайжирсан.
- **E1, 3-р сорил (урагш):** сайжирсан 8 клип (duck-face-03 2→1, einstein-tongue-01 3→1, cheek-heart-01 5→2, cheek-heart-03 8→5, facepalm-01 10→9, finger-heart-01 10→9, finger-heart-03 8→7, slav-squat-02 10→9); муудсан 3 клип (air-quotes-02 5→6, air-quotes-03 4→6, shrug-01 1→2).
- **Self-match:** c, B4 — rank өөрчлөгдөөгүй. E1 — heart-hands >10 → 10 (top-1/top-3 хэвээр; алдаа хэвээр).

Nae-nae-ийн буруу top-1: holdout дээр V1 3 → E1 1 (c 3, B4 2). 3-р сорилд V1 2 → E1 3 (V1: facepalm-02, kamehameha-01; E1: facepalm-02, planking-01, planking-02).

Дарааллын хамаарал (урагш ба урвуу эрэмбэ): V0 дээр 19/31 клипийн эрэмбэ ялгаатай; V1, c, B4, E1 дээр 0/31. `fix/master-plan`-д дарааллаас хамаарах асуудал алга.

### Дүгнэлт

- **Holdout non-regression.** c (MRR 0.1426 → 0.1364) ба B4 (→ 0.1315) буурсан → adopt хийхэд эзний waiver хэрэгтэй. E1 (→ 0.1639): holdout-ын ямар ч клип муудаагүй, self-match өөрчлөгдөөгүй → шалгуурыг давсан.
- **3-р сорил (эцсийн шалгалт; энэ сорил зөвхөн нэг удаа ашиглагдсан).** c: MRR 0.3401 → 0.3326 (урагш ба урвуу хоёулаа); top-1 −1 (shrug-01), top-3 −1 — сөрөг. B4: MRR +0.0021, top-1/top-3 өөрчлөгдөөгүй — ач холбогдолгүй. E1: MRR +0.0315, top-1 +1, top-3 +1, гэвч 3 клип муудаж, nae-nae-ийн буруу top-1 нэмэгдсэн. **E1-ийн засвар 3-р сорил дээр бүрэн батлагдаагүй.** 31 клипийн багцад 11 клип л өөрчлөгдсөн тул эерэг чиглэл нь сул.
- **V0 → V1 (B1+B2+B3 хамтад):** 3-р сорилд MRR 0.2716 → 0.3401 (урагш), 0.3082 → 0.3401 (урвуу). B2-ийг тусад нь шалгаагүй.

### Nae-nae: top-1 яагаад холдаутын 9 клипээс 3–4-т байсан бэ

Holdout дээр nae-nae 9 клипээс 3-т top-1 болж байна (B1 суурьт 4). Ablation (holdout, зөвхөн таних үр дүн; кодыг өөрчлөөгүй) — nae-nae-ийн лавлахаас шинжийг хасаж үзсэн:

| Хасалт (nae-nae-ийн лавлахаас) | nae-nae top-1 | Holdout MRR |
|---|---:|---:|
| Суурь | 3 | 0.1426 |
| `armRaise` | 4 | 0.1426 |
| `fullBody` | 3 | 0.1241 |
| `armRaise` + `fullBody` | 6 | 0.1241 |
| `handsOnHips` | 2 | 0.1438 |
| `torsoAngle` + `lean` | 1 | 0.1438 |
| `handsOnHips` + `torsoAngle` + `lean` | 0 | 0.1438 |

- `armRaise` хэт өгөөмөр биш: хасахад nae-nae илүү клипт top-1 болдог — энэ шинж nae-nae-г хязгаарладаг.
- `fullBody` top-1-ийг өөрчлөхгүй, харин MRR-ийг бууруулдаг (хасахад 0.1426 → 0.1241). Nae-nae-ийн 3 top-1 клипэд similarity = 1.0 өгдөг — ялгах чадваргүй шинж.
- Гол шалтгаан: nae-nae-ийн лавлах нь босоо зогсолт (`torsoAngle` ≈ 0.01, `lean` ≈ 0.03, `handsOnHips` = 0). Босоо биетэй ямар ч зураг эдгээр гурван шинжээр бараг бүтэн similarity авдаг. Гурвууланг нь хасахад nae-nae-ийн top-1 3 → 0.

**E1 (туршилт, `src/vision/matcher.ts`, `scorePanel`):** тэг орчмын (|лавлах| ≤ 0.05) `torsoAngle`, `lean`, `handsOnHips`-ийг, required биш бол, оноонд тооцохгүй. Дүрэм (түлхүүр, босго) commit `a39b346`-д 3-р сорилын үр дүнгээс **өмнө** бэхлэгдсэн; үр дүнгээр өөрчлөөгүй.

Механизм (томьёоноос гарч байгаа таамаглал): `normalisedSimilarity` нь дундаж тул хасагдсан шинжийн similarity одоогийн дундажаас дээш бол дундаж буурна, доош бол өснө. Иймд E1 нь «бонус»-ыг ч, «торгууль»-ийг ч хасдаг:
- босоо биет (holdout-ийн nae-nae клипүүд): posture-ийн similarity өндөр → дундаж буурч, буруу top-1 арилсан;
- хэвтээ биет (3-р сорил: planking-01, planking-02): posture-ийн similarity бага → дундаж өсч, nae-nae top-1 болсон.
Клип тус бүрийн posture-ийн утгыг dump хийж баталгаажуулаагүй.

### Гурав дахь сорилын түгжилт

- Одоогийн түгжилт: `3d95f2e` (`eval/third-set`, «Lock the reviewed 31-image third-set manifest»), 31 клип, 12 template; ангилал: head 9, hand_face 9, upper_body 7, full_body 6 зураг (7 template-д 3 клип, 5 template-д 2 клип). `2ab8b39` нь README-г түгжсэн.
- `scripts/check-third-set.mjs --online`: failures 0, warnings 0. Commons API, 31 локал зураг, 41 лавлагаа шалгагдсан. Curated (catalog), holdout, samples лавлагаатай SHA-256 болон pHash (≤ 8)-аар давхцал илрээгүй.
- Өмнөх `a7c2433` (32 клип) түгжилтыг `3d95f2e` орлуулсан. Ажлын хуулбар 23:30:14-д commit-гүйгээр өөрчлөгдсөн (`dab-03` хасагдсан, `air-quotes-01` солигдсан); энэ нь `3d95f2e`-ийн diff-тэй ижил. Хэн өөрчилснийг git-ээр тогтоох боломжгүй (commit хооронд байгаагүй); дараагийн commit-ууд git author `JinLight0818`-аар орсон.
- Үр дүн `3d95f2e`-ийн эсрэг гарсан. E1-ийн commit (`a39b346`) түгжилтийн дараа, үр дүнгээс өмнө орсон.

### Тест, build, e2e (`fix/master-plan` @ `4dcd8ff`, deploy-ийн өмнө)

- `npm run build`: амжилттай.
- `npm test`: 20 файл тэнцсэн, 2 skipped; 167 тэст тэнцсэн, 2 skipped.
- `npm run test:e2e:worker`: `Worker/fallback E2E OK`.
- `npm run test:e2e:camera`: `Fake-camera live path OK` (track=live, live=true).
- `features-6` (`f20cefc`): `npm test` 168 тэнцсэн, 2 skipped; `tsc --noEmit` алдаагүй; `catalog:verify`: 25 verified meme, 25 reference, 26 panel; камерын зорилт хангагдаагүй (25 camera-ready, 975 short — тайлагдсан).
- Deploy хийгээгүй.

### Branch ба commit

- `fix/master-plan` — `4dcd8ff` (origin-д push хийсэн); код `f7459a0`-тай ижил.
- `exp/e-neutral-posture` — `a39b346` (локал, push хийгээгүй).
- `exp/c-arm-diagonal` — `f20cefc`; `exp/b4-on-master-plan` — `e076412`.
- `eval/third-set` — `3d95f2e` (түгжсэн manifest), `2ab8b39` (README).

## Фаз 7 — origin/main нэгтгэл, гурав дахь багцын шалгалт, шийдвэрүүд

### origin/main-ийн өөрчлөлт (нэгтгэхээс өмнө)

- `fe603f0` «Improve camera startup and adaptive matching cadence» — зохиогч `JinLight0818`, 20 файл (+564 / −69): fetch cache (`src/vision/fetch-cache.ts`), delegate summary (`delegate.ts`), startup bench (`scripts/bench-startup.mjs`), asset версийн бүртгэл (`asset-versions.json`), stabilizer ба performance өөрчлөлт, `tests/vision-fallback-e2e.mjs`.
- `3b8d6c3` — PR #1 (`codex/p0-runtime-20261204`) merge. Merge commit-ийн author `MIXIN`, committer `GitHub`; агуулга нь `fe603f0`.

### Нэгтгэл `fdec193` (merge, rebase биш)

Зөрчил 2 файлд гарсан; хоёр талыг нь хадгалсан:
- `package.json`, `test:e2e:all`: бидний `still-isolation-e2e` (B1) ба origin/main-ийн `vision-fallback-e2e` — хоёуланг нь.
- `src/vision/detector.ts`, import: origin/main-ийн `prefetchWasm`, `startModelFetches`, `summarizeDelegates`, `VisionDelegate` ба бидний `poseCount` (B3). `numPoses` дуудлага зөрчилгүй `poseCount(this.runningMode, maxPeople)` хэлбэрээр нэгдсэн.

Бусад файл автоматаар нэгдсэн. `vision-worker.ts`-ийн B3 (`poseCount("VIDEO", …)`) хэвээр байна.

### Нэгтгэсний дараах баталгаа (`fdec193`)

| Шалгалт | Үр дүн |
|---|---|
| `npm test` | 21 файл, 178 тэст тэнцсэн, 2 skipped (өмнө 167; origin/main нэмсэн тест) |
| `npm run test:python` | 35 тэст OK |
| `npm run build` | амжилттай (`prepare-assets`, `tsc --noEmit`, `vite build`) |
| `npm run catalog:verify` | exit 0; 25 verified meme, 25 reference, 26 panel; «target not met: 25 camera-ready, 975 short» — өмнөх зорилт, тайлагдсан |
| CI-тэй адил `verify_catalog.py --dist-base /meme-mirror-live/` | exit 0 |
| `npm run test:e2e:worker` | OK |
| `npm run test:e2e:camera` | OK |
| `tests/still-isolation-e2e.mjs` | OK |
| `tests/vision-fallback-e2e.mjs` | OK |
| Holdout (9) | Top-1 0/9, Top-3 2/9, MRR 0.1426 — V1-тэй клип бүрээр ижил |
| Self-match (25) | 22/25 top-1 ба top-3 — V1-тэй ижил |
| Гурав дахь сорил (урагш, нэг удаа) | Top-1 4/31, Top-3 13/31, MRR 0.3401 — V1-тэй клип бүрээр ижил |

### Шийдвэрүүд

- **E1** (nae-nae, `exp/e-neutral-posture`, `a39b346`): adopt хийгээгүй. Branch-ийг origin дээр хадгалсан.
- **c** (armExtendedSide, `exp/c-arm-diagonal`, `f20cefc`): **rejected**. Holdout MRR 0.1426 → 0.1364; гурав дахь сорил MRR 0.3401 → 0.3326. Branch устгаагүй (локал: `exp/c-arm-diagonal`; origin-д push хийгээгүй).
- **B4** (`exp/b4-on-master-plan`, `e076412`): хадгалсан (локал; origin-д push хийгээгүй), adopt хийгээгүй. Holdout MRR 0.1315; гурав дахь сорил 0.3422 (ач холбогдолгүй).

### Гурав дахь багцын хүчинтэй байдал (`3d95f2e`)

- `git log --format='%h %an %ad %s' eval/third-set` (commit-ийн author нэр): `a7c2433` JinLight0818 2026-12-04 23:29:56 → `3d95f2e` JinLight0818 23:33:50 → `2ab8b39` JinLight0818 23:34:14 (+0800). GitHub account-ийг энд баталгаажуулаагүй.
- `git diff a7c2433 3d95f2e -- data/eval/third-set.json`: 30 нэмэлт / 64 хасалт. Бүх өөрчлөлт дөрвөн зүйлд багтана:
  - (1) `dab-03` (`Wedding Dab.jpg`, CC0) хасагдсан — README-ийн «поз тодорхойгүй» жагсаалтад байсан.
  - (2) `air-quotes-01`-ийн эх сурвалж солигдсон: `160510 Conference Living well with(out) Dementia` (CC BY 2.0, «поз тодорхойгүй») → `File:Air_Quotes.jpg` (CC BY-SA 3.0, зохиогч Historydude69); 1280×854 → 480×640; sha256 шинэчлэгдсэн.
  - (3) 11 клипийн `person` тэмдэгт 1-ээр урагшилсан (`dab-03` хасагдсаны дараа; агуулгад нөлөөгүй).
  - (4) `kamehameha-01`-ийн `selectionNote` текст засагдсан; зураг, `selected`, `acceptable` өөрчлөгдөөгүй.
- README-ийн хасалт (`2ab8b39`, `data/eval/third-set-README.md`): 9 зүйл — эрх 1 (`Planking at an art gallery opening 2`); давхцал 3 (`Soccer dab` — holdout-ийн хөлбөмбөгийн тайралт; `Owling at California State Fair`, `Sana Minatozaki` — нийтэлсэн demo-той ижил Commons файл); поз тодорхойгүй 4 (`Senators Tebowing`, `Richmond Flying Squirrels`, `Wedding Dab`, `Dementia`); чанар 1 (`Kévin LePajolec`). Commons файлын нэрээр шалгахад: `a7c2433`-д хасагдсан 2 (`Wedding Dab` → dab-03, `Dementia` → air-quotes-01) байсан; `3d95f2e`-д 9-ийн аль нь ч байхгүй. Үлдсэн 7 нь `a7c2433`-д аль хэдийн байгаагүй.
- Дүгнэлт: diff-ийн 4 өөрчлөлтөөс 2 нь (dab-03, air-quotes-01) README-ийн «поз тодорхойгүй» хасалттай шууд таарч байна; үлдсэн 7 хасалт хоёр lock-д байхгүй. Өөрчлөлт README-ийн хасалттай таарч байна. `3d95f2e` хүчинтэй гэж үзсэн; гурав дахь сорилын үр дүн түүнтэй холбогдоно.

### Deploy

- `.github/workflows/pages.yml`: `main`-д push (merge) болгонд build job, дараа нь deploy job автоматаар ажиллана. CI-д `npm test`, `npm run test:python`, `npm run build`, `verify_catalog --dist-base` ажиллана; e2e CI-д ордоггүй — дээрх e2e-г локал дээр ажиллуулсан. Deploy-г гараар ажиллуулаагүй.

## Тодорхойгүй / хийгдээгүй

- Бодит хүний дуурайлтын Top-1/Top-3 — **хэмжигдээгүй** (зөвшөөрөлтэй бичлэг байхгүй).
- Утас, Safari, Android камерын FPS, санах ой — **хэмжигдээгүй**. IMAGE бүрдэл нэмсэн тул worker-ийн санах ой нэмэгдэнэ (тоо хэмжээгүй).
- GPU delegate бодитоор ажилласан эсэх — headless software GL дээр `backend=CPU`; бодит GPU хэмжилт байхгүй.
- Holdout дээрх нүүр илрээгүй 7/9 — B1-ээр засагдаагүй; шалтгааныг судлаагүй (нээлттэй).
