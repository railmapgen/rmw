// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exampleProject } from './__fixtures__/example-project';
import { exportProjectConfig, importProjectConfig } from './project-config';
import { curveSegments, moveCurveControl } from '../core/geometry';
import { categoryOf, ownedBlocks } from '../core/model';

describe('RMW source configurations', () => {
    it('round-trips a manually adjusted curved area through the editable configuration', async () => {
        const project = exampleProject(),
            feature = project.features.find(f => f.geometry.type === 'polygon')!;
        if (feature.geometry.type !== 'polygon') throw new Error('Expected polygon');
        feature.geometry.curve = 'bezier';
        const segment = curveSegments(feature.geometry)[0];
        feature.geometry = moveCurveControl(
            feature.geometry,
            segment.index,
            { x: segment.control.x + 20, y: segment.control.y - 30 },
            segment.poly,
            segment.ring
        );
        const opened = await importProjectConfig(exportProjectConfig(project));
        expect(opened.features.find(f => f.id === feature.id)!.geometry).toEqual(feature.geometry);
    });
    it('round-trips all source data without publishing or mutating the input', async () => {
        const project = exampleProject();
        project.layers[0].visible = false;
        project.layers[1].locked = true;
        project.view = { x: 1234, y: 5678, scale: 0.75 };
        project.features[0].labels = [{ id: 'copy', position: { x: 12, y: 34 }, rotation: 23 }];
        project.features.find(feature => feature.kind === 'building')!.populationDensity = 'high';
        const before = structuredClone(project);
        const blob = exportProjectConfig(project);
        expect(blob.type).toBe('application/json');
        expect(project).toEqual(before);
        expect(await importProjectConfig(blob)).toEqual(before);
        expect(JSON.parse(await blob.text()).revision).toBe(0);
    });

    it('accepts older buildings without a density and rejects invalid building densities', async () => {
        const project = exampleProject();
        const building = project.features.find(feature => feature.kind === 'building')!;
        const opened = await importProjectConfig(exportProjectConfig(project));
        expect(opened.features.find(feature => feature.id === building.id)?.populationDensity).toBeUndefined();

        const invalid = {
            ...project,
            features: project.features.map(feature =>
                feature === building ? { ...feature, populationDensity: 'extreme' } : feature
            ),
        };
        await expect(importProjectConfig(new Blob([JSON.stringify(invalid)]))).rejects.toThrow(
            'Invalid building population density'
        );
    });

    it('rejects unsupported versions and malformed source', async () => {
        const project = exampleProject();
        await expect(importProjectConfig(new Blob([JSON.stringify({ ...project, formatVersion: 2 })]))).rejects.toThrow(
            'Unsupported RMW project version'
        );
        await expect(importProjectConfig(new Blob(['invalid']))).rejects.toThrow();
        await expect(importProjectConfig(new Blob([JSON.stringify({ ...project, tiles: [] })]))).rejects.toThrow(
            'at least one map block'
        );
    });

    it('rejects unsafe decoding and oversized configurations before reading source', async () => {
        await expect(importProjectConfig(new Blob([new Uint8Array([0xff])]))).rejects.toThrow();
        await expect(importProjectConfig(new Blob(['\ufeff{}']))).rejects.toThrow('BOM');
        const oversized = {
            size: 128 * 1024 * 1024 + 1,
            arrayBuffer: () => {
                throw new Error('must not read');
            },
        } as unknown as Blob;
        await expect(importProjectConfig(oversized)).rejects.toThrow('exceeds 128 MiB');
    });

    it('loads the bundled 1-plot procedural example world with terrain, road, building, and text features', async () => {
        const bytes = await readFile(resolve('public/examples/example-world.rmw'));
        const project = await importProjectConfig(new Blob([bytes]));
        expect(ownedBlocks(project.tiles)).toHaveLength(1);
        expect(project.tiles).toHaveLength(9);
        const categories = new Set(project.features.map(feature => categoryOf(feature.kind, feature.geometry)));
        expect(categories.has('terrain')).toBe(true);
        expect(categories.has('road')).toBe(true);
        expect(categories.has('building')).toBe(true);
        expect(categories.has('text')).toBe(true);
    });
});
