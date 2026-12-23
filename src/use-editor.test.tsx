import { StrictMode, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject } from './core/model';
import { useEditor } from './use-editor';

const storage = vi.hoisted(() => ({
    saveProject: vi.fn(),
    loadProject: vi.fn(),
    getSetting: vi.fn(),
    setSetting: vi.fn(),
}));
vi.mock('./storage/project-db', () => ({
    ProjectDB: class {
        saveProject = storage.saveProject;
        loadProject = storage.loadProject;
        getSetting = storage.getSetting;
        setSetting = storage.setSetting;
    },
}));

const wrapper = ({ children }: PropsWithChildren) => <StrictMode>{children}</StrictMode>;
async function flush() {
    await act(async () => {
        for (let i = 0; i < 12; i++) await Promise.resolve();
    });
}
async function advance(milliseconds: number) {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(milliseconds);
    });
    await flush();
}
function deferred() {
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

describe('useEditor persistence and history', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.resetAllMocks();
        storage.saveProject.mockResolvedValue(undefined);
        storage.loadProject.mockResolvedValue(undefined);
        storage.getSetting.mockResolvedValue(undefined);
        storage.setSetting.mockResolvedValue(undefined);
    });
    afterEach(() => {
        cleanup();
        vi.useRealTimers();
    });

    it('keeps each edit exactly once under StrictMode and increments versions through undo/redo', async () => {
        const { result } = renderHook(() => useEditor(), { wrapper });
        await flush();
        const initialName = result.current.project.name;
        act(() => {
            result.current.commit(draft => {
                draft.name += ' one';
            });
            result.current.commit(draft => {
                draft.name += ' two';
            });
        });
        expect(result.current.project.name).toBe(`${initialName} one two`);
        expect(result.current.project.contentVersion).toBe(2);
        act(() => result.current.undo());
        expect(result.current.project.name).toBe(`${initialName} one`);
        act(() => result.current.undo());
        expect(result.current.project.name).toBe(initialName);
        expect(result.current.project.contentVersion).toBe(4);
        expect(result.current.canUndo).toBe(false);
        act(() => result.current.redo());
        act(() => result.current.redo());
        expect(result.current.project.name).toBe(`${initialName} one two`);
        expect(result.current.project.contentVersion).toBe(6);
        expect(result.current.canRedo).toBe(false);
    });

    it('does not rewrite a hydrated generation or rotate its recovery on repeated save', async () => {
        const stored = { ...createProject('Stored world'), contentVersion: 7 };
        storage.getSetting.mockResolvedValue(stored.projectId);
        storage.loadProject.mockResolvedValue(stored);
        const { result } = renderHook(() => useEditor(), { wrapper });
        await flush();
        expect(result.current.project).toEqual(stored);
        expect(result.current.status).toBe('saved');
        await advance(1000);
        await act(async () => {
            await result.current.save();
            await result.current.save();
        });
        expect(storage.saveProject).not.toHaveBeenCalled();
        expect(result.current.status).toBe('saved');
    });

    it('debounces edits and never marks a newer edit saved when an older save finishes', async () => {
        const firstWrite = deferred();
        storage.saveProject.mockImplementationOnce(() => firstWrite.promise);
        const { result } = renderHook(() => useEditor(), { wrapper });
        await flush();
        act(() =>
            result.current.commit(draft => {
                draft.name = 'First edit';
            })
        );
        await advance(499);
        expect(storage.saveProject).not.toHaveBeenCalled();
        await advance(1);
        expect(storage.saveProject).toHaveBeenCalledTimes(1);
        expect(result.current.status).toBe('saving');
        act(() =>
            result.current.commit(draft => {
                draft.name = 'Second edit';
            })
        );
        await act(async () => {
            firstWrite.resolve();
        });
        await flush();
        expect(result.current.status).toBe('unsaved');
        await advance(500);
        expect(storage.saveProject).toHaveBeenCalledTimes(2);
        expect(storage.saveProject.mock.calls[1][1]).toBe(1);
        expect(storage.saveProject.mock.calls[1][0]).toMatchObject({ name: 'Second edit', contentVersion: 2 });
        expect(result.current.status).toBe('saved');
    });

    it('skips queued duplicate and stale snapshots without interrupting a newer autosave', async () => {
        const { result } = renderHook(() => useEditor(), { wrapper });
        await flush();
        await act(async () => {
            await result.current.save();
        });
        const stale = result.current.project;
        act(() =>
            result.current.commit(draft => {
                draft.name = 'Newest';
            })
        );
        await act(async () => {
            await result.current.save(stale);
        });
        expect(result.current.status).toBe('unsaved');
        await advance(500);
        expect(storage.saveProject).toHaveBeenCalledTimes(2);
        const newest = result.current.project;
        await act(async () => {
            await Promise.all([result.current.save(newest), result.current.save(newest), result.current.save(stale)]);
        });
        expect(storage.saveProject).toHaveBeenCalledTimes(2);
        expect(result.current.status).toBe('saved');
    });

    it('drains the latest edit before switching and refreshes a library document read before the save', async () => {
        const write = deferred();
        storage.saveProject.mockImplementationOnce(() => write.promise);
        const { result } = renderHook(() => useEditor(), { wrapper });
        await flush();
        const oldLibraryCopy = result.current.project;
        act(() =>
            result.current.commit(draft => {
                draft.name = 'First';
            })
        );
        let opened!: Promise<void>;
        act(() => {
            opened = result.current.open(oldLibraryCopy, true);
        });
        await flush();
        act(() =>
            result.current.commit(draft => {
                draft.name = 'Latest';
            })
        );
        const persistedAfterDrain = result.current.project;
        storage.loadProject.mockResolvedValue(persistedAfterDrain);
        await act(async () => {
            write.resolve();
            await opened;
        });
        expect(storage.saveProject).toHaveBeenCalledTimes(2);
        expect(storage.saveProject.mock.calls[1][0].name).toBe('Latest');
        expect(result.current.project.name).toBe('Latest');
        expect(result.current.project.contentVersion).toBe(2);
        expect(result.current.canUndo).toBe(false);
        await advance(1000);
        expect(storage.saveProject).toHaveBeenCalledTimes(2);
    });

    it('retains the unsaved world when a flush fails and permits an explicit retry', async () => {
        const { result } = renderHook(() => useEditor(), { wrapper });
        await flush();
        act(() =>
            result.current.commit(draft => {
                draft.name = 'Keep this edit';
            })
        );
        const originalId = result.current.project.projectId;
        storage.saveProject.mockRejectedValueOnce(new DOMException('Full', 'QuotaExceededError'));
        await act(async () => {
            await expect(result.current.open(createProject('Other'))).rejects.toMatchObject({
                name: 'QuotaExceededError',
            });
        });
        expect(result.current.project.projectId).toBe(originalId);
        expect(result.current.project.name).toBe('Keep this edit');
        expect(result.current.status).toBe('error');
        expect(result.current.saveError).toContain('Full');
        await act(async () => {
            await result.current.save();
        });
        expect(storage.saveProject.mock.calls[1][1]).toBe(0);
        expect(result.current.status).toBe('saved');
        expect(result.current.saveError).toBe('');
    });

    it('decouples setView from project state, contentVersion, and full document saves', async () => {
        const { result } = renderHook(() => useEditor(), { wrapper });
        await flush();
        await act(async () => {
            await result.current.save();
        });
        expect(storage.saveProject).toHaveBeenCalledTimes(1);
        const beforeProject = result.current.project;
        const nextView = { x: beforeProject.view.x + 120, y: beforeProject.view.y - 40, scale: 3 };
        act(() => {
            result.current.setView(nextView);
        });
        expect(result.current.view).toEqual(nextView);
        expect(result.current.project).toBe(beforeProject);
        expect(result.current.project.contentVersion).toBe(beforeProject.contentVersion);
        expect(result.current.status).toBe('saved');
        await advance(1000);
        expect(storage.saveProject).toHaveBeenCalledTimes(1);
        expect(storage.setSetting).toHaveBeenCalledWith(`view:${beforeProject.projectId}`, nextView);
    });
});
