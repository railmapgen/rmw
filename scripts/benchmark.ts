import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { FeatureIndex } from '../src/core/geometry';
import {
    ORIGIN_TILE,
    WORLD_ORIGIN,
    categoryOf,
    createProject,
    type Feature,
    type FeatureKind,
    type Project,
} from '../src/core/model';
import { exportPackage, validatePackage } from '../src/package';
import { generateTileSvg } from '../src/render/svg';

/** Fixed geometry/IDs: 20×20 tiles, 25 features in each tile, no random geometry. */
export function benchmarkProject(): Project {
    const project = createProject('10,000-feature / 400-tile benchmark');
    project.mapId = '8ce1d8c4-97b2-4ce8-a84b-dcf6823c419a';
    project.projectId = 'a463bcf4-8b55-48d7-86f6-e6b1d81aaf10';
    project.tiles = [];
    project.features = [];
    const layer = (kind: FeatureKind) => project.layers.find(layer => layer.category === categoryOf(kind))!.id;
    for (let row = 0; row < 20; row++)
        for (let col = 0; col < 20; col++) {
            project.tiles.push({ x: ORIGIN_TILE.x + col, y: ORIGIN_TILE.y + row });
            const x = WORLD_ORIGIN.x + col * 256,
                y = WORLD_ORIGIN.y + row * 256;
            for (let i = 0; i < 25; i++) {
                const id = `benchmark-${row}-${col}-${i}`;
                let feature: Feature;
                if (i === 0)
                    feature = {
                        id,
                        name: 'Park',
                        kind: 'area-park',
                        layerId: layer('area-park'),
                        geometry: {
                            type: 'polygon',
                            polygons: [
                                [
                                    [
                                        [x + 12, y + 12],
                                        [x + 240, y + 12],
                                        [x + 240, y + 100],
                                        [x + 12, y + 100],
                                        [x + 12, y + 12],
                                    ],
                                ],
                            ],
                        },
                    };
                else if (i < 11) {
                    const sy = y + 15 + i * 20;
                    feature = {
                        id,
                        name: 'Road',
                        kind: i % 3 === 0 ? 'road-arterial' : 'road-local',
                        layerId: layer(i % 3 === 0 ? 'road-arterial' : 'road-local'),
                        geometry: {
                            type: 'bezier',
                            anchors: [
                                {
                                    id: `${id}-start`,
                                    x: x - 12,
                                    y: sy,
                                    in: { x: 0, y: 0 },
                                    out: { x: 80, y: -18 - i },
                                    mode: 'smooth',
                                },
                                {
                                    id: `${id}-end`,
                                    x: x + 270,
                                    y: sy + 5,
                                    in: { x: -80, y: 20 + i },
                                    out: { x: 0, y: 0 },
                                    mode: 'smooth',
                                },
                            ],
                        },
                    };
                } else if (i < 21) {
                    const bx = x + 20 + ((i - 11) % 5) * 42,
                        by = y + 115 + Math.floor((i - 11) / 5) * 48;
                    feature = {
                        id,
                        name: 'Building',
                        kind: 'building',
                        layerId: layer('building'),
                        geometry: {
                            type: 'polygon',
                            polygons: [
                                [
                                    [
                                        [bx, by],
                                        [bx + 28, by],
                                        [bx + 28, by + 30],
                                        [bx, by + 30],
                                        [bx, by],
                                    ],
                                ],
                            ],
                        },
                    };
                } else
                    feature = {
                        id,
                        name: 'Label',
                        kind: 'label-place-minor',
                        layerId: layer('label-place-minor'),
                        geometry: {
                            type: 'text',
                            position: { x: x + 40 + (i - 21) * 55, y: y + 230 },
                            text: `世界 ${row}/${col}`,
                            rotation: 0,
                        },
                    };
                project.features.push(feature);
            }
        }
    project.view = { x: WORLD_ORIGIN.x + 2560, y: WORLD_ORIGIN.y + 2560, scale: 0.25 };
    return project;
}

const project = benchmarkProject();
const start = performance.now();
const index = new FeatureIndex(project.features);
const indexBuildMs = performance.now() - start;
const order = new Map(project.features.map((feature, i) => [feature.id, i]));
let queryMs = 0,
    renderMs = 0,
    totalSvgBytes = 0,
    totalCandidates = 0,
    maxCandidates = 0;
const encoder = new TextEncoder();
for (const tile of project.tiles) {
    const x = tile.x * 256,
        y = tile.y * 256,
        queryStart = performance.now();
    const candidates = index
        .search({ minX: x, minY: y, maxX: x + 256, maxY: y + 256 })
        .sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    queryMs += performance.now() - queryStart;
    totalCandidates += candidates.length;
    maxCandidates = Math.max(maxCandidates, candidates.length);
    const renderStart = performance.now();
    const svg = generateTileSvg({ ...project, features: candidates }, tile);
    renderMs += performance.now() - renderStart;
    totalSvgBytes += encoder.encode(svg).length;
}
const exportStart = performance.now();
const exported = await exportPackage(project);
const exportMs = performance.now() - exportStart;
const validationStart = performance.now();
const validation = await validatePackage(exported.blob);
const validationMs = performance.now() - validationStart;
if (!validation.valid) throw new Error(validation.errors.join('\n'));
const ms = (value: number) => Number(value.toFixed(2));
const report = {
    recordedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    featureCount: project.features.length,
    tileCount: project.tiles.length,
    indexBuildMs: ms(indexBuildMs),
    allTileQueriesMs: ms(queryMs),
    allTileSvgGenerationMs: ms(renderMs),
    averageCandidates: Number((totalCandidates / project.tiles.length).toFixed(2)),
    maxCandidates,
    totalSvgBytes,
    packageBytes: exported.blob.size,
    packageExportMs: ms(exportMs),
    packageValidationMs: ms(validationMs),
    heapUsedMiB: Number((process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2)),
    validation,
    note: 'CPU-side index, SVG generation, ZIP export and validation. This does not measure browser rasterization, pointer latency or frame rate.',
};
const output = resolve(process.argv[2] ?? 'output/benchmark.json');
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
