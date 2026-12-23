import { describe, expect, it } from 'vitest';
import { blocksDimensionsKm, formatDimensionsKm, mapScale, metersPerWorldUnit } from './map-scale';
import { DATA_ZOOM, TILE_SIZE, type View } from './model';

const worldSize = TILE_SIZE * 2 ** DATA_ZOOM;
const equator: View = { x: 0, y: worldSize / 2, scale: 1 };
const worldY = (latitude: number) => {
    const radians = (latitude * Math.PI) / 180;
    return (worldSize * (1 - Math.asinh(Math.tan(radians)) / Math.PI)) / 2;
};

describe('map scale ground distances', () => {
    it('uses the z13 equatorial resolution and follows latitude ground scale', () => {
        expect(metersPerWorldUnit(equator.y)).toBeCloseTo(19.109257071294063, 10);
        expect(metersPerWorldUnit(worldY(60))).toBeCloseTo(metersPerWorldUnit(equator.y) / 2, 10);
        expect(metersPerWorldUnit(worldY(-60))).toBeCloseTo(metersPerWorldUnit(worldY(60)), 10);
        expect(metersPerWorldUnit(worldY(45))).toBeCloseTo(metersPerWorldUnit(equator.y) * Math.SQRT1_2, 10);
    });

    it('clamps panning beyond Web Mercator bounds to the nearest supported latitude', () => {
        expect(metersPerWorldUnit(-worldSize)).toBe(metersPerWorldUnit(0));
        expect(metersPerWorldUnit(worldSize * 2)).toBe(metersPerWorldUnit(worldSize));
        expect(metersPerWorldUnit(0)).toBeCloseTo(metersPerWorldUnit(worldSize), 10);
        expect(metersPerWorldUnit(0)).toBeGreaterThan(0);
    });

    it('changes distances consistently with zoom and ground latitude', () => {
        const standard = mapScale(equator);
        const zoomed = mapScale({ ...equator, scale: 2 });
        const north = mapScale({ ...equator, y: worldY(60) });
        expect(standard.meters).toBe(2000);
        expect(zoomed.meters).toBe(1000);
        expect(north.meters).toBe(1000);
        expect(zoomed.pixels).toBeCloseTo(standard.pixels, 10);
        expect(north.pixels).toBeCloseTo(standard.pixels, 10);
        expect(mapScale({ ...equator, x: 123456 })).toEqual(standard);
    });

    it.each([
        [10, 10],
        [19, 10],
        [20, 20],
        [49, 20],
        [50, 50],
        [99, 50],
        [100, 100],
    ])('selects %s metres of available distance as a %s-metre ruler', (maximum, expected) => {
        const width = maximum / metersPerWorldUnit(equator.y);
        const scale = mapScale(equator, width);
        expect(scale.meters).toBe(expected);
        expect(scale.pixels).toBeLessThanOrEqual(width + 1e-10);
    });

    it('returns readable finite ruler lengths throughout supported editor zooms and screen widths', () => {
        for (const latitude of [-85, -60, 0, 30, 60, 85])
            for (const zoom of [0.04, 0.1, 2 / 3, 1, 2, 8, 32])
                for (const width of [24, 64, 96, 128, 256]) {
                    const view = { ...equator, y: worldY(latitude), scale: zoom };
                    const scale = mapScale(view, width);
                    expect(Number.isFinite(scale.meters)).toBe(true);
                    expect(scale.meters).toBeGreaterThan(0);
                    expect(scale.pixels).toBeGreaterThanOrEqual(width * 0.4 - 1e-10);
                    expect(scale.pixels).toBeLessThanOrEqual(width + 1e-10);
                    expect((scale.pixels * metersPerWorldUnit(view.y)) / zoom).toBeCloseTo(scale.meters, 8);
                    const leading = scale.meters / 10 ** Math.floor(Math.log10(scale.meters));
                    expect([1, 2, 5].some(value => Math.abs(leading - value) < 1e-10)).toBe(true);
                }
    });

    it('computes and formats outer bounding real-world dimensions for land blocks', () => {
        expect(blocksDimensionsKm([])).toEqual({ widthKm: 0, heightKm: 0 });
        expect(formatDimensionsKm([])).toBe('');

        const single = blocksDimensionsKm([{ x: 0, y: 0 }]);
        expect(single.widthKm).toBeCloseTo(12.6, 1);
        expect(single.heightKm).toBeCloseTo(12.6, 1);
        expect(formatDimensionsKm([{ x: 0, y: 0 }])).toBe(
            `${single.widthKm.toFixed(1)} × ${single.heightKm.toFixed(1)} km`
        );

        const twoByOne = blocksDimensionsKm([
            { x: 0, y: 0 },
            { x: 1, y: 0 },
        ]);
        expect(twoByOne.widthKm).toBeCloseTo(twoByOne.heightKm * 2, 6);
    });
});
