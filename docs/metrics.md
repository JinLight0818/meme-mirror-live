# Хэмжилтийн тэмдэглэл

Энэ файл нь үе шат бүрийн **өмнөх / дараах** бодит хэмжилтийг бичнэ. Тоо зохиогоогүй; бүх утга дараах командуудаар гарсан.

**Чухал:** доорх бүх хэмжилт нь **headless Chrome + software GL (swiftshader) + Chrome fake camera (Y4M)** дээр хийгдсэн. Энэ нь бодит утас, GPU, эсвэл хүний дуурайлтын сорил **биш**. Үүнийг бодит хүний сорил гэж хэзээ ч нэрлэхгүй.

## Орчин

| Зүйл | Утга |
|---|---|
| Суурь | `main` @ `93e1c39` |
| OS / CPU / RAM | Linux 7.0.0-43-generic, Intel Core 5 120U (12 урсгал), 14 GB |
| Node | v24.23.0 (`engines: >=24`) |
| Python | 3.12.16 — `.venv` (requirements.txt), `npm`-ийн `python3` дуудлагад PATH-д `.venv/bin` урдаа тавьсан |
| Chrome | Google Chrome 157.0.8103.38, headless |
| Команд ажиллуулсан орчин | Linux bash. Windows PowerShell дээр бүрэн ажиллуулж шалгаагүй |
| Fake camera | `/tmp/meme-mirror-fake-camera.y4m` (Merkel-Raute demo-ээс үүссэн, 640×480) |
| Patch | `meme-mirror-fix.patch` олдсонгүй (repo болон `~/` доор хайсан) → `git apply` хийгдээгүй |

## Үе шат 0 — суурь (`main` @ `93e1c39`)

| Шалгалт | Команд | Үр дүн |
|---|---|---|
| Тест | `npm test` | 162 passed, 2 skipped (benchmark, simulation — `BENCH=1`, `SIM=1`) |
| Typecheck | `npx tsc --noEmit` | алдаагүй |
| Build | `npm run build` | алдаагүй |
| Каталог | `npm run catalog:verify` | 25 мем, 25 reference, 26 panel; 975 дутуу (тайлагдсан) |
| Worker e2e | `npm run test:e2e:worker` | vision=worker, delegate=CPU, hands cadence 2; main-thread: featureMs mean 0.24 / p95 0.7; searchMs mean 0.42 / p95 1.7; stabilizeMs mean 0.04 / p95 0.1; inferMs mean 101.6 / p95 162.5 (n=32) |
| Hand cadence A/B | `npm run bench:hands` (1 ажиллуулалт) | every-1: mean 94.0, p95 117.3 (n=150); every-2: mean 74.9, p95 110.6 (n=160); **−20.3%** mean inferenceMs |
| Holdout (public, 9 фото) | `npm run eval:holdout` | Strict Top-1 **1/9 (11.1%)**, Top-3 **2/9 (22.2%)**; `facePresent=false` **7/9** клип |
| Каталогийн self-match | `npm run eval:self-match` | Top-1 **10/25 (40.0%)**, Top-3 **12/25 (48.0%)**; `face=no` олон лавлах дээр |
| Live (fake camera, `?debug=1`) | `npm run measure:live` | vision=worker, backend=CPU, hand=on; inferInterval=280ms, input=480px; inferFps 4, previewFps 15; **inferMs mean 135.1 / p95 197.7** (n=120, 33.5 сек); firstMatch 724 ms |
| Fake camera E2E | `npm run test:e2e:camera` | Merkel-Raute 78/100, live track OK |

### Тэмдэглэл

- **Holdout:** баримтад бичигдсэн 1/9, 2/9 таарсан. Өмнө нь «facePresent:false 6/9» гэж тэмдэглэгдсэн байсан, гэвч `data/eval/holdout-result.json`-ийн утга (мөн дахин ажиллуулсан үр дүн) **7/9** байна. Тоог 7/9 гэж засав.
- **Hand cadence:** README-д 3 ажиллуулалтын дундаж (84.9–89.2 → 65.0–68.9 мс) бичигдсэн. Энэ нь 1 ажиллуулалт (94.0 → 74.9 мс); үүнээс харахад хэмжилт орчин/ачаалалд мэдэгдэхүйц хамааралтай.
- **Self-match:** `public/media/` дээрх лавлах preview-ийг (720px WebP) `window.__memeMirrorEval.evaluate`-аар дамжуулсан — яг эх зургийн биш. Нэг лавлах = нэг туршилт. Бодит хүн оролцоогүй.

## Өмнөх / дараах хүснэгт (үе шат бүрт нэмнэ)

| Хэмжигдэхүүн | Суурь (`93e1c39`) | |
|---|---:|---|
| Holdout Strict Top-1 | 1/9 | |
| Holdout Top-3 | 2/9 | |
| Holdout `facePresent=false` | 7/9 | |
| Self-match Top-1 | 10/25 | |
| Self-match Top-3 | 12/25 | |
| Live inferMs p95 (headless CPU) | 197.7 мс | |
| Live inferFps (headless CPU) | 4 | |
| Каталогт бэлэн мем | 25 | 1000-ийн зорилтоос 975 дутуу |

## Тодорхойгүй / хийгдээгүй

- Бодит хүний дуурайлтын Top-1/Top-3 — **хэмжигдээгүй** (зөвшөөрөлтэй бичлэг байхгүй).
- Утас, Safari, Android камерын FPS — **хэмжигдээгүй**.
- GPU delegate бодитоор ажилласан эсэх — headless software GL дээр `backend=CPU`; бодит GPU хэмжилт байхгүй.
