// @vitest-environment node
import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';
import { exampleProject } from './__fixtures__/example-project';
import { LAYER_CATEGORIES, SEMANTIC_CATEGORIES, createProject, legacyCategoryOf, type Project } from '../core/model';
import { generateTileSvg } from '../render/svg';
import {
    encodeBundle,
    exportPackage as exportPublicationPackage,
    importPackage,
    parseBundle,
    validatePackage,
} from './index';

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

/** Preserve the former combined format as an independent backwards-compatibility fixture. */
async function exportPackage(project: Project, thumbnail?: Blob) {
    const result = await exportPublicationPackage(project, thumbnail);
    const blob = await rewrite(result.blob, files => {
        files.set('project/rmw.json', new TextEncoder().encode(JSON.stringify(result.project)));
        editJson(files, 'map-package.json', metadata => {
            metadata.editor = { app: 'rmw', formatVersion: 1, project: 'project/rmw.json' };
        });
    });
    return { ...result, blob };
}

function legacyProject(input: Project): Project {
    const source = structuredClone(input);
    const layers = SEMANTIC_CATEGORIES.map(category => ({
        id: `legacy-${category}`,
        category,
        name: `Legacy ${category}`,
        visible: category !== 'road-collector',
        locked: category === 'area-water',
        order: 2,
    }));
    layers.push({
        id: 'legacy-water-first',
        category: 'area-water',
        name: 'Earlier water',
        visible: true,
        locked: false,
        order: 0,
    });
    source.layers = layers as unknown as Project['layers'];
    source.features = source.features.map(feature => ({
        ...feature,
        layerId: `legacy-${legacyCategoryOf(feature.kind)}`,
    }));
    source.features.push({
        ...source.features.find(feature => feature.kind === 'area-water')!,
        id: 'earlier-water',
        layerId: 'legacy-water-first',
        geometry: {
            type: 'polygon',
            polygons: [
                [
                    [
                        [1756165, 856837],
                        [1756180, 856837],
                        [1756180, 856852],
                        [1756165, 856852],
                        [1756165, 856837],
                    ],
                ],
            ],
        },
    });
    source.activeLayerId = 'legacy-area-water';
    return source;
}

describe('legacy editable .rmpmap packages', () => {
    it('round-trips complete source, control points, layers, and outside geometry', async () => {
        const input = exampleProject();
        input.layers.find(layer => layer.category === 'terrain')!.locked = true;
        input.layers.find(layer => layer.category === 'building')!.visible = false;
        const before = structuredClone(input);
        const result = await exportPackage(input);
        expect(input).toEqual(before);
        expect(result.project.revision).toBe(1);
        expect(Object.isFrozen(result.project)).toBe(true);
        const opened = await importPackage(result.blob);
        expect(opened.report).toMatchObject({ valid: true, tileCount: 2, bundleCount: 1, editable: true, errors: [] });
        expect(opened.project).toEqual(result.project);
        expect(opened.project?.features[1].geometry).toEqual(before.features[1].geometry);
        expect(opened.project?.layers.find(layer => layer.category === 'building')?.visible).toBe(false);
    });
    it('exports moved names into their destination tile and preserves duplicate label positions', async () => {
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
        const reader = new ZipReader(new BlobReader(exported.blob), { useWebWorkers: false });
        const entries = await reader.getEntries();
        const rendered = [];
        for (const entry of entries)
            if (!entry.directory && entry.filename.endsWith('.rmpb'))
                rendered.push(...parseBundle(await entry.getData!(new Uint8ArrayWriter())).tiles);
        await reader.close();
        const destination = rendered.find(item => item.tile.x === tile.x + 1 && item.tile.y === tile.y)!;
        expect(destination.svg).toContain('Remote building name');
        expect(destination.svg).toContain('x="44"');
        const opened = await importPackage(exported.blob);
        expect(opened.project!.features[0].labels).toEqual(project.features[0].labels);
    });

    it('round-trips automatic and manual Bezier flags together with their stored tangent vectors', async () => {
        const input = exampleProject();
        const curve = input.features.find(feature => feature.geometry.type === 'bezier')!.geometry;
        if (curve.type !== 'bezier') throw new Error('Expected Bezier example');
        curve.anchors[0].auto = true;
        curve.anchors[1].auto = false;
        const expected = structuredClone(curve);
        const exported = await exportPackage(input);
        const opened = await importPackage(exported.blob);
        expect(opened.report.valid).toBe(true);
        expect(opened.project!.formatVersion).toBe(1);
        expect(opened.project!.features.find(feature => feature.geometry.type === 'bezier')!.geometry).toEqual(
            expected
        );
    });
    it('rejects a non-boolean automatic-curve flag in imported editable source', async () => {
        const exported = await exportPackage(exampleProject());
        const invalid = await rewrite(exported.blob, files =>
            editJson(files, 'project/rmw.json', source => {
                const features = source.features as Project['features'];
                const curve = features.find(feature => feature.geometry.type === 'bezier')!.geometry;
                if (curve.type !== 'bezier') throw new Error('Expected Bezier example');
                (curve.anchors[0] as unknown as { auto: unknown }).auto = 'true';
            })
        );
        const opened = await importPackage(invalid);
        expect(opened.report.valid).toBe(false);
        expect(opened.report.errors.join(' ')).toContain('Invalid Bezier anchor');
    });
    it('opens old v1 semantic layers as groups while preserving IDs, settings, geometry and rendering', async () => {
        const exported = await exportPackage(exampleProject());
        const legacy = legacyProject(exported.project);
        const oldRendering = legacy.tiles.map(tile => generateTileSvg(legacy, tile));
        const oldLayers = legacy.layers.map(({ id, name, visible, locked }) => ({ id, name, visible, locked }));
        const oldFeatures = structuredClone(legacy.features);
        const archive = await rewrite(exported.blob, files => {
            files.set('project/rmw.json', new TextEncoder().encode(JSON.stringify(legacy)));
            for (const [path, bytes] of files)
                if (path.endsWith('.rmpb')) {
                    const bundle = parseBundle(bytes);
                    files.set(
                        path,
                        encodeBundle(
                            bundle,
                            bundle.tiles.map(({ tile }) => ({ tile, svg: generateTileSvg(legacy, tile) }))
                        )
                    );
                }
        });
        const imported = await importPackage(archive);
        expect(imported.report.valid).toBe(true);
        const upgraded = imported.project!;
        expect(upgraded.formatVersion).toBe(1);
        expect(new Set(upgraded.layers.map(layer => layer.category))).toEqual(new Set(LAYER_CATEGORIES));
        for (const old of oldLayers) expect(upgraded.layers.find(layer => layer.id === old.id)).toMatchObject(old);
        expect(upgraded.features).toEqual(oldFeatures);
        expect(upgraded.activeLayerId).toBe(legacy.activeLayerId);
        expect(upgraded.tiles.map(tile => generateTileSvg(upgraded, tile))).toEqual(oldRendering);
    });
    it('rejects legacy feature/layer mismatches before merging their categories', async () => {
        const exported = await exportPackage(exampleProject());
        const legacy = legacyProject(exported.project);
        legacy.features.find(feature => feature.kind === 'area-water')!.layerId = 'legacy-landuse-residential';
        const archive = await rewrite(exported.blob, files => {
            files.set('project/rmw.json', new TextEncoder().encode(JSON.stringify(legacy)));
        });
        const imported = await importPackage(archive);
        expect(imported.report.valid).toBe(false);
        expect(imported.report.errors.join(' ')).toContain('Feature category does not match');
    });
    it('imports intermediate grouped sources and splits mixed overlays without changing geometry or flags', async () => {
        const exported = await exportPackage(exampleProject());
        const source = structuredClone(exported.project);
        source.layers = ['landuse', 'building', 'overlay'].map(category => ({
            id: `intermediate-${category}`,
            category,
            name: `Saved ${category}`,
            visible: category !== 'overlay',
            locked: category === 'overlay',
            order: 0,
        })) as unknown as Project['layers'];
        source.features = source.features.map(feature => ({
            ...feature,
            layerId:
                feature.kind === 'building'
                    ? 'intermediate-building'
                    : feature.kind.startsWith('label-') ||
                        (feature.kind.startsWith('road-') && feature.kind !== 'road-area') ||
                        feature.kind.startsWith('rail-')
                      ? 'intermediate-overlay'
                      : 'intermediate-landuse',
        }));
        source.activeLayerId = 'intermediate-landuse';
        const archive = await rewrite(exported.blob, files =>
            files.set('project/rmw.json', new TextEncoder().encode(JSON.stringify(source)))
        );
        const opened = await importPackage(archive);
        expect(opened.report.valid).toBe(true);
        expect(new Set(opened.project!.layers.map(layer => layer.category))).toEqual(new Set(LAYER_CATEGORIES));
        for (const [index, feature] of opened.project!.features.entries()) {
            expect(feature.id).toBe(source.features[index].id);
            expect(feature.geometry).toEqual(source.features[index].geometry);
            if (source.features[index].layerId === 'intermediate-overlay')
                expect(opened.project!.layers.find(layer => layer.id === feature.layerId)).toMatchObject({
                    name: 'Saved overlay',
                    visible: false,
                    locked: true,
                });
        }
        expect(opened.project!.features.find(feature => feature.kind === 'road-arterial')!.layerId).toBe(
            'intermediate-overlay'
        );
        expect(opened.project!.features.find(feature => feature.kind === 'rail-national')!.layerId).toBe(
            'intermediate-overlay:rail'
        );
        expect(opened.project!.features.find(feature => feature.kind === 'label-area-water')!.layerId).toBe(
            'intermediate-overlay:text'
        );
        const invalid = await rewrite(archive, files =>
            editJson(files, 'project/rmw.json', value => {
                const features = value.features as Project['features'];
                features.find(feature => feature.kind === 'road-arterial')!.layerId = 'intermediate-landuse';
            })
        );
        expect((await importPackage(invalid)).report.errors.join(' ')).toContain('Feature category does not match');
    });
    it('keeps publication semantic order independent from drawing-tool group order', async () => {
        const input = exampleProject();
        input.layers.find(layer => layer.category === 'terrain')!.order = 100;
        const building = input.features.find(feature => feature.kind === 'building')!;
        input.features.push({
            ...building,
            id: 'example-plaza',
            kind: 'road-area',
            layerId: input.layers.find(layer => layer.category === 'terrain')!.id,
        });
        input.features.reverse();
        const exported = await exportPackage(input);
        const published = await rewrite(exported.blob, files => {
            files.delete('project/rmw.json');
            editJson(files, 'map-package.json', metadata => delete metadata.editor);
        });
        const svg = (await importPackage(published)).preview!.tiles[0].svg;
        const ordered = [
            'class="area-water"',
            'class="building"',
            'class="road-area"',
            'road road-arterial casing',
            'road road-arterial detail',
            'rail rail-national casing',
            'rail rail-national detail',
            'labels label-area-water',
        ];
        const offsets = ordered.map(token => svg.indexOf(token));
        expect(offsets.every(offset => offset >= 0)).toBe(true);
        expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    });
    it('opens a source-free compatible package only as a validated preview', async () => {
        const exported = await exportPackage(exampleProject());
        const published = await rewrite(exported.blob, files => {
            files.delete('project/rmw.json');
            editJson(files, 'map-package.json', metadata => delete metadata.editor);
        });
        const opened = await importPackage(published);
        expect(opened.report).toMatchObject({ valid: true, editable: false, tileCount: 2 });
        expect(opened.project).toBeUndefined();
        expect(opened.preview?.tiles).toHaveLength(2);
        expect(opened.preview?.tiles[0].svg).toContain('示例湖');
    });
    it.each(['coverage', 'revision', 'bounds', 'manifest', 'missingBundle', 'unsafePath'])(
        'rejects package inconsistency: %s',
        async corruption => {
            const exported = await exportPackage(exampleProject());
            const invalid = await rewrite(exported.blob, files => {
                if (corruption === 'coverage')
                    editJson(files, 'project/rmw.json', source => (source.tiles as unknown[]).pop());
                if (corruption === 'revision') editJson(files, 'project/rmw.json', source => (source.revision = 99));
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
        expect(opened.project).toBeUndefined();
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

describe('RMP publication packages', () => {
    it('publishes only runtime resources without an editable source extension', async () => {
        const input = exampleProject();
        const before = structuredClone(input);
        const result = await exportPublicationPackage(input);
        expect(input).toEqual(before);
        expect(result.project.revision).toBe(input.revision + 1);
        const reader = new ZipReader(new BlobReader(result.blob), { useWebWorkers: false });
        try {
            const entries = await reader.getEntries();
            expect(entries.some(entry => entry.filename.startsWith('project/'))).toBe(false);
            const metadata = entries.find(entry => entry.filename === 'map-package.json')!;
            if (metadata.directory) throw new Error('Expected package metadata');
            const bytes = await metadata.getData!(new Uint8ArrayWriter());
            expect(JSON.parse(new TextDecoder().decode(bytes)).editor).toBeUndefined();
        } finally {
            await reader.close();
        }
        const opened = await importPackage(result.blob);
        expect(opened.report).toMatchObject({ valid: true, editable: false, tileCount: 2 });
        expect(opened.project).toBeUndefined();
        expect(opened.preview?.tiles).toHaveLength(2);
    });
});
