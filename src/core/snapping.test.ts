import { describe, expect, it } from 'vitest';
import type { Feature, Geometry } from './model';
import { snapPoint } from './snapping';

const feature = (geometry: Geometry, kind: Feature['kind'] = 'building', id = 'target'): Feature => ({
    id,
    name: '',
    kind,
    layerId: 'layer',
    geometry,
});
const square: Geometry = {
    type: 'polygon',
    polygons: [
        [
            [
                [0, 0],
                [100, 0],
                [100, 100],
                [0, 100],
            ],
        ],
    ],
};
const line = (points: number[][]): Geometry => ({
    type: 'freeform',
    smoothing: 0,
    points: points.map(([x, y]) => ({ x, y })),
});

describe('resource snapping', () => {
    it('projects to line segments and closed rectangle edges rather than only stored vertices', () => {
        expect(
            snapPoint(
                { x: 50, y: 2 },
                [
                    feature(
                        line([
                            [0, 0],
                            [100, 0],
                        ]),
                        'road-local'
                    ),
                ],
                4
            )?.point
        ).toEqual({ x: 50, y: 0 });
        expect(snapPoint({ x: -2, y: 50 }, [feature(square)], 4)).toEqual({
            point: { x: 0, y: 50 },
            type: 'edge',
            featureId: 'target',
        });
    });
    it('prioritizes a nearby authored vertex even when another edge is closer', () => {
        const vertexTarget = feature(
            line([
                [0, 0],
                [100, 0],
            ]),
            'road-local',
            'vertex'
        );
        const closerEdge = feature(
            line([
                [-100, 3],
                [100, 3],
            ]),
            'road-local',
            'edge'
        );
        expect(snapPoint({ x: 2, y: 3.1 }, [vertexTarget, closerEdge], 5)).toEqual({
            point: { x: 0, y: 0 },
            type: 'vertex',
            featureId: 'vertex',
        });
    });
    it('does not create an edge between rings or disconnected polygons', () => {
        const rings: Geometry = {
            type: 'polygon',
            polygons: [
                [
                    [
                        [0, 0],
                        [10, 0],
                        [10, 10],
                        [0, 10],
                    ],
                ],
                [
                    [
                        [100, 0],
                        [110, 0],
                        [110, 10],
                        [100, 10],
                    ],
                ],
            ],
        };
        expect(snapPoint({ x: 50, y: 0 }, [feature(rings)], 2)).toBeNull();
        const hole: Geometry = {
            type: 'polygon',
            polygons: [
                [
                    square.type === 'polygon' ? square.polygons[0][0] : [],
                    [
                        [40, 40],
                        [60, 40],
                        [60, 60],
                        [40, 60],
                    ],
                ],
            ],
        };
        expect(snapPoint({ x: 20, y: 70 }, [feature(hole)], 2)).toBeNull();
        expect(snapPoint({ x: 50, y: 41 }, [feature(hole)], 2)?.point).toEqual({ x: 50, y: 40 });
    });
    it('snaps to actual Bezier polygon boundaries and river banks', () => {
        const curved: Geometry = {
            type: 'polygon',
            curve: 'bezier',
            polygons: [
                [
                    [
                        [0, 0],
                        [20, 0],
                        [20, 20],
                        [0, 20],
                    ],
                ],
            ],
        };
        const result = snapPoint({ x: 10, y: -2.6 }, [feature(curved)], 0.2);
        expect(result?.type).toBe('edge');
        expect(result?.point.x).toBeCloseTo(10, 1);
        expect(result?.point.y).toBeCloseTo(-2.5, 2);
        const river = {
            ...feature(
                line([
                    [0, 0],
                    [100, 0],
                ]),
                'area-water'
            ),
            riverWidth: 8,
        };
        expect(snapPoint({ x: 50, y: 3.8 }, [river], 0.5)?.point).toEqual({ x: 50, y: 4 });
        expect(snapPoint({ x: 50, y: 0 }, [river], 0.5)).toBeNull();
    });
    it('projects onto curved line interiors without flattening them to their endpoint chord', () => {
        const bowed: Geometry = {
            type: 'bezier',
            anchors: [
                { id: 'a', x: 0, y: 0, in: { x: 0, y: 0 }, out: { x: 0, y: 100 }, mode: 'corner' },
                { id: 'b', x: 100, y: 0, in: { x: 0, y: 100 }, out: { x: 0, y: 0 }, mode: 'corner' },
            ],
        };
        const result = snapPoint({ x: 50, y: 75.1 }, [feature(bowed, 'road-local')], 0.5);
        expect(result?.type).toBe('edge');
        expect(result?.point.x).toBeCloseTo(50, 2);
        expect(result?.point.y).toBeCloseTo(75, 2);
        expect(snapPoint({ x: 50, y: 0 }, [feature(bowed, 'road-local')], 0.5)).toBeNull();
    });
    it('ignores text and returns no snap outside tolerance', () => {
        const text = feature({ type: 'text', position: { x: 2, y: 2 }, text: 'Name', rotation: 0 }, 'label-building');
        expect(snapPoint({ x: 2, y: 2 }, [text], 10)).toBeNull();
        expect(snapPoint({ x: 50, y: 50 }, [feature(square)], 3)).toBeNull();
        expect(snapPoint({ x: 0, y: 0 }, [feature(square)], 0)).toBeNull();
    });
});
