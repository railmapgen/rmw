# Rail Map World

独立、浏览器本地优先的地理地图编辑器。使用连续贝塞尔、Freeform 和多边形工具绘制虚构地图；工程自动保存于 IndexedDB。导出分为 `.rmw` 配置文件（在 RMW 继续编辑）和 `.rmpmap` 地图包（专用于 RMP 接入）。

## Run

Requires Node.js 22.12+ (Node 24+ recommended) and npm.

```sh
npm ci
npm run dev
```

Open the printed URL at `/rmw/`. Production: `npm run build`; the complete static site is in `dist/`. Serve over HTTP(S), rather than opening `index.html` as a file. The runtime expects `/rmw/info.json`; Toolkit iframe integration is initialized through `rmgRuntime.ready()` and `injectUITools()`.

## Drawing

- Pen: click anchors to create an automatically smoothed Bézier curve through your points. Moving the pointer previews the next curve. Enter finishes, Esc cancels, Backspace removes a draft point. Finish the line, then switch to Select to adjust nodes. Curvature is calculated automatically from the node positions.
- Freeform: press and draw; release to preview the smoothed stroke. Enter/Finish commits the draft; Esc/Cancel discards it. Select the finished result to edit nodes.
- Terrain/buildings: click the boundary and finish with Enter, the first point, or Finish; Esc/Cancel discards the draft. Add/Subtract modifies the selected same-category region.
- Line/boundary: choose Straight or Bézier for roads, railways, rivers, terrain and buildings. Area Bézier mode creates a smooth closed boundary through the clicked vertices; area boolean operations preserve the resulting outline as sampled polygon vertices.
- Auto snap: all drawing tools can snap placements to visible object edges, with vertices taking priority within a 12-screen-pixel radius. The cursor indicator distinguishes vertices from edges. Selected nodes also snap while being dragged; hidden and Solo-excluded objects are ignored.
- Building brush: switch Buildings from Outline to Building brush. Choose the individual building size and brush area independently (Small/Medium/Large), and set density (Low/Medium/High) to adjust spacing without changing roof sizes. Then drag to place dense rows aligned with parcel boundaries or nearby roads. Complete roofs stay inside the parcel and owned tiles, and avoid holes, water, roads, railways and existing buildings. Releasing commits the entire stroke as one undoable edit; Esc or draft Undo discards it.
- Names: nonempty object names appear automatically with semantic map label styling. In Select, drag a name independently of its shape. Properties → Name labels → **+** adds a matching copy; each copy has editable position and rotation. Right-click a name to remove only that copy, or right-click standalone text to delete it. Names and their positions survive export/reopen.
- Select: choose Single (the default), Box or Lasso in the upper toolbar. Box and freehand lasso select intersecting editable objects; multi-selection details show icons and names for up to 50 objects, with an omitted count for the rest. Click an entry to return to single selection. Drag any selected object or its nodes to translate the entire group in one undoable edit. In Single, click and release to select a finished object first. A drag moves an object only when it was already selected before the press. Drag the selected object or a node to move it. Curvature for Bézier lines and closed terrain/building boundaries is calculated automatically from the nodes, including closing edges and holes. Properties exposes node X/Y coordinates. Drawing modes place new geometry; node editing is available in Select mode.
- Navigation: right-drag on the map pans with every tool and preserves the current outline draft; right-clicking text removes it. Space temporarily pans. Tap W, A, S, or D to pan one step up, left, down, or right, respectively. Hold a key to keep panning. Scroll zooms; two fingers pan and zoom. Enter/Finish commits pen, freeform and polygon drafts; Esc/Cancel discards them. Labels are placed immediately by clicking.
- Layers follow the drawing tools: Roads, Railways, Rivers, Terrain, Buildings and Labels. Each group has user sublayers with a small map preview of its contents. Lock blocks edits; hide affects published tiles; Solo is preview-only. Publication keeps RMP's semantic drawing order independently of these editor groups.
- Properties can change a feature's classification only within its drawing group, such as arterial to local road. Classification changes preserve the existing sublayer and shape; river and building classifications are fixed.
- Expand: each visible plot contains 3×3 z13 tiles (768×768 source pixels). New worlds start with one plot; click an adjacent plot or drag a rectangle to expand in whole plots. The canvas grid, expansion panel and project counts all use these plots. Existing projects retain their exact coverage; select a partially owned plot in Expand to fill it. Geometry outside owned plots is retained and appears when expanded.
- Scale: the bottom-right ruler is always visible and adjusts its metre/kilometre label as you zoom. Its distance uses the viewport latitude and Web Mercator ground resolution ([formula reference](https://learn.microsoft.com/en-us/azure/azure-maps/zoom-levels-and-tile-grid)).

Automatic pen curves use distance-aware centripetal Catmull–Rom tangents, converted to cubic Bézier handles. The previous anchor and the proposed next point determine the latest join, with incoming and outgoing handle lengths scaled to their respective segment lengths. This keeps unevenly spaced clicks from producing oversized bends on short segments. Hover updates the latest join and its adjacent segments; earlier sections stay fixed. The editor shows only the nodes; drawing and editing a curved feature calculates its tangents automatically. Existing saved manual curves retain their shape until their nodes are edited, when automatic curvature takes over. Straight-mode lines remain straight. See the [parameterization research](https://www.cemyuksel.com/research/catmullrom_param/).

The default world is blank. The Projects dialog includes **Open example world**. New worlds, rename, package open, project management, recovery and metadata are available from the header/project dialogs. Language and theme preferences are persisted locally.

The interface follows the RMT component system: `RMMantineProvider`, `RMWindow`, the seed `WindowHeader` with environment/version information and its action buttons, plus RMT page/section components and Mantine controls. Five languages are registered through `rmg-runtime` and i18n: English, 简体中文, 繁體中文, 日本語 and 한국어. Source files retain the template's entry/header/i18n organization and four-space formatting.

## Local storage and portability

Projects, metadata, recovery copies and preferences use IndexedDB `RmwDB`; no project is written to localStorage. Completed edits autosave after a short debounce. A save is acknowledged only after the transaction completes. Concurrent edits of the same local project are rejected rather than silently overwritten. A failed browser save leaves the in-memory project available for `.rmw` configuration export.

**Export configuration** downloads a `.rmw` JSON file with the complete editable project, including hidden and out-of-bounds geometry. It does not generate tiles or advance the published revision. **Export to RMP** offers a `.rmpmap` download or direct transfer to RMP; the ZIP contains only runtime metadata, the manifest, availability bitmap, SVG bundles and an optional thumbnail. It does not contain the editable RMW source.

Open `.rmw` configurations to continue editing. Legacy combined `.rmpmap` files with editable source remain supported; publication-only packages open as a read-only preview. Import creates a separate local record and preserves map ID and published revision. Browser storage is per origin; export a configuration before moving to another origin or clearing site data.

## Validation

```sh
npm run typecheck
npm test
npm run build
npm run examples
npm run validate -- examples/two-tiles.rmw
npm run validate -- examples/two-tiles.rmpmap
npm run benchmark
```

The example includes adjacent tiles, Chinese labels, a crossing road/railway, a building and water with a hole. Editable `.rmw` and runtime `.rmpmap` files, a self-contained HTML preview and a JSON validation report accompany it. See [package specification](docs/map-package.md), [upstream provenance](docs/upstream.md), and [verification results](docs/verification.md).

The RMP integration branch loads the single-level v4 package through its existing map rendering pipeline and keeps imported resources in IndexedDB. The real-map network dataset remains separate from local imported maps.

## Architecture

React/Mantine editor shell and Railmapgen runtime; immutable editing commands with session undo/redo; transactional IndexedDB storage; RBush spatial queries; polygon-clipping boolean operations; Canvas2D tile composition with SVG editing controls. Workers generate SVG tile payloads and build ZIP archives. Preview and export share geometry and RMP semantic styles; only z13 data is stored, regardless of viewport zoom.

GPL-3.0-only. Derived from the Railmapgen application template and RMP semantic map style; see `LICENCE` and `docs/upstream.md`.
