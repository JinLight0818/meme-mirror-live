# A4 — Camera/game experience, references, daily and export report

**Branch:** `feat/game-experience`
**Base:** `903c794ba6e2ae44fe3c58a86de98da540875172`
**Worktree:** `/home/jinlight/meme-mirror-worktrees/A4`
**Scope:** `src/ui/*`, `src/styles.css`, `src/export/*`, tests for this work.

## What changed

### Camera screen / states (kept and extended)

- `requesting → loading-models → live/error` state panel, permission text, model progress, retry/demo actions, `role="alert"` for errors and polite status for loading.
- Camera request token: a late permission/model result after cancel, tab hide, mode change or stop is dropped and its tracks are stopped. Camera never restarts automatically.
- Escape stops a pending/live camera, or cancels an active countdown/capture. Space/Enter starts a ready mimic when the page body has focus.
- Countdown is large, high-contrast and visual-only (`aria-hidden`); a separate polite live region announces whole seconds and capture end, not every animation frame.
- `prefers-reduced-motion` is inherited globally. The export renderer also drops decorative zoom when reduced motion is requested.
- Mobile live layout keeps the camera column sticky and the meme panel visible; the old short-phone rule that hid the result visual is gone.

### Find result: matched part and reference frame

- Result image is wrapped in `.result-figure`; panel boxes are drawn relative to the actual image (not the letterboxed container), with the matched panel highlighted and labelled.
- The first three eligible matches are shown as clickable cards. Clicking any card opens mimic mode for that template directly.
- «Лавлах хүрээ» toggle appears on the live camera when a target exists:
  - reference landmarks are detected from the meme preview with the same MediaPipe detector (no hand-authored pose data);
  - shoulders, elbows, wrists, hips, knees and ankles are retargeted onto the player's shoulders/face;
  - the transform is aspect-corrected separately for the reference image and the camera, then projected with the same `cover` math as the video;
  - the overlay canvas is mirrored by CSS, so coordinates are drawn in raw camera space and text labels are counter-flipped;
  - two-figure references get numbered character boxes.
- Unit tests cover shoulder/wrist alignment, portrait/landscape cover projection and a different camera aspect ratio.

### Mimic mode

- Camera start and capture are separate clicks now: «Камер асааж эхлэх» starts the camera and returns to the ready panel; «Бэлэн — 5 секунд» starts 3 s prep + 5 s capture. This gives time to enable two-person mode or the reference frame.
- Best moment is stored with a real snapshot. Result shows the user's best frame, target meme, matched signal chips, one corrective movement, retry and next actions with one button gap.
- One-action advice is always actionable: if the matcher would say only “good”, the explanation adapter falls back to a category-specific movement.
- Non-repeating target selection is used for random mimic; full-body targets are excluded from random/daily pools and explicit full-body framing is rejected while live if legs are not visible.
- Ordered panels: `sequenceMode: "ordered-panels"` templates are captured step by step; the UI shows «Алхам 1/2», the current step label and completed steps.
- «2 алхамт сорил» chains two real catalog memes as a two-step challenge. Each step has its own 5 s capture and advice; final result lists both scores and step results.
- «Найзтайгаа дуурай»:
  - enabled only when the template is not full-body/single-step, the detector reports two-person support, and two faces are visible;
  - scores both people independently (T1/T2), draws separate camera boxes and scores, stores two player snapshots and gives separate advice;
  - prefers A3's `Observation.people` split when present, otherwise uses the local `duo.ts` splitter.

### Daily 3 memes

- New third mode tab; task pool excludes full-body rows so the challenge is playable at a desk.
- Challenge selection is deterministic from local day + catalog version + eligible IDs. Same day/version gives the same order; IDs are unique inside one run; `min(3, pool)` is used.
- Shared URL: `?daily=<challengeId>&cv=<catalogVersion>`. The recipient re-derives the sequence from these values.
- Stale catalog version and tampered IDs get an explicit explanation and a button to start today's challenge. Old-date links remain playable and offer today's challenge.
- Opening the same link in two separate browsers produced the same `[ice-bucket-challenge, dab, merkel-raute]` order in this environment.
- Daily run records each task score and ends with a summary + link to share. The link is copied only by an explicit user action.

### Private pack

- «Миний зурагтай тоглох» accepts up to 6 consented images (12 MB/file), processes each in the browser with the same detector, and builds a session-local target from the extracted signals. No text suggestions, manual poses or server upload.
- Pack count is shown separately in the dialog, topbar badge and result chip; the public catalog count is unchanged.
- Pack photos are memory-only object URLs, removed on item delete, pack clear or page hide. No `localStorage`/IndexedDB copy.
- One device can pass around the pack; each photo is played once per pack run.

### Export

- PNG remains: one frame, 1280×720, full score, target and attribution.
- GIF: true multi-frame GIF89a, 640×360, 24 frames, 10 fps / 2.4 s, loop forever. Encoder is dependency-free (`src/export/gif.ts`, median-cut palette + spec-correct LZW). No package.json change.
- WebM: MediaRecorder on an offscreen canvas, VP9 → VP8 → WebM fallback; only offered when `MediaRecorder.isTypeSupported` says yes. File MIME and `.webm` extension are real.
- Every format renders the same side-by-side card: best camera frame, target meme, score, name, license/author/source attribution and privacy line. The score animates for moving formats; PNG shows the final score.
- Export is triggered only by a button; the result stays in memory until retry/next/stop/page hide. User downloads/shares manually. Low-core/low-memory devices default to PNG.
- Per-template export preferences (format, show score, show attribution) are kept in memory. CC BY/CC BY-SA attribution is locked on; the checkbox is disabled and checked.
- Measured in Chrome 157 headless:
  - WebM: `video/webm;codecs=vp9`, 960×540, 24–41 frames depending on canvas changes (final run 24), last PTS 2.25–2.37 s, `file` says WebM.
  - GIF: 640×360, 24 frames, 100 ms/frame, loop=0; 23/23 consecutive frames differ (PIL diff).
  - PNG: 1280×720, `89 50 4E 47`, full 60/100 score and attribution visible.

### Integration contracts

- **A5 detector:** `src/ui/detection-port.ts` keeps the old `VisionDetector.detect(source, timestamp)` interface behind `DetectionPort`. A5 can replace it with `window.__memeMirrorDetectionFactory = () => newRuntime` or by changing `createDetectionPort()`. The legacy one-person find/mimic flow is what ran in the browser tests.
- **A3 explanations:** `src/ui/explanation-port.ts` exposes `resultReason`, `advice`, `stepState`, `duoState`. The default uses the real matcher and guarantees one corrective movement. A3 can override via `window.__memeMirrorExplanationFactory`.
- **A3 sequence state:** `setOrderedStepProgress()` and `src/ui/ordered-steps.ts` remain for A3's `SequenceUpdate`-shaped state; the A4 two-step challenge does not invent a completed sequence step.
- **A3 people:** `duoPair()` uses `Observation.people` when present. No shared type changes were made in this branch.

## Commands / results

Run in `/home/jinlight/meme-mirror-worktrees/A4`:

| Command | Result |
|---|---|
| `npx tsc --noEmit` | pass |
| `npm test` | **48/48 pass** (34 existing camera/export + 14 A4 game/reference/GIF) |
| `npm run build` | pass; Vite production bundle 332.9 kB JS / 32.5 kB CSS |
| `npm run test:e2e` | pass; demo 60/100, mimic demo 62/100, fake camera live, 390×844 no overflow, camera+meme visible, stop cleanup |
| `npm run test:python` | 14/14 pass |
| `npm run catalog:verify` | pass; 6/6 index/preview/license/attribution, 994 gap reported |
| `git diff --check` | pass |

### Custom browser checks (port 4182, production build, Chrome 157 headless, fake camera)

These are pipeline/UI checks, not human studies.

- Guide: overlay canvas had 9,250 alpha pixels; `data-guide="on"`; screenshot at 1280×900 and 390×844 showed camera + meme together, no horizontal overflow.
- Find: fake-camera result Merkel-Raute 60/100; top match card opened mimic; guide toggle appeared only while live and with a target.
- Mimic: 3 s + 5 s capture, best snapshot, signal chips, actionable advice, retry/next adjacent, export panel.
- Daily: 3 tasks, 1/3 → 2/3 next, session summary; same link in two separate browsers gave the same order; stale `cv` showed the explanation.
- Private pack: 1 image became «Миний багц: 1 зураг», public count stayed 6, result chip said «Нийтийн каталогт орохгүй».
- Two-person: two clear fake-camera faces enabled the mode; result showed T1/T2 separate scores and two player snapshots.
- Two-step: step 1 Dab completed, step 2 ready showed Gangnam Style and the completed check.
- Exports: WebM, GIF and PNG downloaded with the expected extensions/MIME and were verified with `file`, `ffprobe` and PIL.

## Real vs untested

**Real / verified here**

- TypeScript, unit tests, production build, existing browser smoke.
- Camera permission/error/model states and cleanup in headless Chrome.
- Fake-camera find/mimic, guide overlay, daily link determinism across two browsers, private pack count separation, two-person split with two visible faces, two-step UI.
- WebM/GIF/PNG encoding, extension/MIME, duration/frames and attribution layout.

**Untested / not claimed**

- No human webcam test, no human imitation study, no iOS/Safari or Android real-device test.
- Two-person test uses a synthetic two-face fake-camera fixture; the catalog has no two-character reference meme.
- No long-running/memory-pressure test on a low-end phone. GIF is 24 frames at 640×360; PNG is the fallback/default on very low-core devices.
- WebM from MediaRecorder has no duration metadata in the container header (normal for live WebM); player seek/end display may vary.
- Guide alignment is verified with synthetic landmarks and fake-camera screenshots, not a human calibration study.
- No 100-human Top-1/Top-3 study; the numbers in README are UI/pipeline results.

## Export/codec risk

- Chrome 157 in this environment supports VP9 WebM; fallback chain is VP9 → VP8 → plain WebM.
- Safari without WebM MediaRecorder support gets a disabled WebM format button and a visible note; GIF/PNG remain.
- GIF encoding is CPU-bound in the main thread (24 frames, 640×360); the UI shows progress and low-end devices default to PNG.
- Exported media is derived from the user's best snapshot, not a later live frame, so the result cannot leak whoever walks by after the attempt.

## Schema / integration requests

No new shared catalog field is required for this branch. Optional A3 fields already anticipated:
- `MemeTemplate.personCount?: number` for highlighting multiple reference characters.
- `TemplatePanel.actor?: string` and `TemplatePanel.step?: number` for labelled ordered panels.
- `Observation.people?: PersonObservation[]` for A3's session-local person split.

A3 can call `setOrderedStepProgress({totalSteps, completedSteps, expectedPanelIndex, holdProgress, completed, phase})` from its recognizer path.

## Coordination note

This branch uses the allowed base `903c794` plus the A4 camera/WebM commit `c06f587`. At the time of writing, `origin/main`/`integration/coordinator` had already advanced with A3 (`Observation.people`, ordered sequences, two-person scenes), A5 (`VisionRuntime` worker runtime) and the 18-template catalog. I did **not** merge that newer main into this A4 branch during development: doing so would have replaced the tested legacy detector with a different runtime in the same commit and risked clobbering the concurrent integration.

The bridge points are ready for the coordinator:
- `DetectionPort` wraps the old sync detector; a new `VisionRuntime` adapter can implement the same interface or the app can be switched at merge time.
- `ExplanationPort` takes A3's reasons/advice.
- `duoPair()` prefers A3's `Observation.people`.
- `setOrderedStepProgress()` accepts A3's `SequenceUpdate` shape.
- `personCount` and `TemplatePanel.actor/step` are read via optional/cast fields, so the 18-template schema is not blocked.

The tests in this report were run on the A4 branch with its 6-template index and legacy MediaPipe runtime, not on the later coordinator merge.

## Protected files

Not edited in this branch: `src/types.ts`, `src/signals.json`, `src/config.ts`, `package.json`, `package-lock.json`, workflow, data pipeline files. No dependency added. `README.md`, `scripts/record-demo.mjs`, `src/export/*` and A4 UI tests are updated as part of this work.
