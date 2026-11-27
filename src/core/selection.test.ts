import { describe, expect, it } from 'vitest';
import { featuresInSelection, selectionPolygon } from './selection';
import type { Feature, Point } from './model';

const p = (x: number, y: number): Point => ({ x, y });
const box = (left: number, top: number, right: number, bottom: number): Point[] => [
    p(left, top),
    p(right, top),
    p(right, bottom),
    p(left, bottom),
];
function building(id: string, left: number, top: number, right: number, bottom: number): Feature {
    return {
        id,
        name: '',
        kind: 'building',
        layerId: 'buildings',
        geometry: { type: 'polygon', polygons: [[box(left, top, right, bottom).map(point => [point.x, point.y])]] },
    };
}
function line(id: string, points: Point[], kind: Feature['kind'] = 'road-local'): Feature {
    return { id, name: '', kind, layerId: 'roads', geometry: { type: 'freeform', points, smoothing: 0 } };
}
const ids = (features: Feature[]) => features.map(feature => feature.id);

describe('box and lasso geometric selection', () => {
    it('selects contained and crossing resources while preserving their input order and references', () => {
        const first = building('first', 3, 3, 7, 7),
            crossing = building('crossing', 8, 8, 15, 15),
            outside = building('outside', 20, 20, 25, 25);
        const selected = featuresInSelection([crossing, outside, first], box(0, 0, 10, 10));
        expect(selected).toEqual([crossing, first]);
        expect(selected[0]).toBe(crossing);
    });

    it('selects an area when the entire selection is inside it', () => {
        const feature = building('large', -20, -20, 20, 20);
        expect(featuresInSelection([feature], box(-1, -1, 1, 1))).toEqual([feature]);
    });

    it('selects a road crossing the region even when both endpoints are outside', () => {
        const road = line('road', [p(-20, 5), p(30, 5)]);
        expect(featuresInSelection([road], box(0, 0, 10, 10))).toEqual([road]);
    });

    it('uses the actual freehand region instead of its rectangular bounds', () => {
        const triangle = [p(0, 0), p(20, 0), p(0, 20)];
        const inside = building('inside', 2, 2, 4, 4),
            outside = building('outside', 16, 16, 18, 18);
        expect(ids(featuresInSelection([inside, outside], triangle))).toEqual(['inside']);
    });

    it('does not select through polygon holes, but includes touches on their visible boundary', () => {
        const feature = building('courtyard', 0, 0, 30, 30);
        if (feature.geometry.type !== 'polygon') throw new Error('Expected polygon');
        feature.geometry.polygons[0].push(box(8, 8, 22, 22).map(point => [point.x, point.y]));
        expect(featuresInSelection([feature], box(10, 10, 20, 20))).toEqual([]);
        expect(featuresInSelection([feature], box(7, 10, 9, 20))).toEqual([feature]);
        expect(featuresInSelection([feature], box(8, 10, 9, 20))).toEqual([feature]);
    });

    it('tests the actual curved area silhouette beyond the original corner rectangle', () => {
        const straight = building('straight', 0, 0, 40, 40),
            curved = building('curved', 0, 0, 40, 40);
        if (curved.geometry.type !== 'polygon') throw new Error('Expected polygon');
        curved.geometry.curve = 'bezier';
        expect(ids(featuresInSelection([straight, curved], box(18, -4, 22, -2)))).toEqual(['curved']);
    });

    it('tests sampled Bezier curves rather than their anchor chords or control bounds', () => {
        const curve: Feature = {
            id: 'curve',
            name: '',
            kind: 'road-local',
            layerId: 'roads',
            geometry: {
                type: 'bezier',
                anchors: [
                    { id: 'a', ...p(0, 0), in: p(0, 0), out: p(0, 50), mode: 'corner' },
                    { id: 'b', ...p(40, 0), in: p(0, 50), out: p(0, 0), mode: 'corner' },
                ],
            },
        };
        expect(featuresInSelection([curve], box(18, 36, 22, 39))).toEqual([curve]);
        expect(featuresInSelection([curve], box(18, 15, 22, 20))).toEqual([]);
    });

    it('uses the river bank and painted road width when intersecting a selection', () => {
        const river = { ...line('river', [p(0, 0), p(40, 0)], 'area-water'), riverWidth: 8 };
        expect(featuresInSelection([river], box(18, 3, 22, 5))).toEqual([river]);
        expect(featuresInSelection([river], box(18, 6, 22, 8))).toEqual([]);
        const arterial = line('arterial', [p(0, 0), p(40, 0)], 'road-arterial'),
            path = line('path', [p(0, 0), p(40, 0)], 'road-path');
        expect(ids(featuresInSelection([path, arterial], box(18, 0.8, 22, 1.2)))).toEqual(['arterial']);
    });

    it('handles rotated text at preview size without the 4x spatial-index envelope', () => {
        const text: Feature = {
            id: 'text',
            name: '',
            kind: 'label-place-minor',
            layerId: 'labels',
            geometry: { type: 'text', text: 'AAAA', position: p(0, 0), rotation: 90 },
        };
        expect(featuresInSelection([text], box(-0.3, 4.8, 0.3, 5.5))).toEqual([text]);
        expect(featuresInSelection([text], box(3.5, -0.3, 4, 0.3))).toEqual([]);
        const major: Feature = {
            ...text,
            kind: 'label-place-major',
            geometry: { ...text.geometry, text: 'AB', rotation: 0 } as Feature['geometry'],
        };
        expect(featuresInSelection([major], box(20, -1, 21, 1))).toEqual([]);
    });

    it('selects a named resource through a moved, rotated CJK name label', () => {
        const feature = building('named', 0, 0, 5, 5);
        feature.name = '中央图书馆';
        feature.labels = [{ id: 'name', position: p(100, 100), rotation: 90 }];
        expect(featuresInSelection([feature], box(99, 107, 101, 109))).toEqual([feature]);
        expect(featuresInSelection([feature], box(110, 107, 112, 109))).toEqual([]);
        feature.labels = [];
        expect(featuresInSelection([feature], box(99, 107, 101, 109))).toEqual([]);
    });

    it('normalizes self-crossing lasso regions with nonzero fill', () => {
        const star = [p(0, -40), p(23.5, 32.4), p(-38, -12), p(38, -12), p(-23.5, 32.4)];
        const feature = building('center', -1, -1, 1, 1);
        expect(selectionPolygon(star).length).toBeGreaterThan(0);
        expect(featuresInSelection([feature], star)).toEqual([feature]);
        expect(selectionPolygon([p(0, 0), p(10, 10), p(0, 10), p(10, 0)]).length).toBeGreaterThan(0);
    });

    it('ignores short, collinear, duplicated and non-finite selection paths safely', () => {
        const feature = building('feature', 0, 0, 5, 5);
        for (const points of [
            [],
            [p(0, 0), p(10, 10)],
            [p(0, 0), p(5, 5), p(10, 10)],
            [p(1, 1), p(1, 1), p(1, 1)],
            [p(0, 0), p(Infinity, 1), p(2, 2)],
        ])
            expect(featuresInSelection([feature], points)).toEqual([]);
        const repeatedBox = [...box(-1, -1, 6, 6), p(-1, -1)];
        expect(featuresInSelection([feature], repeatedBox)).toEqual([feature]);
    });

    it('clips the selection to owned map tiles, including holes between disjoint tiles', () => {
        const visible = building('visible', 250, 100, 254, 110),
            outside = building('outside', 258, 100, 264, 110),
            far = building('far', 520, 100, 525, 110);
        const region = box(240, 90, 540, 120);
        expect(
            ids(
                featuresInSelection([visible, outside, far], region, 0, [
                    { x: 0, y: 0 },
                    { x: 2, y: 0 },
                ])
            )
        ).toEqual(['visible', 'far']);
        expect(featuresInSelection([visible], region, 0, [])).toEqual([]);
        expect(featuresInSelection([outside], box(258, 100, 264, 110), 0, [{ x: 0, y: 0 }])).toEqual([]);
    });

    it('accepts an explicit edge tolerance and handles world-scale coordinates', () => {
        const offset = p(1756160, 856832);
        const feature = building('feature', offset.x + 10, offset.y + 10, offset.x + 20, offset.y + 20);
        const region = box(offset.x, offset.y + 11, offset.x + 9.5, offset.y + 19);
        expect(featuresInSelection([feature], region)).toEqual([]);
        expect(featuresInSelection([feature], region, 0.6)).toEqual([feature]);
    });
});
