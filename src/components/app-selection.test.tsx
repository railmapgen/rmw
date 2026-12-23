import { MantineProvider } from '@mantine/core';
import { setupTest } from '@railmapgen/mantine-components/utils';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { createProject, type Project } from '../core/model';
import App from './app-root';
import { Blob as NodeBlob } from 'node:buffer';

const state = vi.hoisted(() => ({
    project: undefined as Project | undefined,
    commit: vi.fn(),
    ready: true,
}));
const io = vi.hoisted(() => ({
    build: vi.fn(),
    download: vi.fn(),
    prepare: vi.fn(),
    send: vi.fn(),
    cancel: vi.fn(),
    save: vi.fn(),
    open: vi.fn(),
    listProjects: vi.fn(),
    deleteProject: vi.fn(),
    settings: new Map<string, unknown>(),
    exporter: undefined as (() => Promise<Blob>) | undefined,
}));
vi.mock('../package-client', () => ({ buildPackage: io.build, download: io.download }));
vi.mock('../bridge/map-transfer', () => ({ prepareRmpTransfer: io.prepare }));
vi.mock('../bridge/use-map-exporter', () => ({
    useRmwMapExporter: (exporter: () => Promise<Blob>) => {
        io.exporter = exporter;
    },
}));
vi.hoisted(() => {
    const values = new Map([['rmg-runtime__allowAnalytics', 'false']]);
    Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
            removeItem: (key: string) => values.delete(key),
        },
    });
    Object.defineProperty(document, 'fonts', {
        configurable: true,
        value: new EventTarget(),
    });
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
            ok: true,
            json: async () => ({ component: 'rmw', environment: 'DEV', version: 'test', instance: 'localhost' }),
        }))
    );
});
vi.mock('../use-editor', () => ({
    db: {
        getSetting: async (key: string) => structuredClone(io.settings.get(key)),
        setSetting: async (key: string, value: unknown) => {
            io.settings.set(key, structuredClone(value));
        },
        listProjects: io.listProjects,
        deleteProject: io.deleteProject,
    },
    useEditor: () => ({
        project: state.project!,
        view: state.project!.view,
        ready: state.ready,
        status: 'saved',
        saveError: '',
        commit: state.commit,
        transient: (change: (project: Project) => void) => change(state.project!),
        setView: vi.fn(),
        undo: vi.fn(),
        redo: vi.fn(),
        canUndo: false,
        canRedo: false,
        save: io.save,
        open: io.open,
    }),
}));
vi.mock('@railmapgen/rmg-runtime', () => ({
    default: {
        onLanguageChange: vi.fn(),
        getColourMode: () => 'system',
        getEnv: () => 'DEV',
        getAppVersion: () => 'test',
    },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: { language: 'en', resolvedLanguage: 'en', changeLanguage: vi.fn(async () => undefined) },
    }),
}));
vi.mock('../i18n', () => ({ categoryName: (kind: string) => kind, resolveLanguage: () => 'en' }));
vi.mock('./window-header', () => ({
    default: ({ leading, children }: { leading?: ReactNode; children?: ReactNode }) => (
        <header>
            {leading}
            {children}
        </header>
    ),
}));
vi.mock('./layer-panel', () => ({ default: () => null }));
vi.mock('./land-panel', () => ({ LandPanel: () => null }));
vi.mock('./properties-panel', () => ({
    default: ({
        selectedIds = [],
        onSelectFeature,
    }: {
        selectedIds?: string[];
        onSelectFeature?: (id: string) => void;
    }) => (
        <div data-testid="details-selection">
            {selectedIds.join(',')}
            {selectedIds.map(id => (
                <button key={id} onClick={() => onSelectFeature?.(id)}>
                    details {id}
                </button>
            ))}
        </div>
    ),
}));
vi.mock('./map-canvas', async () => {
    const React = await import('react');
    type Props = {
        selectedIds?: string[];
        selectionMode?: string;
        populationDensity?: string;
        onSelectMany?: (ids: string[]) => void;
        onDraft?: (active: boolean) => void;
    };
    return {
        MapCanvas: React.forwardRef(function TestCanvas(props: Props, ref) {
            React.useImperativeHandle(ref, () => ({ cancel: vi.fn(), undoDraft: () => false }));
            return (
                <div>
                    <output data-testid="canvas-mode">{props.selectionMode}</output>
                    <output data-testid="canvas-selection">{props.selectedIds?.join(',')}</output>
                    <output data-testid="canvas-population-density">{props.populationDensity}</output>
                    <button onClick={() => props.onSelectMany?.(['one', 'two', 'one', 'missing'])}>select group</button>
                    <button onClick={() => props.onDraft?.(true)}>start draft</button>
                </div>
            );
        }),
    };
});
beforeAll(() => setupTest());
beforeEach(() => {
    state.ready = true;
    io.settings.clear();
    const project = createProject();
    const road = project.layers.find(layer => layer.category === 'road')!;
    project.features = ['one', 'two'].map((id, index) => ({
        id,
        name: id,
        kind: 'road-local',
        layerId: road.id,
        geometry: {
            type: 'freeform',
            smoothing: 0,
            points: [
                { x: index * 10, y: 0 },
                { x: index * 10, y: 10 },
            ],
        },
    }));
    state.project = project;
    state.commit.mockReset().mockImplementation((change: (project: Project) => void) => change(state.project!));
    io.build.mockReset().mockImplementation(async (input: Project) => ({
        blob: new NodeBlob(['publication']),
        project: { ...input, revision: input.revision + 1 },
    }));
    io.download.mockReset();
    io.prepare.mockReset().mockReturnValue({ send: io.send, cancel: io.cancel });
    io.send.mockReset().mockResolvedValue(undefined);
    io.cancel.mockReset();
    io.save.mockReset().mockResolvedValue(undefined);
    io.open.mockReset().mockResolvedValue(undefined);
    io.listProjects.mockReset().mockResolvedValue([]);
    io.deleteProject.mockReset().mockResolvedValue(undefined);
});

describe('configuration and RMP exports', () => {
    type SetupResult = Awaited<ReturnType<typeof setup>>;
    async function openRmpMenu(c: SetupResult) {
        fireEvent.click(c.getByRole('button', { name: 'export' }));
        fireEvent.click(await c.findByRole('menuitem', { name: 'exportToRmp' }));
    }

    it('opens project information from the project library without a status bar', async () => {
        const c = await setup();
        expect(c.container.querySelector('.status-bar')).toBeNull();
        fireEvent.click(c.getByRole('button', { name: state.project!.name }));
        fireEvent.click(await c.findByRole('button', { name: 'projectInfo' }));
        expect(await c.findByRole('dialog', { name: 'projectInfo' })).toBeVisible();
        expect(c.getByRole('textbox', { name: 'name' })).toHaveValue(state.project!.name);
    });

    it('opens the project library from the map icon inside the project-name button', async () => {
        const c = await setup();
        const button = c.getByRole('button', { name: state.project!.name });
        const icon = button.querySelector('.mantine-Button-section[data-position="left"] svg');
        expect(icon).toBeTruthy();
        expect(icon!.closest('button')).toBe(button);
        fireEvent.click(icon!);
        expect(await c.findByRole('dialog', { name: 'projectLibrary' })).toBeVisible();
        expect(button).toHaveAttribute('aria-expanded', 'true');
        expect(io.listProjects).toHaveBeenCalledOnce();
    });

    it('keeps the desktop tools sidebar limited to drawing tools with distinct icons', async () => {
        const c = await setup();
        const sidebar = c.container.querySelector('.left-toolbar')!;
        const buttons = sidebar.querySelectorAll('button');
        expect(buttons).toHaveLength(8);
        expect(sidebar.querySelector('.toolbar-bottom')).toBeNull();
        const iconMarkups = Array.from(buttons, button => button.querySelector('svg')!.outerHTML);
        expect(new Set(iconMarkups).size).toBe(8);
    });

    it('omits the save-state indicator from the top header bar', async () => {
        const c = await setup();
        expect(c.container.querySelector('header .save-state')).toBeNull();
        expect(c.container.querySelector('.save-state')).toBeNull();
    });

    it('confirms project deletion with ConfirmModal instead of window.confirm', async () => {
        const confirmSpy = vi.spyOn(window, 'confirm');
        io.listProjects.mockResolvedValue([
            {
                projectId: 'other-project',
                name: 'Other World',
                blockCount: 1,
                featureCount: 2,
                updatedAt: Date.now(),
            },
        ]);
        const c = await setup();
        fireEvent.click(c.getByRole('button', { name: state.project!.name }));
        expect(await c.findByText('Other World')).toBeVisible();

        fireEvent.click(c.getByRole('button', { name: 'delete' }));
        expect(confirmSpy).not.toHaveBeenCalled();
        const confirmDialog = await c.findByRole('dialog', { name: 'delete' });
        expect(within(confirmDialog).getByText('projectDelete')).toBeVisible();

        fireEvent.click(within(confirmDialog).getByRole('button', { name: 'cancel' }));
        await waitFor(() => expect(c.queryByRole('dialog', { name: 'delete' })).toBeNull());
        expect(io.deleteProject).not.toHaveBeenCalled();

        fireEvent.click(c.getByRole('button', { name: 'delete' }));
        const reopened = await c.findByRole('dialog', { name: 'delete' });
        fireEvent.click(within(reopened).getByRole('button', { name: 'delete' }));
        await waitFor(() => expect(io.deleteProject).toHaveBeenCalledWith('other-project'));
        confirmSpy.mockRestore();
    });

    it('exports a configuration without generating tiles or advancing the published revision', async () => {
        const c = await setup();
        fireEvent.click(c.getByRole('button', { name: 'export' }));
        fireEvent.click(await c.findByRole('menuitem', { name: 'exportConfig' }));
        expect(io.download).toHaveBeenCalledWith(expect.any(Blob), `${state.project!.name}.rmw`);
        expect(io.build).not.toHaveBeenCalled();
        expect(state.project!.revision).toBe(0);
    });

    it('opens RMP before asynchronous generation and persists the publication before sending it', async () => {
        const c = await setup();
        await openRmpMenu(c);
        fireEvent.click(await c.findByRole('menuitem', { name: 'sendToRmp' }));
        await waitFor(() => expect(io.send).toHaveBeenCalledTimes(1));
        expect(io.prepare.mock.invocationCallOrder[0]).toBeLessThan(io.build.mock.invocationCallOrder[0]);
        expect(io.save.mock.invocationCallOrder[0]).toBeLessThan(io.send.mock.invocationCallOrder[0]);
        expect(state.project!.revision).toBe(1);
        expect(io.download).not.toHaveBeenCalled();
    });

    it('keeps newer edits and revisions when a publication finishes', async () => {
        let complete!: (value: { blob: Blob; project: Project }) => void;
        const snapshot = structuredClone(state.project!);
        io.build.mockImplementationOnce(
            () =>
                new Promise(resolve => {
                    complete = resolve;
                })
        );
        const c = await setup();
        await openRmpMenu(c);
        fireEvent.click(await c.findByRole('menuitem', { name: 'downloadRmpPackage' }));
        await expect(io.exporter!()).rejects.toThrow('mapNotReady');
        state.project!.name = 'Edited while publishing';
        state.project!.revision = 5;
        c.refresh();
        await act(async () => complete({ blob: new Blob(['publication']), project: { ...snapshot, revision: 1 } }));
        await waitFor(() => expect(io.download).toHaveBeenCalledTimes(1));
        expect(state.project).toMatchObject({ name: 'Edited while publishing', revision: 5 });
        expect(io.save).toHaveBeenCalledTimes(1);
    });

    it('cancels transfer when publication fails and leaves the revision intact', async () => {
        io.build.mockRejectedValueOnce(new Error('Failed to publish'));
        const c = await setup();
        await openRmpMenu(c);
        fireEvent.click(await c.findByRole('menuitem', { name: 'sendToRmp' }));
        await waitFor(() => expect(io.cancel).toHaveBeenCalledTimes(1));
        expect(io.send).not.toHaveBeenCalled();
        expect(state.project!.revision).toBe(0);
    });

    it('opens configuration JSON as a fresh local project while preserving map identity', async () => {
        const c = await setup();
        const source = { ...state.project!, contentVersion: 9, revision: 3 };
        const file = new NodeBlob([JSON.stringify(source)]);
        fireEvent.change(c.container.querySelector('input[type="file"]')!, { target: { files: [file] } });
        await waitFor(() => expect(io.open).toHaveBeenCalledTimes(1));
        const opened = io.open.mock.calls[0][0] as Project;
        expect(opened.projectId).not.toBe(source.projectId);
        expect(opened).toMatchObject({ mapId: source.mapId, revision: 3, contentVersion: 0 });
    });

    it('rejects reverse export requests before initialization and while a draft is active', async () => {
        state.ready = false;
        const c = await setup();
        await expect(io.exporter!()).rejects.toThrow('mapNotReady');
        state.ready = true;
        c.refresh();
        fireEvent.click(c.getByText('start draft'));
        await expect(io.exporter!()).rejects.toThrow('mapNotReady');
        expect(io.build).not.toHaveBeenCalled();
    });
});
afterEach(() => cleanup());
const setup = async () => {
    const content = () => (
        <MantineProvider env="test">
            <App />
        </MantineProvider>
    );
    const result = render(content());
    await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
    });
    return { ...result, refresh: () => result.rerender(content()) };
};

describe('drawing tool preferences', () => {
    type SetupResult = Awaited<ReturnType<typeof setup>>;
    function chooseOption(c: SetupResult, name: string, option: string) {
        fireEvent.click(c.getByRole('combobox', { name }));
        fireEvent.click(c.getByRole('option', { name: option }));
    }

    it('restores each tool’s last classification and curve mode after tool changes and reloads', async () => {
        const choices = [
            { tool: 'road', kind: 'road-arterial', mode: 'freeform' },
            { tool: 'rail', kind: 'rail-national', mode: 'straight' },
            { tool: 'river', mode: 'freeform' },
            { tool: 'terrain', kind: 'area-water', mode: 'straight' },
            { tool: 'text', kind: 'label-place-major' },
        ];
        const c = await setup();
        for (const { tool, kind, mode } of choices) {
            fireEvent.click(c.getByRole('button', { name: tool }));
            if (kind) chooseOption(c, 'category', kind);
            if (mode) fireEvent.click(c.getByLabelText(mode));
        }

        async function expectChoices(view: SetupResult) {
            for (const { tool, kind, mode } of choices) {
                fireEvent.click(view.getByRole('button', { name: tool }));
                await waitFor(() => {
                    if (kind) expect(view.getByRole('combobox', { name: 'category' })).toHaveValue(kind);
                    if (mode) expect(view.getByLabelText(mode)).toBeChecked();
                });
            }
        }

        await expectChoices(c);
        c.unmount();
        await expectChoices(await setup());
    });

    it('restores building brush settings and population density after tool changes and reloads', async () => {
        const c = await setup();
        fireEvent.click(c.getByRole('button', { name: 'terrain' }));
        expect(c.queryByRole('combobox', { name: 'populationDensity' })).toBeNull();

        fireEvent.click(c.getByRole('button', { name: 'building' }));
        expect(c.getByLabelText('buildingOutline')).toBeChecked();
        expect(c.getByRole('combobox', { name: 'populationDensity' })).toHaveValue('densityMedium');
        fireEvent.click(c.getByLabelText('straight'));
        chooseOption(c, 'populationDensity', 'densityHigh');
        expect(c.getByTestId('canvas-population-density')).toHaveTextContent('high');

        fireEvent.click(c.getByLabelText('buildingBrush'));
        const brushChoices = [
            { setting: 'buildingSize', option: 'large' },
            { setting: 'brushSize', option: 'small' },
            { setting: 'brushDensity', option: 'densityLow' },
        ];
        const brushOption = (view: SetupResult, setting: string, option: string) =>
            within(view.getByRole('radiogroup', { name: setting })).getByLabelText(option);
        for (const { setting, option } of brushChoices) fireEvent.click(brushOption(c, setting, option));

        async function expectChoices(view: SetupResult) {
            fireEvent.click(view.getByRole('button', { name: 'building' }));
            await waitFor(() => {
                expect(view.getByLabelText('straight')).toBeChecked();
                expect(view.getByLabelText('buildingBrush')).toBeChecked();
                expect(view.getByRole('combobox', { name: 'populationDensity' })).toHaveValue('densityHigh');
                for (const { setting, option } of brushChoices)
                    expect(brushOption(view, setting, option)).toBeChecked();
            });
        }

        fireEvent.click(c.getByRole('button', { name: 'terrain' }));
        await expectChoices(c);
        c.unmount();
        await expectChoices(await setup());
    });
});

describe('selection toolbar and app state', () => {
    it('defaults to single selection and makes each selection tool available', async () => {
        const c = await setup();
        expect(c.getByLabelText('selectSingle')).toBeChecked();
        fireEvent.click(c.getByLabelText('selectBox'));
        expect(c.getByTestId('canvas-mode')).toHaveTextContent('box');
        fireEvent.click(c.getByLabelText('selectLasso'));
        expect(c.getByTestId('canvas-mode')).toHaveTextContent('lasso');
    });

    it('deduplicates multi-selection, then jumps to single selection from a details entry', async () => {
        const c = await setup();
        fireEvent.click(c.getByLabelText('selectBox'));
        fireEvent.click(c.getByText('select group'));
        expect(c.getByTestId('canvas-selection')).toHaveTextContent('one,two');
        fireEvent.click(c.getByText('details two'));
        expect(c.getByTestId('canvas-selection')).toHaveTextContent('two');
        expect(c.getByLabelText('selectSingle')).toBeChecked();
    });

    it('clears all selected objects with Escape', async () => {
        const c = await setup();
        fireEvent.click(c.getByText('select group'));
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(c.getByTestId('canvas-selection')).toBeEmptyDOMElement();
        expect(c.getByTestId('details-selection')).toBeEmptyDOMElement();
    });

    it('deletes the selected group in a single edit and clears the selection', async () => {
        const c = await setup();
        fireEvent.click(c.getByText('select group'));
        fireEvent.keyDown(window, { key: 'Delete' });
        expect(state.commit).toHaveBeenCalledTimes(1);
        expect(state.project!.features).toEqual([]);
        expect(c.getByTestId('canvas-selection')).toBeEmptyDOMElement();
    });

    it('prunes objects removed by project history without losing the remaining selected object', async () => {
        const c = await setup();
        fireEvent.click(c.getByText('select group'));
        state.project = {
            ...state.project!,
            features: state.project!.features.filter(feature => feature.id === 'two'),
        };
        c.refresh();
        expect(c.getByTestId('canvas-selection')).toHaveTextContent('two');
    });
});

describe('right sidebar splitter', () => {
    function mockSidebarGeometry(container: HTMLElement, sidebarHeight = 809, splitterHeight = 9, layersHeight = 480) {
        const sidebar = container.querySelector('.right-sidebar') as HTMLElement;
        const layers = container.querySelector('.layers-section') as HTMLElement;
        const splitter = container.querySelector('.sidebar-splitter') as HTMLElement;
        const rect = (height: number): DOMRect =>
            ({
                x: 0,
                y: 0,
                top: 0,
                left: 0,
                right: 288,
                bottom: height,
                width: 288,
                height,
                toJSON: () => ({}),
            }) as DOMRect;
        vi.spyOn(sidebar, 'getBoundingClientRect').mockReturnValue(rect(sidebarHeight));
        vi.spyOn(splitter, 'getBoundingClientRect').mockReturnValue(rect(splitterHeight));
        vi.spyOn(layers, 'getBoundingClientRect').mockReturnValue(rect(layersHeight));
    }

    it('drags to resize the Layers and Properties split, clamps to min-height bounds, and persists across reloads', async () => {
        const c = await setup();
        mockSidebarGeometry(c.container);
        const splitter = c.getByRole('separator', { name: 'resizePanels' });
        const layers = c.container.querySelector('.layers-section') as HTMLElement;
        const properties = c.container.querySelector('.properties-section') as HTMLElement;

        expect(splitter).toHaveAttribute('aria-orientation', 'horizontal');
        expect(splitter).toHaveAttribute('aria-valuenow', '60');

        fireEvent.pointerDown(splitter, { button: 2, pointerId: 1, clientY: 480 });
        fireEvent.pointerMove(window, { pointerId: 1, clientY: 560 });
        expect(splitter).toHaveAttribute('aria-valuenow', '60');

        fireEvent.pointerDown(splitter, { button: 0, pointerId: 1, clientY: 480 });
        expect(splitter).toHaveClass('dragging');
        fireEvent.pointerMove(window, { pointerId: 1, clientY: 560 });
        expect(splitter).toHaveAttribute('aria-valuenow', '70');
        expect(layers.style.flexGrow).toBe('0.7');
        expect(Number(properties.style.flexGrow)).toBeCloseTo(0.3, 5);

        fireEvent.pointerMove(window, { pointerId: 1, clientY: 1200 });
        expect(splitter).toHaveAttribute('aria-valuenow', '80');

        fireEvent.pointerUp(window, { pointerId: 1, clientY: 1200 });
        expect(splitter).not.toHaveClass('dragging');
        await waitFor(() => expect(io.settings.get('sidebarSplit')).toBeCloseTo(0.8, 5));

        c.unmount();
        const reloaded = await setup();
        expect(reloaded.getByRole('separator', { name: 'resizePanels' })).toHaveAttribute('aria-valuenow', '80');
    });

    it('supports keyboard adjustment and double-click reset to default', async () => {
        const c = await setup();
        mockSidebarGeometry(c.container);
        const splitter = c.getByRole('separator', { name: 'resizePanels' });

        fireEvent.keyDown(splitter, { key: 'ArrowUp' });
        expect(splitter).toHaveAttribute('aria-valuenow', '55');
        fireEvent.keyDown(splitter, { key: 'ArrowDown', shiftKey: true });
        expect(splitter).toHaveAttribute('aria-valuenow', '65');
        fireEvent.keyDown(splitter, { key: 'Home' });
        expect(splitter).toHaveAttribute('aria-valuenow', '20');
        fireEvent.keyDown(splitter, { key: 'End' });
        expect(splitter).toHaveAttribute('aria-valuenow', '80');

        fireEvent.doubleClick(splitter);
        expect(splitter).toHaveAttribute('aria-valuenow', '60');
        await waitFor(() => expect(io.settings.get('sidebarSplit')).toBeCloseTo(0.6, 5));
    });
});
