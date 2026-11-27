import { MantineProvider } from '@mantine/core';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../core/model';
import BridgeExportPage from './export-page';

const state = vi.hoisted(() => ({
    get: vi.fn(),
    load: vi.fn(),
    save: vi.fn(),
    close: vi.fn(),
    build: vi.fn(),
    unregister: vi.fn(),
    register: vi.fn(),
    translate: (key: string) => key,
}));
vi.mock('../storage/project-db', () => ({
    ProjectDB: class {
        getSetting = state.get;
        loadProject = state.load;
        saveProject = state.save;
        close = state.close;
    },
}));
vi.mock('../package-client', () => ({ buildPackage: state.build }));
vi.mock('./map-transfer-channel', () => ({ registerMapTransferEndpoint: state.register }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: state.translate }),
}));

const setup = () => {
    const result = render(
        <MantineProvider env="test">
            <BridgeExportPage transferId="request-one" />
        </MantineProvider>
    );
    const endpoint = state.register.mock.calls.at(-1)![0] as { exportPackage: () => Promise<Blob> };
    return { ...result, exportPackage: endpoint.exportPackage };
};
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal(
        'matchMedia',
        vi.fn(() => ({
            matches: false,
            media: '',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
            onchange: null,
        }))
    );
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
    state.register.mockReturnValue(state.unregister);
    state.close.mockResolvedValue(undefined);
    state.save.mockResolvedValue(undefined);
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('stored RMW bridge exporter', () => {
    it('registers a scoped endpoint without starting editor autosave or creating a project', async () => {
        const c = setup();
        expect(state.register).toHaveBeenCalledWith(expect.objectContaining({ role: 'rmw', bridgeId: 'request-one' }));
        expect(state.get).not.toHaveBeenCalled();
        state.get.mockResolvedValue(undefined);
        await act(async () => {
            await expect(c.exportPackage()).rejects.toThrow('bridgeNoProject');
        });
        expect(state.load).not.toHaveBeenCalled();
        expect(state.save).not.toHaveBeenCalled();
        expect(state.build).not.toHaveBeenCalled();
        expect(c.getByRole('alert')).toHaveTextContent('bridgeNoProject');
        c.unmount();
        expect(state.unregister).toHaveBeenCalledOnce();
        expect(state.close).toHaveBeenCalledOnce();
    });

    it.each(['settings', 'project'])('propagates %s read failures without saving a blank fallback', async failure => {
        state.get.mockResolvedValue('existing-id');
        if (failure === 'settings') state.get.mockRejectedValue(new Error('Storage unavailable'));
        else state.load.mockRejectedValue(new Error('Storage unavailable'));
        const c = setup();
        await act(async () => {
            await expect(c.exportPackage()).rejects.toThrow('Storage unavailable');
        });
        expect(state.save).not.toHaveBeenCalled();
        expect(state.build).not.toHaveBeenCalled();
    });

    it('merges only publication metadata into the latest source with a version precondition', async () => {
        const source = createProject('Original');
        const latest = { ...source, name: 'A newer edit', contentVersion: 7, revision: 9 };
        const blob = new Blob(['map']);
        state.get.mockResolvedValue(source.projectId);
        state.load.mockResolvedValueOnce(source).mockResolvedValueOnce(latest);
        state.build.mockResolvedValue({ blob, project: { ...source, revision: 1 } });
        const c = setup();
        await act(async () => {
            expect(await c.exportPackage()).toBe(blob);
        });
        expect(state.save).toHaveBeenCalledWith(
            { ...latest, revision: 9, contentVersion: 8, updatedAt: expect.any(Number) },
            7,
            true
        );
    });

    it('rejects concurrent save conflicts without overwriting newer geometry', async () => {
        const source = createProject();
        state.get.mockResolvedValue(source.projectId);
        state.load.mockResolvedValue(source);
        state.build.mockResolvedValue({ blob: new Blob(['map']), project: { ...source, revision: 1 } });
        state.save.mockRejectedValue(new Error('Project changed: expected version 0, found 1'));
        const c = setup();
        await act(async () => {
            await expect(c.exportPackage()).rejects.toThrow('expected version');
        });
        expect(state.save).toHaveBeenCalledTimes(1);
        expect(state.save.mock.calls[0][1]).toBe(0);
        expect(state.save.mock.calls[0][2]).toBe(true);
    });

    it('does not recreate a project that was deleted while its package was generated', async () => {
        const source = createProject();
        state.get.mockResolvedValue(source.projectId);
        state.load.mockResolvedValueOnce(source).mockResolvedValueOnce(undefined);
        state.build.mockResolvedValue({ blob: new Blob(), project: { ...source, revision: 1 } });
        const c = setup();
        await act(async () => {
            await expect(c.exportPackage()).rejects.toThrow('project changed');
        });
        expect(state.save).not.toHaveBeenCalled();
    });

    it('stops an export after unmount before it can reopen storage or save a revision', async () => {
        const source = createProject();
        state.get.mockResolvedValue(source.projectId);
        state.load.mockResolvedValue(source);
        let finish!: (result: { blob: Blob; project: typeof source }) => void;
        state.build.mockImplementation(
            () =>
                new Promise(resolve => {
                    finish = resolve;
                })
        );
        const c = setup();
        let pending!: Promise<Blob>;
        await act(async () => {
            pending = c.exportPackage();
        });
        const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        c.unmount();
        finish({ blob: new Blob(), project: { ...source, revision: 1 } });
        await rejected;
        expect(state.close).toHaveBeenCalledOnce();
        expect(state.load).toHaveBeenCalledOnce();
        expect(state.save).not.toHaveBeenCalled();
    });
});
