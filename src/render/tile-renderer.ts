import type { Feature, Layer, Project, Tile, View } from '../core/model';
import { tileKey } from '../core/model';
import { FeatureIndex, intersectsBounds, type Bounds } from '../core/geometry';
import { generateTileSvg } from './svg';
import { featureRenderBounds } from '../core/labels';

interface Raster {
    image: HTMLImageElement;
    bytes: number;
    lastUsed: number;
}
interface QueuedDecode {
    svg: string;
    size: number;
    resolve: (image: HTMLImageElement) => void;
    reject: (error: unknown) => void;
}

/** Canvas compositor. All source data and exports remain z13; raster scale is only a preview cache. */
export class TileRenderer {
    private cache = new Map<string, Raster>();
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
    private worker: Worker | undefined;
    private workerSequence = 0;
    private workerPending = new Map<number, { resolve: (svg: string) => void; reject: (reason: unknown) => void }>();
    private readonly maxBytes: number;
    constructor(maxBytes?: number) {
        this.maxBytes =
            maxBytes ??
            (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 64 : 128) * 1024 * 1024;
        if (typeof Worker === 'function')
            try {
                this.worker = new Worker(new URL('../workers/tiles.worker.ts', import.meta.url), { type: 'module' });
                this.worker.onmessage = ({ data }: { data: { id: number; svg?: string; error?: string } }) => {
                    const request = this.workerPending.get(data.id);
                    if (!request) return;
                    this.workerPending.delete(data.id);
                    if (data.error) request.reject(new Error(data.error));
                    else request.resolve(data.svg!);
                };
                this.worker.onerror = () => {
                    const error = new Error('Tile worker unavailable');
                    for (const request of this.workerPending.values()) request.reject(error);
                    this.workerPending.clear();
                    this.worker?.terminate();
                    this.worker = undefined;
                };
            } catch {
                /* Restricted browsers retain the same geometry with a synchronous fallback. */
            }
    }

    private refresh(project: Project) {
        if (project.projectId !== this.projectId) {
            this.cache.clear();
            this.cacheBytes = 0;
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
        let changedIndex = false;
        if (changedFeatures) {
            for (let i = 0; i < project.features.length; i++) {
                const feature = project.features[i],
                    old = this.previousFeatures.get(feature.id);
                if (old !== feature) {
                    changedIndex = true;
                    if (!all) {
                        dirty.push(featureRenderBounds(feature));
                        if (old) dirty.push(featureRenderBounds(old));
                    }
                } else if (!all && this.featureOrder.get(feature.id) !== i) {
                    // Reordering unchanged features can change overlap inside one sublayer.
                    dirty.push(featureRenderBounds(feature));
                }
            }
            for (const [id, feature] of this.previousFeatures)
                if (!next.has(id)) dirty.push(featureRenderBounds(feature));
            if (next.size !== this.previousFeatures.size) changedIndex = true;
        }
        if (project.tiles !== this.tileSource) {
            const owned = new Set(project.tiles.map(tileKey));
            for (const key of this.tileVersions.keys()) if (!owned.has(key)) this.tileVersions.delete(key);
        }
        for (const tile of project.tiles) {
            const key = tileKey(tile),
                b = { minX: tile.x * 256, minY: tile.y * 256, maxX: (tile.x + 1) * 256, maxY: (tile.y + 1) * 256 };
            if (all || !this.tileVersions.has(key) || dirty.some(d => intersectsBounds(d, b)))
                this.tileVersions.set(key, ++this.serial);
        }
        if (changedIndex || this.featureSource === undefined) this.index.reset(project.features);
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
        const visible = project.tiles.filter(t =>
            intersectsBounds(viewport, {
                minX: t.x * 256,
                minY: t.y * 256,
                maxX: (t.x + 1) * 256,
                maxY: (t.y + 1) * 256,
            })
        );
        const bucket = Math.max(0.25, Math.min(4, 2 ** Math.ceil(Math.log2(view.scale * dpr))));
        const size = Math.max(64, Math.round(256 * bucket));
        const exclusion = excludedIds?.size ? [...excludedIds].sort().join(',') : '';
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
            const prefix = `${project.projectId}:${tileKey(tile)}:${this.tileVersions.get(tileKey(tile))}:${solo ?? ''}:${exclusion}:`;
            const key = `${prefix}${size}`,
                existing = this.cache.get(key);
            if (existing) {
                existing.lastUsed = ++this.clock;
                if (shouldPaint) paint(tile, existing.image);
                return;
            }
            // A previous resolution remains useful while a sharper image is decoded.
            if (!skipFallbackPaint) {
                const fallback = [...this.cache.entries()].find(([k]) => k.startsWith(prefix));
                if (fallback) {
                    fallback[1].lastUsed = ++this.clock;
                    if (shouldPaint) paint(tile, fallback[1].image);
                }
            }
            let pending = this.pending.get(key);
            if (!pending) {
                const bounds = {
                    minX: tile.x * 256,
                    minY: tile.y * 256,
                    maxX: (tile.x + 1) * 256,
                    maxY: (tile.y + 1) * 256,
                };
                const features = this.index
                    .search(bounds)
                    .filter(f => !excludedIds?.has(f.id))
                    .sort((a, b) => this.featureOrder.get(a.id)! - this.featureOrder.get(b.id)!);
                pending = this.previewSvg({ ...project, features }, tile, solo)
                    .then(svg => this.decode(svg, size))
                    .then(image => {
                        if (!this.disposed && this.projectId === project.projectId) {
                            this.cache.set(key, { image, bytes: size * size * 4, lastUsed: ++this.clock });
                            this.cacheBytes += size * size * 4;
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
                if (!this.disposed) throw error;
            }
        };
        const uncached: Tile[] = [];
        for (const tile of visible) {
            const prefix = `${project.projectId}:${tileKey(tile)}:${this.tileVersions.get(tileKey(tile))}:${solo ?? ''}:${exclusion}:`;
            const key = `${prefix}${size}`,
                existing = this.cache.get(key);
            if (existing) {
                existing.lastUsed = ++this.clock;
                paint(tile, existing.image);
                continue;
            }
            const fallback = [...this.cache.entries()].find(([k]) => k.startsWith(prefix));
            if (fallback) {
                fallback[1].lastUsed = ++this.clock;
                paint(tile, fallback[1].image);
            }
            uncached.push(tile);
        }
        if (uncached.length) {
            let cursor = 0;
            const concurrency = Math.min(4, uncached.length);
            const runNext = async () => {
                while (cursor < uncached.length && !this.disposed && generation === this.generation) {
                    const tile = uncached[cursor++];
                    await load(tile, true, true);
                }
            };
            await Promise.all(Array.from({ length: concurrency }, runNext));
        }
        if (!this.disposed && generation === this.generation) {
            const near = {
                minX: viewport.minX - 256,
                minY: viewport.minY - 256,
                maxX: viewport.maxX + 256,
                maxY: viewport.maxY + 256,
            };
            const visibleSet = new Set(visible.map(tileKey));
            const prefetch = project.tiles.filter(
                t =>
                    !visibleSet.has(tileKey(t)) &&
                    intersectsBounds(near, {
                        minX: t.x * 256,
                        minY: t.y * 256,
                        maxX: (t.x + 1) * 256,
                        maxY: (t.y + 1) * 256,
                    })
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
        }
    }

    private previewSvg(project: Project, tile: Tile, solo?: string | null): Promise<string> {
        if (!this.worker) {
            return new Promise<string>((resolve, reject) => {
                setTimeout(() => {
                    if (this.disposed) {
                        reject(new DOMException('Renderer disposed', 'AbortError'));
                        return;
                    }
                    try {
                        resolve(generateTileSvg(project, tile, { solo, styled: true }));
                    } catch (error) {
                        reject(error);
                    }
                }, 0);
            });
        }
        return new Promise<string>((resolve, reject) => {
            const id = ++this.workerSequence;
            this.workerPending.set(id, { resolve, reject });
            try {
                this.worker!.postMessage({ id, project, tile, solo });
            } catch (error) {
                this.workerPending.delete(id);
                reject(error);
            }
        }).catch(() => generateTileSvg(project, tile, { solo, styled: true }));
    }

    private decode(svg: string, size: number) {
        if (this.disposed) return Promise.reject<HTMLImageElement>(new DOMException('Renderer disposed', 'AbortError'));
        return new Promise<HTMLImageElement>((resolve, reject) => {
            this.queue.push({ svg, size, resolve, reject });
            this.pump();
        });
    }
    private pump() {
        while (!this.disposed && this.activeDecodes < 2 && this.queue.length) {
            const task = this.queue.shift()!;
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
        for (const [key, value] of oldest) {
            if (this.cacheBytes <= this.maxBytes) break;
            this.cache.delete(key);
            this.cacheBytes -= value.bytes;
        }
    }
    dispose() {
        this.disposed = true;
        this.generation++;
        this.cache.clear();
        this.cacheBytes = 0;
        const error = new DOMException('Renderer disposed', 'AbortError');
        for (const task of this.queue) task.reject(error);
        this.queue = [];
        for (const request of this.workerPending.values()) request.reject(error);
        this.workerPending.clear();
        this.worker?.terminate();
        this.worker = undefined;
    }
}
