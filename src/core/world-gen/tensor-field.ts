import { segmentDistance } from '../geometry';
import type { Point } from '../model';
import { createNoise2D } from './prng';
import type { GeneratedRiver } from './rivers';
import type { Hub, TerrainField } from './terrain-field';

/**
 * 2D symmetric traceless tensor T = [[a, b], [b, -a]], encoding two orthogonal
 * street directions with natural 180° / 90° symmetry.
 * Adapted from Chen et al. (SIGGRAPH 2008) "Interactive Procedural Street Modeling"
 * and ProbableTrain/MapGenerator (`basis_field.ts` + `tensor_field.ts`).
 */
export interface Tensor {
    a: number;
    b: number;
}

export function tensorFromAngle(theta: number, weight = 1): Tensor {
    const t2 = 2 * theta;
    return { a: weight * Math.cos(t2), b: weight * Math.sin(t2) };
}

/**
 * True ProbableTrain `Radial` basis field tensor:
 *   t1 = dy² - dx²,  t2 = -2 * dx * dy  (normalized by r²)
 * Produces crisp concentric ring roads + radial avenues around a city center.
 */
export function radialTensor(dx: number, dy: number, weight = 1): Tensor {
    const rSq = dx * dx + dy * dy;
    if (rSq < 1e-4) return { a: 0, b: 0 };
    const inv = weight / rSq;
    return {
        a: (dy * dy - dx * dx) * inv,
        b: -2 * dx * dy * inv,
    };
}

export function addTensor(target: Tensor, contrib: Tensor): void {
    target.a += contrib.a;
    target.b += contrib.b;
}

export function eigenvectors(t: Tensor): { major: Point; minor: Point } | null {
    const mag = Math.hypot(t.a, t.b);
    if (mag < 1e-6) return null;
    const theta = 0.5 * Math.atan2(t.b, t.a);
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    return {
        major: { x: c, y: s },
        minor: { x: -s, y: c },
    };
}

export interface TensorField {
    sample: (wx: number, wy: number) => Tensor;
    direction: (wx: number, wy: number, kind: 'major' | 'minor', alignTo?: Point) => Point | null;
    rk4Step: (
        p: Point,
        prevDir: Point,
        stepSize: number,
        kind: 'major' | 'minor'
    ) => { point: Point; dir: Point } | null;
}

interface RiverSegment {
    a: Point;
    b: Point;
    angle: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

/**
 * Continuous terrain-adaptive 2D tensor field combining:
 * 1. District & satellite Grid basis fields with distinct local angles
 * 2. True ProbableTrain Radial basis field around cityCenter (rings & radials)
 * 3. Terrain contour tangent tensor (streets hug hills, valleys & fjord cliffs)
 * 4. Waterfront / coastline & riverside tangent alignment
 * 5. Low-frequency organic rotational noise
 */
export function createTensorField(
    field: TerrainField,
    hubs: readonly Hub[],
    rivers: readonly GeneratedRiver[],
    seed: string
): TensorField {
    const twistNoise = createNoise2D(`${seed}:${field.style}:tensor-twist`);
    const style = field.style;
    const { cityCenter, cityAngle, densityProfile } = field;

    const terrainWeightBase =
        style === 'mountain'
            ? 2.2
            : style === 'fjord'
              ? 2.1
              : style === 'hills'
                ? 1.45
                : style === 'island'
                  ? 0.72
                  : style === 'coastal'
                    ? 0.55
                    : 0.32;
    // Dial back circular bullseye radial tensor dramatically; use irregular radial arm corridors instead.
    const radialWeightBase = style === 'plain' ? 0.22 : style === 'coastal' ? 0.18 : style === 'hills' ? 0.15 : 0.1;
    const armDirs = field.radialArms.map(arm => ({
        angle: arm.angle,
        cos: Math.cos(arm.angle),
        sin: Math.sin(arm.angle),
        reach: arm.reach,
        halfWidth: Math.max(70, field.densityProfile.coreRadius * arm.width * 0.85),
    }));

    const riverSegs: RiverSegment[] = [];
    const riverInfluence = 64;
    for (const r of rivers) {
        for (let i = 1; i < r.points.length; i++) {
            const a = r.points[i - 1];
            const b = r.points[i];
            riverSegs.push({
                a,
                b,
                angle: Math.atan2(b.y - a.y, b.x - a.x),
                minX: Math.min(a.x, b.x) - riverInfluence,
                minY: Math.min(a.y, b.y) - riverInfluence,
                maxX: Math.max(a.x, b.x) + riverInfluence,
                maxY: Math.max(a.y, b.y) + riverInfluence,
            });
        }
    }

    const sample = (wx: number, wy: number): Tensor => {
        const out: Tensor = { a: 0, b: 0 };
        const coreR = densityProfile.coreRadius;
        const dxC = wx - cityCenter.x;
        const dyC = wy - cityCenter.y;
        const distCore = Math.hypot(dxC, dyC);

        // 1. Primary CBD grid basis field with polynomial falloff + mild base anchor.
        const coreGridNorm = Math.min(1, distCore / (coreR * 1.15));
        const coreGridW = Math.max(0.24, (1 - coreGridNorm) ** 1.35 * 1.35);
        addTensor(out, tensorFromAngle(cityAngle, coreGridW));

        // 2. District & satellite town Grid basis fields (each has its own angle!).
        for (const hub of hubs) {
            if (hub.role === 'core') continue;
            const d = Math.hypot(wx - hub.x, wy - hub.y);
            const size = hub.radius * 2.1;
            if (d >= size) continue;
            const w = (1 - d / size) ** 1.6 * (hub.role === 'satellite' ? 1.55 : 0.85);
            addTensor(out, tensorFromAngle(hub.angle, w));
        }

        // 3. Subtle radial balance around cityCenter + strong directional radial star-arm corridors.
        const radialInner = coreR * 0.24;
        const radialOuter = coreR * 1.38;
        if (distCore > radialInner && distCore < radialOuter) {
            const bell = Math.sin(((distCore - radialInner) / (radialOuter - radialInner)) * Math.PI);
            addTensor(out, radialTensor(dxC, dyC, bell * radialWeightBase));
        }
        for (const arm of armDirs) {
            const proj = dxC * arm.cos + dyC * arm.sin;
            if (proj <= 24 || proj > coreR * arm.reach * 1.1) continue;
            const perp = Math.abs(-dxC * arm.sin + dyC * arm.cos);
            if (perp >= arm.halfWidth) continue;
            const lateral = (1 - perp / arm.halfWidth) ** 1.4;
            const along = 1 - Math.abs(proj / (coreR * arm.reach) - 0.5) * 0.8;
            addTensor(out, tensorFromAngle(arm.angle, lateral * Math.max(0.2, along) * 1.25));
        }

        // 4. Terrain contour tangent tensor (streets hug ridges, valleys & slopes).
        const { gx, gy, slope } = field.sampleElevationGradient(wx, wy, 30);
        if (slope > 0.14) {
            const contourAngle = Math.atan2(gx, -gy);
            const slopeW = Math.min(2.4, (slope / 2.2) * terrainWeightBase);
            addTensor(out, tensorFromAngle(contourAngle, slopeW));
        }

        // 5. Waterfront alignment near coast / lakes.
        const elev = field.sampleElevation(wx, wy);
        if (elev >= -0.02 && elev <= 0.14 && slope > 0.08) {
            const coastAngle = Math.atan2(gx, -gy);
            const coastW =
                (1 - Math.abs(elev - 0.04) / 0.12) *
                (style === 'fjord' ? 2.1 : style === 'coastal' ? 1.55 : style === 'island' ? 1.15 : 1.1);
            if (coastW > 0) addTensor(out, tensorFromAngle(coastAngle, coastW));
        }

        // 6. Riverside alignment near generated rivers.
        let bestDist = riverInfluence;
        let bestRiverAngle = 0;
        for (const seg of riverSegs) {
            if (wx < seg.minX || wx > seg.maxX || wy < seg.minY || wy > seg.maxY) continue;
            const d = segmentDistance({ x: wx, y: wy }, seg.a, seg.b);
            if (d < bestDist) {
                bestDist = d;
                bestRiverAngle = seg.angle;
            }
        }
        if (bestDist < riverInfluence) {
            const rw = (1 - bestDist / riverInfluence) * 1.25;
            addTensor(out, tensorFromAngle(bestRiverAngle, rw));
        }

        // 7. Gentle organic rotational noise twist.
        const twist = twistNoise.fbm(wx / 480, wy / 480, 2) * 0.48;
        addTensor(out, tensorFromAngle(cityAngle + twist, style === 'plain' ? 0.22 : 0.42));

        return out;
    };

    const direction = (wx: number, wy: number, kind: 'major' | 'minor', alignTo?: Point): Point | null => {
        const eigen = eigenvectors(sample(wx, wy));
        if (!eigen) return null;
        const d = kind === 'major' ? eigen.major : eigen.minor;
        if (alignTo && d.x * alignTo.x + d.y * alignTo.y < 0) {
            return { x: -d.x, y: -d.y };
        }
        return d;
    };

    const rk4Step = (
        p: Point,
        prevDir: Point,
        stepSize: number,
        kind: 'major' | 'minor'
    ): { point: Point; dir: Point } | null => {
        const k1 = direction(p.x, p.y, kind, prevDir);
        if (!k1) return null;
        const k2 = direction(p.x + k1.x * stepSize * 0.5, p.y + k1.y * stepSize * 0.5, kind, k1);
        if (!k2) return null;
        const k3 = direction(p.x + k2.x * stepSize * 0.5, p.y + k2.y * stepSize * 0.5, kind, k2);
        if (!k3) return null;
        const k4 = direction(p.x + k3.x * stepSize, p.y + k3.y * stepSize, kind, k3);
        if (!k4) return null;
        const vx = (k1.x + 2 * k2.x + 2 * k3.x + k4.x) / 6;
        const vy = (k1.y + 2 * k2.y + 2 * k3.y + k4.y) / 6;
        const len = Math.hypot(vx, vy);
        if (len < 1e-6) return null;
        const dir = { x: vx / len, y: vy / len };
        return {
            point: { x: p.x + dir.x * stepSize, y: p.y + dir.y * stepSize },
            dir,
        };
    };

    return { sample, direction, rk4Step };
}
