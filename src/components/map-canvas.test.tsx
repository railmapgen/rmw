import { StrictMode, createRef } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { categoryOf, createProject, WORLD_ORIGIN, type Feature, type Project } from '../core/model';
import {
    cubicSegments,
    curveSegments,
    geometryPath,
    resolvePolygonCurveHandles,
    sampleGeometry,
    segmentDistance,
    translateFeature,
} from '../core/geometry';
import { MapCanvas, type CanvasActions } from './map-canvas';

vi.mock('../render/tile-renderer', () => ({
    TileRenderer: class {
        draw() {
            return Promise.resolve();
        }
        dispose() {}
    },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: { distance?: string }) =>
            key === 'scaleMeters'
                ? `${options?.distance} m`
                : key === 'scaleKilometers'
                  ? `${options?.distance} km`
                  : key,
    }),
}));

beforeEach(() => {
    class TestPointerEvent extends MouseEvent {
        pointerId: number;
        pointerType: string;
        constructor(type: string, options: PointerEventInit = {}) {
            super(type, options);
            this.pointerId = options.pointerId ?? 1;
            this.pointerType = options.pointerType ?? 'mouse';
        }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            disconnect() {}
            unobserve() {}
        }
    );
    vi.stubGlobal(
        'requestAnimationFrame',
        vi.fn(() => 1)
    );
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: vi.fn() });
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function setup(options: Partial<React.ComponentProps<typeof MapCanvas>> = {}, features: Feature[] = []) {
    const project = options.project ?? createProject();
    // Gesture fixtures below use a fixed 2× viewport, independent of the new-world overview.
    project.view.scale = 2;
    project.features = features;
    // Features supplied by callers use semantic category names as temporary layer IDs.
    features.forEach(f => {
        f.layerId = project.layers.find(l => l.category === categoryOf(f.kind, f.geometry))?.id ?? f.layerId;
    });
    const onCommit = vi.fn((change: (draft: Project) => void) => change(project));
    const ref = createRef<CanvasActions>();
    const props = {
        project,
        tool: 'road' as const,
        kind: 'road-local' as const,
        mode: 'bezier' as const,
        solo: null,
        selectedId: null,
        nodeIndex: null,
        polygonOp: 'new' as const,
        onSelect: vi.fn(),
        onNode: vi.fn(),
        onDraft: vi.fn(),
        onMessage: vi.fn(),
        onView: vi.fn(),
        onCommit,
        ...options,
    };
    const result = render(
        <StrictMode>
            <MapCanvas {...props} ref={ref} />
        </StrictMode>
    );
    let renderedProps = props;
    const update = (next: Partial<React.ComponentProps<typeof MapCanvas>>) => {
        renderedProps = { ...renderedProps, ...next };
        result.rerender(
            <StrictMode>
                <MapCanvas {...renderedProps} ref={ref} />
            </StrictMode>
        );
    };
    return {
        ...result,
        host: result.getByTestId('map-canvas'),
        project,
        onCommit,
        onSelect: props.onSelect,
        onView: props.onView,
        onDraft: props.onDraft,
        ref,
        update,
    };
}
const down = (host: Element, x: number, y: number, id = 1) =>
    fireEvent.pointerDown(host, { pointerId: id, clientX: x, clientY: y, button: 0, pointerType: 'touch' });
const up = (host: Element, x: number, y: number, id = 1) =>
    fireEvent.pointerUp(host, { pointerId: id, clientX: x, clientY: y, button: 0, pointerType: 'touch' });
const tap = (host: Element, x: number, y: number) => {
    down(host, x, y);
    up(host, x, y);
};
const hoverAt = (host: Element, x: number, y: number) => {
    fireEvent.pointerMove(host, { pointerId: 1, clientX: x, clientY: y, buttons: 0 });
    const callback = vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0];
    if (callback) act(() => callback(0));
};
const point = (x: number, y: number) => ({
    x: WORLD_ORIGIN.x + 128 + (x - 400) / 2,
    y: WORLD_ORIGIN.y + 128 + (y - 300) / 2,
});
const linePreview = (container: HTMLElement, kind = 'road-local') => {
    const path = container.querySelector(`.map-overlay .rmp-map-tile path.${kind}`);
    if (!path) throw new Error(`Expected a styled preview for ${kind}`);
    return path;
};

describe('persistent map scale', () => {
    it('shows a calibrated scale on an empty map and updates metres/kilometres with zoom', () => {
        const c = setup();
        const ruler = c.getByTestId('map-scale');
        expect(ruler).toHaveAccessibleName('mapScale: 1 km');
        expect(ruler).toHaveAttribute('data-distance-meters', '1000');
        expect(parseFloat(ruler.style.width)).toBeGreaterThan(100);
        expect(parseFloat(ruler.style.width)).toBeLessThanOrEqual(128);

        c.update({ project: { ...c.project, view: { ...c.project.view, scale: 8 } } });
        expect(ruler).toHaveAccessibleName('mapScale: 200 m');
        expect(ruler).toHaveAttribute('data-distance-meters', '200');
        expect(parseFloat(ruler.style.width)).toBeGreaterThan(90);
        expect(parseFloat(ruler.style.width)).toBeLessThanOrEqual(128);
    });

    it('keeps the ruler visible while drawing and changing tools', () => {
        const c = setup();
        tap(c.host, 300, 300);
        expect(c.onDraft).toHaveBeenLastCalledWith(true);
        expect(c.getByTestId('map-scale')).toBeVisible();
        act(() => c.ref.current!.cancel());
        c.update({ tool: 'pan' });
        expect(c.getByTestId('map-scale')).toBeVisible();
    });
});

const bezier = (): Feature => ({
    id: 'curve',
    name: '',
    kind: 'road-local',
    layerId: 'road-local',
    geometry: {
        type: 'bezier',
        anchors: [
            { ...point(300, 300), id: 'a', in: { x: 0, y: 0 }, out: { x: 0, y: 0 }, mode: 'smooth' },
            { ...point(500, 300), id: 'b', in: { x: 0, y: 0 }, out: { x: 0, y: 0 }, mode: 'smooth' },
        ],
    },
});
const selectableKinds = ['road', 'rail', 'river', 'terrain', 'building', 'text'] as const;
const selectableFeature = (kind: (typeof selectableKinds)[number]): Feature => {
    const base = { id: `selected-${kind}`, name: '', layerId: kind };
    if (kind === 'text')
        return {
            ...base,
            kind: 'label-place-major',
            geometry: { type: 'text', position: point(400, 300), text: 'City', rotation: 0 },
        };
    if (kind === 'terrain' || kind === 'building')
        return {
            ...base,
            kind: kind === 'building' ? 'building' : 'area-grass',
            geometry: {
                type: 'polygon',
                polygons: [[[point(350, 250), point(450, 250), point(450, 350), point(350, 350)].map(p => [p.x, p.y])]],
            },
        };
    return {
        ...base,
        kind: kind === 'rail' ? 'rail-metro' : kind === 'river' ? 'area-water' : 'road-local',
        geometry: { type: 'freeform', smoothing: 0, points: [point(300, 300), point(500, 300)] },
        ...(kind === 'river' ? { riverWidth: 8 } : {}),
    };
};
const firstCoordinate = (feature: Feature) => {
    const g = feature.geometry;
    if (g.type === 'text') return g.position;
    if (g.type === 'polygon') return { x: g.polygons[0][0][0][0], y: g.polygons[0][0][0][1] };
    return g.type === 'bezier' ? g.anchors[0] : g.points[0];
};
const rightPan = (target: Element, host: Element, x = 400, y = 300) => {
    fireEvent.pointerDown(target, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 2,
        buttons: 2,
        clientX: x,
        clientY: y,
    });
    fireEvent.pointerMove(host, {
        pointerId: 1,
        pointerType: 'mouse',
        button: -1,
        buttons: 2,
        clientX: x + 20,
        clientY: y + 15,
    });
    fireEvent.pointerUp(host, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 2,
        buttons: 0,
        clientX: x + 40,
        clientY: y + 30,
    });
};

describe('WASD camera panning', () => {
    it.each([
        ['W', 0, -12],
        ['a', -12, 0],
        ['s', 0, 12],
        ['d', 12, 0],
    ] as const)('moves one screen-sized step when %s is tapped at 2× zoom', (key, dx, dy) => {
        const c = setup(),
            view = c.project.view;
        fireEvent.keyDown(window, { key });
        fireEvent.keyUp(window, { key });

        expect(c.onView).toHaveBeenCalledExactlyOnceWith({ ...view, x: view.x + dx, y: view.y + dy });
        expect(cancelAnimationFrame).toHaveBeenCalled();
        expect(c.onCommit).not.toHaveBeenCalled();
    });

    it('keeps moving on animation frames until the held key is released', () => {
        const onView = vi.fn<(view: Project['view']) => void>();
        const c = setup({ onView });
        const advanceFrame = (time: number) => act(() => vi.mocked(requestAnimationFrame).mock.lastCall![0](time));

        fireEvent.keyDown(window, { key: 'd' });
        advanceFrame(16);
        advanceFrame(80);
        fireEvent.keyDown(window, { key: 'd', repeat: true });
        expect(onView).toHaveBeenCalledTimes(1);

        advanceFrame(160);
        const x = onView.mock.lastCall![0].x;
        expect(x).toBeGreaterThan(c.project.view.x + 12);
        advanceFrame(176);
        expect(onView.mock.lastCall![0].x).toBeGreaterThan(x);

        fireEvent.keyUp(window, { key: 'd' });
        expect(cancelAnimationFrame).toHaveBeenCalled();
        expect(onView).toHaveBeenCalledTimes(3);
    });

    it('keeps WASD available after using a toolbar button without taking over text or save shortcuts', () => {
        const c = setup();
        const controls = render(
            <>
                <input aria-label="Project title" />
                <div contentEditable aria-label="Rich text" />
                <button>Drawing tool</button>
            </>
        );

        expect(fireEvent.keyDown(controls.getByLabelText('Project title'), { key: 'w' })).toBe(true);
        expect(fireEvent.keyDown(controls.getByLabelText('Rich text'), { key: 'a' })).toBe(true);
        expect(fireEvent.keyDown(window, { key: 's', ctrlKey: true })).toBe(true);
        expect(fireEvent.keyDown(window, { key: 's', metaKey: true })).toBe(true);
        expect(c.onView).not.toHaveBeenCalled();

        const button = controls.getByRole('button', { name: 'Drawing tool' });
        button.focus();
        fireEvent.keyDown(button, { key: 'd' });
        fireEvent.keyUp(button, { key: 'd' });
        expect(c.onView).toHaveBeenCalledTimes(1);
    });

    it('stops a held key on window blur and blocks panning while the editor is unavailable', () => {
        const c = setup();
        fireEvent.keyDown(window, { key: 'w' });
        fireEvent.blur(window);
        expect(cancelAnimationFrame).toHaveBeenCalled();
        fireEvent.keyDown(window, { key: 'w', repeat: true });
        expect(c.onView).toHaveBeenCalledTimes(1);

        c.update({ keyboardPanEnabled: false });
        expect(fireEvent.keyDown(window, { key: 'd' })).toBe(true);
        expect(c.onView).toHaveBeenCalledTimes(1);
    });

    it('preserves a drawing draft when the camera moves with WASD', () => {
        const c = setup();
        tap(c.host, 300, 300);
        tap(c.host, 450, 350);
        fireEvent.keyDown(window, { key: 'a' });
        fireEvent.keyUp(window, { key: 'a' });

        expect(c.onView).toHaveBeenCalledTimes(1);
        expect(c.onDraft).toHaveBeenLastCalledWith(true);
        expect(c.onCommit).not.toHaveBeenCalled();

        act(() => c.ref.current!.finish());
        const geometry = c.project.features[0].geometry;
        if (geometry.type !== 'bezier') throw new Error('Expected a Bezier path');
        expect(geometry.anchors.map(({ x, y }) => ({ x, y }))).toEqual([point(300, 300), point(450, 350)]);
    });
});

describe('canvas pointer transactions', () => {
    it('keeps Space available to a focused layer preview button instead of switching the canvas to Pan', () => {
        const c = setup(),
            menu = render(<button>Layer preview</button>),
            button = menu.getByRole('button', { name: 'Layer preview' });
        button.focus();
        const event = new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true });
        fireEvent(button, event);
        expect(event.defaultPrevented).toBe(false);
        tap(c.host, 300, 300);
        expect(c.onDraft).toHaveBeenLastCalledWith(true);
    });

    it('curves through three clicks and keeps mouse preview identical to the committed automatic path', () => {
        const c = setup();
        tap(c.host, 300, 350);
        tap(c.host, 400, 220);
        fireEvent.pointerMove(c.host, { pointerId: 1, clientX: 500, clientY: 350 });
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](16));
        const preview = linePreview(c.container).getAttribute('d');
        expect(preview?.match(/C/g)).toHaveLength(2);
        tap(c.host, 500, 350);
        expect(linePreview(c.container).getAttribute('d')).toBe(preview);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        if (g.type === 'bezier') {
            expect(g.anchors.map(({ x, y }) => ({ x, y }))).toEqual([
                point(300, 350),
                point(400, 220),
                point(500, 350),
            ]);
            expect(g.anchors.every(anchor => anchor.auto === true)).toBe(true);
            expect(g.anchors[0].out.y).not.toBe(0);
            expect(geometryPath(g, { x: WORLD_ORIGIN.x + 128 - 200, y: WORLD_ORIGIN.y + 128 - 150 })).toBe(preview);
        }
    });

    it('uses the river tool group for stroked water geometry', () => {
        const project = createProject(),
            river = project.layers.find(layer => layer.category === 'river')!;
        const c = setup({ project, tool: 'river', kind: 'area-water', mode: 'freeform' });
        down(c.host, 300, 300);
        up(c.host, 450, 350);
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features[0].layerId).toBe(river.id);
        expect(c.project.features[0].kind).toBe('area-water');
    });

    it('does not draw a road through a soloed terrain group', () => {
        const project = createProject(),
            terrain = project.layers.find(layer => layer.category === 'terrain')!;
        const c = setup({ project, solo: terrain.id, mode: 'freeform' });
        down(c.host, 300, 300);
        up(c.host, 450, 350);
        expect(c.onCommit).not.toHaveBeenCalled();
    });

    it('draws in an editable soloed road group', () => {
        const project = createProject(),
            road = project.layers.find(layer => layer.category === 'road')!;
        const c = setup({ project, solo: road.id, mode: 'freeform' });
        down(c.host, 300, 300);
        up(c.host, 450, 350);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features[0].layerId).toBe(road.id);
    });

    it('keeps a released freehand stroke as draft until Finish, then commits once with its final coordinate', () => {
        const c = setup({ mode: 'freeform' });
        down(c.host, 300, 300);
        fireEvent.pointerMove(c.host, { pointerId: 1, clientX: 350, clientY: 320 });
        up(c.host, 450, 350);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features).toHaveLength(0);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        expect(g.type).toBe('freeform');
        if (g.type === 'freeform') expect(g.points.at(-1)).toEqual(point(450, 350));
    });

    it('extends the same pending freehand feature with another stroke', () => {
        const c = setup({ mode: 'freeform' }),
            firstId = '11111111-1111-4111-8111-111111111111';
        vi.spyOn(crypto, 'randomUUID')
            .mockReturnValueOnce(firstId)
            .mockReturnValue('22222222-2222-4222-8222-222222222222');
        down(c.host, 300, 300);
        up(c.host, 360, 240);
        down(c.host, 400, 360);
        up(c.host, 500, 300);
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features).toHaveLength(1);
        expect(c.project.features[0].id).toBe(firstId);
        const g = c.project.features[0].geometry;
        if (g.type === 'freeform') {
            expect(g.points[0]).toEqual(point(300, 300));
            expect(g.points).toContainEqual(point(360, 240));
            expect(g.points.at(-1)).toEqual(point(500, 300));
        }
    });

    it('cancels a pending freehand without creating history or source features', () => {
        const c = setup({ mode: 'freeform' });
        down(c.host, 300, 300);
        up(c.host, 450, 350);
        expect(c.onDraft).toHaveBeenLastCalledWith(true);
        act(() => c.ref.current!.cancel());
        act(() => c.ref.current!.finish());
        expect(c.onDraft).toHaveBeenLastCalledWith(false);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features).toHaveLength(0);
    });

    it('removes the last pending freehand point and lets draft Undo cancel when no points remain', () => {
        const c = setup({ mode: 'freeform' });
        down(c.host, 300, 300);
        fireEvent.pointerMove(c.host, { pointerId: 1, clientX: 360, clientY: 240 });
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](16));
        up(c.host, 450, 350);
        const curveCount = () =>
            c.container.querySelector('.map-overlay .rmp-map-tile path')?.getAttribute('d')?.match(/C/g)?.length ?? 0;
        expect(curveCount()).toBe(2);
        act(() => c.ref.current!.removePoint());
        expect(curveCount()).toBe(1);
        let undone = false;
        act(() => {
            undone = c.ref.current!.undoDraft();
        });
        expect(undone).toBe(true);
        expect(curveCount()).toBe(0);
        expect(c.onDraft).toHaveBeenLastCalledWith(true);
        act(() => {
            undone = c.ref.current!.undoDraft();
        });
        expect(undone).toBe(true);
        expect(c.onDraft).toHaveBeenLastCalledWith(false);
        expect(c.container.querySelector('.map-overlay .rmp-map-tile path')).toBeNull();
        act(() => {
            undone = c.ref.current!.undoDraft();
        });
        expect(undone).toBe(false);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features).toHaveLength(0);
    });

    it('flushes the final freehand sample when finishing while held and ignores the later release', () => {
        const c = setup({ mode: 'freeform' });
        down(c.host, 300, 300);
        fireEvent.pointerMove(c.host, { pointerId: 1, clientX: 450, clientY: 350 });
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        up(c.host, 500, 400);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.onDraft).toHaveBeenLastCalledWith(false);
        const g = c.project.features[0].geometry;
        if (g.type === 'freeform') expect(g.points.at(-1)).toEqual(point(450, 350));
    });

    it('cancels a held freehand and ignores pending motion and the later release', () => {
        const c = setup({ mode: 'freeform' });
        down(c.host, 300, 300);
        fireEvent.pointerMove(c.host, { pointerId: 1, clientX: 450, clientY: 350 });
        act(() => c.ref.current!.cancel());
        up(c.host, 500, 400);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features).toHaveLength(0);
        expect(c.onDraft).toHaveBeenLastCalledWith(false);
    });

    it('keeps the earlier freehand draft when a new stroke turns into a pinch', () => {
        const c = setup({ mode: 'freeform' });
        down(c.host, 300, 300);
        up(c.host, 360, 240);
        down(c.host, 440, 360);
        down(c.host, 520, 400, 2);
        up(c.host, 520, 400, 2);
        up(c.host, 440, 360);
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        if (g.type === 'freeform') expect(g.points).toEqual([point(300, 300), point(360, 240)]);
    });
    it('flushes the final dragged feature before committing a single history step', () => {
        const feature: Feature = {
            id: 'road',
            name: '',
            kind: 'road-local',
            layerId: 'road-local',
            geometry: { type: 'freeform', smoothing: 0, points: [point(300, 300), point(500, 300)] },
        };
        const original = point(300, 300),
            c = setup({ tool: 'select' }, [feature]);
        tap(c.host, 400, 300);
        c.update({ selectedId: feature.id });
        down(c.host, 400, 300);
        fireEvent.pointerMove(c.host, { pointerId: 1, clientX: 420, clientY: 315 });
        up(c.host, 440, 330);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        if (g.type === 'freeform') expect(g.points[0]).toEqual({ x: original.x + 20, y: original.y + 15 });
    });

    it.each(selectableKinds)('selects %s before allowing a later drag to move it', kind => {
        const feature = selectableFeature(kind),
            c = setup({ tool: 'select' }, [feature]),
            original = structuredClone(feature);
        down(c.host, 400, 300);
        expect(c.onSelect).toHaveBeenCalledWith(feature.id);
        // Simulate the parent rendering the newly selected ID while the first press is held.
        c.update({ selectedId: feature.id });
        fireEvent.pointerMove(c.host, { pointerId: 1, pointerType: 'touch', clientX: 430, clientY: 320 });
        up(c.host, 440, 330);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features[0].geometry).toEqual(original.geometry);
        down(c.host, 400, 300);
        fireEvent.pointerMove(c.host, { pointerId: 1, pointerType: 'touch', clientX: 420, clientY: 315 });
        up(c.host, 440, 330);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const before = firstCoordinate(original),
            after = firstCoordinate(c.project.features[0]);
        expect(after.x).toBeCloseTo(before.x + 20);
        expect(after.y).toBeCloseTo(before.y + 15);
    });

    it.each(selectableKinds)('keeps a locked selected %s immutable', kind => {
        const project = createProject(),
            feature = selectableFeature(kind);
        project.layers.find(layer => layer.category === categoryOf(feature.kind, feature.geometry))!.locked = true;
        const c = setup({ project, tool: 'select', selectedId: feature.id }, [feature]),
            original = structuredClone(feature);
        down(c.host, 400, 300);
        fireEvent.pointerMove(c.host, { pointerId: 1, clientX: 430, clientY: 320 });
        up(c.host, 440, 330);
        expect(c.onSelect).toHaveBeenCalledWith(feature.id);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features[0]).toEqual(original);
    });

    it.each(['select', 'pan', 'road', 'rail', 'river', 'terrain', 'building', 'text'] as const)(
        'right-button drag pans in %s without drawing or history',
        tool => {
            const c = setup({ tool }),
                view = { ...c.project.view };
            rightPan(c.host, c.host);
            expect(c.onView).toHaveBeenLastCalledWith({ ...view, x: view.x - 20, y: view.y - 15 });
            expect(c.onCommit).not.toHaveBeenCalled();
            expect(c.project.features).toHaveLength(0);
            expect(c.onDraft).not.toHaveBeenCalledWith(true);
        }
    );

    it('preserves an unfinished Bezier while right-button panning', () => {
        const c = setup();
        tap(c.host, 300, 350);
        tap(c.host, 400, 220);
        rightPan(c.host, c.host);
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        if (g.type === 'bezier')
            expect(g.anchors.map(({ x, y }) => ({ x, y }))).toEqual([point(300, 350), point(400, 220)]);
    });

    it('preserves unfinished polygon vertices while right-button panning', () => {
        const c = setup({ tool: 'terrain', kind: 'area-grass' });
        tap(c.host, 300, 250);
        tap(c.host, 450, 250);
        tap(c.host, 300, 400);
        rightPan(c.host, c.host);
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        if (g.type === 'polygon')
            expect(g.polygons[0][0]).toEqual([point(300, 250), point(450, 250), point(300, 400)].map(p => [p.x, p.y]));
    });

    it('pans without pinching or changing an active freehand stroke when right joins the held left button', () => {
        const c = setup({ mode: 'freeform' }),
            view = { ...c.project.view };
        fireEvent.pointerDown(c.host, {
            pointerId: 1,
            pointerType: 'mouse',
            button: 0,
            buttons: 1,
            clientX: 300,
            clientY: 300,
        });
        fireEvent.pointerMove(c.host, {
            pointerId: 1,
            pointerType: 'mouse',
            button: -1,
            buttons: 1,
            clientX: 340,
            clientY: 320,
        });
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](16));
        const before = c.container.querySelector('.map-overlay .rmp-map-tile path')?.getAttribute('d');
        expect(before).toBeTruthy();
        // Native chorded mouse buttons change button/buttons without a second pointerdown.
        fireEvent.pointerMove(c.host, {
            pointerId: 1,
            pointerType: 'mouse',
            button: 2,
            buttons: 3,
            clientX: 340,
            clientY: 320,
        });
        fireEvent.pointerMove(c.host, {
            pointerId: 1,
            pointerType: 'mouse',
            button: -1,
            buttons: 3,
            clientX: 380,
            clientY: 350,
        });
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](32));
        expect(c.onView).toHaveBeenLastCalledWith({ ...view, x: view.x - 20, y: view.y - 15 });
        expect(c.container.querySelector('.map-overlay .rmp-map-tile path')?.getAttribute('d')).toBe(before);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features).toHaveLength(0);
        // Releasing right while left remains held is another button transition, not pointerup.
        fireEvent.pointerMove(c.host, {
            pointerId: 1,
            pointerType: 'mouse',
            button: 2,
            buttons: 1,
            clientX: 380,
            clientY: 350,
        });
        fireEvent.pointerUp(c.host, {
            pointerId: 1,
            pointerType: 'mouse',
            button: 0,
            buttons: 0,
            clientX: 380,
            clientY: 350,
        });
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        if (g.type === 'freeform') expect(g.points).toEqual([point(300, 300), point(340, 320)]);
    });

    it.each(['selected-anchor-0'])('right-button pan starting on %s cannot edit the feature', targetId => {
        const feature = bezier(),
            c = setup({ tool: 'select', selectedId: feature.id }, [feature]),
            original = structuredClone(feature),
            view = { ...c.project.view };
        const target = c.getByTestId(targetId).querySelector(':scope > .node-target')!,
            circle = target.querySelector('circle')!;
        rightPan(target, c.host, Number(circle.getAttribute('cx')), Number(circle.getAttribute('cy')));
        expect(c.onView).toHaveBeenLastCalledWith({ ...view, x: view.x - 20, y: view.y - 15 });
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features[0]).toEqual(original);
    });

    it('right-button pan starting on a selected polygon vertex does not change node selection', () => {
        const feature = selectableFeature('terrain'),
            onNode = vi.fn(),
            c = setup({ tool: 'select', selectedId: feature.id, onNode }, [feature]);
        const original = structuredClone(feature),
            view = { ...c.project.view };
        onNode.mockClear();
        const target = c.container.querySelectorAll('.map-overlay .node-target')[2],
            circle = target.querySelector('circle')!;
        rightPan(target, c.host, Number(circle.getAttribute('cx')), Number(circle.getAttribute('cy')));
        expect(c.onView).toHaveBeenLastCalledWith({ ...view, x: view.x - 20, y: view.y - 15 });
        expect(onNode).not.toHaveBeenCalled();
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features[0]).toEqual(original);
    });

    it.each(['Space', 'middle'] as const)('preserves temporary %s panning in a drawing tool', gesture => {
        const c = setup({ tool: 'terrain', kind: 'area-grass' }),
            view = { ...c.project.view };
        if (gesture === 'Space') fireEvent.keyDown(window, { code: 'Space', key: ' ' });
        const button = gesture === 'middle' ? 1 : 0,
            buttons = gesture === 'middle' ? 4 : 1;
        fireEvent.pointerDown(c.host, {
            pointerId: 1,
            pointerType: 'mouse',
            button,
            buttons,
            clientX: 400,
            clientY: 300,
        });
        fireEvent.pointerMove(c.host, {
            pointerId: 1,
            pointerType: 'mouse',
            button: -1,
            buttons,
            clientX: 420,
            clientY: 315,
        });
        fireEvent.pointerUp(c.host, {
            pointerId: 1,
            pointerType: 'mouse',
            button,
            buttons: 0,
            clientX: 440,
            clientY: 330,
        });
        if (gesture === 'Space') fireEvent.keyUp(window, { code: 'Space', key: ' ' });
        expect(c.onView).toHaveBeenLastCalledWith({ ...view, x: view.x - 20, y: view.y - 15 });
        expect(c.onCommit).not.toHaveBeenCalled();
    });
    it('preserves prior pen anchors when a second finger changes the current gesture to pinch', () => {
        const c = setup();
        tap(c.host, 300, 300);
        down(c.host, 450, 320);
        down(c.host, 520, 350, 2);
        up(c.host, 520, 350, 2);
        up(c.host, 450, 320);
        tap(c.host, 500, 300);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        if (g.type === 'bezier') {
            expect(g.anchors).toHaveLength(2);
            expect(g.anchors[0].x).toBe(point(300, 300).x);
            expect(g.anchors[1].x).toBe(point(500, 300).x);
        }
    });
    it('rolls back only the polygon vertex begun by a pinch gesture', () => {
        const c = setup({ tool: 'terrain', kind: 'area-grass' });
        tap(c.host, 300, 250);
        tap(c.host, 450, 250);
        down(c.host, 450, 400);
        down(c.host, 520, 400, 2);
        up(c.host, 520, 400, 2);
        up(c.host, 450, 400);
        tap(c.host, 300, 400);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        if (g.type === 'polygon') {
            expect(g.polygons[0][0]).toHaveLength(3);
            expect(g.polygons[0][0]).not.toContainEqual([point(450, 400).x, point(450, 400).y]);
        }
    });
    it('does not create a label when the first touch becomes a pinch', () => {
        const c = setup({ tool: 'text', kind: 'label-place-major' });
        down(c.host, 300, 300);
        expect(c.onCommit).not.toHaveBeenCalled();
        down(c.host, 450, 350, 2);
        up(c.host, 450, 350, 2);
        up(c.host, 300, 300);
        expect(c.onCommit).not.toHaveBeenCalled();
        tap(c.host, 400, 300);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
    });
    it('resumes the original Bezier feature instead of creating a duplicate', () => {
        const feature = bezier();
        if (feature.geometry.type === 'bezier') {
            feature.geometry.anchors[0].out = { x: 20, y: -30 };
            feature.geometry.anchors[1].in = { x: -20, y: 30 };
            feature.geometry.anchors[1].out = { x: 15, y: 10 };
        }
        const original = structuredClone(feature),
            c = setup({ selectedId: feature.id }, [feature]);
        act(() => c.ref.current!.resume());
        tap(c.host, 550, 350);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features).toHaveLength(1);
        const g = c.project.features[0].geometry;
        if (g.type === 'bezier' && original.geometry.type === 'bezier') {
            expect(g.anchors).toHaveLength(3);
            expect(g.anchors.slice(0, 2)).toEqual(original.geometry.anchors);
            expect(g.anchors[2].auto).toBe(true);
        }
    });
    it('does not start a new path when clicking a selected control handle', () => {
        const feature = bezier(),
            c = setup({ tool: 'select', selectedId: feature.id }, [feature]);
        const handle = c.container.querySelector('.node-target')!;
        down(handle, 300, 300);
        up(c.host, 300, 300);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features).toHaveLength(1);
    });
    it('deletes one flattened polygon node without modifying the next ring', () => {
        const outer = [
                [0, 0],
                [30, 0],
                [30, 30],
                [0, 30],
            ],
            hole = [
                [10, 10],
                [10, 20],
                [20, 20],
                [20, 10],
            ];
        const feature: Feature = {
            id: 'area',
            name: '',
            kind: 'area-grass',
            layerId: 'area-grass',
            geometry: { type: 'polygon', polygons: [[outer, hole]] },
        };
        const c = setup({ tool: 'select', selectedId: feature.id, nodeIndex: 3 }, [feature]);
        act(() => c.ref.current!.removePoint());
        const g = c.project.features[0].geometry;
        if (g.type === 'polygon') {
            expect(g.polygons[0][0]).toHaveLength(3);
            expect(g.polygons[0][1]).toEqual(hole);
        }
        expect(c.onCommit).toHaveBeenCalledTimes(1);
    });
    it.each(
        (
            [
                { tool: 'road', kind: 'road-local' },
                { tool: 'rail', kind: 'rail-metro' },
                { tool: 'river', kind: 'area-water' },
            ] as const
        ).flatMap(spec => (['mouse', 'touch'] as const).map(pointerType => ({ ...spec, pointerType })))
    )('$tool $pointerType curves use only automatic position nodes', ({ tool, kind, pointerType }) => {
        const c = setup({ tool, kind });
        const event = (type: 'down' | 'move' | 'up', x: number, y: number) => {
            const value = { pointerId: 1, clientX: x, clientY: y, button: 0, pointerType };
            if (type === 'down') fireEvent.pointerDown(c.host, value);
            else if (type === 'move') fireEvent.pointerMove(c.host, value);
            else fireEvent.pointerUp(c.host, value);
        };
        event('down', 300, 350);
        event('up', 300, 350);
        event('down', 400, 220);
        const before = linePreview(c.container, kind).getAttribute('d');
        event('move', 440, 180);
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](16));
        expect(linePreview(c.container, kind).getAttribute('d')).not.toBe(before);
        expect(c.container.querySelector('.node-target')).toBeNull();
        expect(c.container.querySelector('[data-testid^="draft-anchor"],[data-testid^="draft-tangent"]')).toBeNull();
        event('up', 440, 180);
        event('down', 500, 350);
        event('up', 500, 350);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const g = c.project.features[0].geometry;
        if (g.type !== 'bezier') throw new Error('Expected a Bezier feature');
        expect(g.anchors.map(({ x, y }) => ({ x, y }))).toEqual([point(300, 350), point(400, 220), point(500, 350)]);
        expect(g.anchors.every(anchor => anchor.auto === true)).toBe(true);
        c.update({ selectedId: c.project.features[0].id });
        expect(c.container.querySelector('.node-target')).toBeNull();
        expect(c.queryByTestId('selected-curvature-line-0-0')).toBeNull();
        c.update({ tool: 'select' });
        expect(
            c.container.querySelectorAll('[data-testid^="selected-curvature-"],[data-testid^="selected-tangent-"]')
        ).toHaveLength(0);
        expect(c.container.querySelectorAll('[data-testid^="selected-anchor-"]')).toHaveLength(3);
        const anchor = c.getByTestId('selected-anchor-1');
        expect(anchor.querySelector('rect')).toBeNull();
        expect(anchor.querySelector('circle')).not.toBeNull();
        fireEvent.pointerDown(anchor.querySelector('.node-target')!, {
            pointerId: 1,
            clientX: 400,
            clientY: 220,
            button: 0,
            pointerType,
        });
        event('move', 420, 200);
        event('up', 420, 200);
        expect(c.onCommit).toHaveBeenCalledTimes(2);
        const edited = c.project.features[0].geometry;
        if (edited.type === 'bezier') {
            expect(edited.anchors.every(anchor => anchor.auto === true && anchor.mode === 'smooth')).toBe(true);
            expect(edited.anchors.map(({ x, y }) => ({ x, y }))).toEqual([
                point(300, 350),
                point(420, 200),
                point(500, 350),
            ]);
            expect(geometryPath(edited)).not.toBe(geometryPath(g));
        }
        c.update({ tool });
        expect(c.container.querySelector('.node-target')).toBeNull();
    });

    it('does not edit a selected feature when the second pinch finger lands on a position node', () => {
        const feature = bezier(),
            c = setup({ tool: 'select', selectedId: feature.id }, [feature]);
        down(c.host, 400, 300);
        const handle = c.getByTestId('selected-anchor-0').querySelector('.node-target')!;
        down(handle, 300, 300, 2);
        up(c.host, 300, 300, 2);
        up(c.host, 400, 300);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features[0]).toEqual(feature);
    });

    it('inserts a Bezier node on the previous curve and recalculates automatic curvature', () => {
        const feature = bezier();
        if (feature.geometry.type === 'bezier') {
            feature.geometry.anchors[0].out = { x: 40, y: -50 };
            feature.geometry.anchors[1].in = { x: -20, y: 30 };
        }
        const original = structuredClone(feature),
            c = setup({ tool: 'select', selectedId: feature.id, nodeIndex: 0 }, [feature]);
        act(() => c.ref.current!.insertPoint());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const before = original.geometry,
            after = c.project.features[0].geometry;
        if (before.type === 'bezier' && after.type === 'bezier') {
            expect(after.anchors).toHaveLength(3);
            const [a, b] = before.anchors,
                center = after.anchors[1];
            expect(center.x).toBeCloseTo((a.x + 3 * (a.x + a.out.x) + 3 * (b.x + b.in.x) + b.x) / 8);
            expect(center.y).toBeCloseTo((a.y + 3 * (a.y + a.out.y) + 3 * (b.y + b.in.y) + b.y) / 8);
            expect(after.anchors.every(anchor => anchor.auto === true && anchor.mode === 'smooth')).toBe(true);
            expect(geometryPath(after)).not.toMatch(/NaN|Infinity/);
        }
    });

    it.each(['mouse', 'touch'] as const)(
        'clicking a %s position node preserves the saved manual curve',
        pointerType => {
            const feature = bezier(),
                c = setup({ tool: 'select', selectedId: feature.id }, [feature]),
                original = structuredClone(feature),
                target = c.getByTestId('selected-anchor-0').querySelector('.node-target')!;
            const event = { pointerId: 1, pointerType, button: 0, clientX: 300, clientY: 300 };
            fireEvent.pointerDown(target, event);
            fireEvent.pointerUp(c.host, event);
            expect(c.onCommit).not.toHaveBeenCalled();
            expect(c.project.features[0]).toEqual(original);
        }
    );

    it('cancels a live node drag without committing its automatic-curve preview', () => {
        const feature = bezier(),
            c = setup({ tool: 'select', selectedId: feature.id }, [feature]),
            original = structuredClone(feature),
            target = c.getByTestId('selected-anchor-0').querySelector('.node-target')!;
        down(target, 300, 300);
        fireEvent.pointerMove(c.host, { pointerId: 1, pointerType: 'touch', clientX: 440, clientY: 200 });
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](16));
        expect(c.getByTestId('selected-anchor-0').querySelector('circle')).toHaveAttribute('cx', '440');
        fireEvent.pointerCancel(c.host, { pointerId: 1, pointerType: 'touch' });
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features[0]).toEqual(original);
        expect(c.getByTestId('selected-anchor-0').querySelector('circle')).toHaveAttribute('cx', '300');
    });

    it('recalculates all manually authored anchors automatically when moving a position node', () => {
        const feature = bezier();
        if (feature.geometry.type !== 'bezier') throw new Error('Expected Bezier');
        feature.geometry.anchors.forEach(anchor => {
            anchor.auto = false;
            anchor.mode = 'corner';
            anchor.in = { x: -15, y: 30 };
            anchor.out = { x: 25, y: -40 };
        });
        feature.geometry.anchors.push({
            ...point(550, 380),
            id: 'c',
            auto: false,
            mode: 'corner',
            in: { x: -50, y: 10 },
            out: { x: 20, y: 10 },
        });
        const original = structuredClone(feature.geometry),
            c = setup({ tool: 'select', selectedId: feature.id }, [feature]);
        expect(feature.geometry).toEqual(original);
        expect(
            c.container.querySelectorAll('[data-testid^="selected-curvature-"],[data-testid^="selected-tangent-"]')
        ).toHaveLength(0);
        down(c.getByTestId('selected-anchor-1').querySelector('.node-target')!, 500, 300);
        up(c.host, 460, 240);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const edited = c.project.features[0].geometry;
        if (edited.type !== 'bezier') throw new Error('Expected Bezier');
        expect(edited.anchors.map(({ x, y }) => ({ x, y }))).toEqual([
            point(300, 300),
            point(460, 240),
            point(550, 380),
        ]);
        expect(edited.anchors.every(anchor => anchor.auto === true && anchor.mode === 'smooth')).toBe(true);
        expect(edited.anchors[0].out).not.toEqual(original.anchors[0].out);
        expect(edited.anchors[2].in).not.toEqual(original.anchors[2].in);
        const middle = edited.anchors[1];
        expect(middle.in.x * middle.out.y - middle.in.y * middle.out.x).toBeCloseTo(0);
        expect(geometryPath(edited)).not.toBe(geometryPath(original));
    });

    it('keeps a straight multi-node line straight after moving and inserting nodes', () => {
        const feature = bezier();
        if (feature.geometry.type !== 'bezier') throw new Error('Expected Bezier');
        feature.geometry.anchors.forEach(anchor => {
            anchor.auto = false;
            anchor.mode = 'corner';
        });
        feature.geometry.anchors.push({
            ...point(550, 380),
            id: 'c',
            auto: false,
            mode: 'corner',
            in: { x: 0, y: 0 },
            out: { x: 0, y: 0 },
        });
        const c = setup({ tool: 'select', selectedId: feature.id, nodeIndex: 1 }, [feature]);
        down(c.getByTestId('selected-anchor-1').querySelector('.node-target')!, 500, 300);
        up(c.host, 460, 240);
        let edited = c.project.features[0].geometry;
        if (edited.type !== 'bezier') throw new Error('Expected Bezier');
        expect(edited.anchors.map(({ x, y }) => ({ x, y }))).toEqual([
            point(300, 300),
            point(460, 240),
            point(550, 380),
        ]);
        expect(
            edited.anchors.every(
                anchor => anchor.auto === false && !anchor.in.x && !anchor.in.y && !anchor.out.x && !anchor.out.y
            )
        ).toBe(true);
        c.update({ project: { ...c.project } });
        act(() => c.ref.current!.insertPoint());
        edited = c.project.features[0].geometry;
        if (edited.type !== 'bezier') throw new Error('Expected Bezier');
        expect(edited.anchors.map(({ x, y }) => ({ x, y }))).toEqual([
            point(300, 300),
            point(460, 240),
            point(505, 310),
            point(550, 380),
        ]);
        expect(
            edited.anchors.every(
                anchor => anchor.auto === false && !anchor.in.x && !anchor.in.y && !anchor.out.x && !anchor.out.y
            )
        ).toBe(true);
        expect(c.onCommit).toHaveBeenCalledTimes(2);
    });
});

describe('automatic curved polygon nodes', () => {
    const curvedArea = (reverseOuter = false): Feature => {
        const outer = [
                [250, 200],
                [550, 200],
                [550, 450],
                [250, 450],
            ],
            hole = [
                [350, 280],
                [350, 370],
                [450, 370],
                [450, 280],
            ];
        return {
            id: 'curved-area',
            name: '',
            kind: 'area-grass',
            layerId: 'terrain',
            geometry: {
                type: 'polygon',
                curve: 'bezier',
                polygons: [
                    [reverseOuter ? outer.reverse() : outer, hole].map(ring =>
                        ring.map(([x, y]) => {
                            const p = point(x, y);
                            return [p.x, p.y];
                        })
                    ),
                ],
            },
        };
    };
    const cubicPoint = (segment: ReturnType<typeof curveSegments>[number], t: number) => {
        const u = 1 - t;
        return {
            x:
                u ** 3 * segment.start.x +
                3 * u ** 2 * t * segment.c1.x +
                3 * u * t ** 2 * segment.c2.x +
                t ** 3 * segment.end.x,
            y:
                u ** 3 * segment.start.y +
                3 * u ** 2 * t * segment.c1.y +
                3 * u * t ** 2 * segment.c2.y +
                t ** 3 * segment.end.y,
        };
    };

    it.each([false, true])(
        'moves a hole node and replaces saved handles with automatic curvature with reversed outer winding %s',
        reverse => {
            const feature = curvedArea(reverse);
            if (feature.geometry.type !== 'polygon') throw new Error('Expected polygon');
            feature.geometry.curveHandles = resolvePolygonCurveHandles(feature.geometry);
            feature.geometry.curveHandles[0].forEach(ring =>
                ring.forEach(handles => {
                    handles.in = { x: -20, y: 30 };
                    handles.out = { x: 25, y: -30 };
                })
            );
            const original = structuredClone(feature.geometry),
                c = setup({ tool: 'select', selectedId: feature.id }, [feature]);
            const targets = c.container.querySelectorAll('.map-overlay .node-target');
            expect(targets).toHaveLength(8);
            expect(
                c.container.querySelectorAll('[data-testid^="selected-curvature-"],[data-testid^="selected-tangent-"]')
            ).toHaveLength(0);
            targets.forEach(target => {
                expect(target.querySelector('circle')).not.toBeNull();
                expect(target.querySelector('rect')).toBeNull();
            });
            expect(c.project.features[0].geometry).toEqual(original);
            down(targets[7], 450, 280);
            up(c.host, 474, 262);
            expect(c.onCommit).toHaveBeenCalledTimes(1);
            const edited = c.project.features[0].geometry;
            if (edited.type !== 'polygon' || original.type !== 'polygon') throw new Error('Expected polygons');
            expect(edited.polygons[0][0]).toEqual(original.polygons[0][0]);
            expect(edited.polygons[0][1].slice(0, 3)).toEqual(original.polygons[0][1].slice(0, 3));
            expect(edited.polygons[0][1][3]).toEqual([point(474, 262).x, point(474, 262).y]);
            expect(edited.curveHandles).toBeUndefined();
            expect(geometryPath(edited)).not.toBe(geometryPath(original));
            expect(geometryPath(edited)).not.toMatch(/NaN|Infinity/);
        }
    );

    it('inserts a hole closing-edge node on the previous curve and updates automatic curvature', () => {
        const feature = curvedArea(),
            original = structuredClone(feature.geometry),
            before = curveSegments(original),
            c = setup({ tool: 'select', selectedId: feature.id, nodeIndex: 7 }, [feature]);
        act(() => c.ref.current!.insertPoint());
        const edited = c.project.features[0].geometry;
        if (edited.type !== 'polygon' || original.type !== 'polygon') throw new Error('Expected polygons');
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(edited.polygons[0][0]).toEqual(original.polygons[0][0]);
        expect(edited.polygons[0][1]).toHaveLength(5);
        expect(edited.curveHandles).toBeUndefined();
        const closing = before.find(segment => segment.ring === 1 && segment.index === 3)!,
            center = cubicPoint(closing, 0.5);
        expect(edited.polygons[0][1][4][0]).toBeCloseTo(center.x);
        expect(edited.polygons[0][1][4][1]).toBeCloseTo(center.y);
        expect(geometryPath(edited)).not.toMatch(/NaN|Infinity/);
        expect(curveSegments(edited)).toHaveLength(9);
    });

    it('removes saved control handles and recalculates automatic curvature when deleting a hole vertex', () => {
        const feature = curvedArea();
        if (feature.geometry.type !== 'polygon') throw new Error('Expected polygon');
        feature.geometry.curveHandles = resolvePolygonCurveHandles(feature.geometry);
        feature.geometry.curveHandles[0][1].forEach((handles, i) => {
            handles.in = { x: -i - 1, y: i + 2 };
            handles.out = { x: i + 3, y: -i - 4 };
        });
        const original = structuredClone(feature.geometry),
            c = setup({ tool: 'select', selectedId: feature.id, nodeIndex: 5 }, [feature]);
        act(() => c.ref.current!.removePoint());
        const edited = c.project.features[0].geometry;
        if (edited.type !== 'polygon') throw new Error('Expected polygon');
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(edited.polygons[0][0]).toEqual(original.polygons[0][0]);
        expect(edited.polygons[0][1]).toEqual(original.polygons[0][1].filter((_, i) => i !== 1));
        expect(edited.curveHandles).toBeUndefined();
        expect(curveSegments(edited).filter(segment => segment.ring === 1)).toHaveLength(3);
        expect(geometryPath(edited)).not.toMatch(/NaN|Infinity/);
    });

    it.each(['closing', 'consecutive'] as const)(
        'inserts an automatic node into a ring with a repeated %s vertex',
        duplicate => {
            const feature = curvedArea();
            if (feature.geometry.type !== 'polygon') throw new Error('Expected polygon');
            const ring = feature.geometry.polygons[0][0];
            if (duplicate === 'closing') ring.push([...ring[0]]);
            else ring.splice(1, 0, [...ring[0]]);
            const nodeIndex = duplicate === 'closing' ? 3 : 0,
                before = curveSegments(feature.geometry).find(
                    segment => segment.ring === 0 && segment.index === nodeIndex
                )!,
                c = setup({ tool: 'select', selectedId: feature.id, nodeIndex }, [feature]);
            act(() => c.ref.current!.insertPoint());
            const edited = c.project.features[0].geometry;
            if (edited.type !== 'polygon') throw new Error('Expected polygon');
            const after = curveSegments(edited).filter(segment => segment.ring === 0),
                firstHalf = after.find(
                    segment => segment.start.x === before.start.x && segment.start.y === before.start.y
                )!,
                secondHalf = after.find(
                    segment => segment.start.x === firstHalf.end.x && segment.start.y === firstHalf.end.y
                )!;
            expect(after).toHaveLength(5);
            expect(edited.curveHandles).toBeUndefined();
            const center = cubicPoint(before, 0.5);
            expect(firstHalf.end.x).toBeCloseTo(center.x);
            expect(firstHalf.end.y).toBeCloseTo(center.y);
            expect(secondHalf.end.x).toBeCloseTo(before.end.x);
            expect(secondHalf.end.y).toBeCloseTo(before.end.y);
            expect(geometryPath(edited)).not.toMatch(/NaN|Infinity/);
        }
    );
});

describe('snapping, name labels and building brush integration', () => {
    it.each(['straight', 'bezier'] as const)(
        'uses the current population density when finishing a %s building',
        mode => {
            const c = setup({ tool: 'building', buildingMode: 'outline', mode, populationDensity: 'low' });
            tap(c.host, 350, 250);
            tap(c.host, 500, 270);
            c.update({ populationDensity: 'high' });
            tap(c.host, 470, 420);
            act(() => c.ref.current!.finish());

            expect(c.project.features).toHaveLength(1);
            expect(c.project.features[0]).toMatchObject({ kind: 'building', populationDensity: 'high' });
        }
    );

    it.each(selectableKinds)('snaps the first %s placement to a nearby rectangle vertex', tool => {
        const existing = selectableFeature('building');
        const kind =
            tool === 'terrain'
                ? 'area-park'
                : tool === 'text'
                  ? 'label-place-minor'
                  : tool === 'rail'
                    ? 'rail-metro'
                    : 'road-local';
        const c = setup({ tool, kind, mode: 'straight', snapEnabled: true }, [existing]);
        tap(c.host, 354, 254);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'vertex');
        if (tool !== 'text') {
            tap(c.host, 550, 270);
            if (tool === 'terrain' || tool === 'building') tap(c.host, 520, 440);
            act(() => c.ref.current!.finish());
        }
        const g = c.project.features.at(-1)!.geometry;
        const first =
            g.type === 'text'
                ? g.position
                : g.type === 'bezier'
                  ? g.anchors[0]
                  : g.type === 'polygon'
                    ? { x: g.polygons[0][0][0][0], y: g.polygons[0][0][0][1] }
                    : g.points[0];
        expect(first.x).toBe(point(350, 250).x);
        expect(first.y).toBe(point(350, 250).y);
    });

    it('keeps exact unsnapped coordinates when snapping is off', () => {
        const c = setup({ snapEnabled: false, mode: 'straight' }, [selectableFeature('building')]);
        tap(c.host, 354, 254);
        tap(c.host, 550, 350);
        act(() => c.ref.current!.finish());
        const g = c.project.features.at(-1)!.geometry;
        expect(g.type === 'bezier' && g.anchors[0]).toMatchObject(point(354, 254));
        expect(c.queryByTestId('snap-indicator')).toBeNull();
    });

    it('keeps straight-line anchors manual and collinear rather than automatically curving them', () => {
        const c = setup({ mode: 'straight' });
        tap(c.host, 250, 250);
        tap(c.host, 450, 400);
        tap(c.host, 550, 200);
        act(() => c.ref.current!.finish());
        const g = c.project.features[0].geometry;
        expect(
            g.type === 'bezier' && g.anchors.every(a => a.auto === false && !a.in.x && !a.in.y && !a.out.x && !a.out.y)
        ).toBe(true);
    });

    it('preserves curved area boundaries through finishing', () => {
        const c = setup({ tool: 'terrain', kind: 'area-grass', mode: 'bezier' });
        tap(c.host, 250, 220);
        tap(c.host, 550, 230);
        tap(c.host, 500, 430);
        tap(c.host, 280, 400);
        act(() => c.ref.current!.finish());
        const g = c.project.features[0].geometry;
        expect(g.type === 'polygon' && g.curve).toBe('bezier');
        expect(geometryPath(g)).toContain('C');
    });

    it('drags a name label independently of its object on the first gesture', () => {
        const feature = selectableFeature('building');
        feature.name = 'Library';
        feature.labels = [{ id: 'name', position: point(400, 300), rotation: 0 }];
        const before = structuredClone(feature.geometry);
        const c = setup({ tool: 'select' }, [feature]);
        down(c.host, 400, 300);
        up(c.host, 460, 340);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features[0].geometry).toEqual(before);
        expect(c.project.features[0].labels![0].position).toEqual(point(460, 340));
    });

    it('right-clicks a name away without deleting the object or other copies', () => {
        const feature = selectableFeature('building');
        feature.name = 'Library';
        feature.labels = [
            { id: 'one', position: point(400, 300), rotation: 0 },
            { id: 'two', position: point(520, 400), rotation: 0 },
        ];
        const c = setup({ tool: 'select' }, [feature]);
        fireEvent.pointerDown(c.host, { pointerId: 1, clientX: 400, clientY: 300, button: 2, buttons: 2 });
        expect(c.project.features).toHaveLength(1);
        expect(c.project.features[0].labels!.map(label => label.id)).toEqual(['two']);
        expect(c.onView).not.toHaveBeenCalled();
    });

    it('right-clicks standalone text to delete it', () => {
        const c = setup({ tool: 'select' }, [selectableFeature('text')]);
        fireEvent.pointerDown(c.host, { pointerId: 1, clientX: 400, clientY: 300, button: 2, buttons: 2 });
        expect(c.project.features).toHaveLength(0);
    });

    it('commits a dragged building brush stroke as one undoable edit', () => {
        const c = setup({
            tool: 'building',
            buildingMode: 'brush',
            mode: 'straight',
            buildingSize: 'small',
            brushSize: 'medium',
            populationDensity: 'low',
        });
        down(c.host, 350, 300);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.container.querySelector('.rmp-map-tile path.building')).not.toBeNull();
        up(c.host, 450, 300);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features.length).toBeGreaterThan(15);
        expect(c.project.features.every(feature => feature.kind === 'building')).toBe(true);
        expect(c.project.features.every(feature => feature.populationDensity === 'low')).toBe(true);
    });

    it('cancels building brush previews without leaving objects or history', () => {
        const c = setup({ tool: 'building', buildingMode: 'brush', mode: 'straight' });
        down(c.host, 400, 300);
        act(() => c.ref.current!.cancel());
        up(c.host, 450, 330);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features).toHaveLength(0);
    });

    it('rolls a building brush preview back when a second finger begins a pinch', () => {
        const c = setup({ tool: 'building', buildingMode: 'brush', mode: 'straight' });
        down(c.host, 350, 300);
        down(c.host, 450, 300, 2);
        up(c.host, 450, 300, 2);
        up(c.host, 350, 300);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features).toHaveLength(0);
    });
});

it('absorbs draft Undo during a building brush without undoing committed project history', () => {
    const c = setup({ tool: 'building', buildingMode: 'brush', mode: 'straight' });
    down(c.host, 400, 300);
    let consumed = false;
    act(() => {
        consumed = c.ref.current!.undoDraft();
    });
    expect(consumed).toBe(true);
    up(c.host, 460, 320);
    expect(c.onCommit).not.toHaveBeenCalled();
    expect(c.project.features).toHaveLength(0);
});

it('snaps the actual dragged node when the press starts off-center in its hit target', () => {
    const source = bezier(),
        target = selectableFeature('building');
    const c = setup({ tool: 'select', selectedId: source.id, snapEnabled: true }, [source, target]);
    const handle = c.getByTestId('selected-anchor-0').lastElementChild!;
    down(handle, 308, 306);
    up(c.host, 358, 256);
    const g = c.project.features[0].geometry;
    expect(g.type === 'bezier' && g.anchors[0]).toMatchObject(point(350, 250));
});

it('changes brush placement density without changing building size or brush area', () => {
    const counts = [];
    for (const brushDensity of ['low', 'medium', 'high'] as const) {
        const c = setup({
            tool: 'building',
            buildingMode: 'brush',
            mode: 'straight',
            buildingSize: 'small',
            brushSize: 'medium',
            brushDensity,
        });
        tap(c.host, 400, 300);
        counts.push(c.project.features.length);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        c.unmount();
    }
    expect(counts[0]).toBeLessThan(counts[1]);
    expect(counts[1]).toBeLessThan(counts[2]);
});

const buildingAt = (id: string, x: number, y: number): Feature => ({
    ...translateFeature(selectableFeature('building'), (x - 400) / 2, (y - 300) / 2),
    id,
});
function sampledMove(host: Element, x: number, y: number) {
    fireEvent.pointerMove(host, { pointerId: 1, clientX: x, clientY: y, buttons: 1 });
    const callback = vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0];
    if (callback) act(() => callback(0));
}

describe('parallel snapping while drawing', () => {
    const target = (): Feature => ({
        id: 'parallel-target',
        name: '',
        kind: 'road-local',
        layerId: 'road',
        geometry: { type: 'freeform', smoothing: 0, points: [point(220, 300), point(620, 300)] },
    });

    const previewOffset = (project: Project) => ({ x: project.view.x - 200, y: project.view.y - 150 });

    it('keeps a pending freehand preview following the cursor without snapping or authoring hover points', () => {
        const c = setup({ mode: 'freeform', snapEnabled: false });
        down(c.host, 240, 180);
        up(c.host, 300, 210);
        hoverAt(c.host, 450, 260);
        expect(linePreview(c.container)).toHaveAttribute(
            'd',
            geometryPath(
                { type: 'freeform', smoothing: 0.65, points: [point(240, 180), point(300, 210), point(450, 260)] },
                previewOffset(c.project)
            )
        );
        expect(c.container.querySelector('.map-overlay > path')).toBeNull();
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());
        const geometry = c.project.features[0].geometry;
        expect(geometry.type === 'freeform' && geometry.points).toEqual([point(240, 180), point(300, 210)]);
    });

    it('keeps the freehand cursor preview when leaving a parallel snap and switching snapping off', () => {
        const c = setup({ mode: 'freeform', snapEnabled: true }, [target()]);
        down(c.host, 240, 180);
        up(c.host, 300, 210);
        hoverAt(c.host, 550, 297);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
        expect(linePreview(c.container).getAttribute('d')).toContain('C');
        hoverAt(c.host, 550, 220);
        expect(c.queryByTestId('snap-indicator')).toBeNull();
        expect(linePreview(c.container)).toHaveAttribute(
            'd',
            geometryPath(
                { type: 'freeform', smoothing: 0.65, points: [point(240, 180), point(300, 210), point(550, 220)] },
                previewOffset(c.project)
            )
        );
        c.update({ snapEnabled: false });
        hoverAt(c.host, 500, 250);
        expect(linePreview(c.container)).toHaveAttribute(
            'd',
            geometryPath(
                { type: 'freeform', smoothing: 0.65, points: [point(240, 180), point(300, 210), point(500, 250)] },
                previewOffset(c.project)
            )
        );
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        expect(geometry.type === 'freeform' && geometry.points).toEqual([point(240, 180), point(300, 210)]);
    });

    it.each(['straight', 'bezier'] as const)(
        'keeps the %s cursor preview across parallel snap acquisition and loss',
        mode => {
            const c = setup({ mode, snapEnabled: true }, [target()]);
            tap(c.host, 240, 180);
            tap(c.host, 300, 210);
            hoverAt(c.host, 550, 297);
            expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
            const snappedPath = linePreview(c.container).getAttribute('d');
            hoverAt(c.host, 550, 220);
            expect(c.queryByTestId('snap-indicator')).toBeNull();
            const previewPath = linePreview(c.container).getAttribute('d');
            expect(previewPath).not.toBe(snappedPath);
            expect(previewPath).not.toMatch(/NaN|Infinity/);
            expect(c.onCommit).not.toHaveBeenCalled();
            act(() => c.ref.current!.finish());
            const geometry = c.project.features.at(-1)!.geometry;
            expect(geometry.type === 'bezier' && geometry.anchors).toHaveLength(2);
            expect(geometry.type === 'bezier' && geometry.anchors.at(-1)).toMatchObject(point(300, 210));
        }
    );

    it.each(['straight', 'bezier'] as const)('previews and commits the same parallel lead-in in %s mode', mode => {
        const c = setup({ mode, snapEnabled: true }, [target()]);
        tap(c.host, 240, 180);
        sampledMove(c.host, 550, 297);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
        expect(c.getByTestId('parallel-snap-guide')).toBeInTheDocument();
        expect(c.onCommit).not.toHaveBeenCalled();
        const previewPath = linePreview(c.container).getAttribute('d');
        tap(c.host, 550, 297);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const geometry = c.project.features.at(-1)!.geometry;
        if (geometry.type !== 'bezier') throw new Error('Expected line anchors');
        expect(geometry.anchors).toHaveLength(3);
        expect(geometry.anchors.at(-1)).toMatchObject(point(550, 297));
        expect(geometry.anchors.at(-2)!.y).toBe(point(550, 297).y);
        const offset = { x: c.project.view.x - 200, y: c.project.view.y - 150 };
        expect(geometryPath(geometry, offset)).toBe(previewPath);
        const parallel = cubicSegments(geometry).at(-1)!;
        expect(parallel.start.y).toBe(parallel.end.y);
        expect(parallel.c1.y).toBeCloseTo(parallel.end.y, 6);
        expect(parallel.c2.y).toBeCloseTo(parallel.end.y, 6);
        if (mode === 'straight')
            expect(geometry.anchors.every(a => !a.auto && !a.in.x && !a.in.y && !a.out.x && !a.out.y)).toBe(true);
        else expect(parallel.c1.x).toBeGreaterThan(parallel.start.x);
    });

    it('keeps hovering transition points out of the authored draft', () => {
        const c = setup({ snapEnabled: true }, [target()]);
        tap(c.host, 240, 180);
        tap(c.host, 300, 210);
        sampledMove(c.host, 550, 297);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        expect(geometry.type === 'bezier' && geometry.anchors).toHaveLength(2);
    });

    it.each([
        ['rail', 'rail-metro', 296.8],
        ['river', 'area-water', 287],
    ] as const)('leaves width-aware clearance for a new %s', (tool, kind, y) => {
        const c = setup({ tool, kind, snapEnabled: true }, [target()]);
        tap(c.host, 240, 180);
        sampledMove(c.host, 550, y);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
        tap(c.host, 550, y);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        if (geometry.type !== 'bezier') throw new Error('Expected line anchors');
        expect(geometry.anchors.at(-1)!.y).toBeCloseTo(point(550, y).y);
        expect(geometry.anchors).toHaveLength(3);
    });

    it('retains the ordinary connection when the cursor touches the existing line', () => {
        const c = setup({ snapEnabled: true }, [target()]);
        tap(c.host, 240, 180);
        sampledMove(c.host, 550, 300);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'edge');
        tap(c.host, 550, 300);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        expect(geometry.type === 'bezier' && geometry.anchors).toHaveLength(2);
        expect(geometry.type === 'bezier' && geometry.anchors.at(-1)).toMatchObject(point(550, 300));
    });

    it('does not insert transition points when automatic snapping is disabled', () => {
        const c = setup({ snapEnabled: false }, [target()]);
        tap(c.host, 240, 180);
        sampledMove(c.host, 550, 296);
        expect(c.queryByTestId('snap-indicator')).toBeNull();
        tap(c.host, 550, 296);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        expect(geometry.type === 'bezier' && geometry.anchors).toHaveLength(2);
        expect(geometry.type === 'bezier' && geometry.anchors.at(-1)).toMatchObject(point(550, 296));
    });

    it('keeps short freehand samples in the parallel lane and preserves its final tangent', () => {
        const c = setup({ mode: 'freeform', snapEnabled: true }, [target()]);
        down(c.host, 240, 180);
        sampledMove(c.host, 450, 297);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
        for (const x of [452, 454, 456, 458, 460]) {
            sampledMove(c.host, x, 297);
            expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
        }
        up(c.host, 462, 297);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        if (geometry.type !== 'freeform') throw new Error('Expected freehand points');
        for (const p of geometry.points.slice(1)) expect(p.y).toBeCloseTo(point(450, 297).y, 6);
        const parallel = cubicSegments(geometry).at(-1)!;
        expect(parallel.c1.y).toBeCloseTo(parallel.end.y, 6);
        expect(parallel.c2.y).toBeCloseTo(parallel.end.y, 6);
    });

    it('preserves a freehand transition when extending and simplifying another stroke', () => {
        const c = setup({ mode: 'freeform', snapEnabled: true }, [target()]);
        down(c.host, 240, 180);
        up(c.host, 450, 297);
        down(c.host, 470, 297);
        up(c.host, 550, 297);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        if (geometry.type !== 'freeform') throw new Error('Expected freehand points');
        // The lead-in and its midpoint survive repeated stroke simplification.
        expect(geometry.points.length).toBeGreaterThanOrEqual(6);
        for (const p of geometry.points.slice(1)) expect(p.y).toBeCloseTo(point(450, 297).y, 6);
        const segments = cubicSegments(geometry);
        for (const segment of segments.slice(2)) {
            expect(segment.c1.y).toBeCloseTo(segment.end.y, 6);
            expect(segment.c2.y).toBeCloseTo(segment.end.y, 6);
        }
    });

    it.each(['hidden', 'solo'] as const)('excludes a target in a %s layer from parallel snapping', visibility => {
        const existing = { ...target(), kind: 'rail-metro' as const };
        const project = createProject();
        const road = project.layers.find(layer => layer.category === 'road')!;
        if (visibility === 'hidden') project.layers.find(layer => layer.category === 'rail')!.visible = false;
        const c = setup({ project, snapEnabled: true, solo: visibility === 'solo' ? road.id : null }, [existing]);
        tap(c.host, 240, 180);
        sampledMove(c.host, 550, 296.8);
        expect(c.queryByTestId('snap-indicator')).toBeNull();
        tap(c.host, 550, 296.8);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        expect(geometry.type === 'bezier' && geometry.anchors).toHaveLength(2);
    });

    it('discards a parallel transition when the placement becomes a pinch', () => {
        const c = setup({ snapEnabled: true }, [target()]);
        tap(c.host, 240, 180);
        down(c.host, 550, 297);
        down(c.host, 600, 350, 2);
        up(c.host, 600, 350, 2);
        up(c.host, 550, 297);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(c.project.features).toHaveLength(1);
    });
});

describe('starting and continuing parallel lines', () => {
    const target = (): Feature => ({
        id: 'followed-road',
        name: '',
        kind: 'road-local',
        layerId: 'road',
        geometry: { type: 'freeform', smoothing: 0, points: [point(260, 320), point(620, 320)] },
    });
    const hoverAt = (host: Element, x: number, y: number) => {
        fireEvent.pointerMove(host, { pointerId: 1, clientX: x, clientY: y, buttons: 0 });
        const callback = vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0];
        if (callback) act(() => callback(0));
    };
    const offset = (project: Project) => ({ x: project.view.x - 200, y: project.view.y - 150 });
    const distanceToTarget = (p: { x: number; y: number }, geometry: Feature['geometry']) => {
        const samples = sampleGeometry(geometry, 0.05);
        return Math.min(...samples.slice(1).map((b, i) => segmentDistance(p, samples[i], b)));
    };

    it.each(
        (
            [
                ['road', 'road-local', 3],
                ['rail', 'rail-metro', 3.2],
                ['river', 'area-water', 13],
            ] as const
        ).flatMap(([tool, kind, gap]) =>
            (['interior', 'endpoint'] as const).map(position => ({ tool, kind, gap, position }))
        )
    )('starts a $tool beside a target $position before the first click', ({ tool, kind, gap, position }) => {
        const c = setup({ tool, kind, mode: 'bezier', snapEnabled: true }, [target()]);
        const x = position === 'endpoint' ? 260 : 400,
            y = 320 - gap;
        hoverAt(c.host, x, y);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
        expect(c.getByTestId('parallel-snap-guide')).toBeInTheDocument();
        expect(c.onDraft).toHaveBeenLastCalledWith(false);
        expect(c.onCommit).not.toHaveBeenCalled();
        tap(c.host, x, y);
        tap(c.host, 570, y);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        if (geometry.type !== 'bezier') throw new Error('Expected line anchors');
        expect(geometry.anchors[0].x).toBeCloseTo(point(x, y).x, 6);
        expect(geometry.anchors[0].y).toBeCloseTo(point(x, y).y, 6);
        expect(geometry.anchors.at(-1)!.y).toBeCloseTo(point(570, y).y, 6);
    });

    it('continues the original line from the exact endpoint instead of starting a parallel line', () => {
        const existing = target();
        const c = setup({ snapEnabled: true }, [existing]);
        hoverAt(c.host, 260, 320);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'continuation');
        tap(c.host, 260, 320);
        tap(c.host, 225, 220);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).toHaveBeenCalledOnce();
        expect(c.project.features).toHaveLength(1);
        const feature = c.project.features[0];
        expect(feature.id).toBe(existing.id);
        const segments = cubicSegments(feature.geometry);
        expect(segments).toHaveLength(2);
        expect(segments[0]).toMatchObject({ start: point(225, 220), end: point(260, 320) });
        expect(segments[1]).toMatchObject({ start: point(260, 320), end: point(620, 320) });
    });

    it('starts a curve parallel to the first snapped point when the next point leaves the target', () => {
        const c = setup({ mode: 'bezier', snapEnabled: true }, [target()]);
        tap(c.host, 300, 317);
        tap(c.host, 420, 220);
        act(() => c.ref.current!.finish());
        const segment = cubicSegments(c.project.features.at(-1)!.geometry)[0];
        expect(segment.start.x).toBeCloseTo(point(300, 317).x, 6);
        expect(segment.start.y).toBeCloseTo(point(300, 317).y, 6);
        expect(segment.c1.y).toBeCloseTo(segment.start.y, 6);
        const handleLength = Math.hypot(segment.c1.x - segment.start.x, segment.c1.y - segment.start.y),
            chordLength = Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y);
        expect(segment.c1.x).toBeGreaterThan(segment.start.x);
        expect(handleLength).toBeLessThanOrEqual(chordLength / 3 + 1e-6);
    });

    it.each(['straight', 'bezier'] as const)(
        'follows a target bend throughout a consecutive parallel interval in %s mode',
        mode => {
            const existing = target();
            existing.geometry = {
                type: 'freeform',
                smoothing: 0,
                points: [point(260, 320), point(460, 320), point(460, 180)],
            };
            const c = setup({ mode, snapEnabled: true }, [existing]);
            tap(c.host, 300, 317);
            hoverAt(c.host, 457, 220);
            expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
            const preview = linePreview(c.container).getAttribute('d');
            expect(c.onCommit).not.toHaveBeenCalled();
            tap(c.host, 457, 220);
            act(() => c.ref.current!.finish());
            const geometry = c.project.features.at(-1)!.geometry;
            if (geometry.type !== 'bezier') throw new Error('Expected line anchors');
            expect(geometryPath(geometry, offset(c.project))).toBe(preview);
            expect(geometry.anchors.length).toBeGreaterThan(2);
            expect(
                geometry.anchors.some(a => Math.hypot(a.x - point(457, 317).x, a.y - point(457, 317).y) < 0.05)
            ).toBe(true);
            for (const p of sampleGeometry(geometry, 0.5))
                expect(distanceToTarget(p, existing.geometry)).toBeCloseTo(1.5, 3);
        }
    );

    it('follows a bowed target instead of cutting across its chord between parallel placements', () => {
        const existing = target();
        existing.geometry = {
            type: 'bezier',
            anchors: [
                { ...point(260, 360), id: 'left', in: { x: 0, y: 0 }, out: { x: 0, y: -120 }, mode: 'corner' },
                { ...point(600, 360), id: 'right', in: { x: 0, y: -120 }, out: { x: 0, y: 0 }, mode: 'corner' },
            ],
        };
        const normalLength = Math.hypot(382.5, 360),
            dx = (360 / normalLength) * 3,
            dy = (382.5 / normalLength) * 3;
        const c = setup({ mode: 'bezier', snapEnabled: true }, [existing]);
        tap(c.host, 313.125 - dx, 225 - dy);
        hoverAt(c.host, 546.875 + dx, 225 - dy);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
        const preview = linePreview(c.container).getAttribute('d');
        tap(c.host, 546.875 + dx, 225 - dy);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        expect(geometryPath(geometry, offset(c.project))).toBe(preview);
        const samples = sampleGeometry(geometry, 0.5);
        expect(Math.min(...samples.map(p => p.y))).toBeLessThan(point(430, 190).y);
        for (const p of samples) {
            const distance = distanceToTarget(p, existing.geometry);
            expect(distance).toBeGreaterThan(1.4);
            expect(distance).toBeLessThan(1.6);
        }
    });

    it('keeps freehand route vertices through stroke simplification around the same target bend', () => {
        const existing = target();
        existing.geometry = {
            type: 'freeform',
            smoothing: 0,
            points: [point(260, 320), point(460, 320), point(460, 180)],
        };
        const c = setup({ mode: 'freeform', snapEnabled: true }, [existing]);
        down(c.host, 300, 317);
        up(c.host, 457, 220);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        expect(geometry.type).toBe('freeform');
        for (const p of sampleGeometry(geometry, 0.5))
            expect(Math.abs(distanceToTarget(p, existing.geometry) - 1.5)).toBeLessThan(0.04);
    });

    it('undoes a routed placement together and can continue again from the previous snapped point', () => {
        const existing = target();
        existing.geometry = {
            type: 'freeform',
            smoothing: 0,
            points: [point(260, 320), point(460, 320), point(460, 180)],
        };
        const c = setup({ mode: 'bezier', snapEnabled: true }, [existing]);
        tap(c.host, 300, 317);
        tap(c.host, 457, 220);
        let consumed = false;
        act(() => {
            consumed = c.ref.current!.undoDraft();
        });
        expect(consumed).toBe(true);
        expect(c.onCommit).not.toHaveBeenCalled();
        expect(linePreview(c.container).getAttribute('d')).not.toContain('C');
        hoverAt(c.host, 457, 240);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'parallel');
        tap(c.host, 457, 240);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        if (geometry.type !== 'bezier') throw new Error('Expected line anchors');
        expect(geometry.anchors.at(-1)!.x).toBeCloseTo(point(457, 240).x, 6);
        expect(geometry.anchors.at(-1)!.y).toBeCloseTo(point(457, 240).y, 6);
        expect(geometry.anchors.every(a => a.y >= point(457, 240).y - 1e-6)).toBe(true);
        for (const p of sampleGeometry(geometry, 0.5))
            expect(distanceToTarget(p, existing.geometry)).toBeCloseTo(1.5, 3);
    });

    it('does not commit an unplaced continuation along a snapped target', () => {
        const c = setup({ snapEnabled: true }, [target()]);
        tap(c.host, 300, 317);
        tap(c.host, 400, 317);
        hoverAt(c.host, 570, 317);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        if (geometry.type !== 'bezier') throw new Error('Expected line anchors');
        expect(geometry.anchors.at(-1)!.x).toBeCloseTo(point(400, 317).x, 6);
        expect(geometry.anchors.at(-1)!.y).toBeCloseTo(point(400, 317).y, 6);
        expect(geometry.anchors.every(a => a.x <= point(400, 317).x)).toBe(true);
    });

    it('keeps raw first and next placement when snapping is disabled', () => {
        const c = setup({ snapEnabled: false }, [target()]);
        tap(c.host, 300, 316);
        tap(c.host, 570, 316);
        act(() => c.ref.current!.finish());
        const geometry = c.project.features.at(-1)!.geometry;
        if (geometry.type !== 'bezier') throw new Error('Expected line anchors');
        expect(geometry.anchors.map(a => ({ x: a.x, y: a.y }))).toEqual([point(300, 316), point(570, 316)]);
    });
});

describe('continuing existing lines at an endpoint', () => {
    it.each([
        ['rail', 'rail-national', 'straight'],
        ['river', 'area-water', 'freeform'],
    ] as const)('shows a blue endpoint and extends the original %s', (tool, kind, mode) => {
        const existing = {
            ...selectableFeature(tool),
            name: 'Original route',
            ...(tool === 'river' ? { riverWidth: 19 } : {}),
            labels: [{ id: 'route-name', position: point(400, 285), rotation: 0 }],
        };
        const c = setup({ tool, kind, mode, snapEnabled: true }, [existing]);
        hoverAt(c.host, 501, 300);
        const indicator = c.getByTestId('snap-indicator');
        expect(indicator).toHaveAttribute('data-snap-type', 'continuation');
        expect(indicator.querySelector('circle[stroke="#2563eb"]')).toHaveAttribute('cx', '500');
        expect(c.onDraft).toHaveBeenLastCalledWith(false);
        down(c.host, 501, 300);
        if (mode === 'freeform') up(c.host, 620, 385);
        else {
            up(c.host, 501, 300);
            tap(c.host, 620, 385);
        }
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());

        expect(c.onCommit).toHaveBeenCalledOnce();
        expect(c.project.features).toHaveLength(1);
        const feature = c.project.features[0];
        expect(feature).toMatchObject({
            id: existing.id,
            layerId: existing.layerId,
            kind: existing.kind,
            name: existing.name,
            labels: existing.labels,
            ...(tool === 'river' ? { riverWidth: 19 } : {}),
        });
        const segments = cubicSegments(feature.geometry);
        expect(segments).toHaveLength(2);
        expect(segments[0]).toMatchObject({ start: point(300, 300), end: point(500, 300) });
        expect(segments[1]).toMatchObject({ start: point(500, 300), end: point(620, 385) });
    });

    it.each(['cancel', 'finish without extending', 'undo'] as const)(
        'leaves the original line untouched on %s',
        action => {
            const existing = bezier();
            const c = setup({ snapEnabled: true }, [existing]);
            const original = structuredClone(existing);
            hoverAt(c.host, 500, 300);
            expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'continuation');
            tap(c.host, 500, 300);
            if (action !== 'finish without extending') tap(c.host, 610, 385);
            act(() => {
                if (action === 'cancel') c.ref.current!.cancel();
                if (action === 'undo') expect(c.ref.current!.undoDraft()).toBe(true);
                c.ref.current!.finish();
            });
            expect(c.onCommit).not.toHaveBeenCalled();
            expect(c.project.features).toEqual([original]);
            expect(c.onDraft).toHaveBeenLastCalledWith(false);
        }
    );

    it('does not treat a stationary freehand click near the snapped end as an extension', () => {
        const existing = selectableFeature('road');
        const c = setup({ mode: 'freeform', snapEnabled: true }, [existing]);
        hoverAt(c.host, 504, 300);
        expect(c.getByTestId('snap-indicator')).toHaveAttribute('data-snap-type', 'continuation');
        tap(c.host, 504, 300);
        act(() => c.ref.current!.finish());
        expect(c.onCommit).not.toHaveBeenCalled();
    });

    it('preserves the original freehand points and editable smoothing in the same mode', () => {
        const existing = selectableFeature('road');
        existing.geometry = {
            type: 'freeform',
            smoothing: 0.83,
            points: [point(300, 300), point(400, 260), point(500, 300)],
        };
        const c = setup({ mode: 'freeform', snapEnabled: true }, [existing]);
        down(c.host, 500, 300);
        up(c.host, 620, 385);
        act(() => c.ref.current!.finish());

        expect(c.onCommit).toHaveBeenCalledOnce();
        expect(c.project.features).toHaveLength(1);
        expect(c.project.features[0].geometry).toEqual({
            type: 'freeform',
            smoothing: 0.83,
            points: [point(300, 300), point(400, 260), point(500, 300), point(620, 385)],
        });
    });

    it.each([
        'snapping is disabled',
        'the layer is locked',
        'drawing a different tool',
        'hovering an interior node',
    ] as const)('does not offer continuation when %s', condition => {
        const project = createProject();
        const existing = bezier();
        if (condition === 'the layer is locked') project.layers.find(layer => layer.category === 'road')!.locked = true;
        if (condition === 'hovering an interior node' && existing.geometry.type === 'bezier')
            existing.geometry.anchors.splice(1, 0, {
                ...existing.geometry.anchors[0],
                ...point(400, 300),
                id: 'middle',
            });
        const c = setup(
            {
                project,
                snapEnabled: condition !== 'snapping is disabled',
                ...(condition === 'drawing a different tool' ? { tool: 'rail', kind: 'rail-metro' } : {}),
            },
            [existing]
        );
        hoverAt(c.host, condition === 'hovering an interior node' ? 400 : 500, 300);
        expect(c.queryByTestId('snap-indicator')?.getAttribute('data-snap-type')).not.toBe('continuation');
    });
});

describe('line previews at owned plot boundaries', () => {
    it.each([
        ['road', 'road-local'],
        ['rail', 'rail-metro'],
        ['river', 'area-water'],
    ] as const)('clips the styled %s draft to the owned plot without an extra guide', (tool, kind) => {
        const project = createProject();
        project.tiles = [{ x: WORLD_ORIGIN.x / 256, y: WORLD_ORIGIN.y / 256 }];
        const c = setup({ project, tool, kind, mode: 'bezier', snapEnabled: true });
        // The left edge of this single plot is x=144 in the fixed 2x viewport.
        tap(c.host, 144.2, 250);
        tap(c.host, 144.4, 300);
        const beforeHover = linePreview(c.container, kind).getAttribute('d');
        fireEvent.pointerMove(c.host, { pointerId: 1, clientX: 64, clientY: 350, buttons: 0 });
        const callback = vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0];
        if (callback) act(() => callback(0));

        const paintedFeature = linePreview(c.container, kind);
        expect(paintedFeature.getAttribute('d')).not.toBe(beforeHover);
        expect(paintedFeature.closest('[clip-path]')).toHaveAttribute('clip-path', 'url(#owned-clip)');
        expect(c.container.querySelector('.map-overlay > path')).toBeNull();
        expect(c.onDraft).toHaveBeenLastCalledWith(true);
        expect(c.onCommit).not.toHaveBeenCalled();

        act(() => c.ref.current!.finish());
        const geometry = c.project.features[0].geometry;
        expect(geometry.type === 'bezier' && geometry.anchors).toHaveLength(2);
        expect(geometry.type === 'bezier' && geometry.anchors.at(-1)).toMatchObject(point(144.4, 300));
    });
});

describe('changing drawing styles', () => {
    it.each([
        ['road', 'road-local', 'road-arterial'],
        ['rail', 'rail-metro', 'rail-national'],
    ] as const)('restyles the active %s line and keeps its placed points', (tool, kind, nextKind) => {
        const c = setup({ tool, kind });
        tap(c.host, 300, 300);
        tap(c.host, 400, 240);
        const path = linePreview(c.container, kind).getAttribute('d');

        c.update({ kind: nextKind });

        expect(linePreview(c.container, nextKind)).toHaveAttribute('d', path);
        expect(c.container.querySelector(`.map-overlay path.${kind}`)).toBeNull();
        expect(c.onDraft).toHaveBeenLastCalledWith(true);
        expect(c.onCommit).not.toHaveBeenCalled();
        tap(c.host, 500, 300);
        act(() => c.ref.current!.finish());

        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const feature = c.project.features[0];
        expect(feature.kind).toBe(nextKind);
        expect(feature.geometry.type === 'bezier' && feature.geometry.anchors.map(({ x, y }) => ({ x, y }))).toEqual([
            point(300, 300),
            point(400, 240),
            point(500, 300),
        ]);
    });

    it('restyles a terrain draft in its original layer', () => {
        const c = setup({ tool: 'terrain', kind: 'area-park' });
        const terrainLayer = c.project.layers.find(layer => layer.category === 'terrain')!;
        tap(c.host, 300, 250);
        tap(c.host, 500, 250);
        tap(c.host, 500, 400);
        const path = linePreview(c.container, 'area-park').getAttribute('d');

        c.update({ kind: 'area-water' });

        expect(linePreview(c.container, 'area-water')).toHaveAttribute('d', path);
        expect(c.container.querySelector('.map-overlay path.area-park')).toBeNull();
        expect(c.onCommit).not.toHaveBeenCalled();
        tap(c.host, 300, 400);
        act(() => c.ref.current!.finish());

        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features[0]).toMatchObject({ kind: 'area-water', layerId: terrainLayer.id });
        const geometry = c.project.features[0].geometry;
        expect(geometry.type === 'polygon' && geometry.polygons[0][0]).toEqual(
            [point(300, 250), point(500, 250), point(500, 400), point(300, 400)].map(({ x, y }) => [x, y])
        );
    });

    it('places pending text in the current style', () => {
        const c = setup({ tool: 'text', kind: 'label-place-minor' });
        down(c.host, 300, 300);
        c.update({ kind: 'label-place-major' });
        expect(c.onCommit).not.toHaveBeenCalled();
        up(c.host, 300, 300);

        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features[0]).toMatchObject({
            kind: 'label-place-major',
            geometry: { type: 'text', position: point(300, 300) },
        });
    });

    it('redraws the active line as a Bézier or straight path without dropping its nodes', () => {
        const c = setup({ mode: 'straight' });
        tap(c.host, 300, 350);
        tap(c.host, 400, 220);
        tap(c.host, 500, 350);
        const straightPath = linePreview(c.container).getAttribute('d');

        c.update({ mode: 'bezier' });
        expect(linePreview(c.container).getAttribute('d')).not.toBe(straightPath);
        c.update({ mode: 'straight' });
        expect(linePreview(c.container)).toHaveAttribute('d', straightPath);
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());

        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const geometry = c.project.features[0].geometry;
        if (geometry.type !== 'bezier') throw new Error('Expected line anchors');
        expect(geometry.anchors.map(({ x, y }) => ({ x, y }))).toEqual([
            point(300, 350),
            point(400, 220),
            point(500, 350),
        ]);
        expect(geometry.anchors.every(anchor => anchor.mode === 'corner')).toBe(true);
    });

    it('continues a river pen draft as a freeform stroke', () => {
        const c = setup({ tool: 'river', kind: 'area-water' });
        tap(c.host, 310, 360);
        tap(c.host, 400, 240);

        c.update({ mode: 'freeform' });
        expect(linePreview(c.container, 'area-water')).toBeInTheDocument();
        down(c.host, 400, 240);
        up(c.host, 500, 360);
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());

        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const feature = c.project.features[0];
        expect(feature.riverWidth).toBe(8);
        expect(feature.geometry.type === 'freeform' && feature.geometry.points.map(({ x, y }) => ({ x, y }))).toEqual([
            point(310, 360),
            point(400, 240),
            point(500, 360),
        ]);
    });

    it('continues a freeform draft with the Bézier pen', () => {
        const c = setup({ mode: 'freeform' });
        down(c.host, 310, 360);
        up(c.host, 400, 240);

        c.update({ mode: 'bezier' });
        tap(c.host, 500, 360);
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());

        expect(c.onCommit).toHaveBeenCalledTimes(1);
        const geometry = c.project.features[0].geometry;
        expect(geometry.type === 'bezier' && geometry.anchors.map(({ x, y }) => ({ x, y }))).toEqual([
            point(310, 360),
            point(400, 240),
            point(500, 360),
        ]);
    });

    it.each([
        ['terrain', 'area-park'],
        ['building', 'building'],
    ] as const)('changes the %s outline mode without dropping its boundary points', (tool, kind) => {
        const c = setup({ tool, kind, mode: 'straight' });
        tap(c.host, 300, 250);
        tap(c.host, 500, 250);
        tap(c.host, 500, 400);
        expect(linePreview(c.container, kind).getAttribute('d')).not.toContain('C');

        c.update({ mode: 'bezier' });
        expect(linePreview(c.container, kind).getAttribute('d')).toContain('C');
        tap(c.host, 300, 400);
        expect(c.onCommit).not.toHaveBeenCalled();
        act(() => c.ref.current!.finish());

        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features[0].geometry).toEqual({
            type: 'polygon',
            curve: 'bezier',
            polygons: [
                [[point(300, 250), point(500, 250), point(500, 400), point(300, 400)].map(({ x, y }) => [x, y])],
            ],
        });
    });

    it('uses the new population density for all buildings in a pending brush stroke', () => {
        const c = setup({ tool: 'building', buildingMode: 'brush', populationDensity: 'low' });
        down(c.host, 350, 300);
        const previewCount = c.container.querySelectorAll('.map-overlay path.building').length;
        expect(previewCount).toBeGreaterThan(0);

        c.update({ populationDensity: 'high' });
        expect(c.container.querySelectorAll('.map-overlay path.building')).toHaveLength(previewCount);
        expect(c.onCommit).not.toHaveBeenCalled();
        up(c.host, 450, 300);

        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features.length).toBeGreaterThan(previewCount);
        expect(c.project.features.every(feature => feature.populationDensity === 'high')).toBe(true);
    });
});

describe('area selection and group translation', () => {
    it('box-selects intersecting objects using the release coordinate without editing project history', () => {
        const onSelectMany = vi.fn();
        const c = setup({ tool: 'select', selectionMode: 'box', onSelectMany }, [
            buildingAt('one', 300, 250),
            buildingAt('two', 500, 350),
            buildingAt('outside', 650, 450),
        ]);
        down(c.host, 240, 190);
        expect(c.getByTestId('selection-region')).toHaveAttribute('data-selection-mode', 'box');
        up(c.host, 560, 410);
        expect(onSelectMany).toHaveBeenLastCalledWith(['one', 'two']);
        expect(c.queryByTestId('selection-region')).toBeNull();
        expect(c.onCommit).not.toHaveBeenCalled();
    });

    it('lasso-selects a freehand triangle without selecting objects only inside its bounding box', () => {
        const onSelectMany = vi.fn();
        const text = selectableFeature('text');
        if (text.geometry.type === 'text') text.geometry.position = point(350, 230);
        const c = setup({ tool: 'select', selectionMode: 'lasso', onSelectMany }, [
            buildingAt('inside', 300, 250),
            buildingAt('outside', 500, 400),
            text,
        ]);
        down(c.host, 200, 180);
        sampledMove(c.host, 600, 180);
        sampledMove(c.host, 200, 450);
        up(c.host, 200, 181);
        expect(onSelectMany).toHaveBeenLastCalledWith(['inside', text.id]);
        expect(c.onCommit).not.toHaveBeenCalled();
    });

    it('keeps the previous selection when a region gesture is cancelled', () => {
        const onSelectMany = vi.fn();
        const c = setup(
            { tool: 'select', selectionMode: 'box', selectedId: 'one', selectedIds: ['one'], onSelectMany },
            [buildingAt('one', 400, 300)]
        );
        down(c.host, 200, 180);
        sampledMove(c.host, 580, 430);
        fireEvent.pointerCancel(c.host, { pointerId: 1, clientX: 580, clientY: 430 });
        expect(onSelectMany).not.toHaveBeenCalled();
        expect(c.queryByTestId('selection-region')).toBeNull();
        expect(c.onCommit).not.toHaveBeenCalled();
    });

    it('clears a region without changing selection when a second finger starts a pinch', () => {
        const onSelectMany = vi.fn();
        const c = setup({ tool: 'select', selectionMode: 'lasso', onSelectMany }, [buildingAt('one', 400, 300)]);
        down(c.host, 200, 180);
        sampledMove(c.host, 600, 180);
        down(c.host, 300, 250, 2);
        up(c.host, 300, 250, 2);
        up(c.host, 200, 180);
        expect(onSelectMany).not.toHaveBeenCalled();
        expect(c.queryByTestId('selection-region')).toBeNull();
    });

    it('excludes locked, hidden and Solo-excluded resources from area selection', () => {
        const project = createProject();
        project.layers.find(layer => layer.category === 'road')!.locked = true;
        project.layers.find(layer => layer.category === 'terrain')!.visible = false;
        const onSelectMany = vi.fn();
        const c = setup({ project, tool: 'select', selectionMode: 'box', onSelectMany }, [
            selectableFeature('road'),
            selectableFeature('terrain'),
            selectableFeature('building'),
            selectableFeature('rail'),
        ]);
        down(c.host, 200, 180);
        up(c.host, 600, 430);
        expect(onSelectMany).toHaveBeenLastCalledWith(['selected-building', 'selected-rail']);
        c.update({ solo: project.layers.find(layer => layer.category === 'building')!.id });
        down(c.host, 200, 180);
        up(c.host, 600, 430);
        expect(onSelectMany).toHaveBeenLastCalledWith(['selected-building']);
    });

    it('translates the complete group from any selected object in one history entry', () => {
        const features = [buildingAt('one', 300, 250), buildingAt('two', 500, 350)];
        features[0].labels = [{ id: 'name', position: point(290, 230), rotation: 20 }];
        const onSelectMany = vi.fn();
        const c = setup(
            { tool: 'select', selectionMode: 'box', selectedId: 'one', selectedIds: ['one', 'two'], onSelectMany },
            features
        );
        const originals = structuredClone(features);
        down(c.host, 500, 350);
        expect(c.onSelect).not.toHaveBeenCalled();
        up(c.host, 550, 390);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features).toEqual(originals.map(feature => translateFeature(feature, 25, 20)));
        expect(onSelectMany).not.toHaveBeenCalled();
    });

    it('translates every geometry type from a non-primary selected node without changing any shapes', () => {
        const features = selectableKinds.map(selectableFeature);
        const c = setup(
            { tool: 'select', selectedId: features[0].id, selectedIds: features.map(feature => feature.id) },
            features
        );
        const originals = structuredClone(features);
        const node = c.getByTestId('selected-feature-selected-building').querySelector('.node-target')!;
        down(node, 350, 250);
        up(c.host, 390, 280);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features).toEqual(originals.map(feature => translateFeature(feature, 20, 15)));
        expect(c.onSelect).not.toHaveBeenCalled();
    });

    it('drags a selected name together with the group rather than moving the label alone', () => {
        const features = [buildingAt('one', 300, 300), buildingAt('two', 500, 350)];
        features[0].name = 'Library';
        features[0].labels = [{ id: 'name', position: point(600, 200), rotation: 0 }];
        const c = setup({ tool: 'select', selectedId: 'one', selectedIds: ['one', 'two'] }, features);
        const originals = structuredClone(features);
        down(c.host, 600, 200);
        up(c.host, 620, 230);
        expect(c.project.features).toEqual(originals.map(feature => translateFeature(feature, 10, 15)));
        expect(c.onSelect).not.toHaveBeenCalled();
    });

    it('cancels group movement without modifying features or creating history', () => {
        const features = [buildingAt('one', 300, 250), buildingAt('two', 500, 350)];
        const c = setup({ tool: 'select', selectedId: 'one', selectedIds: ['one', 'two'] }, features);
        const originals = structuredClone(features);
        down(c.host, 500, 350);
        sampledMove(c.host, 550, 400);
        fireEvent.pointerCancel(c.host, { pointerId: 1, clientX: 550, clientY: 400 });
        expect(c.project.features).toEqual(originals);
        expect(c.onCommit).not.toHaveBeenCalled();
    });

    it('consumes draft Undo during group movement instead of undoing an earlier saved change', () => {
        const c = setup({ tool: 'select', selectedId: 'one', selectedIds: ['one', 'two'] }, [
            buildingAt('one', 300, 250),
            buildingAt('two', 500, 350),
        ]);
        down(c.host, 500, 350);
        let consumed = false;
        act(() => {
            consumed = c.ref.current!.undoDraft();
        });
        up(c.host, 550, 400);
        expect(consumed).toBe(true);
        expect(c.onCommit).not.toHaveBeenCalled();
    });

    it('moves all selected objects beyond the 50-row details display limit', () => {
        const features = Array.from({ length: 55 }, (_, index) => buildingAt(`building-${index}`, 400, 300));
        const c = setup(
            { tool: 'select', selectedId: features[0].id, selectedIds: features.map(feature => feature.id) },
            features
        );
        const originals = structuredClone(features);
        const node = c.getByTestId('selected-feature-building-54').querySelector('.node-target')!;
        down(node, 350, 250);
        up(c.host, 370, 280);
        expect(c.onCommit).toHaveBeenCalledTimes(1);
        expect(c.project.features).toEqual(originals.map(feature => translateFeature(feature, 10, 15)));
    });
});

describe('touchpad and touchscreen gestures', () => {
    it('pans on trackpad two-finger scroll and locks subsequent vertical deltas briefly', () => {
        const onView = vi.fn<(view: Project['view']) => void>();
        const c = setup({ onView });
        const initial = { ...c.project.view };
        fireEvent.wheel(c.host, { clientX: 400, clientY: 300, deltaX: 20, deltaY: 10, deltaMode: 0 });
        expect(onView).toHaveBeenLastCalledWith({
            ...initial,
            x: initial.x + 20 / initial.scale,
            y: initial.y + 10 / initial.scale,
        });
        const afterPan = onView.mock.lastCall![0];
        // Flush RAF and send a vertical-only wheel event inside the 180ms pan lock window.
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0](16));
        fireEvent.wheel(c.host, { clientX: 400, clientY: 300, deltaX: 0, deltaY: 50, deltaMode: 0 });
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0](32));
        expect(onView).toHaveBeenLastCalledWith({
            ...afterPan,
            y: afterPan.y + 50 / afterPan.scale,
        });
    });

    it('zooms anchored at pointer on trackpad ctrl+wheel pinch', () => {
        const onView = vi.fn<(view: Project['view']) => void>();
        const c = setup({ onView });
        const initial = { ...c.project.view };
        fireEvent.wheel(c.host, { clientX: 400, clientY: 300, deltaX: 0, deltaY: -20, deltaMode: 0, ctrlKey: true });
        const pinched = onView.mock.lastCall![0];
        expect(pinched.scale).toBeCloseTo(initial.scale * Math.exp(20 * 0.01));
    });

    it('zooms anchored at pointer on discrete mouse wheel', () => {
        const onView = vi.fn<(view: Project['view']) => void>();
        const c = setup({ onView });
        const initial = { ...c.project.view };
        fireEvent.wheel(c.host, { clientX: 400, clientY: 300, deltaX: 0, deltaY: -100, deltaMode: 0 });
        const wheeled = onView.mock.lastCall![0];
        expect(wheeled.scale).toBeCloseTo(initial.scale * Math.exp(100 * 0.0015));
    });

    it('zooms on macOS mouse wheel fixed-point deltas and Windows HiDPI 120-unit mouse wheels', () => {
        const onView = vi.fn<(view: Project['view']) => void>();
        const c = setup({ onView });
        const initial = { ...c.project.view };

        const macWheel = new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            clientX: 400,
            clientY: 300,
            deltaX: 0,
            deltaY: -4.000244140625,
            deltaMode: 0,
        });
        Object.defineProperty(macWheel, 'wheelDeltaY', { value: 12 });
        fireEvent(c.host, macWheel);
        const afterMac = onView.mock.lastCall![0];
        expect(afterMac.scale).toBeCloseTo(initial.scale * Math.exp(4.000244140625 * 0.0015));

        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0](16));
        const winWheel = new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            clientX: 400,
            clientY: 300,
            deltaX: 0,
            deltaY: -33.33333206176758,
            deltaMode: 0,
        });
        Object.defineProperty(winWheel, 'wheelDeltaY', { value: 120 });
        fireEvent(c.host, winWheel);
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0](32));
        const afterWin = onView.mock.lastCall![0];
        expect(afterWin.scale).toBeCloseTo(afterMac.scale * Math.exp(33.33333206176758 * 0.0015));
    });

    it('hands off seamlessly from two-finger pinch to one-finger pan when lifting one finger', () => {
        const onView = vi.fn<(view: Project['view']) => void>();
        const c = setup({ tool: 'road', onView });
        fireEvent.pointerDown(c.host, { pointerId: 1, clientX: 300, clientY: 300, button: 0, pointerType: 'touch' });
        fireEvent.pointerDown(c.host, { pointerId: 2, clientX: 500, clientY: 300, button: 0, pointerType: 'touch' });
        fireEvent.pointerMove(c.host, { pointerId: 2, clientX: 600, clientY: 300, button: 0, pointerType: 'touch' });
        const afterPinch = onView.mock.lastCall![0];
        expect(afterPinch.scale).toBeGreaterThan(c.project.view.scale);
        // Lift finger 2, leaving finger 1 on the canvas.
        fireEvent.pointerUp(c.host, { pointerId: 2, clientX: 600, clientY: 300, button: 0, pointerType: 'touch' });
        // Moving finger 1 now pans without adding any drawing commits.
        fireEvent.pointerMove(c.host, { pointerId: 1, clientX: 340, clientY: 320, button: 0, pointerType: 'touch' });
        act(() => vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0](32));
        expect(onView).toHaveBeenLastCalledWith({
            ...afterPinch,
            x: afterPinch.x - 40 / afterPinch.scale,
            y: afterPinch.y - 20 / afterPinch.scale,
        });
        expect(c.onCommit).not.toHaveBeenCalled();
    });

    it('applies a 6px move slop on touch pointers before dragging a selected feature', () => {
        const building: Feature = {
            id: 'b1',
            name: '',
            kind: 'building',
            layerId: 'building',
            geometry: {
                type: 'polygon',
                polygons: [
                    [
                        [
                            [point(380, 280).x, point(380, 280).y],
                            [point(420, 280).x, point(420, 280).y],
                            [point(420, 320).x, point(420, 320).y],
                            [point(380, 320).x, point(380, 320).y],
                        ],
                    ],
                ],
            },
        };
        const c = setup({ tool: 'select', selectedId: 'b1' }, [building]);
        fireEvent.pointerDown(c.host, { pointerId: 1, clientX: 400, clientY: 300, button: 0, pointerType: 'touch' });
        fireEvent.pointerUp(c.host, { pointerId: 1, clientX: 404, clientY: 300, button: 0, pointerType: 'touch' });
        expect(c.onCommit).not.toHaveBeenCalled();

        fireEvent.pointerDown(c.host, { pointerId: 2, clientX: 400, clientY: 300, button: 0, pointerType: 'touch' });
        fireEvent.pointerUp(c.host, { pointerId: 2, clientX: 410, clientY: 300, button: 0, pointerType: 'touch' });
        expect(c.onCommit).toHaveBeenCalledTimes(1);
    });

    it('renders world generator hint and button on an empty canvas and handles click without drawing', () => {
        const onOpenGenerator = vi.fn();
        const c = setup({ onOpenGenerator });

        expect(c.getByText('emptyGenHint')).toBeInTheDocument();
        const button = c.getByRole('button', { name: 'worldGen.openPanel' });
        fireEvent.pointerDown(button, { pointerId: 1, clientX: 400, clientY: 300, button: 0 });
        fireEvent.click(button);

        expect(onOpenGenerator).toHaveBeenCalledTimes(1);
        expect(c.onDraft).not.toHaveBeenCalledWith(true);
        expect(c.onCommit).not.toHaveBeenCalled();
    });
});
