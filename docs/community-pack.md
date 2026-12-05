# Community pack: Imgflip hotlink (option D)

Status: the owner approved option D (Imgflip hotlink; no community image is hosted here), the 698-meme list, and verified-first ordering (option A) on 2026-12-05. Branch `feat/imgflip-pack`. Not merged; the owner merges.

This site does not host any community meme image. `public/data/pack.json` holds each meme's signals and its Imgflip image URL. The browser loads that image from Imgflip when the meme is shown, and every shown meme links to `https://imgflip.com`. The copyright question is not settled. The Imgflip terms (checked 2026-12-05) allow embedding an Imgflip-hosted image only with a hyperlink back to imgflip.com; hotlinked images without that link are "subject to removal". The general clause says content may not be used without the owner's permission unless otherwise permitted by law. Each shown meme links back, as the terms require. The owner accepted the copyright risk.

## What the camera searches

Verified memes come first. A community meme is searched only for a frame where no verified meme (or personal meme, in the mix setting) is eligible and no scene candidate applies.

| Path | Searches | Community meme? |
|---|---|---|
| Live camera, find mode | verified (plus personal, if mixed); community only when nothing above is eligible | yes, as above |
| Live camera, personal pack alone | personal memes only | never |
| Daily challenge and mimic mode | the target meme only | never |
| Sample-picture test and demo search | verified catalog | never |

Community memes are never written into the verified index, `index.json`, `catalog:verify`, or the licence rules.

## Files

- `public/data/pack.json`: 698 items, schema 1, feature model `mediapipe-tasks-1.2.3/features-5`. Each item: `id`, `name`, `source_url` (the Imgflip image URL), `width`, `height`, and `features` (`facePresent`, `bodyVisible`, `handsInFrame`, `signals`, `quality`). No hash, no sha256, no collector style, and no personal data.
- `public/data/removals.json`: `{"schemaVersion":1,"removed":[]}`. A listed id is never searched. If this file cannot be read, no community meme is searched (fail closed).
- `src/community-pack.ts`: loader and parser. Any failure (missing or invalid pack, another feature model, unreadable removals) leaves the verified catalog alone.
- `scripts/build-community-pack.mjs`: builds `pack.json` from the collector manifest snapshot, the frozen copies, the extracted features and the verified source images. Warns when the manifest's sha256 differs from the recorded one.
- `tests/community-pack.test.ts`: parser, fail-closed, removals, host allowlist, duplicates, search index.
- `tests/community-pack-e2e.mjs`: browser checks (`npm run test:e2e:community`, also part of `test:e2e:all`).
- `scripts/measure-community-share.mjs`: share of frames with a community result, on the fake camera (`npm run measure:community-share`).

## Source and how it was built

- Source manifest: `~/meme-pack/manifest.csv`, sha256 `8b124fac260a8328fe9b9b2565f8c0fa84d13a02adbe3b2f5f6d8bd94a556720`. The build used a snapshot copy of this file (848 kept rows, 760 on Imgflip hosts). `scripts/build-community-pack.mjs` prints a warning when the manifest's sha256 differs.
- Images: the build read 760 frozen copies, each checked against the manifest's sha256. They were copied out of `~/meme-pack/images`, which was not changed. No image is in the repository.
- Features: `scripts/extract-features.mjs` in IMAGE mode, one job per meme (`key` = `imgflip-<slug>`, box `[0,0,1,1]`), feature model features-5. 760 rows; 62 have no face and no body.

Rebuild from the frozen inputs:

```
node scripts/build-community-pack.mjs \
  --manifest <snapshot of manifest.csv> --images <frozen copies dir> \
  --features <features.json> --verified data/raw/sources \
  --out public/data/pack.json --report <report.json>
```

`data/raw/sources` is not in git. The build stops if it is missing.

Checked on 2026-12-05: rebuilding from these inputs reproduces `public/data/pack.json` byte for byte (`cmp`, 457,800 bytes). A manifest with a different sha256 (a copy with only its final newline removed, rows unchanged) prints the WARNING line and still writes the identical file.

## Rules and counts

| Step | Count |
|---|---|
| Kept rows in the manifest | 848 (760 Imgflip-hosted, 88 memegen) |
| Skipped: not an Imgflip host (memegen; owner decision) | 88 |
| Skipped: no face and no body in the features (cgi 23, cartoon 19, photo 15, unsure 5, as classified in the manifest) | 62 |
| Skipped: pHash within 8 of a verified source image, either orientation | 0 |
| Skipped: pHash duplicate of an earlier pack meme | 0 |
| **In the pack** | **698** (metameme 668, imgflip 17, memefact 13) |

The verified overlap check compares against 26 source images: the 25 catalog templates plus `t-pose`, which is in `data/raw/sources` but excluded from the catalog (`too-few-visible-signals`, in `public/data/catalog-report.json`). Including `t-pose` is the conservative choice.

The hash function and the distance rule are the app's (`src/private-pack/hash.ts`). The 32x32 greyscale resize runs in sharp here, not in the browser canvas, so a distance near the threshold can differ from the browser's.

Count history: an earlier manifest had 788 Imgflip-hosted rows, and that list was not kept. The current manifest has 760, after a collector run that I did not start (pid 831129). The 28-row difference is not checked row by row. The owner approved the 698-meme result on 2026-12-05.

## Measurements

Local machine, headless Chrome with swiftshader. Absolute numbers depend on load.

- `pack.json`: 457,800 bytes raw; 66,965 bytes gzip (level 9), 69,599 bytes gzip (default level).
- Load (local static server, 5 runs): `pack.json` fetch median 6.4 ms, parse median 1.6 ms; `removals.json` fetch median 2.2 ms.
- Searchable memes: 723 (698 community and 25 verified).

### Share of frames with a community meme (fake camera, `scripts/measure-community-share.mjs`, 30 s each)

| Fixture | Pose | Frames | Community share (search) | Community share (shown) | Sampled shown, 1 Hz | Mean score of shown community memes | Distinct community memes sampled |
|---|---|---|---|---|---|---|---|
| `merkel`: `public/samples/merkel-demo.webp`, looped (CC BY 3.0, another frame of Merkel-Raute) | verified: Merkel-Raute | 296 | 0% | 0% | 0% | — | 0 |
| `still crop`: bottom 45% of `public/samples/dab-demo.webp`, looped (CC BY-SA 4.0); the head is outside the crop | lower body only, no face | 297 | 72.4% | 72.7% | 66.7% | 76.1 | 2 (one of them on 19 of 30 samples) |

Other runs on the still crop: 73.5% of 196 frames (an earlier 20 s run), and 84.6% of frames in the end-to-end test's 26-frame run. "Search" is the share of frames where the community tier produced a candidate; "shown" is the share where a community meme was displayed.

The counters do not split the other ~28% of still-crop frames. For those frames either a verified or scene candidate was eligible, or the community search found nothing.

Search time: `searchMs` on the still crop (297 frames, including the community search) has mean 1.76 ms and p95 3.4 ms. On the verified Merkel pose (296 frames, where the community search does not run) it is mean 0.24 ms and p95 0.4 ms.

### Swap latency (`scripts/measure-swap.mjs`, 3 runs each)

Two builds, run back to back on the same fixture (merkel pose, then dab-demo pose; 3 runs each, 18 transitions per build):

| Build | Transitions | Missed | Latency mean | p50 | p90 | max | Flicker per 10 s (mean) | False switches | Steady search, mean / p95 |
|---|---|---|---|---|---|---|---|---|---|
| with pack (`dist`) | 18 | 0 | 768 ms | 934 ms | 1050 ms | 1166 ms | 2.7 | 0 | 0.3 / 0.6 ms |
| without pack (`pack.json` removed from a copy) | 18 | 0 | 931 ms | 668 ms | 1583 ms | 1601 ms | 3.2 | 0 | 0.4 / 0.7 ms |

- Both builds are above the ≤ 550 ms target agreed for the simple mirror. The earlier V2 runs in that session measured 467–549 ms mean, on a machine state I did not record, so this run cannot be compared with them directly.
- The two builds differ in both directions across the percentiles (p50 is higher with the pack; mean, p90 and max are lower). The difference is within run-to-run spread, so it is not a pack effect.
- The expected memes in this fixture are verified (Merkel-Raute, then Voguing), so the community tier does not run. These numbers measure the verified path only. Community swap speed was not measured.

## Verification

Run on 2026-12-05 on branch `feat/imgflip-pack`, on top of `origin/main` 8a72997.

| Gate | Result |
|---|---|
| `npx tsc --noEmit` | pass |
| `npx vitest run` | 27 files passed, 3 skipped; 244 tests passed, 4 skipped (BENCH-gated). Includes the 20 community-pack tests. |
| `npm run build` | pass |
| `npm run test:python` | 35 tests, OK |
| `npm run catalog:verify` | exit 0. Index, previews, attribution, rights, aliases and checksums are consistent. It also reports `target not met: 25 camera-ready, 975 short`, which is the existing state of the verified catalog and is not changed here. |
| `npm run test:e2e:all` | pass: browser smoke, fake camera, worker and fallback, two-person, daily GIF, still isolation, vision fallback, private pack, community pack |
| `npm run test:load-budget` | pass: 0 initial image requests; `index.json` transfer 130,168 bytes |
| Community pack rebuild | byte-identical to `public/data/pack.json`; a changed manifest prints the WARNING |

Not run: `npm run test:pages` (it checks the deployed site, which does not have this change yet). `eval:mimic`, `eval:self-match` and `eval:holdout` were not re-run: they are offline, use the verified matcher, and this change does not modify it. No measurements were taken on a phone.

## Limits

- No labelled set exists for community memes, so the accuracy of a community result is not measured. The numbers here show how often one is shown and its score, not whether it is right.
- The still crop is not a neutral pose. It is the legs and lower torso of a dab photo, held still. The repository has no licensed plain-pose photo that no verified meme matches, so the owner's "plain still pose" check is only approximated.
- Concentration: on the still crop, 2 distinct memes appear in 30 s, and one of them on 19 of 30 samples. Whether ~72% is too many is for the owner to decide. No score floor or share cap is set.
- Community features come only from the automatic IMAGE pipeline. The 25 verified templates were hand-curated; the community ones were not.
- A false top-1 is possible. "Man and woman microphone" scored 95/100 over the verified Merkel fixture before verified-first ordering was added. Near-zero upright-posture references may explain this (see the nae-nae note in memory, `meme-mirror-nae-nae-e1-candidate`), but that was not verified for community memes.
- The swap fixture (`measure-swap.mjs`: merkel pose, then dab-demo pose) expects Merkel-Raute and Voguing, both verified, so it does not exercise the community tier. Its numbers show whether loading the pack slows the verified path, not community swap speed.
- Offline evaluations (`eval:mimic`, `eval:self-match`, `eval:holdout`) do not reference the community code and use the verified matcher, which this change does not modify. They were not re-run.
- A community image that fails to load is dropped for the rest of the session, with no retry.
- `test:pages` checks the deployed site; it was not run for this branch.

## Privacy

- The camera image stays on the device. The e2e test records every request during the camera runs and fails on anything other than a GET to this site or to Imgflip, or on any request with a body.
- Showing a community meme makes the browser request its image from Imgflip. Imgflip receives the visitor's IP address and the Referer header that the browser's default policy sends (the site origin, in current browsers). The owner chose the default policy.
