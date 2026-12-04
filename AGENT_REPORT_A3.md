# A3 — pose matching, ordered sequences, two-person scenes, framing quality

Branch: `feat/pose-matching` (base `903c794ba6e2ae44fe3c58a86de98da540875172`).  
Scope: recognition logic and unit tests only. No server, no e2e, no UI, no catalog data, no dependency changes.

## Verification actually run

| Check | Result |
|---|---|
| `npm test` | **98/98 passed**, 11 test files |
| `npx tsc --noEmit` | **passed** (exit 0) |
| `npm run test:python` | not run (not touched) |
| `npm run test:e2e` | not run (no server/ports; another agent owns the live app) |
| Real camera / real two-person trial | **not run** |

My own new suites account for **49** of the 98 tests:

- `tests/sequence.test.ts` — 16 tests
- `tests/personTracker.test.ts` — 9 tests
- `tests/scene.test.ts` — 10 tests
- `tests/quality.test.ts` — 14 tests

All fixtures are synthetic landmarks or synthetic scene observations. No live webcam, no real human imitation, no real two-person recording was used. Passing these tests must not be described as a human trial.

## What is actually implemented

### 1. Ordered two-panel / two-step memes (`src/vision/sequence.ts`)

`OrderedSequenceMachine` is a pure, camera-input state machine. It consumes one panel decision per frame:

```ts
{ panelIndex: number | null, score: number, personPresent?: boolean }
```

Behaviour enforced by tests:

- ordered panels only; unique non-negative panel indices; at least two steps;
- per-step minimum continuous hold (`holdMs`, default 600 ms);
- per-step timeout after the previous step (`timeoutMs`, default 3500 ms);
- reset on person leaving, future panel appearing early, or returning to an older step;
- the immediately previous panel may stay visible during a slow transition: it is ignored, never counted as progress and never completes the sequence;
- holding the first panel forever produces `completedSteps: 1` and `completed: false`, never a false completion;
- completion is latched while the final panel is still held;
- low-score observations do not start or continue a hold;
- `sequenceInputFromSearchResult()` adapts the existing `SearchResult` (backward compatible);
- `orderedPanelIndices()` / `orderedPanelIds()` respect `TemplatePanel.step` (ordered panel IDs) and fall back to panel order / `<templateId>:<panelIndex>`.

This class is not wired into the UI. It is the pure state core; a live camera integration still needs to feed it `SearchResult.panelIndex` and its `personPresent` flag.

### 2. Two-person scene association and matching (`src/vision/scene.ts`, `src/vision/personTracker.ts`)

Person association:

- `PersonTracker` matches detections across frames using **only** normalized center proximity (aspect-aware) and apparent-size ratio.
- IDs are session-local temporary labels (`P1`, `P2`, …), never names and never identity. IDs survive short occlusion (`maxMisses`) and are not reused after expiry.
- If two bodies cross/occlude, IDs may follow the wrong body; there is no appearance identity by design.

Scene representation:

- `SceneObservation` is a standalone module with per-person `center`, `scale`, shared `PersonObservation`, stable track ID, per-person `signals`/`quality`, and relation matrix.
- `extractSceneObservation(raw, aspect, capturedAt)` builds it from the shared per-person split (`Observation.people`), with a safe single-person fallback for old fixtures.
- `SceneTracker.update()/updateRaw()` keeps track IDs stable across frames.
- `SceneRelation` includes normalized `dx`, `dy`, `distance` (average shoulder widths), `side`/`ownSide` (image space, never identity), `relativeSize`, `facing`, `pointing`, `handToOther`, and availability flags.
- Facing is approximated from face yaw landmarks (nose vs. eye midpoint). Pointing is approximated from an extended index finger direction toward the other person's body center. Neither is a gaze classifier.

Role/panel assignment:

- `SceneTemplate` has exactly two `SceneRole`s, each with a stable role ID, panel index, existing `TemplateSignalSet`, and optional relation constraints (`sideOfOther`, normalized distance range, `minPointing`, `minFacing`).
- `matchSceneTemplate()` enumerates both role→person orders and both global mirror interpretations, then returns explicit `{ roleId, personId, panelIndex, score, … }` assignments, relation constraint scores, `mirrored`, and eligibility.
- `searchScene()` returns only eligible scene matches.
- `sceneTemplateFromMeme()` adapts a two-actor `MemeTemplate` (using the shared `TemplatePanel.actor`/`personCount` fields) when the catalog gets real two-person rows. Existing one-person catalog behaviour is unchanged.

Tests use synthetic two-face/two-pose scenes, including a hand pointing at the other person, face yaw toward the other person, mirrored side constraints, missing second person, and relation-required pointing.

### 3. Full-body / hand / face quality (`src/vision/features.ts`, `src/vision/matcher.ts`)

- `assessFraming(observation)` reports `legState` (`full`/`partial`/`hidden`/`unknown`), `posture` (`seated`/`standing`/`unknown`), `lowerBodyNotApplicable`, and diagnostics (`ankleVisibility`, `kneeVisibility`, `hipVisibility`, `kneeAngle`, `kneeDrop`, `kneeSpread`).
- Seated detection is a conservative geometric heuristic: visible hips/knees with hidden ankles and roughly horizontal thighs, or a bent knee angle when ankles are visible. It is not a posture classifier; kneeling or unusual camera angles can be misread.
- When lower-body geometry is not applicable, **non-required** lower-body signals (`kneeBend`, `handsOnKnees`, `legVisible`, `fullBody`) are excluded from coverage instead of scored as wrong. A seated user can still match a head/upper-body meme without being punished for legs under a desk.
- **Required** leg/full-body signals are still kept, so a full-body meme remains ineligible when the required leg evidence is invisible. Missing required signals also apply an extra score penalty (0.55) so the numeric score cannot sit just under the display gate and look like a strong match.
- Hand-face zones are mutually exclusive for the winning zone, and when a hand is near the face all six zone signals are present (zero means “visible hand at another zone”, not “hand missing”). A hand far from the face produces no zone signals.
- Mirror handling: directional signals are evaluated normally and mirrored, with `mirrored` reported. Scene matching flips side constraints consistently for the global mirror candidate.
- Distance invariance: pose and hand-face signals are normalized by torso/face width; tests scale the same synthetic person by 0.8× and 1.2× and compare normalized signals and similarity. Detector `quality` is allowed to change with distance, but the match similarity must not.

## What is simulated, not proven

- Two-person association, role matching, pointing/facing and sequence timing are verified only on synthetic landmarks/observations.
- No real human held two ordered poses in front of a camera for this work.
- No real seated user, hand occlusion, mirror preview or distance change was recorded.
- The scene module is not connected to `ui/` or `detector.ts`; the shared app still uses the single-person primary observation unless an integration layer calls these APIs.
- `Observation.people` and the shared person split were added in this worktree by concurrent work; my scene module uses it through a structural adapter and still falls back to one person if absent.

## Backward compatibility

- The baseline 23 tests still pass unchanged.
- Existing six single-panel / one-person templates and `SearchResult` fields are untouched.
- Existing `SearchResult` includes optional `evidence` when present; no required field changed.
- `npm test` result is 98/98 with the concurrent shared-schema/recognizer/evaluation suites included.
- I did not add dependencies and did not author edits to `package.json`, `package-lock.json`, `README.md`, `src/config.ts`, `src/signals.json`, `src/ui/*`, or the workflow. The `src/signals.json` tolerance adjustments and shared schema/recognizer changes were already present from concurrent work in this worktree; they are included so the committed test suite runs. Unrelated catalog regeneration (`data/*`, `public/data/*`, `public/media/*`) is left **uncommitted** and is not part of this A3 change.

## Provenance note

While this worktree was being worked on, a concurrent process added the shared multi-person/sequence schema in `src/types.ts`, the per-person split in `features.ts`, role matching helpers in `matcher.ts`, a higher-level `SequenceRecognizer` in `stabilizer.ts`, and tolerance adjustments in `src/signals.json`, plus their tests. I preserved those changes because the branch tests depend on them. `src/types.ts` and `src/signals.json` were not edited by me. My own new modules are `src/vision/sequence.ts`, `src/vision/personTracker.ts`, `src/vision/scene.ts` and the four new test suites listed above; in shared files I added `assessFraming`/`LOWER_BODY_SIGNALS`/hand-zone zero semantics and the seated/missing-required scoring guards.

## Exact schema requests

These are the shared fields/signals that a clean integration should carry. Names and shapes below are exact; units and legacy values are stated so old index rows keep working.

### 1. `Observation.people` — per-person split (required for scene tracking)

- Unit: normalized frame coordinates `[0,1]`, indices into the detector arrays.
- Legacy value: absent → one person, use the existing primary `Observation` fields.
- Example:

```json
{
  "people": [
    {
      "id": "face-0",
      "faceIndex": 0,
      "handIndices": [0, 1],
      "poseIndex": 0,
      "faceBox": { "x": 0.30, "y": 0.20, "w": 0.20, "h": 0.30 },
      "bodyBox": { "x": 0.25, "y": 0.12, "w": 0.45, "h": 0.80 },
      "center": { "x": 0.40, "y": 0.35 },
      "observation": { "signals": { "smile": 0.8 }, "quality": { "smile": 0.95 } }
    }
  ]
}
```

`observation` is the existing per-person `Observation` shape (not a new signal language). `id` is an anonymous, session-local label, never identity.

### 2. Ordered panel metadata

| Field | Type | Unit / meaning | Legacy value |
|---|---|---|---|
| `TemplatePanel.id` | `string?` | stable panel ID | `<templateId>:<panelIndex>` |
| `TemplatePanel.actor` | `string?` | stable role/character ID | `"a"` (one person) |
| `TemplatePanel.step` | `number?` | 0-based order for `ordered-panels` | `panelIndex` |
| `MemeTemplate.personCount` | `number?` | number of visible characters | `1` |

Example:

```json
{
  "personCount": 2,
  "sequenceMode": "ordered-panels",
  "panels": [
    { "id": "drake-step-1", "actor": "a", "step": 0, "box": [0, 0, 0.5, 1] },
    { "id": "drake-step-2", "actor": "b", "step": 1, "box": [0.5, 0, 0.5, 1] }
  ]
}
```

### 3. `Observation.framing` — seated/cropped quality (optional derived cache)

- Unit: visibilities `[0,1]`; `kneeAngle` radians; `kneeDrop`/`kneeSpread` in torso lengths.
- Legacy value: absent → compute with `assessFraming()`; treat lower body as not applicable only when legs are unknown/cropped.
- Example:

```json
{
  "framing": {
    "legState": "partial",
    "posture": "seated",
    "lowerBodyNotApplicable": true,
    "diagnostics": {
      "ankleVisibility": 0.05,
      "kneeVisibility": 0.90,
      "hipVisibility": 0.90,
      "kneeAngle": null,
      "kneeDrop": 0.12,
      "kneeSpread": 1.90
    }
  }
}
```

Enums: `legState: "full" | "partial" | "hidden" | "unknown"`, `posture: "seated" | "standing" | "unknown"`.

### 4. Scene relation fields on `PersonRelation`

The shared type already has `distance`, `proximity`, `facing`, `pointing`, `handToOther`, `facts`. For role constraints, add/keep:

| Field | Unit / meaning | Legacy value |
|---|---|---|
| `side` | where `to` is in the image relative to `from`: `"left" \| "right" \| "same"` | absent → derive from centers |
| `ownSide` | where `from` is relative to `to` | opposite of `side` |
| `dx`, `dy` | normalized, aspect-corrected center offset | absent |
| `relativeSize` | `to.scale / from.scale` | `1` |
| `pointingAvailable` | boolean, at least one hand landmark | `false` |
| `facingAvailable` | boolean, at least one face | `false` |

Example:

```json
{
  "from": "P1",
  "to": "P2",
  "distance": 2.10,
  "proximity": 0.60,
  "facing": 0.80,
  "pointing": 0.70,
  "handToOther": 0.10,
  "side": "right",
  "ownSide": "left",
  "dx": 0.40,
  "dy": 0.02,
  "relativeSize": 1.0,
  "pointingAvailable": true,
  "facingAvailable": true,
  "facts": ["P1 P2 рүү зааж байна"]
}
```

`distance` is in average visible shoulder widths; `proximity`, `facing`, `pointing`, `handToOther` are `[0,1]`. These are approximations from one frame, not probabilities.

### 5. Scene template roles/constraints (requested only if the catalog will store two-person rows)

Local `SceneTemplate` currently works without a shared type. For a final schema:

| Field | Unit / meaning | Legacy value |
|---|---|---|
| `roles[].id` | stable role/actor ID | `"a"` |
| `roles[].panelIndex` | panel shown for the role | `0` |
| `roles[].constraint.sideOfOther` | role's own image side relative to partner: `"left" \| "right"` | absent → no side requirement |
| `roles[].constraint.distance` | `{ min?, max? }` in average shoulder widths | absent |
| `roles[].constraint.minPointing` | `[0,1]` minimum pointing approximation | absent |
| `roles[].constraint.minFacing` | `[0,1]` minimum facing approximation | absent |
| `allowMirror` | boolean, try mirrored camera interpretation | `true` |

Example:

```json
{
  "id": "two-person-point",
  "personCount": 2,
  "roles": [
    {
      "id": "left-role",
      "panelIndex": 0,
      "constraint": { "sideOfOther": "left", "distance": { "min": 0.8, "max": 4.0 }, "minPointing": 0.6 }
    },
    {
      "id": "right-role",
      "panelIndex": 1,
      "constraint": { "sideOfOther": "right", "minFacing": 0.4 }
    }
  ]
}
```

### 6. Sequence state (currently local `SequenceUpdate`)

No new shared field is required for the pure machine. If the UI wants to persist it, the exact local output is:

```json
{
  "phase": "awaiting-next",
  "completedSteps": 1,
  "expectedPanelIndex": 1,
  "heldPanelIndex": null,
  "holdProgress": 0,
  "completed": false,
  "events": ["step-completed"]
}
```

Units: `holdProgress` is `[0,1]`; times are milliseconds from the same monotonic clock passed to `update()`. Legacy value: absent → no sequence support (existing six templates are single-panel, `sequenceMode: "none"`).

## Follow-up integration (final A3 state)

The first commit (`30c0cff`) landed the recognition modules. A follow-up commit adds the catalog/model alignment and the last integration checks:

| Check | Result |
|---|---|
| `npm test` | **98/98 passed**, 11 test files |
| `npx tsc --noEmit` | **passed** |
| `npm run catalog:verify` | **OK**, 6 camera-ready templates, 6 panels |
| `npm run test:python` | **14/14 passed** |
| `npm run build` | **passed** |
| Synthetic final split | **5/5** close-negative cases ranked correctly |
| Real two-panel/two-person recording | **not run** (no permitted real material) |

What changed in the follow-up:

- `FEATURE_MODEL` is now `mediapipe-tasks-1.2.3/features-4`. Hand zones are mutually exclusive, and hands/poses are assigned to the correct face before signals are merged. `data/features.json` and `public/data/index.json` were regenerated with the same extractor; the six existing catalogue rows remain.
- `src/signals.json` gives the hand-zone tolerances a little more room (0.4; nose 0.38) so a real fingertip slightly away from the reference is not treated as a different zone. This is a matching tolerance change, not a probability.
- `detector.ts` passes MediaPipe's `handedness` label through to `RawHand` for anatomical-side advice. It remains optional; old fixtures keep working.
- `SequenceRecognizer` now handles two-actor ordered steps through the per-person split (`actorIds`), while same-actor steps still require the previous pose to release. A missing second actor cannot be replaced by the remaining body.
- `searchCatalog()` and `pickMimicTarget()` skip ordered and multi-person templates, so the public game does **not** offer a sequence mode while the catalogue has no real two-panel row.
- `tests/evaluation.test.ts` keeps tuning/group metadata separate from the held-out synthetic final set and classifies errors as detector-missed-point, reference-missing, ranking-wrong or switch-timing-wrong.

The real-app limitation is unchanged: the UI still uses the single-person primary observation unless A4 wires `searchPeopleCatalog` / `SceneTracker` / `SequenceRecognizer` into the game layer. No human accuracy number is claimed.
