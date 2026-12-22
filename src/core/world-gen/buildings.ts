import RBush from 'rbush';
import { DEFAULT_LINE_WIDTHS } from '../feature-width';
import { segmentDistance, type Bounds } from '../geometry';
import type { AreaKind, MultiPolygon, Point, PopulationDensity, Tile } from '../model';
import type { ZonedCityBlock } from './contours';
import { createRng, type Rng } from './prng';
import type { GeneratedRiver } from './rivers';
import type { GeneratedRoad } from './roads';
import { eigenvectors, type TensorField } from './tensor-field';
import { blockBounds, type Hub, type TerrainField } from './terrain-field';
import type { WorldGenDensity } from './types';

export interface GeneratedBuilding {
    id: string;
    polygons: MultiPolygon;
    populationDensity: PopulationDensity;
}

interface ObstacleBox extends Bounds {
    type: 'river' | 'road' | 'building';
    ax?: number;
    ay?: number;
    bx?: number;
    by?: number;
    radius?: number;
}

function insideRing(point: Point, ring: number[][]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i];
        const b = ring[j];
        if (a[1] > point.y !== b[1] > point.y && point.x < ((b[0] - a[0]) * (point.y - a[1])) / (b[1] - a[1]) + a[0]) {
            inside = !inside;
        }
    }
    return inside;
}

function insideMultiPolygon(point: Point, polygons: MultiPolygon): boolean {
    for (const poly of polygons) {
        if (!poly.length) continue;
        if (insideRing(point, poly[0]) && !poly.slice(1).some(hole => insideRing(point, hole))) {
            return true;
        }
    }
    return false;
}

function ptsBounds(pts: readonly Point[]): Bounds {
    let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
    for (const p of pts) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
    }
    return { minX, minY, maxX, maxY };
}

function rectClearOfSegments(corners: Point[], obstacle: ObstacleBox): boolean {
    const a = { x: obstacle.ax!, y: obstacle.ay! };
    const b = { x: obstacle.bx!, y: obstacle.by! };
    const r = obstacle.radius!;
    for (const c of corners) {
        if (segmentDistance(c, a, b) <= r) return false;
    }
    const center = {
        x: corners.reduce((s, p) => s + p.x, 0) / corners.length,
        y: corners.reduce((s, p) => s + p.y, 0) / corners.length,
    };
    const halfSpan =
        Math.min(
            Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y),
            Math.hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y)
        ) * 0.42;
    if (segmentDistance(center, a, b) <= r + halfSpan) return false;
    return true;
}

function ringBounds(ring: number[][]): Bounds {
    let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
    for (const p of ring) {
        minX = Math.min(minX, p[0]);
        minY = Math.min(minY, p[1]);
        maxX = Math.max(maxX, p[0]);
        maxY = Math.max(maxY, p[1]);
    }
    return { minX, minY, maxX, maxY };
}

function blockKeyForPoint(p: Point, targetBlocks: readonly Tile[]): string | null {
    for (const block of targetBlocks) {
        const b = blockBounds(block);
        if (p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY) {
            return `${block.x},${block.y}`;
        }
    }
    return null;
}

function densityAttr(worldDensity: WorldGenDensity, landKind: AreaKind, urbanity: number, rng: Rng): PopulationDensity {
    if (landKind === 'landuse-industrial') return 'low';
    if (landKind === 'landuse-education' || landKind === 'landuse-healthcare') {
        return worldDensity === 'extreme' ? 'high' : 'medium';
    }
    if (landKind === 'landuse-commercial') {
        return worldDensity === 'low' ? 'medium' : 'high';
    }
    if (worldDensity === 'extreme') return urbanity > 0.35 || rng.chance(0.75) ? 'high' : 'medium';
    if (worldDensity === 'high') return urbanity > 0.55 ? 'high' : urbanity > 0.25 ? 'medium' : 'low';
    if (worldDensity === 'medium') return urbanity > 0.65 ? 'high' : urbanity > 0.3 ? 'medium' : 'low';
    return urbanity > 0.55 ? 'medium' : 'low';
}

interface LotSpec {
    lotW: [number, number];
    lotH: [number, number];
    gap: number;
    fillChance: number;
    allowLShape: boolean;
}

function lotSpecFor(worldDensity: WorldGenDensity, landKind: AreaKind): LotSpec {
    if (landKind === 'landuse-industrial') {
        return { lotW: [9, 17], lotH: [8, 15], gap: 3.4, fillChance: 0.72, allowLShape: false };
    }
    if (landKind === 'landuse-education' || landKind === 'landuse-healthcare') {
        return { lotW: [7, 13], lotH: [8, 14], gap: 3.2, fillChance: 0.65, allowLShape: true };
    }
    if (landKind === 'landuse-commercial') {
        if (worldDensity === 'extreme')
            return { lotW: [4.2, 8.5], lotH: [4.8, 9.5], gap: 0.9, fillChance: 0.94, allowLShape: true };
        if (worldDensity === 'high')
            return { lotW: [4.6, 9.2], lotH: [5.2, 10.2], gap: 1.2, fillChance: 0.9, allowLShape: true };
        if (worldDensity === 'medium')
            return { lotW: [5.2, 10.2], lotH: [5.8, 10.8], gap: 1.6, fillChance: 0.84, allowLShape: true };
        return { lotW: [5.5, 9.5], lotH: [6, 10], gap: 2.2, fillChance: 0.72, allowLShape: false };
    }
    if (worldDensity === 'extreme')
        return { lotW: [3.6, 7.2], lotH: [4.2, 8.2], gap: 0.95, fillChance: 0.93, allowLShape: true };
    if (worldDensity === 'high')
        return { lotW: [4.0, 7.8], lotH: [4.6, 8.8], gap: 1.35, fillChance: 0.88, allowLShape: true };
    if (worldDensity === 'medium')
        return { lotW: [4.2, 7.6], lotH: [4.8, 8.5], gap: 1.9, fillChance: 0.78, allowLShape: false };
    return { lotW: [3.5, 5.8], lotH: [4.0, 6.2], gap: 2.8, fillChance: 0.62, allowLShape: false };
}

function makeRectPoints(cx: number, cy: number, w: number, h: number, cos: number, sin: number): Point[] {
    const hw = w / 2;
    const hh = h / 2;
    return [
        { x: cx + (-hw * cos - -hh * sin), y: cy + (-hw * sin + -hh * cos) },
        { x: cx + (hw * cos - -hh * sin), y: cy + (hw * sin + -hh * cos) },
        { x: cx + (hw * cos - hh * sin), y: cy + (hw * sin + hh * cos) },
        { x: cx + (-hw * cos - hh * sin), y: cy + (-hw * sin + hh * cos) },
    ];
}

function makeLShapePoints(
    cx: number,
    cy: number,
    w: number,
    h: number,
    cos: number,
    sin: number,
    variant: number
): Point[] {
    const hw = w / 2;
    const hh = h / 2;
    const tx = (lx: number, ly: number): Point => ({
        x: cx + (lx * cos - ly * sin),
        y: cy + (lx * sin + ly * cos),
    });
    const cutW = w * 0.44;
    const cutH = h * 0.46;
    if (variant % 2 === 0) {
        return [
            tx(-hw, -hh),
            tx(hw, -hh),
            tx(hw, -hh + cutH),
            tx(-hw + cutW, -hh + cutH),
            tx(-hw + cutW, hh),
            tx(-hw, hh),
        ];
    }
    return [tx(-hw, -hh), tx(hw, -hh), tx(hw, hh), tx(hw - cutW, hh), tx(hw - cutW, -hh + cutH), tx(-hw, -hh + cutH)];
}

interface SubRect {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

function subdivideObb(rect: SubRect, targetW: number, targetH: number, rng: Rng, depth = 0): SubRect[] {
    const w = rect.x1 - rect.x0;
    const h = rect.y1 - rect.y0;
    if (depth >= 7 || (w <= targetW * 1.65 && h <= targetH * 1.65)) return [rect];
    const splitX = w >= h;
    if (splitX && w > targetW * 1.65) {
        const ratio = rng.range(0.42, 0.58);
        const mx = rect.x0 + w * ratio;
        return [
            ...subdivideObb({ x0: rect.x0, y0: rect.y0, x1: mx, y1: rect.y1 }, targetW, targetH, rng, depth + 1),
            ...subdivideObb({ x0: mx, y0: rect.y0, x1: rect.x1, y1: rect.y1 }, targetW, targetH, rng, depth + 1),
        ];
    }
    if (!splitX && h > targetH * 1.65) {
        const ratio = rng.range(0.42, 0.58);
        const my = rect.y0 + h * ratio;
        return [
            ...subdivideObb({ x0: rect.x0, y0: rect.y0, x1: rect.x1, y1: my }, targetW, targetH, rng, depth + 1),
            ...subdivideObb({ x0: rect.x0, y0: my, x1: rect.x1, y1: rect.y1 }, targetW, targetH, rng, depth + 1),
        ];
    }
    return [rect];
}

const MAX_FOOTPRINTS_PER_CLUSTER = 64;
const CLUSTER_CELL_SIZE = 256;

/**
 * Generates dense, street-aligned buildings and clusters them per `(128u cell, populationDensity)`
 * into `MultiPolygon` `building` features (~10-15× fewer Feature objects for silky 60 FPS editing
 * while keeping identical rendered & exported RMP appearance).
 */
export function generateBuildings(
    field: TerrainField,
    tensorField: TensorField,
    seed: string,
    targetBlocks: readonly Tile[],
    hubs: readonly Hub[],
    zonedBlocks: readonly ZonedCityBlock[],
    urbanPolygons: ReadonlyMap<AreaKind, MultiPolygon>,
    waterPolygons: MultiPolygon,
    rivers: readonly GeneratedRiver[],
    roads: readonly GeneratedRoad[]
): GeneratedBuilding[] {
    if (!targetBlocks.length) return [];
    const worldDensity = field.populationDensity;
    const capPerBlock = field.densityProfile.maxBuildingsPerBlock;
    const obstacles = new RBush<ObstacleBox>();

    for (const river of rivers) {
        const radius = Math.max(2, river.width / 2 + 2.0);
        for (let i = 1; i < river.points.length; i++) {
            const a = river.points[i - 1];
            const b = river.points[i];
            obstacles.insert({
                type: 'river',
                ax: a.x,
                ay: a.y,
                bx: b.x,
                by: b.y,
                radius,
                minX: Math.min(a.x, b.x) - radius,
                minY: Math.min(a.y, b.y) - radius,
                maxX: Math.max(a.x, b.x) + radius,
                maxY: Math.max(a.y, b.y) + radius,
            });
        }
    }

    for (const road of roads) {
        const radius = (DEFAULT_LINE_WIDTHS[road.kind] ?? 1.2) / 2 + 0.45;
        for (let i = 1; i < road.points.length; i++) {
            const a = road.points[i - 1];
            const b = road.points[i];
            obstacles.insert({
                type: 'road',
                ax: a.x,
                ay: a.y,
                bx: b.x,
                by: b.y,
                radius,
                minX: Math.min(a.x, b.x) - radius,
                minY: Math.min(a.y, b.y) - radius,
                maxX: Math.max(a.x, b.x) + radius,
                maxY: Math.max(a.y, b.y) + radius,
            });
        }
    }

    const countsByBlock = new Map<string, number>();
    const clusters = new Map<string, { density: PopulationDensity; polygons: MultiPolygon }[]>();
    const targetBounds = targetBlocks.map(blockBounds);
    const waterBoxes = waterPolygons.filter(p => p.length > 0).map(p => ringBounds(p[0]));

    const addFootprint = (center: Point, ring: number[][], density: PopulationDensity) => {
        const cx = Math.floor(center.x / CLUSTER_CELL_SIZE);
        const cy = Math.floor(center.y / CLUSTER_CELL_SIZE);
        const key = `${cx},${cy}:${density}`;
        let list = clusters.get(key);
        if (!list) {
            list = [{ density, polygons: [] }];
            clusters.set(key, list);
        }
        let bucket = list[list.length - 1];
        if (bucket.polygons.length >= MAX_FOOTPRINTS_PER_CLUSTER) {
            bucket = { density, polygons: [] };
            list.push(bucket);
        }
        bucket.polygons.push([ring]);
    };

    const tryPlace = (
        pts: Point[],
        containerPolys: MultiPolygon,
        containerBoxes: readonly Bounds[] | undefined,
        landKind: AreaKind,
        gap: number,
        rng: Rng,
        blockKey: string
    ): boolean => {
        const count = countsByBlock.get(blockKey) ?? 0;
        if (count >= capPerBlock) return false;
        const box = ptsBounds(pts);
        const insideTarget = targetBounds.some(
            b => box.minX >= b.minX + 1 && box.maxX <= b.maxX - 1 && box.minY >= b.minY + 1 && box.maxY <= b.maxY - 1
        );
        if (!insideTarget) return false;

        const center = {
            x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
            y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
        };
        if (containerBoxes) {
            const hit = containerBoxes.some(
                cb => box.minX >= cb.minX && box.maxX <= cb.maxX && box.minY >= cb.minY && box.maxY <= cb.maxY
            );
            if (!hit) return false;
        }
        if (!insideMultiPolygon(center, containerPolys) || !pts.every(c => insideMultiPolygon(c, containerPolys))) {
            return false;
        }
        if (
            waterBoxes.some(
                wb => box.maxX >= wb.minX && box.minX <= wb.maxX && box.maxY >= wb.minY && box.minY <= wb.maxY
            ) &&
            (insideMultiPolygon(center, waterPolygons) || pts.some(c => insideMultiPolygon(c, waterPolygons)))
        ) {
            return false;
        }

        const padBox: Bounds = {
            minX: box.minX - gap * 0.48,
            minY: box.minY - gap * 0.48,
            maxX: box.maxX + gap * 0.48,
            maxY: box.maxY + gap * 0.48,
        };
        for (const hit of obstacles.search(padBox)) {
            if (hit.type === 'building') return false;
            if ((hit.type === 'road' || hit.type === 'river') && !rectClearOfSegments(pts, hit)) return false;
        }

        obstacles.insert({ type: 'building', ...box });
        const urbanity = field.sampleUrbanity(center.x, center.y, hubs);
        const density = densityAttr(worldDensity, landKind, urbanity, rng);
        const ring = pts.map(c => [Number(c.x.toFixed(2)), Number(c.y.toFixed(2))]);
        ring.push(ring[0]);
        addFootprint(center, ring, density);
        countsByBlock.set(blockKey, count + 1);
        return true;
    };

    // ─── Mode A: OBB lot subdivision inside planar road-bounded City Blocks ───
    if (zonedBlocks.length > 0) {
        const sorted = [...zonedBlocks]
            .filter(z => z.kind !== 'area-park')
            .sort(
                (a, b) =>
                    Math.hypot(a.block.centroid.x - field.cityCenter.x, a.block.centroid.y - field.cityCenter.y) -
                    Math.hypot(b.block.centroid.x - field.cityCenter.x, b.block.centroid.y - field.cityCenter.y)
            );

        for (let bi = 0; bi < sorted.length; bi++) {
            const zoned = sorted[bi];
            const blockKey = blockKeyForPoint(zoned.block.centroid, targetBlocks);
            if (!blockKey || (countsByBlock.get(blockKey) ?? 0) >= capPerBlock) continue;

            const rng = createRng(`${seed}:obb:${bi}`);
            const spec = lotSpecFor(worldDensity, zoned.kind);
            const angle = zoned.block.longestEdgeAngle;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            const c = zoned.block.centroid;

            let minU = Infinity,
                maxU = -Infinity,
                minV = Infinity,
                maxV = -Infinity;
            for (const [x, y] of zoned.block.ring) {
                const dx = x - c.x;
                const dy = y - c.y;
                const u = dx * cos + dy * sin;
                const v = -dx * sin + dy * cos;
                minU = Math.min(minU, u);
                maxU = Math.max(maxU, u);
                minV = Math.min(minV, v);
                maxV = Math.max(maxV, v);
            }
            const inset = Math.max(1.1, zoned.block.maxRoadWidth * 0.5 + 0.45);
            const root: SubRect = { x0: minU + inset, y0: minV + inset, x1: maxU - inset, y1: maxV - inset };
            if (root.x1 - root.x0 < 4 || root.y1 - root.y0 < 4) continue;

            const targetW = (spec.lotW[0] + spec.lotW[1]) * 0.5 + spec.gap;
            const targetH = (spec.lotH[0] + spec.lotH[1]) * 0.5 + spec.gap;
            const lots = subdivideObb(root, targetW, targetH, rng);

            for (const lot of lots) {
                if ((countsByBlock.get(blockKey) ?? 0) >= capPerBlock) break;
                if (!rng.chance(spec.fillChance)) continue;
                const lw = lot.x1 - lot.x0 - spec.gap;
                const lh = lot.y1 - lot.y0 - spec.gap;
                if (lw < 2.6 || lh < 2.6) continue;
                const lu = (lot.x0 + lot.x1) * 0.5;
                const lv = (lot.y0 + lot.y1) * 0.5;
                const wx = c.x + lu * cos - lv * sin;
                const wy = c.y + lu * sin + lv * cos;
                const w = Math.min(lw, spec.lotW[1]);
                const h = Math.min(lh, spec.lotH[1]);
                const useL = spec.allowLShape && w >= 5.5 && h >= 5.5 && rng.chance(0.28);
                const pts = useL
                    ? makeLShapePoints(wx, wy, w, h, cos, sin, rng.int(0, 1))
                    : makeRectPoints(wx, wy, w, h, cos, sin);
                tryPlace(pts, zoned.polygons, undefined, zoned.kind, spec.gap, rng, blockKey);
            }
        }
    }

    // ─── Mode B: Tensor-aligned infill inside urban landuse contours ───
    const order: readonly AreaKind[] = [
        'landuse-commercial',
        'landuse-healthcare',
        'landuse-education',
        'landuse-industrial',
        'landuse-residential',
    ];
    for (const block of targetBlocks) {
        const b = blockBounds(block);
        const blockKey = `${block.x},${block.y}`;
        const rng = createRng(`${seed}:bld-contour:${blockKey}`);

        for (const landKind of order) {
            if ((countsByBlock.get(blockKey) ?? 0) >= capPerBlock) break;
            const polys = urbanPolygons.get(landKind);
            if (!polys?.length) continue;
            const spec = lotSpecFor(worldDensity, landKind);
            const avgW = (spec.lotW[0] + spec.lotW[1]) * 0.5;
            const avgH = (spec.lotH[0] + spec.lotH[1]) * 0.5;
            const pitchX = avgW + spec.gap + 1.0;
            const pitchY = avgH + spec.gap + 1.0;

            for (const poly of polys) {
                if ((countsByBlock.get(blockKey) ?? 0) >= capPerBlock) break;
                const rb = ringBounds(poly[0]);
                const minX = Math.max(b.minX + 3, rb.minX + 1.5);
                const maxX = Math.min(b.maxX - 3, rb.maxX - 1.5);
                const minY = Math.max(b.minY + 3, rb.minY + 1.5);
                const maxY = Math.min(b.maxY - 3, rb.maxY - 1.5);
                if (maxX <= minX || maxY <= minY) continue;
                const singlePoly: MultiPolygon = [poly];
                const singleBox = [rb];

                for (let py = minY; py <= maxY && (countsByBlock.get(blockKey) ?? 0) < capPerBlock; py += pitchY) {
                    for (let px = minX; px <= maxX && (countsByBlock.get(blockKey) ?? 0) < capPerBlock; px += pitchX) {
                        if (!rng.chance(spec.fillChance)) continue;
                        const eigen = eigenvectors(tensorField.sample(px, py));
                        const cos = eigen ? eigen.major.x : 1;
                        const sin = eigen ? eigen.major.y : 0;
                        const w = rng.range(spec.lotW[0], spec.lotW[1]);
                        const h = rng.range(spec.lotH[0], spec.lotH[1]);
                        const pts = makeRectPoints(px, py, w, h, cos, sin);
                        tryPlace(pts, singlePoly, singleBox, landKind, spec.gap, rng, blockKey);
                    }
                }
            }
        }
    }

    const output: GeneratedBuilding[] = [];
    let clusterIdx = 0;
    for (const [key, list] of clusters) {
        const tag = key.replace(/[^a-zA-Z0-9-]/g, '-');
        for (const bucket of list) {
            if (!bucket.polygons.length) continue;
            output.push({
                id: `bld-${tag}-${clusterIdx++}`,
                polygons: bucket.polygons,
                populationDensity: bucket.density,
            });
        }
    }
    return output;
}
