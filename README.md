# Rail Map World

A standalone, browser-first geographic map editor. Draw with continuous Bézier curves, freeform strokes, and polygons; projects autosave to IndexedDB and export as `.rmw` (for further editing in RMW) or `.rmpmap` (for RMP import).

## Run

Requires Node.js 22.12+ (Node 24+ recommended) and npm.

```sh
npm ci
npm run dev
```

Open the printed URL at `/rmw/`. For production, run `npm run build` and serve `dist/` over HTTP(S) (required for Railmapgen Toolkit iframe integration).

## Features

- **Drawing**: Pen (auto-smoothed Catmull–Rom Bézier or Straight), Freeform, Terrain & Buildings (closed outlines, Add/Subtract boolean ops, and Building brush for parcel-aligned fills), and Labels.
- **Editing & Snapping**: Single, Box, and Lasso selection; node coordinate editing; independent name-label positioning and duplication; edge/vertex auto-snap; session undo/redo.
- **Navigation**: Pan via right-drag, Space, WASD, or two-finger drag; zoom via scroll or pinch; live metric scale bar.
- **Layers & Plots**: Six semantic groups (Roads, Railways, Rivers, Terrain, Buildings, Labels) with user sublayers and Lock/Hide/Solo controls. Worlds expand in 3×3 z13-tile plots (768×768 source px each).
- **Projects & I18n**: Start blank or from the built-in two-tile example; five languages (English, Simplified Chinese, Traditional Chinese, Japanese, and Korean) and theme persistence.

## Storage & Formats

- **Local storage**: Projects, recovery copies, and preferences autosave to IndexedDB (`RmwDB`).
- **`.rmw` (Configuration)**: Full editable JSON project, including hidden and out-of-bounds geometry.
- **`.rmpmap` (RMP Package)**: Runtime ZIP containing metadata, manifest, availability bitmap, SVG bundles, and an optional thumbnail. Publication-only packages open read-only in RMW; legacy combined packages with embedded source remain supported.

## Validation & Scripts

```sh
npm run typecheck
npm test
npm run build
npm run examples
npm run validate -- public/examples/two-tiles.rmw
npm run validate -- public/examples/two-tiles.rmpmap
npm run benchmark
```

See [package specification](docs/map-package.md), [verification results](docs/verification.md), [benchmark](docs/benchmark.md), [mobile verification](docs/browser-mobile.md), and [upstream provenance](docs/upstream.md).

## Architecture & Licence

React + Mantine editor shell on the Railmapgen runtime, with transactional IndexedDB persistence, RBush spatial indexing, `polygon-clipping` boolean ops, Canvas2D/SVG editing, and Web Workers for SVG tile rendering and ZIP packaging (z13 source data).

GPL-3.0-only — see [LICENCE](LICENCE) and [docs/upstream.md](docs/upstream.md).
