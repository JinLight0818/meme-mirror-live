# A2 — catalog/index pipeline report

Branch: `feat/catalog-index`  
Base: `903c794ba6e2ae44fe3c58a86de98da540875172`  
Worktree: `/home/jinlight/meme-mirror-worktrees/A2`  
Previous A2 commit: `19df1b9` (dedupe, deterministic index, panel metadata)

## Final published state

| Metric | Value |
|---|---:|
| Curated source entries | 13 |
| Prepared / rights-cleared rows | 13 |
| Downloaded source files | 13 |
| Deduped template groups | 13 |
| Duplicate rows merged | 0 |
| Review-blocked rows | 0 |
| Verified camera-ready template IDs | **12** |
| Pose-only-ready templates | 6 |
| Published references | 12 |
| Published panels | 12 |
| Prepared panels | 13 |
| Imgflip candidate registry (unpublished) | 100 |
| Previously published IDs | 6 |
| Newly added IDs | 6 |
| Removed IDs | 0 |
| Gap to 1000 (`max(0, 1000 - verifiedMemeCount)`) | **988** |
| Historical gap before this wave | 994 |
| Gap delta | **-6** |

Published IDs: `dab`, `einstein-tongue`, `facepalm`, `gangnam-style`,
`hide-the-pain-harold`, `ice-bucket-challenge`, `merkel-raute`, `mic-drop`,
`owling`, `planking`, `slav-squat`, `tebowing`.

Rejected: `t-pose` — `too-few-visible-signals`.

`data/a1_handoff.json` is the machine-readable accepted/rejected package for A1.
`data/report.json` and `public/data/catalog-report.json` are byte-identical and
derive every count above; no number is hand-written in the README.

## A1 package processing (13 curated entries)

A1 supplied 13 rights-cleared entries: the previous 6, a replacement
`planking` source (`File:Planking in a bookstore.jpg`), and 6 new concepts
(`einstein-tongue`, `facepalm`, `mic-drop`, `t-pose`, `slav-squat`,
`hide-the-pain-harold`). A2 ran them through fetch metadata, license gate,
dedupe, feature extraction and camera readiness.

Accepted (12): the 6 previous IDs plus `einstein-tongue`, `facepalm`,
`mic-drop`, `slav-squat`, `hide-the-pain-harold`, and the rechecked `planking`.

Rejected (1): `t-pose`. The full frame produces zero pose landmarks (the
fursuit costumes confuse the pose model). Crops of the front fursuiter produce
a body but not the required `fullBody` + `armExtendedSide`; no manual/fake
signal was injected. A1 should replace it with a clear human full-body T-pose
photo before rebuilding.

One A1 row needed a source-level correction: under features-4 the `facepalm`
image maps the palm to `handCheek` (0.858), while `handForehead` is 0. The
required list was changed from `["handCheek","handForehead"]` to
`["handCheek"]` with `requiredReason` recorded in `data/curated_sources.json`.
This uses the signal that is actually visible, not a fabricated value.

Dedupe interaction: A1's only decision (`dab` vs `facepalm` = different,
16-bit mirrored pHash) is required and is preserved. Without it the pair would
block both rows in review; with it both publish. There are no unresolved pairs
and no merged duplicates in the final index.

## Planking recheck (task 3)

The old `too-few-visible-signals` exclusion was stale for the old source. With
the new A1 source and the current shared extractor:

- EXIF orientation = 1; source is 1920×1442; the whole body is in frame.
- Three independent IMAGE-mode extractions produced identical signals:
  `fullBody=1`, `torsoAngle≈1.0`, `legVisible≈0.95`, 11 pose signals.
- Rotating the reference by 0/90/180/270°, detecting raw landmarks, mapping
  every point back to the original coordinates and re-running
  `extractObservation()` gave `torsoAngle=1.0` and `fullBody=1` at every
  rotation (15/30/45/315° also detected the body).
- Counterexample: 9/9 runs of genuinely upright sources (`dab`,
  `ice-bucket-challenge`, `mic-drop`) stayed upright after the same mapping.
  Kneeling/crouching poses (`tebowing`, `owling`, `merkel-raute`) are recorded
  separately as pose variants, not used as vertical counterexamples.
- `data/planking_experiment.json` contains the full experiment.
- The editorial exclusion was removed after this recheck. This is still an
  agent check, not the human camera trial required by the README protocol.

Live-camera caveat for A3: the experiment uses still references. Before
claiming live planking matching, A3 should confirm the runtime VIDEO-mode pose
landmarker detects a horizontal person at 640px. The catalog reference is now
ready, but the live pipeline is a separate gate.

## Dedupe / grouping

- Exact SHA-256 always merges. A manual `different` decision cannot split one
  identical file; the conflict is reported.
- pHash over full, mirrored and 90/75/55% centre crops proposes candidates.
  Close candidates are verified with ORB + RANSAC local geometry when OpenCV is
  available. Weak local evidence stays in `review`; nothing is silently
  deleted.
- Borderline/review pairs block their whole group until
  `data/dedupe_decisions.json` records `same` or `different` with `reason` and
  `by`. Invalid/self/duplicate decisions are build errors.
- Canonical source selection is deterministic: explicit `canonical: true` →
  decision canonical hint → template ID equals `conceptId` → largest source →
  lexicographic template ID.
- Merged sources become one concept/template ID. `formerIds` keeps old IDs
  resolvable; `sourceVariants` records the merge and reason.
- `data/report.json` contains the full dedupe audit (`groups`, `duplicates`,
  `reviewPairs`, `decisionsApplied`, `conflicts`, counts, thresholds).

Calibration on 12 real previews with 8 realistic transforms each:

| Metric | Value |
|---|---:|
| Same-source pairs (resized/mirror/text/border/aspect/screenshot/crop) | 120 |
| Merged (pHash or ORB+RANSAC) | 120/120 |
| Wrongly separated same-source | 0 |
| Different-meme pairs | 66 |
| Wrongly merged different memes | 0 |
| Different pairs in review band | 1 (`dab`/`facepalm`, 16 bits) |
| Strong local matches among different memes | 0 |

Worst same-source pHash distance was 22; closest different-meme distance was
16. A 16-bit different pair is exactly why the review band exists; A1's
reasoned `different` decision is what allows both to publish.

## Determinism and atomic publish

- `generatedAt` comes from the newest rights-check timestamp
  (`SOURCE_DATE_EPOCH` overrides), not wall-clock time.
- `buildFingerprint` hashes curated sources, source metadata, dedupe config,
  decisions, feature model, schema version and signals.
- `contentSha256` covers schema/featureModel/generatedAt/buildFingerprint/
  counts/templates.
- Previews are content-addressed (`<id>-<sha12>.webp`). New media is written
  first; the index is replaced atomically last; only then are stale media
  removed. A failed build cannot leave an old index pointing at overwritten
  media.
- Interruption test: `--fail-before-index` exits after writing new media but
  before the index commit. The old index checksum stayed unchanged and every
  media file it referenced still existed with a matching checksum.
- Two consecutive `npm run catalog:build -- --skip-fetch` runs produced
  byte-identical `index.json`, `report.json`, `catalog-report.json`,
  `attribution.html` and media. `contentSha256` was identical.

Actual stable hashes after the final build:

```text
contentSha256  = 053275233b6d7ceb…  (see public/data/index.json)
index bytes    = 59,122
templates      = 12
verifiedMemeCount = 12
featureModel   = mediapipe-tasks-1.2.3/features-4
```

## 1000-row benchmark (synthetic only)

Run with the current 12 templates cloned to 1000 unique IDs. This is a
benchmark fixture, never published.

| Metric | Value |
|---|---:|
| Browser index (Node) | 3,655,599 bytes / 3.49 MiB |
| Gzip / Brotli | 544,164 bytes (531.4 KiB) / 18,612 bytes (18.2 KiB) |
| Python serializer | 4,823,288 bytes / 576.4 KiB gzip |
| HTTP fetch + parse + validate | 97.6 ms (local Pages server, gzip) |
| JSON parse / validate / search | 6.83 / 1.08 / 17.2 ms |
| 1000 WebP previews | 28.3 s (28.3 ms/row) |
| 1000 feature-cache lookups | 3.57 µs/row |
| Assemble + serialize | 0.118 s + 0.028 s |

Real 13-row build: **6.63 s** fully cached, **12.41 s** when all 13 rows needed
new features-4 extraction. Adding one meme reuses every unchanged row via
`sourceSha256 + normalized box + FEATURE_MODEL + extractor version`; the A1
wave extracted 7 new/changed rows and reused 6, and the A3 model bump correctly
invalidated all 13.

Initial page load: **3 of 28** published images requested (10.7%), index
transfer 59,422 bytes, local index duration 5.3 ms. The page never preloads the
whole catalog.

## Feature extraction / schema alignment for A3

- `FEATURE_MODEL` is `mediapipe-tasks-1.2.3/features-4` after the A3 merge.
- Index schema is **2** (`INDEX_SCHEMA_VERSION = 2` in `src/catalog.ts` and
  `python/common.py`). Build fails if the two disagree.
- `VisionDetector` now takes an explicit `"VIDEO" | "IMAGE"` mode. Live camera
  keeps `VIDEO`; catalog extraction uses `IMAGE` so unrelated stills do not
  inherit hand/pose tracking state from the previous meme. Both use the same
  `extractObservation()` code.
- Panel features now carry `referenceId`, `featureKey`, `sourceSha256`,
  `jobFingerprint` and `featureSha256`. `verify_catalog.py` recomputes the
  fingerprint and feature checksum, so a hand-edited or stale feature cannot
  hide in the index.
- `src/types.ts` / `src/catalog.ts` understand `references`, `formerIds`,
  multi-panel templates and historical-ID resolution (`templateById`).
- `data/template_aliases.json` maps old IDs to current IDs. Aliases must not
  collide with live IDs or form cycles.

## Tests / verification run

```text
npm test
  Test Files  12 passed | 1 skipped (13)
  Tests       106 passed | 1 skipped (107)

npm run test:python
  Ran 35 tests ... OK

npm run catalog:verify
  Catalog: 12 verified memes, 12 references, 12 panels
  OK: index, previews, attribution, rights, aliases and checksums are consistent.
  warning: target not met: 12 camera-ready, 988 short (reported, not hidden)

npm run test:load-budget
  publishedImages=28 initialImageRequests=3 (10.7%)
  indexTransferBytes=60474 indexDurationMs=2.1

BENCH=1 npx vitest run tests/benchmark.test.ts
  1000 rows, load 97.6 ms, search 17.2 ms
```

`npm run build` (tsc + Vite production build) passes.

## Limits / notes

- `t-pose` still needs a better source; it is the only rejected A1 row.
- `planking` passed the automated recheck but has not had a human camera trial.
- The 988 gap is real: 13 curated rows, 12 published, no translations,
  placeholders, panels, or unlicensed Imgflip images counted as memes.
- ORB/RANSAC is optional. Without OpenCV the pipeline degrades to pHash-only
  review, never to a silent merge. `requirements.txt` lists
  `opencv-python-headless`.
- The synthetic 1000-row index/media must never be committed or deployed.

## A3 integration (features-4, sequences, scenes)

A3 committed `62ac502` + `3d67244` (`feat/pose-matching`). A2 merged that
source into this branch:

- `FEATURE_MODEL` is now `mediapipe-tasks-1.2.3/features-4`; the final index and
  WebP/attribution below were regenerated once with features-4, not copied
  from either branch's old data.
- `src/vision/features.ts`, `matcher.ts`, `stabilizer.ts`, `signals.json`,
  `sequence.ts`, `scene.ts` and `personTracker.ts` come from A3.
- A2 keeps index schema **2** and the `references`/`formerIds`/panel IDs.
  A3's old `public/data/index.json` was schema 1; it is superseded by the
  regenerated schema-2 index.
- A3's detailed handoff and schema requests are preserved in
  `AGENT_REPORT_A3.md`.
- A3 should confirm that live VIDEO-mode pose detection works for horizontal
  planking (the catalog reference is now ready; the live pipeline is separate).
