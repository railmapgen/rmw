import type { Feature } from './core/model';
import type { WorldGenOptions } from './core/world-gen/types';
import type { WorldGenWorkerRequest } from './workers/world-gen.worker';

function makeAbortError(): Error {
    if (typeof DOMException !== 'undefined') {
        return new DOMException('World generation aborted', 'AbortError');
    }
    return Object.assign(new Error('World generation aborted'), { name: 'AbortError' });
}

export function isAbortError(error: unknown): boolean {
    return error instanceof Error && error.name === 'AbortError';
}

export async function generateBlocksFeaturesInWorker(
    options: WorldGenOptions,
    signal?: AbortSignal
): Promise<Feature[]> {
    if (signal?.aborted) throw makeAbortError();

    if (typeof Worker === 'undefined') {
        // Yield one tick so React paints the button loading state before synchronous fallback runs.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (signal?.aborted) throw makeAbortError();
        return (await import('./core/world-gen')).generateBlocksFeatures(options);
    }

    return new Promise<Feature[]>((resolve, reject) => {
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

        worker.onmessage = (event: MessageEvent<{ result?: Feature[]; error?: string }>) => {
            const { result, error } = event.data;
            if (error) finish(() => reject(new Error(error)));
            else finish(() => resolve(result ?? []));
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
