import { Delaunay } from 'd3-delaunay';
import RBush from 'rbush';
import { geometryBounds, resolveBezierAnchors, simplifyPoints } from '../geometry';
import { BLOCK_SIZE, type Anchor, type Feature, type LineKind, type Point, type Tile } from '../model';
import { GridStorage } from './grid-storage';
import { PlanarGraph, type ExtractedCityBlock } from './planar-graph';
import { createRng } from './prng';
import type { GeneratedRiver } from './rivers';
import type { TensorField } from './tensor-field';
import { blockBounds, type Hub, type TerrainField } from './terrain-field';
import type { WorldGenStyle } from './types';

export interface GeneratedRoad {
    id: string;
    kind: LineKind;
    anchors: Anchor[];
    nameBucket?: 'expressway' | 'arterial' | 'collector';
    points: Point[];
}

interface GeneratedRoadNetwork {
    roads: GeneratedRoad[];
    cityBlocks: ExtractedCityBlock[];
}

interface BorderPortal {
    point: Point;
    inwardDir: Point;
    kind: LineKind;
}

const ROAD_GRID = 24;
const SEA_SHORE_ELEV = 0.015;

class MinHeap {
    private keys: number[] = [];
    private vals: number[] = [];
    get size() {
        return this.keys.length;
    }
    push(key: number, val: number) {
        this.keys.push(key);
        this.vals.push(val);
        let i = this.keys.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (this.keys[p] <= this.keys[i]) break;
            [this.keys[p], this.keys[i]] = [this.keys[i], this.keys[p]];
            [this.vals[p], this.vals[i]] = [this.vals[i], this.vals[p]];
            i = p;
        }
    }
    pop(): number {
        const out = this.vals[0];
        const lk = this.keys.pop()!;
        const lv = this.vals.pop()!;
        if (this.keys.length > 0) {
            this.keys[0] = lk;
            this.vals[0] = lv;
            let i = 0;
            const n = this.keys.length;
            while (true) {
                let s = i;
                const l = (i << 1) + 1;
                const r = l + 1;
                if (l < n && this.keys[l] < this.keys[s]) s = l;
                if (r < n && this.keys[r] < this.keys[s]) s = r;
                if (s === i) break;
                [this.keys[i], this.keys[s]] = [this.keys[s], this.keys[i]];
                [this.vals[i], this.vals[s]] = [this.vals[s], this.vals[i]];
                i = s;
            }
        }
        return out;
    }
}

const DIRS: readonly [number, number, number][] = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, Math.SQRT2],
    [-1, 1, Math.SQRT2],
    [1, -1, Math.SQRT2],
    [-1, -1, Math.SQRT2],
];

function haloBlocks(targetBlocks: readonly Tile[]): Tile[] {
    const map = new Map<string, Tile>();
    for (const b of targetBlocks) {
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                const nb = { x: b.x + dx, y: b.y + dy };
                map.set(`${nb.x},${nb.y}`, nb);
            }
        }
    }
    return [...map.values()];
}

function insideTarget(p: Point, targetBlocks: readonly Tile[], margin = 0): boolean {
    for (const block of targetBlocks) {
        const b = blockBounds(block);
        if (p.x >= b.minX - margin && p.x <= b.maxX + margin && p.y >= b.minY - margin && p.y <= b.maxY + margin) {
            return true;
        }
    }
    return false;
}

/** Liang–Barsky exact intersection of segment (a->b) with a single block rect. */
function segmentBlockParam(
    a: Point,
    b: Point,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number
): [number, number] | null {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let t0 = 0;
    let t1 = 1;
    const checks: [number, number][] = [
        [-dx, a.x - minX],
        [dx, maxX - a.x],
        [-dy, a.y - minY],
        [dy, maxY - a.y],
    ];
    for (const [p, q] of checks) {
        if (Math.abs(p) < 1e-9) {
            if (q < -1e-6) return null;
        } else {
            const t = q / p;
            if (p < 0) {
                if (t > t1) return null;
                if (t > t0) t0 = t;
            } else {
                if (t < t0) return null;
                if (t < t1) t1 = t;
            }
        }
    }
    return t0 <= t1 ? [t0, t1] : null;
}

/**
 * Clips a polyline strictly to the union of `targetBlocks` with EXACT boundary
 * intersection points so outgoing roads touch shared block seams with 0 px gap
 * and never spill into unowned neighbor blocks.
 */
export function clipPolylineExactToBlocks(points: readonly Point[], targetBlocks: readonly Tile[]): Point[][] {
    if (points.length < 2) return [];
    const boundsList = targetBlocks.map(blockBounds);
    const runs: Point[][] = [];
    let current: Point[] = [];

    const flush = () => {
        if (current.length >= 2) runs.push(current);
        current = [];
    };

    const pushPt = (p: Point) => {
        const last = current[current.length - 1];
        if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.05) {
            current.push(p);
        }
    };

    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1];
        const b = points[i];
        // Collect merged [t0, t1] intervals where segment (a->b) lies inside ANY target block.
        const intervals: [number, number][] = [];
        for (const bb of boundsList) {
            const hit = segmentBlockParam(a, b, bb.minX, bb.minY, bb.maxX, bb.maxY);
            if (hit) intervals.push(hit);
        }
        if (!intervals.length) {
            flush();
            continue;
        }
        intervals.sort((x, y) => x[0] - y[0]);
        const merged: [number, number][] = [intervals[0]];
        for (let k = 1; k < intervals.length; k++) {
            const prev = merged[merged.length - 1];
            const curr = intervals[k];
            if (curr[0] <= prev[1] + 1e-4) prev[1] = Math.max(prev[1], curr[1]);
            else merged.push(curr);
        }

        for (const [t0, t1] of merged) {
            if (t1 - t0 < 1e-4) continue;
            const p0 = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 };
            const p1 = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 };
            if (t0 > 1e-4) flush();
            pushPt(p0);
            pushPt(p1);
            if (t1 < 1 - 1e-4) flush();
        }
    }
    flush();
    return runs;
}

/**
 * Extracts road boundary portals from `existingFeatures` along outer seams of
 * `targetBlocks` so secondary block continuation aligns seamlessly with zero dead-ends.
 */
function extractBorderPortals(
    existingFeatures: readonly Feature[] | undefined,
    targetBlocks: readonly Tile[]
): BorderPortal[] {
    if (!existingFeatures?.length || !targetBlocks.length) return [];
    const targetKeys = new Set(targetBlocks.map(b => `${b.x},${b.y}`));

    // Enumerate outer edges of targetBlocks with inward unit normals.
    interface Edge {
        axis: 'x' | 'y';
        coord: number;
        lo: number;
        hi: number;
        nx: number;
        ny: number;
    }
    const edges: Edge[] = [];
    for (const block of targetBlocks) {
        const bb = blockBounds(block);
        if (!targetKeys.has(`${block.x - 1},${block.y}`)) {
            edges.push({ axis: 'x', coord: bb.minX, lo: bb.minY, hi: bb.maxY, nx: 1, ny: 0 });
        }
        if (!targetKeys.has(`${block.x + 1},${block.y}`)) {
            edges.push({ axis: 'x', coord: bb.maxX, lo: bb.minY, hi: bb.maxY, nx: -1, ny: 0 });
        }
        if (!targetKeys.has(`${block.x},${block.y - 1}`)) {
            edges.push({ axis: 'y', coord: bb.minY, lo: bb.minX, hi: bb.maxX, nx: 0, ny: 1 });
        }
        if (!targetKeys.has(`${block.x},${block.y + 1}`)) {
            edges.push({ axis: 'y', coord: bb.maxY, lo: bb.minX, hi: bb.maxX, nx: 0, ny: -1 });
        }
    }

    const portals: BorderPortal[] = [];
    const snapTol = 12;

    const tryAddPortal = (p: Point, dir: Point, kind: LineKind) => {
        for (const e of edges) {
            if (e.axis === 'x') {
                if (Math.abs(p.x - e.coord) <= snapTol && p.y >= e.lo + 2 && p.y <= e.hi - 2) {
                    const exact = { x: e.coord, y: p.y };
                    // Ensure direction heads inward into targetBlocks (bias gently inward if nearly parallel).
                    let ix = dir.x;
                    let iy = dir.y;
                    const len = Math.hypot(ix, iy) || 1;
                    ix /= len;
                    iy /= len;
                    if (ix * e.nx + iy * e.ny < 0.2) {
                        ix = e.nx;
                        iy = iy * 0.2;
                    }
                    const ilen = Math.hypot(ix, iy) || 1;
                    ix /= ilen;
                    iy /= ilen;
                    if (portals.some(other => Math.hypot(other.point.x - exact.x, other.point.y - exact.y) < 4)) {
                        return;
                    }
                    portals.push({ point: exact, inwardDir: { x: ix, y: iy }, kind });
                    return;
                }
            } else {
                if (Math.abs(p.y - e.coord) <= snapTol && p.x >= e.lo + 2 && p.x <= e.hi - 2) {
                    const exact = { x: p.x, y: e.coord };
                    let ix = dir.x;
                    let iy = dir.y;
                    const len = Math.hypot(ix, iy) || 1;
                    ix /= len;
                    iy /= len;
                    if (ix * e.nx + iy * e.ny < 0.2) {
                        ix = ix * 0.2;
                        iy = e.ny;
                    }
                    const ilen = Math.hypot(ix, iy) || 1;
                    ix /= ilen;
                    iy /= ilen;
                    if (portals.some(other => Math.hypot(other.point.x - exact.x, other.point.y - exact.y) < 4)) {
                        return;
                    }
                    portals.push({ point: exact, inwardDir: { x: ix, y: iy }, kind });
                    return;
                }
            }
        }
    };

    for (const f of existingFeatures) {
        if (!f.kind.startsWith('road-') || f.kind === 'road-area' || f.kind === 'road-path') continue;
        if (f.geometry.type !== 'bezier' || f.geometry.anchors.length < 2) continue;
        const a = f.geometry.anchors;
        const kind = f.kind as LineKind;
        // Start tip pointing outward from existing road (so reverse of a[1]-a[0]).
        tryAddPortal({ x: a[0].x, y: a[0].y }, { x: a[0].x - a[1].x, y: a[0].y - a[1].y }, kind);
        // End tip pointing outward from existing road.
        const n = a.length;
        tryAddPortal(
            { x: a[n - 1].x, y: a[n - 1].y },
            { x: a[n - 1].x - a[n - 2].x, y: a[n - 1].y - a[n - 2].y },
            kind
        );
    }

    return portals;
}

function smoothPolyline(points: Point[]): Point[] {
    if (points.length < 3) return points;
    const out: Point[] = [points[0]];
    for (let i = 1; i < points.length - 1; i++) {
        out.push({
            x: points[i - 1].x * 0.22 + points[i].x * 0.56 + points[i + 1].x * 0.22,
            y: points[i - 1].y * 0.22 + points[i].y * 0.56 + points[i + 1].y * 0.22,
        });
    }
    out.push(points.at(-1)!);
    return out;
}

function toAnchors(points: Point[], prefix: string, tolerance = 4): Anchor[] {
    const simplified = tolerance > 0 ? simplifyPoints(points, tolerance) : points;
    if (simplified.length < 2) return [];
    const raw: Anchor[] = simplified.map((p, i) => ({
        id: `${prefix}-${i}`,
        x: p.x,
        y: p.y,
        auto: true,
        in: { x: 0, y: 0 },
        out: { x: 0, y: 0 },
        mode: 'smooth',
    }));
    return resolveBezierAnchors(raw);
}

interface OuterEdge {
    axis: 'x' | 'y';
    coord: number;
    lo: number;
    hi: number;
}

interface RoadCandidate {
    kind: LineKind;
    points: Point[];
    isPortal?: boolean;
}

interface SegBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    roadIdx: number;
    segIdx: number;
}

function distToEdges(p: Point, edges: readonly OuterEdge[]): number {
    let best = Infinity;
    for (const e of edges) {
        let d: number;
        if (e.axis === 'x') {
            const clampedY = Math.max(e.lo, Math.min(e.hi, p.y));
            d = Math.hypot(p.x - e.coord, p.y - clampedY);
        } else {
            const clampedX = Math.max(e.lo, Math.min(e.hi, p.x));
            d = Math.hypot(p.x - clampedX, p.y - e.coord);
        }
        if (d < best) best = d;
    }
    return best;
}

function splitOuterEdges(
    targetBlocks: readonly Tile[],
    populatedNeighborKeys: ReadonlySet<string>
): { populatedEdges: OuterEdge[]; openEdges: OuterEdge[] } {
    const targetKeys = new Set(targetBlocks.map(b => `${b.x},${b.y}`));
    const populatedEdges: OuterEdge[] = [];
    const openEdges: OuterEdge[] = [];
    const push = (nbx: number, nby: number, edge: OuterEdge) => {
        if (targetKeys.has(`${nbx},${nby}`)) return;
        if (populatedNeighborKeys.has(`${nbx},${nby}`)) populatedEdges.push(edge);
        else openEdges.push(edge);
    };
    for (const block of targetBlocks) {
        const bb = blockBounds(block);
        push(block.x - 1, block.y, { axis: 'x', coord: bb.minX, lo: bb.minY, hi: bb.maxY });
        push(block.x + 1, block.y, { axis: 'x', coord: bb.maxX, lo: bb.minY, hi: bb.maxY });
        push(block.x, block.y - 1, { axis: 'y', coord: bb.minY, lo: bb.minX, hi: bb.maxX });
        push(block.x, block.y + 1, { axis: 'y', coord: bb.maxY, lo: bb.minX, hi: bb.maxX });
    }
    return { populatedEdges, openEdges };
}

function nearAnyPortal(p: Point, portals: readonly BorderPortal[], radius: number): boolean {
    const r2 = radius * radius;
    for (const portal of portals) {
        const dx = p.x - portal.point.x;
        const dy = p.y - portal.point.y;
        if (dx * dx + dy * dy <= r2) return true;
    }
    return false;
}

function isProtectedSeamEndpoint(p: Point, openEdges: readonly OuterEdge[], portals: readonly BorderPortal[]): boolean {
    return isOnOuterBlockEdge(p, openEdges, 2) || nearAnyPortal(p, portals, 6);
}

function isOnOuterBlockEdge(p: Point, outerEdges: readonly OuterEdge[], tol = 2): boolean {
    for (const e of outerEdges) {
        if (e.axis === 'x') {
            if (Math.abs(p.x - e.coord) <= tol && p.y >= e.lo - tol && p.y <= e.hi + tol) return true;
        } else if (Math.abs(p.y - e.coord) <= tol && p.x >= e.lo - tol && p.x <= e.hi + tol) {
            return true;
        }
    }
    return false;
}

function segmentIntersectT(a: Point, b: Point, c: Point, d: Point): number | null {
    const rx = b.x - a.x;
    const ry = b.y - a.y;
    const sx = d.x - c.x;
    const sy = d.y - c.y;
    const denom = rx * sy - ry * sx;
    if (Math.abs(denom) <= 1e-8) return null;
    const qpx = c.x - a.x;
    const qpy = c.y - a.y;
    const t = (qpx * sy - qpy * sx) / denom;
    const u = (qpx * ry - qpy * rx) / denom;
    const EPS = 1e-6;
    if (t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS) {
        return Math.max(0, Math.min(1, t));
    }
    return null;
}

function interpolateAtDist(pts: readonly Point[], cum: readonly number[], dist: number): Point {
    if (dist <= 0) return { x: pts[0].x, y: pts[0].y };
    const last = pts.length - 1;
    if (dist >= cum[last]) return { x: pts[last].x, y: pts[last].y };
    for (let i = 0; i < last; i++) {
        if (dist <= cum[i + 1]) {
            const segLen = cum[i + 1] - cum[i];
            const t = segLen > 1e-8 ? (dist - cum[i]) / segLen : 0;
            return {
                x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
                y: pts[i].y + (pts[i + 1].y - pts[i].y) * t,
            };
        }
    }
    return { x: pts[last].x, y: pts[last].y };
}

function slicePolylineByArcLen(pts: readonly Point[], cum: readonly number[], startD: number, endD: number): Point[] {
    const out: Point[] = [];
    const pushUnique = (p: Point) => {
        const prev = out[out.length - 1];
        if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) >= 0.25) {
            out.push(p);
        }
    };
    pushUnique(interpolateAtDist(pts, cum, startD));
    for (let i = 1; i < pts.length - 1; i++) {
        if (cum[i] > startD + 0.25 && cum[i] < endD - 0.25) {
            pushUnique({ x: pts[i].x, y: pts[i].y });
        }
    }
    pushUnique(interpolateAtDist(pts, cum, endD));
    return out;
}

/**
 * Trims short protruding dead-end stubs past road intersections while leaving
 * longer dead-end roads and outer block-seam portal endpoints untouched.
 */
function trimShortRoadStubs(
    candidates: RoadCandidate[],
    field: TerrainField,
    openEdges: readonly OuterEdge[],
    populatedEdges: readonly OuterEdge[],
    portals: readonly BorderPortal[],
    maxStubLen: number
): void {
    for (let pass = 0; pass < 6; pass++) {
        const tree = new RBush<SegBox>();
        const boxes: SegBox[] = [];
        for (let rIdx = 0; rIdx < candidates.length; rIdx++) {
            const pts = candidates[rIdx].points;
            for (let sIdx = 0; sIdx < pts.length - 1; sIdx++) {
                const a = pts[sIdx];
                const b = pts[sIdx + 1];
                boxes.push({
                    minX: Math.min(a.x, b.x),
                    minY: Math.min(a.y, b.y),
                    maxX: Math.max(a.x, b.x),
                    maxY: Math.max(a.y, b.y),
                    roadIdx: rIdx,
                    segIdx: sIdx,
                });
            }
        }
        tree.load(boxes);

        let changed = false;
        const updates: { idx: number; points: Point[] }[] = [];
        for (let rIdx = 0; rIdx < candidates.length; rIdx++) {
            const cand = candidates[rIdx];
            const pts = cand.points;
            if (pts.length < 2) continue;
            const first = pts[0];
            const last = pts[pts.length - 1];
            if (Math.hypot(first.x - last.x, first.y - last.y) < 2) continue;

            const cum: number[] = [0];
            for (let i = 1; i < pts.length; i++) {
                cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
            }
            const totalLen = cum[cum.length - 1];
            if (totalLen < (cand.isPortal ? 6 : 16)) continue;

            let firstDist = Infinity;
            let lastDist = -Infinity;
            for (let sIdx = 0; sIdx < pts.length - 1; sIdx++) {
                const a = pts[sIdx];
                const b = pts[sIdx + 1];
                const segLen = cum[sIdx + 1] - cum[sIdx];
                if (segLen <= 1e-6) continue;
                const hits = tree.search({
                    minX: Math.min(a.x, b.x) - 0.01,
                    minY: Math.min(a.y, b.y) - 0.01,
                    maxX: Math.max(a.x, b.x) + 0.01,
                    maxY: Math.max(a.y, b.y) + 0.01,
                });
                for (const h of hits) {
                    if (h.roadIdx === rIdx) continue;
                    const qPts = candidates[h.roadIdx].points;
                    const t = segmentIntersectT(a, b, qPts[h.segIdx], qPts[h.segIdx + 1]);
                    if (t === null) continue;
                    const ix = a.x + (b.x - a.x) * t;
                    const iy = a.y + (b.y - a.y) * t;
                    if (field.sampleElevation(ix, iy) < SEA_SHORE_ELEV) continue;
                    const d = cum[sIdx] + t * segLen;
                    if (d < firstDist) firstDist = d;
                    if (d > lastDist) lastDist = d;
                }
            }

            const startHitsUnmatchedPop =
                !cand.isPortal &&
                populatedEdges.length > 0 &&
                isOnOuterBlockEdge(first, populatedEdges, 4) &&
                !nearAnyPortal(first, portals, 6);
            const endHitsUnmatchedPop =
                !cand.isPortal &&
                populatedEdges.length > 0 &&
                isOnOuterBlockEdge(last, populatedEdges, 4) &&
                !nearAnyPortal(last, portals, 6);

            const canTrimStart = !isProtectedSeamEndpoint(first, openEdges, portals);
            const canTrimEnd = !isProtectedSeamEndpoint(last, openEdges, portals);

            let newStart = canTrimStart && firstDist > 0.2 && firstDist <= maxStubLen ? firstDist : 0;
            let newEnd =
                canTrimEnd && totalLen - lastDist > 0.2 && totalLen - lastDist <= maxStubLen ? lastDist : totalLen;

            if (startHitsUnmatchedPop) {
                newStart = Number.isFinite(firstDist) && firstDist <= 96 ? firstDist : Math.max(newStart, 12);
            }
            if (endHitsUnmatchedPop) {
                newEnd =
                    Number.isFinite(lastDist) && totalLen - lastDist <= 96 ? lastDist : Math.min(newEnd, totalLen - 12);
            }

            if (newStart > 0 || newEnd < totalLen) {
                const minKeep = cand.isPortal ? 6 : 14;
                if (newEnd - newStart >= minKeep) {
                    const sliced = slicePolylineByArcLen(pts, cum, newStart, newEnd);
                    if (sliced.length >= 2) {
                        updates.push({ idx: rIdx, points: sliced });
                        changed = true;
                    }
                } else if (startHitsUnmatchedPop || endHitsUnmatchedPop) {
                    updates.push({ idx: rIdx, points: [] });
                    changed = true;
                }
            }
        }
        for (const u of updates) {
            candidates[u.idx].points = u.points;
        }
        if (!changed) break;
    }
}

function polylineLength(pts: readonly Point[]): number {
    let sum = 0;
    for (let i = 1; i < pts.length; i++) {
        sum += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    return sum;
}

function bisectShore(dryPt: Point, wetPt: Point, field: TerrainField, minElev: number): Point {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 5; k++) {
        const mid = (lo + hi) * 0.5;
        const x = dryPt.x + (wetPt.x - dryPt.x) * mid;
        const y = dryPt.y + (wetPt.y - dryPt.y) * mid;
        if (field.sampleElevation(x, y) >= minElev) lo = mid;
        else hi = mid;
    }
    return {
        x: dryPt.x + (wetPt.x - dryPt.x) * lo,
        y: dryPt.y + (wetPt.y - dryPt.y) * lo,
    };
}

/**
 * Retracts leading/trailing submerged endpoints back to the dry shoreline while
 * preserving interior bridge spans whose both endpoints lie on dry land.
 */
function trimWaterEnds(points: readonly Point[], field: TerrainField, minElev = SEA_SHORE_ELEV): Point[] {
    let start = -1;
    let end = -1;
    for (let i = 0; i < points.length; i++) {
        if (field.sampleElevation(points[i].x, points[i].y) >= minElev) {
            if (start === -1) start = i;
            end = i;
        }
    }
    if (start === -1 || end <= start) return [];
    const trimmed = points.slice(start, end + 1);
    if (start > 0) {
        const shore = bisectShore(points[start], points[start - 1], field, minElev);
        if (Math.hypot(shore.x - trimmed[0].x, shore.y - trimmed[0].y) > 0.5) {
            trimmed.unshift(shore);
        }
    }
    if (end < points.length - 1) {
        const shore = bisectShore(points[end], points[end + 1], field, minElev);
        if (Math.hypot(shore.x - trimmed.at(-1)!.x, shore.y - trimmed.at(-1)!.y) > 0.5) {
            trimmed.push(shore);
        }
    }
    return trimmed;
}

function isDry(field: TerrainField, p: Point, rivers: readonly GeneratedRiver[]): boolean {
    if (field.sampleElevation(p.x, p.y) < 0.01) return false;
    for (const r of rivers) {
        const half = r.width * 0.55;
        for (let i = 1; i < r.points.length; i++) {
            const a = r.points[i - 1];
            const b = r.points[i];
            if (
                p.x < Math.min(a.x, b.x) - half ||
                p.x > Math.max(a.x, b.x) + half ||
                p.y < Math.min(a.y, b.y) - half ||
                p.y > Math.max(a.y, b.y) + half
            ) {
                continue;
            }
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len2 = dx * dx + dy * dy || 1;
            const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
            if (Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) < half) return false;
        }
    }
    return true;
}

function streamlineTurned(seed: Point, originalDir: Point, point: Point, dir: Point): boolean {
    if (originalDir.x * dir.x + originalDir.y * dir.y < 0) {
        const perpX = originalDir.y;
        const perpY = -originalDir.x;
        const isLeft = (point.x - seed.x) * perpX + (point.y - seed.y) * perpY < 0;
        const dirUp = dir.x * perpX + dir.y * perpY > 0;
        return isLeft === dirUp;
    }
    return false;
}

interface RawStreamline {
    kind: LineKind;
    major: boolean;
    points: Point[];
    isPortal?: boolean;
}

/**
 * Generates a collector-dominant, radial/irregular terrain-adaptive road network
 * with exact cross-block seam clipping and portal continuation:
 * - Tier 1: Delaunay/Gabriel inter-hub trunks, radial star-arm spokes, and organic non-circular beltways
 * - Tier 2: Sparse primary `road-arterial` skeleton via ProbableTrain dual-grid streamlines
 * - Tier 3A: Dense dominant `road-collector` urban street mesh via dual-grid streamlines
 * - Tier 3B: Fine inner-block `road-local` streets + Voronoi connectors on hills/mountains
 * - Border portals from `existingFeatures` are continued straight into `targetBlocks` with exact seam endpoints
 */
export function generateRoads(
    field: TerrainField,
    tensorField: TensorField,
    targetBlocks: readonly Tile[],
    seed: string,
    rivers: readonly GeneratedRiver[],
    hubsInTarget: readonly Hub[],
    existingFeatures?: readonly Feature[]
): GeneratedRoadNetwork {
    if (!targetBlocks.length) return { roads: [], cityBlocks: [] };
    const style: WorldGenStyle = field.style;
    const dp = field.densityProfile;
    const targetKeys = new Set(targetBlocks.map(b => `${b.x},${b.y}`));
    const rawHaloBlocks = haloBlocks(targetBlocks);

    // Detect already-populated neighbor blocks from `existingFeatures` so new highways
    // never route toward phantom halo hubs inside untouched neighbors.
    const populatedNeighborKeys = new Set<string>();
    const populatedNeighborBounds: ReturnType<typeof blockBounds>[] = [];
    if (existingFeatures?.length) {
        const featBounds = existingFeatures.map(f =>
            f.geometry.type === 'text'
                ? {
                      minX: f.geometry.position.x,
                      minY: f.geometry.position.y,
                      maxX: f.geometry.position.x,
                      maxY: f.geometry.position.y,
                  }
                : geometryBounds(f)
        );
        const inset = 28;
        for (const hb of rawHaloBlocks) {
            const key = `${hb.x},${hb.y}`;
            if (targetKeys.has(key)) continue;
            const bb = blockBounds(hb);
            const occupied = featBounds.some(
                fb =>
                    fb.minX <= bb.maxX - inset &&
                    fb.maxX >= bb.minX + inset &&
                    fb.minY <= bb.maxY - inset &&
                    fb.maxY >= bb.minY + inset
            );
            if (occupied) {
                populatedNeighborKeys.add(key);
                populatedNeighborBounds.push(bb);
            }
        }
    }
    const { populatedEdges, openEdges } = splitOuterEdges(targetBlocks, populatedNeighborKeys);
    const inPopulatedNeighbor = (p: Point) =>
        populatedNeighborBounds.some(b => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY);

    const searchBlocks = rawHaloBlocks.filter(hb => !populatedNeighborKeys.has(`${hb.x},${hb.y}`));
    const allHubs = field.hubsForBlocks(searchBlocks);
    if (
        !allHubs.some(h => h.id === field.coreHub.id) &&
        !populatedNeighborKeys.has(`${field.coreHub.block.x},${field.coreHub.block.y}`)
    ) {
        allHubs.push(field.coreHub);
    }

    const portals = extractBorderPortals(existingFeatures, targetBlocks);

    // ─── Compute target & A* bounds ───
    let tMinX = Infinity,
        tMinY = Infinity,
        tMaxX = -Infinity,
        tMaxY = -Infinity;
    for (const b of targetBlocks) {
        const bb = blockBounds(b);
        tMinX = Math.min(tMinX, bb.minX);
        tMinY = Math.min(tMinY, bb.minY);
        tMaxX = Math.max(tMaxX, bb.maxX);
        tMaxY = Math.max(tMaxY, bb.maxY);
    }

    const originX = Math.floor((tMinX - BLOCK_SIZE * 0.45) / ROAD_GRID) * ROAD_GRID;
    const originY = Math.floor((tMinY - BLOCK_SIZE * 0.45) / ROAD_GRID) * ROAD_GRID;
    const gridEndX = Math.ceil((tMaxX + BLOCK_SIZE * 0.45) / ROAD_GRID) * ROAD_GRID;
    const gridEndY = Math.ceil((tMaxY + BLOCK_SIZE * 0.45) / ROAD_GRID) * ROAD_GRID;
    const cols = Math.max(4, Math.ceil((gridEndX - originX) / ROAD_GRID) + 1);
    const rows = Math.max(4, Math.ceil((gridEndY - originY) / ROAD_GRID) + 1);
    const total = cols * rows;

    const elev = new Float32Array(total);
    const slope = new Float32Array(total);
    const isWater = new Uint8Array(total);
    const isRiver = new Uint8Array(total);
    const isPopulated = new Uint8Array(total);
    const reused = new Uint8Array(total);

    for (let gy = 0; gy < rows; gy++) {
        const wy = originY + gy * ROAD_GRID;
        for (let gx = 0; gx < cols; gx++) {
            const wx = originX + gx * ROAD_GRID;
            const e = field.sampleElevation(wx, wy);
            const g = field.sampleElevationGradient(wx, wy, 14);
            const idx = gy * cols + gx;
            elev[idx] = e;
            slope[idx] = g.slope;
            isWater[idx] = e < 0 ? 1 : 0;
            if (populatedNeighborBounds.length > 0 && inPopulatedNeighbor({ x: wx, y: wy })) {
                isPopulated[idx] = 1;
            }
        }
    }

    for (const river of rivers) {
        const half = Math.max(ROAD_GRID * 0.55, river.width * 0.75);
        for (const p of river.points) {
            const gx0 = Math.max(0, Math.floor((p.x - half - originX) / ROAD_GRID));
            const gx1 = Math.min(cols - 1, Math.ceil((p.x + half - originX) / ROAD_GRID));
            const gy0 = Math.max(0, Math.floor((p.y - half - originY) / ROAD_GRID));
            const gy1 = Math.min(rows - 1, Math.ceil((p.y + half - originY) / ROAD_GRID));
            for (let gy = gy0; gy <= gy1; gy++) {
                for (let gx = gx0; gx <= gx1; gx++) isRiver[gy * cols + gx] = 1;
            }
        }
    }

    const slopePenalty =
        style === 'plain'
            ? 2.0
            : style === 'coastal'
              ? 6.5
              : style === 'hills'
                ? 11
                : style === 'mountain'
                  ? 32
                  : style === 'fjord'
                    ? 26
                    : 10;
    const waterPenalty = style === 'island' ? 14 : style === 'fjord' ? 18 : style === 'coastal' ? 20 : 26;
    const maxBridgeCells = style === 'island' ? 8 : style === 'fjord' || style === 'coastal' ? 6 : 5;

    const toGrid = (p: Point): [number, number] => [
        Math.max(0, Math.min(cols - 1, Math.round((p.x - originX) / ROAD_GRID))),
        Math.max(0, Math.min(rows - 1, Math.round((p.y - originY) / ROAD_GRID))),
    ];
    const toWorld = (gx: number, gy: number): Point => ({
        x: originX + gx * ROAD_GRID,
        y: originY + gy * ROAD_GRID,
    });

    const routeAStar = (start: Point, end: Point): Point[] | null => {
        const [sx, sy] = toGrid(start);
        const [ex, ey] = toGrid(end);
        const startIdx = sy * cols + sx;
        const endIdx = ey * cols + ex;
        if (startIdx === endIdx) return [start, end];

        const gScore = new Float32Array(total);
        gScore.fill(Infinity);
        const cameFrom = new Int32Array(total);
        cameFrom.fill(-1);
        const waterRun = new Uint8Array(total);
        const closed = new Uint8Array(total);
        const heap = new MinHeap();
        gScore[startIdx] = 0;
        heap.push(Math.hypot(ex - sx, ey - sy), startIdx);

        let expansions = 0;
        const maxExpansions = Math.max(8500, total);
        while (heap.size > 0 && expansions++ < maxExpansions) {
            const curr = heap.pop();
            if (closed[curr]) continue;
            closed[curr] = 1;
            if (curr === endIdx) {
                const path: Point[] = [];
                let node = endIdx;
                while (node !== -1) {
                    const gx = node % cols;
                    const gy = (node - gx) / cols;
                    path.push(toWorld(gx, gy));
                    node = cameFrom[node];
                }
                path.reverse();
                path[0] = { x: start.x, y: start.y };
                path[path.length - 1] = { x: end.x, y: end.y };
                return path;
            }
            const cx = curr % cols;
            const cy = (curr - cx) / cols;
            const baseG = gScore[curr];
            const prevWater = waterRun[curr];

            for (const [dx, dy, dist] of DIRS) {
                const nx = cx + dx;
                const ny = cy + dy;
                if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
                const nIdx = ny * cols + nx;
                if (closed[nIdx]) continue;
                if (isPopulated[nIdx] && nIdx !== endIdx && nIdx !== startIdx) continue;
                const wet = isWater[nIdx] === 1 || isRiver[nIdx] === 1;
                const nextWetRun = wet ? prevWater + 1 : 0;
                if (nextWetRun > maxBridgeCells && nIdx !== endIdx) continue;
                const dElev = Math.abs(elev[nIdx] - elev[curr]);
                let stepCost = dist * (1 + slope[nIdx] * slopePenalty * 0.14 + dElev * slopePenalty * 2.2);
                if (isWater[nIdx]) stepCost += waterPenalty * dist;
                else if (isRiver[nIdx]) stepCost += 8 * dist;
                if (reused[nIdx]) stepCost *= 0.36;
                const tentative = baseG + stepCost;
                if (tentative < gScore[nIdx]) {
                    gScore[nIdx] = tentative;
                    cameFrom[nIdx] = curr;
                    waterRun[nIdx] = Math.min(255, nextWetRun);
                    heap.push(tentative + Math.hypot(ex - nx, ey - ny), nIdx);
                }
            }
        }
        return null;
    };

    const allStreamlines: RawStreamline[] = [];

    // ─── Tier 1A: Regional Hub Corridors via `d3-delaunay` + Gabriel filter ───
    const edgeSet = new Set<string>();
    const edges: { a: Hub; b: Hub; dist: number; kind: LineKind }[] = [];
    const considerEdge = (a: Hub, b: Hub) => {
        if (a.id === b.id) return;
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        if (dist > BLOCK_SIZE * 1.45) return;
        const aIn = targetKeys.has(`${a.block.x},${a.block.y}`);
        const bIn = targetKeys.has(`${b.block.x},${b.block.y}`);
        if (!aIn && !bIn) return;
        const key = a.id < b.id ? `${a.id}__${b.id}` : `${b.id}__${a.id}`;
        if (edgeSet.has(key)) return;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const r = dist / 2;
        const isCoreLink = a.role === 'core' || b.role === 'core';
        const blocked =
            !isCoreLink &&
            allHubs.some(c => c.id !== a.id && c.id !== b.id && Math.hypot(c.x - mx, c.y - my) < r * 0.92);
        if (blocked) return;
        edgeSet.add(key);
        const kind: LineKind =
            isCoreLink && (style === 'plain' || style === 'hills' || style === 'coastal')
                ? 'road-motorway'
                : 'road-trunk';
        edges.push({ a, b, dist, kind });
    };

    if (allHubs.length >= 3) {
        const delaunay = Delaunay.from(
            allHubs,
            h => h.x,
            h => h.y
        );
        const { triangles, halfedges } = delaunay;
        for (let i = 0; i < triangles.length; i++) {
            const opp = halfedges[i];
            if (i < opp || opp === -1) {
                const u = triangles[i];
                const v = triangles[i % 3 === 2 ? i - 2 : i + 1];
                considerEdge(allHubs[u], allHubs[v]);
            }
        }
    } else if (allHubs.length === 2) {
        considerEdge(allHubs[0], allHubs[1]);
    }

    edges.sort((x, y) => x.dist - y.dist);
    for (const edge of edges) {
        const path = routeAStar(edge.a, edge.b);
        if (path && path.length >= 2) {
            const sm = smoothPolyline(path);
            for (const p of path) {
                const [gx, gy] = toGrid(p);
                reused[gy * cols + gx] = 1;
            }
            allStreamlines.push({ kind: edge.kind, major: true, points: sm });
        }
    }

    // Connect real border portals from already-populated neighbors into the new blocks' hub network.
    const routedPortals = new Set<BorderPortal>();
    if (portals.length > 0 && hubsInTarget.length > 0) {
        const majorPortalEdges = new Set<string>();
        const selectedPortals: BorderPortal[] = [];
        for (const portal of portals) {
            const isMajor =
                portal.kind === 'road-motorway' || portal.kind === 'road-trunk' || portal.kind === 'road-arterial';
            if (isMajor) {
                selectedPortals.push(portal);
                const eKey = `${Math.round(portal.point.x / 768)},${Math.round(portal.point.y / 768)}`;
                majorPortalEdges.add(eKey);
            }
        }
        const collectorByEdge = new Set<string>();
        for (const portal of portals) {
            if (portal.kind !== 'road-collector') continue;
            const eKey = `${Math.round(portal.point.x / 768)},${Math.round(portal.point.y / 768)}`;
            if (majorPortalEdges.has(eKey) || collectorByEdge.has(eKey)) continue;
            collectorByEdge.add(eKey);
            selectedPortals.push(portal);
        }
        for (const portal of selectedPortals) {
            if (field.sampleElevation(portal.point.x, portal.point.y) < SEA_SHORE_ELEV) continue;
            let nearest = hubsInTarget[0];
            let bestDist = Infinity;
            for (const h of hubsInTarget) {
                const d = Math.hypot(h.x - portal.point.x, h.y - portal.point.y);
                if (d < bestDist) {
                    bestDist = d;
                    nearest = h;
                }
            }
            if (bestDist < 24 || bestDist > BLOCK_SIZE * 1.4) continue;
            const entry = {
                x: portal.point.x + portal.inwardDir.x * 12,
                y: portal.point.y + portal.inwardDir.y * 12,
            };
            const path = routeAStar(entry, nearest);
            if (path && path.length >= 2) {
                const sm = [portal.point, ...smoothPolyline(path)];
                for (const p of path) {
                    const [gx, gy] = toGrid(p);
                    reused[gy * cols + gx] = 1;
                }
                routedPortals.add(portal);
                allStreamlines.push({ kind: portal.kind, major: true, points: sm, isPortal: true });
            }
        }
    }

    // ─── Tier 1B: Radial Star-Arm Spokes from cityCenter ───
    const spokeRng = createRng(`${seed}:${style}:spokes`);
    const spokeCount = Math.min(5, field.radialArms.length);
    for (let i = 0; i < spokeCount; i++) {
        const arm = field.radialArms[i];
        const dist = dp.coreRadius * arm.reach * spokeRng.range(0.75, 1.0);
        const targetPt = {
            x: field.cityCenter.x + Math.cos(arm.angle) * dist,
            y: field.cityCenter.y + Math.sin(arm.angle) * dist,
        };
        if (!insideTarget(field.cityCenter, targetBlocks, BLOCK_SIZE * 0.5)) continue;
        if (inPopulatedNeighbor(field.cityCenter) || inPopulatedNeighbor(targetPt)) continue;
        if (field.sampleElevation(targetPt.x, targetPt.y) < 0.02) continue;
        const path = routeAStar(field.cityCenter, targetPt);
        if (path && path.length >= 2) {
            const sm = smoothPolyline(path);
            for (const p of path) {
                const [gx, gy] = toGrid(p);
                reused[gy * cols + gx] = 1;
            }
            allStreamlines.push({
                kind: i % 2 === 0 ? 'road-trunk' : 'road-collector',
                major: true,
                points: sm,
            });
        }
    }

    // ─── Tier 1C: Irregular Non-Circular Beltway(s) ───
    const ringRng = createRng(`${seed}:${style}:beltway`);
    for (let rIdx = 0; rIdx < dp.ringCount; rIdx++) {
        const baseRadius = dp.coreRadius * (rIdx === 0 ? 0.58 : 0.94);
        const waypoints: Point[] = [];
        const samples = 8;
        for (let i = 0; i < samples; i++) {
            const ang = (i / samples) * Math.PI * 2 + ringRng.range(-0.22, 0.22);
            const jitterR = baseRadius * ringRng.range(0.72, 1.28);
            let bestPt: Point | null = null;
            for (const radialOff of [0, -0.18, 0.18]) {
                const rr = jitterR * (1 + radialOff);
                const p = { x: field.cityCenter.x + Math.cos(ang) * rr, y: field.cityCenter.y + Math.sin(ang) * rr };
                if (
                    insideTarget(p, targetBlocks, 24) &&
                    !inPopulatedNeighbor(p) &&
                    field.sampleElevation(p.x, p.y) >= 0.025
                ) {
                    bestPt = p;
                    break;
                }
            }
            if (bestPt) waypoints.push(bestPt);
        }
        if (waypoints.length >= 4) {
            const ringKind: LineKind = rIdx === 0 ? 'road-trunk' : 'road-motorway';
            const ringPts: Point[] = [];
            for (let i = 0; i < waypoints.length; i++) {
                const a = waypoints[i];
                const b = waypoints[(i + 1) % waypoints.length];
                if (Math.hypot(b.x - a.x, b.y - a.y) > baseRadius * 1.45) continue;
                const seg = routeAStar(a, b);
                if (seg && seg.length >= 2) {
                    if (ringPts.length && Math.hypot(seg[0].x - ringPts.at(-1)!.x, seg[0].y - ringPts.at(-1)!.y) < 30) {
                        ringPts.push(...seg.slice(1));
                    } else {
                        if (ringPts.length >= 3) {
                            allStreamlines.push({
                                kind: ringKind,
                                major: true,
                                points: smoothPolyline(ringPts.splice(0)),
                            });
                        } else {
                            ringPts.length = 0;
                        }
                        ringPts.push(...seg);
                    }
                }
            }
            if (ringPts.length >= 3) {
                allStreamlines.push({ kind: ringKind, major: true, points: smoothPolyline(ringPts) });
            }
        }
    }

    // ─── Helper: ProbableTrain Dual-Grid Streamline Generator + Portal Continuation ───
    const worldW = tMaxX - tMinX + 48;
    const worldH = tMaxY - tMinY + 48;
    const gridOX = tMinX - 24;
    const gridOY = tMinY - 24;
    const maxBridgeSpan =
        style === 'island' ? 92 : style === 'fjord' ? 76 : style === 'coastal' ? 64 : style === 'plain' ? 54 : 42;

    // Direct inward continuation from neighbor block border portals so seams never dead-end!
    const portalGrid = new GridStorage(gridOX, gridOY, worldW, worldH, 24);
    for (const portal of portals) {
        if (routedPortals.has(portal)) continue;
        if (field.sampleElevation(portal.point.x, portal.point.y) < SEA_SHORE_ELEV) continue;
        portalGrid.addSample(portal.point);
        const pts: Point[] = [portal.point];
        let curr = portal.point;
        let dir = portal.inwardDir;
        const dstep = 7;
        const majDir = tensorField.direction(curr.x, curr.y, 'major');
        const axis: 'major' | 'minor' =
            majDir && Math.abs(dir.x * majDir.x + dir.y * majDir.y) >= 0.7071 ? 'major' : 'minor';
        const allowPortalBridge =
            portal.kind === 'road-motorway' || portal.kind === 'road-trunk' || portal.kind === 'road-arterial';
        const maxSteps = portal.kind === 'road-motorway' || portal.kind === 'road-trunk' ? 42 : 28;
        let bridgeDist = 0;
        let lastDryIndex = 0;
        for (let step = 0; step < maxSteps; step++) {
            const res = tensorField.rk4Step(curr, dir, dstep, axis);
            if (!res) break;
            let nextDir = res.dir;
            let np = res.point;
            if (step < 3) {
                const w = (3 - step) * 0.25;
                const bx = dir.x * w + res.dir.x * (1 - w);
                const by = dir.y * w + res.dir.y * (1 - w);
                const blen = Math.hypot(bx, by) || 1;
                nextDir = { x: bx / blen, y: by / blen };
                np = { x: curr.x + nextDir.x * dstep, y: curr.y + nextDir.y * dstep };
            }
            if (!insideTarget(np, targetBlocks, 1)) break;
            const dry = field.sampleElevation(np.x, np.y) >= SEA_SHORE_ELEV && isDry(field, np, rivers);
            if (!dry) {
                if (!allowPortalBridge) break;
                bridgeDist += dstep;
                if (bridgeDist > maxBridgeSpan) break;
            } else {
                bridgeDist = 0;
                lastDryIndex = pts.length;
            }
            pts.push(np);
            curr = np;
            dir = nextDir;
        }
        if (lastDryIndex < pts.length - 1) pts.length = lastDryIndex + 1;
        if (pts.length >= 2) {
            allStreamlines.push({ kind: portal.kind, major: axis === 'major', points: pts, isPortal: true });
        }
    }

    const runDualGridLayer = (
        kind: LineKind,
        dsep: number,
        dtestRatio: number,
        minUrbanity: number,
        allowBridge: boolean,
        maxCount: number,
        seedPoints: readonly Point[],
        prevMajor?: GridStorage,
        prevMinor?: GridStorage
    ): { majorGrid: GridStorage; minorGrid: GridStorage; lines: RawStreamline[] } => {
        const majorGrid = new GridStorage(gridOX, gridOY, worldW, worldH, dsep);
        const minorGrid = new GridStorage(gridOX, gridOY, worldW, worldH, dsep);
        if (prevMajor) majorGrid.addAll(prevMajor);
        if (prevMinor) minorGrid.addAll(prevMinor);

        if (!prevMajor && !prevMinor) {
            for (const s of allStreamlines) {
                for (let i = 1; i < s.points.length; i += 2) {
                    const a = s.points[i - 1];
                    const b = s.points[i];
                    const dx = b.x - a.x;
                    const dy = b.y - a.y;
                    const len = Math.hypot(dx, dy) || 1;
                    const majDir = tensorField.direction(a.x, a.y, 'major');
                    if (!majDir) continue;
                    const alignMaj = Math.abs((dx / len) * majDir.x + (dy / len) * majDir.y);
                    if (alignMaj >= 0.7071) majorGrid.addSample(a);
                    else minorGrid.addSample(a);
                }
            }
        }

        const dsepSq = dsep * dsep;
        const dtest = dsep * dtestRatio;
        const dtestSq = dtest * dtest;
        const dstep = Math.max(4, Math.min(8, dsep * 0.25));
        const dcirclejoin = dstep * 2.5;
        const dcirclejoinSq = dcirclejoin * dcirclejoin;
        const maxIter = Math.min(90, Math.ceil(640 / dstep));

        const getGrid = (isMajor: boolean) => (isMajor ? majorGrid : minorGrid);
        const lines: RawStreamline[] = [];

        const integrateOneDir = (origin: Point, initDir: Point, isMajor: boolean): Point[] => {
            const pts: Point[] = [];
            let prevP = origin;
            let prevDir = initDir;
            let bridgeDist = 0;
            let lastDryIndex = -1;
            const axis = isMajor ? 'major' : 'minor';
            const myGrid = getGrid(isMajor);

            for (let iter = 0; iter < maxIter; iter++) {
                const res = tensorField.rk4Step(prevP, prevDir, dstep, axis);
                if (!res) break;
                const np = res.point;
                const elevVal = field.sampleElevation(np.x, np.y);
                const dry = elevVal >= SEA_SHORE_ELEV && isDry(field, np, rivers);

                if (!insideTarget(np, targetBlocks, 2)) {
                    // Only keep one outside point for exact seam clipping on open (non-populated) edges.
                    if (
                        (populatedEdges.length === 0 ||
                            !isOnOuterBlockEdge(np, populatedEdges, 14) ||
                            nearAnyPortal(np, portals, 24)) &&
                        (dry || (lastDryIndex === pts.length - 1 && elevVal >= SEA_SHORE_ELEV))
                    ) {
                        pts.push(np);
                        if (dry) lastDryIndex = pts.length - 1;
                    }
                    break;
                }
                if (
                    populatedEdges.length > 0 &&
                    distToEdges(np, populatedEdges) < 10 &&
                    !nearAnyPortal(np, portals, 24)
                ) {
                    break;
                }

                if (!dry) {
                    if (!allowBridge) break;
                    bridgeDist += dstep;
                    if (bridgeDist > maxBridgeSpan) break;
                } else {
                    bridgeDist = 0;
                    const { slope: sl } = field.sampleElevationGradient(np.x, np.y, 16);
                    if (sl > dp.maxRoadSlope && iter > 2) break;
                    if (field.sampleUrbanity(np.x, np.y, allHubs) < minUrbanity && iter > 3) break;
                }

                if (!myGrid.isValidSample(np, dtestSq)) {
                    if (dry) {
                        pts.push(np);
                        lastDryIndex = pts.length - 1;
                    }
                    break;
                }
                if (streamlineTurned(origin, initDir, np, res.dir)) break;

                pts.push(np);
                if (dry) lastDryIndex = pts.length - 1;
                prevP = np;
                prevDir = res.dir;
            }
            if (lastDryIndex < pts.length - 1) pts.length = lastDryIndex + 1;
            return pts;
        };

        const createAt = (seedPt: Point, isMajor: boolean): boolean => {
            if (!insideTarget(seedPt, targetBlocks, 0)) return false;
            if (
                populatedEdges.length > 0 &&
                distToEdges(seedPt, populatedEdges) < 12 &&
                !nearAnyPortal(seedPt, portals, 28)
            ) {
                return false;
            }
            if (field.sampleElevation(seedPt.x, seedPt.y) < 0.015) return false;
            if (field.sampleUrbanity(seedPt.x, seedPt.y, allHubs) < minUrbanity) return false;
            if (!getGrid(isMajor).isValidSample(seedPt, dsepSq)) return false;

            const axis = isMajor ? 'major' : 'minor';
            const d0 = tensorField.direction(seedPt.x, seedPt.y, axis);
            if (!d0) return false;

            const fwd = integrateOneDir(seedPt, d0, isMajor);
            const bwd = integrateOneDir(seedPt, { x: -d0.x, y: -d0.y }, isMajor);
            const full = [...bwd.reverse(), seedPt, ...fwd];
            const minStreamLen = style === 'island' ? Math.max(18, dsep * 0.65) : Math.max(24, dsep * 0.85);
            if (full.length < 4 || polylineLength(full) < minStreamLen) return false;

            if (full.length > 8) {
                const first = full[0];
                const last = full[full.length - 1];
                const d2 = (first.x - last.x) ** 2 + (first.y - last.y) ** 2;
                if (d2 <= dcirclejoinSq * 2) full.push({ x: first.x, y: first.y });
            }

            getGrid(isMajor).addPolyline(full);
            lines.push({ kind, major: isMajor, points: full });
            return true;
        };

        let seedIdx = 0;
        let isMajor = true;
        let attempts = 0;
        const maxAttempts = seedPoints.length * 2;
        while (lines.length < maxCount && seedIdx < seedPoints.length && attempts++ < maxAttempts) {
            const pt = seedPoints[seedIdx];
            const created = createAt(pt, isMajor);
            if (!created) createAt(pt, !isMajor);
            seedIdx++;
            isMajor = !isMajor;
        }

        // `joinDanglingStreamlines`: snap dangling ends forward to nearby roads or neighbor border portals.
        const dlookahead = dsep * 1.45;
        const joinCos = Math.cos((36 * Math.PI) / 180);
        const snapEnd = (pts: Point[], atStart: boolean, isMajorLine: boolean) => {
            if (pts.length < 5) return;
            const tip = atStart ? pts[0] : pts[pts.length - 1];
            if (field.sampleElevation(tip.x, tip.y) < SEA_SHORE_ELEV) return;
            const prev = atStart ? pts[3] : pts[pts.length - 4];
            if (Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < dstep * 2) return;
            const dx = tip.x - prev.x;
            const dy = tip.y - prev.y;
            const len = Math.hypot(dx, dy);
            if (len < 1e-4) return;
            const ux = dx / len;
            const uy = dy / len;

            const nearby = [
                ...portalGrid.getNearbyPoints(tip, dlookahead * 1.2),
                ...majorGrid.getNearbyPoints(tip, dlookahead),
                ...minorGrid.getNearbyPoints(tip, dlookahead),
            ];
            let best: Point | null = null;
            let bestDist = Infinity;
            for (const s of nearby) {
                const vx = s.x - tip.x;
                const vy = s.y - tip.y;
                const d = Math.hypot(vx, vy);
                if (d < dstep * 1.1 || d >= bestDist) continue;
                const dot = (vx * ux + vy * uy) / d;
                if (dot >= joinCos) {
                    if (field.sampleElevation(s.x, s.y) < SEA_SHORE_ELEV) continue;
                    const mid = { x: (tip.x + s.x) * 0.5, y: (tip.y + s.y) * 0.5 };
                    if (field.sampleElevation(mid.x, mid.y) < SEA_SHORE_ELEV) continue;
                    if (!allowBridge && !isDry(field, mid, rivers)) continue;
                    bestDist = d;
                    best = s;
                }
            }
            if (best && insideTarget(best, targetBlocks, 1)) {
                if (atStart) pts.unshift({ x: best.x, y: best.y });
                else pts.push({ x: best.x, y: best.y });
                getGrid(isMajorLine).addSample(best);
            }
        };

        for (const s of lines) {
            snapEnd(s.points, true, s.major);
            snapEnd(s.points, false, s.major);
        }

        return { majorGrid, minorGrid, lines };
    };

    const buildSeeds = (step: number, salt: string): Point[] => {
        const rng = createRng(`${seed}:${style}:${field.populationDensity}:seeds:${salt}`);
        const seeds: Point[] = [];
        for (const hub of hubsInTarget) {
            seeds.push({ x: hub.x, y: hub.y });
            const ringR = step * 1.2;
            for (let i = 0; i < 6; i++) {
                const a = (i / 6) * Math.PI * 2 + rng.range(-0.15, 0.15);
                seeds.push({ x: hub.x + Math.cos(a) * ringR, y: hub.y + Math.sin(a) * ringR });
            }
        }
        for (const block of targetBlocks) {
            const b = blockBounds(block);
            for (let y = b.minY + step * 0.4; y < b.maxY; y += step) {
                for (let x = b.minX + step * 0.4; x < b.maxX; x += step) {
                    seeds.push({
                        x: x + rng.range(-step * 0.28, step * 0.28),
                        y: y + rng.range(-step * 0.28, step * 0.28),
                    });
                }
            }
        }
        if (style === 'island') {
            const drySeeds = seeds.filter(p => field.sampleElevation(p.x, p.y) >= SEA_SHORE_ELEV);
            const buckets = new Map<string, { pt: Point; urb: number }[]>();
            for (const pt of drySeeds) {
                const key = `${Math.floor(pt.x / 256)},${Math.floor(pt.y / 256)}`;
                const list = buckets.get(key) ?? [];
                list.push({ pt, urb: field.sampleUrbanity(pt.x, pt.y, allHubs) });
                buckets.set(key, list);
            }
            const sortedBuckets = [...buckets.values()]
                .map(list => list.sort((a, b) => b.urb - a.urb))
                .sort((a, b) => b[0].urb - a[0].urb);
            const interleaved: Point[] = [];
            let cursor = 0;
            let added = true;
            while (added) {
                added = false;
                for (const bucket of sortedBuckets) {
                    if (cursor < bucket.length) {
                        interleaved.push(bucket[cursor].pt);
                        added = true;
                    }
                }
                cursor++;
            }
            return interleaved;
        }
        const scored = seeds.map(pt => ({ pt, u: field.sampleUrbanity(pt.x, pt.y, allHubs) }));
        scored.sort((a, b) => b.u - a.u);
        return scored.map(item => item.pt);
    };

    // ─── Tier 2: Sparse Primary `road-arterial` Skeleton ───
    const artDsep = dp.arterialSep;
    const artResult = runDualGridLayer(
        'road-arterial',
        artDsep,
        0.65,
        Math.max(0.08, dp.coreUrbanThreshold * 0.7),
        true,
        field.populationDensity === 'extreme'
            ? 36 * targetBlocks.length
            : field.populationDensity === 'high'
              ? 28 * targetBlocks.length
              : field.populationDensity === 'medium'
                ? 20 * targetBlocks.length
                : 14 * targetBlocks.length,
        buildSeeds(artDsep * 0.75, 'arterial')
    );
    allStreamlines.push(...artResult.lines);

    // ─── Tier 3A: Dense Dominant `road-collector` Urban Street Network ───
    const colDsep = dp.collectorSep;
    const colBaseCap =
        field.populationDensity === 'extreme'
            ? 120 * targetBlocks.length
            : field.populationDensity === 'high'
              ? 95 * targetBlocks.length
              : field.populationDensity === 'medium'
                ? 68 * targetBlocks.length
                : 45 * targetBlocks.length;
    const colResult = runDualGridLayer(
        'road-collector',
        colDsep,
        0.58,
        dp.coreUrbanThreshold * 0.72,
        false,
        style === 'island' ? Math.ceil(colBaseCap * 1.35) : colBaseCap,
        buildSeeds(colDsep * 0.72, 'collector'),
        artResult.majorGrid,
        artResult.minorGrid
    );
    allStreamlines.push(...colResult.lines);

    // ─── Tier 3B: Fine Inner-Block `road-local` Streets ───
    const locDsep = dp.localSep;
    const locResult = runDualGridLayer(
        'road-local',
        locDsep,
        0.58,
        dp.coreUrbanThreshold * 1.4,
        false,
        field.populationDensity === 'extreme'
            ? 85 * targetBlocks.length
            : field.populationDensity === 'high'
              ? 68 * targetBlocks.length
              : field.populationDensity === 'medium'
                ? 48 * targetBlocks.length
                : 30 * targetBlocks.length,
        buildSeeds(locDsep * 0.85, 'local'),
        colResult.majorGrid,
        colResult.minorGrid
    );
    allStreamlines.push(...locResult.lines);

    // ─── Optional Organic Voronoi Suburban/Hillside Collectors (`d3-delaunay`) ───
    if (style === 'hills' || style === 'mountain') {
        const vrng = createRng(`${seed}:${style}:voronoi`);
        const sites: [number, number][] = [];
        for (const block of targetBlocks) {
            const b = blockBounds(block);
            for (let i = 0; i < 10; i++) {
                const x = vrng.range(b.minX + 32, b.maxX - 32);
                const y = vrng.range(b.minY + 32, b.maxY - 32);
                const u = field.sampleUrbanity(x, y, allHubs);
                if (u >= 0.06 && u <= 0.45 && field.sampleElevation(x, y) >= 0.02) {
                    sites.push([x, y]);
                }
            }
        }
        if (sites.length >= 4) {
            const vor = Delaunay.from(sites).voronoi([tMinX, tMinY, tMaxX, tMaxY]);
            const seenSeg = new Set<string>();
            for (let i = 0; i < sites.length; i++) {
                const cell = vor.cellPolygon(i);
                if (!cell) continue;
                for (let j = 1; j < cell.length; j++) {
                    const a = { x: cell[j - 1][0], y: cell[j - 1][1] };
                    const b = { x: cell[j][0], y: cell[j][1] };
                    const len = Math.hypot(b.x - a.x, b.y - a.y);
                    if (len < 36 || len > 180) continue;
                    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
                    if (
                        !isDry(field, mid, rivers) ||
                        !insideTarget(mid, targetBlocks, 0) ||
                        field.sampleElevation(a.x, a.y) < SEA_SHORE_ELEV ||
                        field.sampleElevation(b.x, b.y) < SEA_SHORE_ELEV
                    ) {
                        continue;
                    }
                    const k1 = `${Math.round(a.x)},${Math.round(a.y)}`;
                    const k2 = `${Math.round(b.x)},${Math.round(b.y)}`;
                    const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
                    if (seenSeg.has(key)) continue;
                    seenSeg.add(key);
                    allStreamlines.push({ kind: 'road-collector', major: true, points: [a, b] });
                }
            }
        }
    }

    // ─── Emit Continuous Simplified Roads (clipped EXACTLY to block seams!) ───
    const candidates: RoadCandidate[] = [];
    for (const raw of allStreamlines) {
        const runs = clipPolylineExactToBlocks(raw.points, targetBlocks);
        const tol = raw.kind === 'road-motorway' || raw.kind === 'road-trunk' ? 4.5 : 3.2;
        for (const run of runs) {
            const dryRun = trimWaterEnds(run, field);
            if (dryRun.length < 2) continue;
            const simplified = simplifyPoints(dryRun, tol);
            if (simplified.length < 2) continue;
            const minLen = raw.isPortal ? 6 : 16;
            const len = polylineLength(simplified);
            if (len < minLen) continue;
            if (raw.kind === 'road-motorway' || raw.kind === 'road-trunk') {
                const s0 = simplified[0];
                const s1 = simplified[simplified.length - 1];
                const isDup = candidates.some(c => {
                    if (c.kind !== 'road-motorway' && c.kind !== 'road-trunk') return false;
                    const clen = polylineLength(c.points);
                    if (Math.abs(clen - len) > Math.max(clen, len) * 0.12) return false;
                    const c0 = c.points[0];
                    const c1 = c.points[c.points.length - 1];
                    const fwd = Math.hypot(c0.x - s0.x, c0.y - s0.y) <= 6 && Math.hypot(c1.x - s1.x, c1.y - s1.y) <= 6;
                    const rev = Math.hypot(c0.x - s1.x, c0.y - s1.y) <= 6 && Math.hypot(c1.x - s0.x, c1.y - s0.y) <= 6;
                    return fwd || rev;
                });
                if (isDup) continue;
            }
            candidates.push({ kind: raw.kind, points: simplified, isPortal: raw.isPortal });
        }
    }

    const maxStubLen = Math.min(20, Math.max(14, dp.collectorSep * 0.68));
    trimShortRoadStubs(candidates, field, openEdges, populatedEdges, portals, maxStubLen);

    const graph = new PlanarGraph();
    const roads: GeneratedRoad[] = [];
    let roadIdx = 0;

    for (const cand of candidates) {
        const len = polylineLength(cand.points);
        if (len < (cand.isPortal ? 6 : 16)) continue;
        graph.addPolyline(cand.points, cand.kind, 3.0);

        const id = `road-${cand.kind.slice(5)}-${roadIdx++}`;
        // `cand.points` is already simplified once before stub trimming; skip re-simplification
        // so emitted road anchors preserve the exact trimmed intersection endpoints.
        const anchors = toAnchors(cand.points, id, 0);
        if (anchors.length < 2) continue;
        const nameBucket =
            (cand.kind === 'road-motorway' || cand.kind === 'road-trunk') && len >= 100
                ? 'expressway'
                : cand.kind === 'road-arterial' && len >= 95
                  ? 'arterial'
                  : cand.kind === 'road-collector' && len >= 90
                    ? 'collector'
                    : undefined;
        roads.push({ id, kind: cand.kind, anchors, nameBucket, points: cand.points });
    }

    graph.pruneDanglingStubs(9);
    const cityBlocks = graph.extractCityBlocks(field, targetBlocks);

    return { roads, cityBlocks };
}
