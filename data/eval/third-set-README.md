# Гурав дахь сорилын багц

Энэ багц нь тохируулгад ашиглахгүй, зөвхөн эцсийн шалгалтад зориулсан зурагт holdout юм. Бэлтгэх, шалгах явцад таних код ажиллуулаагүй, ямар нэг таних үр дүн эсвэл оноо хараагүй. Нэг зураг нэг сорил бөгөөд энэ нь хүний оролцоотой судалгаа биш.

- Суурь `main`: `3b8d6c3951569b618e660e9dbff2d50d7b98732f`.
- Эцсийн manifest-ийг түгжсэн commit: `3d95f2e9fb43536a1bae3259022223ae5e85db52`.
- Manifest файлын SHA-256: `48d1122b3d5eb952b3ce81c89efffa2ac59e76d3d206d45c94e507347513ebf6`.
- Нийт: **31 зураг, 12 template**; template бүр 2–3 зурагтай.

| Ангилал | Template | Зураг |
|---|---:|---:|
| `head` | 3 | 9 |
| `hand_face` | 3 | 9 |
| `upper_body` | 3 | 7 |
| `full_body` | 3 | 6 |

Зурагт үйлдэл нь нүдээр тодорхой харагдах шаардлага тавьсан. `selectionNote`-д харагдах үндэслэлийг бичсэн; `acceptable`-д таамагласан ойролцоо поз нэмээгүй. Ганц зурагт олон хүн ижил хөдөлгөөн хийсэн тохиолдолд тэр зураг нэг л сорил болно. `person` нь зураг тус бүрийн нэргүй тэмдэглэгээ болохоос хүмүүсийн ялгаатайг баталсан судалгааны ID биш.

## Эх сурвалж ба эрх

Зураг бүр Wikimedia Commons-ийн файлын хуудастай бөгөөд Commons API-ийн `imageinfo.extmetadata`-аас лиценз, зохиогч, эх сурвалж, тайлбарыг 2026-12-04-нд шалгасан. Manifest дахь `source`-д хуудас, яг татсан зургийн URL, лиценз, зохиогч болон боломжтой лицензийн URL бий. Сонгогдсон лицензүүд нь CC0, Public Domain, CC BY эсвэл CC BY-SA; ашиглахдаа зураг тус бүрийн attribution болон ShareAlike нөхцөлийг дагана. Commons-ийн тэмдэглэгээтэй зөрчилдсөн, тайлбартаа гуравдагч этгээдийн бүтээлийн эрхийг fair use гэж тайлбарласан PD/CC0 тохиолдлыг хассан.

Зургийн байт репод ороогүй; локал хуулбарууд `data/eval/local/third-set/` дотор байна. Энэ хавтас `.gitignore`-д орсон. `sha256`, `width`, `height` нь manifest-д заасан яг тэр URL-аас авсан байт болон EXIF чиглэлийг зассаны дараах хэмжээнд хамаарна; ижил Commons файлын өөр хэмжээ нь шинэ зураг биш.

## Давхцлын шалгалт

Manifest-д тухайн суурь commit-ийн **26 curated**, **9 holdout**, **6 нийтэлсэн demo** зургийн hash-ийн snapshot байна. Зураг болон лавлах бүрийг SHA-256-аар, мөн `python/common.py`-ийн 32×32 grayscale DCT pHash-аар харьцуулна. Бүтэн зураг, хэвтээ толин тусгал, төвийн 90%, 75%, 55% тайралт болон тэдгээрийн толин тусгалыг хооронд нь шалгаж, Hamming ≤8 бол давхцал гэж үзнэ. Локал зургууд байвал ORB/RANSAC геометрийн шалгалт төвөөс өөр хэсгийн тодорхой тайралт, толин тусгалын нэмэлт нотолгоо хайна.

Энэ нь мэдэгдэж буй дээрх эхүүдийн эсрэг шалгалт юм; интернэт эсвэл урьд өмнөх бүх хэрэглээнд уг зураг хэзээ ч харагдаагүйг батлах боломжгүй. Төсөөтэй боловч өөр файл, хэт жижиг эсвэл өөрчлөлт ихтэй тайралтыг автомат hash болон ORB бүрэн илрүүлнэ гэж батлахгүй. Шинэ curated/holdout/demo эх нэмэгдсэн бол тэдгээртэй дахин шалгаж, шаардлагатай бол багцыг шинээр түгжинэ.

Бүртгэсэн хасалтын жишээ (хайлтаар таарсан бүх зургийн бүрэн тооллого биш):

- **Эрх — 1:** `Planking at an art gallery opening 2.jpg` нь CC0 шошготой боловч тайлбартаа арын гуравдагч этгээдийн бүтээлийг fair use гэж дурдсан.
- **Давхцал — 3:** `Soccer dab .jpg` нь holdout-ийн хөлбөмбөгийн зургийн тайралт; `Owling at California State Fair.jpg` болон `20240809 Sana Minatozaki ... 03.jpg` нь нийтэлсэн demo зурагтай ижил Commons файл.
- **Поз тодорхойгүй — 4:** `Senators Tebowing (6690008413).jpg`, `Richmond Flying Squirrels vs. Akron Aeros (9219252691).jpg`-д нэг хүний Tebowing поз хангалттай тодорхой бус; `Wedding Dab.jpg`-д хосын нөгөө гарууд сунгагдаагүй; `160510 Conference Living well with(out) Dementia (26900170656).jpg`-д хуруунууд шулуун тул тухайн агшны хашилтын дохио хоёрдмол.
- **Чанар — 1:** `Kévin LePajolec.jpg`-ийг бага нягтралтай тул илүү тод зурагтай сольсон.

## Дахин шалгах

Node 24+, Python 3 болон `requirements.txt`-ийн Pillow, NumPy, OpenCV шаардлагатай. Дараах команд таних загвар ажиллуулахгүй:

```bash
npm run eval:third-set:check
npm run eval:third-set:check -- --online
```

Эхний команд бүтэц, лицензийн зөвшөөрөгдсөн жагсаалт, template ба ангиллын тоо, snapshot fingerprint-ийн зөрүүг шалгана. `--online` нь Commons API-гаас лиценз, зохиогч, файлын хуудсыг дахин уншиж, зөрчилтэй эрхийн тайлбар байгаа эсэхийг давхар шалгана. Локал зураг байвал bytes, хэмжээ, бүх hash болон геометрийн харьцуулалтыг бодитоор шалгана; гурав дахь багцын локал зураг байхад curated болон holdout-ийн 35 локал лавлах дутуу бол шалгалт алдаатай гарна. Локал зураг байхгүй үед хадгалсан fingerprint-үүдийг ашиглахыг гаралтад анхааруулна.

Шинэ checkout дээр локал хуулбаруудыг зөвхөн шалгалтад татах жишээ:

```bash
python3 - <<'PY'
import hashlib, json, urllib.request
from pathlib import Path
m = json.load(open('data/eval/third-set.json', encoding='utf-8'))
root = Path('data/eval/local/third-set')
jobs = [(root / 'images' / (x['id'] + '.img'), x['source']['image'], x['sha256']) for x in m['clips']]
for kind in ('curated', 'holdout'):
    jobs += [(root / 'references' / (kind + '-' + x['id'] + '.img'), x['image'], x['sha256']) for x in m['comparison'][kind]]
for path, url, expected in jobs:
    path.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(url, headers={'User-Agent': 'MemeMirrorThirdSet/1.0 (https://github.com/JinLight0818/meme-mirror-live)'})
    with urllib.request.urlopen(request, timeout=90) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != expected:
        raise SystemExit(f'Байт өөрчлөгдсөн: {url}; дахин хянаж түгжинэ үү')
    path.write_bytes(data)
print('Татаж, SHA-256 шалгалаа:', len(jobs))
PY
npm run eval:third-set:check -- --online
```
