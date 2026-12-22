import { combinePolygons, normalizePolygons, simplifyPoints, type Bounds } from '../geometry';
import { BLOCK_SIZE, type AreaKind, type MultiPolygon, type Point, type Tile } from '../model';
import type { ExtractedCityBlock } from './planar-graph';
import { createRng } from './prng';
import { blockBounds, type FieldSample, type Hub, type StyleWeight, type TerrainField } from './terrain-field';
import type { WorldGenStyle } from './types';

export const GRID_STEP = 16;

interface EdgeKey {
    ax: number;
    ay: number;
    bx: number;
    by: number;
}

const pointKey = (x: number, y: number) => `${Math.round(x * 100)},${Math.round(y * 100)}`;

/**
 * Extracts closed contour MultiPolygon for cells where `scalar(x, y) >= threshold`
 * using Marching Squares with linear edge interpolation and center disambiguation.
 */
export function marchingSquaresPolygons(
    values: Float32Array,
    cols: number,
    rows: number,
    originX: number,
    originY: number,
    step: number,
    threshold: number
): MultiPolygon {
    // Pad with a 1-cell exterior frame strictly below threshold so every contour
    // touching the sampling boundary closes cleanly; clipToTargetBlocks removes
    // the synthetic margin afterward.
    const pCols = cols + 2;
    const pRows = rows + 2;
    const padded = new Float32Array(pCols * pRows);
    const outsideValue = threshold - 1;
    padded.fill(outsideValue);
    for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
            padded[(gy + 1) * pCols + (gx + 1)] = values[gy * cols + gx];
        }
    }
    const pOriginX = originX - step;
    const pOriginY = originY - step;

    const segments: EdgeKey[] = [];
    const lerp = (v1: number, v2: number) => {
        const denom = v2 - v1;
        if (Math.abs(denom) < 1e-8) return 0.5;
        return Math.max(0.02, Math.min(0.98, (threshold - v1) / denom));
    };
    const pushSeg = (ax: number, ay: number, bx: number, by: number) => {
        segments.push({ ax, ay, bx, by });
    };

    for (let gy = 0; gy < pRows - 1; gy++) {
        for (let gx = 0; gx < pCols - 1; gx++) {
            const vTL = padded[gy * pCols + gx];
            const vTR = padded[gy * pCols + gx + 1];
            const vBR = padded[(gy + 1) * pCols + gx + 1];
            const vBL = padded[(gy + 1) * pCols + gx];

            const bTL = vTL >= threshold ? 8 : 0;
            const bTR = vTR >= threshold ? 4 : 0;
            const bBR = vBR >= threshold ? 2 : 0;
            const bBL = vBL >= threshold ? 1 : 0;
            const mask = bTL | bTR | bBR | bBL;
            if (mask === 0 || mask === 15) continue;

            const x = pOriginX + gx * step;
            const y = pOriginY + gy * step;
            const tx = x + lerp(vTL, vTR) * step;
            const ty = y;
            const rx = x + step;
            const ry = y + lerp(vTR, vBR) * step;
            const bx = x + lerp(vBL, vBR) * step;
            const by = y + step;
            const lx = x;
            const ly = y + lerp(vTL, vBL) * step;

            switch (mask) {
                case 1:
                    pushSeg(lx, ly, bx, by);
                    break;
                case 2:
                    pushSeg(bx, by, rx, ry);
                    break;
                case 3:
                    pushSeg(lx, ly, rx, ry);
                    break;
                case 4:
                    pushSeg(rx, ry, tx, ty);
                    break;
                case 5: {
                    const center = (vTL + vTR + vBR + vBL) * 0.25;
                    if (center >= threshold) {
                        pushSeg(lx, ly, tx, ty);
                        pushSeg(rx, ry, bx, by);
                    } else {
                        pushSeg(lx, ly, bx, by);
                        pushSeg(rx, ry, tx, ty);
                    }
                    break;
                }
                case 6:
                    pushSeg(bx, by, tx, ty);
                    break;
                case 7:
                    pushSeg(lx, ly, tx, ty);
                    break;
                case 8:
                    pushSeg(tx, ty, lx, ly);
                    break;
                case 9:
                    pushSeg(tx, ty, bx, by);
                    break;
                case 10: {
                    const center = (vTL + vTR + vBR + vBL) * 0.25;
                    if (center >= threshold) {
                        pushSeg(tx, ty, rx, ry);
                        pushSeg(bx, by, lx, ly);
                    } else {
                        pushSeg(tx, ty, lx, ly);
                        pushSeg(bx, by, rx, ry);
                    }
                    break;
                }
                case 11:
                    pushSeg(tx, ty, rx, ry);
                    break;
                case 12:
                    pushSeg(rx, ry, lx, ly);
                    break;
                case 13:
                    pushSeg(rx, ry, bx, by);
                    break;
                case 14:
                    pushSeg(bx, by, lx, ly);
                    break;
            }
        }
    }

    if (!segments.length) return [];

    // Stitch directed segments into closed rings.
    const outMap = new Map<string, number[]>();
    segments.forEach((seg, idx) => {
        const key = pointKey(seg.ax, seg.ay);
        const list = outMap.get(key);
        if (list) list.push(idx);
        else outMap.set(key, [idx]);
    });

    const used = new Uint8Array(segments.length);
    const rings: number[][][] = [];
    for (let i = 0; i < segments.length; i++) {
        if (used[i]) continue;
        used[i] = 1;
        const first = segments[i];
        const startKey = pointKey(first.ax, first.ay);
        const raw: Point[] = [
            { x: first.ax, y: first.ay },
            { x: first.bx, y: first.by },
        ];
        let currKey = pointKey(first.bx, first.by);
        let guard = 0;
        while (currKey !== startKey && guard++ < segments.length + 2) {
            const candidates = outMap.get(currKey);
            if (!candidates) break;
            let nextIdx = -1;
            for (const c of candidates) {
                if (!used[c]) {
                    nextIdx = c;
                    break;
                }
            }
            if (nextIdx === -1) break;
            used[nextIdx] = 1;
            const seg = segments[nextIdx];
            raw.push({ x: seg.bx, y: seg.by });
            currKey = pointKey(seg.bx, seg.by);
        }
        if (raw.length < 4) continue;
        if (currKey === startKey) raw.pop();
        const smoothed = chaikinClosed(raw);
        const simplified = simplifyPoints([...smoothed, smoothed[0]], 1.4);
        if (simplified.length > 1) simplified.pop();
        if (simplified.length < 3) continue;
        const area = signedArea(simplified);
        if (Math.abs(area) < 48) continue;
        rings.push(simplified.map(p => [p.x, p.y]));
    }

    if (!rings.length) return [];

    // Group outer rings (CCW or larger area) and holes via containment.
    const infos = rings.map(ring => {
        const pts = ring.map(([x, y]) => ({ x, y }));
        return { ring, pts, area: Math.abs(signedArea(pts)), depth: 0 };
    });
    for (let i = 0; i < infos.length; i++) {
        const sample = infos[i].pts[0];
        for (let j = 0; j < infos.length; j++) {
            if (i === j || infos[j].area <= infos[i].area) continue;
            if (pointInRing(sample, infos[j].ring)) infos[i].depth++;
        }
    }
    const outers = infos.filter(info => info.depth % 2 === 0);
    const holes = infos.filter(info => info.depth % 2 === 1);
    const polygons: MultiPolygon = outers.map(outer => {
        const inner = holes
            .filter(h => h.depth === outer.depth + 1 && pointInRing(h.pts[0], outer.ring))
            .map(h => h.ring);
        return [outer.ring, ...inner];
    });
    return normalizePolygons(polygons);
}

function chaikinClosed(points: Point[]): Point[] {
    const out: Point[] = [];
    const n = points.length;
    for (let i = 0; i < n; i++) {
        const a = points[i];
        const b = points[(i + 1) % n];
        out.push(
            { x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 },
            { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 }
        );
    }
    return out;
}

function signedArea(points: Point[]): number {
    let sum = 0;
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        sum += a.x * b.y - b.x * a.y;
    }
    return sum / 2;
}

function pointInRing(point: Point, ring: number[][]): boolean {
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

export function polygonArea(polygons: MultiPolygon): number {
    let total = 0;
    for (const poly of polygons) {
        for (let ri = 0; ri < poly.length; ri++) {
            const ring = poly[ri];
            let sum = 0;
            for (let i = 0; i < ring.length; i++) {
                const a = ring[i];
                const b = ring[(i + 1) % ring.length];
                sum += a[0] * b[1] - b[0] * a[1];
            }
            const a = Math.abs(sum / 2);
            total += ri === 0 ? a : -a;
        }
    }
    return Math.max(0, total);
}

export function unionRects(blocks: readonly Tile[]): MultiPolygon {
    let acc: MultiPolygon = [];
    for (const block of blocks) {
        const b = blockBounds(block);
        const rect: MultiPolygon = [
            [
                [
                    [b.minX, b.minY],
                    [b.maxX, b.minY],
                    [b.maxX, b.maxY],
                    [b.minX, b.maxY],
                ],
            ],
        ];
        acc = acc.length ? combinePolygons(acc, rect, 'union') : normalizePolygons(rect);
    }
    return acc;
}

export function clipToTargetBlocks(polygons: MultiPolygon, targetMask: MultiPolygon): MultiPolygon {
    if (!polygons.length || !targetMask.length) return [];
    const clipped = combinePolygons(polygons, targetMask, 'intersection');
    return clipped.filter(poly => polygonArea([poly]) >= 40);
}

export function splitIntoSinglePolygons(polygons: MultiPolygon): MultiPolygon[] {
    return polygons
        .filter(poly => polygonArea([poly]) >= 40)
        .map(poly => normalizePolygons([poly]))
        .filter(mp => mp.length > 0);
}

export interface TerrainLayerPolygons {
    kind: AreaKind;
    polygons: MultiPolygon;
}

export interface ZonedCityBlock {
    block: ExtractedCityBlock;
    kind: AreaKind;
    polygons: MultiPolygon;
}

export interface ExtractedTerrain {
    layers: TerrainLayerPolygons[];
    waterPolygons: MultiPolygon;
    urbanPolygons: Map<AreaKind, MultiPolygon>;
    zonedBlocks: ZonedCityBlock[];
    bounds: Bounds;
    samples: FieldSample[];
    cols: number;
    rows: number;
    originX: number;
    originY: number;
}

function pickStyleThresholds(style: WorldGenStyle) {
    if (style === 'plain') {
        return {
            waterMax: 0,
            forest: (s: FieldSample) => (s.isWater ? -1 : s.moisture - 0.68 - (s.urbanity > 0.28 ? 0.5 : 0)),
            grass: (s: FieldSample) => (s.isWater ? -1 : s.moisture - 0.42 - (s.urbanity > 0.32 ? 0.5 : 0)),
            farmland: (s: FieldSample) =>
                s.isWater ? -1 : 0.72 - s.moisture - (s.urbanity > 0.24 ? 0.8 : 0) - Math.max(0, s.slope - 0.8) * 0.4,
            park: (s: FieldSample) => (s.isWater ? -1 : s.urbanity > 0.36 && s.moisture > 0.5 ? 0.5 : -0.5),
            residential: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.22),
            commercial: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.66),
            industrial: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.16 && s.urbanity < 0.38 && s.moisture < 0.48 ? 0.35 : -0.35,
            education: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.44 && s.urbanity < 0.64 && s.moisture > 0.54 ? 0.35 : -0.35,
            healthcare: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.5 && s.urbanity < 0.66 && s.moisture < 0.44 ? 0.35 : -0.35,
        };
    }
    if (style === 'mountain') {
        return {
            waterMax: 0,
            forest: (s: FieldSample) =>
                s.isWater ? -1 : 0.62 - Math.abs(s.elevation - 0.44) * 2.2 - s.urbanity * 0.85,
            grass: (s: FieldSample) => (s.isWater ? -1 : s.elevation - 0.56),
            farmland: (s: FieldSample) =>
                s.isWater ? -1 : s.elevation < 0.2 && s.slope < 1.8 && s.urbanity < 0.22 ? 0.26 - s.elevation : -0.5,
            park: (s: FieldSample) => (s.isWater ? -1 : s.urbanity > 0.3 && s.moisture > 0.56 ? 0.4 : -0.5),
            residential: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.24),
            commercial: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.62),
            industrial: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.18 && s.urbanity < 0.36 && s.moisture < 0.46 ? 0.35 : -0.35,
            education: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.42 && s.urbanity < 0.6 && s.moisture > 0.56 ? 0.35 : -0.35,
            healthcare: () => -1,
        };
    }
    if (style === 'hills') {
        return {
            waterMax: 0,
            forest: (s: FieldSample) => (s.isWater ? -1 : s.elevation - 0.38 - s.urbanity * 0.7),
            grass: (s: FieldSample) => (s.isWater ? -1 : s.elevation - 0.24 - s.urbanity * 0.6),
            farmland: (s: FieldSample) =>
                s.isWater
                    ? -1
                    : s.elevation < 0.28 && s.moisture < 0.62 && s.urbanity < 0.25
                      ? 0.35 - s.elevation
                      : -0.4,
            park: (s: FieldSample) => (s.isWater ? -1 : s.urbanity > 0.32 && s.moisture > 0.56 ? 0.4 : -0.5),
            residential: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.24),
            commercial: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.65),
            industrial: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.16 && s.urbanity < 0.34 && s.moisture < 0.42 ? 0.35 : -0.35,
            education: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.42 && s.urbanity < 0.62 && s.moisture > 0.58 ? 0.35 : -0.35,
            healthcare: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.5 && s.urbanity < 0.64 && s.moisture < 0.4 ? 0.35 : -0.35,
        };
    }
    if (style === 'coastal') {
        return {
            waterMax: 0,
            forest: (s: FieldSample) => (s.isWater ? -1 : s.elevation - 0.28 - s.urbanity * 0.72),
            grass: (s: FieldSample) => (s.isWater ? -1 : s.elevation - 0.14 - s.urbanity * 0.55),
            farmland: (s: FieldSample) =>
                s.isWater
                    ? -1
                    : s.elevation > 0.05 && s.elevation < 0.26 && s.moisture < 0.58 && s.urbanity < 0.24
                      ? 0.32
                      : -0.4,
            park: (s: FieldSample) =>
                s.isWater
                    ? -1
                    : s.elevation > 0.015 && s.elevation < 0.12 && s.urbanity > 0.22 && s.moisture > 0.45
                      ? 0.42
                      : -0.5,
            residential: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.23),
            commercial: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.62),
            industrial: (s: FieldSample) =>
                s.isWater
                    ? -1
                    : s.elevation < 0.14 && s.urbanity > 0.16 && s.urbanity < 0.36 && s.moisture < 0.5
                      ? 0.35
                      : -0.35,
            education: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.42 && s.urbanity < 0.6 && s.moisture > 0.54 ? 0.35 : -0.35,
            healthcare: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.48 && s.urbanity < 0.64 && s.moisture < 0.46 ? 0.35 : -0.35,
        };
    }
    if (style === 'island') {
        return {
            waterMax: 0,
            forest: (s: FieldSample) => (s.isWater ? -1 : s.elevation - 0.22 - s.urbanity * 0.75),
            grass: (s: FieldSample) => (s.isWater ? -1 : s.elevation - 0.05 - s.urbanity * 0.6),
            farmland: (s: FieldSample) =>
                s.isWater
                    ? -1
                    : s.elevation > 0.06 && s.elevation < 0.2 && s.moisture < 0.5 && s.urbanity < 0.2
                      ? 0.3
                      : -0.4,
            park: (s: FieldSample) =>
                s.isWater
                    ? -1
                    : s.elevation > 0.02 && s.elevation < 0.14 && s.urbanity > 0.26 && s.moisture > 0.54
                      ? 0.4
                      : -0.5,
            residential: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.24),
            commercial: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.62),
            industrial: (s: FieldSample) =>
                s.isWater
                    ? -1
                    : s.elevation < 0.18 && s.urbanity > 0.15 && s.urbanity < 0.36 && s.moisture < 0.48
                      ? 0.35
                      : -0.35,
            education: (s: FieldSample) =>
                s.isWater ? -1 : s.urbanity > 0.44 && s.urbanity < 0.6 && s.moisture > 0.56 ? 0.35 : -0.35,
            healthcare: () => -1,
        };
    }
    // fjord
    return {
        waterMax: 0,
        forest: (s: FieldSample) => (s.isWater ? -1 : 0.74 - Math.abs(s.elevation - 0.38) * 2.0 - s.urbanity * 0.8),
        grass: (s: FieldSample) => (s.isWater ? -1 : s.elevation - 0.54),
        farmland: (s: FieldSample) =>
            s.isWater
                ? -1
                : s.elevation > 0.02 && s.elevation < 0.18 && s.slope < 1.3 && s.urbanity < 0.22
                  ? 0.3
                  : -0.4,
        park: (s: FieldSample) => (s.isWater ? -1 : s.urbanity > 0.3 && s.moisture > 0.58 ? 0.4 : -0.5),
        residential: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.26),
        commercial: (s: FieldSample) => (s.isWater ? -1 : s.urbanity - 0.64),
        industrial: (s: FieldSample) =>
            s.isWater
                ? -1
                : s.elevation < 0.2 && s.urbanity > 0.16 && s.urbanity < 0.36 && s.moisture < 0.46
                  ? 0.35
                  : -0.35,
        education: () => -1,
        healthcare: () => -1,
    };
}

/**
 * Samples the continuous terrain field over target blocks (plus a padded halo)
 * and extracts clipped, non-overlapping semantic polygons aligned to exact block borders.
 * When `cityBlocks` from the planar road graph are provided, urban zones (`landuse-*`
 * and street-framed `area-park`) are carved directly from closed street blocks to match
 * RMP's crisp real-city cartographic aesthetic.
 */
export function extractTerrain(
    field: TerrainField,
    targetBlocks: readonly Tile[],
    hubs: readonly Hub[],
    cityBlocks: readonly ExtractedCityBlock[] = []
): ExtractedTerrain {
    const pad = BLOCK_SIZE * 0.15;
    let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
    for (const block of targetBlocks) {
        const b = blockBounds(block);
        minX = Math.min(minX, b.minX);
        minY = Math.min(minY, b.minY);
        maxX = Math.max(maxX, b.maxX);
        maxY = Math.max(maxY, b.maxY);
    }
    const originX = Math.floor((minX - pad) / GRID_STEP) * GRID_STEP;
    const originY = Math.floor((minY - pad) / GRID_STEP) * GRID_STEP;
    const endX = Math.ceil((maxX + pad) / GRID_STEP) * GRID_STEP;
    const endY = Math.ceil((maxY + pad) / GRID_STEP) * GRID_STEP;
    const cols = Math.round((endX - originX) / GRID_STEP) + 1;
    const rows = Math.round((endY - originY) / GRID_STEP) + 1;

    const samples: FieldSample[] = new Array(cols * rows);
    const sampleWeights: (readonly StyleWeight[])[] | null = field.sampleStyleWeights ? new Array(cols * rows) : null;
    const waterScalar = new Float32Array(cols * rows);
    for (let gy = 0; gy < rows; gy++) {
        const wy = originY + gy * GRID_STEP;
        for (let gx = 0; gx < cols; gx++) {
            const wx = originX + gx * GRID_STEP;
            const idx = gy * cols + gx;
            const s = field.sample(wx, wy, hubs);
            samples[idx] = s;
            if (sampleWeights && field.sampleStyleWeights) {
                sampleWeights[idx] = field.sampleStyleWeights(wx, wy);
            }
            waterScalar[idx] = -s.elevation;
        }
    }

    const targetMask = unionRects(targetBlocks);
    const waterPolygons = clipToTargetBlocks(
        marchingSquaresPolygons(waterScalar, cols, rows, originX, originY, GRID_STEP, 0),
        targetMask
    );

    const rulesCache = new Map<WorldGenStyle, ReturnType<typeof pickStyleThresholds>>();
    const getRules = (s: WorldGenStyle) => {
        let r = rulesCache.get(s);
        if (!r) {
            r = pickStyleThresholds(s);
            rulesCache.set(s, r);
        }
        return r;
    };
    const baseRules = getRules(field.style);
    type RuleKey = Exclude<keyof ReturnType<typeof pickStyleThresholds>, 'waterMax'>;
    const extract = (key: RuleKey, subtractWater = true): MultiPolygon => {
        const grid = new Float32Array(cols * rows);
        if (sampleWeights) {
            for (let i = 0; i < samples.length; i++) {
                const ws = sampleWeights[i];
                let val = 0;
                for (const { style: s, weight } of ws) {
                    val += weight * getRules(s)[key](samples[i]);
                }
                grid[i] = val;
            }
        } else {
            const fn = baseRules[key];
            for (let i = 0; i < samples.length; i++) grid[i] = fn(samples[i]);
        }
        let polys = clipToTargetBlocks(
            marchingSquaresPolygons(grid, cols, rows, originX, originY, GRID_STEP, 0),
            targetMask
        );
        if (subtractWater && polys.length && waterPolygons.length) {
            polys = combinePolygons(polys, waterPolygons, 'difference').filter(p => polygonArea([p]) >= 40);
        }
        return polys;
    };

    const farmland = extract('farmland');
    const grass = extract('grass');
    const forest = extract('forest');
    let park = extract('park');
    let residential = extract('residential');
    let commercial = extract('commercial');
    let industrial = extract('industrial');
    let education = extract('education');
    let healthcare = extract('healthcare');

    const zonedBlocks: ZonedCityBlock[] = [];
    if (cityBlocks.length > 0) {
        const rng = createRng(`${field.seed}:${field.style}:${field.populationDensity}:zoning`);
        const parkList: MultiPolygon[] = [];
        const resList: MultiPolygon[] = [];
        const comList: MultiPolygon[] = [];
        const indList: MultiPolygon[] = [];
        const eduList: MultiPolygon[] = [];
        const hltList: MultiPolygon[] = [];

        const coreR = field.densityProfile.coreRadius;
        for (const block of cityBlocks) {
            const quantizedRing: number[][] = [];
            for (const [rx, ry] of block.ring) {
                const x = Math.round(rx * 100) / 100;
                const y = Math.round(ry * 100) / 100;
                const prev = quantizedRing[quantizedRing.length - 1];
                if (!prev || prev[0] !== x || prev[1] !== y) {
                    quantizedRing.push([x, y]);
                }
            }
            if (quantizedRing.length < 3) continue;
            const raw: MultiPolygon = normalizePolygons([[quantizedRing]]);
            let clipped = clipToTargetBlocks(raw, targetMask);
            if (!clipped.length) continue;
            if (waterPolygons.length) {
                clipped = combinePolygons(clipped, waterPolygons, 'difference').filter(p => polygonArea([p]) >= 40);
                if (!clipped.length) continue;
            }
            const distCore = Math.hypot(block.centroid.x - field.cityCenter.x, block.centroid.y - field.cityCenter.y);
            const urb = field.sampleUrbanity(block.centroid.x, block.centroid.y, hubs);
            const elev = field.sampleElevation(block.centroid.x, block.centroid.y);
            const moist = field.sampleMoisture(block.centroid.x, block.centroid.y);

            let kind: AreaKind = 'landuse-residential';
            if (distCore < coreR * 0.34 && urb > 0.56) {
                kind = rng.chance(0.08) ? 'area-park' : 'landuse-commercial';
            } else if (urb > 0.72) {
                kind = rng.chance(0.55) ? 'landuse-commercial' : rng.chance(0.16) ? 'area-park' : 'landuse-residential';
            } else if (rng.chance(0.085)) {
                kind = 'area-park';
            } else if (block.area >= 900 && rng.chance(0.045)) {
                kind = rng.chance(0.55) ? 'landuse-education' : 'landuse-healthcare';
            } else if (
                (distCore > coreR * 0.66 ||
                    (elev < 0.11 &&
                        (field.style === 'island' || field.style === 'fjord' || field.style === 'coastal'))) &&
                moist < 0.5 &&
                rng.chance(0.28)
            ) {
                kind = 'landuse-industrial';
            }

            zonedBlocks.push({ block, kind, polygons: clipped });
            if (kind === 'area-park') parkList.push(clipped);
            else if (kind === 'landuse-commercial') comList.push(clipped);
            else if (kind === 'landuse-industrial') indList.push(clipped);
            else if (kind === 'landuse-education') eduList.push(clipped);
            else if (kind === 'landuse-healthcare') hltList.push(clipped);
            else resList.push(clipped);
        }

        // Prefer crisp street-framed block landuse; merge background contour residential
        // without double-counting overlapping area.
        const flatten = (list: MultiPolygon[]): MultiPolygon => list.flatMap(mp => mp);
        const allBlockMask = flatten([...parkList, ...comList, ...indList, ...eduList, ...hltList, ...resList]);
        if (parkList.length) park = flatten(parkList);
        if (comList.length) commercial = flatten(comList);
        if (indList.length) industrial = flatten(indList);
        if (eduList.length) education = flatten(eduList);
        if (hltList.length) healthcare = flatten(hltList);
        if (resList.length) {
            let bgRes = residential;
            if (bgRes.length && allBlockMask.length) {
                for (let i = 0; i < allBlockMask.length && bgRes.length; i += 48) {
                    bgRes = combinePolygons(bgRes, allBlockMask.slice(i, i + 48), 'difference').filter(
                        p => polygonArea([p]) >= 40
                    );
                }
            }
            residential = [...flatten(resList), ...bgRes];
        }
    }

    const rawLayers: TerrainLayerPolygons[] = [
        { kind: 'area-farmland', polygons: farmland },
        { kind: 'area-grass', polygons: grass },
        { kind: 'area-forest', polygons: forest },
        { kind: 'area-park', polygons: park },
        { kind: 'landuse-residential', polygons: residential },
        { kind: 'landuse-commercial', polygons: commercial },
        { kind: 'landuse-industrial', polygons: industrial },
        { kind: 'landuse-education', polygons: education },
        { kind: 'landuse-healthcare', polygons: healthcare },
        { kind: 'area-water', polygons: waterPolygons },
    ];
    const layers = rawLayers.filter(entry => entry.polygons.length > 0);

    const urbanPolygons = new Map<AreaKind, MultiPolygon>();
    if (residential.length) urbanPolygons.set('landuse-residential', residential);
    if (commercial.length) urbanPolygons.set('landuse-commercial', commercial);
    if (industrial.length) urbanPolygons.set('landuse-industrial', industrial);
    if (education.length) urbanPolygons.set('landuse-education', education);
    if (healthcare.length) urbanPolygons.set('landuse-healthcare', healthcare);

    return {
        layers,
        waterPolygons,
        urbanPolygons,
        zonedBlocks,
        bounds: { minX, minY, maxX, maxY },
        samples,
        cols,
        rows,
        originX,
        originY,
    };
}
