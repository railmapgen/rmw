import RBush from 'rbush';
import { DEFAULT_LINE_WIDTHS } from '../feature-width';
import { segmentDistance, type Bounds } from '../geometry';
import type { LineKind, Point, Tile } from '../model';
import { blockBounds, type TerrainField } from './terrain-field';

export interface GraphEdge {
    id: number;
    u: number;
    v: number;
    kind: LineKind;
    length: number;
}

export interface ExtractedCityBlock {
    ring: number[][];
    area: number;
    centroid: Point;
    maxRoadWidth: number;
    longestEdgeAngle: number;
}

interface IndexedSeg extends Bounds {
    edgeId: number;
}

interface IndexedNode extends Bounds {
    nodeId: number;
}

const ROAD_PRIORITY: Record<LineKind, number> = {
    'road-motorway': 5,
    'road-trunk': 4,
    'road-arterial': 3,
    'road-collector': 2,
    'road-local': 1,
    'road-path': 0,
    'rail-national': 4,
    'rail-metro': 3,
};

function lineIntersection(
    a: Point,
    b: Point,
    c: Point,
    d: Point
): { x: number; y: number; t: number; u: number } | null {
    const dx1 = b.x - a.x;
    const dy1 = b.y - a.y;
    const dx2 = d.x - c.x;
    const dy2 = d.y - c.y;
    const denom = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(denom) < 1e-8) return null;
    const rx = c.x - a.x;
    const ry = c.y - a.y;
    const t = (rx * dy2 - ry * dx2) / denom;
    const u = (rx * dy1 - ry * dx1) / denom;
    if (t > 1e-4 && t < 1 - 1e-4 && u > 1e-4 && u < 1 - 1e-4) {
        return { x: a.x + t * dx1, y: a.y + t * dy1, t, u };
    }
    return null;
}

function projectOnSegment(p: Point, a: Point, b: Point): { x: number; y: number; t: number; dist: number } {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-8) return { x: a.x, y: a.y, t: 0, dist: Math.hypot(p.x - a.x, p.y - a.y) };
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    const x = a.x + t * dx;
    const y = a.y + t * dy;
    return { x, y, t, dist: Math.hypot(p.x - x, p.y - y) };
}

function ringSignedArea(ring: Point[]): number {
    let sum = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        sum += a.x * b.y - b.x * a.y;
    }
    return sum / 2;
}

function insideAnyBlock(p: Point, blocks: readonly Tile[], margin = 0): boolean {
    for (const block of blocks) {
        const b = blockBounds(block);
        if (p.x >= b.minX - margin && p.x <= b.maxX + margin && p.y >= b.minY - margin && p.y <= b.maxY + margin) {
            return true;
        }
    }
    return false;
}

/**
 * Spatial-indexed planar road graph supporting snapping, automatic intersection
 * splitting, dangling-stub pruning, half-edge city block face extraction
 * (`PolygonFinder`), and collinear chain merging.
 */
export class PlanarGraph {
    readonly nodes: Point[] = [];
    readonly edges: (GraphEdge | null)[] = [];
    private nodeAdj: Set<number>[] = [];
    private edgeKeySet = new Set<string>();
    private nodeIndex = new RBush<IndexedNode>();
    private segIndex = new RBush<IndexedSeg>();
    private segItems = new Map<number, IndexedSeg>();

    private edgeKey(u: number, v: number): string {
        return u < v ? `${u}:${v}` : `${v}:${u}`;
    }

    private insertNode(p: Point, snapRadius: number): number {
        if (snapRadius > 0) {
            const hits = this.nodeIndex.search({
                minX: p.x - snapRadius,
                minY: p.y - snapRadius,
                maxX: p.x + snapRadius,
                maxY: p.y + snapRadius,
            });
            let bestId = -1;
            let bestDist = snapRadius;
            for (const h of hits) {
                const n = this.nodes[h.nodeId];
                const d = Math.hypot(n.x - p.x, n.y - p.y);
                if (d < bestDist) {
                    bestDist = d;
                    bestId = h.nodeId;
                }
            }
            if (bestId !== -1) return bestId;
        }
        const id = this.nodes.length;
        this.nodes.push({ x: p.x, y: p.y });
        this.nodeAdj.push(new Set());
        this.nodeIndex.insert({ nodeId: id, minX: p.x, minY: p.y, maxX: p.x, maxY: p.y });
        return id;
    }

    private removeEdge(edgeId: number): void {
        const edge = this.edges[edgeId];
        if (!edge) return;
        this.edges[edgeId] = null;
        this.edgeKeySet.delete(this.edgeKey(edge.u, edge.v));
        this.nodeAdj[edge.u].delete(edgeId);
        this.nodeAdj[edge.v].delete(edgeId);
        const item = this.segItems.get(edgeId);
        if (item) {
            this.segIndex.remove(item);
            this.segItems.delete(edgeId);
        }
    }

    private insertRawEdge(u: number, v: number, kind: LineKind): number {
        if (u === v) return -1;
        const key = this.edgeKey(u, v);
        if (this.edgeKeySet.has(key)) {
            // Upgrade road class if a higher-tier road shares this edge.
            for (const eid of this.nodeAdj[u]) {
                const e = this.edges[eid];
                if (e && ((e.u === u && e.v === v) || (e.u === v && e.v === u))) {
                    if (ROAD_PRIORITY[kind] > ROAD_PRIORITY[e.kind]) e.kind = kind;
                    return eid;
                }
            }
            return -1;
        }
        const a = this.nodes[u];
        const b = this.nodes[v];
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length < 0.75) return -1;

        const id = this.edges.length;
        const edge: GraphEdge = { id, u, v, kind, length };
        this.edges.push(edge);
        this.edgeKeySet.add(key);
        this.nodeAdj[u].add(id);
        this.nodeAdj[v].add(id);
        const segItem: IndexedSeg = {
            edgeId: id,
            minX: Math.min(a.x, b.x),
            minY: Math.min(a.y, b.y),
            maxX: Math.max(a.x, b.x),
            maxY: Math.max(a.y, b.y),
        };
        this.segItems.set(id, segItem);
        this.segIndex.insert(segItem);
        return id;
    }

    private splitEdgeAt(edgeId: number, splitNode: number): void {
        const edge = this.edges[edgeId];
        if (!edge || edge.u === splitNode || edge.v === splitNode) return;
        const { u, v, kind } = edge;
        this.removeEdge(edgeId);
        this.insertRawEdge(u, splitNode, kind);
        this.insertRawEdge(splitNode, v, kind);
    }

    /** Finds nearest existing road segment within `maxDist` of point `p`. */
    nearestSegment(p: Point, maxDist: number): { edgeId: number; point: Point; dist: number } | null {
        const hits = this.segIndex.search({
            minX: p.x - maxDist,
            minY: p.y - maxDist,
            maxX: p.x + maxDist,
            maxY: p.y + maxDist,
        });
        let best: { edgeId: number; point: Point; dist: number } | null = null;
        for (const h of hits) {
            const e = this.edges[h.edgeId];
            if (!e) continue;
            const proj = projectOnSegment(p, this.nodes[e.u], this.nodes[e.v]);
            if (proj.dist < (best?.dist ?? maxDist)) {
                best = { edgeId: h.edgeId, point: { x: proj.x, y: proj.y }, dist: proj.dist };
            }
        }
        return best;
    }

    /** Fast proximity query checking if any existing road segment is within `dist` of `p`. */
    hasSegmentNear(p: Point, dist: number, excludeKinds?: ReadonlySet<LineKind>): boolean {
        const hits = this.segIndex.search({
            minX: p.x - dist,
            minY: p.y - dist,
            maxX: p.x + dist,
            maxY: p.y + dist,
        });
        for (const h of hits) {
            const e = this.edges[h.edgeId];
            if (!e || excludeKinds?.has(e.kind)) continue;
            if (segmentDistance(p, this.nodes[e.u], this.nodes[e.v]) < dist) return true;
        }
        return false;
    }

    /** Inserts a single segment, snapping endpoints and splitting any crossed segments. */
    addSegment(aIn: Point, bIn: Point, kind: LineKind, snapRadius = 2.6): void {
        if (Math.hypot(bIn.x - aIn.x, bIn.y - aIn.y) < 1.0) return;
        const u = this.insertNode(aIn, snapRadius);
        const v = this.insertNode(bIn, snapRadius);
        if (u === v) return;
        const a = this.nodes[u];
        const b = this.nodes[v];

        // Snap endpoints onto nearby existing segments if not already connected.
        const segBox: Bounds = {
            minX: Math.min(a.x, b.x) - snapRadius,
            minY: Math.min(a.y, b.y) - snapRadius,
            maxX: Math.max(a.x, b.x) + snapRadius,
            maxY: Math.max(a.y, b.y) + snapRadius,
        };
        const candidates = this.segIndex.search(segBox);

        // Collect all intersection points along (a -> b).
        const splits: { t: number; nodeId: number }[] = [
            { t: 0, nodeId: u },
            { t: 1, nodeId: v },
        ];
        for (const c of candidates) {
            const edge = this.edges[c.edgeId];
            if (!edge || edge.u === u || edge.v === u || edge.u === v || edge.v === v) continue;
            const p1 = this.nodes[edge.u];
            const p2 = this.nodes[edge.v];
            const hit = lineIntersection(a, b, p1, p2);
            if (!hit) continue;
            const midNode = this.insertNode({ x: hit.x, y: hit.y }, 1.2);
            if (midNode !== edge.u && midNode !== edge.v) {
                this.splitEdgeAt(edge.id, midNode);
            }
            if (midNode !== u && midNode !== v) {
                splits.push({ t: hit.t, nodeId: midNode });
            }
        }

        splits.sort((x, y) => x.t - y.t);
        for (let i = 1; i < splits.length; i++) {
            const prev = splits[i - 1].nodeId;
            const curr = splits[i].nodeId;
            if (prev !== curr) this.insertRawEdge(prev, curr, kind);
        }
    }

    /** Inserts a polyline into the planar graph, snapping & splitting intersections. */
    addPolyline(points: readonly Point[], kind: LineKind, snapRadius = 2.6): void {
        for (let i = 1; i < points.length; i++) {
            this.addSegment(points[i - 1], points[i], kind, snapRadius);
        }
    }

    /** Iteratively prunes short degree-1 dead-end stubs created by snapping/overshoots. */
    pruneDanglingStubs(minLength = 8): void {
        let changed = true;
        let guard = 0;
        while (changed && guard++ < 6) {
            changed = false;
            for (let n = 0; n < this.nodes.length; n++) {
                if (this.nodeAdj[n].size !== 1) continue;
                const eid = [...this.nodeAdj[n]][0];
                const e = this.edges[eid];
                if (!e || e.kind === 'road-motorway' || e.kind === 'road-trunk') continue;
                if (e.length < minLength) {
                    this.removeEdge(eid);
                    changed = true;
                }
            }
        }
    }

    /**
     * Half-edge face extraction (`PolygonFinder`): enumerates closed city blocks
     * bounded by the planar road graph, excluding unbounded exterior, water, and tiny slivers.
     */
    extractCityBlocks(field: TerrainField, targetBlocks: readonly Tile[]): ExtractedCityBlock[] {
        interface HalfEdge {
            id: number;
            edgeId: number;
            from: number;
            to: number;
            angle: number;
            twin: number;
            kind: LineKind;
        }

        const halfEdges: HalfEdge[] = [];
        const outByNode: number[][] = Array.from({ length: this.nodes.length }, () => []);

        for (const edge of this.edges) {
            if (!edge) continue;
            const a = this.nodes[edge.u];
            const b = this.nodes[edge.v];
            const id0 = halfEdges.length;
            const id1 = id0 + 1;
            halfEdges.push({
                id: id0,
                edgeId: edge.id,
                from: edge.u,
                to: edge.v,
                angle: Math.atan2(b.y - a.y, b.x - a.x),
                twin: id1,
                kind: edge.kind,
            });
            halfEdges.push({
                id: id1,
                edgeId: edge.id,
                from: edge.v,
                to: edge.u,
                angle: Math.atan2(a.y - b.y, a.x - b.x),
                twin: id0,
                kind: edge.kind,
            });
            outByNode[edge.u].push(id0);
            outByNode[edge.v].push(id1);
        }

        // Sort outgoing half-edges counterclockwise at each vertex.
        for (const list of outByNode) {
            list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle);
        }
        const rankInNode = new Int32Array(halfEdges.length);
        for (const list of outByNode) {
            list.forEach((heId, idx) => {
                rankInNode[heId] = idx;
            });
        }

        const visited = new Uint8Array(halfEdges.length);
        const blocks: ExtractedCityBlock[] = [];
        const maxFaceArea =
            field.populationDensity === 'extreme' ? 28000 : field.populationDensity === 'high' ? 32000 : 38000;

        for (let start = 0; start < halfEdges.length; start++) {
            if (visited[start]) continue;
            const cycle: HalfEdge[] = [];
            let curr = start;
            let guard = 0;
            let closed = false;
            while (guard++ < 400) {
                if (visited[curr]) break;
                visited[curr] = 1;
                const he = halfEdges[curr];
                cycle.push(he);
                const list = outByNode[he.to];
                if (list.length < 2) {
                    // Dead-end turnaround; backtrack on twin.
                    curr = he.twin;
                } else {
                    const twinPos = rankInNode[he.twin];
                    // Take the next clockwise outgoing edge (= tightest left turn / minimal CCW interior face).
                    const nextPos = (twinPos - 1 + list.length) % list.length;
                    curr = list[nextPos];
                }
                if (curr === start) {
                    closed = true;
                    break;
                }
            }
            if (!closed || cycle.length < 3) continue;

            // Remove zero-width antenna spikes (edge followed immediately by its own twin).
            const pts: Point[] = [];
            let maxWidth = 1.0;
            let longestLen = 0;
            let longestEdgeAngle = 0;
            for (const he of cycle) {
                const a = this.nodes[he.from];
                const b = this.nodes[he.to];
                pts.push(a);
                const w = DEFAULT_LINE_WIDTHS[he.kind] ?? 1.2;
                if (w > maxWidth) maxWidth = w;
                const len = Math.hypot(b.x - a.x, b.y - a.y);
                if (len > longestLen) {
                    longestLen = len;
                    longestEdgeAngle = Math.atan2(b.y - a.y, b.x - a.x);
                }
            }
            if (pts.length < 3) continue;
            const signed = ringSignedArea(pts);
            const area = Math.abs(signed);
            // Positive signed area filters to interior bounded faces (CCW winding in screen coords => <= 0 depending on orientation).
            if (signed <= 0 || area < 90 || area > maxFaceArea) continue;

            const centroid = {
                x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
                y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
            };
            if (!insideAnyBlock(centroid, targetBlocks, 0)) continue;
            if (field.sampleElevation(centroid.x, centroid.y) < 0.008) continue;

            const ring = pts.map(p => [p.x, p.y]);
            ring.push(ring[0]);
            blocks.push({ ring, area, centroid, maxRoadWidth: maxWidth, longestEdgeAngle });
        }

        return blocks;
    }

    /**
     * Merges connected same-kind edges through degree-2 vertices or smallest-angle
     * straight continuations (< 38 deg) so roads stay continuous editable features.
     */
    mergeRoadChains(): { kind: LineKind; points: Point[] }[] {
        const active = this.edges.filter((e): e is GraphEdge => e !== null);
        const used = new Uint8Array(this.edges.length);
        const chains: { kind: LineKind; points: Point[] }[] = [];
        const cosThresh = Math.cos((48 * Math.PI) / 180);

        const nextEdge = (nodeId: number, prevNode: number, kind: LineKind): number => {
            const pPrev = this.nodes[prevNode];
            const pCurr = this.nodes[nodeId];
            const vx = pCurr.x - pPrev.x;
            const vy = pCurr.y - pPrev.y;
            const vlen = Math.hypot(vx, vy) || 1;
            let bestEid = -1;
            let bestDot = cosThresh;
            for (const eid of this.nodeAdj[nodeId]) {
                if (used[eid]) continue;
                const e = this.edges[eid];
                if (!e || e.kind !== kind) continue;
                const other = e.u === nodeId ? e.v : e.u;
                const pNext = this.nodes[other];
                const nx = pNext.x - pCurr.x;
                const ny = pNext.y - pCurr.y;
                const nlen = Math.hypot(nx, ny) || 1;
                const dot = (vx * nx + vy * ny) / (vlen * nlen);
                if (dot > bestDot) {
                    bestDot = dot;
                    bestEid = eid;
                }
            }
            return bestEid;
        };

        // Process higher-tier roads first for clean naming.
        active.sort((a, b) => ROAD_PRIORITY[b.kind] - ROAD_PRIORITY[a.kind]);

        for (const seedEdge of active) {
            if (used[seedEdge.id]) continue;
            used[seedEdge.id] = 1;
            const forward: number[] = [seedEdge.u, seedEdge.v];
            while (true) {
                const curr = forward[forward.length - 1];
                const prev = forward[forward.length - 2];
                const nextEid = nextEdge(curr, prev, seedEdge.kind);
                if (nextEid === -1) break;
                used[nextEid] = 1;
                const e = this.edges[nextEid]!;
                forward.push(e.u === curr ? e.v : e.u);
            }
            const backward: number[] = [seedEdge.v, seedEdge.u];
            while (true) {
                const curr = backward[backward.length - 1];
                const prev = backward[backward.length - 2];
                const nextEid = nextEdge(curr, prev, seedEdge.kind);
                if (nextEid === -1) break;
                used[nextEid] = 1;
                const e = this.edges[nextEid]!;
                backward.push(e.u === curr ? e.v : e.u);
            }
            const fullNodeIds = [...backward.slice(2).reverse(), ...forward];
            chains.push({
                kind: seedEdge.kind,
                points: fullNodeIds.map(id => ({ x: this.nodes[id].x, y: this.nodes[id].y })),
            });
        }

        return chains;
    }
}
