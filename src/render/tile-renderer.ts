import type { Feature, Layer, Project, Tile, View } from '../core/model';
import { tileKey } from '../core/model';
import { FeatureIndex, intersectsBounds, type Bounds } from '../core/geometry';
import { generateTileSvg } from './svg';
import { featureRenderBounds } from '../core/labels';

interface Raster {
    image: HTMLImageElement;
    size: number;
    bytes: number;
    lastUsed: number;
    prefix: string;
}
interface QueuedDecode {
    svg: string;
    size: number;
    generation: number;
    resolve: (image: HTMLImageElement) => void;
    reject: (error: unknown) => void;
}
interface WorkerSlot {
    worker: Worker;
    pending: Map<number, { resolve: (svg: string) => void; reject: (reason: unknown) => void }>;
}

const SVG_CACHE_LIMIT = 256;
const INCREMENTAL_INDEX_LIMIT = 64;
const FALLBACK_REFINE_DELAY_MS = 90;

const isAbortError = (error: unknown) =>
    error instanceof DOMException
        ? error.name === 'AbortError'
        : typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError';

const tileBounds = (tile: Tile): Bounds => ({
    minX: tile.x * 256,
    minY: tile.y * 256,
    maxX: (tile.x + 1) * 256,
    maxY: (tile.y + 1) * 256,
});

/** Canvas compositor. All source data and exports remain z13; raster scale is only a preview cache. */
export class TileRenderer {
    private cache = new Map<string, Raster>();
    private prefixKeys = new Map<string, Set<string>>();
    private svgCache = new Map<string, { svg: string; lastUsed: number }>();
    private pending = new Map<string, Promise<HTMLImageElement>>();
    private queue: QueuedDecode[] = [];
    private activeDecodes = 0;
    private cacheBytes = 0;
    private clock = 0;
    private generation = 0;
    private disposed = false;
    private projectId = '';
    private featureSource: Feature[] | undefined;
    private layerSource: Layer[] | undefined;
    private tileSource: Tile[] | undefined;
    private index = new FeatureIndex([], featureRenderBounds);
    private previousFeatures = new Map<string, Feature>();
    private featureOrder = new Map<string, number>();
    private layerSignature = '';
    private tileVersions = new Map<string, number>();
    private serial = 0;
    private workers: WorkerSlot[] = [];
    private workerSequence = 0;
    private debounceTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly maxBytes: number;

    constructor(maxBytes?: number) {
        this.maxBytes =
            maxBytes ??
            (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 64 : 128) * 1024 * 1024;
        if (typeof Worker === 'function') {
            const count = Math.min(4, Math.max(2, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
            for (let i = 0; i < count; i++) {
                try {
                    const worker = new Worker(new URL('../workers/tiles.worker.ts', import.meta.url), {
                        type: 'module',
                    });
                    const slot: WorkerSlot = { worker, pending: new Map() };
                    worker.onmessage = ({ data }: { data: { id: number; svg?: string; error?: string } }) => {
                        const request = slot.pending.get(data.id);
                        if (!request) return;
                        slot.pending.delete(data.id);
                        if (data.error) request.reject(new Error(data.error));
                        else request.resolve(data.svg!);
                    };
                    worker.onerror = () => {
                        const error = new Error('Tile worker unavailable');
                        for (const request of slot.pending.values()) request.reject(error);
                        slot.pending.clear();
                        worker.terminate();
                        this.workers = this.workers.filter(item => item !== slot);
                    };
                    this.workers.push(slot);
                } catch {
                    /* Restricted browsers retain the same geometry with a synchronous fallback. */
                    break;
                }
            }
        }
    }

    private clearCaches() {
        this.cache.clear();
        this.prefixKeys.clear();
        this.svgCache.clear();
        this.cacheBytes = 0;
    }

    private setCachedRaster(key: string, raster: Raster) {
        const prev = this.cache.get(key);
        if (prev) this.cacheBytes -= prev.bytes;
        this.cache.set(key, raster);
        this.cacheBytes += raster.bytes;
        let keys = this.prefixKeys.get(raster.prefix);
        if (!keys) {
            keys = new Set();
            this.prefixKeys.set(raster.prefix, keys);
        }
        keys.add(key);
    }

    private deleteCachedRaster(key: string) {
        const raster = this.cache.get(key);
        if (!raster) return;
        this.cache.delete(key);
        this.cacheBytes -= raster.bytes;
        const keys = this.prefixKeys.get(raster.prefix);
        if (keys) {
            keys.delete(key);
            if (!keys.size) this.prefixKeys.delete(raster.prefix);
        }
    }

    private findFallback(prefix: string, targetSize: number): Raster | undefined {
        const keys = this.prefixKeys.get(prefix);
        if (!keys?.size) return undefined;
        let bestHigher: Raster | undefined;
        let bestLower: Raster | undefined;
        for (const key of keys) {
            const raster = this.cache.get(key);
            if (!raster) continue;
            if (raster.size >= targetSize) {
                if (!bestHigher || raster.size < bestHigher.size) bestHigher = raster;
            } else if (!bestLower || raster.size > bestLower.size) {
                bestLower = raster;
            }
        }
        return bestHigher ?? bestLower;
    }

    private setCachedSvg(prefix: string, svg: string) {
        this.svgCache.set(prefix, { svg, lastUsed: ++this.clock });
        if (this.svgCache.size <= SVG_CACHE_LIMIT) return;
        const entries = [...this.svgCache.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
        const removeCount = this.svgCache.size - SVG_CACHE_LIMIT;
        for (let i = 0; i < removeCount; i++) this.svgCache.delete(entries[i][0]);
    }

    private refresh(project: Project) {
        if (project.projectId !== this.projectId) {
            this.clearCaches();
            this.tileVersions.clear();
            this.previousFeatures.clear();
            this.featureSource = undefined;
            this.layerSource = undefined;
            this.tileSource = undefined;
            this.layerSignature = '';
            this.projectId = project.projectId;
        }
        // View changes and project metadata edits preserve these arrays through
        // Immer structural sharing. Their contentVersion must not rebuild geometry.
        if (
            project.features === this.featureSource &&
            project.layers === this.layerSource &&
            project.tiles === this.tileSource
        )
            return;
        const changedFeatures = project.features !== this.featureSource;
        const next = changedFeatures ? new Map(project.features.map(f => [f.id, f])) : this.previousFeatures;
        const signature =
            project.layers === this.layerSource
                ? this.layerSignature
                : JSON.stringify(project.layers.map(l => [l.id, l.visible, l.order]));
        const all = signature !== this.layerSignature;
        const dirty: Bounds[] = [];
        const changedIds: string[] = [];
        const removedIds: string[] = [];
        let changedIndex = false;
        if (changedFeatures) {
            for (let i = 0; i < project.features.length; i++) {
                const feature = project.features[i],
                    old = this.previousFeatures.get(feature.id);
                if (old !== feature) {
                    changedIndex = true;
                    changedIds.push(feature.id);
                    if (!all) {
                        dirty.push(featureRenderBounds(feature));
                        if (old) dirty.push(featureRenderBounds(old));
                    }
                } else if (!all && this.featureOrder.get(feature.id) !== i) {
                    // Reordering unchanged features can change overlap inside one sublayer.
                    dirty.push(featureRenderBounds(feature));
                }
            }
            for (const [id, feature] of this.previousFeatures) {
                if (!next.has(id)) {
                    removedIds.push(id);
                    dirty.push(featureRenderBounds(feature));
                }
            }
            if (next.size !== this.previousFeatures.size) changedIndex = true;
        }
        if (project.tiles !== this.tileSource) {
            const owned = new Set(project.tiles.map(tileKey));
            for (const key of this.tileVersions.keys()) if (!owned.has(key)) this.tileVersions.delete(key);
        }
        for (const tile of project.tiles) {
            const key = tileKey(tile),
                b = tileBounds(tile);
            if (all || !this.tileVersions.has(key) || dirty.some(d => intersectsBounds(d, b)))
                this.tileVersions.set(key, ++this.serial);
        }
        if (this.featureSource === undefined) {
            this.index.reset(project.features);
        } else if (changedIndex) {
            if (changedIds.length + removedIds.length <= INCREMENTAL_INDEX_LIMIT) {
                for (const id of removedIds) this.index.remove(id);
                for (const id of changedIds) {
                    const feature = next.get(id);
                    if (feature) this.index.update(feature);
                }
            } else {
                this.index.reset(project.features);
            }
        }
        if (changedFeatures) this.featureOrder = new Map(project.features.map((feature, i) => [feature.id, i]));
        this.previousFeatures = next;
        this.layerSignature = signature;
        this.featureSource = project.features;
        this.layerSource = project.layers;
        this.tileSource = project.tiles;
    }

    /** width/height are CSS pixels, View.x/y are world center and scale is screen pixels per world unit. */
    async draw(
        canvas: HTMLCanvasElement,
        project: Project,
        view: View,
        width: number,
        height: number,
        solo?: string | null,
        excludedIds?: Set<string>
    ): Promise<void> {
        if (this.disposed || width <= 0 || height <= 0) return;
        if (this.debounceTimer !== undefined) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = undefined;
        }
        this.refresh(project);
        const generation = ++this.generation,
            dpr = Math.min(2, globalThis.devicePixelRatio || 1);
        if (canvas.width !== Math.ceil(width * dpr) || canvas.height !== Math.ceil(height * dpr)) {
            canvas.width = Math.ceil(width * dpr);
            canvas.height = Math.ceil(height * dpr);
        }
        const context = canvas.getContext('2d');
        if (!context) return;
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        context.clearRect(0, 0, width, height);
        const viewport = {
            minX: view.x - width / (2 * view.scale),
            minY: view.y - height / (2 * view.scale),
            maxX: view.x + width / (2 * view.scale),
            maxY: view.y + height / (2 * view.scale),
        };
        const visible = project.tiles.filter(t => intersectsBounds(viewport, tileBounds(t)));
        const bucket = Math.max(0.25, Math.min(4, 2 ** Math.ceil(Math.log2(view.scale * dpr))));
        const size = Math.max(64, Math.round(256 * bucket));

        const excludedEntries: { id: string; bounds: Bounds }[] = [];
        if (excludedIds?.size) {
            for (const id of excludedIds) {
                const feature = this.previousFeatures.get(id);
                if (feature) excludedEntries.push({ id, bounds: featureRenderBounds(feature) });
            }
        }
        const localExclusionFor = (bounds: Bounds) => {
            if (!excludedEntries.length) return '';
            const ids: string[] = [];
            for (const entry of excludedEntries) {
                if (intersectsBounds(entry.bounds, bounds)) ids.push(entry.id);
            }
            return ids.length ? ids.sort().join(',') : '';
        };
        const prefixFor = (tile: Tile) => {
            const key = tileKey(tile);
            const exclusion = localExclusionFor(tileBounds(tile));
            return `${project.projectId}:${key}:${this.tileVersions.get(key)}:${solo ?? ''}:${exclusion}:`;
        };

        const paint = (tile: Tile, image: HTMLImageElement) => {
            if (this.disposed || generation !== this.generation) return;
            const x = (tile.x * 256 - view.x) * view.scale + width / 2,
                y = (tile.y * 256 - view.y) * view.scale + height / 2;
            const left = Math.round(x * dpr) / dpr,
                top = Math.round(y * dpr) / dpr;
            const right = Math.round((x + 256 * view.scale) * dpr) / dpr,
                bottom = Math.round((y + 256 * view.scale) * dpr) / dpr;
            // Replacing a fallback must not paint translucent terrain twice. Shared rounded
            // edges also prevent fractional-pixel gaps between adjacent raster tiles.
            context.clearRect(left, top, right - left, bottom - top);
            context.drawImage(image, left, top, right - left, bottom - top);
        };
        const load = async (tile: Tile, shouldPaint: boolean, skipFallbackPaint = false) => {
            const bounds = tileBounds(tile);
            const prefix = prefixFor(tile);
            const key = `${prefix}${size}`,
                existing = this.cache.get(key);
            if (existing) {
                existing.lastUsed = ++this.clock;
                if (shouldPaint) paint(tile, existing.image);
                return;
            }
            // A previous resolution remains useful while a sharper image is decoded.
            if (!skipFallbackPaint) {
                const fallback = this.findFallback(prefix, size);
                if (fallback) {
                    fallback.lastUsed = ++this.clock;
                    if (shouldPaint) paint(tile, fallback.image);
                }
            }
            let pending = this.pending.get(key);
            if (!pending) {
                const features = this.index
                    .search(bounds)
                    .filter(f => !excludedIds?.has(f.id))
                    .sort((a, b) => this.featureOrder.get(a.id)! - this.featureOrder.get(b.id)!);
                pending = this.previewSvg(prefix, { ...project, features }, tile, solo)
                    .then(svg => this.decode(svg, size, generation))
                    .then(image => {
                        if (!this.disposed && this.projectId === project.projectId) {
                            this.setCachedRaster(key, {
                                image,
                                size,
                                bytes: size * size * 4,
                                lastUsed: ++this.clock,
                                prefix,
                            });
                            this.prune();
                        }
                        return image;
                    })
                    .finally(() => this.pending.delete(key));
                this.pending.set(key, pending);
            }
            try {
                const image = await pending;
                if (shouldPaint) paint(tile, image);
            } catch (error) {
                if (!this.disposed && generation === this.generation && !isAbortError(error)) throw error;
            }
        };

        const immediate: Tile[] = [];
        const deferred: Tile[] = [];
        for (const tile of visible) {
            const prefix = prefixFor(tile);
            const key = `${prefix}${size}`,
                existing = this.cache.get(key);
            if (existing) {
                existing.lastUsed = ++this.clock;
                paint(tile, existing.image);
                continue;
            }
            const fallback = this.findFallback(prefix, size);
            if (fallback) {
                fallback.lastUsed = ++this.clock;
                paint(tile, fallback.image);
                deferred.push(tile);
            } else {
                immediate.push(tile);
            }
        }

        const runBatch = async (tiles: Tile[]) => {
            let cursor = 0;
            const concurrency = Math.min(4, tiles.length);
            const runNext = async () => {
                while (cursor < tiles.length && !this.disposed && generation === this.generation) {
                    const tile = tiles[cursor++];
                    await load(tile, true, true);
                }
            };
            await Promise.all(Array.from({ length: concurrency }, runNext));
        };

        const startPrefetch = () => {
            if (this.disposed || generation !== this.generation) return;
            const near = {
                minX: viewport.minX - 256,
                minY: viewport.minY - 256,
                maxX: viewport.maxX + 256,
                maxY: viewport.maxY + 256,
            };
            const visibleSet = new Set(visible.map(tileKey));
            const prefetch = project.tiles.filter(
                t => !visibleSet.has(tileKey(t)) && intersectsBounds(near, tileBounds(t))
            );
            // Visible work completes first. At most two prefetches are in flight and a new view stops the rest.
            const prefetchNext = async () => {
                while (prefetch.length && !this.disposed && generation === this.generation) {
                    const tile = prefetch.shift()!;
                    try {
                        await load(tile, false);
                    } catch {
                        /* Retry when this tile becomes visible. */
                    }
                }
            };
            void Promise.all([prefetchNext(), prefetchNext()]);
        };

        if (immediate.length) await runBatch(immediate);
        if (deferred.length) {
            if (!this.disposed && generation === this.generation) {
                this.debounceTimer = setTimeout(() => {
                    this.debounceTimer = undefined;
                    if (this.disposed || generation !== this.generation) return;
                    void runBatch(deferred)
                        .then(startPrefetch)
                        .catch(() => undefined);
                }, FALLBACK_REFINE_DELAY_MS);
            }
        } else {
            startPrefetch();
        }
    }

    private previewSvg(prefix: string, project: Project, tile: Tile, solo?: string | null): Promise<string> {
        const cached = this.svgCache.get(prefix);
        if (cached) {
            cached.lastUsed = ++this.clock;
            return Promise.resolve(cached.svg);
        }
        const projectId = project.projectId;
        const store = (svg: string) => {
            if (!this.disposed && this.projectId === projectId) this.setCachedSvg(prefix, svg);
            return svg;
        };
        if (!this.workers.length) {
            return new Promise<string>((resolve, reject) => {
                setTimeout(() => {
                    if (this.disposed) {
                        reject(new DOMException('Renderer disposed', 'AbortError'));
                        return;
                    }
                    try {
                        resolve(store(generateTileSvg(project, tile, { solo, styled: true })));
                    } catch (error) {
                        reject(error);
                    }
                }, 0);
            });
        }
        let slot = this.workers[0];
        for (let i = 1; i < this.workers.length; i++) {
            if (this.workers[i].pending.size < slot.pending.size) slot = this.workers[i];
        }
        return new Promise<string>((resolve, reject) => {
            const id = ++this.workerSequence;
            slot.pending.set(id, { resolve, reject });
            try {
                slot.worker.postMessage({ id, project, tile, solo });
            } catch (error) {
                slot.pending.delete(id);
                reject(error);
            }
        })
            .then(store)
            .catch(error => {
                if (this.disposed || isAbortError(error)) throw error;
                return store(generateTileSvg(project, tile, { solo, styled: true }));
            });
    }

    private decode(svg: string, size: number, generation: number) {
        if (this.disposed) return Promise.reject<HTMLImageElement>(new DOMException('Renderer disposed', 'AbortError'));
        return new Promise<HTMLImageElement>((resolve, reject) => {
            this.queue.push({ svg, size, generation, resolve, reject });
            this.pump();
        });
    }
    private pump() {
        while (!this.disposed && this.activeDecodes < 2 && this.queue.length) {
            const task = this.queue.shift()!;
            if (task.generation !== this.generation) {
                task.reject(new DOMException('Stale tile decode', 'AbortError'));
                continue;
            }
            this.activeDecodes++;
            const image = new Image(task.size, task.size),
                sized = task.svg.replace('<svg ', `<svg width="${task.size}" height="${task.size}" `),
                url = URL.createObjectURL(new Blob([sized], { type: 'image/svg+xml' }));
            const finish = () => {
                URL.revokeObjectURL(url);
                image.onload = null;
                image.onerror = null;
                this.activeDecodes--;
                this.pump();
            };
            image.onload = () => {
                finish();
                task.resolve(image);
            };
            image.onerror = () => {
                finish();
                task.reject(new Error('Unable to decode map tile preview'));
            };
            image.src = url;
        }
    }
    private prune() {
        if (this.cacheBytes <= this.maxBytes) return;
        const oldest = [...this.cache.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
        for (const [key] of oldest) {
            if (this.cacheBytes <= this.maxBytes) break;
            this.deleteCachedRaster(key);
        }
    }
    dispose() {
        this.disposed = true;
        this.generation++;
        if (this.debounceTimer !== undefined) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = undefined;
        }
        this.clearCaches();
        const error = new DOMException('Renderer disposed', 'AbortError');
        for (const task of this.queue) task.reject(error);
        this.queue = [];
        for (const slot of this.workers) {
            for (const request of slot.pending.values()) request.reject(error);
            slot.pending.clear();
            slot.worker.terminate();
        }
        this.workers = [];
    }
}
