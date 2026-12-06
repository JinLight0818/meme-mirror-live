# Meme Mirror хөдөлгүүр v2

`?engine=v2` нь туршилтын хөдөлгүүр хэвээр. **Анхдагч нь v1.** Энэ баримт нь 2026-12-06-ны эцсийн шийдвэр, түүнийг гаргасан хэмжилт, нээлттэй асуултыг бичнэ. Түүхий үр дүн: [engine-v2-data/reach/](engine-v2-data/reach/).

## Нэгтгэл (v1 ба v2, эцсийн build)

| Хэмжүүр | v1 | v2 | Тайлбар |
| --- | --- | --- | --- |
| Inference FPS (profile, headless CPU) | 8.62 | 11.93 | 1.38×; зорилт ≥ 1.5× эсвэл p95-ийн нөхцөл |
| Inference p95 (profile) | 94.6 мс | 88.3 мс | 0.93×; зорилт ≤ 70% |
| Inference FPS (swap, steady) | 10.1 | 11.9 | 1.18×; ачаалал хэмжилт бүрт өөр |
| Солилтын хоцрогдол: дундаж / p50 / p90 | 843 / 950 / 1632 мс | 683 / 765 / 1032 мс | 3 ажиллуулалт × 6 солилт, `cpu=1` |
| Flicker / 10 с | 2.4 | 2.0 | Тогтвортой поз дээр мем солигдсон тоо |
| Augmented self-match top-1 | 40.8% | 78.6% (дундаж 77.9%) | 598 лавлах × 6 хувилбар |
| Holdout MRR / top-1 / top-3 | 0.143 / 0 / 2 | 0.236 / 2 / 2 | 9 клип |
| Self-match top-1 | 22/25 | 25/25 | |
| Third-set (нэг удаа, эцсийн build) | 4/31, MRR 0.340 | 6/31, MRR 0.395 | Тайлагнасан; [доор](#third-set) |
| Соронз (lower-body, нэг мем эзэлсэн хувь) | Adios 47% (bonus 20) | Kamehameha 100% (bonus 20) | Зорилт ≤ 35%; хоёулаа хангаагүй |
| Төвийг сахисан зогсолт | Хэмжигдээгүй | Хэмжигдээгүй | Зураг байхгүй; [доор](#нээлттэй-асуудал) |

## Шийдвэр

| Зүйл | Утга | Шалтгаан |
| --- | --- | --- |
| Анхдагч хөдөлгүүр | **v1** | v2 нь хурд (FPS 1.38×, p95 0.93×) болон соронзын нөхцөлд хүрээгүй. Төвийг сахисан зогсолт хэмжигдээгүй тул үүнийг шалгах боломж ч байхгүй. |
| Reach floor | **0.3** (`VITE_VECTOR_REACH_FLOOR`, 1 = унтраасан) | Урьдчилан бичсэн дүрмээр augmented top-1 хамгийн өндөр (0.779 дундаж), holdout MRR ≥ v1, self-match ≥ v1 − 1. 0.4 ба 0.3 нь holdout дээр ижил, augmented дээр 0.3 илүү. [Дүрэм](engine-v2-data/reach/selection-rule.md). |
| Verified bonus | **20** (`VITE_RANKING_VERIFIED_BONUS`), 13-аас өөрчлөгдсөн | Bonus grid-д Merkel-Raute top-3 зөвхөн 20-д биелсэн (дүрмийн fallback). Энэ утга v1-ийн live зан төлөвт нөлөөлдөг. Доор v1-ээр хэмжсэн. |
| Хайлтын pool | v2 бүх template-ээс хайж, bonus-ийн дараа л `poolSize`-д таслана | Өмнө нь raw top-6-д таслагдсан verified мем bonus-ийг авч чаддаггүй байв. Засварыг `tests/vector-catalog.test.ts` баталгаажуулдаг. |

### Verified bonus 13 → 20: v1 дээр хэмжсэн нөлөө

Bonus нь `RANKING.verifiedBonus` гэдэг нэг тогтмол тул v1 ба v2 хоёулаа ашигладаг. v1-ийг 13 ба 20-оор хэмжсэн ([v1check](engine-v2-data/reach/v1check/)):

| Хэмжүүр (v1) | Bonus 13 | Bonus 20 |
| --- | --- | --- |
| Merkel видео: Merkel-Raute top-1 | 60/60 түүвэр | 60/60 түүвэр |
| Fake-camera gate (Merkel-Raute top-1, v1) | exit 0 | exit 0 |
| Lower-body: ялгаатай мем | 7 | 8 |
| Lower-body: community харагдсан хувь | 0.99 | 0.93 |
| Lower-body: хамгийн их давтагдсан | Adios 33/60 (55%) | Adios 28/60 (47%) |
| Holdout MRR / top-1 | 0.143 / 0 | 0.143 / 0 (өөрчлөлтгүй) |
| Self-match top-1 | 22/25 | 22/25 (өөрчлөлтгүй) |

Холдаут ба self-match v1-д өөрчлөгдөөгүй. Буцаах бол `src/config.ts`-ийн `verifiedBonus`-ийн 20-ийг 13 болгох, эсвэл build дээр `VITE_RANKING_VERIFIED_BONUS=13`.

## Reach factor

Томьёо: `score = 100 · max(0, similarity − 0.12·(1 − coverage)) · (floor + (1 − floor)·reach)`, `reach = visibleW / cameraMeasuredW`. `visibleW` нь лавлах ба камер хоёулаа хэмжсэн хэмжээсийн жин; `cameraMeasuredW` нь камерт хэмжигдсэн бүх хэмжээсийн жин.

Асуудал: «We Have A Hulk»-ийн лавлах нь 4 body хэмжээстэй (`visibleW` 0.058, камерын 0.854-ийн 7%). Харьцаа учраас `similarity` 0.920 байхад оноо 92 гарч, magnet болдог байв. Coverage-ийн A4 торгууль (лавлахад харагдаж камерт харагдахгүй → торгууль) зөвхөн тэр чиглэлийг хамардаг тул нимгэн лавлахыг торгодоггүй. Reach нь энэ цоорхойг хаадаг.

### Augmented self-match top-1 (floor бүр)

| Floor | original | 256 | 320 | 384 | дундаж |
| --- | --- | --- | --- | --- | --- |
| 1 (унтраасан) | 0.588 | 0.527 | 0.561 | 0.579 | 0.564 |
| 0.6 | 0.778 | 0.743 | 0.764 | 0.775 | 0.765 |
| 0.5 | 0.783 | 0.754 | 0.775 | 0.787 | 0.775 |
| 0.4 | 0.785 | 0.760 | 0.780 | 0.789 | 0.778 |
| **0.3** | **0.786** | **0.762** | **0.778** | **0.790** | **0.779** |
| v1 (original) | 0.408 | — | — | — | — |

Тоо: 598 лавлах × 6 хувилбар = 3,588 түүвэр. Бүх утга [summary.json](engine-v2-data/reach/summary.json) дотор (`augmented_top1`). Түүхий файл (41 МБ, түүвэр бүрийн мөр) repo-д оруулаагүй.

### Holdout (9 клип) ба self-match (25)

| Floor | Holdout MRR | Holdout top-1 | Holdout top-3 | Self-match top-1 |
| --- | --- | --- | --- | --- |
| 1 (унтраасан) | 0.102 | 0 | 2 | 25/25 |
| 0.6 | 0.104 | 0 | 2 | 25/25 |
| 0.5 | 0.181 | 1 | 2 | 25/25 |
| 0.4 | 0.236 | 2 | 2 | 25/25 |
| **0.3** | **0.236** | **2** | **2** | **25/25** |
| v1 | 0.143 | 0 | 2 | 22/25 |

Клип тус бүрээр, floor 1 → 0.3 (v2):
- Сайжирсан: `dab-holdout-soccer` (жагсаалтад байхгүй → 8), `dab-holdout-fxc17` (3 → 1), `ice-holdout-doing` (3 → 1).
- **Муудсан:** `gangnam-holdout-psy07` (8 → жагсаалтад байхгүй), `gangnam-holdout-psy08` (8 → жагсаалтад байхгүй). v1 psy07-г 10-д гаргадаг.
- Өөрчлөгдөөгүй: `dab-holdout-christian`, `gangnam-holdout-korea`, `ice-holdout-sister`, `ice-holdout-seth`.

Холдаутын MRR, top-1 нь бүхэлдээ сайжирсан. Гэвч эзэмшигчийн holdout non-regression дүрмийн дагуу дээрх 2 клипийн муудалт нь **таны шийдвэр**. v2 анхдагч биш тул v1-ийн live холдаут өөрчлөгдөөгүй.

Анхнаас v2 holdout MRR (0.102) нь v1 (0.143)-ээс доогуур байсан. Энэ нь reach-ийн өмнөх асуудал.

## Merkel-Raute ба Hulk: задаргаа (өмнө / дараа)

| Лавлах | Floor 1 | Floor 0.3 | Задаргаа (floor 0.3, хэмжсэн хэмжээс, sim) |
| --- | --- | --- | --- |
| We Have A Hulk | 92.02 | 32.01 | body 4, sim 0.920; reach 0.068 → factor 0.348 |
| Kid and Map | 83.93 | 74.75 | face 54, sim 0.915; body 10, sim 0.695; hands 13, sim 0.612; reach 0.844 → factor 0.891 |
| Merkel-Raute | 56.60 | 56.60 | face 54, sim 0.607; body 14, sim 0.528; hands 26, sim 0.481; reach 1.000 → factor 1.000 |
| Big Bird And Mitt Romney | 38.91 | 17.42 | body 8 (4 алга), sim 0.300; hands 11, sim 0.636; reach 0.211 → factor 0.448 |

Бүрэн задаргаа: [floor 1](engine-v2-data/reach/diag-floor1.txt), [floor 0.3](engine-v2-data/reach/diag-floor0.3.txt). Диагностик бүх лавлахад official `VectorIndex.score`-той тохирсон (MISMATCH 0).

**Дүгнэлт:** reach factor Hulk-ийг буулгасан ч Merkel-Raute-ийг дээшлүүлээгүй. Kid and Map-ийн reach 0.844 тул factor хамгийн багадаа 0.844 → оноо ≥ 70.8, Merkel-Raute 56.6. Merkel-Raute-ийн face sim 0.607 нь fixture зураг лавлахтай өөр фото байдагтай холбоотой. Merkel-Raute top-1 нь floor-оор биш bonus-оор л боломжтой байсан, мөн bonus 20-д ч top-1 болоогүй.

## Verified bonus grid (v2, floor 0.3, pool засварын дараа)

Дүрэм (эзэмшигчийн): Merkel видеон дээр Merkel-Raute top-1 (2/2 run), lower-body дээр ялгаатай мем ≥ 5, хамгийн бага bonus. Аль нь ч биелэхгүй бол Merkel top-3-ыг хүлээн авна.

| Bonus | Merkel видео (2 run) | Merkel-Raute top-3 | Lower-body: хамгийн их мем, ялгаатай мем |
| --- | --- | --- | --- |
| 0 | Kid and Map 100% | 0% | Spider Man Triple 98%, 2 |
| 4 | Kid and Map 100% | 0% | Spider Man Triple 100%, 1 |
| 8 | Kid and Map 100% | 0% | Spider Man Triple 90%, 4 |
| 13 | Kid and Map 100% | 0% | Kamehameha 100%, 1 |
| 16 | Kid and Map 100% | 0% | Kamehameha 97%, 3 |
| **20** | Hide the Pain Harold 100% | **100% (2/2)** | Kamehameha 100%, 1 |

Top-1 шаардлага ба ялгаатай мем ≥ 5 шаардлага **аль ч утгаар биелээгүй**. Top-3 шаардлагыг зөвхөн 20 хангасан тул **bonus 20** сонгосон. Merkel-Raute top-1 биш, top-3.

Lower-body видео нь 60 секундийн нэг ажиллуулалт. Merkel видео 2 ажиллуулалт. [Grid-ийн түүхий JSON](engine-v2-data/reach/grid/).

## Хурд ба солилт (эцсийн build)

| Хэмжүүр | v1 | v2 | Харьцаа | Зорилт |
| --- | --- | --- | --- | --- |
| Inference FPS (profile) | 8.62 | 11.93 | 1.38× | ≥ 2× |
| Inference p95 (profile) | 94.6 мс | 88.3 мс | 0.93× | ≤ 45 мс |
| Хайлтын дундаж | 3.01 мс | 0.84 мс | — | — |
| Солилтын хоцрогдол (дундаж) | 843 мс | 683 мс | 0.81× | ≤ 300 мс |
| Flicker / 10 с | 2.4 | 2.0 | — | ≤ 0.5 |

Профайл: [speed-profile-final.json](engine-v2-data/reach/speed-profile-final.json). Солилт: [swap-v1-v2.json](engine-v2-data/reach/swap-v1-v2.json), 3 ажиллуулалт тус бүр; `missed` 0, `falseSwitches` 0 хоёулаа.

Өмнөх чөлөөтэй үеийн профайл: v1 9.77 FPS / p95 77.8 мс, v2 12.43 FPS / p95 78.0 мс (1.27×, 1.00×). Машины ачаалал хэмжилт бүрт өөр байна, тиймээс тоонууд зөвхөн нэг ажиллуулалт дотор харьцуулах утгатай. Inference нь MediaPipe face/pose/hand-д (v2: 15.4 + 20.3 + 43.9 мс) дийлэнх хугацаа авдаг тул хайлтын засвар хурдыг бараг өөрчлөхгүй.

## Анхдагч болгох нөхцөл

Дүрмийн 4 дэх зүйл: бүгд биелэх ёстой. v1 → v2 шилжихэд:

| Нөхцөл | v2 | Биелсэн эсэх |
| --- | --- | --- |
| FPS ≥ v1 × 1.5 эсвэл inference p95 ≤ v1 × 70% | 1.38×, 0.93× | **Үгүй** |
| Augmented self-match top-1 ≥ v1 | 0.786 ≥ 0.408 | Тийм |
| Holdout MRR ≥ v1 | 0.236 ≥ 0.143 | Тийм |
| Self-match top-1 ≥ v1 − 1 | 25 ≥ 21 | Тийм |
| Соронз ≤ 35% (neutral ба lower-body) | Neutral хэмжигдээгүй; lower-body Kamehameha 100% | **Үгүй** |
| Бүх тест ногоон | Тийм | Тийм |

**Үр дүн: v1 анхдагч хэвээр.** v2 нь `?engine=v2`-оор туршилтад үлдэнэ. Хурдны засвар (gating, жижиг оролт, latest-frame) v1-д ашигтай эсэхийг тусад нь шалгаагүй.

Солилтын хоцрогдлын зорилт (≤ 300 мс) v1 ба v2 хоёулаа хангаагүй. Flicker-ийн зорилт (≤ 0.5) мөн хоёулаа хангаагүй. Эдгээр нь default шийдвэрт нөлөөлөөгүй, харин энэ хөдөлгүүрийн ажлын зорилт хэвээр.

## Тестийн төлөв (эцсийн build: floor 0.3, bonus 20)

`tsc` ✓; `vitest` 275 тэнцсэн, 4 алгасагдсан (BENCH-gated); `build` ✓; `test:e2e:all` ✓ (smoke, fake-camera, worker, two-person, daily-gif, still isolation, hand fallback, private-pack, community); `test:e2e:engine-v2` ✓ (v2-д Merkel-Raute top-3, 3-р байр); `test:python` 35 ✓; `catalog:verify` ✓ (`target not met: 25 camera-ready, 975 short` тайлагнасан, exit 0); `test:load-budget` ✓.

A4 дүрэм (лавлахад харагдаж, камерт харагдахгүй бол торгууль): `coverage` гишүүнээр хэрэгжсэн, тест `tests/vector-engine.test.ts`.

## Third-set

<a id="third-set"></a>

Нэг удаагийн ажиллуулалт (эцсийн build, тайлагнах зорилгоор):

| | Top-1 | Top-3 | MRR |
| --- | --- | --- | --- |
| v1 | 4/31 | 13 | 0.340 |
| v2 | 6/31 | 16 | 0.395 |

[third-final.json](engine-v2-data/reach/third-final.json).

**Нэмэлт, ил тод байлгах зүйл:** reach ба pool засвараас өмнө, өөр build дээр third-set-ийг нэг удаа ажиллуулсан (baseline). Тэр үед v2: 6/31, top-3 10, MRR 0.324. Энэ нь эзэмшигчийн «нэг удаа, эцсийн дараа» дүрмээс өмнө хийгдсэн. Reach floor, bonus, default шийдвэр энэ тоонд тулгуурлаагүй (augmented, holdout, self-match, Merkel болон lower-body видеон дээр).

## Нээлттэй асуудал ба шалгаагүй зүйлс

- **Төвийг сахисан зогсолт (neutral) хэмжигдээгүй.** `~/meme-neutral/` хавтас одоогоор алга. Одоо байгаа лицензтэй fixture-ийн кадрууд (Merkel-Raute поз, dab-crop) болон public sample-ууд тайван зогсолт биш тул тайван 5 кадр гаргаж болохгүй. `test:e2e:engine-v2 --neutral` ажиллуулаагүй. Шийдвэрт нөлөөлөхгүй: v2 FPS ба p95 нөхцөлд биш тул default v1 хэвээр байх нь хамаагүй.
- **Соронз (magnet):** v2 lower-body дээр Kamehameha 100% (bonus 13–20). v1 дээр ч Adios 47–55%, энэ нь 35%-ийн босгоос дээш. Соронзын асуудал v1-д ч байгаа, v2 үүнийг шийдээгүй.
- **Холдаутын 2 клип** (`gangnam-holdout-psy07`, `gangnam-holdout-psy08`) v2 floor 0.3-т буурсан. (клип тус бүрийн жагсаалт дээр).
- **Bonus 20 v1-д** зөвхөн 60 секундийн хэмжилттэй. Live-д урт хугацааны нөлөө баталгаагүй.
- **Augmented top-1** 78.6% (дундаж 77.9%) < 90% зорилт.
- **Хурдны зорилт** (≥ 2× FPS, p95 ≤ 45 мс) хангагдаагүй. Солилтын ≤ 300 мс, flicker ≤ 0.5 мөн хангагдаагүй.
- **Merkel-Raute v2-д top-1 биш.** Bonus 20-д top-3, гэхдээ «Hide the Pain Harold» түрүүлдэг.
- **Олон лавлах** (multi-reference): хийгээгүй.
- **Бодит утас, Safari/Firefox, бодит хүний сорил:** хийгээгүй. Бүх хэмжилт headless Chrome, fake camera дээр.
- **Commit `07ba54d`-ийн мессежид `results/reach/` гэж бичсэн.** Тэр зам байхгүй; үнэн зам нь `docs/engine-v2-data/reach/`. Түүхийг дахин бичээгүй.
- Data файлуудад байсан бүтэн гэрийн замыг `~/` болгож товчилсон. Тоон утга өөрчлөгдөөгүй.

## Дахин ажиллуулах

```sh
# Floor ба bonus нь build-д түгжигдэнэ
VITE_VECTOR_REACH_FLOOR=0.3 VITE_RANKING_VERIFIED_BONUS=20 npm run build

# Augmented: нэг давталтаар бүх floor (extraction нэг удаа)
node scripts/evaluate-augmented-vectors.mjs --manifest <manifest.csv> \
  --widths 256,320,384 --floors 1,0.6,0.5,0.4,0.3 --out <augmented.json>

# Holdout ба self-match (v1, v2 хоёулаа)
node scripts/evaluate-engines.mjs --dist dist --self-match --out <self.json>
node scripts/evaluate-engines.mjs --dist dist --manifest <holdout-local.json> \
  --consent-confirmed --out <holdout.json>

# Камерийн хэмжилт: APP_QUERY-ээр engine сонгоно; үр дүнд engine бичигдэнэ
APP_QUERY='?engine=v2' node scripts/measure-community-share.mjs --dist dist \
  --fixture <merkel.y4m> --seconds 60 --label check --out <check.json>

# Хурд: машин чөлөөтэй үед
node scripts/bench-engine-profile.mjs --dist dist --out <profile.json> \
  --case 'engine=v1' --case 'engine=v2'

# Солилт ба flicker (3 ажиллуулалт тус бүр)
node scripts/measure-swap.mjs --dist dist --cases 'engine=v1&cpu=1,engine=v2&cpu=1' \
  --runs 3 --out <swap.json>
```
