import { useCallback, useEffect, useRef, useState } from 'react';
import { createNextState } from '@reduxjs/toolkit';
import { createProject, type Project, type View } from './core/model';
import { ProjectDB } from './storage/project-db';

export const db = new ProjectDB();
type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'error';

const isValidView = (value: unknown): value is View =>
    !!value &&
    typeof value === 'object' &&
    Number.isFinite((value as View).x) &&
    Number.isFinite((value as View).y) &&
    Number.isFinite((value as View).scale) &&
    (value as View).scale > 0;

const viewSettingKey = (projectId: string) => `view:${projectId}`;

export function useEditor() {
    const [project, setProject] = useState<Project>(() => createProject());
    const [view, setViewState] = useState<View>(() => project.view);
    const [ready, setReady] = useState(false);
    const [status, setStatus] = useState<SaveStatus>('saving');
    const [saveError, setSaveError] = useState('');
    // Publish through this ref, never an impure React state updater. Several
    // edits in one event therefore see the latest edit even before rendering.
    const current = useRef(project);
    const viewRef = useRef<View>(project.view);
    const past = useRef<Project[]>([]);
    const future = useRef<Project[]>([]);
    const versions = useRef(new Map<string, number>());
    const queue = useRef<Promise<void>>(Promise.resolve());
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const viewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const mounted = useRef(false);
    const navigation = useRef(0);
    const switching = useRef(false);
    const lastProjectId = useRef<string | undefined>(undefined);

    const publish = useCallback((next: Project) => {
        current.current = next;
        setProject(next);
    }, []);

    const publishView = useCallback((next: View) => {
        viewRef.current = next;
        setViewState(next);
    }, []);

    const save = useCallback((snapshot: Project = current.current): Promise<void> => {
        const matchesCurrent = () =>
            current.current.projectId === snapshot.projectId &&
            current.current.contentVersion === snapshot.contentVersion;
        if (matchesCurrent()) {
            clearTimeout(timer.current);
            if (mounted.current) setStatus('saving');
        }
        const job = queue.current.then(async () => {
            try {
                const persisted = versions.current.get(snapshot.projectId);
                // Equal saves must not rotate recovery; delayed older saves must not
                // replace a newer successfully persisted generation.
                if (persisted === undefined || snapshot.contentVersion > persisted) {
                    // Immer-produced snapshots are immutable, so skip synchronous structuredClone.
                    await db.saveProject(snapshot, persisted ?? 0, false, { immutable: true });
                    versions.current.set(snapshot.projectId, snapshot.contentVersion);
                }
                if (current.current.projectId === snapshot.projectId && lastProjectId.current !== snapshot.projectId) {
                    await db.setSetting('lastProjectId', snapshot.projectId);
                    lastProjectId.current = snapshot.projectId;
                }
                if (mounted.current && matchesCurrent()) {
                    clearTimeout(timer.current);
                    setStatus('saved');
                    setSaveError('');
                }
            } catch (error) {
                if (mounted.current && current.current.projectId === snapshot.projectId) {
                    setStatus('error');
                    setSaveError(String(error));
                }
                throw error;
            }
        });
        // Preserve rejection for the caller without poisoning subsequent writes.
        queue.current = job.then(
            () => undefined,
            () => undefined
        );
        return job;
    }, []);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            clearTimeout(timer.current);
            clearTimeout(viewTimer.current);
        };
    }, []);

    useEffect(() => {
        let active = true;
        const token = ++navigation.current;
        void (async () => {
            try {
                const id = await db.getSetting<string>('lastProjectId');
                const stored = id ? await db.loadProject(id) : undefined;
                if (!active || token !== navigation.current) return;
                lastProjectId.current = id;
                if (stored) {
                    const savedView = await db
                        .getSetting<View>(viewSettingKey(stored.projectId))
                        .catch(() => undefined);
                    if (!active || token !== navigation.current) return;
                    versions.current.set(stored.projectId, stored.contentVersion);
                    publish(stored);
                    publishView(isValidView(savedView) ? savedView : stored.view);
                    setStatus('saved');
                } else setStatus('unsaved');
            } catch (error) {
                if (active && token === navigation.current) {
                    setSaveError(String(error));
                    setStatus('error');
                }
            } finally {
                if (active && token === navigation.current) setReady(true);
            }
        })();
        return () => {
            active = false;
        };
    }, [publish, publishView]);

    useEffect(() => {
        if (!ready || switching.current || versions.current.get(project.projectId) === project.contentVersion) return;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
            if (current.current.projectId === project.projectId && !switching.current)
                void save().catch(() => undefined);
        }, 500);
        return () => clearTimeout(timer.current);
    }, [project, ready, save]);

    useEffect(() => {
        const handler = (event: BeforeUnloadEvent) => {
            if (status === 'unsaved' || status === 'saving' || status === 'error') event.preventDefault();
        };
        window.addEventListener('beforeunload', handler);
        return () => window.removeEventListener('beforeunload', handler);
    }, [status]);

    const changeProject = useCallback(
        (change: (draft: Project) => void, historical: boolean) => {
            const previous = current.current;
            const next = createNextState(previous, draft => {
                change(draft);
                draft.view = viewRef.current;
                draft.contentVersion = previous.contentVersion + 1;
                draft.updatedAt = Date.now();
            });
            if (historical) {
                past.current = [...past.current.slice(-59), previous];
                future.current = [];
            }
            publish(next);
            setStatus('unsaved');
        },
        [publish]
    );
    const commit = useCallback((change: (draft: Project) => void) => changeProject(change, true), [changeProject]);
    const transient = useCallback((change: (draft: Project) => void) => changeProject(change, false), [changeProject]);

    // Keep camera movement independent of project state so pan/zoom never bumps
    // contentVersion, triggers full-document autosave, or re-renders sidebars.
    const setView = useCallback(
        (next: View) => {
            publishView(next);
            const projectId = current.current.projectId;
            clearTimeout(viewTimer.current);
            viewTimer.current = setTimeout(() => {
                if (current.current.projectId === projectId) {
                    void db.setSetting(viewSettingKey(projectId), viewRef.current).catch(() => undefined);
                }
            }, 1000);
        },
        [publishView]
    );

    const restoreHistory = useCallback(
        (snapshot: Project) => {
            const previous = current.current;
            publish({
                ...snapshot,
                view: viewRef.current,
                revision: Math.max(previous.revision, snapshot.revision),
                activeLayerId: snapshot.layers.some(layer => layer.id === previous.activeLayerId)
                    ? previous.activeLayerId
                    : snapshot.activeLayerId,
                contentVersion: previous.contentVersion + 1,
                updatedAt: Date.now(),
            });
            setStatus('unsaved');
        },
        [publish]
    );
    const undo = useCallback(() => {
        const previous = past.current.pop();
        if (!previous) return;
        future.current.push(current.current);
        restoreHistory(previous);
    }, [restoreHistory]);
    const redo = useCallback(() => {
        const next = future.current.pop();
        if (!next) return;
        past.current = [...past.current.slice(-59), current.current];
        restoreHistory(next);
    }, [restoreHistory]);

    const open = useCallback(
        async (next: Project, existing = false): Promise<void> => {
            const token = ++navigation.current;
            switching.current = true;
            clearTimeout(timer.current);
            clearTimeout(viewTimer.current);
            try {
                // Flush again if another edit arrived while the previous save ran.
                do {
                    const snapshot = current.current;
                    await save(snapshot);
                    if (token !== navigation.current) return;
                    if (
                        current.current.projectId === snapshot.projectId &&
                        current.current.contentVersion === snapshot.contentVersion
                    )
                        break;
                } while (token === navigation.current);
                // The library may have read its document before the flush above.
                const incoming = existing ? ((await db.loadProject(next.projectId)) ?? next) : structuredClone(next);
                if (token !== navigation.current) return;
                const savedView = existing
                    ? await db.getSetting<View>(viewSettingKey(incoming.projectId)).catch(() => undefined)
                    : undefined;
                if (token !== navigation.current) return;
                if (existing) versions.current.set(incoming.projectId, incoming.contentVersion);
                past.current = [];
                future.current = [];
                publish(incoming);
                publishView(isValidView(savedView) ? savedView : incoming.view);
                setReady(true);
                await save(incoming);
            } finally {
                if (token === navigation.current) switching.current = false;
            }
        },
        [publish, publishView, save]
    );

    return {
        project,
        view,
        ready,
        status,
        saveError,
        commit,
        transient,
        setView,
        undo,
        redo,
        open,
        save,
        canUndo: past.current.length > 0,
        canRedo: future.current.length > 0,
    };
}
