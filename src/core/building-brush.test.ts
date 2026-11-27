import { describe, expect, it } from 'vitest';
import polygonClipping, { type MultiPolygon as ClippingMultiPolygon } from 'polygon-clipping';
import { BUILDING_DIMENSIONS, paintBuildings, type BrushSize, type BuildingBrushOptions } from './building-brush';
import { polygonGeometry } from './geometry';
import { WORLD_ORIGIN, type Feature, type MultiPolygon } from './model';

const clip = (polygons: MultiPolygon) => polygons as ClippingMultiPolygon;
const polygon = (id: string, ring: number[][], kind: Feature['kind'] = 'landuse-residential'): Feature => ({
    id,
    name: '',
    kind,
    layerId: 'terrain',
    geometry: { type: 'polygon', polygons: [[ring]] },
});
const options = (overrides: Partial<BuildingBrushOptions> = {}): BuildingBrushOptions => ({
    point: { x: 128, y: 128 },
    features: [],
    tiles: [{ x: 0, y: 0 }],
    layerId: 'buildings',
    buildingSize: 'small',
    brushSize: 'small',
    ...overrides,
});
const shape = (feature: Feature) => {
    if (feature.geometry.type !== 'polygon') throw new Error('Expected building polygon');
    return polygonGeometry(feature.geometry);
};
const assertInside = (features: Feature[], container: MultiPolygon) => {
    for (const feature of features)
        expect(polygonClipping.difference(clip(shape(feature)), clip(container))).toEqual([]);
};

describe('adaptive building brush', () => {
    it('fills a dense grid of complete, separated rectangles and deduplicates repeated dabs', () => {
        const buildings = paintBuildings(options());
        expect(buildings.length).toBeGreaterThan(15);
        expect(buildings.every(feature => feature.kind === 'building' && feature.layerId === 'buildings')).toBe(true);
        for (let i = 0; i < buildings.length; i++)
            for (const other of buildings.slice(i + 1))
                expect(polygonClipping.intersection(clip(shape(buildings[i])), clip(shape(other)))).toEqual([]);
        expect(paintBuildings(options({ features: buildings }))).toEqual([]);
    });

    it('uses independent building and brush sizes', () => {
        const small = paintBuildings(options());
        const largeRoofs = paintBuildings(options({ buildingSize: 'large' }));
        const wideBrush = paintBuildings(options({ brushSize: 'large' }));
        expect(largeRoofs.length).toBeLessThan(small.length);
        expect(wideBrush.length).toBeGreaterThan(small.length);
        const g = largeRoofs[0].geometry;
        if (g.type !== 'polygon') throw new Error('Expected polygon');
        expect(
            Math.hypot(g.polygons[0][0][1][0] - g.polygons[0][0][0][0], g.polygons[0][0][1][1] - g.polygons[0][0][0][1])
        ).toBeCloseTo(10);
    });

    it.each([
        ['small', undefined],
        ['medium', undefined],
        ['large', undefined],
        ['small', 'bezier'],
        ['medium', 'bezier'],
        ['large', 'bezier'],
    ] as const)('increases density without resizing %s buildings with %s boundaries', (buildingSize, curve) => {
        const buildingsByDensity = (['low', 'medium', 'high'] as const).map(density =>
            paintBuildings(options({ buildingSize, brushSize: 'large', density, curve }))
        );
        expect(buildingsByDensity[0].length).toBeLessThan(buildingsByDensity[1].length);
        expect(buildingsByDensity[1].length).toBeLessThan(buildingsByDensity[2].length);
        const { width, height } = BUILDING_DIMENSIONS[buildingSize as BrushSize];
        for (const buildings of buildingsByDensity)
            for (const feature of buildings) {
                if (feature.geometry.type !== 'polygon') throw new Error('Expected polygon');
                const [a, b, c] = feature.geometry.polygons[0][0];
                expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(width);
                expect(Math.hypot(c[0] - b[0], c[1] - b[1])).toBeCloseTo(height);
            }
    });

    it('defaults to medium density and preserves the original straight grid spacing', () => {
        const implicit = paintBuildings(options());
        const explicit = paintBuildings(options({ density: 'medium' }));
        expect(implicit.map(feature => feature.geometry)).toEqual(explicit.map(feature => feature.geometry));
        const anchors = implicit.map(feature => {
            if (feature.geometry.type !== 'polygon') throw new Error('Expected polygon');
            return feature.geometry.polygons[0][0][0];
        });
        const x = [...new Set(anchors.map(p => p[0]))].sort((a, b) => a - b);
        const y = [...new Set(anchors.map(p => p[1]))].sort((a, b) => a - b);
        expect(x[1] - x[0]).toBeCloseTo(4.2);
        expect(y[1] - y[0]).toBeCloseTo(5.2);
    });

    it('sets each building population density independently of brush spacing', () => {
        const medium = paintBuildings(options({ density: 'low' }));
        const high = paintBuildings(options({ density: 'low', populationDensity: 'high' }));
        expect(new Set(medium.map(feature => feature.populationDensity))).toEqual(new Set(['medium']));
        expect(new Set(high.map(feature => feature.populationDensity))).toEqual(new Set(['high']));
        expect(high.map(feature => feature.geometry)).toEqual(medium.map(feature => feature.geometry));
    });

    it('keeps high-density curved roofs separate, inside the parcel, and repeatable', () => {
        const parcel = polygon('parcel', [
            [105, 105],
            [146, 105],
            [146, 146],
            [105, 146],
        ]);
        if (parcel.geometry.type !== 'polygon') throw new Error('Expected polygon');
        parcel.geometry.polygons[0].push([
            [120, 120],
            [120, 126],
            [126, 126],
            [126, 120],
        ]);
        const settings = options({ features: [parcel], brushSize: 'medium', density: 'high', curve: 'bezier' });
        const buildings = paintBuildings(settings);
        expect(buildings.length).toBeGreaterThan(40);
        assertInside(buildings, shape(parcel));
        for (let i = 0; i < buildings.length; i++)
            for (const other of buildings.slice(i + 1))
                expect(polygonClipping.intersection(clip(shape(buildings[i])), clip(shape(other)))).toEqual([]);
        expect(paintBuildings({ ...settings, features: [parcel, ...buildings] })).toEqual([]);
    });

    it('aligns rows with a rotated parcel and keeps every full roof inside it', () => {
        const angle = Math.PI / 6,
            c = Math.cos(angle),
            s = Math.sin(angle);
        const p = (x: number, y: number) => [128 + x * c - y * s, 128 + x * s + y * c];
        const parcel = polygon('parcel', [p(-17, -15), p(17, -15), p(17, 15), p(-17, 15)]);
        const buildings = paintBuildings(options({ features: [parcel], brushSize: 'large' }));
        expect(buildings.length).toBeGreaterThan(15);
        assertInside(buildings, shape(parcel));
        const ring = shape(buildings[0])[0][0];
        expect(Math.atan2(ring[1][1] - ring[0][1], ring[1][0] - ring[0][0])).toBeCloseTo(angle);
    });

    it('respects concave parcel edges and holes instead of clipping partial roofs', () => {
        const parcel = polygon('parcel', [
            [100, 100],
            [150, 100],
            [150, 115],
            [125, 115],
            [125, 150],
            [100, 150],
        ]);
        if (parcel.geometry.type !== 'polygon') throw new Error('Expected polygon');
        parcel.geometry.polygons[0].push([
            [108, 108],
            [108, 116],
            [116, 116],
            [116, 108],
        ]);
        const buildings = paintBuildings(
            options({ point: { x: 120, y: 110 }, features: [parcel], brushSize: 'large' })
        );
        expect(buildings.length).toBeGreaterThan(10);
        assertInside(buildings, shape(parcel));
    });

    it('interpolates a dragged stroke so that roofs occur throughout its length', () => {
        const buildings = paintBuildings(options({ previous: { x: 30, y: 128 }, point: { x: 190, y: 128 } }));
        for (const x of [40, 80, 120, 160, 185])
            expect(buildings.some(feature => Math.abs(shape(feature)[0][0][0][0] - x) < 10)).toBe(true);
        expect(buildings.length).toBeLessThanOrEqual(384);
    });

    it('does not treat a parcel hole as unrestricted blank canvas', () => {
        const parcel = polygon('parcel', [
            [80, 80],
            [180, 80],
            [180, 180],
            [80, 180],
        ]);
        if (parcel.geometry.type !== 'polygon') throw new Error('Expected polygon');
        parcel.geometry.polygons[0].push([
            [100, 100],
            [100, 155],
            [155, 155],
            [155, 100],
        ]);
        expect(paintBuildings(options({ features: [parcel] }))).toEqual([]);
    });

    it('keeps roofs out of water, roads and existing buildings', () => {
        const water = polygon(
            'water',
            [
                [115, 110],
                [130, 110],
                [130, 145],
                [115, 145],
            ],
            'area-water'
        );
        const existing = polygon(
            'existing',
            [
                [130, 110],
                [145, 110],
                [145, 120],
                [130, 120],
            ],
            'building'
        );
        const road: Feature = {
            id: 'road',
            name: '',
            kind: 'road-local',
            layerId: 'roads',
            geometry: {
                type: 'freeform',
                points: [
                    { x: 128, y: 135 },
                    { x: 155, y: 135 },
                ],
                smoothing: 0,
            },
        };
        const buildings = paintBuildings(options({ features: [water, existing, road], brushSize: 'medium' }));
        expect(buildings.length).toBeGreaterThan(0);
        for (const building of buildings) {
            expect(polygonClipping.intersection(clip(shape(building)), clip(shape(water)))).toEqual([]);
            expect(polygonClipping.intersection(clip(shape(building)), clip(shape(existing)))).toEqual([]);
            const ring = shape(building)[0][0];
            expect(
                ring.some(p => p[1] < 136.1) &&
                    ring.some(p => p[1] > 133.9) &&
                    ring.some(p => p[0] > 128) &&
                    ring.some(p => p[0] < 155)
            ).toBe(false);
        }
        const lake = polygon(
            'lake',
            [
                [80, 80],
                [180, 80],
                [180, 180],
                [80, 180],
            ],
            'area-water'
        );
        expect(paintBuildings(options({ features: [lake] }))).toEqual([]);
    });

    it('never paints beyond owned tile edges, including a gap between tiles', () => {
        const buildings = paintBuildings(
            options({
                point: { x: 255, y: 128 },
                brushSize: 'large',
                tiles: [
                    { x: 0, y: 0 },
                    { x: 2, y: 0 },
                ],
            })
        );
        expect(buildings.length).toBeGreaterThan(0);
        assertInside(buildings, [
            [
                [
                    [0, 0],
                    [256, 0],
                    [256, 256],
                    [0, 256],
                ],
            ],
        ]);
    });

    it('handles world-scale coordinates and curved parcel silhouettes without escaping them', () => {
        const { x, y } = WORLD_ORIGIN;
        const parcel = polygon('parcel', [
            [x + 90, y + 90],
            [x + 160, y + 90],
            [x + 160, y + 160],
            [x + 90, y + 160],
        ]);
        if (parcel.geometry.type !== 'polygon') throw new Error('Expected polygon');
        parcel.geometry.curve = 'bezier';
        const buildings = paintBuildings(
            options({
                point: { x: x + 125, y: y + 125 },
                features: [parcel],
                tiles: [{ x: x / 256, y: y / 256 }],
                brushSize: 'large',
                curve: 'bezier',
            })
        );
        expect(buildings.length).toBeGreaterThan(0);
        expect(
            buildings.every(feature => feature.geometry.type === 'polygon' && feature.geometry.curve === 'bezier')
        ).toBe(true);
        assertInside(buildings, shape(parcel));
    });
});
