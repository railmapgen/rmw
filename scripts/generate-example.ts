import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { generateTileSvg } from '../src/render/svg';
import { exportPackage, exportProjectConfig, validatePackage } from '../src/package';
import { exampleProject } from './example-project';

const directory = resolve(process.argv[2] ?? 'examples');
await mkdir(directory, { recursive: true });
const project = exampleProject();
const result = await exportPackage(project);
const report = await validatePackage(result.blob);
if (!report.valid) throw new Error(report.errors.join('\n'));
await writeFile(resolve(directory, 'two-tiles.rmpmap'), new Uint8Array(await result.blob.arrayBuffer()));
await writeFile(
    resolve(directory, 'two-tiles.rmw'),
    new Uint8Array(await exportProjectConfig(result.project).arrayBuffer())
);
await writeFile(resolve(directory, 'two-tiles.validation.json'), JSON.stringify(report, null, 2) + '\n');
const tiles = project.tiles
    .map(tile => `<div class="tile">${generateTileSvg(project, tile, { styled: true })}</div>`)
    .join('');
await writeFile(
    resolve(directory, 'two-tiles.preview.html'),
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Rail Map World · 双瓦片示例</title><style>body{margin:40px;background:#eef1ed;font-family:system-ui}h1{font-size:22px}.map{display:flex;width:max-content;background:#fff;box-shadow:0 8px 40px #0001}.tile{width:512px;height:512px}.tile svg{width:100%;height:100%}p{color:#59645c}</style><h1>Rail Map World · 双瓦片示例</h1><p>两个 z13 瓦片，包含中文跨片标签、连续道路、带孔水域与跨片建筑。</p><div class="map" data-map-layer>${tiles}</div><p>此预览仅依赖文件本身。two-tiles.rmw 用于在 RMW 继续编辑；two-tiles.rmpmap 专用于导入 RMP。</p></html>`
);
if (!process.argv[2]) {
    const publicDirectory = resolve('public/examples');
    await mkdir(publicDirectory, { recursive: true });
    for (const file of ['two-tiles.rmw', 'two-tiles.rmpmap', 'two-tiles.validation.json', 'two-tiles.preview.html'])
        await copyFile(resolve(directory, file), resolve(publicDirectory, file));
}
process.stdout.write(JSON.stringify({ directory, ...report }, null, 2) + '\n');
