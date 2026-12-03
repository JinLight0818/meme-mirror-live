# Хүний дуурайлтын үнэлгээ (локал)

Энэ хавтас нь **зөвшөөрөлтэй хүний бичлэг/кадр ашиглах** үнэлгээний оролтын жишээ, заавар. Бодит хүний бичлэг репод байхгүй бөгөөд commit хийхгүй.

## Юу үнэлэх вэ

- Нэг клип = нэг бие даасан хүний сорил. Клипийн олон кадрыг тусдаа хүн гэж тоолохгүй; кадр бүрийн оноог мем тус бүрээр хамгийн өндрөөр нь нэгтгээд дараа нь эрэмбэлнэ.
- `selected` — тухайн клипээр дуурайх ёстой байсан мем.
- `acceptable` — бас зөв гэж үзэх өөр хариу (жишээ нь ойролцоо поз).
- `visibleBody` — тухайн кадрт үнэхээр харагдсан хэсэг (`head`, `hands`, `upper_body`, `legs`).
- `category` — `head`, `hand_face`, `upper_body`, `full_body` эсвэл `unspecified`.
- `frames` — нэг клипийн кадрууд; эсвэл `video` өгвөл `--max-frames` хүртэл кадр авна (ffmpeg шаардлагатай).

## Manifest

`example-manifest.json` нь репод байгаа **нийтийн demo зураг** ашигласан жишээ; энэ нь хүний судалгаа биш. Бодит материал ашиглахдаа:

```bash
mkdir -p data/eval/local
# 1) зөвшөөрөлтэй бичлэг/зургаа data/eval/local/ доор хуулна (gitignore-д байна)
# 2) data/eval/local/manifest.json үүсгэнэ:
{
  "dataset": "consented-2026-12",
  "consent": "Бичлэг бүрд оролцогчийн бичгээр өгсөн зөвшөөрөл байгаа; зөвхөн локал.",
  "clips": [
    {
      "id": "p01-merkel-1",
      "person": "p01",
      "category": "hand_face",
      "selected": "merkel-raute",
      "acceptable": ["tebowing"],
      "visibleBody": ["head", "hands"],
      "frames": ["p01/merkel-01.jpg", "p01/merkel-02.jpg"]
    }
  ]
}
```

Бичлэг, кадр, manifest-ийг `.gitignore` хамгаална. Хувийн өгөгдлийг commit, upload, screenshot хийхгүй.

## Ажиллуулах

```bash
npm run build
npm run eval:mimic -- --manifest data/eval/local/manifest.json --consent-confirmed --out /tmp/meme-eval.json
```

Жишээ (нийтийн demo, хүний судалгаа биш):

```bash
npm run eval:mimic -- --manifest data/eval/example-manifest.json --consent-confirmed
```

Гаралт нь `Top-1`/`Top-3`-ыг **strict** (зөвхөн `selected`) ба **acceptable** (selected + acceptable) гэж, ангилал тус бүрээр нэгтгэнэ. Клипийн тоо, кадрын тоо тусдаа харагдана.

## Тайлангийн дүрэм

- Нийтийн demo, fake camera, синтетик unit тестийн дүнг хүний судалгааны `Top-1/Top-3`-тай хольж бичихгүй.
- Хүний материалгүй бол `Top-1/Top-3`-ыг «хийгээгүй» гэж тодорхой бичнэ.
- Хэдхэн клиптэй жижиг түүврийг статистик дүгнэлт гэж тайлбарлахгүй; зөвхөн тухайн оролтын үр дүн гэж үзнэ.
