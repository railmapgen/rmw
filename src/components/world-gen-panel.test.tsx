import { MantineProvider } from '@mantine/core';
import { setupTest } from '@railmapgen/mantine-components/utils';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { blockTiles, createProject, type Project } from '../core/model';
import { generateBlocksFeatures, loadNamePool } from '../core/world-gen';
import * as worldGenNames from '../core/world-gen/names';
import { formatDimensionsKm } from '../core/map-scale';
import { WorldGenPanel } from './world-gen-panel';

const mockState = vi.hoisted(() => ({
    language: 'zh-Hans',
    draw: vi.fn(() => Promise.resolve()),
    getSetting: vi.fn<() => Promise<unknown>>(() => Promise.resolve(undefined)),
    setSetting: vi.fn(() => Promise.resolve()),
}));

vi.mock('../render/tile-renderer', () => ({
    TileRenderer: class {
        draw = mockState.draw;
        dispose() {}
    },
}));

vi.mock('../use-editor', () => ({
    db: {
        getSetting: mockState.getSetting,
        setSetting: mockState.setSetting,
    },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}:${JSON.stringify(opts)}` : key),
        i18n: {
            language: mockState.language,
            resolvedLanguage: mockState.language,
        },
    }),
}));

beforeAll(() => setupTest());
beforeEach(() => {
    mockState.language = 'zh-Hans';
    mockState.draw.mockClear();
    mockState.getSetting.mockClear();
    mockState.setSetting.mockClear();
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

function setup(project = createProject()) {
    const onCommit = vi.fn((change: (draft: Project) => void) => change(project));
    const onClose = vi.fn();
    const onOpenExpand = vi.fn();
    const onNotify = vi.fn();
    const view = render(
        <MantineProvider env="test">
            <WorldGenPanel
                project={project}
                onCommit={onCommit}
                onClose={onClose}
                onOpenExpand={onOpenExpand}
                onNotify={onNotify}
            />
        </MantineProvider>
    );
    return { ...view, project, onCommit, onClose, onOpenExpand, onNotify };
}

describe('WorldGenPanel', () => {
    it('generates terrain, roads, and optional buildings on an empty world in one commit', async () => {
        const panel = setup();
        const button = panel.getByRole('button', { name: 'worldGen.generate' });
        await waitFor(() => expect(button).not.toBeDisabled());

        fireEvent.click(panel.getByLabelText('worldGen.includeBuildings'));
        fireEvent.click(button);

        await waitFor(() => expect(panel.onCommit).toHaveBeenCalledOnce());
        expect(panel.onClose).toHaveBeenCalledOnce();
        expect(panel.project.features.length).toBeGreaterThan(0);
        expect(panel.project.features.some(f => f.kind.startsWith('road-'))).toBe(true);
        expect(panel.project.features.some(f => f.kind === 'building')).toBe(true);
        expect(mockState.setSetting).toHaveBeenCalledWith(
            expect.stringContaining('worldGen.'),
            expect.objectContaining({
                populationDensity: 'medium',
                coreSize: 'medium',
                cityCenter: expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
            })
        );
    });

    it('shows a loading state on the generate button while generation runs', async () => {
        const panel = setup();
        const button = panel.getByRole('button', { name: 'worldGen.generate' });
        await waitFor(() => expect(button).not.toBeDisabled());

        fireEvent.click(button);
        expect(button).toHaveAttribute('data-loading', 'true');

        await waitFor(() => expect(panel.onCommit).toHaveBeenCalledOnce());
        expect(panel.onClose).toHaveBeenCalledOnce();
    });

    it('lets users switch population density to extreme before generating', async () => {
        const panel = setup();
        const button = panel.getByRole('button', { name: 'worldGen.generate' });
        await waitFor(() => expect(button).not.toBeDisabled());

        fireEvent.click(panel.getByLabelText('worldGen.densityExtreme'));
        fireEvent.click(button);

        await waitFor(() =>
            expect(mockState.setSetting).toHaveBeenCalledWith(
                expect.stringContaining('worldGen.'),
                expect.objectContaining({ populationDensity: 'extreme' })
            )
        );
        await waitFor(() => expect(panel.onClose).toHaveBeenCalledOnce());
    });

    it('lets users switch urban core size to huge before generating', async () => {
        const panel = setup();
        const button = panel.getByRole('button', { name: 'worldGen.generate' });
        await waitFor(() => expect(button).not.toBeDisabled());

        fireEvent.click(panel.getByLabelText('worldGen.coreSizes.huge'));
        fireEvent.click(button);

        await waitFor(() =>
            expect(mockState.setSetting).toHaveBeenCalledWith(
                expect.stringContaining('worldGen.'),
                expect.objectContaining({ coreSize: 'huge' })
            )
        );
        await waitFor(() => expect(panel.onClose).toHaveBeenCalledOnce());
    });

    it('auto-selects newly expanded blank blocks for continuation without overwriting filled blocks', async () => {
        const project = createProject();
        const pool = await loadNamePool('zh-Hans');
        project.features = generateBlocksFeatures({
            seed: 'INITIAL',
            style: 'plain',
            includeRoads: true,
            includeBuildings: false,
            blocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool: pool,
        });
        const initialCount = project.features.length;
        project.tiles.push(...blockTiles({ x: 1, y: 0 }));

        const panel = setup(project);
        const button = panel.getByRole('button', { name: 'worldGen.continueGenerate' });
        await waitFor(() => expect(button).not.toBeDisabled());

        const cell0 = panel.getByRole('button', { name: /0, 0/ });
        const cell1 = panel.getByRole('button', { name: /1, 0/ });
        expect(cell0).toHaveAttribute('aria-pressed', 'false');
        expect(cell1).toHaveAttribute('aria-pressed', 'true');

        fireEvent.click(button);
        await waitFor(() => expect(panel.onCommit).toHaveBeenCalledOnce());
        expect(project.features.length).toBeGreaterThan(initialCount);
        expect(mockState.setSetting).toHaveBeenCalledWith(
            expect.stringContaining('worldGen.'),
            expect.objectContaining({
                blockStyles: expect.objectContaining({ '1,0': 'plain' }),
            })
        );
    });

    it('persists per-block styles when switching terrain style on continuation', async () => {
        const project = createProject();
        const pool = await loadNamePool('zh-Hans');
        project.features = generateBlocksFeatures({
            seed: 'SWITCH-STYLE',
            style: 'plain',
            includeRoads: true,
            includeBuildings: false,
            blocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool: pool,
        });
        project.tiles.push(...blockTiles({ x: 1, y: 0 }));
        mockState.getSetting.mockResolvedValueOnce({
            seed: 'SWITCH-STYLE',
            style: 'plain',
            populationDensity: 'medium',
            includeRoads: true,
            includeBuildings: false,
            blockStyles: { '0,0': 'plain' },
        });

        const panel = setup(project);
        const button = panel.getByRole('button', { name: 'worldGen.continueGenerate' });
        await waitFor(() => expect(button).not.toBeDisabled());

        // Switch style to coastal for the newly added blank block {1,0}.
        fireEvent.click(panel.getByLabelText('worldGen.styles.coastal'));
        fireEvent.click(button);

        await waitFor(() => expect(panel.onCommit).toHaveBeenCalledOnce());
        expect(mockState.setSetting).toHaveBeenCalledWith(
            expect.stringContaining('worldGen.'),
            expect.objectContaining({
                style: 'coastal',
                blockStyles: { '0,0': 'plain', '1,0': 'coastal' },
            })
        );
    });

    it('asks confirmation via in-app modal before regenerating populated blocks and lets users toggle blocks manually', async () => {
        const project = createProject();
        const pool = await loadNamePool('en');
        project.features = generateBlocksFeatures({
            seed: 'POP-1',
            style: 'island',
            includeRoads: true,
            includeBuildings: false,
            blocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool: pool,
        });
        const confirmSpy = vi.spyOn(window, 'confirm');
        const panel = setup(project);

        const button = panel.getByRole('button', { name: 'worldGen.regenerate' });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);

        expect(confirmSpy).not.toHaveBeenCalled();
        expect(await panel.findByText('worldGen.regenerateConfirm')).toBeInTheDocument();

        // Cancel closes the confirmation modal without committing.
        fireEvent.click(panel.getByRole('button', { name: 'cancel' }));
        await waitFor(() => expect(panel.queryByText('worldGen.regenerateConfirm')).not.toBeInTheDocument());
        expect(panel.onCommit).not.toHaveBeenCalled();

        // Toggling off the only selected block disables generation.
        fireEvent.click(panel.getByRole('button', { name: /0, 0/ }));
        expect(panel.getByRole('button', { name: 'worldGen.generate' })).toBeDisabled();

        // Re-select and confirm in the modal proceeds with regeneration.
        fireEvent.click(panel.getByRole('button', { name: /0, 0/ }));
        fireEvent.click(panel.getByRole('button', { name: 'worldGen.regenerate' }));
        expect(await panel.findByText('worldGen.regenerateConfirm')).toBeInTheDocument();
        fireEvent.click(panel.getByRole('button', { name: 'confirm' }));
        await waitFor(() => expect(panel.onCommit).toHaveBeenCalledOnce());
        expect(panel.onClose).toHaveBeenCalledOnce();
    });

    it('picks road names matching the active UI language', async () => {
        mockState.language = 'en';
        const enPool = await loadNamePool('en');
        const enRoads = new Set([...enPool.expressway, ...enPool.arterial, ...enPool.collector]);

        const panel = setup();
        const button = panel.getByRole('button', { name: 'worldGen.generate' });
        await waitFor(() => expect(button).not.toBeDisabled());
        fireEvent.click(button);

        await waitFor(() => expect(panel.onCommit).toHaveBeenCalledOnce());
        const namedRoads = panel.project.features.filter(f => f.kind.startsWith('road-') && f.name);
        expect(namedRoads.length).toBeGreaterThan(0);
        for (const road of namedRoads) {
            expect(enRoads.has(road.name)).toBe(true);
        }
    });

    it('runs generation in a Web Worker, supports canceling via close, and commits worker results', async () => {
        const instances: {
            onmessage: ((event: MessageEvent<{ result?: Project['features']; error?: string }>) => void) | null;
            onerror: ((event: ErrorEvent) => void) | null;
            postMessage: ReturnType<typeof vi.fn>;
            terminate: ReturnType<typeof vi.fn>;
        }[] = [];
        const originalWorker = globalThis.Worker;
        class MockWorker {
            onmessage: ((event: MessageEvent<{ result?: Project['features']; error?: string }>) => void) | null = null;
            onerror: ((event: ErrorEvent) => void) | null = null;
            postMessage = vi.fn();
            terminate = vi.fn();
            constructor() {
                instances.push(this);
            }
        }
        vi.stubGlobal('Worker', MockWorker);

        try {
            const panel = setup();
            const button = panel.getByRole('button', { name: 'worldGen.generate' });
            await waitFor(() => expect(button).not.toBeDisabled());

            // 1. Clicking Generate spawns the worker and keeps loading=true while pending.
            fireEvent.click(button);
            expect(instances).toHaveLength(1);
            expect(instances[0].postMessage).toHaveBeenCalledOnce();
            expect(button).toHaveAttribute('data-loading', 'true');

            // 2. Clicking Close mid-generation terminates the worker without committing or persisting settings.
            fireEvent.click(panel.getByRole('button', { name: 'close' }));
            expect(instances[0].terminate).toHaveBeenCalledOnce();
            expect(panel.onCommit).not.toHaveBeenCalled();
            expect(mockState.setSetting).not.toHaveBeenCalled();
            expect(panel.onClose).toHaveBeenCalledOnce();

            // 3. On a fresh run, replying from the worker commits its features and closes.
            panel.unmount();
            const panel2 = setup();
            const button2 = panel2.getByRole('button', { name: 'worldGen.generate' });
            await waitFor(() => expect(button2).not.toBeDisabled());
            fireEvent.click(button2);
            expect(instances).toHaveLength(2);
            const mockFeature: Project['features'][number] = {
                id: 'worker-park',
                name: 'Worker Park',
                kind: 'area-park',
                layerId: panel2.project.layers.find(l => l.category === 'terrain')!.id,
                geometry: {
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
                labels: [],
            };
            instances[1].onmessage?.({ data: { result: [mockFeature] } } as MessageEvent<{
                result?: Project['features'];
                error?: string;
            }>);
            await waitFor(() => expect(panel2.onCommit).toHaveBeenCalledOnce());
            expect(instances[1].terminate).toHaveBeenCalledOnce();
            expect(panel2.project.features).toEqual([mockFeature]);
            expect(panel2.onClose).toHaveBeenCalledOnce();
        } finally {
            vi.stubGlobal('Worker', originalWorker);
        }
    });

    it('defers plot preview drawing asynchronously and shows loading indicator until complete', async () => {
        const project = createProject();
        project.features = [
            {
                id: 'park-1',
                name: 'Park',
                kind: 'area-park',
                layerId: project.layers.find(l => l.category === 'terrain')!.id,
                geometry: {
                    type: 'polygon',
                    polygons: [
                        [
                            [
                                [0, 0],
                                [100, 0],
                                [100, 100],
                            ],
                        ],
                    ],
                },
                labels: [],
            },
        ];

        let resolveDraw!: () => void;
        mockState.draw.mockImplementationOnce(
            () =>
                new Promise<void>(resolve => {
                    resolveDraw = resolve;
                })
        );

        const panel = setup(project);
        // Plot grid renders immediately and preview draw is deferred until after paint.
        expect(panel.getByRole('button', { name: /0, 0/ })).toBeInTheDocument();
        expect(panel.getByRole('status')).toHaveTextContent('worldGen.loadingPreview');
        expect(mockState.draw).not.toHaveBeenCalled();

        await waitFor(() => expect(mockState.draw).toHaveBeenCalledOnce());
        expect(panel.getByRole('status')).toHaveTextContent('worldGen.loadingPreview');

        resolveDraw();
        await waitFor(() => expect(panel.queryByRole('status')).not.toBeInTheDocument());
    });

    it('cancels deferred plot preview when closed before rendering starts', async () => {
        const project = createProject();
        project.features = [
            {
                id: 'park-1',
                name: 'Park',
                kind: 'area-park',
                layerId: project.layers.find(l => l.category === 'terrain')!.id,
                geometry: {
                    type: 'polygon',
                    polygons: [
                        [
                            [
                                [0, 0],
                                [100, 0],
                                [100, 100],
                            ],
                        ],
                    ],
                },
                labels: [],
            },
        ];

        const panel = setup(project);
        expect(mockState.draw).not.toHaveBeenCalled();
        panel.unmount();

        await new Promise(resolve => setTimeout(resolve, 50));
        expect(mockState.draw).not.toHaveBeenCalled();
    });

    it('skips plot preview loading indicator and draw on an empty project', async () => {
        const panel = setup(createProject());
        expect(panel.queryByRole('status')).not.toBeInTheDocument();

        await new Promise(resolve => setTimeout(resolve, 50));
        expect(panel.queryByRole('status')).not.toBeInTheDocument();
        expect(mockState.draw).not.toHaveBeenCalled();
    });

    it('shows full world km dimensions after plot count even when only a subset is selected', async () => {
        const single = setup();
        const singleDim = formatDimensionsKm([{ x: 0, y: 0 }]);
        expect(single.getByText(new RegExp(singleDim.replace('.', '\\.')))).toBeInTheDocument();
        single.unmount();

        const project = createProject();
        const pool = await loadNamePool('zh-Hans');
        project.features = generateBlocksFeatures({
            seed: 'DIM-TEST',
            style: 'plain',
            includeRoads: false,
            includeBuildings: false,
            blocks: [{ x: 0, y: 0 }],
            layers: project.layers,
            namePool: pool,
        });
        project.tiles.push(...blockTiles({ x: 1, y: 0 }));

        const panel = setup(project);
        const button = panel.getByRole('button', { name: 'worldGen.continueGenerate' });
        await waitFor(() => expect(button).not.toBeDisabled());
        const fullDim = formatDimensionsKm([
            { x: 0, y: 0 },
            { x: 1, y: 0 },
        ]);
        expect(panel.getByText(new RegExp(`"count":1,"total":2.*${fullDim}`))).toBeInTheDocument();
    });

    it('notifies the user via toast when loading the name pool fails', async () => {
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const loadSpy = vi.spyOn(worldGenNames, 'loadNamePool').mockRejectedValueOnce(new Error('network error'));

        const panel = setup();
        await waitFor(() =>
            expect(panel.onNotify).toHaveBeenCalledWith('worldGen.namePoolError', {
                title: 'error',
                status: 'error',
            })
        );
        expect(panel.getByRole('button', { name: 'worldGen.generate' })).toBeDisabled();
        expect(loadSpy).toHaveBeenCalledOnce();
        expect(errSpy).toHaveBeenCalled();
    });
});
