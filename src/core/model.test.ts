import { describe, expect, it } from 'vitest';
import {
    CATEGORIES,
    DEFAULT_LAYER_NAME,
    LAYER_CATEGORIES,
    BLOCK_ORIGIN_TILE,
    BLOCK_SIZE,
    ORIGIN_TILE,
    TILE_SIZE,
    WORLD_ORIGIN,
    blockCount,
    blockForTile,
    blockOrigin,
    blockTiles,
    categoryOf,
    createProject,
    isOwned,
    ownedBlocks,
    sortedFeatures,
    validBlock,
    type Feature,
    type Layer,
    type Project,
} from './model';
import { upgradeProjectLayers } from './project-upgrade';

describe('editor land blocks', () => {
    it('starts with one full 3 × 3 block centered on the original tile', () => {
        const project = createProject();
        expect(BLOCK_SIZE).toBe(768);
        expect(TILE_SIZE).toBe(256);
        expect(project.tiles).toEqual(blockTiles({ x: 0, y: 0 }));
        expect(project.tiles).toHaveLength(9);
        expect(project.tiles[4]).toEqual(ORIGIN_TILE);
        expect(ownedBlocks(project.tiles)).toEqual([{ x: 0, y: 0 }]);
        expect(project.view).toEqual({ x: WORLD_ORIGIN.x + 128, y: WORLD_ORIGIN.y + 128, scale: 2 / 3 });
        expect(isOwned({ x: BLOCK_ORIGIN_TILE.x * 256, y: BLOCK_ORIGIN_TILE.y * 256 }, project.tiles)).toBe(true);
        expect(isOwned({ x: (BLOCK_ORIGIN_TILE.x - 1) * 256, y: BLOCK_ORIGIN_TILE.y * 256 }, project.tiles)).toBe(
            false
        );
    });
    it('groups neighboring blocks without overlaps or gaps, including negative block coordinates', () => {
        for (const block of [
            { x: -1, y: -1 },
            { x: 0, y: 0 },
            { x: 1, y: 1 },
        ]) {
            const tiles = blockTiles(block);
            expect(tiles).toHaveLength(9);
            expect(tiles[0]).toEqual(blockOrigin(block));
            expect(tiles.map(blockForTile)).toEqual(Array.from({ length: 9 }, () => block));
        }
        const initial = blockTiles({ x: 0, y: 0 }),
            left = blockTiles({ x: -1, y: 0 });
        expect(new Set([...initial, ...left].map(tile => `${tile.x}/${tile.y}`)).size).toBe(18);
        expect(Math.max(...left.map(tile => tile.x)) + 1).toBe(Math.min(...initial.map(tile => tile.x)));
    });
    it('counts partial legacy coverage without filling missing tiles or moving geometry', () => {
        const tiles = [
                ORIGIN_TILE,
                { x: ORIGIN_TILE.x + 1, y: ORIGIN_TILE.y },
                { x: ORIGIN_TILE.x + 2, y: ORIGIN_TILE.y },
            ],
            before = structuredClone(tiles);
        expect(ownedBlocks(tiles)).toEqual([
            { x: 0, y: 0 },
            { x: 1, y: 0 },
        ]);
        expect(blockCount(tiles)).toBe(2);
        expect(tiles).toEqual(before);
    });
    it('rejects new blocks that would extend beyond z13 coverage', () => {
        expect(validBlock({ x: 0, y: 0 })).toBe(true);
        expect(validBlock(blockForTile({ x: 0, y: 0 }))).toBe(false);
        expect(validBlock(blockForTile({ x: 8191, y: 8191 }))).toBe(false);
        expect(validBlock({ x: 0.5, y: 0 })).toBe(false);
        expect(validBlock({ x: Infinity, y: 0 })).toBe(false);
    });
});

const polygon = {
    type: 'polygon' as const,
    polygons: [
        [
            [
                [0, 0],
                [10, 0],
                [10, 10],
                [0, 10],
            ],
        ],
    ],
};
const line = {
    type: 'freeform' as const,
    points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
    ],
    smoothing: 0.65,
};
const text = { type: 'text' as const, position: { x: 0, y: 0 }, text: 'City', rotation: 0 };
function source(categories: string[]): Project {
    const project = createProject('Legacy world');
    project.layers = categories.map((category, i) => ({
        id: `old-${i}`,
        category,
        name: `Layer ${i}`,
        visible: true,
        locked: false,
        order: i,
    })) as Layer[];
    project.activeLayerId = 'old-0';
    project.contentVersion = 12;
    project.revision = 3;
    return project;
}

describe('tool groups and compatible layer migration', () => {
    it('creates all six drawing-tool groups and distinguishes river curves from terrain water polygons', () => {
        const project = createProject();
        expect(CATEGORIES).toEqual(['road', 'rail', 'river', 'terrain', 'building', 'text']);
        expect(project.layers.map(layer => layer.category)).toEqual([...LAYER_CATEGORIES]);
        expect(project.layers.every(layer => layer.name === DEFAULT_LAYER_NAME)).toBe(true);
        expect(categoryOf('area-water', polygon)).toBe('terrain');
        expect(categoryOf('area-water', line)).toBe('river');
        expect(categoryOf('road-area', polygon)).toBe('terrain');
        expect(categoryOf('building', polygon)).toBe('building');
        expect(categoryOf('road-local', line)).toBe('road');
        expect(categoryOf('rail-national', line)).toBe('rail');
        expect(categoryOf('label-place-major', text)).toBe('text');
    });
    it('leaves complete modern documents identical on repeated reads', () => {
        const project = createProject();
        expect(upgradeProjectLayers(project)).toBe(project);
    });
    it('splits legacy water by geometry while preserving source identity, paint order and unchanged feature objects', () => {
        const project = source(['area-water', 'area-water']);
        project.layers[0].order = 1;
        project.layers[1].order = 7;
        project.layers[0].name = 'Mixed lake and river';
        project.layers[0].locked = true;
        project.features = [
            { id: 'lake', kind: 'area-water', name: 'Lake', layerId: 'old-0', geometry: polygon },
            { id: 'river-a', kind: 'area-water', name: 'River A', layerId: 'old-0', geometry: line, riverWidth: 8 },
            { id: 'river-b', kind: 'area-water', name: 'River B', layerId: 'old-1', geometry: line, riverWidth: 8 },
        ];
        const before = structuredClone(project),
            paint = sortedFeatures(project).map(feature => feature.id);
        const upgraded = upgradeProjectLayers(project);
        expect(project).toEqual(before);
        expect(upgraded.layers.find(layer => layer.id === 'old-0')).toMatchObject({
            category: 'terrain',
            name: 'Mixed lake and river',
            locked: true,
        });
        expect(upgraded.layers.find(layer => layer.id === 'old-0:river')).toMatchObject({
            category: 'river',
            name: 'Mixed lake and river',
            locked: true,
        });
        expect(upgraded.layers.find(layer => layer.id === 'old-1')?.category).toBe('river');
        expect(upgraded.features.map(feature => feature.id)).toEqual(project.features.map(feature => feature.id));
        expect(upgraded.features[0]).toBe(project.features[0]);
        expect(upgraded.features[1]).not.toBe(project.features[1]);
        expect(upgraded.features[1].geometry).toBe(project.features[1].geometry);
        expect(upgraded.features[1].layerId).toBe('old-0:river');
        expect(sortedFeatures(upgraded).map(feature => feature.id)).toEqual(paint);
        expect(upgraded).toMatchObject({
            projectId: project.projectId,
            mapId: project.mapId,
            contentVersion: 12,
            revision: 3,
            activeLayerId: 'old-0',
        });
        expect(new Set(upgraded.layers.map(layer => layer.category))).toEqual(new Set(CATEGORIES));
        expect(upgraded.layers.find(layer => layer.category === 'text')).toMatchObject({
            id: `${project.projectId}:layer:text`,
            name: DEFAULT_LAYER_NAME,
        });
        expect(upgradeProjectLayers(upgraded)).toBe(upgraded);
    });
    it('splits intermediate overlays into road/rail/text and inherits names, visibility and locks', () => {
        const project = source(['landuse', 'building', 'overlay']);
        project.layers[2].visible = false;
        project.layers[2].locked = true;
        project.layers[2].name = 'Transport annotations';
        project.features = [
            { id: 'road', name: '', kind: 'road-local', geometry: line, layerId: 'old-2' },
            { id: 'rail', name: '', kind: 'rail-national', geometry: line, layerId: 'old-2' },
            { id: 'label', name: '', kind: 'label-place-major', geometry: text, layerId: 'old-2' },
        ];
        const upgraded = upgradeProjectLayers(project);
        expect(upgraded.features.map(feature => feature.layerId)).toEqual(['old-2', 'old-2:rail', 'old-2:text']);
        for (const id of ['old-2', 'old-2:rail', 'old-2:text'])
            expect(upgraded.layers.find(layer => layer.id === id)).toMatchObject({
                name: 'Transport annotations',
                visible: false,
                locked: true,
            });
        expect(upgraded.features.map(feature => feature.geometry)).toEqual(
            project.features.map(feature => feature.geometry)
        );
        expect(new Set(upgraded.layers.map(layer => layer.category))).toEqual(new Set(CATEGORIES));
    });
    it('retains deterministic same-kind sublayer stacking and rejects unknown categories or generated-ID collisions', () => {
        const project = source(['area-water', 'area-water']);
        project.layers[0].order = project.layers[1].order = 1;
        const upgraded = upgradeProjectLayers(project);
        expect(upgraded.layers[0].order).toBeLessThan(upgraded.layers[1].order);
        (project.layers[0] as unknown as { category: string }).category = 'unrecognized';
        expect(() => upgradeProjectLayers(project)).toThrow('Unknown layer category');
        const collision = source(['overlay', 'building']);
        collision.layers[1].id = 'old-0:rail';
        collision.features = [
            { id: 'road', name: '', kind: 'road-local', geometry: line, layerId: 'old-0' },
            { id: 'rail', name: '', kind: 'rail-national', geometry: line, layerId: 'old-0' },
        ];
        expect(() => upgradeProjectLayers(collision)).toThrow('Layer ID collision');
    });
    it('applies Solo uniformly to all drawing-tool sublayers', () => {
        const project = createProject();
        const layer = (category: string) => project.layers.find(layer => layer.category === category)!.id;
        project.features = [
            { id: 'park', name: '', kind: 'area-park', layerId: layer('terrain'), geometry: polygon },
            { id: 'road', name: '', kind: 'road-local', layerId: layer('road'), geometry: line },
            { id: 'rail', name: '', kind: 'rail-metro', layerId: layer('rail'), geometry: line },
            { id: 'label', name: '', kind: 'label-place-major', layerId: layer('text'), geometry: text },
        ] as Feature[];
        expect(sortedFeatures(project, layer('road')).map(feature => feature.id)).toEqual(['road']);
        expect(sortedFeatures(project, layer('text')).map(feature => feature.id)).toEqual(['label']);
    });
});
