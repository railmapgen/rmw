import type { Feature, Point, Tile } from './core/model';
import type { WorldGenOptions } from './core/world-gen/types';
import type { WorldGenWorkerRequest, WorldGenWorkerResponse } from './workers/world-gen.worker';

export interface WorldGenWorkerOptions extends WorldGenOptions {
    targetsToReplace?: Tile[];
}

export interface WorldGenWorkerOutput {
    features: Feature[];
    keptFeatures?: Feature[];
    cityCenter?: Point;
}

function makeAbortError(): Error {
    if (typeof DOMException !== 'undefined') {
        return new DOMException('World generation aborted', 'AbortError');
    }
    return Object.assign(new Error('World generation aborted'), { name: 'AbortError' });
}

export function isAbortError(error: unknown): boolean {
    return error instanceof Error && error.name === 'AbortError';
}

function collectExistingNames(features: readonly Feature[]): Set<string> {
    const names = new Set<string>();
    for (const feature of features) {
        if (feature.name.trim()) names.add(feature.name.trim());
        if (feature.geometry.type === 'text' && feature.geometry.text.trim()) {
            names.add(feature.geometry.text.trim());
        }
    }
    return names;
}

export async function generateBlocksFeaturesInWorker(
    options: WorldGenWorkerOptions,
    signal?: AbortSignal
): Promise<WorldGenWorkerOutput> {
    if (signal?.aborted) throw makeAbortError();

    if (typeof Worker === 'undefined') {
        // Yield one tick so React paints the button loading state before synchronous fallback runs.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (signal?.aborted) throw makeAbortError();
        const mod = await import('./core/world-gen');
        const { targetsToReplace, ...rest } = options;
        const replaced =
            targetsToReplace && targetsToReplace.length > 0 && rest.existingFeatures
                ? mod.removeFeaturesInBlocks(rest.existingFeatures, targetsToReplace, rest.ownedBlocks ?? rest.blocks)
                : undefined;
        const keptFeatures = replaced ?? rest.existingFeatures;
        const cityCenter =
            rest.cityCenter ??
            mod.resolveCityCenter(
                rest.seed,
                rest.style,
                rest.ownedBlocks ?? rest.blocks,
                rest.populationDensity,
                rest.coreSize
            );
        const features = mod.generateBlocksFeatures({
            ...rest,
            cityCenter,
            existingFeatures: keptFeatures,
            existingNames: rest.existingNames ?? (keptFeatures ? collectExistingNames(keptFeatures) : undefined),
            existingIds: rest.existingIds ?? (keptFeatures ? new Set(keptFeatures.map(f => f.id)) : undefined),
        });
        return {
            features,
            cityCenter,
            ...(replaced ? { keptFeatures: replaced } : {}),
        };
    }

    return new Promise<WorldGenWorkerOutput>((resolve, reject) => {
        const worker = new Worker(new URL('./workers/world-gen.worker.ts', import.meta.url), { type: 'module' });
        let settled = false;

        const cleanup = () => {
            if (signal) signal.removeEventListener('abort', onAbort);
        };
        const finish = (cb: () => void) => {
            if (settled) return;
            settled = true;
            cleanup();
            worker.terminate();
            cb();
        };
        const onAbort = () => finish(() => reject(makeAbortError()));

        if (signal) signal.addEventListener('abort', onAbort, { once: true });

        worker.onmessage = (event: MessageEvent<WorldGenWorkerResponse>) => {
            const { result, keptFeatures, cityCenter, error } = event.data;
            if (error) finish(() => reject(new Error(error)));
            else
                finish(() =>
                    resolve({
                        features: result ?? [],
                        keptFeatures,
                        cityCenter: cityCenter ?? options.cityCenter,
                    })
                );
        };
        worker.onerror = (event: ErrorEvent) => {
            finish(() => reject(new Error(event.message || 'World generation worker failed')));
        };

        const payload: WorldGenWorkerRequest = {
            ...options,
            existingNames: options.existingNames ? [...options.existingNames] : undefined,
            existingIds: options.existingIds ? [...options.existingIds] : undefined,
        };
        worker.postMessage(payload);
    });
}
