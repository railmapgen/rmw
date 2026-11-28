import { SegmentedControl, Select, Switch } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { drawingKindOptions, drawingModeOptions } from '../core/app-root';
import type { BrushDensity, BrushSize } from '../core/building-brush';
import { layerDisplayName } from '../core/layer-panel';
import type { CurveMode, FeatureKind, Layer, PopulationDensity, Tool } from '../core/model';
import type { SelectionMode } from '../core/selection';
import { categoryName } from '../i18n';

interface Props {
    tool: Tool;
    selectionMode: SelectionMode;
    mode: CurveMode;
    kind: FeatureKind;
    snapEnabled: boolean;
    polygonOp: 'new' | 'union' | 'difference';
    buildingMode: 'outline' | 'brush';
    populationDensity: PopulationDensity;
    buildingSize: BrushSize;
    brushSize: BrushSize;
    brushDensity: BrushDensity;
    activeLayer: Layer | undefined;
    onSelectionModeChange: (mode: SelectionMode) => void;
    onModeChange: (mode: CurveMode) => void;
    onKindChange: (kind: FeatureKind) => void;
    onSnapChange: (enabled: boolean) => void;
    onPolygonOpChange: (operation: Props['polygonOp']) => void;
    onBuildingModeChange: (mode: Props['buildingMode']) => void;
    onPopulationDensityChange: (density: PopulationDensity) => void;
    onBuildingSizeChange: (size: BrushSize) => void;
    onBrushSizeChange: (size: BrushSize) => void;
    onBrushDensityChange: (density: BrushDensity) => void;
}

export function AppContextToolbar({
    tool,
    selectionMode,
    mode,
    kind,
    snapEnabled,
    polygonOp,
    buildingMode,
    populationDensity,
    buildingSize,
    brushSize,
    brushDensity,
    activeLayer,
    onSelectionModeChange,
    onModeChange,
    onKindChange,
    onSnapChange,
    onPolygonOpChange,
    onBuildingModeChange,
    onPopulationDensityChange,
    onBuildingSizeChange,
    onBrushSizeChange,
    onBrushDensityChange,
}: Props) {
    const { t, i18n } = useTranslation();
    const options = drawingKindOptions(tool);
    const modes = drawingModeOptions(tool);
    const densityOptions = [
        { value: 'low', label: t('densityLow') },
        { value: 'medium', label: t('densityMedium') },
        { value: 'high', label: t('densityHigh') },
    ] satisfies { value: PopulationDensity; label: string }[];
    return (
        <div className="context-toolbar">
            <div className="context-tool">
                <span className="tool-indicator" />
                {t(tool)}
            </div>
            {tool === 'select' && (
                <SegmentedControl
                    aria-label={t('selectionMode')}
                    value={selectionMode}
                    data={[
                        { value: 'single', label: t('selectSingle') },
                        { value: 'box', label: t('selectBox') },
                        { value: 'lasso', label: t('selectLasso') },
                    ]}
                    onChange={value => onSelectionModeChange(value as SelectionMode)}
                />
            )}
            {!!modes.length && (
                <SegmentedControl
                    aria-label={t('lineMode')}
                    value={mode}
                    data={modes.map(value => ({ value, label: t(value) }))}
                    onChange={value => onModeChange(value as CurveMode)}
                />
            )}
            {!['select', 'pan'].includes(tool) && (
                <Switch
                    className="snap-toggle"
                    label={t('autoSnap')}
                    checked={snapEnabled}
                    onChange={event => onSnapChange(event.currentTarget.checked)}
                />
            )}
            {!!options.length && (
                <Select
                    className="kind-select"
                    aria-label={t('category')}
                    value={kind}
                    allowDeselect={false}
                    data={options.map(value => ({ value, label: categoryName(value, i18n.language) }))}
                    onChange={value => {
                        if (value) onKindChange(value as FeatureKind);
                    }}
                />
            )}
            {tool === 'terrain' && (
                <SegmentedControl
                    className="polygon-ops"
                    value={polygonOp}
                    data={(['new', 'union', 'difference'] as const).map(value => ({
                        value,
                        label: t(value === 'new' ? 'polygon' : value),
                    }))}
                    onChange={value => onPolygonOpChange(value as typeof polygonOp)}
                />
            )}
            {tool === 'building' && (
                <div className="building-toolbar">
                    <SegmentedControl
                        aria-label={t('buildingMode')}
                        value={buildingMode}
                        data={[
                            { value: 'outline', label: t('buildingOutline') },
                            { value: 'brush', label: t('buildingBrush') },
                        ]}
                        onChange={value => onBuildingModeChange(value as 'outline' | 'brush')}
                    />
                    <div className="building-population-density">
                        <span>{t('populationDensity')}</span>
                        <Select<PopulationDensity>
                            w={112}
                            aria-label={t('populationDensity')}
                            value={populationDensity}
                            data={densityOptions}
                            allowDeselect={false}
                            onChange={value => {
                                if (value) onPopulationDensityChange(value);
                            }}
                        />
                    </div>
                    {buildingMode === 'brush' && (
                        <>
                            <label>
                                <span>{t('buildingSize')}</span>
                                <SegmentedControl
                                    aria-label={t('buildingSize')}
                                    value={buildingSize}
                                    data={['small', 'medium', 'large'].map(value => ({
                                        value,
                                        label: t(value),
                                    }))}
                                    onChange={value => onBuildingSizeChange(value as BrushSize)}
                                />
                            </label>
                            <label>
                                <span>{t('brushSize')}</span>
                                <SegmentedControl
                                    aria-label={t('brushSize')}
                                    value={brushSize}
                                    data={['small', 'medium', 'large'].map(value => ({
                                        value,
                                        label: t(value),
                                    }))}
                                    onChange={value => onBrushSizeChange(value as BrushSize)}
                                />
                            </label>
                            <label>
                                <span>{t('brushDensity')}</span>
                                <SegmentedControl
                                    aria-label={t('brushDensity')}
                                    value={brushDensity}
                                    data={densityOptions}
                                    onChange={value => onBrushDensityChange(value as BrushDensity)}
                                />
                            </label>
                        </>
                    )}
                </div>
            )}
            {activeLayer && (
                <span className="active-layer-name" title={t('activeLayer')}>
                    {activeLayer && categoryName(activeLayer.category, i18n.language)}{' '}
                    <span> / {layerDisplayName(activeLayer.name, t('default'))}</span>
                </span>
            )}
        </div>
    );
}
