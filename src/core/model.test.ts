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
} from './model';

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

describe('tool groups and Solo filtering', () => {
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
