import polygonClipping, { type MultiPolygon as ClippingMultiPolygon } from 'polygon-clipping';
import {
    intersectsBounds,
    polygonGeometry,
    riverPolygons,
    sampleGeometry,
    segmentDistance,
    type Bounds,
} from './geometry';
import { featureLabels } from './labels';
import type { Feature, MultiPolygon, Point, Tile } from './model';

export type SelectionMode = 'single' | 'box' | 'lasso';
const EPS = 1e-8;
const asClip = (polygons: MultiPolygon) => polygons as ClippingMultiPolygon;
const samePoint = (a: Point, b: Point) => Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS;

/** Resolve freehand self-crossings with the same nonzero rule as the map fill. */
export function selectionPolygon(points: Point[]): MultiPolygon {
    if (points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return [];
    const ring = points.filter((point, i) => !i || !samePoint(point, points[i - 1]));
    if (ring.length > 1 && samePoint(ring[0], ring.at(-1)!)) ring.pop();
    if (ring.length < 3) return [];
    try {
        return polygonClipping.union([[ring.map(point => [point.x, point.y])]]) as MultiPolygon;
    } catch {
        return [];
    }
}

function bounds(points: Point[], padding = 0): Bounds {
    const result = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const point of points) {
        result.minX = Math.min(result.minX, point.x - padding);
        result.minY = Math.min(result.minY, point.y - padding);
        result.maxX = Math.max(result.maxX, point.x + padding);
        result.maxY = Math.max(result.maxY, point.y + padding);
    }
    return result;
}
const ringPoints = (ring: number[][]): Point[] => ring.map(([x, y]) => ({ x, y }));
const areaPoints = (polygons: MultiPolygon) => polygons.flatMap(polygon => polygon.flatMap(ringPoints));

function inRing(point: Point, ring: number[][]) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i],
            b = ring[j];
        if (a[1] > point.y !== b[1] > point.y && point.x < ((b[0] - a[0]) * (point.y - a[1])) / (b[1] - a[1]) + a[0])
            inside = !inside;
    }
    return inside;
}
const inArea = (point: Point, polygons: MultiPolygon) =>
    polygons.some(polygon => inRing(point, polygon[0]) && !polygon.slice(1).some(ring => inRing(point, ring)));

interface Segment {
    a: Point;
    b: Point;
    bounds: Bounds;
}
const segment = (a: Point, b: Point): Segment => ({ a, b, bounds: bounds([a, b]) });
const areaEdges = (polygons: MultiPolygon): Segment[] =>
    polygons.flatMap(polygon =>
        polygon.flatMap(ring => {
            const points = ringPoints(ring);
            return points.map((point, i) => segment(point, points[(i + 1) % points.length]));
        })
    );
const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function segmentsMeet(first: Segment, second: Segment, tolerance: number) {
    const expanded = {
        minX: first.bounds.minX - tolerance - EPS,
        minY: first.bounds.minY - tolerance - EPS,
        maxX: first.bounds.maxX + tolerance + EPS,
        maxY: first.bounds.maxY + tolerance + EPS,
    };
    if (!intersectsBounds(expanded, second.bounds)) return false;
    const { a, b } = first,
        { a: c, b: d } = second;
    const ac = cross(a, b, c),
        ad = cross(a, b, d),
        ca = cross(c, d, a),
        cb = cross(c, d, b);
    if (((ac >= 0 && ad <= 0) || (ac <= 0 && ad >= 0)) && ((ca >= 0 && cb <= 0) || (ca <= 0 && cb >= 0))) return true;
    return (
        Math.min(
            segmentDistance(a, c, d),
            segmentDistance(b, c, d),
            segmentDistance(c, a, b),
            segmentDistance(d, a, b)
        ) <=
        tolerance + EPS
    );
}

const wideCharacter =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u;
const zeroWidthCharacter = /\p{Mark}|\u200d|\ufe0e|\ufe0f/u;

/** Preview-size text bounds, not the spatial index's conservative 4× style envelope. */
function textPolygon(text: string, position: Point, rotation: number, font: number): MultiPolygon {
    if (!text.trim()) return [];
    const lines = text.split('\n');
    const lineWidth = (line: string) =>
        Array.from(line).reduce(
            (width, character) =>
                width + (zeroWidthCharacter.test(character) ? 0 : wideCharacter.test(character) ? font : font * 0.65),
            0
        );
    const halfWidth = Math.max(font * 0.65, ...lines.map(lineWidth)) / 2 + 0.7;
    const halfHeight = (font * (1 + (lines.length - 1) * 1.2)) / 2 + 0.7;
    const angle = (rotation * Math.PI) / 180,
        c = Math.cos(angle),
        s = Math.sin(angle);
    return [
        [
            [
                [-halfWidth, -halfHeight],
                [halfWidth, -halfHeight],
                [halfWidth, halfHeight],
                [-halfWidth, halfHeight],
            ].map(([x, y]) => [position.x + x * c - y * s, position.y + x * s + y * c]),
        ],
    ];
}

function strokeRadius(feature: Feature) {
    return (
        (feature.kind === 'road-path'
            ? 0.45
            : feature.kind === 'road-local'
              ? 1
              : feature.kind === 'road-collector'
                ? 1.5
                : feature.kind === 'road-arterial'
                  ? 2
                  : 1.2) / 2
    );
}

/** Select resources whose visible shape touches or intersects a box/lasso. */
export function featuresInSelection(
    features: Feature[],
    polygon: Point[],
    tolerance = 0,
    ownedTiles?: Tile[]
): Feature[] {
    let region = selectionPolygon(polygon);
    if (!region.length) return [];
    if (ownedTiles) {
        if (!ownedTiles.length) return [];
        const rectangles = ownedTiles.map(tile => [
            [
                [tile.x * 256, tile.y * 256],
                [(tile.x + 1) * 256, tile.y * 256],
                [(tile.x + 1) * 256, (tile.y + 1) * 256],
                [tile.x * 256, (tile.y + 1) * 256],
            ],
        ]);
        const owned = polygonClipping.union(
            rectangles[0] as ClippingMultiPolygon[0],
            ...(rectangles.slice(1) as ClippingMultiPolygon)
        );
        region = polygonClipping.intersection(asClip(region), owned) as MultiPolygon;
        if (!region.length) return [];
    }
    const margin = Number.isFinite(tolerance) ? Math.max(0, tolerance) : 0;
    const regionBounds = bounds(areaPoints(region)),
        regionEdges = areaEdges(region);
    const intersectsArea = (shape: MultiPolygon) => {
        const points = areaPoints(shape);
        if (!points.length || !intersectsBounds(bounds(points, margin), regionBounds)) return false;
        if (polygonClipping.intersection(asClip(shape), asClip(region)).length) return true;
        return areaEdges(shape).some(edge => regionEdges.some(boundary => segmentsMeet(edge, boundary, margin)));
    };
    return features.filter(feature => {
        const geometry = feature.geometry;
        let intersects = false;
        if (geometry.type === 'polygon') intersects = intersectsArea(polygonGeometry(geometry, 0.5));
        else if (geometry.type === 'text')
            intersects = intersectsArea(
                textPolygon(
                    geometry.text,
                    geometry.position,
                    geometry.rotation,
                    feature.kind === 'label-place-major' ? 12.8 : 4
                )
            );
        else if (feature.kind === 'area-water') intersects = intersectsArea(riverPolygons(feature));
        else {
            const radius = strokeRadius(feature) + margin;
            const points = sampleGeometry(geometry, Math.max(0.1, Math.min(0.5, radius / 2)));
            if (intersectsBounds(bounds(points, radius), regionBounds))
                intersects =
                    points.some(point => inArea(point, region)) ||
                    points.some(
                        (point, i) =>
                            i > 0 && regionEdges.some(edge => segmentsMeet(segment(points[i - 1], point), edge, radius))
                    );
        }
        if (intersects || !feature.name.trim()) return intersects;
        return featureLabels(feature).some(label =>
            intersectsArea(textPolygon(feature.name, label.position, label.rotation, 4))
        );
    });
}
