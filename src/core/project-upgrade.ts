import {
    DEFAULT_LAYER_NAME,
    LAYER_CATEGORIES,
    SEMANTIC_CATEGORIES,
    categoryOf,
    type CategoryId,
    type FeatureKind,
    type Layer,
    type Project,
} from './model';

export const INTERMEDIATE_LAYER_CATEGORIES = ['landuse', 'building', 'overlay'] as const;
const modern = new Set<string>(LAYER_CATEGORIES);
const intermediate = new Set<string>(INTERMEDIATE_LAYER_CATEGORIES);
const semanticRank = new Map<string, number>(SEMANTIC_CATEGORIES.map((category, index) => [category, index]));

const defaultCategory = (raw: string): CategoryId => {
    if (modern.has(raw)) return raw as CategoryId;
    if (raw === 'landuse') return 'terrain';
    if (raw === 'overlay') return 'road';
    if (raw === 'labels') return 'text';
    return categoryOf(raw as FeatureKind);
};

/**
 * Pure read-time migration from semantic or surface/overlay layers to drawing-tool
 * groups. A mixed old layer is split only where feature geometry requires it.
 * Package validation checks the original membership before calling this helper.
 */
export function upgradeProjectLayers(project: Project): Project {
    if (
        project.layers.every(layer => modern.has(layer.category)) &&
        LAYER_CATEGORIES.every(category => project.layers.some(layer => layer.category === category))
    )
        return project;

    const sourceIds = new Set(project.layers.map(layer => layer.id));
    const usedIds = new Set(sourceIds);
    const featuresByLayer = new Map<string, Project['features']>();
    for (const feature of project.features) {
        if (!sourceIds.has(feature.layerId)) throw new Error(`Unknown feature layer: ${feature.layerId}`);
        const features = featuresByLayer.get(feature.layerId) ?? [];
        features.push(feature);
        featuresByLayer.set(feature.layerId, features);
    }
    const destinations = new Map<string, Map<CategoryId, string>>();
    const mapped: { layer: Layer; position: number }[] = [];
    for (const [position, layer] of project.layers.entries()) {
        const raw = layer.category as string;
        if (!modern.has(raw) && !intermediate.has(raw) && !semanticRank.has(raw))
            throw new Error(`Unknown layer category: ${raw}`);
        const groups = new Set(
            (featuresByLayer.get(layer.id) ?? []).map(feature => categoryOf(feature.kind, feature.geometry))
        );
        const fallback = defaultCategory(raw);
        if (!groups.size) groups.add(fallback);
        const ordered = LAYER_CATEGORIES.filter(category => groups.has(category));
        const primary = groups.has(fallback) ? fallback : ordered[0];
        const ids = new Map<CategoryId, string>();
        const categories = [primary, ...ordered.filter(category => category !== primary)];
        for (const category of categories) {
            const id = category === primary ? layer.id : `${layer.id}:${category}`;
            if (category !== primary && usedIds.has(id)) throw new Error(`Layer ID collision during migration: ${id}`);
            usedIds.add(id);
            ids.set(category, id);
            mapped.push({
                layer: { ...layer, id, category },
                position,
            });
        }
        destinations.set(layer.id, ids);
    }
    for (const category of LAYER_CATEGORIES) {
        if (mapped.some(item => item.layer.category === category)) continue;
        const id = `${project.projectId}:layer:${category}`;
        if (usedIds.has(id)) throw new Error(`Layer ID collision during migration: ${id}`);
        usedIds.add(id);
        mapped.push({
            layer: { id, category, name: DEFAULT_LAYER_NAME, visible: true, locked: false, order: 0 },
            position: project.layers.length,
        });
    }
    // Split water polygons/curves retain one shared source-layer ordinal, since
    // both still paint as area-water even after moving into separate tool groups.
    const sourceOrder = [...project.layers.entries()].sort(
        ([aPosition, a], [bPosition, b]) =>
            (semanticRank.get(a.category as string) ?? -1) - (semanticRank.get(b.category as string) ?? -1) ||
            a.order - b.order ||
            aPosition - bPosition
    );
    const orderByPosition = new Map(sourceOrder.map(([position], order) => [position, order]));
    const orders = new Map(
        mapped.map(item => [item.layer.id, orderByPosition.get(item.position) ?? project.layers.length])
    );
    let associationsChanged = false;
    const features = project.features.map(feature => {
        const layerId = destinations.get(feature.layerId)!.get(categoryOf(feature.kind, feature.geometry))!;
        if (layerId === feature.layerId) return feature;
        associationsChanged = true;
        return { ...feature, layerId };
    });
    return {
        ...project,
        layers: mapped.map(({ layer }) => ({ ...layer, order: orders.get(layer.id)! })),
        features: associationsChanged ? features : project.features,
    };
}
