// @vitest-environment node
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProject, ORIGIN_TILE, type Layer, type Project } from '../core/model';
import { ProjectConflictError, ProjectDB } from './project-db';

describe('ProjectDB', () => {
    let factory: globalThis.IDBFactory;
    let db: ProjectDB;
    const connections: ProjectDB[] = [];

    beforeEach(() => {
        factory = new IDBFactory();
        db = new ProjectDB('RmwDB-test', factory);
        connections.push(db);
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await Promise.all(connections.splice(0).map(connection => connection.close()));
    });

    const fixture = (): Project => {
        const project = createProject('中文地图');
        project.updatedAt = 100;
        project.features.push({
            id: 'road-1',
            name: '跨片道路',
            kind: 'road-local',
            layerId: project.layers.find(layer => layer.category === 'road')!.id,
            geometry: {
                type: 'bezier',
                anchors: [
                    { id: 'a1', x: 1756160, y: 856832, in: { x: -10, y: 0 }, out: { x: 20, y: 10 }, mode: 'smooth' },
                ],
            },
        });
        return project;
    };

    it('round-trips full documents independently of their sorted summaries', async () => {
        const project = fixture();
        const newer = { ...fixture(), name: 'Newer', updatedAt: 200 };
        await db.saveProject(project);
        await db.saveProject(newer);

        expect(await db.loadProject(project.projectId)).toEqual(project);
        expect(await db.listProjects()).toEqual([
            { projectId: newer.projectId, name: 'Newer', updatedAt: 200, featureCount: 1, tileCount: 9, blockCount: 1 },
            {
                projectId: project.projectId,
                name: '中文地图',
                updatedAt: 100,
                featureCount: 1,
                tileCount: 9,
                blockCount: 1,
            },
        ]);
        expect(await db.loadProject('missing')).toBeUndefined();
        expect(await db.loadRecovery(project.projectId)).toBeUndefined();
        const loaded = (await db.loadProject(project.projectId))!;
        loaded.features.length = 0;
        expect((await db.loadProject(project.projectId))!.features).toHaveLength(1);
    });

    it('derives old summary block counts from exact coverage without rewriting saved data', async () => {
        const compact = fixture(),
            disjoint = fixture();
        compact.name = 'One partial block';
        compact.tiles = [ORIGIN_TILE, { x: ORIGIN_TILE.x + 1, y: ORIGIN_TILE.y }];
        disjoint.name = 'Two partial blocks';
        disjoint.tiles = [ORIGIN_TILE, { x: ORIGIN_TILE.x + 3, y: ORIGIN_TILE.y }];
        await db.saveProject(compact);
        await db.saveProject(disjoint);

        const stored = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = factory.open('RmwDB-test');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        try {
            await new Promise<void>((resolve, reject) => {
                const tx = stored.transaction('projects', 'readwrite'),
                    summaries = tx.objectStore('projects');
                for (const project of [compact, disjoint]) {
                    const request = summaries.get(project.projectId);
                    request.onsuccess = () => {
                        const summary = request.result;
                        delete summary.blockCount;
                        summaries.put(summary);
                    };
                }
                tx.oncomplete = () => resolve();
                tx.onabort = () => reject(tx.error);
            });

            const summaries = await db.listProjects();
            expect(summaries.find(summary => summary.projectId === compact.projectId)).toMatchObject({
                tileCount: 2,
                blockCount: 1,
            });
            expect(summaries.find(summary => summary.projectId === disjoint.projectId)).toMatchObject({
                tileCount: 2,
                blockCount: 2,
            });
            const rawSummary = await new Promise<unknown>((resolve, reject) => {
                const tx = stored.transaction('projects', 'readonly');
                const request = tx.objectStore('projects').get(compact.projectId);
                tx.oncomplete = () => resolve(request.result);
                tx.onabort = () => reject(tx.error);
            });
            expect(rawSummary).not.toHaveProperty('blockCount');
            expect((await db.loadProject(compact.projectId))!.tiles).toEqual(compact.tiles);
            expect((await db.loadProject(disjoint.projectId))!.tiles).toEqual(disjoint.tiles);
        } finally {
            stored.close();
        }
    });

    it('keeps exactly the previous committed generation for recovery', async () => {
        const first = fixture();
        const second = { ...first, name: 'Second', contentVersion: 1 };
        const third = { ...second, name: 'Third', contentVersion: 2 };
        await db.saveProject(first, 0);
        await db.saveProject(second, 0);
        expect(await db.loadRecovery(first.projectId)).toEqual(first);
        await db.saveProject(third, 1);
        expect(await db.loadRecovery(first.projectId)).toEqual(second);
        expect(await db.loadProject(first.projectId)).toEqual(third);
        expect(third.contentVersion).toBe(2);
    });

    it('allows only one competing versioned save across two connections', async () => {
        const project = fixture();
        await db.saveProject(project);
        const otherTab = new ProjectDB('RmwDB-test', factory);
        connections.push(otherTab);
        const edits = [
            { ...project, name: 'Tab one', contentVersion: 1 },
            { ...project, name: 'Tab two', contentVersion: 1 },
        ];
        const results = await Promise.allSettled([db.saveProject(edits[0], 0), otherTab.saveProject(edits[1], 0)]);
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
        expect(rejected.reason).toBeInstanceOf(ProjectConflictError);
        expect(rejected.reason).toMatchObject({ projectId: project.projectId, expectedVersion: 0, actualVersion: 1 });
        const winner = results[0].status === 'fulfilled' ? edits[0] : edits[1];
        expect(await db.loadProject(project.projectId)).toEqual(winner);
        expect(await db.loadRecovery(project.projectId)).toEqual(project);
        // A failed transaction does not poison that instance's serial queue.
        expect((await otherTab.listProjects())[0].name).toBe(winner.name);
    });

    it('never recreates a deleted version-zero document when a bridge requires an existing source', async () => {
        const project = fixture();
        await db.saveProject(project, 0);
        const bridgeSnapshot = (await db.loadProject(project.projectId))!;
        const otherTab = new ProjectDB('RmwDB-test', factory);
        connections.push(otherTab);
        await otherTab.deleteProject(project.projectId);
        await expect(db.saveProject({ ...bridgeSnapshot, revision: 1, contentVersion: 1 }, 0, true)).rejects.toThrow(
            'no longer exists'
        );
        expect(await db.loadProject(project.projectId)).toBeUndefined();
        expect(await db.loadRecovery(project.projectId)).toBeUndefined();
        expect(await db.listProjects()).toEqual([]);
        // Ordinary editor creation retains the original API behavior.
        await db.saveProject(project, 0);
        await db.saveProject({ ...project, revision: 1, contentVersion: 1 }, 0, true);
        expect((await db.loadProject(project.projectId))!.revision).toBe(1);
    });

    it('snapshots submitted edits before they wait in the serial queue', async () => {
        const project = fixture();
        const first = db.saveProject(project);
        project.name = 'Later mutation';
        project.features.length = 0;
        await first;
        expect((await db.loadProject(project.projectId))!.name).toBe('中文地图');
        expect((await db.listProjects())[0].featureCount).toBe(1);
    });

    it('rolls back document, summary, and recovery together on a quota failure', async () => {
        const first = fixture();
        const second = { ...first, name: 'Second', contentVersion: 1 };
        await db.saveProject(first);
        await db.saveProject(second, 0);
        const originalPut = IDBObjectStore.prototype.put;
        const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
            this: globalThis.IDBObjectStore,
            value: unknown,
            key?: IDBValidKey
        ) {
            if (this.name === 'projects') throw new DOMException('Storage is full.', 'QuotaExceededError');
            return originalPut.call(this, value, key);
        });
        await expect(db.saveProject({ ...second, name: 'Must roll back', contentVersion: 2 }, 1)).rejects.toMatchObject(
            { name: 'QuotaExceededError' }
        );
        put.mockRestore();

        expect(await db.loadProject(first.projectId)).toEqual(second);
        expect(await db.loadRecovery(first.projectId)).toEqual(first);
        expect((await db.listProjects())[0].name).toBe('Second');
        await db.saveProject({ ...second, name: 'Recovered write', contentVersion: 2 }, 1);
        expect((await db.loadProject(first.projectId))!.name).toBe('Recovered write');
    });

    it('deletes a project and its recovery while preserving cloned preferences', async () => {
        const project = fixture();
        await db.saveProject(project);
        await db.saveProject({ ...project, contentVersion: 1 }, 0);
        const preferences = { snapping: true, recentTools: ['road', 'terrain'] };
        const settingWrite = db.setSetting('editor', preferences);
        preferences.recentTools.push('text');
        await settingWrite;
        await db.deleteProject(project.projectId);
        expect(await db.listProjects()).toEqual([]);
        expect(await db.loadProject(project.projectId)).toBeUndefined();
        expect(await db.loadRecovery(project.projectId)).toBeUndefined();
        expect(await db.getSetting('missing')).toBeUndefined();
        expect(await db.getSetting('editor')).toEqual({ snapping: true, recentTools: ['road', 'terrain'] });
        await db.setSetting('editor', false);
        expect(await db.getSetting<boolean>('editor')).toBe(false);
    });

    it('closes its connection on versionchange so another tab can upgrade', async () => {
        await db.saveProject(fixture());
        const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = factory.open('RmwDB-test', 2);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('ProjectDB blocked the upgrade.'));
        });
        expect(upgraded.version).toBe(2);
        upgraded.close();
    });

    it('upgrades legacy documents and recovery on read without rewriting either stored generation', async () => {
        const legacy = fixture();
        legacy.contentVersion = 7;
        legacy.layers = [
            { id: 'old-road', category: 'road-local', name: 'Historic roads', visible: false, locked: true, order: 4 },
            { id: 'old-water', category: 'area-water', name: 'Historic water', visible: true, locked: false, order: 1 },
            {
                id: 'old-building',
                category: 'building',
                name: 'Historic buildings',
                visible: true,
                locked: false,
                order: 0,
            },
        ] as unknown as Layer[];
        legacy.features[0].layerId = 'old-road';
        legacy.activeLayerId = 'old-road';
        const current = { ...legacy, name: 'Current generation', contentVersion: 8 };
        await db.saveProject(legacy);
        await db.saveProject(current, 7);

        const loaded = (await db.loadProject(legacy.projectId))!;
        const recovery = (await db.loadRecovery(legacy.projectId))!;
        expect(loaded.layers.slice(0, 3).map(layer => layer.category)).toEqual(['road', 'terrain', 'building']);
        expect(recovery.layers.slice(0, 3).map(layer => layer.category)).toEqual(['road', 'terrain', 'building']);
        expect(new Set(loaded.layers.map(layer => layer.category))).toEqual(
            new Set(['road', 'rail', 'river', 'terrain', 'building', 'text'])
        );
        expect(loaded.layers[0]).toMatchObject({
            id: 'old-road',
            name: 'Historic roads',
            visible: false,
            locked: true,
            order: 2,
        });
        expect(loaded.features).toEqual(legacy.features);
        expect(loaded.contentVersion).toBe(8);
        expect(recovery.contentVersion).toBe(7);

        const raw = await new Promise<{ version: number; document: Project; recovery: Project }>((resolve, reject) => {
            const open = factory.open('RmwDB-test');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const connection = open.result;
                const tx = connection.transaction(['documents', 'recovery'], 'readonly');
                const document = tx.objectStore('documents').get(legacy.projectId);
                const recovery = tx.objectStore('recovery').get(legacy.projectId);
                tx.oncomplete = () => {
                    resolve({ version: connection.version, document: document.result, recovery: recovery.result });
                    connection.close();
                };
                tx.onabort = () => reject(tx.error);
            };
        });
        expect(raw.version).toBe(1);
        expect(raw.document).toEqual(current);
        expect(raw.recovery).toEqual(legacy);
    });
    it('splits intermediate overlay groups identically in current documents and recovery', async () => {
        const source = fixture();
        source.layers = ['landuse', 'building', 'overlay'].map(category => ({
            id: `old-${category}`,
            category,
            name: `Old ${category}`,
            visible: category !== 'overlay',
            locked: category === 'overlay',
            order: 0,
        })) as unknown as Layer[];
        source.features[0].layerId = 'old-overlay';
        source.features.push({
            id: 'station-label',
            kind: 'label-place-major',
            name: 'Station',
            layerId: 'old-overlay',
            geometry: { type: 'text', position: { x: 1756200, y: 856900 }, text: '车站', rotation: 0 },
        });
        source.activeLayerId = 'old-overlay';
        await db.saveProject(source);
        await db.saveProject({ ...source, name: 'Next', contentVersion: 1 }, 0);
        const current = (await db.loadProject(source.projectId))!,
            recovery = (await db.loadRecovery(source.projectId))!;
        for (const project of [current, recovery]) {
            expect(project.features.map(feature => feature.layerId)).toEqual(['old-overlay', 'old-overlay:text']);
            expect(project.features.map(feature => feature.geometry)).toEqual(
                source.features.map(feature => feature.geometry)
            );
            expect(project.layers.find(layer => layer.id === 'old-overlay:text')).toMatchObject({
                category: 'text',
                name: 'Old overlay',
                visible: false,
                locked: true,
            });
            expect(project.layers.find(layer => layer.category === 'river')?.id).toBe(
                `${source.projectId}:layer:river`
            );
        }
        expect(current.contentVersion).toBe(1);
        expect(recovery.contentVersion).toBe(0);
        expect(source.features[1].layerId).toBe('old-overlay');
    });
});
