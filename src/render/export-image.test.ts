import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { createProject, type Project } from '../core/model';
import {
    buildExportSvg,
    calculateProjectExportBounds,
    findWatermarkPlacement,
    getRmwWatermarkUrl,
    sanitizeExportSvg,
} from './export-image';

function projectWithFeatures(): Project {
    const project = createProject('Metro City');
    const roadLayer = project.layers.find(layer => layer.category === 'road')!;
    const railLayer = project.layers.find(layer => layer.category === 'rail')!;
    const buildingLayer = project.layers.find(layer => layer.category === 'building')!;
    const textLayer = project.layers.find(layer => layer.category === 'text')!;
    const originX = Math.min(...project.tiles.map(t => t.x)) * 256;
    const originY = Math.min(...project.tiles.map(t => t.y)) * 256;

    project.features.push(
        {
            id: 'road-1',
            name: 'Main Ave',
            kind: 'road-arterial',
            layerId: roadLayer.id,
            geometry: {
                type: 'freeform',
                smoothing: 0,
                points: [
                    { x: originX + 100, y: originY + 120 },
                    { x: originX + 320, y: originY + 120 },
                ],
            },
        },
        {
            id: 'trunk-1',
            name: 'Ring Trunk',
            kind: 'road-trunk',
            layerId: roadLayer.id,
            geometry: {
                type: 'freeform',
                smoothing: 0,
                points: [
                    { x: originX + 100, y: originY + 135 },
                    { x: originX + 320, y: originY + 135 },
                ],
            },
        },
        {
            id: 'motorway-1',
            name: 'G2 Expressway',
            kind: 'road-motorway',
            layerId: roadLayer.id,
            geometry: {
                type: 'freeform',
                smoothing: 0,
                points: [
                    { x: originX + 100, y: originY + 150 },
                    { x: originX + 320, y: originY + 150 },
                ],
            },
        },
        {
            id: 'rail-1',
            name: '',
            kind: 'rail-metro',
            layerId: railLayer.id,
            geometry: {
                type: 'freeform',
                smoothing: 0,
                points: [
                    { x: originX + 80, y: originY + 200 },
                    { x: originX + 400, y: originY + 200 },
                ],
            },
        },
        {
            id: 'building-1',
            name: '',
            kind: 'building',
            layerId: buildingLayer.id,
            geometry: {
                type: 'polygon',
                polygons: [
                    [
                        [
                            [originX + 120, originY + 240],
                            [originX + 160, originY + 240],
                            [originX + 160, originY + 280],
                            [originX + 120, originY + 280],
                        ],
                    ],
                ],
            },
        },
        {
            id: 'label-1',
            name: '',
            kind: 'label-place-major',
            layerId: textLayer.id,
            geometry: {
                type: 'text',
                position: { x: originX + 200, y: originY + 80 },
                text: 'Central\nStation',
                rotation: 0,
            },
        }
    );
    return project;
}

describe('export-image SVG builder and watermark', () => {
    it('builds valid resvg-ready SVG with explicit presentation attributes and owned-plot clipping', () => {
        const project = projectWithFeatures();
        const { svgString, bounds } = buildExportSvg(project, {
            svgVersion: 2,
            isTransparent: false,
            includeWatermark: true,
            watermarkUrl: 'https://railmapgen.org/?app=rmw',
        });

        expect(bounds.width).toBe(768);
        expect(bounds.height).toBe(768);
        expect(svgString).toContain('width="768" height="768" viewBox="0 0 768 768"');
        expect(svgString).toContain('<clipPath id="rmw-owned-plots">');
        expect(svgString).toContain('fill="#f8f6f0"');
        expect(svgString).toContain('class="road road-trunk casing"');
        expect(svgString).toContain('stroke="#d97c60" stroke-width="2.3"');
        expect(svgString).toContain('stroke="#f9b29c" stroke-width="1.4"');
        expect(svgString).toContain('class="road road-motorway casing"');
        expect(svgString).toContain('stroke="#c25c70" stroke-width="2.6"');
        expect(svgString).toContain('stroke="#e892a2" stroke-width="1.6"');
        expect(svgString).toContain('class="labels label-road-arterial"');
        expect(svgString).toContain('stroke-dasharray="2 2"');
        expect(svgString).toContain('paint-order="stroke fill"');
        expect(svgString).not.toContain('<style>');
        expect(svgString).toContain('id="rmw_watermark"');
        expect(svgString).toContain('https://railmapgen.org/?app=rmw');

        const doc = new DOMParser().parseFromString(svgString, 'image/svg+xml');
        expect(doc.documentElement.nodeName).toBe('svg');
    });

    it('omits paper background when transparent and omits watermark when disabled', () => {
        const project = projectWithFeatures();
        const { svgString } = buildExportSvg(project, {
            svgVersion: 2,
            isTransparent: true,
            includeWatermark: false,
        });

        expect(svgString).not.toContain('fill="#f8f6f0"');
        expect(svgString).not.toContain('id="rmw_watermark"');
    });

    it('polyfills paint-order for SVG 1.1 labels by emitting halo and fill layers separately', () => {
        const project = projectWithFeatures();
        const { svgString } = buildExportSvg(project, {
            svgVersion: 1.1,
            includeWatermark: false,
        });

        expect(svgString).not.toContain('paint-order');
        const labelMatches = svgString.match(/class="labels label-place-major"/g) ?? [];
        expect(labelMatches).toHaveLength(2);
    });

    it('places the watermark in an unoccupied corner when bottom-right is occupied', () => {
        const project = createProject();
        const bounds = calculateProjectExportBounds(project)!;
        const buildingLayer = project.layers.find(layer => layer.category === 'building')!;
        // Occupy bottom-right corner
        project.features.push({
            id: 'corner-blocker',
            name: '',
            kind: 'building',
            layerId: buildingLayer.id,
            geometry: {
                type: 'polygon',
                polygons: [
                    [
                        [
                            [bounds.maxX - 240, bounds.maxY - 120],
                            [bounds.maxX - 10, bounds.maxY - 120],
                            [bounds.maxX - 10, bounds.maxY - 10],
                            [bounds.maxX - 240, bounds.maxY - 10],
                        ],
                    ],
                ],
            },
        });

        const placement = findWatermarkPlacement(bounds, project.features);
        // Should move to bottom-left (x near padding, y near bottom)
        expect(placement.x).toBeLessThan(bounds.width / 3);
        expect(placement.y).toBeGreaterThan(bounds.height / 2);
    });

    it('derives origin-aware watermark URLs and strips control characters', () => {
        expect(getRmwWatermarkUrl('https://railmapgen.org')).toBe('https://railmapgen.org/?app=rmw');
        expect(getRmwWatermarkUrl('https://railmapgen.github.io')).toBe('https://railmapgen.github.io/?app=rmw');
        expect(getRmwWatermarkUrl('https://railmapgen.gitlab.io')).toBe('https://railmapgen.gitlab.io/?app=rmw');
        expect(sanitizeExportSvg('A&nbsp;B\u0007C')).toBe('A BC');
    });
});
