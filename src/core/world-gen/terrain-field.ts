import { BLOCK_SIZE, type Feature, type Point, type Tile } from '../model';
import { geometryBounds, type Bounds } from '../geometry';
import { BLOCK_WORLD_ORIGIN_X, BLOCK_WORLD_ORIGIN_Y, blockBounds, blockForPoint } from './client-utils';
import { createNoise2D, createRng } from './prng';
import {
    DEFAULT_WORLD_GEN_CORE_SIZE,
    DEFAULT_WORLD_GEN_DENSITY,
    WORLD_GEN_STYLES,
    type WorldGenCoreSize,
    type WorldGenDensity,
    type WorldGenStyle,
} from './types';

export { BLOCK_WORLD_ORIGIN_X, BLOCK_WORLD_ORIGIN_Y, blockBounds, blockForPoint };

export interface DensityProfile {
    coreRadius: number;
    arterialSep: number;
    localSep: number;
    collectorSep: number;
    maxBuildingsPerBlock: number;
    ringCount: number;
    satelliteChance: number;
    satellitesPerBlock: [number, number];
    coreUrbanThreshold: number;
    maxRoadSlope: number;
}

export const DENSITY_PROFILES: Readonly<Record<WorldGenDensity, DensityProfile>> = {
    low: {
        coreRadius: 185,
        arterialSep: 120,
        collectorSep: 42,
        localSep: 32,
        maxBuildingsPerBlock: 260,
        ringCount: 0,
        satelliteChance: 0.5,
        satellitesPerBlock: [0, 1],
        coreUrbanThreshold: 0.28,
        maxRoadSlope: 7.5,
    },
    medium: {
        coreRadius: 320,
        arterialSep: 96,
        collectorSep: 32,
        localSep: 24,
        maxBuildingsPerBlock: 600,
        ringCount: 1,
        satelliteChance: 0.78,
        satellitesPerBlock: [1, 2],
        coreUrbanThreshold: 0.22,
        maxRoadSlope: 9.0,
    },
    high: {
        coreRadius: 480,
        arterialSep: 78,
        collectorSep: 25,
        localSep: 18,
        maxBuildingsPerBlock: 1100,
        ringCount: 1,
        satelliteChance: 0.92,
        satellitesPerBlock: [1, 2],
        coreUrbanThreshold: 0.17,
        maxRoadSlope: 10.5,
    },
    extreme: {
        coreRadius: 720,
        arterialSep: 62,
        collectorSep: 19,
        localSep: 14,
        maxBuildingsPerBlock: 1800,
        ringCount: 2,
        satelliteChance: 1.0,
        satellitesPerBlock: [2, 3],
        coreUrbanThreshold: 0.12,
        maxRoadSlope: 12.0,
    },
};

export interface CoreSizeProfile {
    radiusScale: number;
    ringDelta: number;
    minRings: number;
    coreBoost: number;
}

export const CORE_SIZE_PROFILES: Readonly<Record<WorldGenCoreSize, CoreSizeProfile>> = {
    small: { radiusScale: 0.62, ringDelta: -1, minRings: 0, coreBoost: 0 },
    medium: { radiusScale: 1.0, ringDelta: 0, minRings: 0, coreBoost: 0 },
    large: { radiusScale: 1.42, ringDelta: 0, minRings: 1, coreBoost: 0.08 },
    huge: { radiusScale: 1.95, ringDelta: 1, minRings: 2, coreBoost: 0.14 },
};

export type HubTier = 'major' | 'medium' | 'minor';
export type HubRole = 'core' | 'district' | 'satellite';

export interface RadialArm {
    angle: number;
    /** Multiplier relative to `coreRadius` (`1.15..1.85`). */
    reach: number;
    /** Angular Gaussian half-width in radians. */
    width: number;
}

export interface Hub extends Point {
    id: string;
    block: Tile;
    tier: HubTier;
    role: HubRole;
    radius: number;
    angle: number;
    elongation: number;
    lobeAngle1: number;
    lobeAngle2: number;
    lobeAmp: number;
}

export interface FieldSample {
    /** < 0 is water (ocean / lake), >= 0 is land up to ~1.0. */
    elevation: number;
    /** Moisture [0, 1]. */
    moisture: number;
    /** Urbanization tendency [0, 1]. */
    urbanity: number;
    /** Local elevation slope magnitude (scaled × 1000). */
    slope: number;
    /** Water mask helper (elevation < 0). */
    isWater: boolean;
}

export interface TerrainFieldOptions {
    populationDensity?: WorldGenDensity;
    coreSize?: WorldGenCoreSize;
    cityCenter?: Point;
    ownedBlocks?: readonly Tile[];
    targetBlocks?: readonly Tile[];
    blockStyles?: Readonly<Record<string, WorldGenStyle>>;
    existingFeatures?: readonly Feature[];
}

export interface StyleWeight {
    style: WorldGenStyle;
    weight: number;
}

export interface TerrainField {
    seed: string;
    style: WorldGenStyle;
    populationDensity: WorldGenDensity;
    coreSize: WorldGenCoreSize;
    densityProfile: DensityProfile;
    cityCenter: Point;
    cityAngle: number;
    radialArms: readonly RadialArm[];
    coreHub: Hub;
    sampleStyleWeights?: (wx: number, wy: number) => readonly StyleWeight[];
    sampleElevation: (wx: number, wy: number) => number;
    sampleElevationGradient: (wx: number, wy: number, d?: number) => { gx: number; gy: number; slope: number };
    sampleMoisture: (wx: number, wy: number) => number;
    sampleUrbanity: (wx: number, wy: number, hubs?: readonly Hub[]) => number;
    sample: (wx: number, wy: number, hubs?: readonly Hub[]) => FieldSample;
    hubsForBlocks: (blocks: readonly Tile[]) => Hub[];
    /** Deterministic river meander bias. */
    sampleWaterwayBias: (wx: number, wy: number) => number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smoothstep = (edge0: number, edge1: number, x: number) => {
    const t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
};

/**
 * Deterministic continuous world-space terrain field with a unified monocentric
 * metropolitan core (`cityCenter`) plus peripheral suburban satellite towns.
 */
export function createTerrainField(
    seed: string,
    style: WorldGenStyle,
    options: TerrainFieldOptions = {}
): TerrainField {
    const populationDensity: WorldGenDensity = options.populationDensity ?? DEFAULT_WORLD_GEN_DENSITY;
    const coreSize: WorldGenCoreSize = options.coreSize ?? DEFAULT_WORLD_GEN_CORE_SIZE;
    const baseProfile = DENSITY_PROFILES[populationDensity];
    const sizeProfile = CORE_SIZE_PROFILES[coreSize];
    const densityProfile: DensityProfile =
        coreSize === 'medium'
            ? baseProfile
            : {
                  ...baseProfile,
                  coreRadius: Math.round(baseProfile.coreRadius * sizeProfile.radiusScale),
                  ringCount: Math.max(sizeProfile.minRings, Math.min(2, baseProfile.ringCount + sizeProfile.ringDelta)),
              };

    const elevNoise = createNoise2D(`${seed}:${style}:elev`);
    const detailNoise = createNoise2D(`${seed}:${style}:detail`);
    const moistureNoise = createNoise2D(`${seed}:${style}:moist`);
    const warpNoise = createNoise2D(`${seed}:${style}:warp`);
    const urbanNoise = createNoise2D(`${seed}:${style}:urban`);
    const styleRng = createRng(`${seed}:${style}:params`);

    // Global rotation for anisotropic features (coastal bays, fjords, city CBD grid).
    const fjordAngle = styleRng.range(0, Math.PI * 2);
    const fjordCos = Math.cos(fjordAngle);
    const fjordSin = Math.sin(fjordAngle);
    const coastAngle = styleRng.range(0, Math.PI * 2);
    const coastCos = Math.cos(coastAngle);
    const coastSin = Math.sin(coastAngle);
    const coastPhase = styleRng.range(0, Math.PI * 2);
    const cityAngle = styleRng.range(0, Math.PI / 2);

    // Deterministic uneven radial star arms radiating from the city core so the
    // metropolis grows organic fingers instead of a mechanical circular blob.
    const armCount = styleRng.int(5, 7);
    const armAngles: number[] = [];
    for (let i = 0; i < armCount; i++) {
        armAngles.push((i / armCount) * Math.PI * 2 + styleRng.range(-0.28, 0.28));
    }
    const radialArms: RadialArm[] = armAngles.map(angle => ({
        angle,
        reach: styleRng.range(1.18, 1.85),
        width: styleRng.range(0.24, 0.42),
    }));

    // Deterministic macro-cell archipelago seed helper.
    const macroCellSize = BLOCK_SIZE * 1.15;
    const islandCentersForCell = (cx: number, cy: number): { x: number; y: number; r: number }[] => {
        if (cx === 0 && cy === 0) {
            return [
                {
                    x: BLOCK_SIZE * 0.44,
                    y: BLOCK_SIZE * 0.48,
                    r: BLOCK_SIZE * 0.42,
                },
                {
                    x: BLOCK_SIZE * 0.82,
                    y: BLOCK_SIZE * 0.28,
                    r: BLOCK_SIZE * 0.22,
                },
            ];
        }
        const rng = createRng(`${seed}:island-cell:${cx},${cy}`);
        const count = rng.chance(0.35) ? 2 : rng.chance(0.85) ? 1 : 0;
        const result: { x: number; y: number; r: number }[] = [];
        for (let i = 0; i < count; i++) {
            result.push({
                x: (cx + rng.range(0.2, 0.8)) * macroCellSize,
                y: (cy + rng.range(0.2, 0.8)) * macroCellSize,
                r: BLOCK_SIZE * rng.range(0.2, 0.4),
            });
        }
        return result;
    };

    const islandCache = new Map<string, { x: number; y: number; r: number }[]>();
    const getIslandCenters = (cx: number, cy: number) => {
        const key = `${cx},${cy}`;
        let list = islandCache.get(key);
        if (!list) {
            list = islandCentersForCell(cx, cy);
            islandCache.set(key, list);
        }
        return list;
    };

    const sampleRawElevation = (wx: number, wy: number): number => {
        const lx = wx - BLOCK_WORLD_ORIGIN_X;
        const ly = wy - BLOCK_WORLD_ORIGIN_Y;
        const s = 1 / 460;

        if (style === 'plain') {
            const macro = elevNoise.warpedFbm(lx * s * 0.55, ly * s * 0.55, 0.35, 0.8, 3);
            const lake = detailNoise.warpedFbm(lx * s * 0.95 + 11.4, ly * s * 0.95 - 7.1, 0.5, 0.7, 3);
            const depression = lake < -0.44 ? (lake + 0.44) * 1.1 : 0;
            return Math.min(0.45, Math.max(-0.25, 0.24 + macro * 0.11 + depression));
        }

        if (style === 'mountain') {
            const rx = lx * s * 0.85;
            const ry = ly * s * 0.85;
            const wx2 = warpNoise.fbm(rx * 0.7 + 3.1, ry * 0.7 + 9.2, 2) * 0.42;
            const wy2 = warpNoise.fbm(rx * 0.7 - 5.4, ry * 0.7 + 2.8, 2) * 0.42;
            const ridge = elevNoise.ridgedFbm(rx + wx2, ry + wy2, 4, 2.05, 0.52);
            const base = detailNoise.fbm(rx * 0.45, ry * 0.45, 3);
            const raw = ridge * 0.88 + base * 0.22 - 0.04;
            return Math.max(-0.18, Math.min(1.0, raw));
        }

        if (style === 'hills') {
            const hx = lx * s * 1.05;
            const hy = ly * s * 1.05;
            const hills = elevNoise.warpedFbm(hx, hy, 0.32, 0.65, 4);
            const swell = detailNoise.fbm(hx * 0.42 + 23.1, hy * 0.42 - 14.7, 3);
            return Math.max(-0.18, Math.min(0.78, 0.3 + hills * 0.34 + swell * 0.14));
        }

        if (style === 'coastal') {
            const cx = lx - BLOCK_SIZE * 0.5;
            const cy = ly - BLOCK_SIZE * 0.5;
            const u = cx * coastCos - cy * coastSin;
            const v = cx * coastSin + cy * coastCos;
            const coastCurve =
                Math.sin(v / 560 + coastPhase) * 150 + warpNoise.fbm(u * s * 0.55 + 4.1, v * s * 0.55 - 2.3, 3) * 140;
            const inland = u - coastCurve + 85;
            if (inland < 0) {
                const seaDepth = Math.max(-0.36, inland / 260);
                const islet = inland > -180 && detailNoise.fbm(lx * s * 1.4, ly * s * 1.4, 2) > 0.44 ? 0.24 : 0;
                return Math.max(-0.4, seaDepth + islet);
            }
            const plainRise = smoothstep(0, 320, inland) * 0.16;
            const hillMask = smoothstep(260, 760, inland);
            const hills = elevNoise.warpedFbm(lx * s * 0.9 + 7.2, ly * s * 0.9 - 3.8, 0.28, 0.65, 3);
            const gentleRelief = detailNoise.fbm(lx * s * 1.4, ly * s * 1.4, 2) * 0.04;
            const elev = 0.03 + plainRise + hillMask * (0.14 + hills * 0.2) + gentleRelief;
            return Math.max(0.015, Math.min(0.55, elev));
        }

        if (style === 'island') {
            const warpX = warpNoise.fbm(lx * s * 0.9 + 5.2, ly * s * 0.9 + 8.1, 3) * 105;
            const warpY = warpNoise.fbm(lx * s * 0.9 - 11.3, ly * s * 0.9 + 2.9, 3) * 105;
            const px = lx + warpX;
            const py = ly + warpY;
            const cellX = Math.floor(px / macroCellSize);
            const cellY = Math.floor(py / macroCellSize);
            let bestMask = -1;
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    for (const island of getIslandCenters(cellX + dx, cellY + dy)) {
                        const dist = Math.hypot(px - island.x, py - island.y);
                        const m = 1 - dist / island.r;
                        if (m > bestMask) bestMask = m;
                    }
                }
            }
            const ridge = elevNoise.fbm(lx * s * 1.15, ly * s * 1.15, 3) * 0.24;
            const coast = detailNoise.fbm(lx * s * 2.1, ly * s * 2.1, 2) * 0.1;
            const elev = bestMask * 0.72 + ridge + coast - 0.04;
            return Math.max(-0.45, Math.min(0.85, elev));
        }

        // fjord: rotated anisotropic coastline + deep branching glacial inlets.
        const cx = lx - BLOCK_SIZE * 0.5;
        const cy = ly - BLOCK_SIZE * 0.5;
        const u = cx * fjordCos - cy * fjordSin;
        const v = cx * fjordSin + cy * fjordCos;
        const warpU = warpNoise.fbm(u * s * 0.55 + 2.3, v * s * 0.55 + 7.7, 3) * 140;
        const warpV = warpNoise.fbm(u * s * 0.55 - 8.1, v * s * 0.55 + 3.4, 3) * 110;
        const coastLine = Math.sin((v + warpV) / 920) * 140;
        const coastGrad = (u + warpU - coastLine) / 480;
        const mainChannel = Math.abs(detailNoise.fbm(u * s * 0.22 + 12.1, (v + warpV * 0.85) * s * 1.15, 3));
        const sideBranch = Math.abs(elevNoise.fbm((u + warpU * 0.7) * s * 0.65, (v - warpV * 0.6) * s * 1.65, 3));
        const channelCarve =
            (1 - smoothstep(0.05, 0.26, mainChannel)) * 0.58 + (1 - smoothstep(0.04, 0.2, sideBranch)) * 0.34;
        const highlands = elevNoise.ridgedFbm(u * s * 0.6, v * s * 0.6, 3) * 0.42;
        const skerry = detailNoise.fbm(lx * s * 1.6, ly * s * 1.6, 2);
        const raw =
            0.22 +
            Math.max(-0.55, Math.min(0.62, coastGrad * 0.55)) +
            highlands -
            channelCarve +
            (coastGrad < -0.15 && skerry > 0.38 ? 0.38 : 0);
        return Math.max(-0.45, Math.min(0.95, raw));
    };

    const sampleRawMoisture = (wx: number, wy: number): number => {
        const lx = wx - BLOCK_WORLD_ORIGIN_X;
        const ly = wy - BLOCK_WORLD_ORIGIN_Y;
        const m = moistureNoise.warpedFbm(lx / 580 + 4.3, ly / 580 - 9.1, 0.3, 0.75, 3);
        return clamp01(0.5 + m * 0.55);
    };

    // Build cross-style boundary feathering only when at least one adjacent
    // non-target block in `blockStyles` uses a different style.
    let sampleStyleWeights: ((wx: number, wy: number) => readonly StyleWeight[]) | undefined;
    const neighborSubFields = new Map<WorldGenStyle, TerrainField>();
    if (options.blockStyles) {
        const targetList = options.targetBlocks ?? [];
        const targetKeys = new Set(targetList.map(b => `${b.x},${b.y}`));
        const activeNeighbors: { bounds: Bounds; style: WorldGenStyle }[] = [];
        let hasDiffStyle = false;
        for (const [key, s] of Object.entries(options.blockStyles)) {
            if (!WORLD_GEN_STYLES.includes(s) || targetKeys.has(key)) continue;
            const parts = key.split(',');
            if (parts.length !== 2) continue;
            const bx = Number(parts[0]);
            const by = Number(parts[1]);
            if (!Number.isInteger(bx) || !Number.isInteger(by)) continue;
            const adjacent =
                targetList.length === 0 || targetList.some(tb => Math.abs(bx - tb.x) <= 1 && Math.abs(by - tb.y) <= 1);
            if (!adjacent) continue;
            activeNeighbors.push({ bounds: blockBounds({ x: bx, y: by }), style: s });
            if (s !== style) hasDiffStyle = true;
        }
        if (hasDiffStyle && activeNeighbors.length > 0) {
            const blendNoise = createNoise2D(`${seed}:style-blend`);
            const BLEND_WIDTH = 200;
            for (const nb of activeNeighbors) {
                if (nb.style !== style && !neighborSubFields.has(nb.style)) {
                    neighborSubFields.set(
                        nb.style,
                        createTerrainField(seed, nb.style, {
                            populationDensity,
                            coreSize,
                            cityCenter: options.cityCenter,
                            ownedBlocks: options.ownedBlocks,
                        })
                    );
                }
            }
            sampleStyleWeights = (wx: number, wy: number): readonly StyleWeight[] => {
                const warp = blendNoise.fbm(wx / 260, wy / 260, 2) * 42;
                let maxT = 0;
                const hits: { style: WorldGenStyle; raw: number }[] = [];
                for (const nb of activeNeighbors) {
                    const dx = Math.max(0, nb.bounds.minX - wx, wx - nb.bounds.maxX);
                    const dy = Math.max(0, nb.bounds.minY - wy, wy - nb.bounds.maxY);
                    const d = Math.hypot(dx, dy);
                    // Vanishes identically to 0 on the shared seam so coastlines/biomes match exactly.
                    const effD = d + warp * smoothstep(0, 56, d);
                    const t = 1 - smoothstep(0, BLEND_WIDTH, Math.max(0, effD));
                    if (t > 1e-6) {
                        if (t > maxT) maxT = t;
                        hits.push({ style: nb.style, raw: t / (d + 1e-3) });
                    }
                }
                if (maxT <= 1e-6) return [{ style, weight: 1 }];
                let rawSum = 0;
                for (const h of hits) rawSum += h.raw;
                const agg = new Map<WorldGenStyle, number>();
                for (const h of hits) {
                    const w = (h.raw / rawSum) * maxT;
                    agg.set(h.style, (agg.get(h.style) ?? 0) + w);
                }
                const rem = 1 - maxT;
                if (rem > 1e-6) agg.set(style, (agg.get(style) ?? 0) + rem);
                return [...agg.entries()].map(([s, weight]) => ({ style: s, weight }));
            };
        }
    }

    const sampleBlendedElevation = (wx: number, wy: number): number => {
        if (!sampleStyleWeights) return sampleRawElevation(wx, wy);
        const weights = sampleStyleWeights(wx, wy);
        let acc = 0;
        for (const { style: s, weight } of weights) {
            acc +=
                weight * (s === style ? sampleRawElevation(wx, wy) : neighborSubFields.get(s)!.sampleElevation(wx, wy));
        }
        return acc;
    };

    // Actual-geometry coastline/water seam anchoring: ensures newly generated blocks match
    // neighbor blocks' rendered water/land polygons even when `blockStyles` is missing or seed changed.
    interface SeamEdgeAnchor {
        axis: 'x' | 'y';
        coord: number;
        lo: number;
        hi: number;
        step: number;
        waterMask: Uint8Array;
    }
    const seamEdges: SeamEdgeAnchor[] = [];
    if (options.existingFeatures?.length && options.targetBlocks?.length) {
        const targetKeys = new Set(options.targetBlocks.map(b => `${b.x},${b.y}`));
        const featBounds = options.existingFeatures.map(f =>
            f.geometry.type === 'text'
                ? {
                      minX: f.geometry.position.x,
                      minY: f.geometry.position.y,
                      maxX: f.geometry.position.x,
                      maxY: f.geometry.position.y,
                  }
                : geometryBounds(f)
        );
        const isBlockPopulated = (bx: number, by: number): boolean => {
            const bb = blockBounds({ x: bx, y: by });
            const inset = 28;
            return featBounds.some(
                fb =>
                    fb.minX <= bb.maxX - inset &&
                    fb.maxX >= bb.minX + inset &&
                    fb.minY <= bb.maxY - inset &&
                    fb.maxY >= bb.minY + inset
            );
        };
        const waterPolys: { bounds: Bounds; poly: number[][][] }[] = [];
        for (const f of options.existingFeatures) {
            if (f.kind !== 'area-water' || f.geometry.type !== 'polygon') continue;
            for (const poly of f.geometry.polygons) {
                const outer = poly[0];
                if (!outer?.length) continue;
                let minX = Infinity,
                    minY = Infinity,
                    maxX = -Infinity,
                    maxY = -Infinity;
                for (const [x, y] of outer) {
                    if (x < minX) minX = x;
                    if (y < minY) minY = y;
                    if (x > maxX) maxX = x;
                    if (y > maxY) maxY = y;
                }
                waterPolys.push({ bounds: { minX, minY, maxX, maxY }, poly });
            }
        }
        const inRing = (x: number, y: number, ring: number[][]): boolean => {
            let inside = false;
            for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
                const xi = ring[i][0];
                const yi = ring[i][1];
                const xj = ring[j][0];
                const yj = ring[j][1];
                if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
            }
            return inside;
        };
        const pointInWater = (x: number, y: number): boolean => {
            for (const wp of waterPolys) {
                const b = wp.bounds;
                if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue;
                if (inRing(x, y, wp.poly[0]) && !wp.poly.slice(1).some(h => inRing(x, y, h))) return true;
            }
            return false;
        };
        const STEP = 16;
        const addEdge = (
            axis: 'x' | 'y',
            coord: number,
            lo: number,
            hi: number,
            nx: number,
            ny: number,
            nbx: number,
            nby: number
        ) => {
            if (targetKeys.has(`${nbx},${nby}`) || !isBlockPopulated(nbx, nby)) return;
            const count = Math.round((hi - lo) / STEP) + 1;
            const waterMask = new Uint8Array(count);
            for (let k = 0; k < count; k++) {
                const t = lo + k * STEP;
                const sx = axis === 'x' ? coord - nx * 4 : t;
                const sy = axis === 'x' ? t : coord - ny * 4;
                waterMask[k] = pointInWater(sx, sy) ? 1 : 0;
            }
            seamEdges.push({ axis, coord, lo, hi, step: STEP, waterMask });
        };
        for (const tb of options.targetBlocks) {
            const bb = blockBounds(tb);
            addEdge('x', bb.minX, bb.minY, bb.maxY, 1, 0, tb.x - 1, tb.y);
            addEdge('x', bb.maxX, bb.minY, bb.maxY, -1, 0, tb.x + 1, tb.y);
            addEdge('y', bb.minY, bb.minX, bb.maxX, 0, 1, tb.x, tb.y - 1);
            addEdge('y', bb.maxY, bb.minX, bb.maxX, 0, -1, tb.x, tb.y + 1);
        }
    }

    const ANCHOR_WIDTH = 180;
    const sampleElevation = (wx: number, wy: number): number => {
        const base = sampleBlendedElevation(wx, wy);
        if (!seamEdges.length) return base;
        let bestDist = ANCHOR_WIDTH;
        let bestX = 0;
        let bestY = 0;
        let bestWater = 0;
        for (const e of seamEdges) {
            let ax: number;
            let ay: number;
            let t: number;
            if (e.axis === 'x') {
                ax = e.coord;
                ay = Math.max(e.lo, Math.min(e.hi, wy));
                t = ay - e.lo;
            } else {
                ax = Math.max(e.lo, Math.min(e.hi, wx));
                ay = e.coord;
                t = ax - e.lo;
            }
            const d = Math.hypot(wx - ax, wy - ay);
            if (d < bestDist) {
                bestDist = d;
                bestX = ax;
                bestY = ay;
                const k = Math.max(0, Math.min(e.waterMask.length - 1, Math.round(t / e.step)));
                bestWater = e.waterMask[k];
            }
        }
        if (bestDist >= ANCHOR_WIDTH) return base;
        const seamElev = sampleBlendedElevation(bestX, bestY);
        const targetSeamElev = bestWater === 1 ? Math.min(seamElev, -0.06) : Math.max(seamElev, 0.05);
        const delta = targetSeamElev - seamElev;
        if (Math.abs(delta) <= 1e-6) return base;
        return base + delta * (1 - smoothstep(0, ANCHOR_WIDTH, bestDist));
    };

    const sampleMoisture = (wx: number, wy: number): number => {
        if (!sampleStyleWeights) return sampleRawMoisture(wx, wy);
        const weights = sampleStyleWeights(wx, wy);
        let acc = 0;
        for (const { style: s, weight } of weights) {
            acc +=
                weight * (s === style ? sampleRawMoisture(wx, wy) : neighborSubFields.get(s)!.sampleMoisture(wx, wy));
        }
        return acc;
    };

    const sampleElevationGradient = (wx: number, wy: number, d = 14) => {
        const ex1 = sampleElevation(wx + d, wy);
        const ex0 = sampleElevation(wx - d, wy);
        const ey1 = sampleElevation(wx, wy + d);
        const ey0 = sampleElevation(wx, wy - d);
        const gx = (ex1 - ex0) / (2 * d);
        const gy = (ey1 - ey0) / (2 * d);
        return { gx, gy, slope: Math.hypot(gx, gy) * 1000 };
    };

    // Locate a single habitable primary metropolitan center.
    const findCityCenter = (): Point => {
        if (options.cityCenter) {
            return { x: options.cityCenter.x, y: options.cityCenter.y };
        }
        const refBlocks = options.ownedBlocks?.length ? options.ownedBlocks : [{ x: 0, y: 0 }];
        let minX = Infinity,
            minY = Infinity,
            maxX = -Infinity,
            maxY = -Infinity;
        for (const b of refBlocks) {
            const bb = blockBounds(b);
            minX = Math.min(minX, bb.minX);
            minY = Math.min(minY, bb.minY);
            maxX = Math.max(maxX, bb.maxX);
            maxY = Math.max(maxY, bb.maxY);
        }
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        let best: Point = { x: cx, y: cy };
        let bestScore = -Infinity;

        const maxR = Math.min(300, Math.max(180, Math.min(maxX - minX, maxY - minY) * 0.38));
        const evaluate = (x: number, y: number, dist: number) => {
            const e = sampleElevation(x, y);
            if (e < 0.025) return -1e6;
            const { slope } = sampleElevationGradient(x, y, 18);
            let score = -dist * 0.055 - slope * 1.4;
            if (style === 'plain') {
                score += -Math.abs(e - 0.24) * 35;
            } else if (style === 'mountain') {
                score += (0.52 - e) * 45;
            } else if (style === 'hills') {
                score += (0.42 - Math.abs(e - 0.25)) * 22;
            } else if (style === 'coastal') {
                const nearWater = [
                    sampleElevation(x + 56, y),
                    sampleElevation(x - 56, y),
                    sampleElevation(x + 112, y),
                    sampleElevation(x - 112, y),
                    sampleElevation(x, y + 56),
                    sampleElevation(x, y - 56),
                    sampleElevation(x, y + 112),
                    sampleElevation(x, y - 112),
                ].some(ev => ev < 0.01);
                const inBand = e >= 0.03 && e <= 0.22 ? 16 : 0;
                score += (nearWater ? 26 : 0) + inBand - Math.abs(e - 0.12) * 28;
            } else {
                const nearWater = [
                    sampleElevation(x + 56, y),
                    sampleElevation(x - 56, y),
                    sampleElevation(x, y + 56),
                    sampleElevation(x, y - 56),
                ].some(ev => ev < 0.01);
                score += (nearWater ? 18 : 0) + (0.36 - e) * 20;
            }
            return score;
        };

        const centerScore = evaluate(cx, cy, 0);
        if (centerScore > bestScore) {
            bestScore = centerScore;
            best = { x: cx, y: cy };
        }
        for (let r = 40; r <= maxR; r += 40) {
            const steps = 16;
            for (let i = 0; i < steps; i++) {
                const ang = (i / steps) * Math.PI * 2;
                const x = cx + Math.cos(ang) * r;
                const y = cy + Math.sin(ang) * r;
                const sc = evaluate(x, y, r);
                if (sc > bestScore) {
                    bestScore = sc;
                    best = { x, y };
                }
            }
        }
        // Fallback: if all probes around the centroid were underwater, scan owned blocks for dry land.
        if (bestScore <= -1e5) {
            for (const b of refBlocks) {
                const bb = blockBounds(b);
                for (let gy = 0.2; gy <= 0.85; gy += 0.2) {
                    for (let gx = 0.2; gx <= 0.85; gx += 0.2) {
                        const x = bb.minX + BLOCK_SIZE * gx;
                        const y = bb.minY + BLOCK_SIZE * gy;
                        const sc = evaluate(x, y, Math.hypot(x - cx, y - cy));
                        if (sc > bestScore) {
                            bestScore = sc;
                            best = { x, y };
                        }
                    }
                }
            }
        }
        return best;
    };

    const cityCenter = findCityCenter();
    const coreHub: Hub = {
        id: 'hub-core',
        block: blockForPoint(cityCenter),
        x: cityCenter.x,
        y: cityCenter.y,
        tier: 'major',
        role: 'core',
        radius: densityProfile.coreRadius,
        angle: cityAngle,
        elongation: styleRng.range(1.15, 1.48),
        lobeAngle1: styleRng.range(0, Math.PI * 2),
        lobeAngle2: styleRng.range(0, Math.PI * 2),
        lobeAmp: styleRng.range(0.22, 0.36),
    };

    const hubCache = new Map<string, Hub[]>();
    const hubsForBlock = (block: Tile): Hub[] => {
        const key = `${block.x},${block.y}`;
        const cached = hubCache.get(key);
        if (cached) return cached;

        const rng = createRng(`${seed}:${style}:${populationDensity}:hubs:${block.x},${block.y}`);
        const b = blockBounds(block);
        const result: Hub[] = [];

        // Include the unified primary city core if inside this block.
        if (coreHub.block.x === block.x && coreHub.block.y === block.y) {
            result.push(coreHub);
        }

        const [minSat, maxSat] = densityProfile.satellitesPerBlock;
        let targetCount = rng.chance(densityProfile.satelliteChance) ? rng.int(minSat, maxSat) : 0;
        if (style === 'island') targetCount = Math.max(targetCount, 2);
        const pad = 76;
        const minSpacing =
            style === 'island' ? 165 : populationDensity === 'extreme' ? 195 : populationDensity === 'high' ? 215 : 235;
        const coreClearance = Math.min(200, densityProfile.coreRadius * 0.42);

        const candidates: { x: number; y: number; score: number }[] = [];
        if (style === 'island') {
            const minCellX = Math.floor((b.minX - BLOCK_WORLD_ORIGIN_X - 180) / macroCellSize);
            const maxCellX = Math.floor((b.maxX - BLOCK_WORLD_ORIGIN_X + 180) / macroCellSize);
            const minCellY = Math.floor((b.minY - BLOCK_WORLD_ORIGIN_Y - 180) / macroCellSize);
            const maxCellY = Math.floor((b.maxY - BLOCK_WORLD_ORIGIN_Y + 180) / macroCellSize);
            for (let cy = minCellY; cy <= maxCellY; cy++) {
                for (let cx = minCellX; cx <= maxCellX; cx++) {
                    for (const ic of getIslandCenters(cx, cy)) {
                        const ix = BLOCK_WORLD_ORIGIN_X + ic.x;
                        const iy = BLOCK_WORLD_ORIGIN_Y + ic.y;
                        const m = ic.r * 0.4;
                        if (ix < b.minX - m || ix > b.maxX + m || iy < b.minY - m || iy > b.maxY + m) continue;
                        let bestLocal: { x: number; y: number; score: number } | null = null;
                        for (const probeR of [0, 28, 56]) {
                            const steps = probeR === 0 ? 1 : 8;
                            for (let sIdx = 0; sIdx < steps; sIdx++) {
                                const ang = (sIdx / steps) * Math.PI * 2;
                                const px = ix + Math.cos(ang) * probeR;
                                const py = iy + Math.sin(ang) * probeR;
                                if (px < b.minX + 40 || px > b.maxX - 40 || py < b.minY + 40 || py > b.maxY - 40) {
                                    continue;
                                }
                                const e = sampleElevation(px, py);
                                if (e < 0.025) continue;
                                const { slope } = sampleElevationGradient(px, py, 16);
                                const sc = 55 - slope * 0.65 + (0.38 - e) * 16;
                                if (!bestLocal || sc > bestLocal.score) {
                                    bestLocal = { x: px, y: py, score: sc };
                                }
                            }
                            if (bestLocal) break;
                        }
                        if (bestLocal) candidates.push(bestLocal);
                    }
                }
            }
        }
        const tries = 30;
        for (let i = 0; i < tries; i++) {
            const x = rng.range(b.minX + pad, b.maxX - pad);
            const y = rng.range(b.minY + pad, b.maxY - pad);
            const e = sampleElevation(x, y);
            if (e < 0.025) continue;
            const { slope } = sampleElevationGradient(x, y, 16);
            let score = -slope * (style === 'coastal' ? 0.5 : 0.65);
            if (style === 'mountain') score += (0.55 - e) * 35;
            else if (style === 'coastal') {
                const nearWater = [
                    sampleElevation(x + 64, y),
                    sampleElevation(x - 64, y),
                    sampleElevation(x, y + 64),
                    sampleElevation(x, y - 64),
                ].some(ev => ev < 0.01);
                score += (nearWater ? 20 : 0) + (0.28 - e) * 18;
            } else if (style === 'island' || style === 'fjord') {
                const nearWater = [
                    sampleElevation(x + 48, y),
                    sampleElevation(x - 48, y),
                    sampleElevation(x, y + 48),
                    sampleElevation(x, y - 48),
                ].some(ev => ev < 0.01);
                score += (nearWater ? 15 : 0) + (0.38 - e) * 16;
            } else {
                score += -Math.abs(e - 0.25) * 20;
            }
            candidates.push({ x, y, score });
        }
        candidates.sort((a, b) => b.score - a.score);

        for (const c of candidates) {
            if (
                result.length >=
                (coreHub.block.x === block.x && coreHub.block.y === block.y ? 1 + targetCount : targetCount)
            ) {
                break;
            }
            const distCore = Math.hypot(c.x - cityCenter.x, c.y - cityCenter.y);
            if (distCore < coreClearance) continue;
            if (result.some(h => Math.hypot(h.x - c.x, h.y - c.y) < minSpacing)) continue;

            const isDistrict = distCore < densityProfile.coreRadius * 0.85;
            const tier: HubTier = isDistrict ? 'medium' : rng.chance(0.45) ? 'medium' : 'minor';
            const radiusBase = isDistrict
                ? densityProfile.coreRadius * 0.42
                : populationDensity === 'extreme'
                  ? tier === 'medium'
                      ? rng.range(160, 215)
                      : rng.range(115, 160)
                  : populationDensity === 'high'
                    ? tier === 'medium'
                        ? rng.range(135, 180)
                        : rng.range(95, 130)
                    : populationDensity === 'medium'
                      ? tier === 'medium'
                          ? rng.range(105, 145)
                          : rng.range(72, 102)
                      : tier === 'medium'
                        ? rng.range(80, 110)
                        : rng.range(55, 80);

            const idx = result.length;
            result.push({
                id: `hub-${block.x}-${block.y}-${idx}`,
                block: { x: block.x, y: block.y },
                x: c.x,
                y: c.y,
                tier,
                role: isDistrict ? 'district' : 'satellite',
                radius: radiusBase,
                angle: isDistrict ? cityAngle + rng.range(-0.18, 0.18) : rng.range(0, Math.PI / 2),
                elongation: rng.range(1.25, 2.0),
                lobeAngle1: rng.range(0, Math.PI * 2),
                lobeAngle2: rng.range(0, Math.PI * 2),
                lobeAmp: rng.range(0.24, 0.42),
            });
        }

        hubCache.set(key, result);
        return result;
    };

    const hubsForBlocks = (blocks: readonly Tile[]): Hub[] => blocks.flatMap(hubsForBlock);

    const angularDiff = (a: number, b: number) => {
        let d = (a - b) % (Math.PI * 2);
        if (d > Math.PI) d -= Math.PI * 2;
        if (d < -Math.PI) d += Math.PI * 2;
        return Math.abs(d);
    };

    const starRadiusMultiplier = (wx: number, wy: number): number => {
        const theta = Math.atan2(wy - cityCenter.y, wx - cityCenter.x);
        let boost = 0;
        for (const arm of radialArms) {
            const ad = angularDiff(theta, arm.angle);
            const lobe = Math.exp(-(ad * ad) / (2 * arm.width * arm.width)) * (arm.reach - 0.85);
            if (lobe > boost) boost = lobe;
        }
        // Carve green wedges between radial arms so the silhouette looks clearly star/radial.
        return 0.62 + boost;
    };

    const sampleUrbanity = (
        wx: number,
        wy: number,
        hubs: readonly Hub[] = [],
        preElev?: number,
        preSlope?: number
    ): number => {
        const elevation = preElev ?? sampleElevation(wx, wy);
        if (elevation < 0.012) return 0;

        const lx = wx - BLOCK_WORLD_ORIGIN_X;
        const ly = wy - BLOCK_WORLD_ORIGIN_Y;
        const slope = preSlope ?? sampleElevationGradient(wx, wy, 18).slope;
        const slopeAtten =
            style === 'mountain'
                ? smoothstep(9.5, 3.0, slope)
                : style === 'fjord'
                  ? smoothstep(8.5, 2.5, slope)
                  : style === 'hills'
                    ? smoothstep(10.5, 3.8, slope)
                    : 1;
        const terrainFactor = Math.max(0.28, slopeAtten);

        const distCore = Math.hypot(wx - cityCenter.x, wy - cityCenter.y);
        const organic = urbanNoise.warpedFbm(lx / 230 + 2.1, ly / 230 - 4.7, 0.45, 0.8, 3) * 0.34;
        const starMult = starRadiusMultiplier(wx, wy);
        const coreR = densityProfile.coreRadius * starMult * (1 + organic);
        let urbanity = (1 - smoothstep(coreR * 0.16, coreR * 1.08, distCore)) * terrainFactor;

        if (populationDensity === 'extreme' && distCore < coreR * 0.72) {
            urbanity = Math.max(urbanity, (0.78 - (distCore / (coreR * 0.72)) * 0.25) * terrainFactor);
        } else if (populationDensity === 'high' && distCore < coreR * 0.62) {
            urbanity = Math.max(urbanity, (0.68 - (distCore / (coreR * 0.62)) * 0.24) * terrainFactor);
        }
        if (sizeProfile.coreBoost > 0 && distCore < coreR * 0.7) {
            urbanity = Math.max(
                urbanity,
                (0.58 + sizeProfile.coreBoost - (distCore / (coreR * 0.7)) * 0.22) * terrainFactor
            );
        }

        // Elongated, lobed irregular shapes for every satellite & district town (no circular blobs!).
        const list = hubs;
        for (const hub of list) {
            if (hub.role === 'core') continue;
            const dx = wx - hub.x;
            const dy = wy - hub.y;
            const c = Math.cos(hub.angle);
            const s = Math.sin(hub.angle);
            const rx = dx * c + dy * s;
            const ry = (-dx * s + dy * c) * hub.elongation;
            const eDist = Math.hypot(rx, ry);
            if (eDist > hub.radius * 1.65) continue;
            const theta = Math.atan2(dy, dx);
            const lobe =
                1 +
                hub.lobeAmp *
                    (0.65 * Math.cos(2 * (theta - hub.lobeAngle1)) + 0.45 * Math.cos(3 * (theta - hub.lobeAngle2)));
            const effR = hub.radius * lobe * (1 + organic * 0.75);
            const falloff = 1 - smoothstep(effR * 0.16, effR * 1.15, eDist);
            const w = hub.role === 'district' ? 0.9 : hub.tier === 'medium' ? 0.78 : 0.64;
            const val = falloff * w * terrainFactor;
            if (val > urbanity) urbanity = val;
        }

        const islandWeight = sampleStyleWeights
            ? (sampleStyleWeights(wx, wy).find(w => w.style === 'island')?.weight ?? 0)
            : style === 'island'
              ? 1
              : 0;
        if (islandWeight > 0) {
            const islandBase = populationDensity === 'extreme' ? 0.27 : populationDensity === 'high' ? 0.23 : 0.215;
            const elevMask = smoothstep(0.012, 0.05, elevation) * smoothstep(0.68, 0.28, elevation);
            const islandSlope = smoothstep(9.5, 2.2, slope);
            const baseVal = islandBase * elevMask * Math.max(0.45, islandSlope) * islandWeight;
            if (baseVal > urbanity) urbanity = baseVal;
        }

        return clamp01(urbanity);
    };

    const sample = (wx: number, wy: number, hubs: readonly Hub[] = []): FieldSample => {
        const elevation = sampleElevation(wx, wy);
        const moisture = sampleMoisture(wx, wy);
        const { slope } = sampleElevationGradient(wx, wy, 14);
        const urbanity = elevation < 0.012 ? 0 : sampleUrbanity(wx, wy, hubs, elevation, slope);
        return {
            elevation,
            moisture,
            urbanity,
            slope,
            isWater: elevation < 0,
        };
    };

    const sampleWaterwayBias = (wx: number, wy: number): number => {
        const lx = wx - BLOCK_WORLD_ORIGIN_X;
        const ly = wy - BLOCK_WORLD_ORIGIN_Y;
        return detailNoise.fbm(lx / 320 + 71.2, ly / 320 - 19.4, 2);
    };

    return {
        seed,
        style,
        populationDensity,
        coreSize,
        densityProfile,
        cityCenter,
        cityAngle,
        radialArms,
        coreHub,
        ...(sampleStyleWeights ? { sampleStyleWeights } : {}),
        sampleElevation,
        sampleElevationGradient,
        sampleMoisture,
        sampleUrbanity,
        sample,
        hubsForBlocks,
        sampleWaterwayBias,
    };
}

/** Convenience helper to resolve & persist a project's metropolitan center. */
export function resolveCityCenter(
    seed: string,
    style: WorldGenStyle,
    ownedBlocks: readonly Tile[],
    populationDensity: WorldGenDensity = DEFAULT_WORLD_GEN_DENSITY,
    coreSize: WorldGenCoreSize = DEFAULT_WORLD_GEN_CORE_SIZE
): Point {
    return createTerrainField(seed, style, { ownedBlocks, populationDensity, coreSize }).cityCenter;
}
