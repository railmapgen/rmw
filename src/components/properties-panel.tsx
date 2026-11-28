import { useTranslation } from 'react-i18next';
import { Alert, Button, Select, Text, TextInput } from '@mantine/core';
import { RMLabelledSlider, RMSection, RMSectionBody, RMSectionHeader } from '@railmapgen/mantine-components';
import {
    FiCornerDownRight,
    FiDroplet,
    FiEdit3,
    FiGrid,
    FiHome,
    FiLock,
    FiMap,
    FiMousePointer,
    FiPlus,
    FiSliders,
    FiTrash2,
    FiType,
} from 'react-icons/fi';
import {
    DEFAULT_POPULATION_DENSITY,
    WORLD_ORIGIN,
    categoryOf,
    blockCount,
    type Feature,
    type FeatureKind,
    type Point,
    type PopulationDensity,
    type Project,
} from '../core/model';
import { withAutomaticCurvature } from '../core/geometry';
import { layerDisplayName } from '../core/layer-panel';
import {
    availableFeatureKinds,
    featureKindNameKey,
    getSelectedFeatures,
    polygonNodeAt,
} from '../core/properties-panel';
import { categoryName } from '../i18n';
import { NumericField, PropertyLabelFields } from './properties-fields';
import './panels.css';

export interface PropertiesPanelProps {
    project: Project;
    selectedId: string | null;
    selectedIds?: string[];
    onSelectFeature?: (id: string) => void;
    nodeIndex: number | null;
    onCommit: (change: (draft: Project) => void) => void;
    onDelete: () => void;
    onResume: () => void;
    onDeletePoint: () => void;
    onInsertPoint?: () => void;
}

export default function PropertiesPanel({
    project,
    selectedId,
    selectedIds,
    onSelectFeature,
    nodeIndex,
    onCommit,
    onDelete,
    onResume,
    onDeletePoint,
    onInsertPoint,
}: PropertiesPanelProps) {
    const { t, i18n } = useTranslation();
    const selection = getSelectedFeatures(project.features, selectedId, selectedIds);
    if (selection.length > 1) {
        const icons = { road: FiEdit3, rail: FiGrid, river: FiDroplet, terrain: FiMap, building: FiHome, text: FiType };
        return (
            <RMSection className="rmw-properties-panel" role="region" aria-label={t('details')}>
                <RMSectionHeader className="rmw-panel-heading" align="center" justify="space-between">
                    <Text size="sm" fw={600} className="rmw-panel-title">
                        <FiSliders aria-hidden="true" />
                        {t('details')}
                    </Text>
                    <Text size="xs" c="dimmed">
                        {t('selectedCount', { count: selection.length })}
                    </Text>
                </RMSectionHeader>
                <RMSectionBody key="multi" className="rmw-properties-body" direction="column">
                    <ul className="rmw-selection-list" aria-label={t('selectionList')}>
                        {selection.slice(0, 50).map(feature => {
                            const Icon = icons[categoryOf(feature.kind, feature.geometry)];
                            const name = feature.name.trim()
                                ? feature.name
                                : feature.geometry.type === 'text' && feature.geometry.text.trim()
                                  ? feature.geometry.text
                                  : t('unnamedFeature');
                            const type = categoryName(feature.kind, i18n.language);
                            return (
                                <li key={feature.id}>
                                    <button
                                        type="button"
                                        className="rmw-selection-row"
                                        onClick={() => onSelectFeature?.(feature.id)}
                                    >
                                        <Icon role="img" aria-label={type} title={type} />
                                        <span title={name}>{name}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                    {selection.length > 50 && (
                        <Text size="xs" c="dimmed" className="rmw-selection-omitted" role="status">
                            {t('selectionOmitted', { count: selection.length - 50 })}
                        </Text>
                    )}
                </RMSectionBody>
            </RMSection>
        );
    }
    const feature = selection[0];
    const layer = project.layers.find(item => item.id === feature?.layerId);
    const editable = !!layer && layer.visible && !layer.locked;
    const updateFeature = (update: (feature: Feature) => void) => {
        if (!editable || !feature) return;
        onCommit(draft => {
            const next = draft.features.find(item => item.id === feature.id);
            if (next) update(next);
        });
    };
    const kindName = (kind: FeatureKind) => categoryName(featureKindNameKey(kind), i18n.language);
    const geometry = feature?.geometry;
    const availableKinds = availableFeatureKinds(feature);
    const changeKind = (kind: FeatureKind) => {
        if (!editable || !feature || kind === feature.kind || !availableKinds.includes(kind)) return;
        onCommit(draft => {
            const next = draft.features.find(item => item.id === feature.id);
            if (!next || categoryOf(kind, next.geometry) !== categoryOf(next.kind, next.geometry)) return;
            next.kind = kind;
        });
    };
    const polygonNode = polygonNodeAt(geometry, nodeIndex);
    const node = geometry?.type === 'bezier' && nodeIndex !== null ? geometry.anchors[nodeIndex] : polygonNode;
    const updateNode = (axis: keyof Point, value: number) =>
        updateFeature(next => {
            if (next.geometry.type === 'bezier' && nodeIndex !== null) {
                const anchor = next.geometry.anchors[nodeIndex];
                if (!anchor) return;
                anchor[axis] = value;
            } else if (next.geometry.type === 'polygon' && polygonNode) {
                next.geometry.polygons[polygonNode.poly][polygonNode.ring][polygonNode.index][axis === 'x' ? 0 : 1] =
                    value;
            }
            next.geometry = withAutomaticCurvature(next.geometry);
        });

    return (
        <RMSection className="rmw-properties-panel" role="region" aria-label={t('details')}>
            <RMSectionHeader className="rmw-panel-heading" align="center" justify="space-between">
                <Text size="sm" fw={600} className="rmw-panel-title">
                    <FiSliders aria-hidden="true" />
                    {t('details')}
                </Text>
                {feature && (
                    <Text size="xs" c="dimmed">
                        {geometry?.type === 'bezier'
                            ? t('bezier')
                            : geometry?.type === 'freeform'
                              ? t('freeform')
                              : geometry?.type === 'text'
                                ? t('text')
                                : t('terrain')}
                    </Text>
                )}
            </RMSectionHeader>
            <RMSectionBody key={feature?.id ?? 'empty'} className="rmw-properties-body" direction="column">
                {!feature ? (
                    <div className="rmw-properties-empty">
                        <div className="rmw-empty-selection-icon">
                            <FiMousePointer aria-hidden="true" />
                        </div>
                        <strong>{t('noSelection')}</strong>
                        <p>{t('noSelectionHint')}</p>
                        <span>
                            {project.features.length} {t('features')}
                            <i />
                            {blockCount(project.tiles)} {t('tiles')}
                        </span>
                    </div>
                ) : (
                    <>
                        {!editable && (
                            <Alert
                                icon={<FiLock aria-hidden="true" />}
                                color="yellow"
                                className="rmw-property-lock"
                                p="xs"
                            >
                                {t('lockedLayer')}
                            </Alert>
                        )}
                        <fieldset className="rmw-property-fields" disabled={!editable}>
                            <TextInput
                                label={t('name')}
                                disabled={!editable}
                                value={feature.name}
                                placeholder={kindName(feature.kind)}
                                onChange={event => {
                                    const value = event.currentTarget.value;
                                    updateFeature(next => {
                                        next.name = value;
                                    });
                                }}
                            />
                            <Select
                                label={t('category')}
                                disabled={!editable || availableKinds.length < 2}
                                allowDeselect={false}
                                value={feature.kind}
                                data={availableKinds.map(kind => ({ value: kind, label: kindName(kind) }))}
                                onChange={value => {
                                    if (value) changeKind(value as FeatureKind);
                                }}
                            />
                            {feature.kind === 'building' && (
                                <Select<PopulationDensity>
                                    label={t('populationDensity')}
                                    disabled={!editable}
                                    allowDeselect={false}
                                    value={feature.populationDensity ?? DEFAULT_POPULATION_DENSITY}
                                    data={[
                                        { value: 'low', label: t('densityLow') },
                                        { value: 'medium', label: t('densityMedium') },
                                        { value: 'high', label: t('densityHigh') },
                                    ]}
                                    onChange={value => {
                                        if (value)
                                            updateFeature(next => {
                                                next.populationDensity = value;
                                            });
                                    }}
                                />
                            )}
                            <Select
                                label={t('layer')}
                                disabled={!editable}
                                allowDeselect={false}
                                value={feature.layerId}
                                onChange={targetId => {
                                    if (!targetId) return;
                                    const target = project.layers.find(item => item.id === targetId);
                                    if (
                                        !target ||
                                        target.locked ||
                                        !target.visible ||
                                        target.category !== categoryOf(feature.kind, feature.geometry)
                                    )
                                        return;
                                    onCommit(draft => {
                                        const next = draft.features.find(item => item.id === feature.id);
                                        const currentTarget = draft.layers.find(item => item.id === targetId);
                                        if (
                                            !next ||
                                            !currentTarget ||
                                            currentTarget.locked ||
                                            !currentTarget.visible ||
                                            currentTarget.category !== categoryOf(next.kind, next.geometry)
                                        )
                                            return;
                                        next.layerId = targetId;
                                        draft.activeLayerId = targetId;
                                    });
                                }}
                                data={project.layers
                                    .filter(item => item.category === categoryOf(feature.kind, feature.geometry))
                                    .sort((a, b) => b.order - a.order)
                                    .map(item => ({
                                        value: item.id,
                                        label: layerDisplayName(item.name, t('default')),
                                        disabled: item.locked || !item.visible,
                                    }))}
                            />
                            <PropertyLabelFields
                                feature={feature}
                                editable={editable}
                                updateFeature={updateFeature}
                                onCommit={onCommit}
                            />
                            {geometry?.type === 'freeform' && (
                                <RMLabelledSlider
                                    fieldLabel={t('smoothing')}
                                    disabled={!editable}
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={geometry.smoothing}
                                    label={value => `${Math.round(value * 100)}%`}
                                    onChange={value =>
                                        updateFeature(next => {
                                            if (next.geometry.type === 'freeform') next.geometry.smoothing = value;
                                        })
                                    }
                                />
                            )}
                            {feature.riverWidth !== undefined && (
                                <NumericField
                                    label={t('width')}
                                    value={feature.riverWidth}
                                    min={0.5}
                                    max={2048}
                                    step={0.5}
                                    onCommit={value =>
                                        updateFeature(next => {
                                            next.riverWidth = value;
                                        })
                                    }
                                />
                            )}
                            {node && (
                                <div className="rmw-node-editor">
                                    <div className="rmw-property-subheading">
                                        <FiEdit3 aria-hidden="true" />
                                        <span>
                                            {t('points')} {nodeIndex! + 1}
                                        </span>
                                    </div>
                                    <div className="rmw-number-grid">
                                        <NumericField
                                            label="X"
                                            value={node.x - WORLD_ORIGIN.x}
                                            step={0.1}
                                            onCommit={value => updateNode('x', value + WORLD_ORIGIN.x)}
                                        />
                                        <NumericField
                                            label="Y"
                                            value={node.y - WORLD_ORIGIN.y}
                                            step={0.1}
                                            onCommit={value => updateNode('y', value + WORLD_ORIGIN.y)}
                                        />
                                    </div>
                                    <Button
                                        type="button"
                                        variant="default"
                                        disabled={
                                            !editable ||
                                            (geometry?.type === 'bezier'
                                                ? geometry.anchors.length <= 2
                                                : !polygonNode || polygonNode.count <= 3)
                                        }
                                        onClick={onDeletePoint}
                                        leftSection={<FiTrash2 aria-hidden="true" />}
                                    >
                                        {t('deletePoint')}
                                    </Button>
                                </div>
                            )}
                            {geometry && geometry.type !== 'text' && onInsertPoint && (
                                <Button
                                    type="button"
                                    variant="default"
                                    disabled={!editable}
                                    onClick={onInsertPoint}
                                    leftSection={<FiPlus aria-hidden="true" />}
                                >
                                    {t('insertPoint')}
                                </Button>
                            )}
                            {geometry?.type === 'bezier' && (
                                <Button
                                    type="button"
                                    variant="light"
                                    disabled={!editable}
                                    onClick={onResume}
                                    leftSection={<FiCornerDownRight aria-hidden="true" />}
                                >
                                    {t('resume')}
                                </Button>
                            )}
                            <Button
                                type="button"
                                variant="light"
                                color="red"
                                disabled={!editable}
                                onClick={onDelete}
                                leftSection={<FiTrash2 aria-hidden="true" />}
                            >
                                {t('delete')}
                            </Button>
                        </fieldset>
                    </>
                )}
            </RMSectionBody>
        </RMSection>
    );
}
