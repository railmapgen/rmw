import type { Feature, Point, Tile } from '../core/model';
import { generateBlocksFeatures, removeFeaturesInBlocks, resolveCityCenter } from '../core/world-gen';
import type { WorldGenOptions } from '../core/world-gen/types';

export interface WorldGenWorkerRequest extends Omit<WorldGenOptions, 'existingNames' | 'existingIds'> {
    existingNames?: string[];
    existingIds?: string[];
    targetsToReplace?: Tile[];
}

export interface WorldGenWorkerResponse {
    result?: Feature[];
    keptFeatures?: Feature[];
    cityCenter?: Point;
    error?: string;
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

self.onmessage = (event: MessageEvent<WorldGenWorkerRequest>) => {
    try {
        const { existingNames, existingIds, targetsToReplace, ...rest } = event.data;
        const replaced =
            targetsToReplace && targetsToReplace.length > 0 && rest.existingFeatures
                ? removeFeaturesInBlocks(rest.existingFeatures, targetsToReplace, rest.ownedBlocks ?? rest.blocks)
                : undefined;
        const keptFeatures = replaced ?? rest.existingFeatures;
        const resolvedCityCenter =
            rest.cityCenter ??
            resolveCityCenter(
                rest.seed,
                rest.style,
                rest.ownedBlocks ?? rest.blocks,
                rest.populationDensity,
                rest.coreSize
            );
        const result = generateBlocksFeatures({
            ...rest,
            cityCenter: resolvedCityCenter,
            existingFeatures: keptFeatures,
            existingNames: existingNames
                ? new Set(existingNames)
                : keptFeatures
                  ? collectExistingNames(keptFeatures)
                  : undefined,
            existingIds: existingIds
                ? new Set(existingIds)
                : keptFeatures
                  ? new Set(keptFeatures.map(f => f.id))
                  : undefined,
        });
        const response: WorldGenWorkerResponse = {
            result,
            cityCenter: resolvedCityCenter,
            ...(replaced ? { keptFeatures: replaced } : {}),
        };
        self.postMessage(response);
    } catch (error) {
        self.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
};
