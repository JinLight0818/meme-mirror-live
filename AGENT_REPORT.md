# A2 — catalog/index pipeline report

Branch: `feat/catalog-index`  
Base: `903c794ba6e2ae44fe3c58a86de98da540875172`  
Worktree: `/home/jinlight/meme-mirror-worktrees/A2`  
Previous A2 commit: `19df1b9` (dedupe, deterministic index, panel metadata)

## Final published state

| Metric | Value |
|---|---:|
| Curated source entries | 25 |
| Prepared / rights-cleared rows | 25 |
| Downloaded source files | 25 |
| Deduped template groups | 25 |
| Duplicate rows merged | 0 |
| Review-blocked rows | 0 |
| Verified camera-ready template IDs | **24** |
| Pose-only-ready templates | 10 |
| Published references | 24 |
| Published panels | 24 |
| Prepared panels | 25 |
| Imgflip candidate registry (unpublished) | 100 |
| Previously published IDs | 6 |
| Newly added IDs | 18 |
| Removed IDs | 0 |
| Gap to 1000 (`max(0, 1000 - verifiedMemeCount)`) | **976** |
| Historical gap before this wave | 994 |
| Gap delta | **-18** |

Published IDs: `air-quotes`, `batmanning`, `cheek-heart`, `dab`, `duck-face`,
`einstein-tongue`, `facepalm`, `finger-heart`, `gangnam-style`, `heart-hands`,
`hide-the-pain-harold`, `ice-bucket-challenge`, `jazz-hands`, `jojo-pose`,
`kamehameha`, `merkel-raute`, `mic-drop`, `nae-nae`, `owling`, `planking`,
`shrug`, `slav-squat`, `tebowing`, `voguing`.

Rejected: `t-pose` — `too-few-visible-signals`.

`data/a1_handoff.json` is the machine-readable accepted/rejected package for A1.
`data/report.json` and `public/data/catalog-report.json` are byte-identical and
derive every count above; no number is hand-written in the README.

## A1 package processing (25 curated entries)

A1 supplied 25 rights-cleared entries: the previous 6, a replacement
`planking` source (`File:Planking in a bookstore.jpg`), and 18 new concepts
(`einstein-tongue`, `facepalm`, `mic-drop`, `t-pose`, `slav-squat`,
`hide-the-pain-harold`, `batmanning`, `shrug`, `cheek-heart`, `heart-hands`,
`voguing`, `duck-face`, `finger-heart`, `nae-nae`, `kamehameha`, `jojo-pose`,
`air-quotes`, `jazz-hands`). A2 ran them through fetch metadata, license gate,
dedupe, feature extraction and camera readiness.

Accepted (24): all of the above except `t-pose`.

Rejected (1): `t-pose`. The full frame produces zero pose landmarks (the
fursuit costumes confuse the pose model). Crops of the front fursuiter produce
a body but not the required `fullBody` + `armExtendedSide`; a face/arm crop
also produced zero landmarks. No manual/fake signal was injected. A1 should
replace it with a clear human full-body T-pose photo before rebuilding.

Source-level corrections after checking features-4 (all recorded in
`data/curated_sources.json` with `requiredReason`/`panelReason`):

- `facepalm`: required `handCheek` (0.858); `handForehead` is 0.
- `air-quotes`: required `armRaise` + `handsBothRaised` (0.976 / 1.0); no
  `handCheek` is emitted for this gesture.
- `cheek-heart`: required `handCheek` (0.759); `handMouth` is 0.255, below the
  0.28 visibility floor.
- `jazz-hands`: required `palmOpen` (1.0); `handCheek` is not emitted.
- `jojo-pose`: added a real panel crop `[0.35, 0, 0.55, 0.65]` containing the
  actual face and hand; it yields `handCheek=0.656`, `headTilt=0.705` where the
  full frame had no hand at all.

Dedupe interaction: A1's 10 decisions (including `dab`/`facepalm`,
`batmanning`/`facepalm`, `voguing`/`nae-nae`, `duck-face`/`jazz-hands`) are
required and preserved. The 6 review pairs from the 25-entry build were all
low-ORB (5–6 inliers) collisions and were settled as `different` with reasons.
There are no unresolved pairs and no merged duplicates in the final index.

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

Calibration on 24 real previews with 8 realistic transforms each:

| Metric | Value |
|---|---:|
| Same-source pairs (resized/mirror/text/border/aspect/screenshot/crop) | 240 |
| Merged (pHash or ORB+RANSAC) | 240/240 |
| Wrongly separated same-source | 0 |
| Different-meme pairs | 276 |
| Wrongly merged different memes | 0 |
| Different pairs in review band | 3 (`dab`/`facepalm`, `batmanning`/`facepalm`, `nae-nae`/`voguing`, 16–18 bits) |
| Strong local matches among different memes | 0 |

Worst same-source pHash distance was 22; closest different-meme distance was
16. A 16-bit different pair is exactly why the review band exists; A1's
reasoned `different` decisions are what allow both rows to publish.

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
contentSha256  = 788f0f2d51a2bd2a…  (see public/data/index.json)
index bytes    = 120,658
templates      = 24
verifiedMemeCount = 24
featureModel   = mediapipe-tasks-1.2.3/features-4
```

## 1000-row benchmark (synthetic only)

Run with the current 12 templates cloned to 1000 unique IDs. This is a
benchmark fixture, never published.

| Metric | Value |
|---|---:|
| Browser index (Node) | 3,706,991 bytes / 3.53 MiB |
| Gzip / Brotli | 556,325 bytes (543.3 KiB) / 24,092 bytes (23.5 KiB) |
| Python serializer | 4,887,146 bytes / 585.8 KiB gzip |
| HTTP fetch + parse + validate | 92.2 ms (local Pages server, gzip) |
| JSON parse / validate / search | 7.34 / 1.22 / 12.54 ms |
| 1000 WebP previews | 25.3 s (25.3 ms/row) |
| 1000 feature-cache lookups | 3.6 µs/row |
| Assemble + serialize | 0.095 s + 0.039 s |

Real 24-row build: **13.31 s** fully cached, **21.42 s** with 8 new features-4
extractions. Adding one meme reuses every unchanged row via
`sourceSha256 + normalized box + FEATURE_MODEL + extractor version`; previews
are also cached by source checksum + transform, so unchanged WebP files are not
re-encoded. The A3 model bump correctly invalidated all 13 old rows.

Initial page load: **3 of 52** published images requested (5.8%), index
transfer 120,958 bytes, local index duration 6.2 ms. The page never preloads
the whole catalog.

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
  Catalog: 24 verified memes, 24 references, 24 panels
  OK: index, previews, attribution, rights, aliases and checksums are consistent.
  warning: target not met: 24 camera-ready, 976 short (reported, not hidden)

npm run test:load-budget
  publishedImages=52 initialImageRequests=3 (5.8%)
  indexTransferBytes=120958 indexDurationMs=6.2

BENCH=1 npx vitest run tests/benchmark.test.ts
  1000 rows, load 92.2 ms, search 12.5 ms
```

`npm run build` (tsc + Vite production build) passes.

## Limits / notes

- `t-pose` still needs a better source; it is the only rejected A1 row.
- `planking` passed the automated recheck but has not had a human camera trial.
- The 976 gap is real: 25 curated rows, 24 published, no translations,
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

## A1 final commit comparison (important for the coordinator)

A1's final commit is `84e1e9b` (build commit `1468da0`). Its own branch published
**25 / 975** on index schema 1 and `FEATURE_MODEL=features-3`, including
`t-pose`. That index is not the authoritative integrated index:

- Under the merged A3 `features-4` extractor, `t-pose` produces **zero pose
  landmarks** on the full frame and on face/arm crops. It therefore cannot be
  camera-ready in the final schema-2 index. The integrated result is **24 /
  976**, with `t-pose` in `data/a1_handoff.json` as rejected.
- A1's own source file also contains manual signals (`hide-the-pain-harold`
  and `shrug`: `handsTogether=0`, `finger-heart`: `handAcrossChest=0.2`). A2 did
  not adopt those into the public index because the task forbids filling the
  public index with points that were not detected from the image. The same
  matching problem is solved without synthetic values: Merkel's defining
  `handsTogether` weight is raised, and the other required signals are mapped
  to the zones features-4 actually emits.
- A1's required lists for `facepalm`, `air-quotes`, `cheek-heart` and
  `jazz-hands` include signals that features-4 does not emit for those frames
  (`handForehead`, `handCheek`, `handMouth`). A2's corrected required lists and
  `requiredReason` fields are what make those rows publishable.
- A1's `jojo-pose` panel `[0.2, 0, 0.65, 1.0]` is also a real crop; A2 used a
  tighter `[0.35, 0, 0.55, 0.65]` panel that detects the hand
  (`handCheek=0.656`) instead of the full frame's zero hands.

Action for A1: rebase the source list on the merged features-4/schema-2 branch,
replace `t-pose` with a clear human full-body T-pose photo, and do not merge
A1's `public/data/index.json`, `data/features.json` or `data/report.json` over
the integrated build.
