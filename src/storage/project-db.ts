import { blockCount, type Project } from '../core/model';
import { upgradeProjectLayers } from '../core/project-upgrade';

export interface ProjectSummary {
    projectId: string;
    name: string;
    updatedAt: number;
    featureCount: number;
    tileCount: number;
    blockCount: number;
}

/** A different tab saved this project after the caller last loaded it. */
export class ProjectConflictError extends Error {
    readonly name = 'ProjectConflictError';

    constructor(
        readonly projectId: string,
        readonly expectedVersion: number,
        readonly actualVersion: number
    ) {
        super(`Project ${projectId} changed: expected version ${expectedVersion}, found ${actualVersion}.`);
    }
}

const DOCUMENTS = 'documents';
const PROJECTS = 'projects';
const RECOVERY = 'recovery';
const SETTINGS = 'settings';
const DB_VERSION = 1;

/**
 * Local project storage. Full documents, their summaries, and one recovery
 * generation are committed together. Versions belong to the caller; saving
 * never changes the document or increments contentVersion.
 */
export class ProjectDB {
    private connection?: IDBDatabase;
    private opening?: Promise<IDBDatabase>;
    private queue: Promise<void> = Promise.resolve();

    constructor(
        private readonly databaseName = 'RmwDB',
        private readonly factory: IDBFactory | undefined = globalThis.indexedDB
    ) {}

    private open(): Promise<IDBDatabase> {
        if (this.connection) return Promise.resolve(this.connection);
        if (this.opening) return this.opening;
        if (!this.factory) return Promise.reject(new Error('IndexedDB is unavailable in this browser.'));

        const opening = new Promise<IDBDatabase>((resolve, reject) => {
            const request = this.factory!.open(this.databaseName, DB_VERSION);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(DOCUMENTS)) db.createObjectStore(DOCUMENTS, { keyPath: 'projectId' });
                if (!db.objectStoreNames.contains(PROJECTS)) {
                    const summaries = db.createObjectStore(PROJECTS, { keyPath: 'projectId' });
                    summaries.createIndex('updatedAt', 'updatedAt');
                }
                if (!db.objectStoreNames.contains(RECOVERY)) db.createObjectStore(RECOVERY, { keyPath: 'projectId' });
                if (!db.objectStoreNames.contains(SETTINGS)) db.createObjectStore(SETTINGS, { keyPath: 'key' });
            };
            request.onerror = () => reject(request.error ?? new Error('Could not open project storage.'));
            request.onsuccess = () => {
                const db = request.result;
                this.connection = db;
                db.onversionchange = () => {
                    // Do not block another tab's upgrade or database deletion.
                    db.close();
                    if (this.connection === db) this.connection = undefined;
                };
                db.onclose = () => {
                    if (this.connection === db) this.connection = undefined;
                };
                resolve(db);
            };
        });
        this.opening = opening;
        // Reset on both success and failure so failed opens can be retried.
        void opening.then(
            () => {
                if (this.opening === opening) this.opening = undefined;
            },
            () => {
                if (this.opening === opening) this.opening = undefined;
            }
        );
        return opening;
    }

    private serial<T>(operation: () => Promise<T>): Promise<T> {
        const result = this.queue.then(operation);
        this.queue = result.then(
            () => undefined,
            () => undefined
        );
        return result;
    }

    private async transaction<T>(
        stores: string[],
        mode: IDBTransactionMode,
        execute: (tx: IDBTransaction, setResult: (result: T) => void, abort: (error: unknown) => void) => void
    ): Promise<T> {
        const db = await this.open();
        return new Promise<T>((resolve, reject) => {
            const tx = db.transaction(stores, mode);
            let value: T;
            let failure: unknown;
            const abort = (error: unknown) => {
                failure = error;
                tx.abort();
            };
            tx.oncomplete = () => resolve(value);
            // Request failures abort by default. Reject only after rollback completes.
            tx.onabort = () => reject(failure ?? tx.error ?? new DOMException('Transaction aborted.', 'AbortError'));
            try {
                execute(
                    tx,
                    result => {
                        value = result;
                    },
                    abort
                );
            } catch (error) {
                abort(error);
            }
        });
    }

    listProjects(): Promise<ProjectSummary[]> {
        return this.serial(() =>
            this.transaction<ProjectSummary[]>([PROJECTS, DOCUMENTS], 'readonly', (tx, setResult) => {
                const request = tx.objectStore(PROJECTS).getAll();
                request.onsuccess = () => {
                    const projects = request.result as ProjectSummary[];
                    projects.sort((a, b) => b.updatedAt - a.updatedAt || a.projectId.localeCompare(b.projectId));
                    // Older summaries predate editor blocks. Read their exact coverage;
                    // dividing tileCount cannot account for partial or disjoint blocks.
                    for (const summary of projects) {
                        if (typeof summary.blockCount === 'number') continue;
                        const document = tx.objectStore(DOCUMENTS).get(summary.projectId);
                        document.onsuccess = () => {
                            const project = document.result as Project | undefined;
                            summary.blockCount = project ? blockCount(project.tiles) : 0;
                        };
                    }
                    setResult(projects);
                };
            })
        );
    }

    loadProject(projectId: string): Promise<Project | undefined> {
        return this.serial(() =>
            this.transaction<Project | undefined>([DOCUMENTS], 'readonly', (tx, setResult, abort) => {
                const request = tx.objectStore(DOCUMENTS).get(projectId);
                request.onsuccess = () => {
                    try {
                        const project = request.result as Project | undefined;
                        setResult(project ? upgradeProjectLayers(project) : undefined);
                    } catch (error) {
                        abort(error);
                    }
                };
            })
        );
    }

    saveProject(project: Project, expectedVersion?: number, requireExisting = false): Promise<void> {
        // Capture the submitted edit now, even when another operation is queued.
        let snapshot: Project;
        try {
            snapshot = structuredClone(project);
        } catch (error) {
            return Promise.reject(error);
        }
        return this.serial(() =>
            this.transaction<void>([DOCUMENTS, PROJECTS, RECOVERY], 'readwrite', (tx, _setResult, abort) => {
                const documents = tx.objectStore(DOCUMENTS);
                const request = documents.get(snapshot.projectId);
                request.onsuccess = () => {
                    try {
                        const previous = request.result as Project | undefined;
                        if (requireExisting && !previous) {
                            abort(new Error(`Project ${snapshot.projectId} no longer exists.`));
                            return;
                        }
                        const actualVersion = previous?.contentVersion ?? 0;
                        if (expectedVersion !== undefined && actualVersion !== expectedVersion) {
                            abort(new ProjectConflictError(snapshot.projectId, expectedVersion, actualVersion));
                            return;
                        }
                        if (previous) tx.objectStore(RECOVERY).put(previous);
                        documents.put(snapshot);
                        const summary: ProjectSummary = {
                            projectId: snapshot.projectId,
                            name: snapshot.name,
                            updatedAt: snapshot.updatedAt,
                            featureCount: snapshot.features.length,
                            tileCount: snapshot.tiles.length,
                            blockCount: blockCount(snapshot.tiles),
                        };
                        tx.objectStore(PROJECTS).put(summary);
                    } catch (error) {
                        abort(error);
                    }
                };
            })
        );
    }

    deleteProject(projectId: string): Promise<void> {
        return this.serial(() =>
            this.transaction<void>([DOCUMENTS, PROJECTS, RECOVERY], 'readwrite', tx => {
                tx.objectStore(DOCUMENTS).delete(projectId);
                tx.objectStore(PROJECTS).delete(projectId);
                tx.objectStore(RECOVERY).delete(projectId);
            })
        );
    }

    loadRecovery(projectId: string): Promise<Project | undefined> {
        return this.serial(() =>
            this.transaction<Project | undefined>([RECOVERY], 'readonly', (tx, setResult, abort) => {
                const request = tx.objectStore(RECOVERY).get(projectId);
                request.onsuccess = () => {
                    try {
                        const project = request.result as Project | undefined;
                        setResult(project ? upgradeProjectLayers(project) : undefined);
                    } catch (error) {
                        abort(error);
                    }
                };
            })
        );
    }

    getSetting<T>(key: string): Promise<T | undefined> {
        return this.serial(() =>
            this.transaction<T | undefined>([SETTINGS], 'readonly', (tx, setResult) => {
                const request = tx.objectStore(SETTINGS).get(key);
                request.onsuccess = () => setResult((request.result as { value: T } | undefined)?.value);
            })
        );
    }

    setSetting<T>(key: string, value: T): Promise<void> {
        let snapshot: T;
        try {
            snapshot = structuredClone(value);
        } catch (error) {
            return Promise.reject(error);
        }
        return this.serial(() =>
            this.transaction<void>([SETTINGS], 'readwrite', tx => {
                tx.objectStore(SETTINGS).put({ key, value: snapshot });
            })
        );
    }

    /** Wait for pending operations before releasing this tab's connection. */
    close(): Promise<void> {
        return this.serial(async () => {
            const db = this.connection ?? (this.opening ? await this.opening : undefined);
            db?.close();
            this.connection = undefined;
        });
    }
}

export default ProjectDB;
