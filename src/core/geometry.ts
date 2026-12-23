import polygonClipping, { type MultiPolygon as ClippingMultiPolygon } from 'polygon-clipping';
import RBush from 'rbush';
import { DEFAULT_LINE_WIDTHS } from './feature-width';
import type { Anchor, CurveHandles, Feature, Geometry, MultiPolygon, Point } from './model';

export interface Bounds {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}
const ZERO = { x: 0, y: 0 };
const EPS = 1e-9;
export const formatCoordinate = (n: number) => Number(n.toFixed(5)).toString();
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const coords = (p: Point, offset: Point) => `${formatCoordinate(p.x - offset.x)} ${formatCoordinate(p.y - offset.y)}`;
export const intersectsBounds = (a: Bounds, b: Bounds) =>
    a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

export function segmentDistance(p: Point, a: Point, b: Point) {
    const dx = b.x - a.x,
        dy = b.y - a.y,
        length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** Iterative RDP preserves original coordinates and endpoints, including very long strokes. */
export function simplifyPoints(input: Point[], tolerance = 0.5): Point[] {
    const points = input.filter(
        (p, i) => Number.isFinite(p.x) && Number.isFinite(p.y) && (!i || distance(p, input[i - 1]) > EPS)
    );
    if (points.length < 3) return points.map(p => ({ ...p }));
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const stack = [[0, points.length - 1]];
    while (stack.length) {
        const [start, end] = stack.pop()!;
        let max = tolerance,
            index = -1;
        for (let i = start + 1; i < end; i++) {
            const d = segmentDistance(points[i], points[start], points[end]);
            if (d > max) {
                max = d;
                index = i;
            }
        }
        if (index !== -1) {
            keep[index] = 1;
            stack.push([start, index], [index, end]);
        }
    }
    return points.filter((_, i) => keep[i]).map(p => ({ ...p }));
}

export interface Cubic {
    start: Point;
    c1: Point;
    c2: Point;
    end: Point;
}
export interface CurveSegment extends Cubic {
    index: number;
    poly?: number;
    ring?: number;
    /** Shared quadratic-equivalent control; moving it preserves the cubic residual. */
    control: Point;
}
/**
 * Centripetal Catmull–Rom (alpha=1/2), converted to local cubic handles.
 * https://www.cemyuksel.com/research/catmullrom_param/catmullrom_cad.pdf
 * Incoming/outgoing handles share a tangent but use their own knot intervals.
 * Only explicitly automatic points change; legacy/manual anchors remain identical.
 */
export function resolveBezierAnchors(anchors: Anchor[]): Anchor[] {
    if (!anchors.some(anchor => anchor.auto === true)) return anchors;
    return anchors.map((anchor, index) => {
        if (anchor.auto !== true) return anchor;
        const previous = anchors[Math.max(0, index - 1)],
            next = anchors[Math.min(anchors.length - 1, index + 1)];
        const before = { x: anchor.x - previous.x, y: anchor.y - previous.y },
            after = { x: next.x - anchor.x, y: next.y - anchor.y };
        const previousLength = Math.hypot(before.x, before.y),
            nextLength = Math.hypot(after.x, after.y);
        const zero = () => ({ x: 0, y: 0 });
        if (index === 0 || index === anchors.length - 1) {
            // Linear extrapolation of a virtual endpoint keeps the end tangent
            // on the adjacent chord and does not move any earlier stable join.
            const chord = index === 0 ? after : before;
            const length = index === 0 ? nextLength : previousLength;
            const out = length <= EPS ? zero() : { x: chord.x / 3, y: chord.y / 3 };
            return { ...anchor, in: { x: -out.x, y: -out.y }, out };
        }
        // A collapsed span must also have collapsed handles, otherwise repeated
        // clicks could form a loop. The noncollapsed side uses its own chord.
        if (previousLength <= EPS || nextLength <= EPS) {
            return {
                ...anchor,
                in: previousLength <= EPS ? zero() : { x: -before.x / 3, y: -before.y / 3 },
                out: nextLength <= EPS ? zero() : { x: after.x / 3, y: after.y / 3 },
            };
        }
        const a = Math.sqrt(previousLength),
            b = Math.sqrt(nextLength),
            sum = a + b;
        // This weighted form equals before/a - (before+after)/(a+b) + after/b,
        // avoiding cancellation between large nearly equal terms on uneven spans.
        const tangent = {
            x: (before.x / a) * (b / sum) + (after.x / b) * (a / sum),
            y: (before.y / a) * (b / sum) + (after.y / b) * (a / sum),
        };
        return {
            ...anchor,
            in: { x: (-tangent.x * a) / 3, y: (-tangent.y * a) / 3 },
            out: { x: (tangent.x * b) / 3, y: (tangent.y * b) / 3 },
        };
    });
}

/** Recompute authored curves from their nodes, retaining explicitly straight geometry. */
export function withAutomaticCurvature<T extends Geometry>(geometry: T): T {
    if (geometry.type === 'bezier') {
        const curved = geometry.anchors.some(
            anchor =>
                anchor.auto === true ||
                anchor.in.x !== 0 ||
                anchor.in.y !== 0 ||
                anchor.out.x !== 0 ||
                anchor.out.y !== 0
        );
        if (!curved) return geometry;
        return {
            ...geometry,
            anchors: resolveBezierAnchors(geometry.anchors.map(anchor => ({ ...anchor, auto: true, mode: 'smooth' }))),
        };
    }
    if (geometry.type === 'polygon' && geometry.curve === 'bezier') {
        const next: Extract<Geometry, { type: 'polygon' }> = { ...geometry };
        delete next.curveHandles;
        return next as T;
    }
    return geometry;
}

export function cubicSegments(geometry: Geometry): Cubic[] {
    if (geometry.type === 'polygon')
        return geometry.curve === 'bezier' ? polygonCurveRings(geometry).flatMap(polygon => polygon.flat()) : [];
    if (geometry.type === 'bezier') {
        const anchors = resolveBezierAnchors(geometry.anchors);
        return anchors.slice(1).map((b, i) => {
            const a = anchors[i];
            return {
                start: a,
                c1: { x: a.x + a.out.x, y: a.y + a.out.y },
                c2: { x: b.x + b.in.x, y: b.y + b.in.y },
                end: b,
            };
        });
    }
    if (geometry.type !== 'freeform') return [];
    const p = geometry.points,
        smoothing = Math.max(0, Math.min(1, geometry.smoothing));
    return p.slice(1).map((end, i) => {
        const s = end.linear ? 0 : smoothing,
            start = p[i],
            prev = p[Math.max(0, i - 1)],
            next = p[Math.min(p.length - 1, i + 2)];
        const line1 = { x: start.x + (end.x - start.x) / 3, y: start.y + (end.y - start.y) / 3 };
        const line2 = { x: end.x - (end.x - start.x) / 3, y: end.y - (end.y - start.y) / 3 };
        return {
            start,
            end,
            c1: {
                x: line1.x * (1 - s) + (start.x + (end.x - prev.x) / 6) * s,
                y: line1.y * (1 - s) + (start.y + (end.y - prev.y) / 6) * s,
            },
            c2: {
                x: line2.x * (1 - s) + (end.x - (next.x - start.x) / 6) * s,
                y: line2.y * (1 - s) + (end.y - (next.y - start.y) / 6) * s,
            },
        };
    });
}

const ringArea = (ring: number[][]) =>
    ring.reduce((area, p, i) => {
        const q = ring[(i + 1) % ring.length];
        return area + p[0] * q[1] - q[0] * p[1];
    }, 0) / 2;
export function normalizePolygons(polygons: MultiPolygon): MultiPolygon {
    return polygons
        .map(polygon =>
            polygon
                .map((ring, index) => {
                    const clean = ring
                        .filter((p, i) => !i || p[0] !== ring[i - 1][0] || p[1] !== ring[i - 1][1])
                        .map(p => [p[0], p[1]]);
                    if (clean.length > 1 && clean[0][0] === clean.at(-1)![0] && clean[0][1] === clean.at(-1)![1])
                        clean.pop();
                    if (ringArea(clean) > 0 !== (index === 0)) clean.reverse();
                    return clean;
                })
                .filter(ring => ring.length >= 3)
        )
        .filter(polygon => polygon.length > 0);
}

/** Resolve cyclic tangents in source order, keeping source indices through cleanup. */
function closedRingAnchors(ring: number[][], handles?: CurveHandles[]): Anchor[] {
    const anchors: Anchor[] = ring.flatMap(([x, y], i) =>
        i && x === ring[i - 1][0] && y === ring[i - 1][1]
            ? []
            : [
                  {
                      x,
                      y,
                      id: String(i),
                      auto: !handles,
                      in: handles?.[i]?.in ?? { x: 0, y: 0 },
                      out: handles?.[i]?.out ?? { x: 0, y: 0 },
                      mode: 'smooth' as const,
                  },
              ]
    );
    if (anchors.length > 1 && anchors[0].x === anchors.at(-1)!.x && anchors[0].y === anchors.at(-1)!.y) anchors.pop();
    if (anchors.length < 3) return [];
    return resolveBezierAnchors([anchors.at(-1)!, ...anchors, anchors[0]]).slice(1, -1);
}

/** Reuse the open-curve tangent rule with cyclic neighbours at the seam. */
function closedRingSegments(ring: number[][], handles?: CurveHandles[]): Cubic[] {
    const anchors = closedRingAnchors(ring, handles);
    return anchors.map((start, i) => {
        const end = anchors[(i + 1) % anchors.length];
        return {
            start,
            end,
            c1: { x: start.x + start.out.x, y: start.y + start.out.y },
            c2: { x: end.x + end.in.x, y: end.y + end.in.y },
        };
    });
}

/** Normalize rendered winding without reordering controls in editable source. */
function polygonCurveRings(geometry: Extract<Geometry, { type: 'polygon' }>): Cubic[][][] {
    return geometry.polygons
        .map((polygon, pi) =>
            polygon
                .map((ring, ri) => {
                    const segments = closedRingSegments(ring, geometry.curveHandles?.[pi]?.[ri]);
                    return ringArea(ring) > 0 !== (ri === 0)
                        ? segments.reverse().map(s => ({ start: s.end, c1: s.c2, c2: s.c1, end: s.start }))
                        : segments;
                })
                .filter(segments => segments.length >= 3)
        )
        .filter(polygon => polygon.length > 0);
}

/** Complete per-vertex relative handles, aligned with the unmodified source rings. */
export function resolvePolygonCurveHandles(geometry: Extract<Geometry, { type: 'polygon' }>): CurveHandles[][][] {
    return geometry.polygons.map((polygon, pi) =>
        polygon.map((ring, ri) => {
            const resolved = closedRingAnchors(ring, geometry.curveHandles?.[pi]?.[ri]);
            const byIndex = new Map(resolved.map(anchor => [Number(anchor.id), anchor]));
            const byPosition = new Map(resolved.map(anchor => [`${anchor.x},${anchor.y}`, anchor]));
            return ring.map(([x, y], i) => {
                const anchor = byIndex.get(i) ?? byPosition.get(`${x},${y}`);
                return { in: { ...(anchor?.in ?? ZERO) }, out: { ...(anchor?.out ?? ZERO) } };
            });
        })
    );
}

const sharedControl = (s: Cubic): Point => ({
    x: (3 * (s.c1.x + s.c2.x) - s.start.x - s.end.x) / 4,
    y: (3 * (s.c1.y + s.c2.y) - s.start.y - s.end.y) / 4,
});

/** One editable control per pair of anchors, including polygon closing edges and holes. */
export function curveSegments(geometry: Geometry): CurveSegment[] {
    if (geometry.type === 'bezier')
        return cubicSegments(geometry).map((s, index) => ({ ...s, index, control: sharedControl(s) }));
    if (geometry.type !== 'polygon' || geometry.curve !== 'bezier') return [];
    return geometry.polygons.flatMap((polygon, poly) =>
        polygon.flatMap((ring, ri) =>
            closedRingSegments(ring, geometry.curveHandles?.[poly]?.[ri]).map(s => ({
                ...s,
                index: Number((s.start as Anchor).id),
                poly,
                ring: ri,
                control: sharedControl(s),
            }))
        )
    );
}

/** Move only this segment's two cubic controls; retain its original nonquadratic shape. */
export function moveCurveControl<T extends Geometry>(
    geometry: T,
    index: number,
    point: Point,
    poly?: number,
    ring?: number
): T {
    const segment = curveSegments(geometry).find(s => s.index === index && s.poly === poly && s.ring === ring);
    if (!segment) return geometry;
    const next = structuredClone(geometry),
        dx = (2 * (point.x - segment.control.x)) / 3,
        dy = (2 * (point.y - segment.control.y)) / 3;
    if (next.type === 'bezier') {
        next.anchors = resolveBezierAnchors(next.anchors);
        const a = next.anchors[index],
            b = next.anchors[index + 1];
        a.auto = b.auto = false;
        a.out = { x: a.out.x + dx, y: a.out.y + dy };
        b.in = { x: b.in.x + dx, y: b.in.y + dy };
    } else if (next.type === 'polygon' && poly !== undefined && ring !== undefined) {
        next.curveHandles = resolvePolygonCurveHandles(next);
        const handles = next.curveHandles[poly][ring],
            endIndex = Number((segment.end as Anchor).id);
        handles[index].out = { x: handles[index].out.x + dx, y: handles[index].out.y + dy };
        handles[endIndex].in = { x: handles[endIndex].in.x + dx, y: handles[endIndex].in.y + dy };
    }
    return next;
}

function sampleCubics(first: Point, segments: Cubic[], step: number): Point[] {
    const result: Point[] = [{ x: first.x, y: first.y }];
    for (const c of segments) {
        const length = distance(c.start, c.c1) + distance(c.c1, c.c2) + distance(c.c2, c.end);
        const count = Math.max(1, Math.min(4096, Math.ceil(length / Math.max(0.1, step))));
        for (let i = 1; i <= count; i++) {
            const t = i / count,
                u = 1 - t;
            result.push({
                x: u * u * u * c.start.x + 3 * u * u * t * c.c1.x + 3 * u * t * t * c.c2.x + t * t * t * c.end.x,
                y: u * u * u * c.start.y + 3 * u * u * t * c.c1.y + 3 * u * t * t * c.c2.y + t * t * t * c.end.y,
            });
        }
    }
    return result;
}

/** Actual filled contours, for clipping and boolean operations as well as hit testing. */
export function polygonGeometry(geometry: Extract<Geometry, { type: 'polygon' }>, step = 0.5): MultiPolygon {
    if (geometry.curve !== 'bezier') return normalizePolygons(geometry.polygons);
    const sampled = normalizePolygons(
        polygonCurveRings(geometry).map(polygon =>
            polygon.map(segments => sampleCubics(segments[0].start, segments, step).map(p => [p.x, p.y]))
        )
    );
    // SVG paints these paths using nonzero winding. Resolve sampled self-crossings
    // with that same rule, so hit testing and brush clipping agree with the fill.
    return sampled.length ? combinePolygons([], sampled, 'union') : [];
}

export function geometryPath(geometry: Geometry, offset: Point = ZERO): string {
    if (geometry.type === 'polygon' && geometry.curve === 'bezier')
        return polygonCurveRings(geometry)
            .flatMap(polygon =>
                polygon.map(
                    segments =>
                        `M${coords(segments[0].start, offset)} ` +
                        segments
                            .map(s => `C${coords(s.c1, offset)} ${coords(s.c2, offset)} ${coords(s.end, offset)}`)
                            .join(' ') +
                        ' Z'
                )
            )
            .join(' ');
    if (geometry.type === 'polygon')
        return normalizePolygons(geometry.polygons)
            .flatMap(p =>
                p.map(
                    ring =>
                        ring.map((p, i) => `${i ? 'L' : 'M'}${coords({ x: p[0], y: p[1] }, offset)}`).join(' ') + ' Z'
                )
            )
            .join(' ');
    if (geometry.type === 'text') return '';
    const first = geometry.type === 'bezier' ? geometry.anchors[0] : geometry.points[0];
    if (!first) return '';
    return (
        `M${coords(first, offset)} ` +
        cubicSegments(geometry)
            .map(s => `C${coords(s.c1, offset)} ${coords(s.c2, offset)} ${coords(s.end, offset)}`)
            .join(' ')
    );
}

export function sampleGeometry(geometry: Geometry, step = 2): Point[] {
    if (geometry.type === 'text') return [{ ...geometry.position }];
    if (geometry.type === 'polygon')
        return polygonGeometry(geometry, step).flatMap(p => p.flatMap(r => r.map(p => ({ x: p[0], y: p[1] }))));
    const first = geometry.type === 'bezier' ? geometry.anchors[0] : geometry.points[0];
    if (!first) return [];
    return sampleCubics(first, cubicSegments(geometry), step);
}

/** A river is authored as a curve; the published result is a filled water polygon. */
export function riverPolygons(feature: Feature): MultiPolygon {
    const points = sampleGeometry(feature.geometry, Math.max(0.5, (feature.riverWidth ?? 8) / 8));
    if (points.length < 2) return [];
    const radius = Math.max(0.25, (feature.riverWidth ?? 8) / 2),
        left: number[][] = [],
        right: number[][] = [];
    for (let i = 0; i < points.length; i++) {
        const prev = points[Math.max(0, i - 1)],
            next = points[Math.min(points.length - 1, i + 1)],
            p = points[i];
        const dx = next.x - prev.x,
            dy = next.y - prev.y,
            len = Math.hypot(dx, dy) || 1;
        left.push([p.x - (dy / len) * radius, p.y + (dx / len) * radius]);
        right.push([p.x + (dy / len) * radius, p.y - (dx / len) * radius]);
    }
    return normalizePolygons([[left.concat(right.reverse())]]);
}

/** Includes the consumer's supported 4× style envelope rather than just default paint. */
export function geometryBounds(feature: Feature): Bounds {
    const g = feature.geometry;
    let points: Point[];
    if (g.type === 'text') {
        const font = (feature.kind === 'label-place-major' ? 12.8 : 4) * 4;
        const lines = g.text.split('\n'),
            w = (Math.max(1, ...lines.map(l => Array.from(l).length)) * font) / 2 + 3,
            h = (font * Math.max(1, lines.length)) / 2 + 3;
        const angle = (g.rotation * Math.PI) / 180,
            c = Math.cos(angle),
            s = Math.sin(angle);
        points = [
            [-w, -h],
            [w, -h],
            [w, h],
            [-w, h],
        ].map(([x, y]) => ({ x: g.position.x + x * c - y * s, y: g.position.y + x * s + y * c }));
    } else if (g.type === 'polygon' && g.curve !== 'bezier') {
        let minX = Infinity,
            minY = Infinity,
            maxX = -Infinity,
            maxY = -Infinity;
        for (const polygon of g.polygons) {
            let validPolygon = false;
            let pMinX = Infinity,
                pMinY = Infinity,
                pMaxX = -Infinity,
                pMaxY = -Infinity;
            for (const ring of polygon) {
                const len = ring.length;
                if (len < 3) continue;
                let distinctCount = 0;
                let prevX = NaN,
                    prevY = NaN;
                let firstX = 0,
                    firstY = 0;
                let rMinX = Infinity,
                    rMinY = Infinity,
                    rMaxX = -Infinity,
                    rMaxY = -Infinity;
                for (let i = 0; i < len; i++) {
                    const x = ring[i][0],
                        y = ring[i][1];
                    if (i > 0 && x === prevX && y === prevY) continue;
                    prevX = x;
                    prevY = y;
                    if (distinctCount === 0) {
                        firstX = x;
                        firstY = y;
                    }
                    distinctCount++;
                    if (x < rMinX) rMinX = x;
                    if (y < rMinY) rMinY = y;
                    if (x > rMaxX) rMaxX = x;
                    if (y > rMaxY) rMaxY = y;
                }
                if (distinctCount > 1 && prevX === firstX && prevY === firstY) distinctCount--;
                if (distinctCount >= 3) {
                    validPolygon = true;
                    if (rMinX < pMinX) pMinX = rMinX;
                    if (rMinY < pMinY) pMinY = rMinY;
                    if (rMaxX > pMaxX) pMaxX = rMaxX;
                    if (rMaxY > pMaxY) pMaxY = rMaxY;
                }
            }
            if (validPolygon) {
                if (pMinX < minX) minX = pMinX;
                if (pMinY < minY) minY = pMinY;
                if (pMaxX > maxX) maxX = pMaxX;
                if (pMaxY > maxY) maxY = pMaxY;
            }
        }
        if (minX === Infinity) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
        const pad =
            feature.kind === 'building'
                ? 0.5
                : feature.kind.startsWith('road-') || feature.kind.startsWith('rail-')
                  ? Math.max(4, (DEFAULT_LINE_WIDTHS[feature.kind] ?? 2) * 2)
                  : 0;
        return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
    } else if (g.type === 'polygon')
        points = g.curve === 'bezier' ? cubicSegments(g).flatMap(s => [s.start, s.c1, s.c2, s.end]) : sampleGeometry(g);
    else {
        const first = g.type === 'bezier' ? g.anchors[0] : g.points[0];
        points = first ? [first, ...cubicSegments(g).flatMap(s => [s.c1, s.c2, s.end])] : [];
    }
    if (!points.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
    for (const p of points) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
    }
    const isRiver = feature.kind === 'area-water' && g.type !== 'polygon';
    const pad = isRiver
        ? (feature.riverWidth ?? 8) / 2 + 1
        : feature.kind === 'building'
          ? 0.5
          : feature.kind.startsWith('road-') || feature.kind.startsWith('rail-')
            ? Math.max(4, (DEFAULT_LINE_WIDTHS[feature.kind] ?? 2) * 2)
            : 0;
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

export function translateFeature(feature: Feature, dx: number, dy: number): Feature {
    const g = feature.geometry,
        p = (v: Point) => ({ ...v, x: v.x + dx, y: v.y + dy });
    const geometry: Geometry =
        g.type === 'bezier'
            ? { ...g, anchors: g.anchors.map(a => ({ ...a, ...p(a) })) }
            : g.type === 'freeform'
              ? { ...g, points: g.points.map(p) }
              : g.type === 'text'
                ? { ...g, position: p(g.position) }
                : { ...g, polygons: g.polygons.map(poly => poly.map(ring => ring.map(([x, y]) => [x + dx, y + dy]))) };
    return {
        ...feature,
        geometry,
        ...(feature.labels
            ? {
                  labels: feature.labels.map(label => ({ ...label, position: p(label.position) })),
              }
            : {}),
    };
}

type PolygonClipOp = 'union' | 'difference' | 'intersection';

function computePolygonOrigin(a: MultiPolygon, b: MultiPolygon): [number, number] {
    let minX = Infinity;
    let minY = Infinity;
    for (const mp of [a, b]) {
        for (const poly of mp) {
            for (const ring of poly) {
                for (const [x, y] of ring) {
                    if (x < minX) minX = x;
                    if (y < minY) minY = y;
                }
            }
        }
    }
    return Number.isFinite(minX) && Number.isFinite(minY) ? [Math.floor(minX), Math.floor(minY)] : [0, 0];
}

function ringShoelaceArea(ring: number[][]): number {
    let area = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    }
    return Math.abs(area) * 0.5;
}

function transformPolygons(mp: MultiPolygon, dx: number, dy: number, snap?: number): MultiPolygon {
    const out: MultiPolygon = [];
    for (const poly of mp) {
        const rings: number[][][] = [];
        for (let rIdx = 0; rIdx < poly.length; rIdx++) {
            const raw = poly[rIdx];
            const ring: number[][] = [];
            for (const [rx, ry] of raw) {
                let x = rx + dx;
                let y = ry + dy;
                if (snap !== undefined) {
                    x = Math.round(x / snap) * snap;
                    y = Math.round(y / snap) * snap;
                }
                const prev = ring[ring.length - 1];
                if (!prev || prev[0] !== x || prev[1] !== y) {
                    ring.push([x, y]);
                }
            }
            while (
                ring.length > 1 &&
                ring[0][0] === ring[ring.length - 1][0] &&
                ring[0][1] === ring[ring.length - 1][1]
            ) {
                ring.pop();
            }
            if (ring.length < 3 || (snap !== undefined && ringShoelaceArea(ring) < 1e-8)) {
                if (rIdx === 0) break;
                continue;
            }
            rings.push(ring);
        }
        if (rings.length > 0) out.push(rings);
    }
    return out;
}

function runPolygonClipping(a: MultiPolygon, b: MultiPolygon, op: PolygonClipOp): MultiPolygon {
    if (op === 'difference') {
        if (!a.length) return [];
        if (!b.length) return normalizePolygons(a);
    } else if (op === 'intersection') {
        if (!a.length || !b.length) return [];
    } else if (!a.length && !b.length) {
        return [];
    }

    const [ox, oy] = computePolygonOrigin(a, b);
    const snapLadder: (number | undefined)[] = [undefined, 1e-3, 1e-2, 0.1];

    for (const snap of snapLadder) {
        const sa = transformPolygons(a, -ox, -oy, snap);
        const sb = transformPolygons(b, -ox, -oy, snap);
        if (op === 'intersection' && (!sa.length || !sb.length)) return [];
        if (op === 'difference') {
            if (!sa.length) return [];
            if (!sb.length) return normalizePolygons(a);
        } else if (op === 'union' && !sa.length && !sb.length) {
            return [];
        }
        try {
            const raw = polygonClipping[op](sa as ClippingMultiPolygon, sb as ClippingMultiPolygon) as MultiPolygon;
            return normalizePolygons(transformPolygons(raw, ox, oy));
        } catch {
            // Retry with progressively coarser local-coordinate quantization when polygon-clipping
            // hits SweepLine / RingOut floating-point degeneracies.
        }
    }

    if (op === 'difference') return normalizePolygons(a);
    if (op === 'union') return normalizePolygons([...a, ...b]);
    return [];
}

export function combinePolygons(a: MultiPolygon, b: MultiPolygon, op: PolygonClipOp): MultiPolygon {
    return runPolygonClipping(a, b, op);
}

function multiPolygonBounds(polygons: MultiPolygon): Bounds | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const poly of polygons) {
        for (const ring of poly) {
            for (const [x, y] of ring) {
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
            }
        }
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

export function clipPolygons(polygons: MultiPolygon, b: Bounds): MultiPolygon {
    if (!polygons.length) return [];
    const bounds = multiPolygonBounds(polygons);
    if (!bounds || !intersectsBounds(bounds, b)) return [];
    if (bounds.minX >= b.minX && bounds.maxX <= b.maxX && bounds.minY >= b.minY && bounds.maxY <= b.maxY) {
        return polygons;
    }
    return combinePolygons(
        polygons,
        [
            [
                [
                    [b.minX, b.minY],
                    [b.maxX, b.minY],
                    [b.maxX, b.maxY],
                    [b.minX, b.maxY],
                ],
            ],
        ],
        'intersection'
    );
}

function insideRing(point: Point, ring: number[][]) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i],
            b = ring[j];
        if (a[1] > point.y !== b[1] > point.y && point.x < ((b[0] - a[0]) * (point.y - a[1])) / (b[1] - a[1]) + a[0])
            inside = !inside;
    }
    return inside;
}
export function hitTestFeature(feature: Feature, point: Point, tolerance = 3): boolean {
    const bounds = geometryBounds(feature);
    if (
        !intersectsBounds(bounds, {
            minX: point.x - tolerance,
            minY: point.y - tolerance,
            maxX: point.x + tolerance,
            maxY: point.y + tolerance,
        })
    )
        return false;
    const g = feature.geometry;
    if (g.type === 'text') {
        // The spatial index deliberately reserves 4× consumer styles; editing hit
        // targets use the actual preview size so a label cannot steal distant clicks.
        const font = feature.kind === 'label-place-major' ? 12.8 : 4,
            lines = g.text.split('\n');
        const halfWidth = (Math.max(1, ...lines.map(line => Array.from(line).length)) * font) / 2 + 0.7;
        const halfHeight = (font * (1 + (lines.length - 1) * 1.2)) / 2 + 0.7;
        const angle = (-g.rotation * Math.PI) / 180,
            dx = point.x - g.position.x,
            dy = point.y - g.position.y;
        return (
            Math.abs(dx * Math.cos(angle) - dy * Math.sin(angle)) <= halfWidth + tolerance &&
            Math.abs(dx * Math.sin(angle) + dy * Math.cos(angle)) <= halfHeight + tolerance
        );
    }
    if (g.type === 'polygon')
        return polygonGeometry(g, Math.max(0.1, tolerance / 2)).some(
            poly =>
                (insideRing(point, poly[0]) && !poly.slice(1).some(r => insideRing(point, r))) ||
                poly.some(r =>
                    r.some(
                        (p, i) =>
                            segmentDistance(
                                point,
                                { x: p[0], y: p[1] },
                                { x: r[(i + 1) % r.length][0], y: r[(i + 1) % r.length][1] }
                            ) <= tolerance
                    )
                )
        );
    const samples = sampleGeometry(g, Math.max(0.25, tolerance / 2)),
        radius = Math.max(tolerance, (feature.riverWidth ?? DEFAULT_LINE_WIDTHS[feature.kind] ?? 0) / 2);
    return samples.some((p, i) => i > 0 && segmentDistance(point, samples[i - 1], p) <= radius);
}

interface IndexedFeature extends Bounds {
    feature: Feature;
}
const INCREMENTAL_INDEX_LIMIT = 64;

export class FeatureIndex {
    private tree = new RBush<IndexedFeature>();
    private items = new Map<string, IndexedFeature>();
    constructor(
        features: Feature[] = [],
        private boundsForFeature: (feature: Feature) => Bounds = geometryBounds
    ) {
        this.reset(features);
    }
    reset(features: Feature[]) {
        this.tree.clear();
        this.items.clear();
        const entries: IndexedFeature[] = [];
        for (const feature of features) {
            const entry: IndexedFeature = { ...this.boundsForFeature(feature), feature };
            this.items.set(feature.id, entry);
            entries.push(entry);
        }
        this.tree.load(entries);
    }
    add(feature: Feature) {
        const existing = this.items.get(feature.id);
        if (existing) this.tree.remove(existing);
        const entry: IndexedFeature = { ...this.boundsForFeature(feature), feature };
        this.items.set(feature.id, entry);
        this.tree.insert(entry);
    }
    remove(id: string) {
        const existing = this.items.get(id);
        if (!existing) return;
        this.tree.remove(existing);
        this.items.delete(id);
    }
    update(feature: Feature) {
        this.add(feature);
    }
    sync(features: Feature[], changedIds: Iterable<string>, removedIds: Iterable<string>) {
        if (!this.items.size) {
            this.reset(features);
            return;
        }
        const changed = Array.isArray(changedIds) ? changedIds : [...changedIds];
        const removed = Array.isArray(removedIds) ? removedIds : [...removedIds];
        if (changed.length + removed.length > INCREMENTAL_INDEX_LIMIT) {
            this.reset(features);
            return;
        }
        if (!changed.length && !removed.length) return;
        const byId = new Map<string, Feature>();
        for (const feature of features) byId.set(feature.id, feature);
        for (const id of removed) this.remove(id);
        for (const id of changed) {
            const feature = byId.get(id);
            if (feature) this.add(feature);
            else this.remove(id);
        }
    }
    search(bounds: Bounds) {
        return this.tree.search(bounds).map(item => item.feature);
    }
}
