import {
    AREA_KINDS,
    LABEL_KINDS,
    LINE_KINDS,
    categoryOf,
    type Feature,
    type FeatureKind,
    type Geometry,
} from './model';

export function getSelectedFeatures(features: Feature[], selectedId: string | null, selectedIds?: string[]): Feature[] {
    const byId = new Map(features.map(feature => [feature.id, feature]));
    return [...new Set(selectedIds ?? (selectedId ? [selectedId] : []))]
        .map(id => byId.get(id))
        .filter((feature): feature is Feature => !!feature);
}

export function featureKindNameKey(kind: FeatureKind): string {
    return kind
        .replace(/^label-/, '')
        .replace(/^area-(residential|commercial|industrial|education|healthcare)$/, 'landuse-$1');
}

export function availableFeatureKinds(feature?: Feature): FeatureKind[] {
    if (!feature) return [];
    const { kind, geometry } = feature;
    const kinds: FeatureKind[] =
        geometry.type === 'text'
            ? LABEL_KINDS.map<FeatureKind>(kind => `label-${kind}`)
            : geometry.type === 'polygon'
              ? [...AREA_KINDS, 'building', 'road-area']
              : [...LINE_KINDS, 'area-water'];
    const category = categoryOf(kind, geometry);
    return kinds.filter(kind => categoryOf(kind, geometry) === category);
}

export function polygonNodeAt(geometry: Geometry | undefined, nodeIndex: number | null) {
    if (geometry?.type !== 'polygon' || geometry.curve !== 'bezier' || nodeIndex === null) return undefined;
    const nodes = geometry.polygons.flatMap((polygon, poly) =>
        polygon.flatMap((ring, ringIndex) =>
            ring.map(([x, y], index) => ({ x, y, poly, ring: ringIndex, index, count: ring.length }))
        )
    );
    return nodes[nodeIndex];
}
