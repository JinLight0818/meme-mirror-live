# Third-party notices

## Code

The source code in this repository is MIT licensed. See `LICENSE`.

The MIT license does **not** cover the meme preview images in `public/media/`,
the demo photos in `public/samples/`, or the third-party models in
`public/models/` and `public/wasm/` (these assets are fetched during build and
are not committed).

## Images

Every image row carries its own license, author, source URL and checked date in
`public/data/index.json`. The human-readable index is
`public/attribution.html`. Licenses used by the current catalog:

- CC BY 2.0
- CC BY-SA 3.0
- CC BY-SA 4.0
- Public domain

Previews are resized and converted to WebP; that derivative is published under
the same license as the source. Full-resolution source files are kept outside
the published tree in `data/raw/sources/` and are not committed.

No image is included merely because it appeared in a search result. NC, ND,
GFDL-only, contradictory, broken-link or permission-unclear rows are excluded.

## MediaPipe

The browser vision pipeline uses `@mediapipe/tasks-vision` and the official
Face, Hand and Pose Landmarker model files, distributed under the Apache-2.0
license by Google. The exact model URLs and SHA-256 checksums are pinned in
`scripts/prepare-assets.mjs`.

The demo GIF in `docs/` was captured from the real application with Chrome's
fake camera fed by a CC BY 3.0 Wikimedia Commons photo. It is not a human webcam
recording. The source photo is credited in `public/attribution.html`.
