export const TILE_SIZE = 256;
export const DATA_ZOOM = 13;
export const ORIGIN_TILE = { x: 6860, y: 3347 };
export const WORLD_ORIGIN = { x: 1756160, y: 856832 };
/** Editor land blocks group 3 × 3 z13 tiles; published tile coordinates stay unchanged. */
export const BLOCK_TILE_SIDE = 3;
export const BLOCK_SIZE = TILE_SIZE * BLOCK_TILE_SIDE;
export const BLOCK_ORIGIN_TILE = { x: ORIGIN_TILE.x - 1, y: ORIGIN_TILE.y - 1 };
export interface Point {
    x: number;
    y: number;
}
export interface FreeformPoint extends Point {
    /** Keep the segment ending at this point straight, without freeform smoothing. */
    linear?: boolean;
}
export interface Tile {
    x: number;
    y: number;
}
export interface Anchor extends Point {
    id: string;
    /** New pen points are automatic; absent on older manually-authored anchors. */
    auto?: boolean;
    in: Point;
    out: Point;
    mode: 'smooth' | 'corner';
}
export interface CurveHandles {
    /** Tangent offsets relative to this vertex, so translation needs no handle rewrite. */
    in: Point;
    out: Point;
}
export type MultiPolygon = number[][][][];
export type Geometry =
    | { type: 'bezier'; anchors: Anchor[] }
    | { type: 'freeform'; points: FreeformPoint[]; smoothing: number }
    | {
          type: 'polygon';
          polygons: MultiPolygon;
          curve?: 'bezier';
          /** Complete optional overrides aligned with polygons, rings and raw vertices. */
          curveHandles?: CurveHandles[][][];
      }
    | { type: 'text'; position: Point; text: string; rotation: number };
export const AREA_KINDS = [
    'landuse-residential',
    'landuse-commercial',
    'landuse-industrial',
    'landuse-education',
    'landuse-healthcare',
    'area-farmland',
    'area-forest',
    'area-grass',
    'area-park',
    'area-cemetery',
    'area-water',
] as const;
export const LINE_KINDS = [
    'road-path',
    'road-local',
    'road-collector',
    'road-arterial',
    'road-motorway',
    'rail-metro',
    'rail-national',
] as const;
export const LABEL_KINDS = [
    'place-major',
    'place-medium',
    'place-minor',
    'road-motorway',
    'road-arterial',
    'road-collector',
    'building',
    'area-water',
    'area-park',
    'area-grass',
    'area-forest',
    'area-farmland',
    'area-cemetery',
    'area-residential',
    'area-commercial',
    'area-industrial',
    'area-education',
    'area-healthcare',
    'transport-airport',
    'transport-rail',
    'transport-metro',
    'transport-platform',
    'transport-entrance',
] as const;
export type AreaKind = (typeof AREA_KINDS)[number];
export type LineKind = (typeof LINE_KINDS)[number];
export type LabelKind = (typeof LABEL_KINDS)[number];
export type FeatureKind = AreaKind | LineKind | 'building' | 'road-area' | `label-${LabelKind}`;
export const POPULATION_DENSITIES = ['low', 'medium', 'high'] as const;
export type PopulationDensity = (typeof POPULATION_DENSITIES)[number];
export const DEFAULT_POPULATION_DENSITY: PopulationDensity = 'medium';
/** Editor groups follow the six drawing tools; semantic paint order remains separate. */
export const CATEGORIES = ['road', 'rail', 'river', 'terrain', 'building', 'text'] as const;
export const LAYER_CATEGORIES = CATEGORIES;
export type CategoryId = (typeof LAYER_CATEGORIES)[number];
export const DEFAULT_LAYER_NAME = 'default';
/** Publishing order is independent of the six editor groups. */
export const SEMANTIC_CATEGORIES = [...AREA_KINDS, 'building', 'road-area', ...LINE_KINDS, 'labels'] as const;
export const legacyCategoryOf = (kind: FeatureKind) => (kind.startsWith('label-') ? 'labels' : kind);
export interface Layer {
    id: string;
    category: CategoryId;
    name: string;
    visible: boolean;
    locked: boolean;
    order: number;
}
export interface FeatureLabel {
    id: string;
    position: Point;
    rotation: number;
}
export interface Feature {
    id: string;
    name: string;
    kind: FeatureKind;
    layerId: string;
    geometry: Geometry;
    riverWidth?: number;
    /** Buildings without a saved density use DEFAULT_POPULATION_DENSITY. */
    populationDensity?: PopulationDensity;
    /** Absent means one automatic name label; an empty list hides all name labels. */
    labels?: FeatureLabel[];
}
export interface View {
    x: number;
    y: number;
    scale: number;
}
export interface Project {
    format: 'rmw-project';
    formatVersion: 1;
    projectId: string;
    mapId: string;
    revision: number;
    name: string;
    description: string;
    author: string;
    createdAt: number;
    updatedAt: number;
    contentVersion: number;
    tiles: Tile[];
    layers: Layer[];
    features: Feature[];
    view: View;
    activeLayerId: string;
}
export type Tool = 'select' | 'pan' | 'road' | 'rail' | 'river' | 'terrain' | 'building' | 'text';
export type CurveMode = 'straight' | 'bezier' | 'freeform';
export const uid = () => crypto.randomUUID();
export const categoryOf = (kind: FeatureKind, geometry?: Geometry): CategoryId =>
    kind === 'building'
        ? 'building'
        : kind.startsWith('label-')
          ? 'text'
          : kind.startsWith('rail-')
            ? 'rail'
            : (LINE_KINDS as readonly string[]).includes(kind)
              ? 'road'
              : kind === 'area-water' && geometry && geometry.type !== 'polygon'
                ? 'river'
                : 'terrain';
export const tileKey = (tile: Tile) => `${tile.x}/${tile.y}`;
/** Block coordinates are relative to the initial block, whose middle tile is ORIGIN_TILE. */
export const blockForTile = (tile: Tile): Tile => ({
    x: Math.floor((tile.x - BLOCK_ORIGIN_TILE.x) / BLOCK_TILE_SIDE),
    y: Math.floor((tile.y - BLOCK_ORIGIN_TILE.y) / BLOCK_TILE_SIDE),
});
export const blockOrigin = (block: Tile): Tile => ({
    x: BLOCK_ORIGIN_TILE.x + block.x * BLOCK_TILE_SIDE,
    y: BLOCK_ORIGIN_TILE.y + block.y * BLOCK_TILE_SIDE,
});
export function blockTiles(block: Tile): Tile[] {
    const origin = blockOrigin(block);
    return Array.from({ length: BLOCK_TILE_SIDE * BLOCK_TILE_SIDE }, (_, index) => ({
        x: origin.x + (index % BLOCK_TILE_SIDE),
        y: origin.y + Math.floor(index / BLOCK_TILE_SIDE),
    }));
}
/** Only full blocks may be added; legacy edge tiles remain readable without enlarging coverage. */
export function validBlock(block: Tile): boolean {
    if (!Number.isSafeInteger(block.x) || !Number.isSafeInteger(block.y)) return false;
    const origin = blockOrigin(block),
        edge = 2 ** DATA_ZOOM;
    return origin.x >= 0 && origin.y >= 0 && origin.x + BLOCK_TILE_SIDE <= edge && origin.y + BLOCK_TILE_SIDE <= edge;
}
/** Partially owned legacy blocks count once, with their exact tile coverage preserved. */
export function ownedBlocks(tiles: Tile[]): Tile[] {
    const blocks = new Map<string, Tile>();
    for (const tile of tiles) {
        const block = blockForTile(tile);
        blocks.set(tileKey(block), block);
    }
    return [...blocks.values()];
}
export const blockCount = (tiles: Tile[]) => ownedBlocks(tiles).length;
export function createProject(name = 'Untitled World'): Project {
    const layers = LAYER_CATEGORIES.map(category => ({
        id: uid(),
        category,
        name: DEFAULT_LAYER_NAME,
        visible: true,
        locked: false,
        order: 0,
    }));
    return {
        format: 'rmw-project',
        formatVersion: 1,
        projectId: uid(),
        mapId: uid(),
        revision: 0,
        name,
        description: '',
        author: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        contentVersion: 0,
        tiles: blockTiles({ x: 0, y: 0 }),
        layers,
        features: [],
        view: { x: WORLD_ORIGIN.x + 128, y: WORLD_ORIGIN.y + 128, scale: 2 / BLOCK_TILE_SIDE },
        activeLayerId: layers.find(l => l.category === 'road')!.id,
    };
}
export const isOwned = (p: Point, tiles: Tile[]) =>
    tiles.some(t => t.x === Math.floor(p.x / 256) && t.y === Math.floor(p.y / 256));
export function featureVisible(feature: Feature, project: Project, solo?: string | null) {
    const layer = project.layers.find(l => l.id === feature.layerId);
    return !!layer?.visible && (!solo || feature.layerId === solo);
}
export function sortedFeatures(project: Project, solo?: string | null) {
    const layers = new Map(project.layers.map(l => [l.id, l]));
    return project.features
        .filter(f => featureVisible(f, project, solo))
        .sort(
            (a, b) =>
                (SEMANTIC_CATEGORIES as readonly string[]).indexOf(legacyCategoryOf(a.kind)) -
                    (SEMANTIC_CATEGORIES as readonly string[]).indexOf(legacyCategoryOf(b.kind)) ||
                (layers.get(a.layerId)?.order ?? 0) - (layers.get(b.layerId)?.order ?? 0)
        );
}
