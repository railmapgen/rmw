import { describe, expect, it } from 'vitest';
import type { Feature, Geometry, Point } from './model';
import { sampleGeometry, segmentDistance } from './geometry';
import { parallelRoute, parallelSnapRadius, snapParallel } from './parallel-snapping';

const source = { kind: 'road-local' as const };
const feature = (geometry: Geometry, kind: Feature['kind'] = 'road-local'): Feature => ({
    id: 'target',
    name: '',
    layerId: 'layer',
    kind,
    geometry,
});
const line = (
    points: Point[] = [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
    ],
    kind: Feature['kind'] = 'road-local'
) => feature({ type: 'freeform', points, smoothing: 0 }, kind);
const polygon = (rings: number[][][]): Feature => feature({ type: 'polygon', polygons: [rings] }, 'building');

describe('parallel snapping', () => {
    it('starts beside a segment interior or either endpoint without an earlier drawing point', () => {
        for (const [raw, expected] of [
            [
                { x: 50, y: 2 },
                { x: 50, y: 1.5 },
            ],
            [
                { x: -0.4, y: 1.5 },
                { x: 0, y: 1.5 },
            ],
            [
                { x: 100.4, y: -1.5 },
                { x: 100, y: -1.5 },
            ],
        ]) {
            const result = snapParallel(raw, [line()], 1, source);
            expect(result?.point).toEqual(expected);
            expect(result?.leadIn).toBeNull();
            expect(result?.pathId).toBe('line');
            expect(Math.abs(result!.side!)).toBe(1);
        }
    });
    it.each([1, -1])('adds an aligned lead-in on side %s, leaving a width-aware gap', side => {
        const result = snapParallel({ x: 80, y: side * 2 }, [line()], 2, source, { x: 10, y: side * 25 });
        expect(result).toMatchObject({
            type: 'parallel',
            featureId: 'target',
            point: { x: 80, y: side * 1.5 },
            referencePoint: { x: 80, y: 0 },
            direction: { x: 1, y: 0 },
            offset: 1.5,
        });
        expect(result?.leadIn?.y).toBe(side * 1.5);
        expect(result!.leadIn!.x).toBeGreaterThan(10);
        expect(result!.leadIn!.x).toBeLessThan(80);
    });

    it('orients the lead-in and tangent in either drawing direction', () => {
        const result = snapParallel({ x: 20, y: 2 }, [line()], 2, source, { x: 90, y: 25 });
        expect(result?.direction).toEqual({ x: -1, y: -0 });
        expect(result!.leadIn!.x).toBeGreaterThan(20);
        expect(result!.leadIn!.x).toBeLessThan(90);
        expect(result?.leadIn?.y).toBe(1.5);
    });

    it('continues an already parallel span without inserting duplicate transition points', () => {
        expect(snapParallel({ x: 80, y: 2 }, [line()], 2, source, { x: 10, y: 1.5 })?.leadIn).toBeNull();
    });

    it.each([1, -1])('retains the lane during small continuous samples in direction %s', direction => {
        const result = snapParallel({ x: 50 + direction, y: 2 }, [line()], 6, source, { x: 50, y: 1.5 });
        expect(result?.point).toEqual({ x: 50 + direction, y: 1.5 });
        expect(result?.leadIn).toBeNull();
        expect(result?.direction.x).toBe(direction);
        const next = snapParallel({ x: 50 + direction * 2, y: 2 }, [line()], 6, source, result!.point);
        expect(next?.point).toEqual({ x: 50 + direction * 2, y: 1.5 });
        expect(snapParallel(next!.point, [line()], 6, source, next!.point)?.point).toEqual(next!.point);
    });

    it('places the transition farther back when the cursor allows a gentler entry', () => {
        const target = line([
                { x: 0, y: 0 },
                { x: 300, y: 0 },
            ]),
            previous = { x: 10, y: 25 },
            near = snapParallel({ x: 50, y: 2 }, [target], 6, source, previous)!,
            far = snapParallel({ x: 130, y: 2 }, [target], 6, source, previous)!;
        expect(near.point.x - near.leadIn!.x).toBeLessThan(far.point.x - far.leadIn!.x);
        expect(near.leadIn!.y).toBe(far.leadIn!.y);
    });

    it('uses source and target outer widths and scales the gap with the drawing width', () => {
        expect(parallelSnapRadius(source)).toBe(1);
        expect(parallelSnapRadius({ kind: 'road-arterial' })).toBe(1.5);
        expect(parallelSnapRadius({ kind: 'road-trunk' })).toBeCloseTo(1.725);
        expect(parallelSnapRadius({ kind: 'road-motorway' })).toBeCloseTo(1.95);
        expect(parallelSnapRadius({ kind: 'rail-metro' })).toBe(1.1);
        expect(parallelSnapRadius({ kind: 'area-water', riverWidth: 20 })).toBe(15);
        expect(
            snapParallel({ x: 80, y: 3 }, [line(undefined, 'road-arterial')], 2, source, { x: 10, y: 25 })?.offset
        ).toBe(2);
        expect(
            snapParallel({ x: 80, y: 16 }, [line()], 2, { kind: 'area-water', riverWidth: 20 }, { x: 10, y: 30 })
                ?.offset
        ).toBe(15.5);
        expect(parallelSnapRadius({ kind: 'area-water', riverWidth: NaN })).toBe(6);
    });

    it('offsets diagonal lines perpendicularly rather than in the screen axes', () => {
        const root = Math.SQRT1_2,
            result = snapParallel(
                { x: 70 - root * 2, y: 70 + root * 2 },
                [
                    line([
                        { x: 0, y: 0 },
                        { x: 100, y: 100 },
                    ]),
                ],
                2,
                source,
                { x: 10 - root * 25, y: 10 + root * 25 }
            );
        expect(result?.point.x).toBeCloseTo(70 - root * 1.5);
        expect(result?.point.y).toBeCloseTo(70 + root * 1.5);
        expect(result?.direction.x).toBeCloseTo(root);
        expect(result?.direction.y).toBeCloseTo(root);
    });

    it('uses polygon edges and holes, including the building outline width, without joining separate rings', () => {
        const target = polygon([
            [
                [0, 0],
                [100, 0],
                [100, 100],
                [0, 100],
            ],
            [
                [40, 40],
                [60, 40],
                [60, 60],
                [40, 60],
            ],
        ]);
        expect(snapParallel({ x: 80, y: -2 }, [target], 2, source, { x: 10, y: -25 })?.point).toEqual({
            x: 80,
            y: -1.125,
        });
        expect(snapParallel({ x: 58, y: 41 }, [target], 1, source, { x: 44, y: 50 })?.point).toEqual({
            x: 58,
            y: 41.125,
        });
        const disconnected = feature(
            {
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
            },
            'building'
        );
        expect(snapParallel({ x: 50, y: -1 }, [disconnected], 2, source, { x: 20, y: -20 })).toBeNull();
    });

    it('keeps the new line beside a river bank instead of its centerline', () => {
        const river = { ...line(undefined, 'area-water'), riverWidth: 20 };
        expect(snapParallel({ x: 80, y: 11 }, [river], 1, source, { x: 10, y: 30 })?.point).toEqual({
            x: 80,
            y: 11,
        });
        expect(snapParallel({ x: 80, y: 0 }, [river], 1, source, { x: 10, y: 30 })).toBeNull();
    });

    it('uses local curve tangents and allows a lead-in longer than an individual sample', () => {
        const curved = feature({
            type: 'bezier',
            anchors: [
                { id: 'a', x: 0, y: 0, in: { x: 0, y: 0 }, out: { x: 0, y: 100 }, mode: 'corner' },
                { id: 'b', x: 100, y: 0, in: { x: 0, y: 100 }, out: { x: 0, y: 0 }, mode: 'corner' },
            ],
        });
        const result = snapParallel({ x: 50, y: 76.5 }, [curved], 1, source, { x: 10, y: 100 });
        expect(result?.point.x).toBeCloseTo(50, 1);
        expect(result?.point.y).toBeCloseTo(76.5, 1);
        expect(result!.direction.x).toBeGreaterThan(0.99);
        expect(Math.abs(result!.direction.y)).toBeLessThan(0.02);
        expect(Math.hypot(result!.point.x - result!.leadIn!.x, result!.point.y - result!.leadIn!.y)).toBeGreaterThan(1);
        expect(snapParallel({ x: 50, y: 1.5 }, [curved], 1, source, { x: 10, y: 25 })).toBeNull();
        const next = snapParallel({ x: result!.point.x + 0.2, y: result!.point.y }, [curved], 1, source, result!.point);
        expect(next?.type).toBe('parallel');
        expect(next?.leadIn).toBeNull();
    });

    it('bounds a transition by the target path rather than extrapolating past an endpoint or corner', () => {
        const short = line([
            { x: 50, y: 0 },
            { x: 60, y: 0 },
        ]);
        const result = snapParallel({ x: 56, y: 2 }, [short], 2, source, { x: 0, y: 25 });
        expect(result?.leadIn?.x).toBeCloseTo(50);
        expect(result?.leadIn?.y).toBe(1.5);
        expect(snapParallel({ x: 70, y: 2 }, [short], 2, source, { x: 0, y: 25 })).toBeNull();
        const corner = line([
            { x: 50, y: 40 },
            { x: 50, y: 0 },
            { x: 60, y: 0 },
        ]);
        const cornerResult = snapParallel({ x: 56, y: -2 }, [corner], 2, source, { x: 0, y: -25 });
        expect(cornerResult?.leadIn?.x).toBeCloseTo(50);
        expect(cornerResult?.leadIn?.y).toBe(-1.5);
    });

    it('does not bend perpendicular approaches or cross from the other side', () => {
        for (const previous of [
            { x: 80, y: 30 },
            { x: 75, y: 40 },
            { x: 10, y: -20 },
        ])
            expect(snapParallel({ x: 80, y: 2 }, [line()], 2, source, previous)).toBeNull();
    });

    it('ignores empty and zero-length geometry, text, invalid points and invalid tolerances', () => {
        const empty = line([]),
            collapsed = line([
                { x: 0, y: 0 },
                { x: 0, y: 0 },
            ]),
            text = feature({ type: 'text', position: { x: 80, y: 2 }, text: 'Name', rotation: 0 }, 'label-building');
        expect(snapParallel({ x: 80, y: 2 }, [empty, collapsed, text], 2, source, { x: 10, y: 25 })).toBeNull();
        for (const tolerance of [0, -1, NaN, Infinity])
            expect(snapParallel({ x: 80, y: 2 }, [line()], tolerance, source, { x: 10, y: 25 })).toBeNull();
        expect(snapParallel({ x: NaN, y: 2 }, [line()], 2, source, { x: 10, y: 25 })).toBeNull();
        expect(snapParallel({ x: 80, y: 2 }, [line()], 2, source, { x: 10, y: Infinity })).toBeNull();
    });
});

describe('parallel contour continuation', () => {
    const sampleRoute = (points: Point[]) =>
        points.slice(1).flatMap((point, index) =>
            Array.from({ length: 21 }, (_, i) => ({
                x: points[index].x + ((point.x - points[index].x) * i) / 20,
                y: points[index].y + ((point.y - points[index].y) * i) / 20,
            }))
        );
    const assertClearance = (route: Point[], target: Point[], clearance: number, tolerance = 0.03) => {
        for (const point of sampleRoute(route)) {
            const distance = Math.min(
                ...target.slice(1).map((end, index) => segmentDistance(point, target[index], end))
            );
            expect(distance).toBeGreaterThanOrEqual(clearance - tolerance);
            expect(distance).toBeLessThanOrEqual(clearance + tolerance);
        }
    };

    it('retains an entire straight parallel span without redundant samples', () => {
        const target = line(),
            a = snapParallel({ x: 10, y: 1.5 }, [target], 1, source)!,
            b = snapParallel({ x: 90, y: 1.5 }, [target], 1, source)!;
        expect(parallelRoute(a, b, [target], source)).toEqual([a.point, b.point]);
    });

    it.each([1, -1])('follows both edges of an elbow on side %s without cutting its corner', side => {
        const target = line([
                { x: 0, y: 0 },
                { x: 50, y: 0 },
                { x: 50, y: 50 },
            ]),
            a = snapParallel({ x: 10, y: side * 1.5 }, [target], 1, source)!,
            b = snapParallel({ x: 50 - side * 1.5, y: 40 }, [target], 1, source)!,
            route = parallelRoute(a, b, [target], source)!;
        expect(route[0]).toEqual(a.point);
        expect(route.at(-1)).toEqual(b.point);
        expect(route.length).toBeGreaterThan(2);
        assertClearance(
            route,
            [
                { x: 0, y: 0 },
                { x: 50, y: 0 },
                { x: 50, y: 50 },
            ],
            1.5
        );
        const reversed = parallelRoute(b, a, [target], source)!;
        expect(reversed).toEqual([...route].reverse());
    });

    it('traces a bowed Bezier contour instead of drawing an endpoint chord', () => {
        const target = feature({
                type: 'bezier',
                anchors: [
                    { id: 'a', x: 0, y: 0, in: { x: 0, y: 0 }, out: { x: 0, y: 100 }, mode: 'corner' },
                    { id: 'b', x: 100, y: 0, in: { x: 0, y: 100 }, out: { x: 0, y: 0 }, mode: 'corner' },
                ],
            }),
            a = snapParallel({ x: -1.5, y: 0 }, [target], 0.2, source)!,
            b = snapParallel({ x: 101.5, y: 0 }, [target], 0.2, source)!,
            route = parallelRoute(a, b, [target], source)!;
        expect(route.length).toBeGreaterThan(10);
        expect(Math.max(...route.map(point => point.y))).toBeGreaterThan(76.4);
        assertClearance(route, sampleGeometry(target.geometry, 0.1), 1.5);
    });

    it('takes the nearby wraparound edge of a closed outline and preserves its clearance', () => {
        const target = polygon([
                [
                    [0, 0],
                    [100, 0],
                    [100, 100],
                    [0, 100],
                ],
            ]),
            a = snapParallel({ x: 20, y: -1.125 }, [target], 0.2, source)!,
            b = snapParallel({ x: -1.125, y: 20 }, [target], 0.2, source)!,
            route = parallelRoute(a, b, [target], source)!;
        expect(Math.max(...route.map(point => point.x))).toBeLessThanOrEqual(20);
        expect(Math.max(...route.map(point => point.y))).toBeLessThanOrEqual(20);
        assertClearance(
            route,
            [
                { x: 0, y: 0 },
                { x: 100, y: 0 },
                { x: 100, y: 100 },
                { x: 0, y: 100 },
                { x: 0, y: 0 },
            ],
            1.125
        );
    });

    it('does not join different features, disconnected contours, opposite sides or changed widths', () => {
        const target = line(),
            a = snapParallel({ x: 10, y: 1.5 }, [target], 1, source)!,
            b = snapParallel({ x: 90, y: 1.5 }, [target], 1, source)!;
        expect(parallelRoute(a, { ...b, featureId: 'other' }, [target], source)).toBeNull();
        expect(parallelRoute(a, { ...b, pathId: 'polygon:1:0' }, [target], source)).toBeNull();
        expect(parallelRoute(a, { ...b, side: -a.side! }, [target], source)).toBeNull();
        expect(parallelRoute(a, b, [], source)).toBeNull();
        expect(parallelRoute(a, b, [target], { kind: 'road-arterial' })).toBeNull();
        expect(parallelRoute(a, b, [target], source, 0)).toBeNull();
    });
});
