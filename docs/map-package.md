# Rail Map World configuration and map package

RMW exports two distinct files: `.rmw` contains the editable project as UTF-8 JSON, while `.rmpmap` is an RMP Map Package v1 publication ZIP without editor source. Data always uses z13 Web Mercator world pixels; the interface shows a virtual canvas anchored at tile `(6860,3347)`, world pixel `(1756160,856832)`.

```text
map-package.json
manifest.json
availability/z13.bin
bundle-index/z13.json
bundles/z13/8/{bundleX}/{bundleY}.rmpb
thumbnail.webp (optional)
```

`map-package.json` retains `format: "rmp-map-package"`, `formatVersion: 1`, the three fixed RMP profiles, the map UUID, positive revision, geographic bounds, and a geographic default view. Legacy combined packages may include this optional extension, plus `project/rmw.json`:

```json
{ "editor": { "app": "rmw", "formatVersion": 1, "project": "project/rmw.json" } }
```

New publications omit `editor` and `project/`; RMW continues to read legacy combined packages. `manifest.json` is version 4 with exactly one `zoomed` level at z13; no overview data or region routing is generated. The RMP local-package adapter consumes this source through the existing tile controller, semantic stylesheet and raster pipeline. The network dataset remains on its v3 manifest.

## Editable source

The `.rmw` JSON (and legacy `project/rmw.json`) has its own `format: "rmw-project"` and `formatVersion: 1`, independent of the IndexedDB database version. It stores project/map UUIDs, published revision, metadata/timestamps, content version, owned tile coordinates, drawing-tool child layers with their visibility/lock/order, complete world-space features, active layer and viewport. Bezier anchors use world coordinates with `in`/`out` tangent offsets relative to their anchor; freeform samples/smoothing, polygon holes, river width, and text are retained. Undo history, transient Solo, drawing drafts, layer miniature previews, raster caches, and IndexedDB identifiers are not exported.

Freeform points may include the optional boolean `linear`; `true` keeps the segment ending at that point straight instead of applying freeform smoothing, preserving parallel-snapped routes when later points are added, without changing editable source version 1.

New Bezier pen anchors default to automatic curves through the clicked positions. Drawing mode places anchors and previews the next curve; after finishing, Select mode exposes only nodes. The properties panel edits node X/Y coordinates. Curvature is calculated from node positions automatically. The optional boolean `anchor.auto` records whether the editor derives smooth cubic tangents (`true`) or uses saved manual handles (`false`). Computed `in`/`out` tangent vectors remain in the source. Older anchors with no `auto` field retain their existing manual vectors until a curved feature is edited; node edits then set all its anchors to automatic smooth mode and recalculate tangents. All-zero manual anchors from Straight mode remain straight. Selecting or opening a source does not migrate its geometry. These fields keep editable source version 1 and the published tile protocol unchanged.

Polygon geometry may include `curve: "bezier"`, which applies cyclic automatic cubic tangents to each boundary ring. Its editable vertices remain in `polygons`; SVG publication retains cubic paths. The optional `curveHandles` array follows the same polygon/ring/vertex nesting and stores complete per-vertex `{ in: { x, y }, out: { x, y } }` offsets relative to that vertex. A missing field derives automatic tangents. Saved handle arrays remain readable for compatibility, including closing edges and holes, but editing a curved polygon removes the overrides and calculates curvature from its vertices. Object translation retains saved relative offsets. This additive field keeps editable source version 1 unchanged. Hit testing, snapping and boolean operations use the actual sampled, nonzero-filled silhouette. Boolean results are ordinary polygons without a second smoothing pass. Straight drawing creates manual anchors with zero-length handles, or ordinary polygon rings.

Non-text features may include `labels: [{ id, position: { x, y }, rotation }]`. All copies display the feature's current `name` with its semantic label class. An absent `labels` field places one automatic label on the geometry; `labels: []` explicitly hides it. Positions use world pixels and rotations use degrees. Moving an object translates its explicit labels too. Published tiles append names above geometry and include labels moved away from their source shape, using the same conservative 4× style envelope. Older sources remain readable without these optional fields; the source version and tile protocol are unchanged.

Building features (`kind: "building"`) may include the optional `populationDensity` field (`"low"`, `"medium"`, or `"high"`). When absent, the editor defaults to `"medium"`. This field is stored in the editable source without changing source version 1 or the published SVG tile protocol.

Automatic handles use centripetal Catmull–Rom parameterization (`alpha = 0.5`) before conversion to cubic Bézier vectors. Tangents depend on the previous and next positions, while incoming and outgoing handle lengths reflect their own adjacent chord lengths. This reduces short-segment overshoot from uneven anchor spacing and keeps updates local to neighboring segments. The standard construction provides tangent continuity at nondegenerate automatic joins; it does not promise continuous curvature or prevent intersections between distant parts of the map. Explicitly manual anchors (`auto: false`) and legacy anchors without `auto` preserve their saved vectors until their curved feature is edited. The local-segment properties of the centripetal construction are described in [Yuksel, Schaefer and Keyser's research](https://www.cemyuksel.com/research/catmullrom_param/); arbitrary manual segments retain the user's geometry.

Node positions are the only curve-editing controls. Drawing, moving, inserting or deleting nodes recalculates automatic curvature; no tangent or segment handles are displayed. Existing saved manual curves retain their geometry until a node edit, while object translation and selection preserve their saved vectors. Each node edit commits as one undoable change.

The editor groups layers by its six drawing tools: `road`, `rail`, `river`, `terrain`, `building` and `text`. Curved `area-water` features belong to `river`; water polygons belong to `terrain`. Each child layer's miniature map is derived from source geometry at runtime. Existing version-1 sources with the original twenty semantic categories or the intermediate `landuse/building/overlay` groups remain readable: the original layout and feature/layer associations are validated before migration. A mixed old layer splits by the destination tool, retaining its old ID for the primary group and using deterministic `{oldId}:{category}` IDs for additional groups. Split layers inherit names, visibility and locks; feature IDs and geometry remain unchanged. Missing groups receive deterministic default layers. Orders share deterministic source-layer ordinals across splits to retain semantic paint order, including water polygons and curves. Publishing follows fixed semantic kind order independently of editor group order. The ZIP format and editable source format version remain unchanged.

`exportProjectConfig(project)` returns a JSON Blob without changing revision or timestamps. `importProjectConfig(blob)` validates the source and upgrades legacy layer layouts; the editor opens a new local copy with a fresh project ID.

`exportPackage(project, thumbnail?)` clones and freezes one snapshot, increments its publication revision and derives runtime files from it. The optional caller-rendered WebP Blob is included through its metadata reference. A failed build does not change the caller's project. The editor merges the returned revision into the still-open project and persists it before handing the package to RMP; edits made during generation are retained. Legacy combined packages still validate source/package identity, revision, metadata and coverage before reopening. A valid publication-only package opens in RMW as a read-only SVG preview; handles and layer structure cannot be reconstructed from published SVG.

## Binary and geometry contracts

- RMPT v1 uses its 28-byte little-endian header and row-major low-bit-first sparse bitmap. The final padding bits are zero and the popcount equals `tileCount`.
- RMPB1 uses its 20-byte header, 12-byte entries sorted by local Y then X, contiguous UTF-8 SVG payloads, and no padding/trailing bytes. RMW exports `side=8`; import also supports sides 1, 2 and 4.
- Every owned tile has one SVG payload, including blank tiles. Geometry outside owned tiles stays in the source but is absent from published coverage. Bounds derive from owned tiles, not geometry.
- SVG roots use the fixed namespace, `viewBox="0 0 256 256"` and exact decimal `data-z/x/y`. Geometry uses tile-local coordinates and only `g/path/text/tspan` plus semantic classes. No styles, script, events, links, images, definitions, filters or foreign content are accepted. Numeric transforms and text positioning, including finite `em` offsets for multiline text, are allowed.
- Roads retain continuous paths and are clipped at the tile root to preserve caps and railway dash phase. All casing paths precede details within a road/rail category. Polygons use nonzero filling with opposite winding for holes. Text layout is shared between tiles, with conservative bounds for RMP's supported 4× style scaling.
- Ordinary hidden child layers are omitted from publication; locked visible layers remain published. Solo works across all six tool groups and is preview-only. All layers and complete geometry remain in source.

ZIP entries use STORE or DEFLATE, UTF-8 JSON/SVG without BOM, unique safe relative paths, no encryption or split archives. The validator checks CRCs, the SVG allowlist, bounds/coverage/index consistency, and limits expanded input to 128 MiB per entry / 512 MiB total. SHA-256 of the complete archive belongs in a consuming RMP project's reference, never inside the package itself.

## Tools and fixture

```sh
npx tsx scripts/generate-example.ts
npx tsx scripts/validate-package.ts public/examples/two-tiles.rmw
npx tsx scripts/validate-package.ts public/examples/two-tiles.rmpmap
```

The example has two adjacent tiles, a Chinese multiline boundary label, a crossing cubic road, a polygon with a hole, and a crossing building. The fixture project lives in `src/package/__fixtures__/example-project.ts` and is shared with the package tests. Generation writes both export formats, a standalone HTML preview and a JSON validation report to `public/examples/` (pass a directory argument to write elsewhere). Validation prints JSON and exits with code 0 for valid packages, 1 for invalid packages, or 2 when no path is provided.

RMP binary formats and semantic rendering conventions originate from [railmapgen/rmp](https://github.com/railmapgen/rmp), licensed GPL-3.0-only.
