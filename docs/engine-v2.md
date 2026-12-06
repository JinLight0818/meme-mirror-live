# Meme Mirror хөдөлгүүр v2

Туршилтын хөдөлгүүрийг `?engine=v2`-оор сонгоно. `?engine=v1` нь 598 мемтэй `main`-ийн `65c16b4` commit дахь эрэмбэлэлтийг хэрэглэнэ. Ажлын явцад энэ commit нэгтгэгдэж, v1 verified bonus 13 болсон. `features-6` багц болон камерын шалгалтууд хүлээгдэж байгаа тул анхдагч нь v1. Энэ ажлыг `feat/engine-v2` салбарын тусдаа checkout-д хийсэн.

## Хэмжилт

| Хэмжүүр | Даалгаварт өгсөн өмнөх дүн | Энэ build дээр v1 → v2 | Зорилт |
| --- | --- | --- | --- |
| Инференц, headless CPU | ~8–15 FPS | Хэмжигдээгүй | ≥ 2× |
| Кадрын inference p95 | ~92 мс | Хэмжигдээгүй | ≤ 45 мс |
| Поз солигдсоноос мем харагдах хүртэл | ~500 мс | Хэмжигдээгүй | ≤ 300 мс |
| Тогтвортой позын flicker / 10 с | 0–2 | Хэмжигдээгүй | ≤ 0.5 |
| Augmented self-match top-1 | — | Хэмжигдээгүй | ≥ 90% |
| Төвийг сахисан зогсолтын хамгийн их top-1 хувь | 50–100% | Хэмжигдээгүй | ≤ 25% |
| Holdout MRR | 0.14 | Хэмжигдээгүй | Муудахгүй |
| Third-set top-1 | 4/31 | Энэ удаа ажиллуулаагүй | Муудахгүй |
| Self-match top-1 | 22/25 | Хэмжигдээгүй | Муудахгүй |

Өмнөх 50–100% нь тус бүрдээ өөр позтой түүхэн туршилтаас гарсан. Төвийг сахисан таван кадрын суурь хэмжилт тусад нь шаардлагатай. Өмнөх holdout болон self-match-ийн мөрүүд локал JSON-д байна. [Blended ranking](blended-ranking.md), [holdout](../data/eval/holdout-result.json), [self-match](../data/eval/self-match-result.json).

Суурь профайлын туршилт локал сервер нээхэд `listen EPERM` алдаагаар дууссан. Chrome-г сервергүй pipe горимоор шалгахад `setsockopt EPERM` гарсан. `test:e2e:all` болон `catalog:features:v2` мөн сервер асаах үед зогссон. [Суурь профайлын оролдлогын JSON](engine-v2-data/baseline-attempt.json).

Тусгаарласан хайлтын тест 1,000 нийлэг 104 хэмжээст вектор дээр 500 хайлт хийв. Хайлтын дундаж 0.470 мс, p95 0.578 мс, дээд утга 1.102 мс. Орчин нь Node 24.23.0, Linux, Intel Core 5 120U CPU. 1/5/15 минутын машины ачаалал эхлэл ба төгсгөлд 1.24/1.68/1.44 байв. Хөтчийн FPS болон бодит каталогийн хайлтын хугацааг тусад нь хэмжинэ. [Хайлт бүрийн түүхий JSON](engine-v2-data/search-node.json).

Эх зургийн checksum шалгалт 25 verified, 573 community зураг дээр амжилттай. Шинэ `public/data/vectors.json`-ийг IMAGE горимын MediaPipe-аар үүсгэх алхам хүлээгдэж байна. `tsc`, Vitest, production build, одоогийн `catalog:verify` амжилттай. [Зургийн эхийн JSON](engine-v2-data/source-inventory.json).

## Хэрэгжүүлэлт

- `features-6` нүүрний төвлөрүүлсэн blendshape ба толгойн өнцөг, мөрөөр нормчилсон бие, хуруу болон бугуйн байрлал ашиглана. Хоёуланд нь ажиглагдсан хэмжээсийг маскаар сонгож, хэвийн ба толин чиглэлийн илүү оноог авна. Лавлахад харагдсан, камерт харагдаагүй хэмжээсийн хувьд бага торгуультай.
- Live v2 нь One Euro filter ба хугацаатай hysteresis хэрэглэнэ. Ойролцоо оноотой шинэ мемүүдэд 30 секундийн давталтын түүх ашиглана. Жин 0.50/0.35/0.15, зөрүү 3 оноо, барих хугацаа 110 мс нь туршилтын эх утгууд. Эдгээрийг dev болон flicker хэмжилтээр баталгаажуулна.
- v2 видео callback-аар шинэ кадр авах ба нэг bitmap эсвэл worker хүсэлт дуусаагүй үед дараагийн кадрыг алгасна. Өргөн, gating, cadence-ийн туршилтыг URL параметрээр ажиллуулна. Шууд bitmap resize болон бэлэн болсон зургийг decode хийж кэшлэх замыг тусад нь хэмжинэ.
- `?engine=v2` камерын public санг шинэ вектороор хайна. Багц дутуу үед live хайлт v1 эрэмбэлэлтээр үргэлжилж, `vectorCatalogReady` төлөв `false` гарна. Түүхэн regression-д зориулсан `?eval=1` v2 багцгүй бол алдаа өгнө. Хувийн мем, ordered mimic, тусгай хоёр хүний scene онооны хуучин замыг ашиглана.
- Holistic-ийн туршилт локал `public/models/holistic_landmarker.task` файлтай worker дээр ажиллана. Суусан API нь blendshape өгч чаддаг ч v2 нүүрний өнцөгт хэрэгтэй матрицын гаралт байхгүй. `glCopies=1` нь WebGL-ийн texture upload болон readback API дуудлагыг бүртгэнэ. Бодит GPU дамжуулалт, утас, Safari, бодит хүний сорил хүлээгдэж байна. [MediaPipe Holistic API](https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/tasks/web/vision/holistic_landmarker/holistic_landmarker.ts), [Google-ийн загварын жишээ](https://github.com/google-ai-edge/mediapipe-samples-web/blob/main/src/tasks/holistic-landmarker.ts).

Камерын кадр болон хувийн зураг хөтөч дотроо боловсруулагдана. Профайл JSON-д хугацаа, нэргүй runtime тоолуур, мемийн ID хадгалагдана. Шинэ pack зөвхөн нийтэд ил байсан лавлах зургаас үүснэ.

## Дахин ажиллуулах

Chrome болон локал сервер ажиллах машин дээр нэг удаад нэг хэмжилт ажиллуулна. Эхний профайлаар загвар бүрийн хугацааг харж, дараа нь баталгаажсан өргөн ба gating-ийн хувилбаруудыг харьцуулна. Holistic загваргүй build үндсэн загваруудаар үргэлжилнэ. Тестийн тайлангаас `modelPipeline`, `backend` болон `vectorCatalogReady`-г шалгана.

```sh
npm run build
node scripts/bench-engine-profile.mjs --case 'engine=v1' --out data/eval/engine-baseline.json

npm run catalog:features:v2 -- --manifest ../meme-pack/manifest.csv --report data/eval/vector-pack.json
node scripts/evaluate-augmented-vectors.mjs --manifest ../meme-pack/manifest.csv --widths 256,320,384 --out data/eval/engine-augmented.json
npm run build

node scripts/bench-engine-profile.mjs --out data/eval/engine-profile.json \
  --case 'engine=v1' --case 'engine=v2' \
  --case 'engine=v2&width=256' --case 'engine=v2&width=320' --case 'engine=v2&width=384' \
  --case 'engine=v2&modelGating=visibility' --case 'engine=v2&modelGating=alternate' \
  --case 'engine=v2&capture=legacy' --case 'engine=v2&decode=0'
node scripts/measure-swap.mjs --cases 'engine=v1&cpu=1,engine=v2&cpu=1' --out data/eval/engine-swaps.json
node scripts/evaluate-engines.mjs --self-match \
  --manifest ../meme-mirror-live/data/eval/local/holdout-local.json --consent-confirmed \
  --out data/eval/engine-regressions.json
```

Neutral manifest-ийн `frames` массивд урьдчилан тогтоосон таван өөр, тайван зогсолтын локал зургийн зам өгнө. Эдгээр жишээ зураг одоогийн ажлын хавтсанд алга. `width`, `modelGating`, `holdMs`, `margin`-ийн туршилтыг third-set-ээс өмнө дуусгаж, сонгосон тохиргоог build-д түгжинэ. `margin` ба `holdMs` URL тохиргоог swap script-ийн `--cases` аргумент дотор `profile=1`-тэй ажиллуулна.

```sh
npm run test:e2e:engine-v2 -- --neutral data/eval/local/neutral.json --out data/eval/engine-camera.json
node scripts/evaluate-engines.mjs \
  --manifest ../meme-mirror-third-set/data/eval/local/third-local.json --consent-confirmed \
  --out data/eval/engine-third-set.json
```

Одоо commit болон PR байхгүй. Камерын бүх gate ногоон болсны дараа commit хийнэ.
