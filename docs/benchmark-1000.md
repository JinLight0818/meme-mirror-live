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
| JSON (Node serializer) | 3,714,647 байт · 3.54 MiB |
| Gzip | 557,015 байт · 544 KiB |
| Brotli | 18,465 байт · 18 KiB |
| fetch + parse + validate (локал, gzip) | **78.9 ms** |
| JSON.parse | 7.05 ms |
| `validateIndex` | 1.07 ms |
| `searchCatalog` (1000 мөр) | 9.25 ms |
| Эхний нээлтэд татсан зураг | **3 / 28** (10.7%) |
| Индекс transfer | 60,474 байт |
| Индекс локал duration | 2.1 ms |

Brotli нь ижил 12 загварын давтагдсан бүтэцтэй synthetic өгөгдөл тул
хамгийн сайн нөхцөл; бодит 1000 өөр мөрөнд gzip/brotli харьцаа өөр байна.

### Build үе шат (Python, synthetic)

| Үе шат | Утга |
|---|---:|
| 1000 мөр assemble | 0.10 s |
| JSON serialize | 0.03 s |
| Python serializer хэмжээ | 4,911,024 байт |
| Gzip | 604,710 байт · 590.5 KiB |
| 1000 WebP preview (720px, q84) | **27.0 s** · 27.0 ms/мөр |
| 1000 feature-cache lookup | 3.7 µs/мөр |

Python serializers нь reference/panel талбаруудыг бүрэн хуулсан тул Node-ийн
1000 хуулбараас том; хоёулаа synthetic.

### Бодит 13 мөрийн build

| Нөхцөл | Хугацаа |
|---|---:|
| Бүх feature кэштэй | **5.25 s** |
| 7 шинэ/өөрчлөгдсөн feature extraction-тай | **7.36 s** |
| 1000 мөр (кэштэй feature + 1000 preview + индекс) | **~27.2 s** |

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
