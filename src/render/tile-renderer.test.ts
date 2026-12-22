import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeatureIndex } from '../core/geometry';
import { blockTiles, createProject, WORLD_ORIGIN, type Project } from '../core/model';
import * as svgModule from './svg';
import { TileRenderer } from './tile-renderer';

afterEach(() => vi.restoreAllMocks());
const canvas = () => ({ width: 800, height: 600, getContext: () => null }) as unknown as HTMLCanvasElement;
function projectWithRoad() {
    const p = createProject();
    p.features = [
        {
            id: 'road',
            name: '',
            kind: 'road-local',
            layerId: p.layers.find(layer => layer.category === 'road')!.id,
            geometry: {
                type: 'freeform',
                smoothing: 0,
                points: [
                    { x: WORLD_ORIGIN.x + 10, y: WORLD_ORIGIN.y + 10 },
                    { x: WORLD_ORIGIN.x + 200, y: WORLD_ORIGIN.y + 200 },
                ],
            },
        },
    ];
    return p;
}

describe('tile renderer geometry refresh', () => {
    it('keeps the spatial index warm during pan and metadata revisions', async () => {
        const reset = vi.spyOn(FeatureIndex.prototype, 'reset'),
            renderer = new TileRenderer(),
            p = projectWithRoad(),
            target = canvas();
        await renderer.draw(target, p, p.view, 800, 600);
        const initial = reset.mock.calls.length;
        for (let i = 1; i <= 100; i++) {
            const next: Project = { ...p, name: `Map ${i}`, contentVersion: i, view: { ...p.view, x: p.view.x + i } };
            await renderer.draw(target, next, next.view, 800, 600);
        }
        expect(reset).toHaveBeenCalledTimes(initial);
        renderer.dispose();
    });
    it('does not rebuild geometry for layer visibility or tile expansion, and incrementally updates small feature edits', async () => {
        const reset = vi.spyOn(FeatureIndex.prototype, 'reset'),
            update = vi.spyOn(FeatureIndex.prototype, 'update'),
            renderer = new TileRenderer(),
            p = projectWithRoad(),
            target = canvas();
        await renderer.draw(target, p, p.view, 800, 600);
        const initial = reset.mock.calls.length;
        const layers = {
            ...p,
            layers: p.layers.map(l => (l.id === p.activeLayerId ? { ...l, visible: false } : l)),
            contentVersion: 1,
        };
        await renderer.draw(target, layers, layers.view, 800, 600);
        const expanded = {
            ...layers,
            tiles: [...p.tiles, ...blockTiles({ x: 1, y: 0 })],
            contentVersion: 2,
        };
        await renderer.draw(target, expanded, expanded.view, 800, 600);
        expect(reset).toHaveBeenCalledTimes(initial);
        expect(update).not.toHaveBeenCalled();
        const changed: Project = {
            ...expanded,
            features: p.features.map(f => ({
                ...f,
                name: 'Updated',
                geometry: {
                    type: 'freeform',
                    smoothing: 0,
                    points: [
                        { x: 0, y: 0 },
                        { x: 100, y: 100 },
                    ],
                },
            })),
            contentVersion: 3,
        };
        await renderer.draw(target, changed, changed.view, 800, 600);
        expect(reset).toHaveBeenCalledTimes(initial);
        expect(update).toHaveBeenCalledTimes(1);
        renderer.dispose();
    });

    it('reuses cached SVGs across zoom buckets and scopes excludedIds to intersecting tiles', async () => {
        const generateSvg = vi.spyOn(svgModule, 'generateTileSvg');
        const originalImage = globalThis.Image;
        const originalCreateObjectURL = URL.createObjectURL;
        const originalRevokeObjectURL = URL.revokeObjectURL;
        class FakeImage {
            width: number;
            height: number;
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            constructor(width = 0, height = 0) {
                this.width = width;
                this.height = height;
            }
            set src(_value: string) {
                queueMicrotask(() => this.onload?.());
            }
        }
        vi.stubGlobal('Image', FakeImage);
        URL.createObjectURL = vi.fn(() => 'blob:test');
        URL.revokeObjectURL = vi.fn();
        vi.useFakeTimers();
        try {
            const p = projectWithRoad();
            p.tiles = [
                { x: Math.floor(WORLD_ORIGIN.x / 256), y: Math.floor(WORLD_ORIGIN.y / 256) },
                { x: Math.floor(WORLD_ORIGIN.x / 256) + 2, y: Math.floor(WORLD_ORIGIN.y / 256) },
            ];
            const ctx = {
                setTransform: vi.fn(),
                clearRect: vi.fn(),
                drawImage: vi.fn(),
            };
            const target = { width: 800, height: 600, getContext: () => ctx } as unknown as HTMLCanvasElement;
            const renderer = new TileRenderer();
            // View covering both tiles at scale=1
            const wideView = { x: WORLD_ORIGIN.x + 384, y: WORLD_ORIGIN.y + 128, scale: 1 };
            const draw1 = renderer.draw(target, p, wideView, 1024, 512);
            await vi.runAllTimersAsync();
            await draw1;
            const initialCalls = generateSvg.mock.calls.length;
            expect(initialCalls).toBe(2);

            // Zoom across bucket boundary (scale=1 -> 2): both tiles have fallbacks, then refine using cached SVGs.
            const zoomedView = { ...wideView, scale: 2 };
            const draw2 = renderer.draw(target, p, zoomedView, 2048, 1024);
            await vi.runAllTimersAsync();
            await draw2;
            expect(generateSvg).toHaveBeenCalledTimes(initialCalls);

            // Excluding 'road' (which only lies in tile 0) only invalidates tile 0, not tile +2.
            const draw3 = renderer.draw(target, p, wideView, 1024, 512, null, new Set(['road']));
            await vi.runAllTimersAsync();
            await draw3;
            expect(generateSvg).toHaveBeenCalledTimes(initialCalls + 1);
            renderer.dispose();
        } finally {
            vi.useRealTimers();
            vi.stubGlobal('Image', originalImage);
            URL.createObjectURL = originalCreateObjectURL;
            URL.revokeObjectURL = originalRevokeObjectURL;
        }
    });
});
