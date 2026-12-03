# A2 — catalog/index pipeline report

Branch: `feat/catalog-index`  
Base: `903c794ba6e2ae44fe3c58a86de98da540875172`  
Worktree: `/home/jinlight/meme-mirror-worktrees/A2`

## What changed

### Dedupe / grouping

- Exact SHA-256 always merges. A manual `different` decision cannot split one
  identical file; that conflict is reported.
- pHash over full, mirrored, and 90/75/55% centre crops proposes pairs. Close
  pairs are verified with ORB + RANSAC local geometry when OpenCV is available;
  weak local evidence stays in `review`, never silently deleted.
- Review pairs block their whole group until `data/dedupe_decisions.json`
  records `same` or `different` with `reason` + `by`. Invalid/self/duplicate
  decisions are build errors.
- Canonical source selection is deterministic and auditable:
  explicit `canonical: true` → decision `canonical` hint → template ID equals
  `conceptId` → largest source → lexicographic template ID.
- Merged sources are grouped under one concept/template ID. `formerIds` keeps
  the old IDs resolvable. `sourceVariants` records which rows merged and why.
- Dedupe audit data is written to `data/report.json` under `dedupe`:
  `groups`, `duplicates`, `reviewPairs`, `decisionsApplied`, `conflicts`,
  `counts`, thresholds and calibration path.
- `data/camera_ready_exclusions.json` records editorial camera-readiness blocks
  with a reason (currently `planking`). This keeps the 994 gap honest even if a
  future automated extraction happens to score the horizontal pose.

### Deterministic build and counts

- `generatedAt` is derived from the newest rights-check timestamp
  (`SOURCE_DATE_EPOCH` overrides), not wall-clock time.
- `buildFingerprint` hashes curated sources, source metadata, dedupe config,
  decisions, feature model, schema version and signals.
- `contentSha256` covers schema/featureModel/generatedAt/buildFingerprint/
  counts/templates. Two consecutive
  `python3 python/build_catalog.py --skip-fetch --skip-features` runs produced
  byte-identical `index.json`, `report.json`, `catalog-report.json`,
  `attribution.html` and `features.json`.
- Index schema version and FEATURE_MODEL are read from source
  (`src/catalog.ts`, `src/vision/features.ts`), and build/verify fail on drift.
- Report counts distinguish curated sources, prepared rows/references,
  downloaded files, deduped rows, duplicates merged, review-blocked rows,
  camera-ready templates, prepared/published panels, concept groups, candidate
  registry and the honest gap.
- `public/data/catalog-report.json` is byte-identical to `data/report.json`.
- Source downloads use `.part` + HTTP Range resume and sidecar checks. Fetching
  preserves `checkedAt` when metadata/license/bytes are unchanged.
- Sample shots use a cached Commons metadata file and are fully offline under
  `--skip-fetch`; sample exclusions no longer contaminate catalog exclusions.

### Panels / two-person / sequence (forward-compatible JSON only)

- Added per template: `panelCount`, `roles[{roleId,label}]`, `conceptId`,
  `canonicalSource`, `sourceVariants`.
- Added per panel: `panelId`, `order`, `roleId`, `roleIds` (plus existing
  `referenceId`, `referenceIndex`, `featureKey`).
- No shared type/UI edits were made for these fields by this task. Current
  TypeScript types simply ignore the extras.

### Verify / attribution

- `verify_catalog.py` now checks schema/feature-model linkage, fingerprint and
  content checksum, every count definition, dedupe groups/decisions, public
  report equality, feature-cache checksums/crops, panel IDs/order/roles,
  aliases, attribution anchors/source URLs/authors/licenses/dates, attribution
  meta tags, sample URLs and page counts.
- Added machine-readable verify output: `--json` and `--json-out`.

## Actual counts (this branch, after build)

| Metric | Value |
|---|---:|
| Curated source entries | 7 |
| Prepared rows | 7 |
| Downloaded source files | 7 |
| Deduped rows (groups) | 7 |
| Duplicate rows merged | 0 |
| Review-blocked rows | 0 |
| Camera-ready templates | 6 |
| Published references | 6 |
| Published panels | 6 |
| Prepared panels | 7 |
| Concept groups before readiness | 7 |
| Imgflip candidate registry (unpublished) | 100 |
| Gap to 1000 | **994** |

Camera-ready IDs: `dab`, `gangnam-style`, `ice-bucket-challenge`,
`merkel-raute`, `owling`, `tebowing`.

Excluded: `planking` — `too-few-visible-signals`. No artificial row was added.

Calibration: worst same-source pHash distance 18, closest different-meme
distance 20; 70/70 same-source transformed variants merged (pHash or local
ORB+RANSAC), 0 stayed in review, and 0/21 different-meme pairs were wrongly
merged. pHash 0–4 auto-merges; 5–18 goes to review unless local geometry is
strong; unresolved pairs never enter the index.

## Tests run

```text
npm test
  Test Files  4 passed | 1 skipped (5)
  Tests       23 passed | 1 skipped (24)

python3 -m unittest discover -s python/tests -v
  Ran 35 tests ... OK

python3 python/build_catalog.py --skip-fetch --skip-features
  cameraReady: 6, panels: 6, gapToTarget: 994

python3 python/verify_catalog.py
  OK: index, previews, attribution, rights, aliases and checksums are consistent.
  warning: target not met: 6 camera-ready, 994 short (reported, not hidden)
```

Tests cover: exact-SHA merge, resized/mirrored/text/border/cropped variants
merged or sent to review (never dropped), different memes separate, decisions
audit/validation, canonical selection, concept conflicts, panel IDs/order/role
fields, two-reference panels, index counts/schema, deterministic timestamp,
fingerprint ordering, report count identities, and HTTP Range resume.

## Exact schema requests for the coordinator

These fields are already emitted in `public/data/index.json`; please extend
`src/types.ts` when convenient. Units are normative.

| Path | Type/unit | Legacy default | Example |
|---|---|---|---|
| `templates[].panelCount` | integer, count | `panels.length` | `2` |
| `templates[].roles` | `{roleId:string,label:string}[]` | `[{"roleId":"primary","label":"primary"}]` | `[{"roleId":"person-left","label":"left"},{"roleId":"person-right","label":"right"}]` |
| `templates[].conceptId` | string, stable concept key | `family` or `id` | `"merkel-raute"` |
| `templates[].canonicalSource` | boolean | `true` for published rows | `true` |
| `templates[].sourceVariants` | `{id,duplicateOf,groupId,conceptId,reason,evidence,published}[]` | `[]` | `[{"id":"drake-alt","duplicateOf":"drake",...}]` |
| `panels[].panelId` | string, stable per template | `${templateId}:${referenceId}:panel-${n}` 1-based | `"drake:left:panel-1"` |
| `panels[].order` | integer, 1-based flat panel order | array index + 1 | `1` |
| `panels[].roleId` | string, primary role in panel | reference id (`"primary"` for single source) | `"person-left"` |
| `panels[].roleIds` | string[], all roles visible in panel | `[roleId]` | `["person-left","person-right"]` |

`sequenceMode` keeps its existing `"none" | "ordered-panels"` contract. For a
two-person ordered template, emit two references/panels with distinct role IDs
and `sequenceMode: "ordered-panels"`; no new sequence field is required.

## Risks / notes

- `planking` remains excluded by `data/camera_ready_exclusions.json`. A full
  browser feature extraction is environment-sensitive: the latest cache does
  detect `fullBody` on the horizontal planking source, but that automated score
  is not treated as human confirmation. Merkel/Owling are published from the
  current checked cache. Re-run readiness checks after any extraction; the
  cache is pinned by `sourceSha256 + box + featureModel` job fingerprints.
- ORB/RANSAC is optional: without OpenCV the pipeline degrades to pHash-only
  review, never to silent merge. Requirements now list
  `opencv-python-headless`; installation is not required for the fallback path.
- The worktree also contains pre-existing parallel work for multi-reference
  sources and index schema v2 (`src/types.ts`, `src/catalog.ts`,
  `scripts/extract-features.mjs`). This report did not add panel fields to
  those shared types.
- `data/dedupe_decisions.json` is empty. Any future borderline pair will block
  publication until a human/agent records a reasoned decision.
- The 994 gap is the real gap, not a target to paper over with panels,
  translations, placeholders or unlicensed Imgflip images.
