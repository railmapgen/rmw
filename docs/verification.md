# Verification

Verified on 2026-11-16, Asia/Shanghai, macOS arm64 with Node.js 26.8.1.

## Editor blocks and scale ruler

The current change passes ESLint, all 329 tests across 26 files, and the production TypeScript/Vite build. New regressions cover nine-tile initialization, whole-block expansion and cancellation, legacy partial coverage and project summaries, block outlines without internal tile seams, and latitude/zoom-aware metre/kilometre rulers. UI checks also cover clicking the project icon within its name button and removing the three desktop toolbar footer buttons.

Chromium at 1440×1000 confirmed that one expansion changes the visible count from one to two plots; IndexedDB contains 18 distinct source tiles afterward. At 390×844 the ruler stays inside the viewport above the zoom controls, and the page has no horizontal overflow. The project icon and name share one 36px-high button; the desktop drawing toolbar contains only its eight drawing tools. Browser artifacts are in the ignored `output/playwright/` directory.

## Automated checks

- `npm run build`: strict TypeScript checking and production Vite build pass; output is `dist/`.
- `npm test`: 163 tests across 13 files pass. Covers editable package roundtrips, the independent RMP binary parser, malformed ZIP/SVG rejection, distance-aware automatic Bézier geometry, pure drawing versus Select-mode editing, mouse/touch pointer gestures, layer migrations, IndexedDB rollback/conflicts, StrictMode history/save races, RMT panels, same-group classification changes, per-layer miniatures and five-language coverage.
- Prettier check passes using the upstream four-space configuration.
- The two-tile `.rmpmap` independently validates with no errors or warnings. Both the source copy and `public/examples/` contain the package, standalone HTML preview and JSON report.

Automatic-curve regressions cover uneven spacing, shared tangent direction, independently scaled incoming/outgoing handles, duplicate and near-coincident nodes, reversals, manual-vector preservation and stable earlier segments when appending. A 1000-unit segment followed by a 10-unit right-angle continuation stays within 2 units of that short segment's chord (measured maximum approximately 1.35), avoiding the former oversized bend.

Properties classification tests cover Roads, Railways, Terrain and Labels, checking that foreign tool-group options are absent and valid changes preserve the entire project except the selected classification. Buildings and Rivers have fixed classification values. Changes preserve existing custom sublayers and never create a replacement layer.

## Browser checks

Chromium desktop checks covered automatic Bézier drawing, undo/redo, reload restoration from IndexedDB, actual Worker ZIP download, source-preserving re-import, the bundled example, and switching all five languages. The generated browser download was independently validated by the CLI.

Latest gesture checks used Chromium at a 752×559 canvas. Actual mouse and keyboard input, followed by IndexedDB readback, confirmed that the first drag selects without changing geometry and a subsequent drag edits the selected object. Enter commits and Escape cancels pen, polygon and Freeform drafts. Releasing Freeform leaves an editable draft; right-button panning preserves that draft and changes only the view. The 56 canvas unit tests also cover all six feature groups, right-button panning in all eight tools and from selected handles, native left/right mouse button chords, locked objects, active-pointer completion/cancellation and touch-pinch rollback.

The automatic-pen check used three clicks. The hover preview matched the committed path exactly; the source contained three automatic anchors with resolved tangent vectors, and the curve passed through all three clicked positions. The editing workflow completes the line before exposing nodes and tangent handles in Select mode.

The final layer tree follows Roads, Railways, Rivers, Terrain, Buildings and Labels. Each child layer has a 70×48 miniature. Browser pixel checks distinguished five nonempty example layers from the empty river grid; hiding terrain preserved the miniature's exact pixels. Adding a child layer produced its own preview. At 390×844 the layer sheet had no horizontal overflow and scrolling reached the final label preview.

The final editor uses `RMMantineProvider`, `RMWindow`, the upstream-style `WindowHeader`, RMT page/section components and Mantine controls. Project/open/expand/undo/export actions are inside `RMWindowHeader`. Measured desktop root typography is 16px and the export button is 14px / 36px high. No horizontal page overflow was observed at 1200px desktop width. Five runtime languages are English, simplified Chinese, traditional Chinese, Japanese and Korean.

Mobile touch and browser frame timing are recorded in [browser-mobile.md](browser-mobile.md). This is Chromium emulation, not a physical iOS/Safari certification. CPU-side 10,000-feature / 400-tile measurements are in [benchmark.md](benchmark.md).

## Compatibility boundary

The original verification above predates the split exports. Current exports use `.rmw` for editable JSON and `.rmpmap` for the z13-only manifest v4 publication. Legacy combined source packages remain readable. RMP local-map integration is maintained in a separate RMP branch; no website is deployed by these changes.

## RMW / RMP integration verification

Verified on 2026-11-16 against RMP branch `codex/rmw-map-import`. RMW's 295 tests and RMP's 1,671 tests pass; both production builds pass. RMW ESLint and TypeScript checks pass; the RMP production build includes its TypeScript and ESLint checks.

Chromium served both production builds on one local origin. Actual downloads confirmed `.rmw` contains the editable source and `.rmpmap` contains only the manifest, availability, bundle index, SVG bundles and optional thumbnail. Both browser downloads pass the package/config validator.

RMP successfully requested the running RMW project and, after closing RMW, imported its last saved project through the transfer-only frame. RMW's Send to RMP completed with a storage acknowledgement. Revisions 3, 4 and 5 appeared in the library while the selected revision stayed at 3; receiving a map left the existing RMP save unchanged.

The imported two-tile map rendered through the existing controller and completed its background rasterization with no network requests to the local map's virtual origin. Ordinary saves contained only `mapStyle.mapSource`. The downloaded RMP configuration included exactly one original archive with a matching SHA-256. After clearing all source-map IndexedDB stores, opening that configuration restored the map and both tiles; embedded data did not leak into autosave.

To limit RMP changes, source reading, validation, storage and portability share one new core module; transfer and management UI each use one additional module. Existing map settings carry the reference through Timeline and video without extra component parameters. Browser artifacts are kept in the ignored `output/playwright/` directory. Timeline/video behavior is covered by automated regressions; the browser checks did not encode a full video.
