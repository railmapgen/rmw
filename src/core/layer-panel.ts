import { CATEGORIES, DEFAULT_LAYER_NAME, type Feature, type Layer } from './model';

export const layerDisplayName = (name: string, defaultLabel: string): string =>
    name === DEFAULT_LAYER_NAME ? defaultLabel : name;

export function groupFeaturesByLayer(features: Feature[]): Map<string, Feature[]> {
    const grouped = new Map<string, Feature[]>();
    for (const feature of features) {
        const layerFeatures = grouped.get(feature.layerId);
        if (layerFeatures) layerFeatures.push(feature);
        else grouped.set(feature.layerId, [feature]);
    }
    return grouped;
}

export function groupLayersByCategory(layers: Layer[]): Map<Layer['category'], Layer[]> {
    const grouped = new Map<Layer['category'], Layer[]>(CATEGORIES.map(category => [category, []]));
    for (const layer of layers) grouped.get(layer.category)?.push(layer);
    for (const categoryLayers of grouped.values()) categoryLayers.sort((a, b) => b.order - a.order);
    return grouped;
}
