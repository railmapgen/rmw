import { resolveBezierAnchors, simplifyPoints } from '../geometry';
import { BLOCK_SIZE, type Anchor, type Feature, type Point, type Tile } from '../model';
import { createRng } from './prng';
import { blockBounds, type TerrainField } from './terrain-field';

export interface GeneratedRiver {
    id: string;
    anchors: Anchor[];
    width: number;
    points: Point[];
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

function toAnchors(points: Point[], prefix: string): Anchor[] {
    const simplified = simplifyPoints(points, 6);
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

interface RiverPortal {
    point: Point;
    inwardDir: Point;
    width: number;
}

function extractRiverPortals(
    existingFeatures: readonly Feature[] | undefined,
    targetBlocks: readonly Tile[]
): RiverPortal[] {
    if (!existingFeatures?.length || !targetBlocks.length) return [];
    const targetKeys = new Set(targetBlocks.map(b => `${b.x},${b.y}`));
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

    const portals: RiverPortal[] = [];
    const snapTol = 14;
    const tryAdd = (p: Point, dir: Point, width: number) => {
        for (const e of edges) {
            const onEdge =
                e.axis === 'x'
                    ? Math.abs(p.x - e.coord) <= snapTol && p.y >= e.lo + 2 && p.y <= e.hi - 2
                    : Math.abs(p.y - e.coord) <= snapTol && p.x >= e.lo + 2 && p.x <= e.hi - 2;
            if (!onEdge) continue;
            const exact = e.axis === 'x' ? { x: e.coord, y: p.y } : { x: p.x, y: e.coord };
            let ix = dir.x;
            let iy = dir.y;
            const len = Math.hypot(ix, iy) || 1;
            ix /= len;
            iy /= len;
            if (ix * e.nx + iy * e.ny < 0.15) {
                ix = e.nx;
                iy = e.ny;
            }
            const ilen = Math.hypot(ix, iy) || 1;
            if (portals.some(other => Math.hypot(other.point.x - exact.x, other.point.y - exact.y) < 18)) {
                return;
            }
            portals.push({ point: exact, inwardDir: { x: ix / ilen, y: iy / ilen }, width });
            return;
        }
    };

    for (const f of existingFeatures) {
        if (f.kind !== 'area-water' || f.geometry.type !== 'bezier') continue;
        if (typeof f.riverWidth !== 'number' || !Number.isFinite(f.riverWidth) || f.riverWidth <= 0) continue;
        const a = f.geometry.anchors;
        if (a.length < 2) continue;
        tryAdd({ x: a[0].x, y: a[0].y }, { x: a[0].x - a[1].x, y: a[0].y - a[1].y }, f.riverWidth);
        const n = a.length;
        tryAdd(
            { x: a[n - 1].x, y: a[n - 1].y },
            { x: a[n - 1].x - a[n - 2].x, y: a[n - 1].y - a[n - 2].y },
            f.riverWidth
        );
    }
    return portals;
}

/**
 * Generates deterministic meandering rivers (plain) or downhill valley streams
 * (mountain / hills / coastal / fjord / island) as native smooth Bézier `area-water` curves.
 * Also seamlessly continues rivers arriving from neighbor block seams when `existingFeatures` is provided.
 */
export function generateRivers(
    field: TerrainField,
    targetBlocks: readonly Tile[],
    seed: string,
    existingFeatures?: readonly Feature[]
): GeneratedRiver[] {
    if (!targetBlocks.length) return [];
    const rivers: GeneratedRiver[] = [];
    const style = field.style;

    // Continue any rivers ending on shared borders of `targetBlocks` with matching width.
    const riverPortals = extractRiverPortals(existingFeatures, targetBlocks);
    if (style === 'plain') {
        // Macro-scale continuous meandering river(s) running across world space.
        const globalRng = createRng(`${seed}:plain:macro-rivers`);
        const riverAngle = globalRng.range(-0.45, 0.45) + (globalRng.chance(0.5) ? 0 : Math.PI / 2);
        const dirX = Math.cos(riverAngle);
        const dirY = Math.sin(riverAngle);
        const normX = -dirY;
        const normY = dirX;
        const baseOffset = globalRng.range(-180, 180);
        const amp1 = globalRng.range(110, 190);
        const amp2 = globalRng.range(35, 70);
        const freq1 = globalRng.range(0.0018, 0.0028);
        const freq2 = globalRng.range(0.0045, 0.0068);
        const phase1 = globalRng.range(0, Math.PI * 2);
        const phase2 = globalRng.range(0, Math.PI * 2);
        const width = globalRng.range(15, 22);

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
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const origin = blockBounds({ x: 0, y: 0 });
        const ox = (origin.minX + origin.maxX) / 2;
        const oy = (origin.minY + origin.maxY) / 2;
        const halfDiag = Math.hypot(maxX - minX, maxY - minY) / 2 + BLOCK_SIZE * 0.25;
        const projCenter = (cx - ox) * dirX + (cy - oy) * dirY;
        const tStart = projCenter - halfDiag;
        const tEnd = projCenter + halfDiag;

        const samples: Point[] = [];
        const step = 36;
        for (let t = tStart; t <= tEnd; t += step) {
            const sway = baseOffset + Math.sin(t * freq1 + phase1) * amp1 + Math.sin(t * freq2 + phase2) * amp2;
            const p = {
                x: ox + dirX * t + normX * sway,
                y: oy + dirY * t + normY * sway,
            };
            samples.push(p);
        }

        // Keep only contiguous stretches that pass through targetBlocks.
        let run: Point[] = [];
        let runIdx = 0;
        const flush = () => {
            if (run.length >= 3) {
                const id = `river-plain-${runIdx++}`;
                const anchors = toAnchors(run, id);
                if (anchors.length >= 2) rivers.push({ id, anchors, width, points: run });
            }
            run = [];
        };
        for (const p of samples) {
            if (insideAnyBlock(p, targetBlocks, 4)) run.push(p);
            else flush();
        }
        flush();
    }

    riverPortals.forEach((portal, pIdx) => {
        // Avoid duplicating a portal already covered by the deterministic plain macro-river.
        if (rivers.some(r => r.points.some(p => Math.hypot(p.x - portal.point.x, p.y - portal.point.y) <= 28))) {
            return;
        }
        const path: Point[] = [portal.point];
        let x = portal.point.x;
        let y = portal.point.y;
        let dx = portal.inwardDir.x;
        let dy = portal.inwardDir.y;
        const stepSize = 24;
        for (let step = 0; step < 55; step++) {
            const { gx: egx, gy: egy } = field.sampleElevationGradient(x, y, 18);
            let gx = -egx;
            let gy = -egy;
            const glen = Math.hypot(gx, gy);
            if (glen > 1e-5) {
                gx /= glen;
                gy /= glen;
                dx = dx * 0.62 + gx * 0.38;
                dy = dy * 0.62 + gy * 0.38;
            }
            const bias = field.sampleWaterwayBias(x, y) * 0.25;
            const bx = dx - dy * bias;
            const by = dy + dx * bias;
            const blen = Math.hypot(bx, by) || 1;
            dx = bx / blen;
            dy = by / blen;
            // Prevent immediate U-turn back across the populated seam on entry.
            if (step < 3 && dx * portal.inwardDir.x + dy * portal.inwardDir.y < 0.25) {
                dx = portal.inwardDir.x;
                dy = portal.inwardDir.y;
            }
            const nx = x + dx * stepSize;
            const ny = y + dy * stepSize;
            if (!insideAnyBlock({ x: nx, y: ny }, targetBlocks, 4)) break;
            path.push({ x: nx, y: ny });
            x = nx;
            y = ny;
            if (field.sampleElevation(x, y) <= 0) break;
        }
        if (path.length >= 2) {
            const id = `river-cont-${pIdx}`;
            const anchors = toAnchors(path, id);
            if (anchors.length >= 2) {
                rivers.push({ id, anchors, width: portal.width, points: path });
            }
        }
    });

    if (style === 'plain') {
        return rivers;
    }

    // Downhill gradient-descent streams for mountain, hills, coastal, fjord, and large islands.
    const maxPerBlock = style === 'mountain' ? 2 : style === 'hills' ? 2 : style === 'coastal' ? 2 : 1;
    const minElevStart =
        style === 'mountain'
            ? 0.56
            : style === 'hills'
              ? 0.44
              : style === 'fjord'
                ? 0.36
                : style === 'coastal'
                  ? 0.24
                  : 0.26;
    const widthRange: [number, number] =
        style === 'mountain'
            ? [6, 11]
            : style === 'hills'
              ? [5, 9]
              : style === 'coastal'
                ? [7, 13]
                : style === 'fjord'
                  ? [6, 10]
                  : [4, 7];

    for (const block of targetBlocks) {
        const rng = createRng(`${seed}:${style}:rivers:${block.x},${block.y}`);
        const b = blockBounds(block);
        let created = 0;
        for (let attempt = 0; attempt < 10 && created < maxPerBlock; attempt++) {
            let x = rng.range(b.minX + 60, b.maxX - 60);
            let y = rng.range(b.minY + 60, b.maxY - 60);
            let elev = field.sampleElevation(x, y);
            if (elev < minElevStart) continue;

            const path: Point[] = [{ x, y }];
            const stepSize = 26;
            let hitWater = false;
            for (let step = 0; step < 36; step++) {
                const d = 18;
                const ex1 = field.sampleElevation(x + d, y);
                const ex0 = field.sampleElevation(x - d, y);
                const ey1 = field.sampleElevation(x, y + d);
                const ey0 = field.sampleElevation(x, y - d);
                let gx = -(ex1 - ex0) / (2 * d);
                let gy = -(ey1 - ey0) / (2 * d);
                const glen = Math.hypot(gx, gy);
                if (glen < 1e-6) {
                    const a = rng.range(0, Math.PI * 2);
                    gx = Math.cos(a);
                    gy = Math.sin(a);
                } else {
                    gx /= glen;
                    gy /= glen;
                }
                // Slight natural meander bias perpendicular to descent.
                const bias = field.sampleWaterwayBias(x, y) * 0.45;
                const nx = x + (gx - gy * bias) * stepSize;
                const ny = y + (gy + gx * bias) * stepSize;
                if (!insideAnyBlock({ x: nx, y: ny }, targetBlocks, 12)) break;
                const nextElev = field.sampleElevation(nx, ny);
                path.push({ x: nx, y: ny });
                x = nx;
                y = ny;
                if (nextElev <= 0) {
                    hitWater = true;
                    break;
                }
                if (nextElev > elev + 0.06 && step > 5) break;
                elev = nextElev;
            }
            const totalLen = path.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - path[i].x, p.y - path[i].y), 0);
            if (totalLen < (hitWater ? 140 : 210)) continue;
            // Avoid overlapping streams starting too close together.
            const first = path[0];
            if (rivers.some(r => Math.hypot(r.points[0].x - first.x, r.points[0].y - first.y) < 150)) continue;
            const id = `river-${block.x}-${block.y}-${created}`;
            const anchors = toAnchors(path, id);
            if (anchors.length >= 2) {
                rivers.push({ id, anchors, width: rng.range(widthRange[0], widthRange[1]), points: path });
                created++;
            }
        }
    }

    return rivers;
}
