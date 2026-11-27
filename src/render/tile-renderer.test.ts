import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeatureIndex } from '../core/geometry';
import { blockTiles, createProject, WORLD_ORIGIN, type Project } from '../core/model';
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
    it('does not rebuild geometry for layer visibility or tile expansion, but updates authored changes', async () => {
        const reset = vi.spyOn(FeatureIndex.prototype, 'reset'),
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
        expect(reset).toHaveBeenCalledTimes(initial + 1);
        renderer.dispose();
    });
});
