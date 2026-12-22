import { generateBlocksFeatures } from '../core/world-gen';
import type { WorldGenOptions } from '../core/world-gen/types';

export interface WorldGenWorkerRequest extends Omit<WorldGenOptions, 'existingNames' | 'existingIds'> {
    existingNames?: string[];
    existingIds?: string[];
}

self.onmessage = (event: MessageEvent<WorldGenWorkerRequest>) => {
    try {
        const { existingNames, existingIds, ...rest } = event.data;
        const result = generateBlocksFeatures({
            ...rest,
            existingNames: existingNames ? new Set(existingNames) : undefined,
            existingIds: existingIds ? new Set(existingIds) : undefined,
        });
        self.postMessage({ result });
    } catch (error) {
        self.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
};
