import polygonClipping, { type MultiPolygon as ClippingMultiPolygon } from 'polygon-clipping';
import RBush from 'rbush';
import { polygonGeometry, riverPolygons, sampleGeometry, segmentDistance } from './geometry';
import {
    AREA_KINDS,
    DEFAULT_POPULATION_DENSITY,
    LINE_KINDS,
    uid,
    type Feature,
    type MultiPolygon,
    type Point,
    type PopulationDensity,
    type Tile,
} from './model';

export type BrushSize = 'small' | 'medium' | 'large';
export type BrushDensity = 'low' | 'medium' | 'high';
export interface BuildingBrushOptions {
    point: Point;
    previous?: Point;
    /** Visible resources, including buildings already placed during this stroke. */
    features: Feature[];
    tiles: Tile[];
    layerId: string;
    buildingSize: BrushSize;
    brushSize: BrushSize;
    /** Changes spacing while preserving the selected building dimensions. */
    density?: BrushDensity;
    populationDensity?: PopulationDensity;
    curve?: 'bezier';
}
export const BUILDING_BRUSH_RADII: Record<BrushSize, number> = { small: 12, medium: 24, large: 40 };
export const BUILDING_DIMENSIONS: Record<BrushSize, { width: number; height: number; gap: number }> = {
    small: { width: 3, height: 4, gap: 1.2 },
    medium: { width: 6, height: 8, gap: 1.8 },
    large: { width: 10, height: 14, gap: 2.5 },
};
const MAX_BUILDINGS = 384;
const MAX_DABS = 160;
const EPS = 1e-7;
const DENSITY_GAP_SCALE: Record<BrushDensity, number> = { low: 3, medium: 1, high: 0.4 };
interface Box {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}
interface Obstacle extends Box {
    polygons: MultiPolygon;
}
interface Parcel {
    polygons: MultiPolygon;
    area: number;
}
const asClip = (polygons: MultiPolygon) => polygons as ClippingMultiPolygon;
const area = (polygons: MultiPolygon) =>
    polygons.reduce(
        (sum, polygon) =>
            sum +
            polygon.reduce((total, ring, index) => {
                const origin = ring[0];
                const a = Math.abs(
                    ring.reduce((value, p, i) => {
                        const q = ring[(i + 1) % ring.length];
                        return (
                            value + (p[0] - origin[0]) * (q[1] - origin[1]) - (q[0] - origin[0]) * (p[1] - origin[1])
                        );
                    }, 0) / 2
                );
                return total + (index ? -a : a);
            }, 0),
        0
    );
const rectangle = (left: number, top: number, right: number, bottom: number): MultiPolygon => [
    [
        [
            [left, top],
            [right, top],
            [right, bottom],
            [left, bottom],
            [left, top],
        ],
    ],
];
function bounds(polygons: MultiPolygon): Box {
    const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const polygon of polygons)
        for (const ring of polygon)
            for (const p of ring) {
                box.minX = Math.min(box.minX, p[0]);
                box.minY = Math.min(box.minY, p[1]);
                box.maxX = Math.max(box.maxX, p[0]);
                box.maxY = Math.max(box.maxY, p[1]);
            }
    return box;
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
const withinParcelOutline = (point: Point, polygons: MultiPolygon) =>
    polygons.some(polygon => insideRing(point, polygon[0]));
const contained = (subject: MultiPolygon, container: MultiPolygon) =>
    area(polygonClipping.difference(asClip(subject), asClip(container))) < EPS;
const intersects = (a: MultiPolygon, b: MultiPolygon) => area(polygonClipping.intersection(asClip(a), asClip(b))) > EPS;

/** A square-ended buffer prevents roofs from crossing either a road or its endpoints. */
function lineObstacles(feature: Feature): MultiPolygon[] {
    const points = sampleGeometry(feature.geometry, 1.5);
    const radius =
        (feature.kind === 'road-path'
            ? 0.45
            : feature.kind === 'road-local'
              ? 1
              : feature.kind === 'road-collector'
                ? 1.5
                : feature.kind === 'road-arterial'
                  ? 2
                  : 1.2) /
            2 +
        0.6;
    return points.slice(1).map((end, i) => {
        const start = points[i],
            dx = end.x - start.x,
            dy = end.y - start.y,
            length = Math.hypot(dx, dy) || 1;
        const x = (dx / length) * radius,
            y = (dy / length) * radius;
        return [
            [
                [
                    [start.x - x - y, start.y - y + x],
                    [end.x + x - y, end.y + y + x],
                    [end.x + x + y, end.y + y - x],
                    [start.x - x + y, start.y - y - x],
                ],
            ],
        ];
    });
}
function frame(point: Point, parcel: Parcel | undefined, features: Feature[], radius: number) {
    let origin: Point = { x: 0, y: 0 },
        angle = 0,
        nearest = Infinity;
    const consider = (a: Point, b: Point) => {
        const distance = segmentDistance(point, a, b);
        if (Math.hypot(b.x - a.x, b.y - a.y) < 0.1 || distance >= nearest) return;
        nearest = distance;
        angle = Math.atan2(b.y - a.y, b.x - a.x);
        // Parallel and perpendicular parcel edges share a stable grid orientation.
        angle = ((angle % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
        if (Math.abs(angle - Math.PI / 2) < 1e-8) angle = 0;
    };
    if (parcel) {
        const first = parcel.polygons[0][0][0];
        origin = { x: first[0], y: first[1] };
        for (const polygon of parcel.polygons)
            for (const ring of polygon)
                ring.forEach((a, i) => {
                    const b = ring[(i + 1) % ring.length];
                    consider({ x: a[0], y: a[1] }, { x: b[0], y: b[1] });
                });
    } else {
        for (const feature of features) {
            if (!(LINE_KINDS as readonly string[]).includes(feature.kind)) continue;
            const points = sampleGeometry(feature.geometry, 2);
            points.slice(1).forEach((b, i) => {
                const before = nearest;
                consider(points[i], b);
                if (nearest < before) origin = points[0];
            });
        }
        if (nearest > radius * 2) return { origin: { x: 0, y: 0 }, angle: 0 };
    }
    return { origin, angle };
}

/**
 * Paint complete, separated rectangular buildings on an edge-aligned grid.
 * Each call fills at most 384 roofs and samples at most 160 dabs, so a very long
 * pointer jump stays bounded. Pass returned features into the next call to dedupe.
 */
export function paintBuildings(options: BuildingBrushOptions): Feature[] {
    const {
        point,
        previous = point,
        features,
        tiles,
        layerId,
        buildingSize,
        brushSize,
        density = 'medium',
        populationDensity = DEFAULT_POPULATION_DENSITY,
        curve,
    } = options;
    if (!tiles.length || ![point.x, point.y, previous.x, previous.y].every(Number.isFinite)) return [];
    const radius = BUILDING_BRUSH_RADII[brushSize],
        { width, height, gap: baseGap } = BUILDING_DIMENSIONS[buildingSize];
    const gap = baseGap * DENSITY_GAP_SCALE[density];
    // Automatic closed Beziers extend beyond their corner anchors. Space the
    // actual roof envelopes, otherwise high density rejects alternating cells
    // as collisions and can produce fewer buildings than medium density.
    const roofEnvelope = bounds(
        polygonGeometry({ type: 'polygon', polygons: rectangle(0, 0, width, height), ...(curve ? { curve } : {}) }, 0.1)
    );
    const envelopePadding = curve ? 0.01 : 0;
    roofEnvelope.minX -= envelopePadding;
    roofEnvelope.minY -= envelopePadding;
    roofEnvelope.maxX += envelopePadding;
    roofEnvelope.maxY += envelopePadding;
    const pitchX = roofEnvelope.maxX - roofEnvelope.minX + gap,
        pitchY = roofEnvelope.maxY - roofEnvelope.minY + gap;
    const ownedTiles = tiles.map(tile =>
        asClip(rectangle(tile.x * 256, tile.y * 256, (tile.x + 1) * 256, (tile.y + 1) * 256))
    );
    const owned = polygonClipping.union(ownedTiles[0], ...ownedTiles.slice(1));
    const parcels: Parcel[] = [],
        obstacles = new RBush<Obstacle>();
    for (const feature of features) {
        const geometry = feature.geometry;
        if (geometry.type === 'polygon') {
            const polygons = polygonGeometry(geometry);
            if (!polygons.length) continue;
            if (feature.kind === 'building' || feature.kind === 'area-water' || feature.kind === 'road-area')
                obstacles.insert({ ...bounds(polygons), polygons });
            else if ((AREA_KINDS as readonly string[]).includes(feature.kind))
                parcels.push({ polygons, area: area(polygons) });
        } else if (feature.kind === 'area-water') {
            const polygons = riverPolygons(feature);
            if (polygons.length) obstacles.insert({ ...bounds(polygons), polygons });
        } else if ((LINE_KINDS as readonly string[]).includes(feature.kind))
            for (const polygons of lineObstacles(feature)) obstacles.insert({ ...bounds(polygons), polygons });
    }
    parcels.sort((a, b) => a.area - b.area);
    const result: Feature[] = [],
        visited = new Set<string>();
    const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
    const dabs = Math.min(MAX_DABS, Math.max(1, Math.ceil(distance / Math.max(1, radius / 2))));
    for (let dab = 0; dab <= dabs; dab++) {
        const t = dab / dabs,
            center = { x: previous.x + (point.x - previous.x) * t, y: previous.y + (point.y - previous.y) * t };
        // A hole belongs to its surrounding parcel's brush frame too; complete
        // footprint containment below keeps roofs out of the hole itself.
        const parcel = parcels.find(candidate => withinParcelOutline(center, candidate.polygons));
        const { origin, angle } = frame(center, parcel, features, radius),
            c = Math.cos(angle),
            s = Math.sin(angle);
        const local = {
            x: (center.x - origin.x) * c + (center.y - origin.y) * s,
            y: -(center.x - origin.x) * s + (center.y - origin.y) * c,
        };
        const toWorld = (x: number, y: number) => [origin.x + x * c - y * s, origin.y + x * s + y * c];
        const cells: { x: number; y: number; distance: number }[] = [];
        for (let y = Math.floor((local.y - radius) / pitchY); y <= Math.ceil((local.y + radius) / pitchY); y++)
            for (let x = Math.floor((local.x - radius) / pitchX); x <= Math.ceil((local.x + radius) / pitchX); x++) {
                const d = Math.hypot(x * pitchX + width / 2 - local.x, y * pitchY + height / 2 - local.y);
                if (d <= radius) cells.push({ x, y, distance: d });
            }
        cells.sort((a, b) => a.distance - b.distance);
        for (const cell of cells) {
            const x = cell.x * pitchX,
                y = cell.y * pitchY;
            const key = `${origin.x.toFixed(5)}/${origin.y.toFixed(5)}/${angle.toFixed(6)}/${cell.x}/${cell.y}`;
            if (visited.has(key)) continue;
            visited.add(key);
            const geometry: Extract<Feature['geometry'], { type: 'polygon' }> = {
                type: 'polygon',
                polygons: [
                    [[toWorld(x, y), toWorld(x + width, y), toWorld(x + width, y + height), toWorld(x, y + height)]],
                ],
                ...(curve ? { curve } : {}),
            };
            const polygons = polygonGeometry(geometry);
            const box = bounds(polygons);
            // Test the complete footprint, including holes and tile boundaries.
            if (!contained(polygons, owned) || (parcel && !contained(polygons, parcel.polygons))) continue;
            const clearance = gap / 2;
            const padded: MultiPolygon = [
                [
                    [
                        toWorld(x + roofEnvelope.minX - clearance, y + roofEnvelope.minY - clearance),
                        toWorld(x + roofEnvelope.maxX + clearance, y + roofEnvelope.minY - clearance),
                        toWorld(x + roofEnvelope.maxX + clearance, y + roofEnvelope.maxY + clearance),
                        toWorld(x + roofEnvelope.minX - clearance, y + roofEnvelope.maxY + clearance),
                    ],
                ],
            ];
            if (obstacles.search(bounds(padded)).some(obstacle => intersects(padded, obstacle.polygons))) continue;
            const feature: Feature = { id: uid(), name: '', kind: 'building', layerId, geometry, populationDensity };
            result.push(feature);
            obstacles.insert({ ...box, polygons });
            if (result.length >= MAX_BUILDINGS) return result;
        }
    }
    return result;
}
