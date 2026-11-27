import { describe, expect, it } from 'vitest';
import { blockGridPath } from './map-grid';
import { BLOCK_SIZE, BLOCK_ORIGIN_TILE, TILE_SIZE, blockTiles, type Point, type Tile } from './model';

type Segment = { x: number; y: number; axis: string; length: number };
const offset = { x: BLOCK_ORIGIN_TILE.x * TILE_SIZE, y: BLOCK_ORIGIN_TILE.y * TILE_SIZE };
function segments(tiles: Tile[], origin: Point = offset): Segment[] {
    return [...blockGridPath(tiles, origin).matchAll(/M(-?[\d.]+) (-?[\d.]+)([hv])([\d.]+)/g)].map(match => ({
        x: Number(match[1]),
        y: Number(match[2]),
        axis: match[3],
        length: Number(match[4]),
    }));
}

describe('editor block grid', () => {
    it('draws a complete block as one square without internal tile seams', () => {
        const edges = segments(blockTiles({ x: 0, y: 0 }));
        expect(edges).toHaveLength(12);
        expect(edges.every(edge => edge.length === TILE_SIZE)).toBe(true);
        expect(edges.filter(edge => edge.axis === 'v').map(edge => edge.x)).toEqual([0, 768, 0, 768, 0, 768]);
        expect(edges.filter(edge => edge.axis === 'h').map(edge => edge.y)).toEqual([0, 0, 0, 768, 768, 768]);
        expect(edges.reduce((length, edge) => length + edge.length, 0)).toBe(4 * BLOCK_SIZE);
    });

    it('shows the shared border between adjacent blocks exactly once', () => {
        const tiles = [...blockTiles({ x: 0, y: 0 }), ...blockTiles({ x: 1, y: 0 })];
        const edges = segments(tiles);
        expect(edges).toHaveLength(21);
        expect(new Set(edges.map(edge => JSON.stringify(edge))).size).toBe(edges.length);
        expect(edges.filter(edge => edge.axis === 'v' && edge.x === BLOCK_SIZE)).toEqual([
            { x: 768, y: 0, axis: 'v', length: 256 },
            { x: 768, y: 256, axis: 'v', length: 256 },
            { x: 768, y: 512, axis: 'v', length: 256 },
        ]);
        expect(edges.filter(edge => edge.axis === 'v').every(edge => [0, 768, 1536].includes(edge.x))).toBe(true);
        expect(edges.filter(edge => edge.axis === 'h').every(edge => [0, 768].includes(edge.y))).toBe(true);
    });

    it('preserves the perimeter of a partially owned legacy block', () => {
        const tiles = blockTiles({ x: 0, y: 0 }).filter((_, index) => [0, 1, 3].includes(index));
        expect(segments(tiles)).toEqual([
            { x: 0, y: 0, axis: 'v', length: 256 },
            { x: 0, y: 0, axis: 'h', length: 256 },
            { x: 256, y: 0, axis: 'h', length: 256 },
            { x: 512, y: 0, axis: 'v', length: 256 },
            { x: 256, y: 256, axis: 'h', length: 256 },
            { x: 0, y: 256, axis: 'v', length: 256 },
            { x: 256, y: 256, axis: 'v', length: 256 },
            { x: 0, y: 512, axis: 'h', length: 256 },
        ]);
    });

    it('keeps holes visible while hiding the other internal tile boundaries', () => {
        const tiles = blockTiles({ x: 0, y: 0 }).filter((_, index) => index !== 4);
        const edges = segments(tiles);
        expect(edges).toHaveLength(16);
        expect(edges.filter(edge => edge.x > 0 && edge.x < 768 && edge.y > 0 && edge.y < 768)).toEqual([
            { x: 256, y: 256, axis: 'h', length: 256 },
            { x: 256, y: 256, axis: 'v', length: 256 },
            { x: 512, y: 256, axis: 'v', length: 256 },
            { x: 256, y: 512, axis: 'h', length: 256 },
        ]);
    });

    it('applies viewport offsets and handles empty coverage', () => {
        const tile = blockTiles({ x: 0, y: 0 })[4];
        expect(segments([tile], { x: offset.x + 256.5, y: offset.y + 300.25 })).toEqual([
            { x: -0.5, y: -44.25, axis: 'v', length: 256 },
            { x: -0.5, y: -44.25, axis: 'h', length: 256 },
            { x: 255.5, y: -44.25, axis: 'v', length: 256 },
            { x: -0.5, y: 211.75, axis: 'h', length: 256 },
        ]);
        expect(blockGridPath([], offset)).toBe('');
    });
});
