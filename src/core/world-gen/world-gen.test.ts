import { describe, expect, it } from 'vitest';
import { LINE_KINDS, blockTiles, createProject, type Project } from '../model';
import { polygonArea } from './contours';
import {
    WORLD_GEN_CORE_SIZES,
    WORLD_GEN_DENSITIES,
    WORLD_GEN_STYLES,
    blockBounds,
    createTerrainField,
    detectBlankBlocks,
    generateBlocksFeatures,
    loadNamePool,
    removeFeaturesInBlocks,
    resolveCityCenter,
} from './index';
import { exportPackage, validatePackage, validateProject } from '../../package';
import { SUPPORTED_LANGUAGES } from '../../i18n/languages';
import { buildLayerPreviewSvg } from '../../render/layer-minimap';
import { generateTileSvg } from '../../render/svg';

const FORBIDDEN_ROUTE_CODE =
    /\d|\b(?:G|S|X|Y|I-|US-|SR-|CR-|SH-|M-|A-|B-|Route|Hwy)\b|国道|國道|省道|県道|縣道|都道|府道|국도|지방도/i;

const twoByTwo = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: 1, y: 1 },
];

function areaSum(project: Project, kind: string): number {
    return project.features
        .filter(f => f.kind === kind && f.geometry.type === 'polygon')
        .reduce((sum, f) => sum + (f.geometry.type === 'polygon' ? polygonArea(f.geometry.polygons) : 0), 0);
}

function buildingFootprintCount(project: Project): number {
    return project.features
        .filter(f => f.kind === 'building' && f.geometry.type === 'polygon')
        .reduce((sum, f) => sum + (f.geometry.type === 'polygon' ? f.geometry.polygons.length : 0), 0);
}

function orthogonalRoadBalancePct(project: Project): number {
    const bins = new Float64Array(180);
    let total = 0;
    for (const f of project.features) {
        if (!f.kind.startsWith('road-') || f.geometry.type !== 'bezier') continue;
        const a = f.geometry.anchors;
        for (let i = 1; i < a.length; i++) {
            const dx = a[i].x - a[i - 1].x;
            const dy = a[i].y - a[i - 1].y;
            const len = Math.hypot(dx, dy);
            if (len < 1) continue;
            const deg = ((Math.round((Math.atan2(dy, dx) * 180) / Math.PI) % 180) + 180) % 180;
            bins[deg] += len;
            total += len;
        }
    }
    if (total === 0) return 0;
    let maxW = 0;
    for (let start = 0; start < 180; start++) {
        let w = 0;
        for (let k = 0; k < 90; k++) w += bins[(start + k) % 180];
        if (w > maxW) maxW = w;
    }
    return ((total - maxW) / total) * 100;
}

describe('five-language world-gen name pools (10,000 names each, zero highway numbers)', () => {
    it.each(SUPPORTED_LANGUAGES)('%s has 10,000 unique non-empty names and zero road route numbers', async lang => {
        const pool = await loadNamePool(lang);
        const placeNames = [
            ...pool.urban,
            ...pool.mountain,
            ...pool.island,
            ...pool.fjord,
            ...pool.water,
            ...pool.park,
        ];
        const roadNames = [...pool.expressway, ...pool.arterial, ...pool.collector];
        expect(placeNames).toHaveLength(5000);
        expect(roadNames).toHaveLength(5000);

        const all = [...placeNames, ...roadNames];
        expect(new Set(all).size).toBe(10000);
        for (const name of all) {
            expect(name.trim().length).toBeGreaterThan(0);
        }
        for (const road of roadNames) {
            expect(FORBIDDEN_ROUTE_CODE.test(road), `Forbidden route code in "${road}" (${lang})`).toBe(false);
        }
    });
});

describe('procedural world generator', () => {
    it('is deterministic for the same seed and diverges for different seeds', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const project = createProject('Determinism');
        const a = generateBlocksFeatures({
            seed: 'SEED-ALPHA',
            style: 'plain',
            includeRoads: true,
            includeBuildings: true,
            blocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool,
        });
        const b = generateBlocksFeatures({
            seed: 'SEED-ALPHA',
            style: 'plain',
            includeRoads: true,
            includeBuildings: true,
            blocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool,
        });
        const c = generateBlocksFeatures({
            seed: 'SEED-BETA',
            style: 'plain',
            includeRoads: true,
            includeBuildings: true,
            blocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool,
        });

        expect(a).toEqual(b);
        expect(a).not.toEqual(c);
        expect(a.length).toBeGreaterThan(0);
    });

    it('respects includeRoads and includeBuildings toggles for every style', async () => {
        const namePool = await loadNamePool('en');
        for (const style of WORLD_GEN_STYLES) {
            const project = createProject(`Test ${style}`);
            const terrainOnly = generateBlocksFeatures({
                seed: 'TOGGLE-1',
                style,
                includeRoads: false,
                includeBuildings: false,
                blocks: [{ x: 0, y: 0 }],
                layers: project.layers,
                namePool,
            });
            expect(terrainOnly.some(f => (LINE_KINDS as readonly string[]).includes(f.kind))).toBe(false);
            expect(terrainOnly.some(f => f.kind === 'building')).toBe(false);
            expect(terrainOnly.length).toBeGreaterThan(0);

            const withRoads = generateBlocksFeatures({
                seed: 'TOGGLE-1',
                style,
                includeRoads: true,
                includeBuildings: false,
                blocks: [{ x: 0, y: 0 }],
                layers: project.layers,
                namePool,
            });
            const roads = withRoads.filter(f => (LINE_KINDS as readonly string[]).includes(f.kind));
            expect(roads.length, `${style} should generate roads`).toBeGreaterThan(0);
            expect(withRoads.some(f => f.kind === 'building')).toBe(false);

            const namedRoads = roads.filter(f => f.name.trim().length > 0);
            expect(namedRoads.length, `${style} should name major roads`).toBeGreaterThan(0);
            for (const r of namedRoads) {
                expect(FORBIDDEN_ROUTE_CODE.test(r.name)).toBe(false);
            }

            const withAll = generateBlocksFeatures({
                seed: 'TOGGLE-1',
                style,
                includeRoads: true,
                includeBuildings: true,
                blocks: [{ x: 0, y: 0 }],
                layers: project.layers,
                namePool,
            });
            const buildings = withAll.filter(f => f.kind === 'building');
            expect(buildings.length, `${style} should generate buildings`).toBeGreaterThan(0);
            for (const bld of buildings) {
                expect(['low', 'medium', 'high']).toContain(bld.populationDensity);
            }
        }
    }, 25000);

    it('produces distinct biome and water signatures across the 6 terrain styles', async () => {
        const namePool = await loadNamePool('en');
        const make = (style: (typeof WORLD_GEN_STYLES)[number]) => {
            const project = createProject(style);
            project.tiles = twoByTwo.flatMap(blockTiles);
            project.features = generateBlocksFeatures({
                seed: 'BIOME-CHECK',
                style,
                includeRoads: false,
                includeBuildings: false,
                blocks: twoByTwo,
                layers: project.layers,
                namePool,
            });
            return project;
        };

        const plain = make('plain');
        const mountain = make('mountain');
        const coastal = make('coastal');
        const island = make('island');
        const fjord = make('fjord');

        const plainWater = areaSum(plain, 'area-water');
        const coastalWater = areaSum(coastal, 'area-water');
        const islandWater = areaSum(island, 'area-water');
        const fjordWater = areaSum(fjord, 'area-water');
        const totalArea = twoByTwo.length * 768 * 768;
        expect(coastalWater).toBeGreaterThan(plainWater * 1.5);
        expect(coastalWater).toBeLessThan(totalArea * 0.8);
        expect(islandWater).toBeGreaterThan(plainWater * 2);
        expect(fjordWater).toBeGreaterThan(plainWater * 1.5);
        expect(areaSum(mountain, 'area-forest')).toBeGreaterThan(areaSum(plain, 'area-forest'));
        expect(areaSum(plain, 'area-farmland')).toBeGreaterThan(areaSum(mountain, 'area-farmland'));
    });

    it('supports manual continuation on newly expanded blank blocks without touching existing ones', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const project = createProject('Continue Test');
        const initialFeatures = generateBlocksFeatures({
            seed: 'CONT-42',
            style: 'hills',
            includeRoads: true,
            includeBuildings: true,
            blocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool,
        });
        project.features = initialFeatures;
        expect(detectBlankBlocks(project)).toEqual([]);

        // Simulate user expanding world with block {1, 0}.
        project.tiles.push(...blockTiles({ x: 1, y: 0 }));
        const blanks = detectBlankBlocks(project);
        expect(blanks).toEqual([{ x: 1, y: 0 }]);

        const existingIds = new Set(project.features.map(f => f.id));
        const existingNames = new Set(
            project.features.map(f => (f.geometry.type === 'text' ? f.geometry.text : f.name)).filter(Boolean)
        );
        const continuation = generateBlocksFeatures({
            seed: 'CONT-42',
            style: 'hills',
            includeRoads: true,
            includeBuildings: true,
            blocks: blanks,
            existingIds,
            existingNames,
            layers: project.layers,
            namePool,
        });
        expect(continuation.length).toBeGreaterThan(0);

        const combined = [...project.features, ...continuation];
        expect(new Set(combined.map(f => f.id)).size).toBe(combined.length);
        // Existing features remain untouched.
        expect(combined.slice(0, initialFeatures.length)).toEqual(initialFeatures);

        // Removing features in {1, 0} leaves {0, 0} intact.
        const remaining = removeFeaturesInBlocks(
            combined,
            [{ x: 1, y: 0 }],
            [
                { x: 0, y: 0 },
                { x: 1, y: 0 },
            ]
        );
        expect(remaining.length).toBe(initialFeatures.length);
    });

    it('scales urban area, road network length, and building count monotonically across population densities', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const stats = WORLD_GEN_DENSITIES.map(density => {
            const project = createProject(`Density ${density}`);
            project.tiles = twoByTwo.flatMap(blockTiles);
            project.features = generateBlocksFeatures({
                seed: 'DENSITY-MONO',
                style: 'plain',
                populationDensity: density,
                includeRoads: true,
                includeBuildings: true,
                blocks: twoByTwo,
                layers: project.layers,
                namePool,
            });
            const urbanArea = areaSum(project, 'landuse-residential') + areaSum(project, 'landuse-commercial');
            const roadLength = project.features
                .filter(f => (LINE_KINDS as readonly string[]).includes(f.kind) && f.geometry.type === 'bezier')
                .reduce((sum, f) => {
                    if (f.geometry.type !== 'bezier') return sum;
                    const anchors = f.geometry.anchors;
                    return (
                        sum +
                        anchors.slice(1).reduce((s, a, i) => s + Math.hypot(a.x - anchors[i].x, a.y - anchors[i].y), 0)
                    );
                }, 0);
            const buildings = project.features.filter(f => f.kind === 'building');
            for (const bld of buildings) {
                expect(['low', 'medium', 'high']).toContain(bld.populationDensity);
            }
            return { density, urbanArea, roadLength, buildingCount: buildingFootprintCount(project), project };
        });

        for (let i = 1; i < stats.length; i++) {
            expect(stats[i].urbanArea, `${stats[i].density} urbanArea > ${stats[i - 1].density}`).toBeGreaterThan(
                stats[i - 1].urbanArea
            );
            expect(stats[i].roadLength, `${stats[i].density} roadLength > ${stats[i - 1].density}`).toBeGreaterThan(
                stats[i - 1].roadLength
            );
            expect(stats[i].buildingCount, `${stats[i].density} buildings > ${stats[i - 1].density}`).toBeGreaterThan(
                stats[i - 1].buildingCount
            );
        }
        // Extreme density fills the majority of a habitable 2x2 plain city while
        // keeping feature count compact and LayerMinimap / tile rendering snappy.
        const extreme = stats[3].project;
        const totalArea = 1536 * 1536;
        expect(stats[3].urbanArea / totalArea).toBeGreaterThan(0.45);
        expect(stats[3].buildingCount).toBeGreaterThanOrEqual(1200);
        expect(extreme.features.length).toBeLessThan(1200);

        const miniStart = performance.now();
        for (const layer of extreme.layers) buildLayerPreviewSvg(extreme, layer.id);
        expect(performance.now() - miniStart).toBeLessThan(250);

        const svgStart = performance.now();
        for (const tile of extreme.tiles) generateTileSvg(extreme, tile, { styled: true });
        expect(performance.now() - svgStart).toBeLessThan(3000);

        expect(resolveCityCenter('DENSITY-MONO', 'plain', twoByTwo, 'extreme')).toBeTruthy();
    }, 15000);

    it('scales urban area monotonically across metropolitan core sizes at fixed medium density', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const stats = WORLD_GEN_CORE_SIZES.map(coreSize => {
            const project = createProject(`CoreSize ${coreSize}`);
            project.tiles = twoByTwo.flatMap(blockTiles);
            project.features = generateBlocksFeatures({
                seed: 'CORE-SIZE-MONO',
                style: 'plain',
                populationDensity: 'medium',
                coreSize,
                includeRoads: true,
                includeBuildings: false,
                blocks: twoByTwo,
                layers: project.layers,
                namePool,
            });
            const urbanArea = areaSum(project, 'landuse-residential') + areaSum(project, 'landuse-commercial');
            return { coreSize, urbanArea };
        });

        for (let i = 1; i < stats.length; i++) {
            expect(stats[i].urbanArea, `${stats[i].coreSize} urbanArea > ${stats[i - 1].coreSize}`).toBeGreaterThan(
                stats[i - 1].urbanArea
            );
        }
    }, 15000);

    it.each(['plain', 'hills', 'island'] as const)(
        'produces balanced orthogonal road directions (no parallel-only stripes) for %s',
        async style => {
            const namePool = await loadNamePool('en');
            const project = createProject(`Balance ${style}`);
            project.tiles = twoByTwo.flatMap(blockTiles);
            project.features = generateBlocksFeatures({
                seed: 'ORTH-CHECK',
                style,
                populationDensity: 'high',
                includeRoads: true,
                includeBuildings: false,
                blocks: twoByTwo,
                layers: project.layers,
                namePool,
            });
            expect(orthogonalRoadBalancePct(project)).toBeGreaterThanOrEqual(28);
        }
    );

    it('uses road-collector as the dominant urban street class and forms non-circular radial city arms', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const lenOf = (project: Project, kinds: string[]) =>
            project.features
                .filter(f => kinds.includes(f.kind) && f.geometry.type === 'bezier')
                .reduce((sum, f) => {
                    if (f.geometry.type !== 'bezier') return sum;
                    const a = f.geometry.anchors;
                    return sum + a.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - a[i].x, p.y - a[i].y), 0);
                }, 0);

        for (const density of ['medium', 'high'] as const) {
            const project = createProject(`Hierarchy ${density}`);
            project.tiles = twoByTwo.flatMap(blockTiles);
            project.features = generateBlocksFeatures({
                seed: 'CITY-2026',
                style: 'plain',
                populationDensity: density,
                includeRoads: true,
                includeBuildings: false,
                blocks: twoByTwo,
                layers: project.layers,
                namePool,
            });
            const arterialLen = lenOf(project, ['road-arterial']);
            const collectorLen = lenOf(project, ['road-collector']);
            const totalLen = lenOf(project, [
                'road-motorway',
                'road-trunk',
                'road-arterial',
                'road-collector',
                'road-local',
            ]);
            expect(collectorLen).toBeGreaterThan(arterialLen);
            expect(arterialLen / totalLen).toBeLessThan(0.35);
        }

        const field = createTerrainField('CITY-2026', 'plain', {
            populationDensity: 'high',
            ownedBlocks: twoByTwo,
        });
        const radii: number[] = [];
        for (let i = 0; i < 36; i++) {
            const a = (i / 36) * Math.PI * 2;
            let maxR = 0;
            for (let r = 40; r <= 900; r += 16) {
                if (
                    field.sampleUrbanity(field.cityCenter.x + Math.cos(a) * r, field.cityCenter.y + Math.sin(a) * r, [
                        field.coreHub,
                    ]) >= 0.2
                ) {
                    maxR = r;
                }
            }
            if (maxR > 0) radii.push(maxR);
        }
        expect(Math.max(...radii) / Math.min(...radii)).toBeGreaterThan(1.35);
    });

    it('aligns continued roads cleanly across shared block seams without dead-ends', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const project = createProject('Seam Alignment');
        project.tiles = blockTiles({ x: 0, y: 0 });
        const initial = generateBlocksFeatures({
            seed: 'SEAM-1',
            style: 'plain',
            populationDensity: 'high',
            includeRoads: true,
            includeBuildings: false,
            blocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool,
        });
        project.features = initial;
        project.tiles.push(...blockTiles({ x: 1, y: 0 }));
        const blanks = detectBlankBlocks(project);
        expect(blanks).toEqual([{ x: 1, y: 0 }]);

        const continued = generateBlocksFeatures({
            seed: 'SEAM-1',
            style: 'plain',
            populationDensity: 'high',
            includeRoads: true,
            includeBuildings: false,
            blocks: blanks,
            ownedBlocks: [
                { x: 0, y: 0 },
                { x: 1, y: 0 },
            ],
            existingFeatures: initial,
            layers: project.layers,
            namePool,
        });
        const seamX = blockBounds({ x: 0, y: 0 }).maxX;
        const seamTips = (features: typeof initial) => {
            const out: { x: number; y: number }[] = [];
            for (const f of features) {
                if (!f.kind.startsWith('road-') || f.kind === 'road-path' || f.geometry.type !== 'bezier') continue;
                const a = f.geometry.anchors;
                for (const tip of [a[0], a[a.length - 1]]) {
                    if (Math.abs(tip.x - seamX) <= 3) out.push(tip);
                }
            }
            return out;
        };
        const left = seamTips(initial);
        const right = seamTips(continued);
        expect(left.length).toBeGreaterThan(0);
        const matched = left.filter(l => right.some(r => Math.hypot(r.x - l.x, r.y - l.y) <= 4)).length;
        expect(matched / left.length).toBeGreaterThanOrEqual(0.8);
    });

    it.each(['island', 'fjord', 'coastal', 'plain'] as const)(
        'keeps all generated road endpoints out of the sea for %s',
        async style => {
            const namePool = await loadNamePool('zh-Hans');
            const project = createProject(`Coast ${style}`);
            project.tiles = twoByTwo.flatMap(blockTiles);
            const seed = `COAST-${style}`;
            const field = createTerrainField(seed, style, {
                populationDensity: 'high',
                ownedBlocks: twoByTwo,
            });
            const features = generateBlocksFeatures({
                seed,
                style,
                populationDensity: 'high',
                includeRoads: true,
                includeBuildings: false,
                blocks: twoByTwo,
                layers: project.layers,
                namePool,
            });
            const wetTips: { kind: string; x: number; y: number; elev: number }[] = [];
            let roadCount = 0;
            for (const f of features) {
                if (!f.kind.startsWith('road-') || f.geometry.type !== 'bezier' || f.geometry.anchors.length < 2) {
                    continue;
                }
                roadCount++;
                const a = f.geometry.anchors;
                for (const tip of [a[0], a[a.length - 1]]) {
                    const elev = field.sampleElevation(tip.x, tip.y);
                    if (elev < 0.01) wetTips.push({ kind: f.kind, x: tip.x, y: tip.y, elev });
                }
            }
            expect(roadCount).toBeGreaterThan(0);
            expect(wetTips).toEqual([]);
        }
    );

    it('trims short protruding road-end stubs past intersections while preserving longer dead-end roads', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const project = createProject('Stub Trim');
        project.tiles = twoByTwo.flatMap(blockTiles);
        const features = generateBlocksFeatures({
            seed: 'CITY-2026',
            style: 'plain',
            populationDensity: 'high',
            includeRoads: true,
            includeBuildings: false,
            blocks: twoByTwo,
            layers: project.layers,
            namePool,
        });
        const roads = features
            .filter(f => f.kind.startsWith('road-') && f.geometry.type === 'bezier')
            .map(f => (f.geometry.type === 'bezier' ? f.geometry.anchors.map(a => ({ x: a.x, y: a.y })) : []));

        const outerMinX = blockBounds({ x: 0, y: 0 }).minX;
        const outerMaxX = blockBounds({ x: 1, y: 0 }).maxX;
        const outerMinY = blockBounds({ x: 0, y: 0 }).minY;
        const outerMaxY = blockBounds({ x: 0, y: 1 }).maxY;
        const onOuter = (p: { x: number; y: number }) =>
            Math.abs(p.x - outerMinX) <= 2 ||
            Math.abs(p.x - outerMaxX) <= 2 ||
            Math.abs(p.y - outerMinY) <= 2 ||
            Math.abs(p.y - outerMaxY) <= 2;

        const segInter = (
            ax: number,
            ay: number,
            bx: number,
            by: number,
            cx: number,
            cy: number,
            dx: number,
            dy: number
        ): number | null => {
            const rx = bx - ax;
            const ry = by - ay;
            const sx = dx - cx;
            const sy = dy - cy;
            const denom = rx * sy - ry * sx;
            if (Math.abs(denom) <= 1e-8) return null;
            const qpx = cx - ax;
            const qpy = cy - ay;
            const t = (qpx * sy - qpy * sx) / denom;
            const u = (qpx * ry - qpy * rx) / denom;
            const eps = 1e-6;
            return t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps ? Math.max(0, Math.min(1, t)) : null;
        };

        let shortStubs = 0;
        let longDeadEnds = 0;
        for (let i = 0; i < roads.length; i++) {
            const r = roads[i];
            if (r.length < 2) continue;
            if (Math.hypot(r[0].x - r[r.length - 1].x, r[0].y - r[r.length - 1].y) < 2) continue;
            const cum = [0];
            for (let k = 1; k < r.length; k++) {
                cum.push(cum[k - 1] + Math.hypot(r[k].x - r[k - 1].x, r[k].y - r[k - 1].y));
            }
            const total = cum[cum.length - 1];
            let minD = Infinity;
            let maxD = -Infinity;
            for (let j = 0; j < roads.length; j++) {
                if (i === j) continue;
                const q = roads[j];
                for (let a = 0; a < r.length - 1; a++) {
                    const segLen = cum[a + 1] - cum[a];
                    for (let b = 0; b < q.length - 1; b++) {
                        const t = segInter(
                            r[a].x,
                            r[a].y,
                            r[a + 1].x,
                            r[a + 1].y,
                            q[b].x,
                            q[b].y,
                            q[b + 1].x,
                            q[b + 1].y
                        );
                        if (t !== null) {
                            const d = cum[a] + t * segLen;
                            if (d < minD) minD = d;
                            if (d > maxD) maxD = d;
                        }
                    }
                }
            }
            if (!onOuter(r[0]) && Number.isFinite(minD)) {
                if (minD > 1 && minD < 12) shortStubs++;
                if (minD >= 22) longDeadEnds++;
            }
            const endStub = total - maxD;
            if (!onOuter(r[r.length - 1]) && Number.isFinite(maxD)) {
                if (endStub > 1 && endStub < 12) shortStubs++;
                if (endStub >= 22) longDeadEnds++;
            }
        }
        expect(shortStubs).toBe(0);
        expect(longDeadEnds).toBeGreaterThan(0);
    });

    it('prevents placed road labels from overlapping each other', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const project = createProject('Label Overlap');
        project.tiles = twoByTwo.flatMap(blockTiles);
        const features = generateBlocksFeatures({
            seed: 'CITY-2026',
            style: 'plain',
            populationDensity: 'high',
            includeRoads: true,
            includeBuildings: false,
            blocks: twoByTwo,
            layers: project.layers,
            namePool,
        });
        const wideChar =
            /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u;
        const boxOf = (text: string, x: number, y: number, rotation: number) => {
            const font = 4;
            const pad = 2;
            const w = Array.from(text).reduce((s, ch) => s + (wideChar.test(ch) ? font : font * 0.65), 0);
            const hw = Math.max(font * 0.65, w) / 2 + pad;
            const hh = font * 0.6 + pad;
            const rad = (rotation * Math.PI) / 180;
            const ex = Math.abs(Math.cos(rad)) * hw + Math.abs(Math.sin(rad)) * hh;
            const ey = Math.abs(Math.sin(rad)) * hw + Math.abs(Math.cos(rad)) * hh;
            return { minX: x - ex, minY: y - ey, maxX: x + ex, maxY: y + ey };
        };
        const roadLabelBoxes = features
            .filter(f => f.kind.startsWith('road-') && f.name.trim() && f.labels && f.labels.length > 0)
            .flatMap(f => f.labels!.map(l => boxOf(f.name, l.position.x, l.position.y, l.rotation)));

        expect(roadLabelBoxes.length).toBeGreaterThan(0);
        let overlaps = 0;
        for (let i = 0; i < roadLabelBoxes.length; i++) {
            const a = roadLabelBoxes[i];
            for (let j = i + 1; j < roadLabelBoxes.length; j++) {
                const b = roadLabelBoxes[j];
                if (a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY) overlaps++;
            }
        }
        expect(overlaps).toBe(0);
    });

    it('distributes roads across all sizable island tiles in island mode', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const seed = 'ISLAND-DIAG';
        const project = createProject('Island Uniformity');
        project.tiles = twoByTwo.flatMap(blockTiles);
        const field = createTerrainField(seed, 'island', {
            populationDensity: 'medium',
            ownedBlocks: twoByTwo,
        });
        const features = generateBlocksFeatures({
            seed,
            style: 'island',
            populationDensity: 'medium',
            includeRoads: true,
            includeBuildings: false,
            blocks: twoByTwo,
            layers: project.layers,
            namePool,
        });
        const roads = features.filter(f => f.kind.startsWith('road-') && f.geometry.type === 'bezier');
        const b0 = blockBounds({ x: 0, y: 0 });
        let landTiles = 0;
        let coveredLandTiles = 0;
        const bareLargeTiles: string[] = [];
        for (let ty = 0; ty < 6; ty++) {
            for (let tx = 0; tx < 6; tx++) {
                const x0 = b0.minX + tx * 256;
                const y0 = b0.minY + ty * 256;
                let landPts = 0;
                for (let py = y0 + 16; py < y0 + 256; py += 32) {
                    for (let px = x0 + 16; px < x0 + 256; px += 32) {
                        if (field.sampleElevation(px, py) >= 0.015) landPts++;
                    }
                }
                if (landPts < 24) continue;
                let roadLen = 0;
                for (const f of roads) {
                    if (f.geometry.type !== 'bezier') continue;
                    const a = f.geometry.anchors;
                    for (let i = 1; i < a.length; i++) {
                        const mx = (a[i - 1].x + a[i].x) / 2;
                        const my = (a[i - 1].y + a[i].y) / 2;
                        if (mx >= x0 && mx < x0 + 256 && my >= y0 && my < y0 + 256) {
                            roadLen += Math.hypot(a[i].x - a[i - 1].x, a[i].y - a[i - 1].y);
                        }
                    }
                }
                landTiles++;
                if (roadLen > 0) coveredLandTiles++;
                else if (landPts >= 32) bareLargeTiles.push(`${tx},${ty}(${landPts})`);
            }
        }
        expect(landTiles).toBeGreaterThan(0);
        expect(bareLargeTiles).toEqual([]);
        expect(coveredLandTiles / landTiles).toBeGreaterThanOrEqual(0.85);
    });

    it('seamlessly continues across different terrain styles without hard cliffs or broken roads/rivers', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const seed = 'CROSS-STYLE-1';
        const plainField = createTerrainField(seed, 'plain', {
            populationDensity: 'high',
            ownedBlocks: [{ x: 0, y: 0 }],
        });
        const project = createProject('Cross Style');
        project.tiles = blockTiles({ x: 0, y: 0 });
        const initial = generateBlocksFeatures({
            seed,
            style: 'plain',
            populationDensity: 'high',
            cityCenter: plainField.cityCenter,
            includeRoads: true,
            includeBuildings: false,
            blocks: [{ x: 0, y: 0 }],
            ownedBlocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool,
        });
        project.features = initial;
        project.tiles.push(...blockTiles({ x: 1, y: 0 }));

        const owned = [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
        ];
        const seamX = blockBounds({ x: 0, y: 0 }).maxX;
        const seamY0 = blockBounds({ x: 0, y: 0 }).minY;

        for (const nextStyle of ['coastal', 'mountain'] as const) {
            const blendedField = createTerrainField(seed, nextStyle, {
                populationDensity: 'high',
                cityCenter: plainField.cityCenter,
                ownedBlocks: owned,
                targetBlocks: [{ x: 1, y: 0 }],
                blockStyles: { '0,0': 'plain' },
            });
            const pureNextField = createTerrainField(seed, nextStyle, {
                populationDensity: 'high',
                cityCenter: plainField.cityCenter,
                ownedBlocks: owned,
            });
            // Shared seam matches original plain elevation identically.
            for (let dy = 48; dy < 768; dy += 96) {
                expect(blendedField.sampleElevation(seamX, seamY0 + dy)).toBeCloseTo(
                    plainField.sampleElevation(seamX, seamY0 + dy),
                    4
                );
            }
            // Deep inside the expanded block transitions cleanly to the new style.
            let matchesPure = 0;
            let samples = 0;
            for (let dy = 48; dy < 768; dy += 96) {
                samples++;
                if (
                    Math.abs(
                        blendedField.sampleElevation(seamX + 260, seamY0 + dy) -
                            pureNextField.sampleElevation(seamX + 260, seamY0 + dy)
                    ) < 1e-4
                ) {
                    matchesPure++;
                }
            }
            expect(matchesPure).toBe(samples);

            const continued = generateBlocksFeatures({
                seed,
                style: nextStyle,
                populationDensity: 'high',
                cityCenter: plainField.cityCenter,
                includeRoads: true,
                includeBuildings: false,
                blocks: [{ x: 1, y: 0 }],
                ownedBlocks: owned,
                blockStyles: { '0,0': 'plain' },
                existingIds: new Set(initial.map(f => f.id)),
                existingFeatures: initial,
                layers: project.layers,
                namePool,
            });

            // Roads across the shared seam align cleanly.
            const seamTips = (features: typeof initial) => {
                const out: { x: number; y: number }[] = [];
                for (const f of features) {
                    if (!f.kind.startsWith('road-') || f.kind === 'road-path' || f.geometry.type !== 'bezier') continue;
                    const a = f.geometry.anchors;
                    for (const tip of [a[0], a[a.length - 1]]) {
                        if (Math.abs(tip.x - seamX) <= 3) out.push(tip);
                    }
                }
                return out;
            };
            const leftRoads = seamTips(initial);
            const rightRoads = seamTips(continued);
            expect(leftRoads.length).toBeGreaterThan(0);
            const matchedRoads = leftRoads.filter(l =>
                rightRoads.some(r => Math.hypot(r.x - l.x, r.y - l.y) <= 4)
            ).length;
            expect(matchedRoads / leftRoads.length).toBeGreaterThanOrEqual(0.8);

            // Any river touching the shared seam continues into the new block with matching width.
            for (const f of initial) {
                if (
                    f.kind !== 'area-water' ||
                    f.geometry.type !== 'bezier' ||
                    typeof f.riverWidth !== 'number' ||
                    f.geometry.anchors.length < 2
                ) {
                    continue;
                }
                const a = f.geometry.anchors;
                for (const tip of [a[0], a[a.length - 1]]) {
                    if (Math.abs(tip.x - seamX) > 14) continue;
                    const hasMatch = continued.some(cf => {
                        if (
                            cf.kind !== 'area-water' ||
                            cf.geometry.type !== 'bezier' ||
                            typeof cf.riverWidth !== 'number' ||
                            Math.abs(cf.riverWidth - f.riverWidth!) > 0.05
                        ) {
                            return false;
                        }
                        const ca = cf.geometry.anchors;
                        return [ca[0], ca[ca.length - 1]].some(ct => Math.hypot(ct.x - tip.x, ct.y - tip.y) <= 4);
                    });
                    expect(hasMatch).toBe(true);
                }
            }

            expect(() => validateProject({ ...project, features: [...initial, ...continued] })).not.toThrow();
        }
    });

    it('clips straddling terrain cleanly on partial regeneration and matches neighbor water even without blockStyles', async () => {
        const namePool = await loadNamePool('zh-Hans');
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
        const hasKindAt = (features: ReturnType<typeof generateBlocksFeatures>, kind: string, x: number, y: number) =>
            features.some(
                f =>
                    f.kind === kind &&
                    f.geometry.type === 'polygon' &&
                    f.geometry.polygons.some(p => inRing(x, y, p[0]) && !p.slice(1).some(h => inRing(x, y, h)))
            );

        // 1. Partial multi-block regeneration with style switch (reproducing straddling ocean/terrain polygons).
        const bottomRow = [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
        ];
        const topRow = [
            { x: 0, y: -1 },
            { x: 1, y: -1 },
        ];
        const allFour = [...bottomRow, ...topRow];
        const project = createProject('Partial Regen');
        project.tiles = allFour.flatMap(blockTiles);
        const initial = generateBlocksFeatures({
            seed: 'PARTIAL-SEAM-1',
            style: 'coastal',
            populationDensity: 'medium',
            includeRoads: true,
            includeBuildings: false,
            blocks: allFour,
            ownedBlocks: allFour,
            layers: project.layers,
            namePool,
        });
        const seamY = blockBounds({ x: 0, y: 0 }).minY;
        const xMin = blockBounds({ x: 0, y: 0 }).minX;
        const xMax = blockBounds({ x: 1, y: 0 }).maxX;

        const kept = removeFeaturesInBlocks(initial, topRow, allFour);
        for (let x = xMin + 24; x < xMax; x += 32) {
            // Untouched bottom row preserves 100% of its water/land state!
            expect(hasKindAt(kept, 'area-water', x, seamY + 4)).toBe(hasKindAt(initial, 'area-water', x, seamY + 4));
            // Regenerated top row has ZERO leftover terrain polygons!
            expect(hasKindAt(kept, 'area-water', x, seamY - 24)).toBe(false);
            expect(hasKindAt(kept, 'area-grass', x, seamY - 24)).toBe(false);
            expect(hasKindAt(kept, 'area-farmland', x, seamY - 24)).toBe(false);
        }

        const regen = generateBlocksFeatures({
            seed: 'PARTIAL-SEAM-1',
            style: 'fjord',
            populationDensity: 'medium',
            includeRoads: true,
            includeBuildings: false,
            blocks: topRow,
            ownedBlocks: allFour,
            blockStyles: { '0,0': 'coastal', '1,0': 'coastal' },
            existingIds: new Set(kept.map(f => f.id)),
            existingFeatures: kept,
            layers: project.layers,
            namePool,
        });
        const combined1 = [...kept, ...regen];
        const partialMismatches: number[] = [];
        for (let x = xMin + 24; x < xMax; x += 32) {
            if (hasKindAt(kept, 'area-water', x, seamY + 4) !== hasKindAt(regen, 'area-water', x, seamY - 4)) {
                partialMismatches.push(x);
            }
        }
        expect(partialMismatches).toEqual([]);
        expect(() => validateProject({ ...project, features: combined1 })).not.toThrow();

        // 2. Cross-seed / missing-blockStyles water continuity via actual geometry anchoring.
        const project2 = createProject('No BlockStyles');
        const twoBlocks = [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
        ];
        project2.tiles = twoBlocks.flatMap(blockTiles);
        const left = generateBlocksFeatures({
            seed: 'SEED-A',
            style: 'coastal',
            populationDensity: 'medium',
            includeRoads: true,
            includeBuildings: false,
            blocks: [{ x: 0, y: 0 }],
            ownedBlocks: [{ x: 0, y: 0 }],
            layers: project2.layers,
            namePool,
        });
        const right = generateBlocksFeatures({
            seed: 'SEED-B',
            style: 'fjord',
            populationDensity: 'medium',
            includeRoads: true,
            includeBuildings: false,
            blocks: [{ x: 1, y: 0 }],
            ownedBlocks: twoBlocks,
            existingIds: new Set(left.map(f => f.id)),
            existingFeatures: left,
            layers: project2.layers,
            namePool,
        });
        const seamX = blockBounds({ x: 0, y: 0 }).maxX;
        const yMin = blockBounds({ x: 0, y: 0 }).minY;
        const yMax = blockBounds({ x: 0, y: 0 }).maxY;
        const anchorMismatches: number[] = [];
        for (let y = yMin + 24; y < yMax; y += 32) {
            if (hasKindAt(left, 'area-water', seamX - 4, y) !== hasKindAt(right, 'area-water', seamX + 4, y)) {
                anchorMismatches.push(y);
            }
        }
        expect(anchorMismatches).toEqual([]);
    });

    it('prevents unmatched new roads and duplicate trunks along populated neighbor seams', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const leftBlocks = [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
        ];
        const rightBlocks = [
            { x: 2, y: 0 },
            { x: 2, y: 1 },
        ];
        const allBlocks = [...leftBlocks, { x: 1, y: 1 }, ...rightBlocks];
        const project = createProject('Bidirectional Seam');
        project.tiles = allBlocks.flatMap(blockTiles);

        const seed = 'BI-SEAM-1';
        const initial = generateBlocksFeatures({
            seed,
            style: 'coastal',
            populationDensity: 'high',
            includeRoads: true,
            includeBuildings: false,
            blocks: leftBlocks,
            ownedBlocks: leftBlocks,
            layers: project.layers,
            namePool,
        });
        const continued = generateBlocksFeatures({
            seed,
            style: 'fjord',
            populationDensity: 'high',
            includeRoads: true,
            includeBuildings: false,
            blocks: rightBlocks,
            ownedBlocks: allBlocks,
            blockStyles: { '0,0': 'coastal', '1,0': 'coastal' },
            existingIds: new Set(initial.map(f => f.id)),
            existingFeatures: initial,
            layers: project.layers,
            namePool,
        });

        const seamX = blockBounds({ x: 1, y: 0 }).maxX;
        const yMin = blockBounds({ x: 1, y: 0 }).minY;
        const yMax = blockBounds({ x: 1, y: 0 }).maxY;
        const tipsOnSeam = (fs: typeof initial) =>
            fs
                .filter(f => f.kind.startsWith('road-') && f.kind !== 'road-path' && f.geometry.type === 'bezier')
                .flatMap(f => {
                    if (f.geometry.type !== 'bezier') return [];
                    const a = f.geometry.anchors;
                    return [a[0], a[a.length - 1]].filter(
                        t => Math.abs(t.x - seamX) <= 3 && t.y >= yMin - 2 && t.y <= yMax + 2
                    );
                });

        const oldTips = tipsOnSeam(initial);
        const newTips = tipsOnSeam(continued);
        if (oldTips.length > 0) {
            const matchedOld = oldTips.filter(o => newTips.some(n => Math.hypot(n.x - o.x, n.y - o.y) <= 5)).length;
            expect(matchedOld / oldTips.length).toBeGreaterThanOrEqual(0.8);
        }
        const unmatchedNew = newTips.filter(n => !oldTips.some(o => Math.hypot(o.x - n.x, o.y - n.y) <= 6));
        expect(unmatchedNew).toEqual([]);

        // Verify zero duplicate overlapping trunk/motorway pairs with identical endpoints.
        const trunks = continued.filter(
            f => (f.kind === 'road-motorway' || f.kind === 'road-trunk') && f.geometry.type === 'bezier'
        );
        let duplicateTrunks = 0;
        for (let i = 0; i < trunks.length; i++) {
            const gi = trunks[i].geometry;
            if (gi.type !== 'bezier') continue;
            const a0 = gi.anchors[0];
            const a1 = gi.anchors[gi.anchors.length - 1];
            for (let j = i + 1; j < trunks.length; j++) {
                const gj = trunks[j].geometry;
                if (gj.type !== 'bezier') continue;
                const b0 = gj.anchors[0];
                const b1 = gj.anchors[gj.anchors.length - 1];
                const fwd = Math.hypot(a0.x - b0.x, a0.y - b0.y) <= 6 && Math.hypot(a1.x - b1.x, a1.y - b1.y) <= 6;
                const rev = Math.hypot(a0.x - b1.x, a0.y - b1.y) <= 6 && Math.hypot(a1.x - b0.x, a1.y - b0.y) <= 6;
                if (fwd || rev) duplicateTrunks++;
            }
        }
        expect(duplicateTrunks).toBe(0);
    });

    it('handles multiple seeds and styles at high/extreme density without polygon-clipping errors', async () => {
        const namePool = await loadNamePool('zh-Hans');
        const cases = [
            { seed: 'SWEEP-1', style: 'plain', density: 'high' },
            { seed: 'SWEEP-2', style: 'plain', density: 'extreme' },
            { seed: 'SWEEP-3', style: 'island', density: 'high' },
            { seed: 'SWEEP-4', style: 'fjord', density: 'high' },
            { seed: 'SWEEP-5', style: 'hills', density: 'extreme' },
            { seed: 'SWEEP-6', style: 'mountain', density: 'high' },
            { seed: 'SWEEP-7', style: 'coastal', density: 'high' },
        ] as const;
        for (const { seed, style, density } of cases) {
            const project = createProject(seed);
            project.tiles = twoByTwo.flatMap(blockTiles);
            expect(() =>
                generateBlocksFeatures({
                    seed,
                    style,
                    populationDensity: density,
                    includeRoads: true,
                    includeBuildings: false,
                    blocks: twoByTwo,
                    layers: project.layers,
                    namePool,
                })
            ).not.toThrow();
        }
    }, 30000);

    it.each(WORLD_GEN_STYLES)(
        'passes validateProject and full RMP export/validatePackage for %s (2x2 with roads + buildings)',
        async style => {
            const namePool = await loadNamePool('zh-Hans');
            const project = createProject(`Export ${style}`);
            project.tiles = twoByTwo.flatMap(blockTiles);
            project.features = generateBlocksFeatures({
                seed: `EXP-${style}`,
                style,
                includeRoads: true,
                includeBuildings: true,
                blocks: twoByTwo,
                layers: project.layers,
                namePool,
            });
            expect(() => validateProject(project)).not.toThrow();
            const exported = await exportPackage(project);
            const report = await validatePackage(exported.blob);
            expect(report.errors).toEqual([]);
            expect(report.valid).toBe(true);
            expect(report.tileCount).toBe(36);
        }
    );

    it('clips bezier polygons safely without invalid curveHandles and preserves label visibility semantics', () => {
        const project = createProject('Clip Safety');
        const allBlocks = [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
        ];
        project.tiles = allBlocks.flatMap(blockTiles);
        const b0 = blockBounds({ x: 0, y: 0 });
        const b1 = blockBounds({ x: 1, y: 0 });
        const terrainLayer = project.layers.find(l => l.category === 'terrain')!.id;
        const roadLayer = project.layers.find(l => l.category === 'road')!.id;
        project.features = [
            {
                id: 'bezier-poly',
                name: 'Hidden Park',
                kind: 'area-park',
                layerId: terrainLayer,
                geometry: {
                    type: 'polygon',
                    curve: 'bezier',
                    polygons: [
                        [
                            [
                                [b0.minX + 100, b0.minY + 100],
                                [b1.maxX - 100, b0.minY + 100],
                                [b1.maxX - 100, b0.maxY - 100],
                                [b0.minX + 100, b0.maxY - 100],
                            ],
                        ],
                    ],
                    curveHandles: [
                        [
                            [
                                { in: { x: 0, y: 0 }, out: { x: 10, y: 0 } },
                                { in: { x: -10, y: 0 }, out: { x: 0, y: 10 } },
                                { in: { x: 0, y: -10 }, out: { x: -10, y: 0 } },
                                { in: { x: 10, y: 0 }, out: { x: 0, y: -10 } },
                            ],
                        ],
                    ],
                },
                labels: [],
            },
            {
                id: 'auto-label-road',
                name: 'Main Ave',
                kind: 'road-arterial',
                layerId: roadLayer,
                geometry: {
                    type: 'bezier',
                    anchors: [
                        {
                            id: 'a0',
                            x: b0.minX + 100,
                            y: b0.minY + 300,
                            in: { x: 0, y: 0 },
                            out: { x: 0, y: 0 },
                            mode: 'corner',
                        },
                        {
                            id: 'a1',
                            x: b1.maxX - 100,
                            y: b0.minY + 300,
                            in: { x: 0, y: 0 },
                            out: { x: 0, y: 0 },
                            mode: 'corner',
                        },
                    ],
                },
            },
        ];

        const kept = removeFeaturesInBlocks(project.features, [{ x: 1, y: 0 }], allBlocks);
        project.features = kept;
        expect(() => validateProject(project)).not.toThrow();

        const clippedPoly = kept.find(f => f.id === 'bezier-poly')!;
        expect(clippedPoly.geometry.type).toBe('polygon');
        if (clippedPoly.geometry.type === 'polygon') {
            expect(clippedPoly.geometry.curve).toBeUndefined();
            expect(clippedPoly.geometry.curveHandles).toBeUndefined();
        }
        // Explicitly hidden label (`labels: []`) stays hidden.
        expect(clippedPoly.labels).toEqual([]);

        const clippedRoad = kept.find(f => f.id === 'auto-label-road')!;
        // Auto-label (`labels: undefined`) stays undefined rather than becoming hidden `[]`.
        expect(clippedRoad.labels).toBeUndefined();
    });
});
