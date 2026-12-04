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
| JSON (Node serializer) | 3,706,991 байт · 3.53 MiB |
| Gzip | 556,325 байт · 543.3 KiB |
| Brotli | 24,092 байт · 23.5 KiB |
| fetch + parse + validate (локал, gzip) | **92.2 ms** |
| JSON.parse | 7.34 ms |
| `validateIndex` | 1.22 ms |
| `searchCatalog` (1000 мөр) | 12.54 ms |
| Эхний нээлтэд татсан зураг | **3 / 52** (5.8%) |
| Индекс transfer | 120,958 байт |
| Индекс локал duration | 6.2 ms |

Brotli нь ижил 24 загварын давтагдсан бүтэцтэй synthetic өгөгдөл тул
хамгийн сайн нөхцөл; бодит 1000 өөр мөрөнд gzip/brotli харьцаа өөр байна.

### Build үе шат (Python, synthetic)

| Үе шат | Утга |
|---|---:|
| 1000 мөр assemble | 0.095 s |
| JSON serialize | 0.039 s |
| Python serializer хэмжээ | 4,887,146 байт |
| Gzip | 599,828 байт · 585.8 KiB |
| 1000 WebP preview (720px, q84) | **25.3 s** · 25.3 ms/мөр |
| 1000 feature-cache lookup | 3.6 µs/мөр |

Python serializers нь reference/panel талбаруудыг бүрэн хуулсан тул Node-ийн
1000 хуулбараас том; хоёулаа synthetic.

### Бодит 13 мөрийн build

| Нөхцөл | Хугацаа |
|---|---:|
| Бүх feature кэштэй | **13.31 s** |
| 8 шинэ features-4 extraction-тай | **21.42 s** |
| 1000 мөр (кэштэй feature + 1000 preview + индекс) | **~25.5 s** |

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
