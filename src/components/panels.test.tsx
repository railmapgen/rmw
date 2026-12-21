import { MantineProvider } from '@mantine/core';
import { setupTest } from '@railmapgen/mantine-components/utils';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    AREA_KINDS,
    LABEL_KINDS,
    categoryOf,
    blockTiles,
    createProject,
    WORLD_ORIGIN,
    type Feature,
    type FeatureKind,
    type Project,
} from '../core/model';
import { geometryPath, resolveBezierAnchors } from '../core/geometry';
import LayerPanel from './layer-panel';
import PropertiesPanel from './properties-panel';
import { buildLayerPreviewSvg } from '../render/layer-minimap';

vi.hoisted(() => {
    const values = new Map<string, string>([['rmg-runtime__allowAnalytics', 'false']]);
    Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => {
                values.set(key, value);
            },
            removeItem: (key: string) => {
                values.delete(key);
            },
            clear: () => values.clear(),
        },
    });
    Object.defineProperty(document, 'fonts', {
        configurable: true,
        value: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
            ok: true,
            json: async () => ({ component: 'rmw', environment: 'DEV', version: 'test', instance: 'localhost' }),
        }))
    );
});
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: { count?: number }) =>
            typeof options?.count === 'number' ? `${key} ${options.count}` : key,
        i18n: { language: 'en' },
    }),
}));
vi.mock('../i18n', () => ({ categoryName: (kind: string) => kind }));

beforeAll(() => {
    setupTest();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
});
afterEach(() => cleanup());

function setupProperties(geometry: Feature['geometry'], kind: Feature['kind'], locked = false, nodeIndex = 0) {
    const project = createProject();
    const layer = project.layers.find(item => item.category === categoryOf(kind, geometry))!;
    layer.locked = locked;
    const feature: Feature = { id: 'selected', name: 'Original', kind, layerId: layer.id, geometry };
    project.features.push(feature);
    const onCommit = vi.fn((change: (draft: Project) => void) => change(project));
    const actions = { onDelete: vi.fn(), onDeletePoint: vi.fn(), onInsertPoint: vi.fn(), onResume: vi.fn() };
    const contents = () => (
        <MantineProvider env="test">
            <PropertiesPanel
                project={project}
                selectedId={feature.id}
                nodeIndex={nodeIndex}
                onCommit={onCommit}
                {...actions}
            />
        </MantineProvider>
    );
    const result = render(contents());
    return { ...result, project, feature, onCommit, ...actions, rerenderPanel: () => result.rerender(contents()) };
}

function automaticGeometry(): Extract<Feature['geometry'], { type: 'bezier' }> {
    return {
        type: 'bezier',
        anchors: [
            {
                id: 'a',
                x: WORLD_ORIGIN.x + 10,
                y: WORLD_ORIGIN.y + 20,
                in: { x: 0, y: 0 },
                out: { x: 0, y: 0 },
                mode: 'smooth',
                auto: true,
            },
            {
                id: 'b',
                x: WORLD_ORIGIN.x + 70,
                y: WORLD_ORIGIN.y + 140,
                in: { x: 0, y: 0 },
                out: { x: 0, y: 0 },
                mode: 'smooth',
                auto: true,
            },
            {
                id: 'c',
                x: WORLD_ORIGIN.x + 180,
                y: WORLD_ORIGIN.y + 60,
                in: { x: -3, y: -8 },
                out: { x: 2, y: 4 },
                mode: 'corner',
            },
        ],
    };
}

const polygonGeometry = (): Feature['geometry'] => ({
    type: 'polygon',
    polygons: [
        [
            [
                [0, 0],
                [10, 0],
                [10, 10],
            ],
        ],
    ],
});
const classificationCases: {
    group: string;
    kind: FeatureKind;
    geometry: () => Feature['geometry'];
    allowed: FeatureKind[];
    target: FeatureKind;
    targetLabel: string;
}[] = [
    {
        group: 'road',
        kind: 'road-arterial',
        geometry: automaticGeometry,
        allowed: ['road-path', 'road-local', 'road-collector', 'road-arterial', 'road-trunk', 'road-motorway'],
        target: 'road-local',
        targetLabel: 'road-local',
    },
    {
        group: 'rail',
        kind: 'rail-national',
        geometry: () => ({
            type: 'freeform',
            points: [
                { x: 0, y: 0 },
                { x: 20, y: 30 },
            ],
            smoothing: 0.6,
        }),
        allowed: ['rail-metro', 'rail-national'],
        target: 'rail-metro',
        targetLabel: 'rail-metro',
    },
    {
        group: 'terrain',
        kind: 'area-water',
        geometry: polygonGeometry,
        allowed: [...AREA_KINDS, 'road-area'],
        target: 'area-grass',
        targetLabel: 'area-grass',
    },
    {
        group: 'text',
        kind: 'label-place-major',
        geometry: () => ({ type: 'text', position: { x: 45, y: 75 }, text: 'A label\n第二行', rotation: 25 }),
        allowed: LABEL_KINDS.map(kind => `label-${kind}` as FeatureKind),
        target: 'label-transport-rail',
        targetLabel: 'transport-rail',
    },
];

describe('RMT editor panels', () => {
    it('shows and updates a building’s population density in its properties', () => {
        const panel = setupProperties(polygonGeometry(), 'building');
        const density = panel.getByRole('combobox', { name: 'populationDensity' });
        expect(density).toHaveValue('densityMedium');

        fireEvent.click(density);
        const options = within(panel.getByRole('listbox', { name: 'populationDensity' }));
        expect(options.getAllByRole('option').map(option => option.getAttribute('value'))).toEqual([
            'low',
            'medium',
            'high',
        ]);
        fireEvent.click(options.getByRole('option', { name: 'densityHigh' }));
        expect(panel.feature.populationDensity).toBe('high');
        panel.rerenderPanel();
        expect(density).toHaveValue('densityHigh');
    });

    it('counts large blocks in the empty properties panel as the world expands', () => {
        const project = createProject();
        const contents = () => (
            <MantineProvider env="test">
                <PropertiesPanel
                    project={project}
                    selectedId={null}
                    nodeIndex={null}
                    onCommit={vi.fn()}
                    onDelete={vi.fn()}
                    onDeletePoint={vi.fn()}
                    onResume={vi.fn()}
                />
            </MantineProvider>
        );
        const panel = render(contents());
        expect(panel.container.querySelector('.rmw-properties-empty')).toHaveTextContent('1 tiles');
        project.tiles.push(...blockTiles({ x: 1, y: 0 }));
        panel.rerender(contents());
        expect(panel.container.querySelector('.rmw-properties-empty')).toHaveTextContent('2 tiles');
    });

    it.each(classificationCases)(
        'restricts $group classification choices to its tool group and preserves the nondefault sublayer and source',
        ({ group, kind, geometry, allowed, target, targetLabel }) => {
            const panel = setupProperties(geometry(), kind);
            const originalLayer = panel.project.layers.find(layer => layer.id === panel.feature.layerId)!;
            const customLayer = { ...originalLayer, id: `custom-${group}-layer`, name: `Secondary ${group}`, order: 9 };
            panel.project.layers.push(customLayer);
            panel.feature.layerId = customLayer.id;
            panel.project.description = 'Keep project metadata';
            panel.project.author = 'Original author';
            panel.project.revision = 4;
            panel.rerenderPanel();
            const expected = structuredClone(panel.project);
            expected.features[0].kind = target;

            fireEvent.click(panel.getByRole('combobox', { name: 'category' }));
            const list = within(panel.getByRole('listbox', { name: 'category' }));
            expect(list.getAllByRole('option').map(option => option.getAttribute('value'))).toEqual(allowed);
            fireEvent.click(list.getByRole('option', { name: targetLabel }));

            expect(panel.onCommit).toHaveBeenCalledOnce();
            expect(panel.project).toEqual(expected);
            expect(panel.feature.layerId).toBe(customLayer.id);
            expect(panel.project.layers).toHaveLength(7);
        }
    );

    it.each([
        { group: 'building', kind: 'building' as FeatureKind, geometry: polygonGeometry },
        {
            group: 'river',
            kind: 'area-water' as FeatureKind,
            geometry: () => ({
                type: 'freeform' as const,
                points: [
                    { x: 0, y: 0 },
                    { x: 20, y: 10 },
                ],
                smoothing: 0.5,
            }),
        },
    ])('keeps $group classification fixed without changing geometry, width, or layers', ({ group, kind, geometry }) => {
        const panel = setupProperties(geometry(), kind);
        if (group === 'river') panel.feature.riverWidth = 17.25;
        panel.rerenderPanel();
        const before = structuredClone(panel.project);
        const classification = panel.getByRole('combobox', { name: 'category' });
        expect(classification).toBeDisabled();
        expect(classification).toHaveValue(kind);
        fireEvent.click(classification);
        expect(panel.onCommit).not.toHaveBeenCalled();
        expect(panel.project).toEqual(before);
    });

    it('uses real RMT sections and Mantine fields without rounding an untouched virtual coordinate', () => {
        const position = { x: WORLD_ORIGIN.x + 12.3456789, y: WORLD_ORIGIN.y + 34.5678912 };
        const panel = setupProperties({ type: 'text', position, text: '中文标签', rotation: 15 }, 'label-place-minor');
        expect(panel.container.querySelector('.rm-section__header')).toBeTruthy();
        expect(panel.container.querySelector('.rm-section__body')).toBeTruthy();
        expect(panel.container.querySelector('.mantine-NumberInput-input')).toBeTruthy();
        expect(panel.getByRole('combobox', { name: 'layer' })).toBeTruthy();
        const x = panel.getByLabelText('X');
        fireEvent.focus(x);
        fireEvent.blur(x);
        expect(panel.onCommit).not.toHaveBeenCalled();
        fireEvent.change(x, { target: { value: '25.5' } });
        fireEvent.blur(x);
        expect(panel.feature.geometry.type).toBe('text');
        if (panel.feature.geometry.type === 'text') {
            expect(panel.feature.geometry.position.x).toBe(WORLD_ORIGIN.x + 25.5);
            expect(panel.feature.geometry.position.y).toBe(position.y);
            expect(panel.feature.geometry.rotation).toBe(15);
        }
        fireEvent.change(panel.getByLabelText('labelText'), { target: { value: '新的文字\n第二行' } });
        if (panel.feature.geometry.type === 'text') expect(panel.feature.geometry.text).toBe('新的文字\n第二行');
        expect(panel.feature.name).toBe('Original');
    });

    it('duplicates independent name labels, edits their positions and preserves explicit deletion', () => {
        const panel = setupProperties(
            {
                type: 'polygon',
                polygons: [
                    [
                        [
                            [0, 0],
                            [30, 0],
                            [30, 30],
                            [0, 30],
                        ],
                    ],
                ],
            },
            'building'
        );
        fireEvent.click(panel.getByRole('button', { name: 'addNameLabel' }));
        expect(panel.feature.labels).toHaveLength(2);
        expect(panel.feature.labels![0].position).not.toBe(panel.feature.labels![1].position);
        panel.rerenderPanel();
        const x = panel.getByLabelText('labelPosition 2 X');
        fireEvent.change(x, { target: { value: '25' } });
        fireEvent.blur(x);
        expect(panel.feature.labels![1].position.x).toBe(WORLD_ORIGIN.x + 25);
        panel.rerenderPanel();
        fireEvent.click(panel.getByRole('button', { name: 'delete · labelPosition 2' }));
        panel.rerenderPanel();
        fireEvent.click(panel.getByRole('button', { name: 'delete · labelPosition 1' }));
        expect(panel.feature.labels).toEqual([]);
        panel.rerenderPanel();
        fireEvent.click(panel.getByRole('button', { name: 'addNameLabel' }));
        expect(panel.feature.labels).toHaveLength(1);
    });

    it('copies standalone text including its content, style and rotation on the same layer', () => {
        const panel = setupProperties(
            { type: 'text', position: { x: 20, y: 40 }, text: 'Copied label', rotation: 20 },
            'label-place-minor'
        );
        fireEvent.click(panel.getByRole('button', { name: 'addNameLabel' }));
        expect(panel.project.features).toHaveLength(2);
        const copy = panel.project.features[1];
        expect(copy.id).not.toBe(panel.feature.id);
        expect(copy.layerId).toBe(panel.feature.layerId);
        expect(copy.kind).toBe(panel.feature.kind);
        expect(copy.geometry).toEqual({ type: 'text', position: { x: 20, y: 48 }, text: 'Copied label', rotation: 20 });
    });

    it('shows only node coordinates and preserves saved manual geometry until a node is edited', () => {
        const geometry = automaticGeometry();
        const before = structuredClone(geometry);
        const path = geometryPath(geometry);
        const panel = setupProperties(geometry, 'road-local');
        expect(panel.getByLabelText('X')).toBeVisible();
        expect(panel.getByLabelText('Y')).toBeVisible();
        expect(panel.queryByLabelText('curveControl X')).toBeNull();
        expect(panel.queryByLabelText('curveControl Y')).toBeNull();
        expect(panel.queryByLabelText('IN X')).toBeNull();
        expect(panel.queryByLabelText('OUT X')).toBeNull();
        expect(panel.queryByLabelText('autoCurve')).toBeNull();
        expect(panel.queryByLabelText('corner')).toBeNull();
        expect(panel.feature.geometry).toEqual(before);
        expect(geometryPath(panel.feature.geometry)).toBe(path);
        expect(panel.onCommit).not.toHaveBeenCalled();
        fireEvent.click(panel.getByRole('button', { name: 'insertPoint' }));
        expect(panel.onInsertPoint).toHaveBeenCalledOnce();
    });

    it('recalculates automatic curvature for all previously manual anchors after a numeric node edit', () => {
        const geometry = automaticGeometry();
        geometry.anchors.forEach(anchor => {
            anchor.auto = false;
            anchor.mode = 'corner';
            anchor.in = { x: -55, y: 87 };
            anchor.out = { x: 67, y: -78 };
        });
        const panel = setupProperties(geometry, 'road-local', false, 1);
        const x = panel.getByLabelText('X');
        fireEvent.change(x, { target: { value: '42' } });
        fireEvent.blur(x);
        if (panel.feature.geometry.type !== 'bezier') throw new Error('Expected Bezier geometry');
        const anchors = panel.feature.geometry.anchors;
        expect(anchors[1].x).toBe(WORLD_ORIGIN.x + 42);
        expect(anchors.every(anchor => anchor.auto === true && anchor.mode === 'smooth')).toBe(true);
        expect(anchors.every(anchor => anchor.in.x !== -55 && anchor.out.x !== 67)).toBe(true);
        expect(anchors).toEqual(resolveBezierAnchors(anchors));
        expect(panel.onCommit).toHaveBeenCalledOnce();
    });

    it('keeps Straight-mode geometry straight after a numeric node edit', () => {
        const geometry = automaticGeometry();
        geometry.anchors.forEach(anchor => {
            anchor.auto = false;
            anchor.mode = 'corner';
            anchor.in = { x: 0, y: 0 };
            anchor.out = { x: 0, y: 0 };
        });
        const panel = setupProperties(geometry, 'road-local', false, 1);
        const y = panel.getByLabelText('Y');
        fireEvent.change(y, { target: { value: '75' } });
        fireEvent.blur(y);
        if (panel.feature.geometry.type !== 'bezier') throw new Error('Expected Bezier geometry');
        expect(panel.feature.geometry.anchors[1].y).toBe(WORLD_ORIGIN.y + 75);
        expect(
            panel.feature.geometry.anchors.every(
                anchor =>
                    anchor.auto === false &&
                    anchor.mode === 'corner' &&
                    anchor.in.x === 0 &&
                    anchor.in.y === 0 &&
                    anchor.out.x === 0 &&
                    anchor.out.y === 0
            )
        ).toBe(true);
        expect(panel.onCommit).toHaveBeenCalledOnce();
    });

    it('recalculates automatic polygon curvature after editing a node in a hole', () => {
        const geometry: Extract<Feature['geometry'], { type: 'polygon' }> = {
            type: 'polygon',
            curve: 'bezier',
            polygons: [
                [
                    [
                        [0, 0],
                        [100, 0],
                        [100, 100],
                        [0, 100],
                    ],
                    [
                        [20, 20],
                        [20, 40],
                        [40, 40],
                        [40, 20],
                    ],
                ],
            ],
        };
        geometry.curveHandles = geometry.polygons.map(polygon =>
            polygon.map(ring => ring.map(() => ({ in: { x: -30, y: 15 }, out: { x: 30, y: -15 } })))
        );
        const saved = structuredClone(geometry);
        const panel = setupProperties(geometry, 'area-grass', false, 7);
        expect(panel.feature.geometry).toEqual(saved);
        expect(panel.onCommit).not.toHaveBeenCalled();
        const x = panel.getByLabelText('X');
        fireEvent.change(x, { target: { value: String(45 - WORLD_ORIGIN.x) } });
        fireEvent.blur(x);
        if (panel.feature.geometry.type !== 'polygon') throw new Error('Expected polygon geometry');
        expect(panel.feature.geometry.polygons[0][1][3]).toEqual([45, 20]);
        expect(panel.feature.geometry.curveHandles).toBeUndefined();
        const automatic = { ...saved, polygons: panel.feature.geometry.polygons };
        delete automatic.curveHandles;
        expect(geometryPath(panel.feature.geometry)).toBe(geometryPath(automatic));
        expect(panel.onCommit).toHaveBeenCalledOnce();
        fireEvent.click(panel.getByRole('button', { name: 'deletePoint' }));
        expect(panel.onDeletePoint).toHaveBeenCalledOnce();
    });

    it('updates neighboring automatic tangents after moving a node by coordinates', () => {
        const geometry = automaticGeometry();
        geometry.anchors = resolveBezierAnchors(geometry.anchors.map(anchor => ({ ...anchor, auto: true })));
        const before = structuredClone(geometry.anchors);
        const panel = setupProperties(geometry, 'road-local');
        const x = panel.getByLabelText('X');
        fireEvent.change(x, { target: { value: '42' } });
        fireEvent.blur(x);
        if (panel.feature.geometry.type !== 'bezier') throw new Error('Expected Bezier geometry');
        expect(panel.feature.geometry.anchors[0].x).toBe(WORLD_ORIGIN.x + 42);
        expect(panel.feature.geometry.anchors[1].in).not.toEqual(before[1].in);
        expect(panel.feature.geometry.anchors.every(anchor => anchor.auto === true)).toBe(true);
    });

    it('disables edits and actions on locked layers with the Mantine controls', () => {
        const panel = setupProperties(
            {
                type: 'freeform',
                points: [
                    { x: 0, y: 0 },
                    { x: 10, y: 10 },
                ],
                smoothing: 0.5,
            },
            'road-local',
            true
        );
        expect(panel.getByLabelText('name')).toBeDisabled();
        expect(panel.getByRole('combobox', { name: 'category' })).toBeDisabled();
        expect(panel.getByRole('button', { name: 'insertPoint' })).toBeDisabled();
        expect(panel.getByRole('button', { name: 'delete' })).toBeDisabled();
        fireEvent.click(panel.getByRole('button', { name: 'insertPoint' }));
        expect(panel.onInsertPoint).not.toHaveBeenCalled();
        expect(panel.onCommit).not.toHaveBeenCalled();
    });

    it('adds and renames a sublayer through real RMT and Mantine components', () => {
        const project = createProject();
        const onCommit = vi.fn((change: (draft: Project) => void) => change(project));
        const props = { project, selectedId: null, solo: null, onSolo: vi.fn(), onActiveLayer: vi.fn(), onCommit };
        const panel = render(
            <MantineProvider env="test">
                <LayerPanel {...props} />
            </MantineProvider>
        );
        expect(panel.container.querySelector('.rm-section')).toBeTruthy();
        expect(panel.container.querySelector('.mantine-ActionIcon-root')).toBeTruthy();
        expect(panel.container.querySelectorAll('.rmw-layer-group')).toHaveLength(6);
        expect(panel.container.querySelector('.rmw-panel-heading')).toHaveTextContent('layers6');
        fireEvent.click(panel.getByRole('button', { name: 'addLayer · road' }));
        const added = project.layers.find(item => item.id === project.activeLayerId)!;
        expect(added.category).toBe('road');
        expect(added.name).toBe('2');
        panel.rerender(
            <MantineProvider env="test">
                <LayerPanel {...props} project={{ ...project, layers: [...project.layers] }} />
            </MantineProvider>
        );
        fireEvent.click(panel.getByRole('button', { name: 'rename · 2' }));
        const name = panel.getByLabelText('rename');
        expect(name).toHaveClass('mantine-TextInput-input');
        fireEvent.change(name, { target: { value: 'Local streets' } });
        fireEvent.blur(name);
        expect(added.name).toBe('Local streets');
        expect(project.layers.filter(item => item.category === 'road')).toHaveLength(2);
    });

    it('keeps semantic area kinds inside shared terrain sublayers', () => {
        const panel = setupProperties(
            {
                type: 'polygon',
                polygons: [
                    [
                        [
                            [0, 0],
                            [10, 0],
                            [10, 10],
                        ],
                    ],
                ],
            },
            'area-water'
        );
        const layerId = panel.feature.layerId;
        const selectedLayer = panel.project.layers.find(layer => layer.id === layerId)!;
        selectedLayer.order = 2;
        panel.project.layers.push({ ...selectedLayer, id: 'another-terrain-layer', name: 'Other land', order: 0 });
        expect(panel.getByRole('combobox', { name: 'layer' })).toBeTruthy();
        fireEvent.click(panel.getByRole('combobox', { name: 'category' }));
        fireEvent.click(panel.getByRole('option', { name: 'area-grass' }));
        expect(panel.feature.kind).toBe('area-grass');
        expect(panel.feature.layerId).toBe(layerId);
        expect(panel.project.layers).toHaveLength(7);
    });

    it('shows one accessible, selectable minimap in each of the six tool groups', () => {
        const project = createProject();
        const onActiveLayer = vi.fn();
        const result = render(
            <MantineProvider env="test">
                <LayerPanel
                    project={project}
                    selectedId={null}
                    solo={null}
                    onSolo={vi.fn()}
                    onActiveLayer={onActiveLayer}
                    onCommit={vi.fn()}
                />
            </MantineProvider>
        );
        expect(result.container.querySelectorAll('.rmw-layer-group')).toHaveLength(6);
        expect(result.getAllByRole('button', { name: /^addLayer/ })).toHaveLength(6);
        expect(result.getAllByRole('img', { name: /^preview/ })).toHaveLength(6);
        fireEvent.click(result.getByRole('button', { name: 'preview · rail / default' }));
        expect(onActiveLayer).toHaveBeenCalledWith(project.layers.find(layer => layer.category === 'rail')!.id);
    });

    it('keeps the default layer key when rename is closed unchanged and updates when renamed', () => {
        const project = createProject();
        const road = project.layers.find(layer => layer.category === 'road')!;
        const onCommit = vi.fn((change: (draft: Project) => void) => change(project));
        const panel = render(
            <MantineProvider env="test">
                <LayerPanel
                    project={project}
                    selectedId={null}
                    solo={null}
                    onSolo={vi.fn()}
                    onActiveLayer={vi.fn()}
                    onCommit={onCommit}
                />
            </MantineProvider>
        );
        fireEvent.click(panel.getAllByRole('button', { name: 'rename · default' })[0]);
        const input = panel.getByLabelText('rename');
        expect(input).toHaveValue('default');
        fireEvent.blur(input);
        expect(onCommit).not.toHaveBeenCalled();
        expect(road.name).toBe('default');

        fireEvent.click(panel.getAllByRole('button', { name: 'rename · default' })[0]);
        const nextInput = panel.getByLabelText('rename');
        fireEvent.change(nextInput, { target: { value: 'Main roads' } });
        fireEvent.blur(nextInput);
        expect(onCommit).toHaveBeenCalledOnce();
        expect(road.name).toBe('Main roads');
    });

    it('builds each sublayer thumbnail from its own features even when the layer is hidden and locked', () => {
        const project = createProject();
        const first = project.layers.find(layer => layer.category === 'text')!;
        const second = { ...first, id: 'second-text-layer', name: 'Other labels', order: 1 };
        first.visible = false;
        first.locked = true;
        project.layers.push(second);
        project.features = [
            {
                id: 'label-one',
                name: '',
                kind: 'label-place-major',
                layerId: first.id,
                geometry: {
                    type: 'text',
                    position: { x: WORLD_ORIGIN.x + 60, y: WORLD_ORIGIN.y + 80 },
                    text: 'ALPHA ONLY',
                    rotation: 0,
                },
            },
            {
                id: 'label-two',
                name: '',
                kind: 'label-place-major',
                layerId: second.id,
                geometry: {
                    type: 'text',
                    position: { x: WORLD_ORIGIN.x + 120, y: WORLD_ORIGIN.y + 120 },
                    text: 'BETA ONLY',
                    rotation: 0,
                },
            },
        ];
        const firstSvg = buildLayerPreviewSvg(project, first.id),
            secondSvg = buildLayerPreviewSvg(project, second.id);
        expect(firstSvg).toContain('ALPHA ONLY');
        expect(firstSvg).not.toContain('BETA ONLY');
        expect(secondSvg).toContain('BETA ONLY');
        expect(secondSvg).not.toContain('ALPHA ONLY');
        const blank = buildLayerPreviewSvg(project, project.layers.find(layer => layer.category === 'building')!.id);
        expect(blank).toContain('h256v256h-256Z');
        expect(blank).not.toContain('ALPHA ONLY');
        expect(blank).not.toContain('BETA ONLY');
    });
});

describe('multi-selection properties', () => {
    function setupSelection(count = 3) {
        const project = createProject();
        const layer = project.layers.find(layer => layer.category === 'building')!;
        project.features = Array.from({ length: count }, (_, index): Feature => ({
            id: `feature-${index}`,
            name: `Object ${index + 1}`,
            kind: 'building',
            layerId: layer.id,
            geometry: polygonGeometry(),
        }));
        const onSelectFeature = vi.fn();
        const renderPanel = (ids: string[]) => (
            <MantineProvider env="test">
                <PropertiesPanel
                    project={project}
                    selectedId={null}
                    selectedIds={ids}
                    nodeIndex={null}
                    onSelectFeature={onSelectFeature}
                    onCommit={vi.fn()}
                    onDelete={vi.fn()}
                    onDeletePoint={vi.fn()}
                    onResume={vi.fn()}
                />
            </MantineProvider>
        );
        const result = render(renderPanel(project.features.map(feature => feature.id)));
        return { ...result, project, onSelectFeature, renderPanel };
    }

    it('shows at most 50 icon-and-name rows, omits the remaining count, and has no single-object fields', () => {
        const c = setupSelection(53);
        const list = c.getByRole('list', { name: 'selectionList' });
        expect(within(list).getAllByRole('listitem')).toHaveLength(50);
        expect(within(list).getAllByRole('button')).toHaveLength(50);
        expect(within(list).getAllByRole('img', { name: 'building' })).toHaveLength(50);
        expect(c.getByText('selectedCount 53')).toBeInTheDocument();
        expect(c.getByRole('status')).toHaveTextContent('selectionOmitted 3');
        expect(c.getByText('Object 50')).toBeInTheDocument();
        expect(c.queryByText('Object 51')).not.toBeInTheDocument();
        expect(c.queryByRole('textbox', { name: 'name' })).not.toBeInTheDocument();
        expect(c.queryByRole('combobox', { name: 'category' })).not.toBeInTheDocument();
    });

    it('opens the clicked object as a single selection through the parent callback', () => {
        const c = setupSelection();
        const list = c.getByRole('list', { name: 'selectionList' });
        fireEvent.click(within(list).getAllByRole('button')[1]);
        expect(c.onSelectFeature).toHaveBeenCalledWith('feature-1');
        c.rerender(c.renderPanel(['feature-1']));
        expect(c.queryByRole('list', { name: 'selectionList' })).not.toBeInTheDocument();
        expect(c.getByRole('textbox', { name: 'name' })).toHaveValue('Object 2');
    });

    it('resets the details scroll when switching from the list or to another object', () => {
        const c = setupSelection();
        const listBody = c.getByRole('list', { name: 'selectionList' }).parentElement!;
        listBody.scrollTop = 500;
        c.rerender(c.renderPanel(['feature-1']));
        const firstBody = c.getByRole('textbox', { name: 'name' }).closest('.rmw-properties-body')!;
        expect(firstBody).not.toBe(listBody);
        expect(firstBody.scrollTop).toBe(0);
        firstBody.scrollTop = 200;
        c.rerender(c.renderPanel(['feature-0']));
        const nextBody = c.getByRole('textbox', { name: 'name' }).closest('.rmw-properties-body')!;
        expect(nextBody).not.toBe(firstBody);
        expect(nextBody.scrollTop).toBe(0);
        nextBody.scrollTop = 30;
        c.project.features[0].name = 'Updated';
        c.rerender(c.renderPanel(['feature-0']));
        expect(c.getByRole('textbox', { name: 'name' }).closest('.rmw-properties-body')).toBe(nextBody);
        expect(nextBody.scrollTop).toBe(30);
    });

    it('deduplicates IDs and ignores deleted objects without losing valid selections', () => {
        const c = setupSelection();
        c.rerender(c.renderPanel(['missing', 'feature-1', 'feature-1', 'feature-0']));
        const list = c.getByRole('list', { name: 'selectionList' });
        expect(within(list).getAllByRole('button')).toHaveLength(2);
        expect(c.getByText('selectedCount 2')).toBeInTheDocument();
        expect(within(list).getAllByRole('button')[0]).toHaveTextContent('Object 2');
    });

    it('shows text content and an unnamed placeholder without adding other row metadata', () => {
        const c = setupSelection(2);
        c.project.features[0].name = '';
        c.project.features[1] = {
            id: 'feature-1',
            name: '',
            kind: 'label-place-minor',
            layerId: c.project.layers.find(layer => layer.category === 'text')!.id,
            geometry: { type: 'text', position: { x: 0, y: 0 }, text: 'Town name', rotation: 0 },
        };
        c.rerender(c.renderPanel(['feature-0', 'feature-1']));
        const list = c.getByRole('list', { name: 'selectionList' });
        expect(within(list).getByText('unnamedFeature')).toBeInTheDocument();
        expect(within(list).getByText('Town name')).toBeInTheDocument();
        expect(within(list).getByRole('img', { name: 'label-place-minor' })).toBeInTheDocument();
        for (const row of within(list).getAllByRole('button')) expect(row.children).toHaveLength(2);
    });
});
