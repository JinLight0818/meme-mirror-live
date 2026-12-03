# A4 — Camera/game experience and export report

**Branch:** `feat/game-experience`  
**Base:** `903c794ba6e2ae44fe3c58a86de98da540875172`  
**Worktree:** `/home/jinlight/meme-mirror-worktrees/A4`

## What changed

### Camera screen / states

- Replaced the old `starting` state with `requesting → loading-models → live/error`.
- Added a visible camera state panel inside the camera frame:
  - permission request text, with a note that the microphone is never requested;
  - model-loading stage and coarse progress bar;
  - explicit error state with `Дахин оролдох` and `Камергүй турших` buttons;
  - error panel uses `role="alert"`; loading/permission use polite status.
- Cancel is now possible while permission or models are pending. `stopBtn` reads `Цуцлах` during startup.
- Added a camera request token. A permission result that arrives after the user cancels (or after the tab is hidden) has its tracks stopped and is never attached to the video. This fixes the late-permission leak in the old flow.
- Escape stops a live/pending camera when no dialog is open.
- Camera errors no longer leave the Start button disabled in an inconsistent state; catalog errors also keep Start disabled via `indexError`.
- Model failure releases the camera stream and leaves a retryable error state.
- The video is marked `aria-busy` during permission/model-loading, and no automatic camera restart was added.

### Mobile / full-body

- Removed the `max-height: 760px` rule that hid `.result-visual` while live. The meme image stays visible on short phones.
- Live mobile layout now keeps the camera column sticky while the meme panel scrolls underneath; both camera and current meme remain on screen.
- Full-body framing (`is-full-body`) has:
  - a large countdown (`clamp(110px, 25vw, 250px)`, mobile variant);
  - larger result title/score;
  - a head/feet dashed guide and a `Бүтэн бие · толгой, хөл кадрт` badge;
  - a fuller framing instruction in the ready panel.
- Framing selector buttons now expose `aria-pressed` and preserve the selected framing for the chosen target.
- Mode tabs now implement roving `tabindex`, ArrowLeft/ArrowRight/Home/End handling, and `aria-labelledby` on the panel.
- Countdown visual is `aria-hidden`; a separate polite live region announces whole seconds and capture start, not every animation frame.
- Existing global `prefers-reduced-motion` CSS covers the new transitions/animations.

### Mimic game

- Capture window remains 3 s prep + 5 s capture. Finish can now happen directly from the animation loop at the deadline, instead of waiting for the next sample interval.
- Best frame now requires a real snapshot. If no snapshot exists, the result is not presented as a successful “your moment”; the user gets an error and the ready panel.
- Best-frame score/advice continue to come from `bestFrame` / `mimicAdvice` (one improvement).
- Non-repeating target selection is centralized in `src/ui/mimic-selection.ts`. It uses the existing `pickMimicTarget`, detects a fallback repeat, starts a fresh cycle and avoids the current meme.
- Demo image scoring marks its source as `image`; WebM is not offered for image-only attempts.
- Selecting a demo image while the camera is live now stops the camera first, so the live inference loop cannot overwrite the demo result.
- “Энийг дуурайх” from a find result now goes through one helper (`openMimicFor`), fixing the missing `is-mimic` body class, framing class, repeated-target bookkeeping and stale panel.
- Added a clean presentation hook for ordered two-step memes:
  - `src/ui/ordered-steps.ts` maps A3-style `SequenceUpdate` fields (`totalSteps`, `completedSteps`, `expectedPanelIndex`, `holdProgress`, `completed`, `phase`) to a view model.
  - `MemeMirrorApp.setOrderedStepProgress(progress)` updates a dormant `#mimicSteps` block in ready/capture/done.
  - It is **not** driven by fake state: no step is advanced unless a sequence recognizer calls the hook. No ordered-panel template exists in this branch.
- No types/schema changes were needed for that hook.

### Export

- Kept PNG export, now using the shared safe filename helper.
- Added real `MediaRecorder` WebM export:
  - starts only when the user starts the 5-second camera capture;
  - prefers `video/webm;codecs=vp9`, then VP8, then `video/webm`;
  - verifies `blob.type` is actually WebM before enabling/downloading (never renames MP4);
  - downloads only after the user presses `WebM татах`;
  - uses filename `meme-mirror-<id>.webm`;
  - discards the in-memory blob on retry, next meme, stop or page hide;
  - records the camera video track only; no audio track is requested or recorded.
- WebM is not offered for demo-image attempts or browsers without a supported WebM MIME; the UI explains this instead of faking a file.
- GIF remains **not implemented**. No dependency was requested or added; `package.json`/`package-lock.json` were not touched.

### Other fixes

- Uploaded demo files are checked for `image/*`.
- Model loading no longer mutates the camera state when triggered by demo mode.
- `dispose()` increments the camera token, clears the recorder, pauses video and clears `srcObject`.
- Added pure helpers/tests:
  - `src/ui/game-utils.ts` (WebM MIME choice, MIME/extension validation, model progress, countdown text, byte formatting);
  - `src/ui/mimic-selection.ts`;
  - `src/ui/ordered-steps.ts`;
  - `tests/game-ui.test.ts` (11 tests).

## Commands / results

Run in `/home/jinlight/meme-mirror-worktrees/A4`:

| Command | Result |
|---|---|
| `npx tsc --noEmit` | pass |
| `npm test` | **34/34 pass** (23 existing + 11 new) |
| `npm run build` | pass; Vite emitted `dist/index.html`, CSS 22.32 kB, JS 254.09 kB |
| `git diff --check` | pass after removing a trailing blank line |
| `tests/browser-smoke.mjs` | **not run** (A5 owns final e2e) |

### Custom local browser checks (port 5182, Chrome 157 headless, fake camera)

These are not human tests. They used the production `dist/` via `startPagesServer` and Chrome's fake media device.

- Permission denial: panel became `role="alert"`, showed permission text, Retry + Demo buttons, badge `Камерын алдаа`, status line error; no runtime errors.
- Cancel while permission pending: the delayed stream was stopped, `video.srcObject` stayed `null`, camera stayed idle, no auto restart.
- Model fetch abort: camera panel showed `Нүүрний загвар ачаалагдсангүй…`, stream was released (`srcObject=null`), body no longer live, status error.
- Mimic attempt: real `.webm` downloaded. `file` identified it as **WebM**; `ffprobe` reported VP9, 1440×1080, 100 frames, last packet PTS **4.949 s**. The PNG was 1400×900 with the correct PNG signature. The fake camera has no person, so the displayed score was 0/100; this was a pipeline/export check, not a scoring/pose test.
- Mobile 390×844 live: camera top 14, camera bottom 292, meme top 414, result visual `display:grid` height 169, `scrollWidth=390`, sticky camera column. No horizontal overflow.
- Full-body UI: after starting the camera in mimic mode, `body.is-full-body`, guide `display:block` and framing badge were present.
- Browser console errors: 0 in the custom runs.

## Real vs untested

**Real / verified here**

- TypeScript, unit tests, production build.
- Camera permission/model/error DOM states and cleanup in headless Chrome.
- Actual MediaRecorder WebM encoding and download (WebM magic, VP9 frames ~4.95 s), PNG encode/download.
- Mobile 390×844 split and full-body DOM/CSS.
- Existing find/mimic logic was not rewritten; matcher/scoring code is unchanged.

**Untested / not claimed**

- No human webcam test, no human imitation study, no real phone/tablet camera test.
- No Safari/iOS or Firefox codec test. WebM availability differs by browser; unsupported browsers get a disabled/absent WebM action and a note.
- No long recording test (only one 5-second attempt), no low-memory phone test.
- WebM is recorded from the raw camera video track, so the exported video is **not mirrored** even though the live preview is mirrored.
- The WebM from MediaRecorder has no duration metadata in the header (`ffprobe` reports `duration=N/A`), although the packet timeline ends at 4.949 s. This is normal for live WebM and may affect seek/end display in some players.
- GIF export is not implemented.
- Ordered two-step step *logic* is not in this branch. Only the clean presentation hook exists.

## Export/codec risk

- Chrome 157 in this environment supports VP9 WebM and produced a valid file. The fallback chain is VP9 → VP8 → plain WebM.
- Safari versions without WebM MediaRecorder support will not show an enabled WebM button; the code refuses to create a `.webm` from a non-WebM recorder.
- MediaRecorder availability is not the same as WebM support; both are checked.
- The recording is kept in memory only for the current result; leaving the result discards it. A 5 s 1440×1080 fake-camera clip was ~355 KB at 2.5 Mbps.

## Schema / integration requests

No new shared field is required for this branch.

A3 integration contract (already shaped to fit the likely `SequenceUpdate`):

```ts
setOrderedStepProgress({
  totalSteps: template.panels.length,
  completedSteps: update.completedSteps,
  expectedPanelIndex: update.expectedPanelIndex,
  holdProgress: update.holdProgress,
  completed: update.completed,
  phase: update.phase,
});
```

If A3 needs step labels, `TemplatePanel.label` already exists; no schema change is requested. If A3 adds a public ordered-step recognizer, call this hook from its per-frame capture path and do not synthesize progress in the UI.

## Protected files

Not edited: `src/types.ts`, `src/signals.json`, `src/config.ts`, `package.json`, `package-lock.json`, `README.md`, workflow, data pipeline files. No dependency added.

## Worktree note

Untracked files from another workstream appeared in this worktree during the run (`src/export/`, `src/ui/daily-challenge.ts`, `src/ui/duo.ts`, `src/ui/private-pack.ts`, `src/ui/reference-guide.ts`, `src/ui/detection-port.ts`, `src/ui/explanation-port.ts`). They are **not part of this commit** and were not modified or relied on. The A4 commit contains only the files listed above.
