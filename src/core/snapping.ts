import { polygonGeometry, riverPolygons, sampleGeometry } from './geometry';
import type { Feature, Point } from './model';

export interface SnapResult {
    point: Point;
    type: 'vertex' | 'edge';
    featureId: string;
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const nearestOnSegment = (point: Point, a: Point, b: Point): Point => {
    const dx = b.x - a.x,
        dy = b.y - a.y,
        length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0;
    return { x: a.x + t * dx, y: a.y + t * dy };
};

/** Callers pass visible candidates and a world-space tolerance derived from screen pixels. */
export function snapPoint(point: Point, features: Feature[], tolerance: number): SnapResult | null {
    if (!Number.isFinite(tolerance) || tolerance <= 0) return null;
    let vertex: SnapResult | null = null,
        edge: SnapResult | null = null;
    let vertexDistance = tolerance,
        edgeDistance = tolerance;
    const considerVertex = (p: Point, featureId: string) => {
        const d = distance(point, p);
        if (d <= vertexDistance) {
            vertexDistance = d;
            vertex = { point: { x: p.x, y: p.y }, type: 'vertex', featureId };
        }
    };
    const considerPath = (points: Point[], closed: boolean, featureId: string) => {
        for (let i = closed ? 0 : 1; i < points.length; i++) {
            const a = points[(i + points.length - 1) % points.length],
                b = points[i];
            const p = nearestOnSegment(point, a, b),
                d = distance(point, p);
            if (d <= edgeDistance) {
                edgeDistance = d;
                edge = { point: p, type: 'edge', featureId };
            }
        }
    };
    for (const feature of features) {
        const g = feature.geometry;
        if (g.type === 'text') continue;
        if (g.type === 'polygon') {
            for (const polygon of g.polygons)
                for (const ring of polygon) for (const [x, y] of ring) considerVertex({ x, y }, feature.id);
            for (const polygon of polygonGeometry(g, tolerance / 4))
                for (const ring of polygon)
                    considerPath(
                        ring.map(([x, y]) => ({ x, y })),
                        true,
                        feature.id
                    );
        } else if (feature.kind === 'area-water') {
            // River authors edit a centreline, but the visible resource boundary is its bank.
            for (const polygon of riverPolygons(feature))
                for (const ring of polygon) {
                    const points = ring.map(([x, y]) => ({ x, y }));
                    for (const i of [0, points.length / 2 - 1, points.length / 2, points.length - 1])
                        if (points[i]) considerVertex(points[i], feature.id);
                    considerPath(points, true, feature.id);
                }
        } else {
            const vertices = g.type === 'bezier' ? g.anchors : g.points;
            for (const p of vertices) considerVertex(p, feature.id);
            considerPath(sampleGeometry(g, tolerance / 4), false, feature.id);
        }
    }
    return vertex ?? edge;
}
