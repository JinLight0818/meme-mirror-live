# 1000-мөрийн synthetic benchmark

Энэ хэмжилт нь **зөвхөн benchmark** юм. `python/benchmark_catalog.py` болон
`BENCH=1 npx vitest run tests/benchmark.test.ts` нь одоогийн 12 бодит
загварыг 1000 өвөрмөц ID болгон хуулж, индексийн хэмжээ/ачааллыг хэмждэг.
Synthetic индекс, media нь `public/` руу бичигдэхгүй; 1000 өөр эх сурвалж
гэсэн үг биш.

## Хэмжсэн орчин

- Node 24.23.0, npm 11.21.3
- Python 3.14.4, Pillow, numpy, OpenCV 5.0.0
- Chrome 157 (headless), Linux
- Локал Pages server (production `dist/`), gzip

## Үр дүн

### Индексийн хэмжээ ба ачаалал (browser)

| Хэмжигдэхүүн | Утга |
|---|---:|
| Мөр | 1,000 |
| JSON (Node serializer) | 3,655,599 байт · 3.49 MiB |
| Gzip | 544,164 байт · 531.4 KiB |
| Brotli | 18,612 байт · 18.2 KiB |
| fetch + parse + validate (локал, gzip) | **97.6 ms** |
| JSON.parse | 6.83 ms |
| `validateIndex` | 1.08 ms |
| `searchCatalog` (1000 мөр) | 17.2 ms |
| Эхний нээлтэд татсан зураг | **3 / 28** (10.7%) |
| Индекс transfer | 59,422 байт |
| Индекс локал duration | 5.3 ms |

Brotli нь ижил 12 загварын давтагдсан бүтэцтэй synthetic өгөгдөл тул
хамгийн сайн нөхцөл; бодит 1000 өөр мөрөнд gzip/brotli харьцаа өөр байна.

### Build үе шат (Python, synthetic)

| Үе шат | Утга |
|---|---:|
| 1000 мөр assemble | 0.118 s |
| JSON serialize | 0.028 s |
| Python serializer хэмжээ | 4,823,288 байт |
| Gzip | 590,225 байт · 576.4 KiB |
| 1000 WebP preview (720px, q84) | **28.3 s** · 28.3 ms/мөр |
| 1000 feature-cache lookup | 3.57 µs/мөр |

Python serializers нь reference/panel талбаруудыг бүрэн хуулсан тул Node-ийн
1000 хуулбараас том; хоёулаа synthetic.

### Бодит 13 мөрийн build

| Нөхцөл | Хугацаа |
|---|---:|
| Бүх feature кэштэй | **6.63 s** |
| 13 шинэ features-4 extraction-тай | **12.41 s** |
| 1000 мөр (кэштэй feature + 1000 preview + индекс) | **~28.5 s** |

1000 мөрөнд хуучин 999 зургийн шинжийг дахин гаргахгүй: кэш нь
`sourceSha256 + normalized panel box + FEATURE_MODEL + extractor version`
гэсэн fingerprint-ээр таарна. Зөвхөн шинэ эсвэл өөрчлөгдсөн crop extract
хийгдэнэ.

## Дахин ажиллуулах

```bash
python3 python/benchmark_catalog.py --rows 1000 \
  --out /tmp/opencode/a2/catalog_benchmark.json
BENCH=1 npx vitest run tests/benchmark.test.ts
npm run test:load-budget   # npm run build-ийн дараа
```

`public/data/index.json`-ийг 1000 мөрөөр солих, synthetic media-г commit
хийх, эсвэл benchmark өгөгдлийг deploy хийх нь **буруу**.
