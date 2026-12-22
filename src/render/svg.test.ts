import { describe, expect, it } from 'vitest';
import { clipPolygons } from '../core/geometry';
import { createProject, type Feature, type MultiPolygon } from '../core/model';
import { generateTileSvg, PREVIEW_STYLE_CSS, renderFeaturesMarkup } from './svg';

it('keeps the terrain and water preview colors opaque without changing their appearance on map paper', () => {
    const colors = {
        'area-water': 'rgb(211, 227, 232)',
        'area-farmland': 'rgb(246, 243, 226)',
        'area-forest': 'rgb(228, 236, 217)',
        'area-grass': 'rgb(238, 243, 227)',
        'area-park': 'rgb(233, 241, 222)',
        'area-cemetery': 'rgb(237, 240, 229)',
    };
    const preview = document.createElement('div');
    const paths = Object.keys(colors).map(kind => `<path class="${kind}"/>`);
    preview.innerHTML = `<style>${PREVIEW_STYLE_CSS}</style><svg class="rmp-map-tile">${paths.join('')}</svg>`;
    document.body.append(preview);
    try {
        for (const [kind, color] of Object.entries(colors)) {
            const fill = getComputedStyle(preview.querySelector(`.${kind}`)!);
            expect(fill.fill, kind).toBe(color);
            expect(fill.fillOpacity || '1', kind).toBe('1');
        }
    } finally {
        preview.remove();
    }
});

describe('semantic z13 tiles', () => {
    it('publishes tile-local paths and all casings before details', () => {
        const p = createProject(),
            tile = p.tiles[0],
            x = tile.x * 256,
            y = tile.y * 256,
            layer = p.layers.find(l => l.category === 'road')!;
        const road = (id: string, dy: number): Feature => ({
            id,
            name: '',
            kind: 'road-local',
            layerId: layer.id,
            geometry: {
                type: 'freeform',
                smoothing: 0,
                points: [
                    { x: x - 8, y: y + 100 + dy },
                    { x: x + 264, y: y + 100 + dy },
                ],
            },
        });
        p.features = [road('a', 0), road('b', 10)];
        const svg = generateTileSvg(p, tile);
        expect(svg).toContain('M-8 100');
        expect(svg).not.toContain('<style');
        expect(svg).not.toContain('stroke-width');
        expect([...svg.matchAll(/road-local (casing|detail)/g)].map(m => m[1])).toEqual([
            'casing',
            'casing',
            'detail',
            'detail',
        ]);
    });
    it('renders road-trunk and road-motorway above road-arterial using road-arterial label semantics', () => {
        const p = createProject(),
            tile = p.tiles[0],
            x = tile.x * 256,
            y = tile.y * 256,
            layer = p.layers.find(l => l.category === 'road')!;
        const makeRoad = (id: string, kind: Feature['kind'], name: string): Feature => ({
            id,
            name,
            kind,
            layerId: layer.id,
            geometry: {
                type: 'freeform',
                smoothing: 0,
                points: [
                    { x: x + 10, y: y + 100 },
                    { x: x + 200, y: y + 100 },
                ],
            },
        });
        p.features = [
            makeRoad('m1', 'road-motorway', 'G15'),
            makeRoad('t1', 'road-trunk', 'Outer Ring'),
            makeRoad('a1', 'road-arterial', 'Main'),
        ];
        const svg = generateTileSvg(p, tile);
        expect(svg).toContain('class="road road-trunk casing"');
        expect(svg).toContain('class="road road-trunk detail"');
        expect(svg).toContain('class="road road-motorway casing"');
        expect(svg).toContain('class="road road-motorway detail"');
        expect(svg).toContain('class="labels label-road-arterial"');
        expect(svg.indexOf('road road-arterial detail')).toBeLessThan(svg.indexOf('road road-trunk casing'));
        expect(svg.indexOf('road road-trunk detail')).toBeLessThan(svg.indexOf('road road-motorway casing'));
        expect(svg.indexOf('road road-motorway casing')).toBeLessThan(svg.indexOf('road road-motorway detail'));
    });
    it('copies the same rotated Chinese label across a tile boundary without injecting markup', () => {
        const p = createProject(),
            tile = p.tiles[0],
            layer = p.layers.find(l => l.category === 'text')!;
        p.features = [
            {
                id: 'text',
                name: '',
                kind: 'label-place-major',
                layerId: layer.id,
                geometry: {
                    type: 'text',
                    position: { x: (tile.x + 1) * 256, y: tile.y * 256 + 100 },
                    text: '上海<&',
                    rotation: 20,
                },
            },
        ];
        expect(generateTileSvg(p, tile)).toContain('上海&lt;&amp;');
        expect(generateTileSvg(p, { x: tile.x + 1, y: tile.y })).toContain('x="0"');
        expect(generateTileSvg(p, tile, { styled: true })).toContain('<style>');
    });
    it('retains original building edges outside the tile', () => {
        const p = createProject(),
            t = p.tiles[0],
            x = t.x * 256,
            y = t.y * 256;
        p.features = [
            {
                id: 'b',
                name: '',
                kind: 'building',
                layerId: p.layers.find(l => l.category === 'building')!.id,
                geometry: {
                    type: 'polygon',
                    polygons: [
                        [
                            [
                                [x + 240, y + 10],
                                [x + 280, y + 10],
                                [x + 280, y + 30],
                                [x + 240, y + 30],
                            ],
                        ],
                    ],
                },
            },
        ];
        expect(generateTileSvg(p, t)).toContain('L280 10');
    });
});

describe('automatic feature names', () => {
    it('renders semantic names above geometry and keeps names moved into other tiles', () => {
        const project = createProject(),
            tile = project.tiles[0],
            x = tile.x * 256,
            y = tile.y * 256;
        project.features = [
            {
                id: 'building-name',
                name: '市政厅<&',
                kind: 'building',
                layerId: project.layers.find(layer => layer.category === 'building')!.id,
                geometry: {
                    type: 'polygon',
                    polygons: [
                        [
                            [
                                [x + 20, y + 20],
                                [x + 40, y + 20],
                                [x + 40, y + 40],
                                [x + 20, y + 40],
                            ],
                        ],
                    ],
                },
                labels: [{ id: 'name', position: { x: x + 280, y: y + 30 }, rotation: 12 }],
            },
        ];
        const svg = generateTileSvg(project, { x: tile.x + 1, y: tile.y });
        expect(svg).toContain('class="labels label-building"');
        expect(svg).toContain('市政厅&lt;&amp;');
        expect(svg).toContain('x="24"');
        expect(svg).toContain('rotate(12 24 30)');
        expect(svg.lastIndexOf('<text')).toBeGreaterThan(svg.lastIndexOf('<path'));
        project.features[0].labels = [];
        expect(generateTileSvg(project, { x: tile.x + 1, y: tile.y })).not.toContain('<text');
    });
    it('retains full-width Chinese name envelopes on adjacent tiles', () => {
        const project = createProject(),
            tile = project.tiles[0],
            x = tile.x * 256,
            y = tile.y * 256;
        const name = '中文建筑名称'.repeat(4);
        project.features = [
            {
                id: 'chinese-name',
                name,
                kind: 'building',
                layerId: project.layers.find(layer => layer.category === 'building')!.id,
                geometry: {
                    type: 'polygon',
                    polygons: [
                        [
                            [
                                [x + 90, y + 90],
                                [x + 110, y + 90],
                                [x + 110, y + 110],
                                [x + 90, y + 110],
                            ],
                        ],
                    ],
                },
                labels: [{ id: 'name', position: { x: x + 100, y: y + 100 }, rotation: 0 }],
            },
        ];
        expect(generateTileSvg(project, { x: tile.x + 1, y: tile.y })).toContain(name);
    });

    it('keeps editable curved polygon boundaries in published tiles', () => {
        const project = createProject(),
            tile = project.tiles[0],
            x = tile.x * 256,
            y = tile.y * 256;
        project.features = [
            {
                id: 'park',
                name: 'Garden',
                kind: 'area-park',
                layerId: project.layers.find(layer => layer.category === 'terrain')!.id,
                geometry: {
                    type: 'polygon',
                    curve: 'bezier',
                    polygons: [
                        [
                            [
                                [x + 20, y + 20],
                                [x + 100, y + 20],
                                [x + 100, y + 100],
                                [x + 20, y + 100],
                            ],
                        ],
                    ],
                },
            },
        ];
        expect(generateTileSvg(project, tile)).toMatch(/d="[^"]*C/);
        expect(generateTileSvg(project, tile)).toContain('label-area-park');
    });

    it('renders shared preview markup with casings before details and names above geometry', () => {
        const project = createProject(),
            roadLayer = project.layers.find(layer => layer.category === 'road')!;
        const features: Feature[] = [
            {
                id: 'road-a',
                name: 'Main St',
                kind: 'road-local',
                layerId: roadLayer.id,
                geometry: {
                    type: 'freeform',
                    smoothing: 0,
                    points: [
                        { x: 10, y: 20 },
                        { x: 90, y: 20 },
                    ],
                },
            },
            {
                id: 'road-b',
                name: '',
                kind: 'road-local',
                layerId: roadLayer.id,
                geometry: {
                    type: 'freeform',
                    smoothing: 0,
                    points: [
                        { x: 10, y: 30 },
                        { x: 90, y: 30 },
                    ],
                },
            },
        ];
        const markup = renderFeaturesMarkup(features);
        expect([...markup.matchAll(/road-local (casing|detail)/g)].map(match => match[1])).toEqual([
            'casing',
            'casing',
            'detail',
            'detail',
        ]);
        expect(markup).toContain('Main St');
        expect(markup.lastIndexOf('<text')).toBeGreaterThan(markup.lastIndexOf('<path'));
    });

    it('skips polygon clipping for styled live previews while retaining clipping for exports', () => {
        const p = createProject(),
            tile = p.tiles[0],
            x = tile.x * 256,
            y = tile.y * 256;
        p.features = [
            {
                id: 'park-edge',
                name: '',
                kind: 'area-park',
                layerId: p.layers.find(l => l.category === 'terrain')!.id,
                geometry: {
                    type: 'polygon',
                    polygons: [
                        [
                            [
                                [x + 200, y + 20],
                                [x + 320, y + 20],
                                [x + 320, y + 80],
                                [x + 200, y + 80],
                            ],
                        ],
                    ],
                },
            },
        ];
        expect(generateTileSvg(p, tile, { styled: true })).toContain('320');
        expect(generateTileSvg(p, tile, { styled: false })).not.toContain('320');
    });

    it('fast-paths clipPolygons when completely inside or outside bounds', () => {
        const bounds = { minX: 0, minY: 0, maxX: 256, maxY: 256 };
        const inside: MultiPolygon = [
            [
                [
                    [10, 10],
                    [50, 10],
                    [50, 50],
                    [10, 50],
                ],
            ],
        ];
        const outside: MultiPolygon = [
            [
                [
                    [300, 10],
                    [350, 10],
                    [350, 50],
                    [300, 50],
                ],
            ],
        ];
        const straddling: MultiPolygon = [
            [
                [
                    [200, 10],
                    [300, 10],
                    [300, 50],
                    [200, 50],
                ],
            ],
        ];
        expect(clipPolygons(inside, bounds)).toBe(inside);
        expect(clipPolygons(outside, bounds)).toEqual([]);
        const clipped = clipPolygons(straddling, bounds);
        expect(clipped.length).toBe(1);
        expect(Math.max(...clipped[0][0].map(pt => pt[0]))).toBeCloseTo(256);
    });
});
