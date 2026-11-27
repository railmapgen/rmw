import { describe, expect, it } from 'vitest';
import { encodeAvailability, encodeBundle, parseAvailability, parseBundle } from './codecs';

const tiles = [
    { x: 6860, y: 3347 },
    { x: 6861, y: 3347 },
];
const svg = (x: number) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" data-z="13" data-x="${x}" data-y="3347"><text class="labels label-area-water" x="20" y="30">示例湖</text></svg>`;

describe('RMP binary compatibility', () => {
    it('writes the documented two-tile RMPT bitmap byte for byte', () => {
        const bytes = encodeAvailability(tiles);
        expect(bytes).toHaveLength(29);
        expect([...bytes.subarray(0, 8)]).toEqual([82, 77, 80, 84, 1, 13, 0, 0]);
        expect(bytes[28]).toBe(3);
        expect(parseAvailability(bytes)).toEqual({
            zoom: 13,
            bounds: { minX: 6860, minY: 3347, maxX: 6861, maxY: 3347 },
            tileCount: 2,
            tiles,
        });
    });
    it('preserves sparse availability and rejects padding/count corruption', () => {
        const sparse = encodeAvailability([
            { x: 6860, y: 3347 },
            { x: 6862, y: 3348 },
        ]);
        expect(parseAvailability(sparse).tiles).toEqual([
            { x: 6860, y: 3347 },
            { x: 6862, y: 3348 },
        ]);
        const padding = sparse.slice();
        padding[28] |= 0x80;
        expect(() => parseAvailability(padding)).toThrow(/padding/);
        const count = sparse.slice();
        new DataView(count.buffer).setUint32(24, 1, true);
        expect(() => parseAvailability(count)).toThrow(/count/);
    });
    it('uses UTF-8 byte lengths and canonical Y/X entries for RMPB1', () => {
        const payloads = tiles.map(tile => ({ tile, svg: svg(tile.x) }));
        const bytes = encodeBundle({ side: 8, x: 857, y: 418 }, [...payloads].reverse());
        const view = new DataView(bytes.buffer);
        expect(view.getUint32(16, true)).toBe(44);
        expect([...bytes.subarray(20, 24)]).toEqual([4, 3, 0, 0]);
        expect(view.getUint32(28, true)).toBe(new TextEncoder().encode(svg(6860)).length);
        expect(view.getUint32(28, true)).toBeGreaterThan(svg(6860).length);
        expect(parseBundle(bytes)).toEqual({ zoom: 13, side: 8, x: 857, y: 418, tiles: payloads });
    });
    it.each(['order', 'offset', 'reserved', 'trailing'])('rejects malformed RMPB %s', corruption => {
        let bytes = encodeBundle(
            { side: 8, x: 857, y: 418 },
            tiles.map(tile => ({ tile, svg: svg(tile.x) }))
        );
        if (corruption === 'order') bytes[32] = 4;
        if (corruption === 'offset') new DataView(bytes.buffer).setUint32(24, 1, true);
        if (corruption === 'reserved') bytes[22] = 1;
        if (corruption === 'trailing') {
            const extended = new Uint8Array(bytes.length + 1);
            extended.set(bytes);
            bytes = extended;
        }
        expect(() => parseBundle(bytes)).toThrow();
    });
});
