import type { BrushDensity, BrushSize } from './building-brush';
import {
    AREA_KINDS,
    DEFAULT_POPULATION_DENSITY,
    LABEL_KINDS,
    POPULATION_DENSITIES,
    type CategoryId,
    type CurveMode,
    type FeatureKind,
    type PopulationDensity,
    type Project,
    type Tool,
} from './model';

export const DEFAULT_DRAWING_KINDS: Record<CategoryId, FeatureKind> = {
    road: 'road-local',
    rail: 'rail-metro',
    river: 'area-water',
    terrain: 'area-park',
    building: 'building',
    text: 'label-place-minor',
};

const DRAWING_KIND_OPTIONS: Partial<Record<Tool, FeatureKind[]>> = {
    road: ['road-path', 'road-local', 'road-collector', 'road-arterial', 'road-trunk', 'road-motorway'],
    rail: ['rail-metro', 'rail-national'],
    terrain: [...AREA_KINDS, 'road-area'],
    text: LABEL_KINDS.map<FeatureKind>(kind => `label-${kind}`),
};

export function drawingKindOptions(tool: Tool): readonly FeatureKind[] {
    return DRAWING_KIND_OPTIONS[tool] ?? [];
}

export function drawingModeOptions(tool: Tool): readonly CurveMode[] {
    switch (tool) {
        case 'road':
        case 'rail':
        case 'river':
            return ['straight', 'bezier', 'freeform'];
        case 'terrain':
        case 'building':
            return ['straight', 'bezier'];
        default:
            return [];
    }
}

export interface DrawingStyle {
    kind: FeatureKind;
    mode: CurveMode;
    buildingMode: 'outline' | 'brush';
    populationDensity: PopulationDensity;
    buildingSize: BrushSize;
    brushSize: BrushSize;
    brushDensity: BrushDensity;
}

export function drawingStyle(tool: CategoryId, saved?: Partial<DrawingStyle>): DrawingStyle {
    const sizes: readonly BrushSize[] = ['small', 'medium', 'large'];
    return {
        kind: saved?.kind && drawingKindOptions(tool).includes(saved.kind) ? saved.kind : DEFAULT_DRAWING_KINDS[tool],
        mode: saved?.mode && drawingModeOptions(tool).includes(saved.mode) ? saved.mode : 'bezier',
        buildingMode: saved?.buildingMode === 'brush' ? 'brush' : 'outline',
        populationDensity:
            saved?.populationDensity && POPULATION_DENSITIES.includes(saved.populationDensity)
                ? saved.populationDensity
                : DEFAULT_POPULATION_DENSITY,
        buildingSize: saved?.buildingSize && sizes.includes(saved.buildingSize) ? saved.buildingSize : 'medium',
        brushSize: saved?.brushSize && sizes.includes(saved.brushSize) ? saved.brushSize : 'medium',
        brushDensity:
            saved?.brushDensity && POPULATION_DENSITIES.includes(saved.brushDensity) ? saved.brushDensity : 'medium',
    };
}

export function preferredDrawingLayer(project: Project, category: CategoryId) {
    const eligible = (layer: Project['layers'][number]) =>
        layer.category === category && layer.visible && !layer.locked;
    return (
        project.layers.find(layer => layer.id === project.activeLayerId && eligible(layer)) ??
        project.layers.find(eligible)
    );
}

export function editableSelectionIds(project: Project, selectedIds: ReadonlySet<string>, solo: string | null) {
    return new Set(
        project.features
            .filter(feature => {
                const layer = project.layers.find(item => item.id === feature.layerId);
                return selectedIds.has(feature.id) && layer?.visible && !layer.locked && (!solo || solo === layer.id);
            })
            .map(feature => feature.id)
    );
}

export function projectExportName(name: string): string {
    return name.replace(/[\\/:*?"<>|]/g, '_');
}

export const DEFAULT_SIDEBAR_SPLIT = 0.6;
export const SIDEBAR_SPLIT_MIN_HEIGHT = 160;
export const SIDEBAR_SPLIT_MIN_RATIO = 0.15;
export const SIDEBAR_SPLIT_MAX_RATIO = 0.85;
export const SIDEBAR_SPLIT_STEP = 0.05;

export function sidebarSplitBounds(
    availableHeight?: number,
    minHeight = SIDEBAR_SPLIT_MIN_HEIGHT
): { min: number; max: number } {
    if (availableHeight === undefined || !Number.isFinite(availableHeight) || availableHeight <= 0) {
        return { min: SIDEBAR_SPLIT_MIN_RATIO, max: SIDEBAR_SPLIT_MAX_RATIO };
    }
    if (availableHeight <= minHeight * 2) return { min: 0.5, max: 0.5 };
    const min = Math.max(SIDEBAR_SPLIT_MIN_RATIO, minHeight / availableHeight);
    const max = Math.min(SIDEBAR_SPLIT_MAX_RATIO, 1 - minHeight / availableHeight);
    return min >= max ? { min: 0.5, max: 0.5 } : { min, max };
}

export function clampSidebarSplit(
    ratio: number,
    availableHeight?: number,
    minHeight = SIDEBAR_SPLIT_MIN_HEIGHT
): number {
    if (!Number.isFinite(ratio)) return DEFAULT_SIDEBAR_SPLIT;
    const { min, max } = sidebarSplitBounds(availableHeight, minHeight);
    return Math.min(max, Math.max(min, ratio));
}
