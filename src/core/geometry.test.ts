import { describe, expect, it } from 'vitest';
import type { Anchor, Feature, Geometry } from './model';
import {
    clipPolygons,
    combinePolygons,
    cubicSegments,
    curveSegments,
    geometryPath,
    geometryBounds,
    hitTestFeature,
    polygonGeometry,
    moveCurveControl,
    resolveBezierAnchors,
    resolvePolygonCurveHandles,
    simplifyPoints,
    translateFeature,
    withAutomaticCurvature,
} from './geometry';

const automaticAnchors = (points: number[][]): Anchor[] =>
    points.map(([x, y], index) => ({
        x,
        y,
        id: String(index),
        auto: true,
        in: { x: 0, y: 0 },
        out: { x: 0, y: 0 },
        mode: 'smooth',
    }));
const sampleCubic = (segment: ReturnType<typeof cubicSegments>[number]) =>
    Array.from({ length: 301 }, (_, index) => {
        const t = index / 300,
            u = 1 - t;
        return {
            x:
                u * u * u * segment.start.x +
                3 * u * u * t * segment.c1.x +
                3 * u * t * t * segment.c2.x +
                t * t * t * segment.end.x,
            y:
                u * u * u * segment.start.y +
                3 * u * u * t * segment.c1.y +
                3 * u * t * t * segment.c2.y +
                t * t * t * segment.end.y,
        };
    });

describe('authored geometry', () => {
    it('keeps routed freehand spans straight when surrounding samples change direction', () => {
        const geometry: Extract<Geometry, { type: 'freeform' }> = {
            type: 'freeform',
            smoothing: 0.65,
            points: [
                { x: -100, y: 90 },
                { x: 0, y: 0 },
                { x: 20, y: 0, linear: true },
                { x: 20, y: 30, linear: true },
                { x: 160, y: -120 },
            ],
        };
        const segments = cubicSegments(geometry);
        for (const segment of segments.slice(1, 3)) {
            const dx = segment.end.x - segment.start.x,
                dy = segment.end.y - segment.start.y;
            expect(segment.c1).toEqual({ x: segment.start.x + dx / 3, y: segment.start.y + dy / 3 });
            expect(segment.c2).toEqual({ x: segment.end.x - dx / 3, y: segment.end.y - dy / 3 });
        }
        // Smoothing still applies to the original approach and subsequent departure.
        expect(segments[0].c2.y).not.toBe(30);
        expect(segments[3].c1.y).not.toBe(-20);
        const changed = structuredClone(geometry);
        changed.points[0] = { x: -400, y: -300 };
        changed.points[4] = { x: -250, y: 600 };
        const after = cubicSegments(changed);
        expect(after.slice(1, 3)).toEqual(segments.slice(1, 3));
        expect(
            translateFeature({ id: 'route', name: '', kind: 'road-local', layerId: 'road', geometry }, 7, 9).geometry
        ).toMatchObject({ points: [{}, {}, { linear: true }, { linear: true }, {}] });
    });

    it('recalculates legacy curve tangents automatically without changing its source nodes', () => {
        const geometry: Extract<Geometry, { type: 'bezier' }> = {
            type: 'bezier',
            anchors: automaticAnchors([
                [0, 0],
                [50, 90],
                [120, 20],
            ]).map(anchor => ({
                ...anchor,
                auto: false,
                mode: 'corner',
                in: { x: -7, y: 12 },
                out: { x: 11, y: -20 },
            })),
        };
        const before = structuredClone(geometry),
            automatic = withAutomaticCurvature(geometry);
        expect(geometry).toEqual(before);
        expect(automatic.anchors.every(anchor => anchor.auto === true && anchor.mode === 'smooth')).toBe(true);
        expect(automatic.anchors.map(({ id, x, y }) => ({ id, x, y }))).toEqual(
            geometry.anchors.map(({ id, x, y }) => ({ id, x, y }))
        );
        expect(geometryPath(automatic)).toBe(
            geometryPath({
                type: 'bezier',
                anchors: automaticAnchors([
                    [0, 0],
                    [50, 90],
                    [120, 20],
                ]),
            })
        );
        const moved = {
            ...automatic,
            anchors: automatic.anchors.map((anchor, i) => (i === 1 ? { ...anchor, y: 30 } : anchor)),
        };
        expect(withAutomaticCurvature(moved).anchors[0].out).not.toEqual(automatic.anchors[0].out);
    });

    it('retains explicitly straight lines while keeping collapsed automatic curves automatic', () => {
        const straight: Extract<Geometry, { type: 'bezier' }> = {
            type: 'bezier',
            anchors: automaticAnchors([
                [0, 0],
                [50, 90],
                [120, 20],
            ]).map(anchor => ({ ...anchor, auto: false })),
        };
        expect(withAutomaticCurvature(straight)).toBe(straight);
        const collapsed: Extract<Geometry, { type: 'bezier' }> = {
            type: 'bezier',
            anchors: automaticAnchors([
                [0, 0],
                [0, 0],
                [0, 0],
            ]),
        };
        expect(withAutomaticCurvature(collapsed).anchors.every(anchor => anchor.auto === true)).toBe(true);
        expect(geometryPath(withAutomaticCurvature(collapsed))).not.toMatch(/NaN|Infinity/);
    });

    it('restores automatic polygon boundaries and holes by discarding saved manual offsets immutably', () => {
        const geometry: Extract<Geometry, { type: 'polygon' }> = {
            type: 'polygon',
            curve: 'bezier',
            polygons: [
                [
                    [
                        [0, 0],
                        [100, 0],
                        [100, 100],
                        [0, 100],
                    ],
                    [
                        [30, 30],
                        [30, 70],
                        [70, 70],
                        [70, 30],
                    ],
                ],
            ],
        };
        geometry.curveHandles = resolvePolygonCurveHandles(geometry);
        geometry.curveHandles[0][0][0].out.y = -80;
        const before = structuredClone(geometry),
            automatic = withAutomaticCurvature(geometry);
        expect(geometry).toEqual(before);
        expect(automatic.curveHandles).toBeUndefined();
        expect(automatic.polygons).toEqual(before.polygons);
        expect(geometryPath(automatic)).toBe(
            geometryPath({ type: 'polygon', curve: 'bezier', polygons: geometry.polygons })
        );
        expect(polygonGeometry(automatic)[0]).toHaveLength(2);
        const straight: Geometry = { type: 'polygon', polygons: geometry.polygons };
        expect(withAutomaticCurvature(straight)).toBe(straight);
        const freeform: Geometry = {
            type: 'freeform',
            points: [
                { x: 0, y: 0 },
                { x: 20, y: 30 },
            ],
            smoothing: 0.6,
        };
        expect(withAutomaticCurvature(freeform)).toBe(freeform);
    });

    it('moves one segment control while preserving adjacent automatic curves and the cubic residual', () => {
        const geometry: Geometry = {
            type: 'bezier',
            anchors: automaticAnchors([
                [0, 0],
                [40, 90],
                [150, 20],
                [220, 60],
            ]),
        };
        const before = structuredClone(geometry),
            segments = curveSegments(geometry),
            control = segments[1].control;
        const edited = moveCurveControl(geometry, 1, { x: control.x + 30, y: control.y - 60 });
        const after = curveSegments(edited);
        expect(geometry).toEqual(before);
        expect(cubicSegments(edited)[0]).toMatchObject({ c1: segments[0].c1, c2: segments[0].c2 });
        expect(cubicSegments(edited)[2]).toMatchObject({ c1: segments[2].c1, c2: segments[2].c2 });
        expect(after[1].control.x).toBeCloseTo(control.x + 30);
        expect(after[1].control.y).toBeCloseTo(control.y - 60);
        expect(after[1].c2.x - after[1].c1.x).toBeCloseTo(segments[1].c2.x - segments[1].c1.x);
        expect(after[1].c2.y - after[1].c1.y).toBeCloseTo(segments[1].c2.y - segments[1].c1.y);
        expect(geometryPath(moveCurveControl(geometry, 1, control))).toBe(geometryPath(geometry));
    });

    it('keeps polygon controls aligned with raw vertices through reversed winding, holes and closing duplicates', () => {
        const geometry: Extract<Geometry, { type: 'polygon' }> = {
            type: 'polygon',
            curve: 'bezier',
            polygons: [
                [
                    [
                        [0, 0],
                        [0, 100],
                        [100, 100],
                        [100, 0],
                        [0, 0],
                    ],
                    [
                        [30, 30],
                        [70, 30],
                        [70, 70],
                        [30, 70],
                    ],
                ],
            ],
        };
        const original = structuredClone(geometry),
            before = curveSegments(geometry);
        expect(before.map(s => [s.poly, s.ring, s.index])).toEqual([
            [0, 0, 0],
            [0, 0, 1],
            [0, 0, 2],
            [0, 0, 3],
            [0, 1, 0],
            [0, 1, 1],
            [0, 1, 2],
            [0, 1, 3],
        ]);
        const control = before[3].control;
        const edited = moveCurveControl(geometry, 3, { x: control.x, y: control.y - 20 }, 0, 0);
        expect(geometry).toEqual(original);
        expect(edited.curveHandles![0][0]).toHaveLength(5);
        expect(curveSegments(edited)[3].control.y).toBeCloseTo(control.y - 20);
        const shape = (segment: ReturnType<typeof curveSegments>[number]) => ({
            start: { x: segment.start.x, y: segment.start.y },
            end: { x: segment.end.x, y: segment.end.y },
            c1: segment.c1,
            c2: segment.c2,
        });
        expect(curveSegments(edited).slice(4).map(shape)).toEqual(before.slice(4).map(shape));
        // Rendered winding reverses this source ring, swapping the segment's two cubic controls.
        const segment = curveSegments(edited)[3];
        expect(cubicSegments(edited)).toContainEqual({
            start: segment.end,
            c1: segment.c2,
            c2: segment.c1,
            end: segment.start,
        });
        expect(polygonGeometry(edited)[0]).toHaveLength(2);
        const frozen = { ...geometry, curveHandles: resolvePolygonCurveHandles(geometry) };
        expect(geometryPath(frozen)).toBe(geometryPath(geometry));
        const feature: Feature = { id: 'area', name: '', kind: 'area-park', layerId: 'terrain', geometry: edited };
        const translated = translateFeature(feature, 200, -100);
        expect(curveSegments(translated.geometry)[3].control.x).toBeCloseTo(segment.control.x + 200);
        expect(curveSegments(translated.geometry)[3].control.y).toBeCloseTo(segment.control.y - 100);
        expect(hitTestFeature(feature, { x: 50, y: 50 }, 0.1)).toBe(false);
        expect(hitTestFeature(feature, { x: 10, y: 50 }, 0.1)).toBe(true);
    });
    it('automatically curves through clicked anchors using smooth neighbor tangents', () => {
        const anchors = automaticAnchors([
            [0, 0],
            [60, 90],
            [120, 0],
        ]);
        const before = structuredClone(anchors),
            resolved = resolveBezierAnchors(anchors);
        expect(anchors).toEqual(before);
        expect(resolved[1].out.x).toBeCloseTo(20);
        expect(resolved[1].out.y).toBeCloseTo(0);
        const g: Geometry = { type: 'bezier', anchors };
        expect(geometryPath(g)).toBe('M0 0 C20 30 40 90 60 90 C80 90 100 30 120 0');
        expect(cubicSegments(g).map(segment => ({ x: segment.end.x, y: segment.end.y }))).toEqual([
            { x: 60, y: 90 },
            { x: 120, y: 0 },
        ]);
    });
    it('preserves legacy and explicitly manual handles while recomputing automatic neighbors', () => {
        const manual: Anchor = { id: 'old', x: 0, y: 0, in: { x: -5, y: 8 }, out: { x: 17, y: -9 }, mode: 'smooth' };
        expect(resolveBezierAnchors([manual])).toEqual([manual]);
        const legacy = [manual, { ...manual, id: 'end', x: 100 }];
        expect(resolveBezierAnchors(legacy)).toBe(legacy);
        const anchors: Anchor[] = [
            manual,
            { ...manual, id: 'auto', auto: true, x: 60, y: 90 },
            { ...manual, id: 'fixed', auto: false, x: 150, y: 0 },
        ];
        const resolved = resolveBezierAnchors(anchors);
        expect(resolved[0]).toBe(manual);
        expect(resolved[2]).toBe(anchors[2]);
        expect(resolved[1].out.x).toBeGreaterThan(0);
        const moved = anchors.map(anchor => (anchor.id === 'fixed' ? { ...anchor, y: 60 } : anchor));
        expect(resolveBezierAnchors(moved)[1].out).not.toEqual(resolved[1].out);
    });

    it('keeps a short right-angle continuation within two pixels after a thousand-pixel span', () => {
        const anchors = automaticAnchors([
            [0, 0],
            [1000, 0],
            [1000, 10],
        ]);
        const shortSegment = cubicSegments({ type: 'bezier', anchors })[1];
        const points = sampleCubic(shortSegment);
        const overshoot = Math.max(...points.map(point => point.x)) - 1000;
        expect(overshoot).toBeGreaterThan(0);
        expect(overshoot).toBeLessThan(2);
        expect(Math.min(...points.map(point => point.y))).toBeGreaterThanOrEqual(0);
        expect(Math.max(...points.map(point => point.y))).toBeLessThanOrEqual(10);
    });

    it('does not backtrack on a short span followed by a much longer span', () => {
        const first = cubicSegments({
            type: 'bezier',
            anchors: automaticAnchors([
                [0, 0],
                [10, 0],
                [1000, 10],
            ]),
        })[0];
        const points = sampleCubic(first);
        expect(Math.min(...points.map(point => point.x))).toBeGreaterThanOrEqual(0);
        expect(Math.max(...points.map(point => point.x))).toBeLessThanOrEqual(10);
        expect(points.every((point, index) => index === 0 || point.x >= points[index - 1].x - 1e-9)).toBe(true);
    });

    it('shares the join tangent while scaling its two handles by adjacent knot spacing', () => {
        const middle = resolveBezierAnchors(
            automaticAnchors([
                [0, 0],
                [20, 0],
                [20, 180],
            ])
        )[1];
        const incoming = Math.hypot(middle.in.x, middle.in.y),
            outgoing = Math.hypot(middle.out.x, middle.out.y);
        expect(middle.in.x * middle.out.y - middle.in.y * middle.out.x).toBeCloseTo(0, 10);
        expect(middle.in.x * middle.out.x + middle.in.y * middle.out.y).toBeLessThan(0);
        expect(outgoing / incoming).toBeCloseTo(3, 10);
        expect(middle.out.x).toBeCloseTo(middle.out.y, 10);
    });

    it('keeps endpoint positions exact and their extrapolated tangent on the adjacent chord', () => {
        const anchors = automaticAnchors([
                [3, 5],
                [15, 35],
                [-9, 65],
            ]),
            resolved = resolveBezierAnchors(anchors);
        expect(resolved.map(({ x, y }) => ({ x, y }))).toEqual(anchors.map(({ x, y }) => ({ x, y })));
        expect(resolved[0].out).toEqual({ x: 4, y: 10 });
        expect(resolved[0].in).toEqual({ x: -4, y: -10 });
        expect(resolved[2].in).toEqual({ x: 8, y: -10 });
        expect(resolved[2].out).toEqual({ x: -8, y: 10 });
    });

    it.each([
        [
            [0, 0],
            [0, 0],
            [1e-12, -1e-12],
            [10, 5],
            [10, 5],
            [20, 5],
        ],
        [
            [0, 0],
            [10, 0],
            [0, 0],
            [-10, 0],
        ],
        [[0, 0]],
    ])('handles duplicate points, tiny spans and reversals without nonfinite or oversized handles', (...points) => {
        const anchors = automaticAnchors(points),
            resolved = resolveBezierAnchors(anchors);
        resolved.forEach((anchor, index) => {
            expect([anchor.in.x, anchor.in.y, anchor.out.x, anchor.out.y].every(Number.isFinite)).toBe(true);
            const previous = anchors[Math.max(0, index - 1)],
                next = anchors[Math.min(anchors.length - 1, index + 1)];
            const before = Math.hypot(anchor.x - previous.x, anchor.y - previous.y),
                after = Math.hypot(next.x - anchor.x, next.y - anchor.y);
            const inLimit = index === 0 ? after : before,
                outLimit = index === anchors.length - 1 ? before : after;
            expect(Math.hypot(anchor.in.x, anchor.in.y)).toBeLessThanOrEqual((inLimit * 2) / 3 + 1e-9);
            expect(Math.hypot(anchor.out.x, anchor.out.y)).toBeLessThanOrEqual((outLimit * 2) / 3 + 1e-9);
        });
        expect(geometryPath({ type: 'bezier', anchors })).not.toMatch(/NaN|Infinity/);
    });

    it('keeps stable earlier segments identical when another node is appended', () => {
        const anchors = automaticAnchors([
            [0, 0],
            [50, 100],
            [80, -40],
            [200, 30],
        ]);
        const before = cubicSegments({ type: 'bezier', anchors });
        const appended = automaticAnchors([[400, 35]])[0];
        appended.id = 'next';
        const after = cubicSegments({ type: 'bezier', anchors: [...anchors, appended] });
        expect(after.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
        expect(after[before.length - 1].c2).not.toEqual(before.at(-1)!.c2);
    });
    it('uses independent incoming and outgoing cubic vectors', () => {
        const g: Geometry = {
            type: 'bezier',
            anchors: [
                { id: 'a', x: 0, y: 0, in: { x: 0, y: 0 }, out: { x: 20, y: 30 }, mode: 'smooth' },
                { id: 'b', x: 100, y: 0, in: { x: -10, y: 40 }, out: { x: 0, y: 0 }, mode: 'smooth' },
            ],
        };
        expect(geometryPath(g)).toBe('M0 0 C20 30 90 40 100 0');
    });
    it('preserves endpoints while removing a straight freehand sample sequence', () => {
        expect(
            simplifyPoints(
                [
                    { x: 0, y: 0 },
                    { x: 1, y: 0.01 },
                    { x: 2, y: 0 },
                ],
                0.1
            )
        ).toEqual([
            { x: 0, y: 0 },
            { x: 2, y: 0 },
        ]);
    });
    it('subtracts and hit tests a polygon hole', () => {
        const polygons = combinePolygons(
            [
                [
                    [
                        [0, 0],
                        [20, 0],
                        [20, 20],
                        [0, 20],
                    ],
                ],
            ],
            [
                [
                    [
                        [5, 5],
                        [15, 5],
                        [15, 15],
                        [5, 15],
                    ],
                ],
            ],
            'difference'
        );
        const feature: Feature = {
            id: 'a',
            name: '',
            kind: 'area-water',
            layerId: 'water',
            geometry: { type: 'polygon', polygons },
        };
        expect(polygons[0]).toHaveLength(2);
        expect(hitTestFeature(feature, { x: 2, y: 2 }, 0.1)).toBe(true);
        expect(hitTestFeature(feature, { x: 10, y: 10 }, 0.1)).toBe(false);
        const moved = translateFeature(feature, 100, 200);
        expect(hitTestFeature(moved, { x: 102, y: 202 }, 0.1)).toBe(true);
        expect(feature.geometry).not.toEqual(moved.geometry);
    });
    it('uses the same closed Bezier contour for drawing, hit testing, clipping and bounds', () => {
        const geometry: Extract<Geometry, { type: 'polygon' }> = {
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
        const feature: Feature = { id: 'curved', name: '', kind: 'area-park', layerId: 'terrain', geometry };
        const path = geometryPath(geometry);
        expect(path.match(/C/g)).toHaveLength(4);
        expect(path.endsWith('0 0 Z')).toBe(true);
        const contour = polygonGeometry(geometry, 0.1);
        expect(contour[0][0].length).toBeGreaterThan(100);
        expect(Math.min(...contour[0][0].map(p => p[1]))).toBeCloseTo(-2.5, 2);
        expect(hitTestFeature(feature, { x: 10, y: -2 }, 0.01)).toBe(true);
        expect(hitTestFeature(feature, { x: 10, y: -3 }, 0.01)).toBe(false);
        expect(geometryBounds(feature).minY).toBeLessThan(-2.5);
        const clipped = combinePolygons(
            contour,
            [
                [
                    [
                        [9, -4],
                        [11, -4],
                        [11, -1],
                        [9, -1],
                    ],
                ],
            ],
            'difference'
        );
        expect(
            hitTestFeature({ ...feature, geometry: { type: 'polygon', polygons: clipped } }, { x: 10, y: -2 }, 0.01)
        ).toBe(false);
    });
    it('retains independent outer rings and holes when sampling curved polygons', () => {
        const geometry: Extract<Geometry, { type: 'polygon' }> = {
            type: 'polygon',
            curve: 'bezier',
            polygons: [
                [
                    [
                        [0, 0],
                        [100, 0],
                        [100, 100],
                        [0, 100],
                    ],
                    [
                        [40, 40],
                        [40, 60],
                        [60, 60],
                        [60, 40],
                    ],
                ],
            ],
        };
        const feature: Feature = { id: 'curved-hole', name: '', kind: 'area-park', layerId: 'terrain', geometry };
        expect(polygonGeometry(geometry)[0]).toHaveLength(2);
        expect(hitTestFeature(feature, { x: 20, y: 50 }, 0.1)).toBe(true);
        expect(hitTestFeature(feature, { x: 50, y: 50 }, 0.1)).toBe(false);
    });
    it('resolves self-crossing curved areas with the same nonzero winding as their SVG fill', () => {
        const geometry: Extract<Geometry, { type: 'polygon' }> = {
            type: 'polygon',
            curve: 'bezier',
            polygons: [
                [
                    [
                        [0, -40],
                        [23.5, 32.4],
                        [-38, -12],
                        [38, -12],
                        [-23.5, 32.4],
                    ],
                ],
            ],
        };
        const feature: Feature = { id: 'star', name: '', kind: 'area-park', layerId: 'terrain', geometry };
        const pathBefore = geometryPath(geometry);
        const contours = polygonGeometry(geometry);
        expect(contours).toHaveLength(1);
        expect(contours[0]).toHaveLength(1);
        expect(hitTestFeature(feature, { x: 0, y: 0 }, 0.1)).toBe(true);
        expect(hitTestFeature(feature, { x: 39, y: 30 }, 0.1)).toBe(false);
        expect(geometryPath(geometry)).toBe(pathBefore);
        expect(pathBefore.match(/C/g)).toHaveLength(5);
        const removed = combinePolygons(
            contours,
            [
                [
                    [
                        [-1, -1],
                        [1, -1],
                        [1, 1],
                        [-1, 1],
                    ],
                ],
            ],
            'difference'
        );
        expect(
            hitTestFeature({ ...feature, geometry: { type: 'polygon', polygons: removed } }, { x: 0, y: 0 }, 0.1)
        ).toBe(false);
    });
    it('moves every explicit name label with its object and preserves hidden labels', () => {
        const feature: Feature = {
            id: 'named',
            name: 'Park',
            kind: 'area-park',
            layerId: 'terrain',
            geometry: {
                type: 'polygon',
                polygons: [
                    [
                        [
                            [0, 0],
                            [10, 0],
                            [0, 10],
                        ],
                    ],
                ],
            },
            labels: [{ id: 'label', position: { x: 4, y: 5 }, rotation: 12 }],
        };
        expect(translateFeature(feature, 10, 20).labels).toEqual([
            { id: 'label', position: { x: 14, y: 25 }, rotation: 12 },
        ]);
        expect(feature.labels![0].position).toEqual({ x: 4, y: 5 });
        expect(translateFeature({ ...feature, labels: [] }, 10, 20).labels).toEqual([]);
    });
    it('handles large world coordinates with tiny edge jitter in combinePolygons and clipPolygons', () => {
        const bx = 1756365.7899127123;
        const by = 857957.0470634339;
        const a: number[][][][] = [
            [
                [
                    [bx, by],
                    [bx + 100, by],
                    [bx + 100, by + 100],
                    [bx, by + 100],
                ],
            ],
        ];
        const b: number[][][][] = [
            [
                [
                    [bx + 1e-10, by - 1e-10],
                    [bx + 50, by + 1e-10],
                    [bx + 50, by + 100],
                    [bx, by + 100 - 1e-10],
                ],
            ],
        ];
        const union = combinePolygons(a, b, 'union');
        const diff = combinePolygons(a, b, 'difference');
        const inter = combinePolygons(a, b, 'intersection');
        const clipped = clipPolygons(a, { minX: bx + 20, minY: by, maxX: bx + 80, maxY: by + 100 });
        expect(union.length).toBeGreaterThan(0);
        expect(diff.length).toBeGreaterThan(0);
        expect(inter.length).toBeGreaterThan(0);
        expect(clipped.length).toBeGreaterThan(0);
        const areaOf = (mp: number[][][][]) =>
            mp.reduce(
                (sum, poly) =>
                    sum +
                    poly.reduce((ps, ring, rIdx) => {
                        let s = 0;
                        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
                            s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
                        }
                        return ps + (rIdx === 0 ? Math.abs(s) : -Math.abs(s)) * 0.5;
                    }, 0),
                0
            );
        expect(areaOf(union)).toBeCloseTo(10000, 1);
        expect(areaOf(diff)).toBeCloseTo(5000, 1);
        expect(areaOf(inter)).toBeCloseTo(5000, 1);
        expect(areaOf(clipped)).toBeCloseTo(6000, 1);
    });
});
