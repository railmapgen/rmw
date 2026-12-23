import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createProject, ownedBlocks } from '../src/core/model';
import { generateBlocksFeatures, type NamePool, type RawNamePool } from '../src/core/world-gen';
import { generateTileSvg } from '../src/render/svg';
import { exportPackage, exportProjectConfig, validatePackage } from '../src/package';

const EXAMPLE_SEED = 'RMW-COASTAL-04';
const EXAMPLE_STYLE = 'coastal' as const;
const EXAMPLE_PROJECT_ID = 'fb4cff2e-df5c-4d15-b27d-acf2c0b352dd';
const EXAMPLE_MAP_ID = '90adc417-7439-4fe4-a673-3d39f0b4d976';
const EXAMPLE_TIMESTAMP = 1794831462376;

const splitBucket = (raw: string): string[] =>
    raw
        .split('\n')
        .map(item => item.trim())
        .filter(Boolean);

async function loadExampleNamePool(): Promise<NamePool> {
    const rawText = await readFile(resolve('src/core/world-gen/data/names-zh-Hans.json'), 'utf8');
    const raw = JSON.parse(rawText) as RawNamePool;
    return {
        urban: splitBucket(raw.urban),
        mountain: splitBucket(raw.mountain),
        island: splitBucket(raw.island),
        fjord: splitBucket(raw.fjord),
        water: splitBucket(raw.water),
        park: splitBucket(raw.park),
        expressway: splitBucket(raw.expressway),
        arterial: splitBucket(raw.arterial),
        collector: splitBucket(raw.collector),
    };
}

/** Defaults to public/examples, which the editor's "load example" action fetches. */
const directory = resolve(process.argv[2] ?? 'public/examples');
await mkdir(directory, { recursive: true });

const project = createProject('示例世界 · Example World');
project.projectId = EXAMPLE_PROJECT_ID;
project.mapId = EXAMPLE_MAP_ID;
project.createdAt = EXAMPLE_TIMESTAMP;
project.updatedAt = EXAMPLE_TIMESTAMP;
project.author = 'Rail Map World example';
project.description = `基于随机种子（${EXAMPLE_SEED}）生成的单地块海滨示例世界，包含地形、水系、道路、建筑与地名标注。`;
project.layers = project.layers.map(layer => ({ ...layer, id: `example-layer-${layer.category}` }));
project.activeLayerId = 'example-layer-road';

const blocks = ownedBlocks(project.tiles);
const namePool = await loadExampleNamePool();
project.features = generateBlocksFeatures({
    seed: EXAMPLE_SEED,
    style: EXAMPLE_STYLE,
    populationDensity: 'medium',
    coreSize: 'medium',
    includeRoads: true,
    includeBuildings: true,
    blocks,
    ownedBlocks: blocks,
    layers: project.layers,
    namePool,
});

const result = await exportPackage(project);
const report = await validatePackage(result.blob);
if (!report.valid) throw new Error(report.errors.join('\n'));
await writeFile(resolve(directory, 'example-world.rmpmap'), new Uint8Array(await result.blob.arrayBuffer()));
await writeFile(
    resolve(directory, 'example-world.rmw'),
    new Uint8Array(await exportProjectConfig(result.project).arrayBuffer())
);
await writeFile(resolve(directory, 'example-world.validation.json'), JSON.stringify(report, null, 2) + '\n');
const orderedTiles = [...project.tiles].sort((a, b) => a.y - b.y || a.x - b.x);
const tiles = orderedTiles
    .map(tile => `<div class="tile">${generateTileSvg(project, tile, { styled: true })}</div>`)
    .join('');
await writeFile(
    resolve(directory, 'example-world.preview.html'),
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Rail Map World · 示例世界</title><style>body{margin:40px;background:#eef1ed;font-family:system-ui}h1{font-size:22px}.map{display:grid;grid-template-columns:repeat(3,256px);width:max-content;background:#fff;box-shadow:0 8px 40px #0001}.tile{width:256px;height:256px}.tile svg{display:block;width:100%;height:100%}p{color:#59645c}</style><h1>Rail Map World · 示例世界</h1><p>基于随机种子 ${EXAMPLE_SEED}（${EXAMPLE_STYLE}）生成的 1 个地块（3×3 z13 瓦片），包含地形、水系、道路、建筑与地名标注。</p><div class="map" data-map-layer>${tiles}</div><p>此预览仅依赖文件本身。example-world.rmw 用于在 RMW 继续编辑；example-world.rmpmap 专用于导入 RMP。</p></html>`
);
process.stdout.write(JSON.stringify({ directory, ...report }, null, 2) + '\n');
