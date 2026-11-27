# Mobile browser verification

Verified on 2026-11-16 with Playwright CLI and desktop Chromium 157, a 390 × 844 viewport, DPR 3, and five emulated touch points. The final checks used a separate production build to avoid development HMR. Physical iOS Safari and Android hardware were not available.

## Interaction and layout

The freeform result below was recorded before confirmation became explicit. In the current editor, releasing a freeform stroke leaves a preview draft; Enter/Finish commits it and Esc/Cancel discards it. Select requires a completed click before dragging an object, and right-drag pans with every tool.

- Real CDP touch input drew a two-anchor Bézier curve. Pinching during the next gesture preserved both previously completed anchors. IndexedDB source data confirmed two anchors after Finish.
- A continuous touch freeform stroke committed a second feature on release. Tools, Layers and Properties bottom sheets opened and closed; layer lock and solo controls responded.
- Imported both the two-tile compatibility fixture and the 10,000-feature / 400-tile benchmark through the actual file input. Selecting the fixture building showed its name, category, sublayer and editing actions in the mobile Properties sheet.
- Final RMT header includes title, environment badge, language selector, Help, Open, expansion and Export actions. Export has a visible icon and accessible name. Document width and scroll width were both 390 px: no horizontal overflow.
- Stable production runtime produced no console errors. The runtime emitted its existing standalone analytics consent warning.

## Warm full-city pan

The deterministic mixed-geometry package from `scripts/benchmark.ts` contains 10,000 features over 400 tiles. All 400 tiles were fitted into the viewport. An identical path warmed the cache before measuring 120 CDP touch move events with the Pan tool active.

| Measurement                       |                Result |
| --------------------------------- | --------------------: |
| rAF interval p50 / p95 / maximum  | 16.7 / 17.0 / 17.6 ms |
| Pointer event queue delay p95     |               39.1 ms |
| Input timestamp to second rAF p95 |               49.0 ms |
| Observed tasks longer than 50 ms  |                     0 |
| Horizontal overflow               |                  0 px |

These are measurements from one warmed browser scenario, not a guarantee of 60 fps on mobile hardware. Pointer queue delay measures event timestamp to capture listener; the second-rAF value is a scheduling proxy and does not measure physical display latency. Cold raster decoding, different geometry and storage pressure remain separate performance cases. Development/HMR runs were excluded.

## Artifacts

- Final metrics: `output/playwright/mobile-final-benchmark.json`.
- Reusable CLI pan scenario: `output/playwright/mobile-pan.js` (run with the Pan tool active after loading the benchmark; execute once to warm, then again to measure).
- Screenshots: `output/playwright/mobile.png`, `mobile-properties.png`, and `mobile-benchmark.png`.
