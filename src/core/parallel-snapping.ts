import { polygonGeometry, riverPolygons, sampleGeometry, simplifyPoints } from './geometry';
import { BUILDING_STROKE_WIDTH, DEFAULT_LINE_WIDTHS } from './feature-width';
import type { Feature, Point } from './model';

export interface ParallelSnapResult {
    type: 'parallel';
    point: Point;
    featureId: string;
    referencePoint: Point;
    direction: Point;
    offset: number;
    leadIn: Point | null;
    /** Identifies one independent contour; never bridge polygon holes or disconnected rings. */
    pathId?: string;
    /** Signed offset relative to the contour's authored direction. */
    side?: number;
}

type Source = Pick<Feature, 'kind' | 'riverWidth'>;
const EPS = 1e-7;
const finite = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);
const width = (source: Source) =>
    source.kind === 'area-water'
        ? Math.max(0.5, Number.isFinite(source.riverWidth) ? source.riverWidth! : 8)
        : (DEFAULT_LINE_WIDTHS[source.kind] ?? 0);

/** Extra search reach beyond a target's own bounds, including the drawing's visible half-width. */
export function parallelSnapRadius(source: Source): number {
    const sourceWidth = width(source);
    return sourceWidth / 2 + Math.max(0.5, sourceWidth / 4);
}

interface Segment {
    a: Point;
    b: Point;
    length: number;
    direction: Point;
}
interface Path {
    id: string;
    points: Point[];
    closed: boolean;
    targetRadius: number;
}
const pointDistance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const SAMPLE_STEP = 0.25;

function featurePaths(feature: Feature, step = SAMPLE_STEP): Path[] {
    const geometry = feature.geometry;
    if (geometry.type === 'text') return [];
    if (geometry.type === 'polygon' || feature.kind === 'area-water') {
        const polygons = geometry.type === 'polygon' ? polygonGeometry(geometry, step) : riverPolygons(feature);
        return polygons.flatMap((polygon, pi) =>
            polygon.map((ring, ri) => ({
                id: `${geometry.type === 'polygon' ? 'polygon' : 'river'}:${pi}:${ri}`,
                points: ring.map(([x, y]) => ({ x, y })),
                closed: true,
                targetRadius: feature.kind === 'building' ? BUILDING_STROKE_WIDTH / 2 : 0,
            }))
        );
    }
    return [{ id: 'line', points: sampleGeometry(geometry, step), closed: false, targetRadius: width(feature) / 2 }];
}

/** The caller supplies visible candidates and a tolerance measured in world coordinates. */
export function snapParallel(
    point: Point,
    features: Feature[],
    tolerance: number,
    source: Source,
    previous?: Point
): ParallelSnapResult | null {
    if (!Number.isFinite(tolerance) || tolerance <= 0 || !finite(point) || (previous && !finite(previous))) return null;
    const sourceRadius = parallelSnapRadius(source);
    let best: ParallelSnapResult | null = null,
        bestDistance = tolerance;

    const considerPath = ({ points, closed, id: pathId, targetRadius }: Path, feature: Feature) => {
        const segments: Segment[] = [];
        for (let i = closed ? 0 : 1; i < points.length; i++) {
            const a = points[(i + points.length - 1) % points.length],
                b = points[i];
            if (!finite(a) || !finite(b)) continue;
            const dx = b.x - a.x,
                dy = b.y - a.y,
                length = Math.hypot(dx, dy);
            if (length <= EPS) continue;
            segments.push({ a, b, length, direction: { x: dx / length, y: dy / length } });
        }
        for (let index = 0; index < segments.length; index++) {
            const segment = segments[index],
                u = segment.direction,
                n = { x: -u.y, y: u.x },
                projection = Math.max(
                    0,
                    Math.min(segment.length, (point.x - segment.a.x) * u.x + (point.y - segment.a.y) * u.y)
                );
            // Clamp to the actual path. At a curved extremum the closest point can
            // be a shared sample endpoint rather than either segment's interior.
            const referencePoint = {
                    x: segment.a.x + projection * u.x,
                    y: segment.a.y + projection * u.y,
                },
                signedDistance = (point.x - referencePoint.x) * n.x + (point.y - referencePoint.y) * n.y,
                previousDistance = previous
                    ? (previous.x - referencePoint.x) * n.x + (previous.y - referencePoint.y) * n.y
                    : signedDistance,
                side = Math.sign(Math.abs(signedDistance) > EPS ? signedDistance : previousDistance) || 1,
                offset = sourceRadius + targetRadius,
                snapped = {
                    x: referencePoint.x + side * offset * n.x,
                    y: referencePoint.y + side * offset * n.y,
                },
                d = Math.hypot(point.x - snapped.x, point.y - snapped.y);
            if (d > bestDistance || previousDistance * side < -EPS) continue;
            const advance = previous ? (snapped.x - previous.x) * u.x + (snapped.y - previous.y) * u.y : 0,
                along = Math.abs(advance),
                approach = Math.abs(previousDistance - side * offset),
                continuing = !previous || approach <= Math.min(offset * 0.15, tolerance * 0.1);
            // Keep crossings and short perpendicular approaches under ordinary point snapping.
            // Existing parallel spans also accept tiny or repeated samples, including
            // the small normal error caused by changing tangents on sampled curves.
            if (!continuing && along <= Math.max(offset, tolerance / 2, approach * 0.35)) continue;
            const forward = advance >= 0 ? 1 : -1,
                direction = { x: u.x * forward, y: u.y * forward };
            let leadIn: Point | null = null;
            if (!continuing) {
                let available = forward > 0 ? projection : segment.length - projection;
                // Samples on one curve can be very short. Follow the same aligned run to
                // bound the transition, rather than treating every sample as a new corner.
                for (let count = 1; count < segments.length; count++) {
                    const nextIndex = index - forward * count;
                    if (!closed && (nextIndex < 0 || nextIndex >= segments.length)) break;
                    const next = segments[(nextIndex + segments.length) % segments.length];
                    if (next.direction.x * u.x + next.direction.y * u.y < 0.98) break;
                    available += next.length;
                }
                const length = Math.min(
                    along * 0.45,
                    Math.max(offset * 3, tolerance * 2, approach * 0.75) + along * 0.15,
                    available
                );
                if (length <= EPS) continue;
                leadIn = { x: snapped.x - length * direction.x, y: snapped.y - length * direction.y };
            }
            bestDistance = d;
            best = {
                type: 'parallel',
                point: snapped,
                featureId: feature.id,
                referencePoint,
                direction,
                offset,
                leadIn,
                pathId,
                side,
            };
        }
    };

    for (const feature of features) for (const path of featurePaths(feature)) considerPath(path, feature);
    return best;
}

/** Offset join at an interior contour vertex. Outer bends follow a round corner;
 * inner bends intersect their offset edges, so neither shortcut crosses the target. */
function offsetJoin(previous: Point, point: Point, next: Point, offset: number, side: number): Point[] | null {
    const beforeLength = pointDistance(previous, point),
        afterLength = pointDistance(point, next);
    if (beforeLength <= EPS || afterLength <= EPS) return null;
    const a = { x: (point.x - previous.x) / beforeLength, y: (point.y - previous.y) / beforeLength },
        b = { x: (next.x - point.x) / afterLength, y: (next.y - point.y) / afterLength },
        cross = a.x * b.y - a.y * b.x,
        dot = a.x * b.x + a.y * b.y,
        normalA = { x: -a.y * side, y: a.x * side },
        normalB = { x: -b.y * side, y: b.x * side };
    if (cross * side < -EPS || dot < -0.999) {
        const start = Math.atan2(normalA.y, normalA.x);
        let angle = Math.atan2(cross, dot);
        if (dot < -0.999 && Math.abs(cross) < EPS) angle = -side * Math.PI;
        const count = Math.max(1, Math.ceil(Math.abs(angle) / (Math.PI / 36)));
        return Array.from({ length: count + 1 }, (_, i) => ({
            x: point.x + Math.cos(start + (angle * i) / count) * offset,
            y: point.y + Math.sin(start + (angle * i) / count) * offset,
        }));
    }
    const denominator = 1 + dot;
    if (denominator <= EPS) return null;
    const delta = {
        x: ((normalA.x + normalB.x) * offset) / denominator,
        y: ((normalA.y + normalB.y) * offset) / denominator,
    };
    if (Math.hypot(delta.x, delta.y) > offset * 8) return null;
    return [{ x: point.x + delta.x, y: point.y + delta.y }];
}

/** Trace the same offset contour between two authored parallel placements.
 * The caller pins the returned samples instead of automatically smoothing across them. */
export function parallelRoute(
    previous: ParallelSnapResult,
    next: ParallelSnapResult,
    features: Feature[],
    source: Source,
    step = SAMPLE_STEP
): Point[] | null {
    if (
        previous.featureId !== next.featureId ||
        !previous.pathId ||
        previous.pathId !== next.pathId ||
        !previous.side ||
        previous.side !== next.side ||
        Math.abs(previous.offset - next.offset) > EPS ||
        !finite(previous.point) ||
        !finite(next.point) ||
        !finite(previous.referencePoint) ||
        !finite(next.referencePoint) ||
        !Number.isFinite(step) ||
        step <= 0
    )
        return null;
    const feature = features.find(feature => feature.id === next.featureId),
        path = feature && featurePaths(feature, step).find(path => path.id === next.pathId);
    if (!path || Math.abs(parallelSnapRadius(source) + path.targetRadius - next.offset) > EPS) return null;
    const points = path.points.filter(
        (point, index, all) => finite(point) && (!index || pointDistance(point, all[index - 1]) > EPS)
    );
    if (path.closed && points.length > 1 && pointDistance(points[0], points.at(-1)!) <= EPS) points.pop();
    if (points.length < 2) return null;
    const positions = [0];
    for (let i = 1; i < points.length; i++) positions.push(positions[i - 1] + pointDistance(points[i - 1], points[i]));
    const total = positions.at(-1)! + (path.closed ? pointDistance(points.at(-1)!, points[0]) : 0);
    const project = (point: Point) => {
        let closest = Infinity,
            position = 0;
        for (let i = 0; i < (path.closed ? points.length : points.length - 1); i++) {
            const a = points[i],
                b = points[(i + 1) % points.length],
                length = pointDistance(a, b),
                t = Math.max(
                    0,
                    Math.min(1, ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / (length * length))
                ),
                d = pointDistance(point, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
            if (d < closest) {
                closest = d;
                position = positions[i] + length * t;
            }
        }
        return position;
    };
    let start = project(previous.referencePoint),
        end = project(next.referencePoint),
        reverse = false;
    if (path.closed) {
        const forward = (end - start + total) % total;
        if (forward > total / 2) {
            [start, end] = [end, start];
            reverse = true;
        }
        if (end < start) end += total;
    } else if (end < start) {
        [start, end] = [end, start];
        reverse = true;
    }
    const nodes: { point: Point; at: number; endpoint?: boolean }[] = [
        { point: reverse ? next.point : previous.point, at: start, endpoint: true },
    ];
    const trims: { start: number; end: number; center: number }[] = [];
    const first = path.closed ? 0 : 1,
        last = path.closed ? points.length : points.length - 1;
    for (let cycle = 0; cycle < (path.closed ? 2 : 1); cycle++) {
        for (let i = first; i < last; i++) {
            const at = positions[i] + cycle * total;
            if (at <= start + EPS || at >= end - EPS) continue;
            const before = points[(i + points.length - 1) % points.length],
                point = points[i],
                after = points[(i + 1) % points.length],
                join = offsetJoin(before, point, after, next.offset, next.side);
            if (!join) return null;
            const beforeLength = pointDistance(before, point),
                afterLength = pointDistance(point, after),
                ax = (point.x - before.x) / beforeLength,
                ay = (point.y - before.y) / beforeLength,
                bx = (after.x - point.x) / afterLength,
                by = (after.y - point.y) / afterLength,
                cross = ax * by - ay * bx,
                dot = ax * bx + ay * by;
            if (cross * next.side > EPS && 1 + dot > EPS) {
                // The miter replaces the ends of both adjacent offset edges.
                // Removing their short samples avoids an inward overshoot and return.
                const trim = (next.offset * Math.abs(cross)) / (1 + dot);
                trims.push({ start: at - trim, end: at + trim, center: at });
            }
            for (const point of join) nodes.push({ point, at });
        }
    }
    const endpoint = reverse ? previous.point : next.point;
    nodes.push({ point: endpoint, at: end, endpoint: true });
    trims.sort((a, b) => a.start - b.start);
    let trimIndex = 0,
        active: typeof trims = [];
    const result: Point[] = [];
    for (const node of nodes) {
        while (trimIndex < trims.length && trims[trimIndex].start < node.at - EPS) active.push(trims[trimIndex++]);
        active = active.filter(trim => trim.end > node.at + EPS);
        if (!node.endpoint && active.some(trim => Math.abs(node.at - trim.center) > EPS)) continue;
        if (!result.length || pointDistance(result.at(-1)!, node.point) > EPS) result.push(node.point);
    }
    if (reverse) result.reverse();
    return simplifyPoints(result, Math.min(0.01, step * 0.05));
}
