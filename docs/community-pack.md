# Community pack: hotlink from Imgflip and memegen.link (option D)

Status, 2026-12-06: the owner decided that 88 memes from memegen.link (`api.memegen.link`) join the pack by hotlink. This reverses the 2026-12-05 note that memegen was dropped. The same day the owner chose one ranking for verified and community memes. The verified bonus is 13 (set by a rule the owner fixed; see `docs/blended-ranking.md`). memegen.link was hotlinked by owner decision; its terms and the rights of its images were not checked for this change. Each memegen meme links back to memegen.link, and the note reads "Зарим мем imgflip.com, memegen.link-ээс ачаалагдана".

Earlier status: the owner approved option D (Imgflip hotlink; no community image is hosted here), the 698-meme list, and verified-first ordering (option A), all on 2026-12-05. The same day the owner asked for a specificity rule (at least 2 reference signals at or above their characteristic). With threshold 2 it leaves 513 of the 698 in the pack. The owner accepted the 50% concentration on one meme for now (open question under Limits). Branch `feat/imgflip-pack`, PR #5. The owner approved merging PR #5, once, on 2026-12-05.

This site does not host any community meme image. `public/data/pack.json` holds each meme's signals and its Imgflip image URL. The browser loads that image from Imgflip when the meme is shown, and every shown meme links to `https://imgflip.com`. The copyright question is not settled. The Imgflip terms (checked 2026-12-05) allow embedding an Imgflip-hosted image only with a hyperlink back to imgflip.com; hotlinked images without that link are "subject to removal". The general clause says content may not be used without the owner's permission unless otherwise permitted by law. Each shown meme links back, as the terms require. The owner accepted the copyright risk.

## What the camera searches

On `main` (PR #5), verified memes come first: a community meme is searched only for a frame where no verified meme (or personal meme, in the mix setting) is eligible and no scene candidate applies. Real use showed this hides the community pack, so `feat/blended-ranking` replaces it with one ranking: verified memes get a small bonus in ranking points, community memes none, and the shown score is unchanged. See `docs/blended-ranking.md`.

| Path | Searches | Community meme? |
|---|---|---|
| Live camera, find mode (`main`) | verified (plus personal, if mixed); community only when nothing above is eligible | yes, as above |
| Live camera, find mode (`feat/blended-ranking`) | verified, personal (if mixed), scene and community in one ranking | yes, by ranking |
| Live camera, personal pack alone | personal memes only | never |
| Daily challenge and mimic mode | the target meme only | never |
| Sample-picture test and demo search | verified catalog | never |

Community memes are never written into the verified index, `index.json`, `catalog:verify`, or the licence rules. Which memes are in the pack is decided at build time (see the specificity rule below). The scoring formula is unchanged.

## Files

- `public/data/pack.json`: 573 items (513 Imgflip, 60 memegen; 698 Imgflip before the specificity rule), schema 1, feature model `mediapipe-tasks-1.2.3/features-5`. Each item: `id`, `name`, `source_url` (its site's image URL), `width`, `height`, and `features` (`facePresent`, `bodyVisible`, `handsInFrame`, `signals`, `quality`). No hash, no sha256, no collector style, and no personal data.
- `public/data/removals.json`: `{"schemaVersion":1,"removed":[]}`. A listed id is never searched. If this file cannot be read, no community meme is searched (fail closed). It is empty: no source_url returned 404 in either link check.
- `src/community-pack.ts`: loader and parser. Any failure (missing or invalid pack, another feature model, unreadable removals) leaves the verified catalog alone.
- `scripts/build-community-pack.mjs`: builds `pack.json` from the collector manifest snapshot, the frozen copies, the extracted features and the verified source images. It also reads `src/signals.json` (the specificity rule) and `public/data/removals.json`. Warns when the manifest's sha256 differs from the recorded one.
- `src/ui/app.ts` and `src/styles.css`: the imgflip.com link and the one-line note beside it, on the simple page and in the full result panel.
- `tests/community-pack.test.ts`: parser, fail-closed, removals, host allowlist, duplicates, search index.
- `tests/community-pack-rules.test.ts`: the committed pack obeys the specificity rule and lists no removed id.
- `tests/community-pack-e2e.mjs`: browser checks (`npm run test:e2e:community`, also part of `test:e2e:all`).
- `scripts/measure-community-share.mjs`: share of frames with a community result, on the fake camera (`npm run measure:community-share`).

## Source and how it was built

- Source manifest: `~/meme-pack/manifest.csv`, sha256 `8b124fac260a8328fe9b9b2565f8c0fa84d13a02adbe3b2f5f6d8bd94a556720`. The build used a snapshot copy of this file (848 kept rows: 760 on Imgflip hosts, 88 on `api.memegen.link`). `scripts/build-community-pack.mjs` prints a warning when the manifest's sha256 differs.
- Images: the build read 848 frozen copies (760 Imgflip, 88 memegen), each checked against the manifest's sha256. They were copied out of `~/meme-pack/images`, which was not changed. No image is in the repository. No slug occurs in both sets.
- Features: `scripts/extract-features.mjs` in IMAGE mode, one job per meme (`key` = `imgflip-<slug>` or `memegen-<slug>`, box `[0,0,1,1]`), feature model features-5. 760 Imgflip rows (62 have no face and no body) and 88 memegen rows (8 have no face and no body). The two sets were extracted separately and merged into one features file for the build.
- Link check (2026-12-06): a HEAD request to each memegen `source_url`, one per second, with an identifying User-Agent. All 88 returned 200, so none is in `removals.json`.

Rebuild from the frozen inputs (the build also reads `src/signals.json` and `public/data/removals.json` from the repository):

```
node scripts/build-community-pack.mjs \
  --manifest <snapshot of manifest.csv> --images <frozen copies dir> \
  --features <features.json> --verified data/raw/sources \
  --out public/data/pack.json --report <report.json>
```

`data/raw/sources` is not in git. The build stops if it is missing.

Checked on 2026-12-05: rebuilding the 513-item pack from these inputs, with the specificity rule and the empty removals file, reproduces `public/data/pack.json` byte for byte (`cmp`, 351,979 bytes). An earlier check, before the specificity rule, did the same for the 698-item file (457,800 bytes). A manifest with a different sha256 (a copy with only its final newline removed, rows unchanged) prints the WARNING line and still writes the identical file; checked on the 513 build.

## Rules and counts

| Step | Count |
|---|---|
| Kept rows in the manifest | 848 (760 Imgflip-hosted, 88 memegen) |
| Skipped: not an Imgflip host (memegen; owner decision) | 88 |
| Skipped: listed in `removals.json` | 0 |
| Skipped: no face and no body in the features (cgi 24, cartoon 19, photo 15, unsure 4, as classified in the manifest) | 62 |
| Skipped: specificity, fewer than 2 reference signals at or above their characteristic | 185 (metameme 176, memefact 5, imgflip 4) |
| Skipped: pHash within 8 of a verified source image, either orientation | 0 |
| Skipped: pHash duplicate of an earlier pack meme | 0 |
| **In the pack** | **513** (metameme 492, imgflip 13, memefact 8) |

Style of the 513 in the pack: unsure 332, photo 124, cartoon 42, cgi 15. Style of the 185 removed by specificity: unsure 118, photo 48, cartoon 14, cgi 5.

**Specificity rule.** For each reference signal in `src/signals.json` (30 signals), the value counts when it is at or above that signal's `characteristic` (default 0.5, as in `python/build_catalog.py`). A meme needs at least 2 counted signals. Threshold 2 is the only value tried. The rule is applied at build time; it does not change the scoring formula.

The verified overlap check compares against 26 source images: the 25 catalog templates plus `t-pose`, which is in `data/raw/sources` but excluded from the catalog (`too-few-visible-signals`, in `public/data/catalog-report.json`). Including `t-pose` is the conservative choice.

The hash function and the distance rule are the app's (`src/private-pack/hash.ts`). The 32x32 greyscale resize runs in sharp here, not in the browser canvas, so a distance near the threshold can differ from the browser's.

Count history: an earlier manifest had 788 Imgflip-hosted rows, and that list was not kept. The current manifest has 760, after a collector run that I did not start (pid 831129). The 28-row difference is not checked row by row. The owner approved the 698-meme list on 2026-12-05; the specificity rule, decided the same day, then leaves 513 of the 698.

## Link check of the source URLs (2026-12-05)

- Method: a HEAD request to each of the 698 `source_url` values, one request every 1.1 s, with the user agent `ImageLinkCheck/1.0 (one-off existence check; one request per second)`. No GET was needed, because every URL answered HEAD. Nothing was saved. Four URLs first failed with a temporary DNS error (`EAI_AGAIN`); they were retried and returned 200.
- Result: 698 of 698 returned HTTP 200 (`image/jpeg` 595, `image/png` 103). No 404. No other status.
- No dead link was found, so `removals.json` stays empty.
- The e2e failure scenario answers every Imgflip request with 404 on purpose (`tests/community-pack-e2e.mjs`). Its count is the number of community memes whose image failed in that run, which then left the session search: 124 on the 698 pack in an earlier run, 78 on the 513 pack in the final run. It is a test simulation, not an Imgflip response, so the "124" in the earlier report was not a real 404 count.
- Earlier precheck of 50 sampled URLs (47 metameme, 3 memefact): HTTP 200 for 50 of 50. The pHash distance between the served image and the local copy was 0 to 2, and the duplicate threshold is 8, so all 50 are perceptually the same picture. The served bytes differ from the collector's file in all 50 (the sha256 does not match). The cause was not checked; re-encoding or metadata are possible. We host neither copy.

## Measurements

Local machine, headless Chrome with swiftshader. Absolute numbers depend on load.

- `pack.json` (513 items): 351,979 bytes raw; 52,157 bytes gzip (level 9), 54,276 bytes gzip (default level). The 698-item file was 457,800 bytes raw and 66,965 bytes gzip.
- Load (local static server, 5 runs, measured on the 698-item file, not re-measured for 513): `pack.json` fetch median 6.4 ms, parse median 1.6 ms; `removals.json` fetch median 2.2 ms.
- Searchable memes: 538 (513 community and 25 verified). Before the specificity rule: 723.

### Share of frames with a community meme, before and after the specificity rule

Fake camera, lower-body still crop (`public/samples/dab-demo.webp`, bottom 45%, face outside the crop; CC BY-SA 4.0), looped. 60 s per run, 2 runs per pack, run back to back in one session, `scripts/measure-community-share.mjs`.

| Pack | Frames per run | Shown share (frames) | Search share (frames with a community candidate) | Shown share, 1 Hz samples | Distinct community memes (samples) | Most frequent meme (samples of 60) | Mean score of shown community memes |
|---|---|---|---|---|---|---|---|
| 698 items (before) | 599 | 70.8% and 70.6% | 71.3% | 73.3% and 71.7% | 2 and 2 | First World Stoner Problems 43 and 41 (68–72%) | 76.0 and 75.9 |
| 513 items (after) | 599 | 64.1% and 64.1% | 71.3% | 65.0% and 66.7% | 3 and 3 | Adios 30 and 30 (50%); Scooby-Doo Mask Reveal 8 and 9 | 71.1 and 71.1 |

The search share is the same before and after: the reduced pool still had a candidate on the frames where the larger pool had one. Search time over 300 recorded searches: before mean 1.60 and 1.65 ms (p95 2.8 and 2.7 ms); after mean 1.12 and 1.16 ms (p95 2.0 ms).

Earlier runs on the 698 pack, for comparison: a 30 s run gave 72.7% shown, 2 memes, the top one on 19 of 30 samples; an earlier 20 s run gave 73.5% of 196 frames. The final end-to-end still-crop scenario on the 513 pack (26 frames): search tier 84.6%, shown 76.9%, mean score 75.9.

Verified Merkel pose (fake-camera fixture, looped still of `public/samples/merkel-demo.webp`, CC BY 3.0): 0% of frames show a community meme (296 frames, 30 s, 698 pack). Verified memes come first, so the community tier does not run on this pose. The final end-to-end verified-pose scenario (513 pack, 40 frames) also has 0 frames in the community tier.

The counters do not split the frames without a community result into "verified or scene candidate eligible" and "nothing eligible".

### Swap latency (`scripts/measure-swap.mjs`, 3 runs each)

Two builds, run back to back on the same fixture (merkel pose, then dab-demo pose; 3 runs each, 18 transitions per build). Measured before the specificity rule. The fixture's expected memes are verified, so the community tier does not run in it.

| Build | Transitions | Missed | Latency mean | p50 | p90 | max | Flicker per 10 s (mean) | False switches | Steady search, mean / p95 |
|---|---|---|---|---|---|---|---|---|---|
| with pack (`dist`) | 18 | 0 | 768 ms | 934 ms | 1050 ms | 1166 ms | 2.7 | 0 | 0.3 / 0.6 ms |
| without pack (`pack.json` removed from a copy) | 18 | 0 | 931 ms | 668 ms | 1583 ms | 1601 ms | 3.2 | 0 | 0.4 / 0.7 ms |

- Both builds are above the ≤ 550 ms target agreed for the simple mirror. The earlier V2 runs in that session measured 467–549 ms mean, on a machine state I did not record, so this run cannot be compared with them directly.
- The two builds differ in both directions across the percentiles (p50 is higher with the pack; mean, p90 and max are lower). The difference is within run-to-run spread, so it is not a pack effect.
- These numbers measure the verified path only. Community swap speed was not measured.

## Verification

Run on 2026-12-05 on branch `feat/imgflip-pack`, on top of `origin/main` 8a72997, with the 513-item pack.

| Gate | Result |
|---|---|
| `npx tsc --noEmit` | pass |
| `npx vitest run` | 28 files passed, 3 skipped; 246 tests passed, 4 skipped (BENCH-gated). Includes the 20 community-pack tests and the 2 rule tests. |
| `npm run build` | pass; `dist` unchanged by a second build, so the e2e runs used this build |
| `npm run test:python` | 35 tests, OK |
| `npm run catalog:verify` | exit 0. Index, previews, attribution, rights, aliases and checksums are consistent. It also reports `target not met: 25 camera-ready, 975 short`, the existing state of the verified catalog, not changed here. |
| `npm run test:e2e:all` | pass: browser smoke, fake camera, worker and fallback, two-person, daily GIF, still isolation, vision fallback, private pack, community pack |
| `npm run test:load-budget` | pass: 0 initial image requests; `index.json` transfer 130,168 bytes |

Not run: `npm run test:pages` (it checks the deployed site, which does not have this change yet). `eval:mimic`, `eval:self-match` and `eval:holdout` were not re-run: they are offline, use the verified matcher, and this change does not modify it. No measurements were taken on a phone.

## Limits

- No labelled set exists for community memes, so the accuracy of a community result is not measured. The numbers here show how often one is shown and its score, not whether it is right.
- The still crop is not a neutral pose. It is the legs and lower torso of a dab photo, held still. The repository has no licensed plain-pose photo that no verified meme matches, so the owner's "plain still pose" check is only approximated.
- Concentration is still high. On the still crop after the rule, 3 distinct memes appear in 60 s, and the most frequent one ("Adios") is on screen in 30 of 60 one-second samples (50%). Before the rule it was "First World Stoner Problems", in 41–43 of 60 (68–72%). "Adios" passes with three generic full-body signals (fullBody 1.0, handsOnHips 0.60, legVisible 0.51), which the still crop also shows. Threshold 2 is the only value tried. A higher threshold, or leaving out the generic body signals, is an owner decision and was not tested. No score floor or share cap is set.
- **Open question (owner, 2026-12-05):** the owner accepts the 50% concentration on "Adios" for now. No higher threshold and no change to the body signals has been made. If a magnet meme is seen in real use, decide then: threshold 3, or leave the generic body signals out of the count. Nothing changes before that.
- Community features come only from the automatic IMAGE pipeline. The 25 verified templates were hand-curated; the community ones were not.
- A false top-1 is possible. "Man and woman microphone" scored 95/100 over the verified Merkel fixture before verified-first ordering was added. Near-zero upright-posture references may explain this (see the nae-nae note in memory, `meme-mirror-nae-nae-e1-candidate`), but that was not verified for community memes.
- The swap fixture (`measure-swap.mjs`: merkel pose, then dab-demo pose) expects Merkel-Raute and Voguing, both verified, so it does not exercise the community tier. Its numbers show whether loading the pack slows the verified path, not community swap speed.
- Offline evaluations (`eval:mimic`, `eval:self-match`, `eval:holdout`) do not reference the community code and use the verified matcher, which this change does not modify. They were not re-run.
- A community image that fails to load is dropped for the rest of the session, with no retry.
- The link checks were run once: Imgflip on 2026-12-05, memegen on 2026-12-06. The sites may change or remove images later; no test checks the links again.

## Privacy

- The camera image stays on the device. The e2e test records every request during the camera runs and fails on anything other than a GET to this site or to a community host (`i.imgflip.com`, `imgflip.com`, `api.memegen.link`), or on any request with a body. The private-pack e2e applies the same rule to requests made during an import: a community meme can be on the camera while an import runs, so a GET image load from a community host is allowed there too (counted separately), and any other host still fails. The final run: 116 Imgflip GET requests, 0 other hosts, 0 non-GET or body requests.
- Showing a community meme makes the browser request its image from its site: Imgflip for the Imgflip memes, `api.memegen.link` for the memegen memes. Each receives the visitor's IP address and the Referer header that the browser's default policy sends (the site origin, in current browsers). The owner chose the default policy for both.
- For a community meme the page shows one line, "Зарим мем imgflip.com, memegen.link-ээс ачаалагдана" ("Some memes load from imgflip.com and memegen.link"), beside a link back to the meme's own site. On the simple page it sits under the link; in the full result panel, beside it. The personal-pack line "only on your device" is unchanged.
