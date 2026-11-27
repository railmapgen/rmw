import {
    AREA_KINDS,
    LABEL_KINDS,
    LAYER_CATEGORIES,
    LINE_KINDS,
    POPULATION_DENSITIES,
    SEMANTIC_CATEGORIES,
    categoryOf,
    legacyCategoryOf,
    type Project,
} from '../core/model';
import { INTERMEDIATE_LAYER_CATEGORIES, upgradeProjectLayers } from '../core/project-upgrade';
import { validTile } from './codecs';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object');
    return value as Record<string, unknown>;
}
function assert(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
}
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const nonnegativeInteger = (value: unknown) => finite(value) && Number.isSafeInteger(value) && value >= 0;
const point = (value: unknown) => {
    const p = record(value);
    return finite(p.x) && finite(p.y);
};
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const kinds = new Set<string>([
    ...AREA_KINDS,
    ...LINE_KINDS,
    'building',
    'road-area',
    ...LABEL_KINDS.map(kind => `label-${kind}`),
]);

/** Validate the editable source independently of the ZIP and IndexedDB schema. */
export function validateProject(value: unknown): Project {
    const source = record(value);
    assert(source.format === 'rmw-project' && source.formatVersion === 1, 'Unsupported RMW project version');
    assert(
        typeof source.mapId === 'string' &&
            UUID.test(source.mapId) &&
            typeof source.projectId === 'string' &&
            UUID.test(source.projectId),
        'Invalid project or map UUID'
    );
    assert(typeof source.name === 'string' && source.name.trim().length > 0, 'Project name is required');
    assert(typeof source.description === 'string' && typeof source.author === 'string', 'Invalid project metadata');
    assert(
        nonnegativeInteger(source.revision) && nonnegativeInteger(source.contentVersion),
        'Invalid project revision'
    );
    assert(nonnegativeInteger(source.createdAt) && nonnegativeInteger(source.updatedAt), 'Invalid project timestamps');
    assert(Array.isArray(source.tiles) && source.tiles.length > 0, 'A project needs at least one map block');
    const tileIds = new Set<string>();
    for (const value of source.tiles) {
        const tile = record(value);
        assert(finite(tile.x) && finite(tile.y) && validTile({ x: tile.x, y: tile.y }), 'Invalid project tile');
        const key = `${tile.x}/${tile.y}`;
        assert(!tileIds.has(key), 'Duplicate project tile');
        tileIds.add(key);
    }
    assert(Array.isArray(source.layers) && source.layers.length > 0, 'Project layers are required');
    const layers = new Map<string, string>();
    const knownCategories = new Set<string>([
        ...LAYER_CATEGORIES,
        ...SEMANTIC_CATEGORIES,
        ...INTERMEDIATE_LAYER_CATEGORIES,
    ]);
    for (const value of source.layers) {
        const layer = record(value);
        assert(nonempty(layer.id) && !layers.has(layer.id), 'Invalid or duplicate layer ID');
        assert(typeof layer.category === 'string' && knownCategories.has(layer.category), 'Unknown layer category');
        assert(
            typeof layer.name === 'string' &&
                typeof layer.visible === 'boolean' &&
                typeof layer.locked === 'boolean' &&
                nonnegativeInteger(layer.order),
            'Invalid layer properties'
        );
        layers.set(layer.id, layer.category);
    }
    const belongsTo = (categories: readonly string[]) =>
        [...layers.values()].every(category => categories.includes(category));
    const layout = belongsTo(LAYER_CATEGORIES)
        ? 'modern'
        : belongsTo(INTERMEDIATE_LAYER_CATEGORIES)
          ? 'intermediate'
          : belongsTo(SEMANTIC_CATEGORIES)
            ? 'legacy'
            : undefined;
    assert(layout, 'Mixed legacy and current layer categories');
    const requiredCategories =
        layout === 'modern'
            ? LAYER_CATEGORIES
            : layout === 'intermediate'
              ? INTERMEDIATE_LAYER_CATEGORIES
              : SEMANTIC_CATEGORIES;
    for (const category of requiredCategories)
        assert([...layers.values()].includes(category), `Missing default category ${category}`);
    assert(typeof source.activeLayerId === 'string' && layers.has(source.activeLayerId), 'Invalid active layer');
    assert(Array.isArray(source.features), 'Project features are required');
    const featureIds = new Set<string>();
    for (const value of source.features) {
        const feature = record(value);
        assert(nonempty(feature.id) && !featureIds.has(feature.id), 'Invalid or duplicate feature ID');
        featureIds.add(feature.id);
        assert(
            typeof feature.kind === 'string' && kinds.has(feature.kind) && typeof feature.name === 'string',
            'Unknown feature kind'
        );
        const geometry = record(feature.geometry);
        if (feature.labels !== undefined) {
            assert(geometry.type !== 'text' && Array.isArray(feature.labels), 'Invalid name labels');
            const labelIds = new Set<string>();
            for (const value of feature.labels) {
                const label = record(value);
                assert(
                    nonempty(label.id) && !labelIds.has(label.id) && point(label.position) && finite(label.rotation),
                    'Invalid name label'
                );
                labelIds.add(label.id);
            }
        }
        const kind = feature.kind as Project['features'][number]['kind'];
        const expectedCategory =
            layout === 'legacy'
                ? legacyCategoryOf(kind)
                : layout === 'intermediate'
                  ? kind === 'building'
                      ? 'building'
                      : kind.startsWith('label-') || (LINE_KINDS as readonly string[]).includes(kind)
                        ? 'overlay'
                        : 'landuse'
                  : categoryOf(kind, geometry as unknown as Project['features'][number]['geometry']);
        assert(
            typeof feature.layerId === 'string' && layers.get(feature.layerId) === expectedCategory,
            'Feature category does not match its layer'
        );
        if (feature.riverWidth !== undefined)
            assert(
                finite(feature.riverWidth) && feature.riverWidth > 0 && feature.kind === 'area-water',
                'Invalid river width'
            );
        if (feature.populationDensity !== undefined)
            assert(
                kind === 'building' && POPULATION_DENSITIES.some(density => density === feature.populationDensity),
                'Invalid building population density'
            );
        const curveKind =
            (LINE_KINDS as readonly string[]).includes(feature.kind) ||
            (feature.kind === 'area-water' && finite(feature.riverWidth));
        if (geometry.type === 'bezier') {
            assert(
                curveKind && Array.isArray(geometry.anchors) && geometry.anchors.length >= 2,
                'Invalid Bezier geometry'
            );
            const ids = new Set<string>();
            for (const value of geometry.anchors) {
                const anchor = record(value);
                assert(
                    nonempty(anchor.id) &&
                        !ids.has(anchor.id) &&
                        point(anchor) &&
                        point(anchor.in) &&
                        point(anchor.out) &&
                        (anchor.auto === undefined || typeof anchor.auto === 'boolean') &&
                        (anchor.mode === 'smooth' || anchor.mode === 'corner'),
                    'Invalid Bezier anchor'
                );
                ids.add(anchor.id);
            }
        } else if (geometry.type === 'freeform') {
            assert(
                curveKind &&
                    Array.isArray(geometry.points) &&
                    geometry.points.length >= 2 &&
                    geometry.points.every(point),
                'Invalid freeform points'
            );
            assert(
                geometry.points.every(value => {
                    const p = record(value);
                    return p.linear === undefined || typeof p.linear === 'boolean';
                }),
                'Invalid freeform segment mode'
            );
            assert(
                finite(geometry.smoothing) && geometry.smoothing >= 0 && geometry.smoothing <= 1,
                'Invalid freeform smoothing'
            );
        } else if (geometry.type === 'polygon') {
            assert(geometry.curve === undefined || geometry.curve === 'bezier', 'Invalid polygon curve');
            assert(
                !feature.kind.startsWith('label-') && !(LINE_KINDS as readonly string[]).includes(feature.kind),
                'Invalid polygon feature kind'
            );
            assert(Array.isArray(geometry.polygons) && geometry.polygons.length > 0, 'Invalid polygon geometry');
            for (const polygon of geometry.polygons) {
                assert(Array.isArray(polygon) && polygon.length > 0, 'Invalid polygon rings');
                for (const ring of polygon)
                    assert(
                        Array.isArray(ring) &&
                            ring.length >= 3 &&
                            ring.every(value => Array.isArray(value) && value.length === 2 && value.every(finite)),
                        'Invalid polygon ring'
                    );
            }
            if (geometry.curveHandles !== undefined) {
                assert(
                    geometry.curve === 'bezier' &&
                        Array.isArray(geometry.curveHandles) &&
                        geometry.curveHandles.length === geometry.polygons.length,
                    'Invalid polygon curve handles'
                );
                for (const [pi, polygon] of geometry.polygons.entries()) {
                    const handles = geometry.curveHandles[pi];
                    assert(
                        Array.isArray(handles) && handles.length === polygon.length,
                        'Invalid polygon curve handles'
                    );
                    for (const [ri, ring] of polygon.entries()) {
                        const values = handles[ri];
                        assert(Array.isArray(values) && values.length === ring.length, 'Invalid polygon curve handles');
                        for (const value of values) {
                            const handle = record(value);
                            assert(point(handle.in) && point(handle.out), 'Invalid polygon curve handles');
                        }
                    }
                }
            }
        } else if (geometry.type === 'text') {
            assert(
                feature.kind.startsWith('label-') &&
                    point(geometry.position) &&
                    typeof geometry.text === 'string' &&
                    finite(geometry.rotation),
                'Invalid label geometry'
            );
        } else throw new Error('Unknown geometry type');
    }
    const view = record(source.view);
    assert(finite(view.x) && finite(view.y) && finite(view.scale) && view.scale > 0, 'Invalid project view');
    return upgradeProjectLayers(source as unknown as Project);
}
