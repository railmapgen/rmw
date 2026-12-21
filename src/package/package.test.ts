// @vitest-environment node
import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';
import { exampleProject } from './__fixtures__/example-project';
import { createProject } from '../core/model';
import { encodeBundle, exportPackage, importPackage, parseBundle, validatePackage } from './index';

async function rewrite(blob: Blob, change: (files: Map<string, Uint8Array>) => void) {
    const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
    const files = new Map<string, Uint8Array>();
    for (const entry of await reader.getEntries())
        if (!entry.directory) files.set(entry.filename, await entry.getData!(new Uint8ArrayWriter()));
    await reader.close();
    change(files);
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    for (const [path, bytes] of files) await writer.add(path, new Uint8ArrayReader(bytes));
    return writer.close();
}
const editJson = (files: Map<string, Uint8Array>, path: string, change: (value: Record<string, unknown>) => void) => {
    const value = JSON.parse(new TextDecoder().decode(files.get(path)));
    change(value);
    files.set(path, new TextEncoder().encode(JSON.stringify(value)));
};

describe('RMP v2 publication packages', () => {
    it('publishes v2 runtime resources without mutating input or embedding editor source', async () => {
        const input = exampleProject();
        const before = structuredClone(input);
        const result = await exportPackage(input);
        expect(input).toEqual(before);
        expect(result.project.revision).toBe(input.revision + 1);
        const reader = new ZipReader(new BlobReader(result.blob), { useWebWorkers: false });
        try {
            const entries = await reader.getEntries();
            expect(entries.some(entry => entry.filename.startsWith('project/'))).toBe(false);
            const metadataEntry = entries.find(entry => entry.filename === 'map-package.json')!;
            if (metadataEntry.directory) throw new Error('Expected package metadata');
            const metadata = JSON.parse(new TextDecoder().decode(await metadataEntry.getData!(new Uint8ArrayWriter())));
            expect(metadata.svgProfile).toBe('rmp-svg-tile-v2');
            expect(metadata.styleProfile).toBe('rmp-semantic-z13-v2');
            expect(metadata.editor).toBeUndefined();
        } finally {
            await reader.close();
        }
        const opened = await importPackage(result.blob);
        expect(opened.report).toMatchObject({ valid: true, editable: false, tileCount: 2, bundleCount: 1, errors: [] });
        expect(opened.preview?.tiles).toHaveLength(2);
        expect(opened.preview?.tiles[0].svg).toContain('示例湖');
    });

    it('exports moved names into their destination tile', async () => {
        const project = createProject(),
            tile = project.tiles[0],
            x = tile.x * 256,
            y = tile.y * 256;
        project.tiles = [tile, { x: tile.x + 1, y: tile.y }];
        project.features = [
            {
                id: 'named-building',
                name: 'Remote building name',
                kind: 'building',
                layerId: project.layers.find(layer => layer.category === 'building')!.id,
                geometry: {
                    type: 'polygon',
                    polygons: [
                        [
                            [
                                [x + 10, y + 10],
                                [x + 30, y + 10],
                                [x + 30, y + 30],
                                [x + 10, y + 30],
                            ],
                        ],
                    ],
                },
                labels: [{ id: 'moved', position: { x: x + 300, y: y + 30 }, rotation: 15 }],
            },
        ];
        const exported = await exportPackage(project);
        const opened = await importPackage(exported.blob);
        expect(opened.report.valid).toBe(true);
        const destination = opened.preview!.tiles.find(item => item.tile.x === tile.x + 1 && item.tile.y === tile.y)!;
        expect(destination.svg).toContain('Remote building name');
        expect(destination.svg).toContain('x="44"');
    });

    it('keeps publication semantic order independent from drawing-tool group order', async () => {
        const input = exampleProject();
        input.layers.find(layer => layer.category === 'terrain')!.order = 100;
        const building = input.features.find(feature => feature.kind === 'building')!;
        input.features.push(
            {
                ...building,
                id: 'example-plaza',
                kind: 'road-area',
                layerId: input.layers.find(layer => layer.category === 'terrain')!.id,
            },
            {
                ...input.features.find(feature => feature.kind === 'road-arterial')!,
                id: 'example-trunk',
                name: '示例快速路',
                kind: 'road-trunk',
            },
            {
                ...input.features.find(feature => feature.kind === 'road-arterial')!,
                id: 'example-motorway',
                name: '示例高速',
                kind: 'road-motorway',
            }
        );
        input.features.reverse();
        const exported = await exportPackage(input);
        const svg = (await importPackage(exported.blob)).preview!.tiles[0].svg;
        const ordered = [
            'class="area-water"',
            'class="building"',
            'class="road-area"',
            'road road-arterial casing',
            'road road-arterial detail',
            'road road-trunk casing',
            'road road-trunk detail',
            'road road-motorway casing',
            'road road-motorway detail',
            'rail rail-national casing',
            'rail rail-national detail',
            'labels label-area-water',
        ];
        const offsets = ordered.map(token => svg.indexOf(token));
        expect(offsets.every(offset => offset >= 0)).toBe(true);
        expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    });

    it.each(['v1Profiles', 'bounds', 'manifest', 'missingBundle', 'unsafePath'])(
        'rejects package inconsistency: %s',
        async corruption => {
            const exported = await exportPackage(exampleProject());
            const invalid = await rewrite(exported.blob, files => {
                if (corruption === 'v1Profiles')
                    editJson(files, 'map-package.json', metadata => {
                        metadata.svgProfile = 'rmp-svg-tile-v1';
                        metadata.styleProfile = 'rmp-semantic-z13-v1';
                    });
                if (corruption === 'bounds')
                    editJson(files, 'map-package.json', metadata => (metadata.bounds = [-180, -80, 180, 80]));
                if (corruption === 'manifest')
                    editJson(files, 'manifest.json', manifest => (manifest.formatVersion = 3));
                if (corruption === 'missingBundle') files.delete('bundles/z13/8/857/418.rmpb');
                if (corruption === 'unsafePath') files.set('../escape.json', new TextEncoder().encode('{}'));
            });
            const report = await validatePackage(invalid);
            expect(report.valid).toBe(false);
            expect(report.errors.length).toBeGreaterThan(0);
        }
    );

    it('does not throw while reporting a non-ZIP upload', async () => {
        const report = await validatePackage(new Blob(['bad archive']));
        expect(report.valid).toBe(false);
        expect(report.errors.length).toBeGreaterThan(0);
    });

    it('rejects an unsafe SVG before returning an imported preview', async () => {
        const exported = await exportPackage(exampleProject());
        const invalid = await rewrite(exported.blob, files => {
            const path = 'bundles/z13/8/857/418.rmpb';
            const bundle = parseBundle(files.get(path)!);
            bundle.tiles[0].svg = bundle.tiles[0].svg.replace('</svg>', '<script>alert(1)</script></svg>');
            files.set(path, encodeBundle(bundle, bundle.tiles));
        });
        const opened = await importPackage(invalid);
        expect(opened.report.valid).toBe(false);
        expect(opened.report.errors.join(' ')).toContain('script');
        expect(opened.preview).toBeUndefined();
    });

    it('includes the caller supplied thumbnail and checks that it exists', async () => {
        const exported = await exportPackage(exampleProject(), new Blob(['RIFFexampleWEBP']));
        expect((await validatePackage(exported.blob)).valid).toBe(true);
        const broken = await rewrite(exported.blob, files => {
            files.delete('thumbnail.webp');
        });
        expect((await validatePackage(broken)).errors.join(' ')).toContain('thumbnail');
    });
});
