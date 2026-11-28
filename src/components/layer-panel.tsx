import { useEffect, useMemo, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionIcon, Button, Text, TextInput, UnstyledButton } from '@mantine/core';
import { RMSection, RMSectionBody, RMSectionHeader } from '@railmapgen/mantine-components';
import {
    FiArrowDown,
    FiArrowUp,
    FiCheck,
    FiChevronDown,
    FiChevronRight,
    FiEdit2,
    FiEye,
    FiEyeOff,
    FiLayers,
    FiLock,
    FiPlus,
    FiTarget,
    FiUnlock,
} from 'react-icons/fi';
import { CATEGORIES, uid, type Layer, type Project } from '../core/model';
import { groupFeaturesByLayer, groupLayersByCategory, layerDisplayName } from '../core/layer-panel';
import { categoryName } from '../i18n';
import LayerMinimap from './layer-minimap';
import './panels.css';

export interface LayerPanelProps {
    project: Project;
    selectedId: string | null;
    solo: string | null;
    onSolo: (id: string | null) => void;
    onActiveLayer: (id: string) => void;
    onCommit: (change: (draft: Project) => void) => void;
}

type LayerCategory = (typeof CATEGORIES)[number];
const categoryColors: Record<LayerCategory, string> = {
    road: '#d2bd83',
    rail: '#95a4b3',
    river: '#77b6d3',
    terrain: '#85af81',
    building: '#b5aaa0',
    text: '#8a927d',
};

export function PanelIconButton({
    label,
    children,
    active,
    ...props
}: {
    label: string;
    children: ReactNode;
    active?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'>) {
    return (
        <ActionIcon
            type="button"
            className="rmw-panel-icon"
            size="sm"
            variant={active ? 'light' : 'subtle'}
            color={active ? undefined : 'gray'}
            title={label}
            aria-label={label}
            aria-pressed={active}
            {...props}
        >
            {children}
        </ActionIcon>
    );
}

export default function LayerPanel({ project, selectedId, solo, onSolo, onActiveLayer, onCommit }: LayerPanelProps) {
    const { t, i18n } = useTranslation();
    const [expanded, setExpanded] = useState<Set<LayerCategory>>(() => new Set(CATEGORIES));
    const [renaming, setRenaming] = useState<string | null>(null);
    const [newName, setNewName] = useState('');
    const activeCategory = project.layers.find(layer => layer.id === project.activeLayerId)?.category;
    const selectedLayer = project.features.find(feature => feature.id === selectedId)?.layerId;
    const layerFeatures = useMemo(() => groupFeaturesByLayer(project.features), [project.features]);
    const categoryLayers = useMemo(() => groupLayersByCategory(project.layers), [project.layers]);

    useEffect(() => {
        if (activeCategory) setExpanded(old => new Set(old).add(activeCategory));
    }, [activeCategory, project.projectId]);

    const updateLayer = (id: string, update: (layer: Layer) => void) =>
        onCommit(draft => {
            const layer = draft.layers.find(item => item.id === id);
            if (layer) update(layer);
        });
    const addLayer = (category: LayerCategory) => {
        const id = uid();
        onCommit(draft => {
            const siblings = draft.layers.filter(layer => layer.category === category);
            const order = Math.max(-1, ...siblings.map(layer => layer.order)) + 1;
            draft.layers.push({ id, category, name: String(siblings.length + 1), order, visible: true, locked: false });
            draft.activeLayerId = id;
        });
        setExpanded(old => new Set(old).add(category));
    };
    const defaultLayerLabel = t('default');
    const rename = (layer: Layer) => {
        setRenaming(layer.id);
        setNewName(layerDisplayName(layer.name, defaultLayerLabel));
    };
    const finishRename = (id: string) => {
        const name = newName.trim();
        const current = project.layers.find(layer => layer.id === id);
        if (name && current && name !== layerDisplayName(current.name, defaultLayerLabel))
            updateLayer(id, layer => {
                layer.name = name;
            });
        setRenaming(null);
    };
    const move = (id: string, neighborId: string) =>
        onCommit(draft => {
            const layer = draft.layers.find(item => item.id === id)!;
            const neighbor = draft.layers.find(item => item.id === neighborId)!;
            [layer.order, neighbor.order] = [neighbor.order, layer.order];
        });

    return (
        <RMSection className="rmw-layer-panel" role="region" aria-label={t('layers')}>
            <RMSectionHeader className="rmw-panel-heading" align="center" justify="space-between">
                <Text size="sm" fw={600} className="rmw-panel-title">
                    <FiLayers aria-hidden="true" />
                    {t('layers')}
                </Text>
                <Text size="xs" c="dimmed">
                    {project.layers.length}
                </Text>
            </RMSectionHeader>
            {solo && (
                <div className="rmw-solo-notice">
                    <FiTarget aria-hidden="true" />
                    <span>{t('preview')}</span>
                    <Button type="button" variant="subtle" onClick={() => onSolo(null)}>
                        {t('clearSolo')}
                    </Button>
                </div>
            )}
            <RMSectionBody className="rmw-layer-tree" direction="column">
                {CATEGORIES.map(category => {
                    const layers = categoryLayers.get(category)!;
                    const isExpanded = expanded.has(category);
                    const categoryCount = layers.reduce(
                        (count, layer) => count + (layerFeatures.get(layer.id)?.length ?? 0),
                        0
                    );
                    return (
                        <div
                            className={`rmw-layer-group${category === activeCategory ? ' has-active' : ''}`}
                            key={category}
                        >
                            <div className="rmw-layer-category">
                                <UnstyledButton
                                    className="rmw-category-toggle"
                                    type="button"
                                    aria-expanded={isExpanded}
                                    onClick={() =>
                                        setExpanded(old => {
                                            const next = new Set(old);
                                            if (next.has(category)) next.delete(category);
                                            else next.add(category);
                                            return next;
                                        })
                                    }
                                >
                                    {isExpanded ? (
                                        <FiChevronDown aria-hidden="true" />
                                    ) : (
                                        <FiChevronRight aria-hidden="true" />
                                    )}
                                    <i className="rmw-layer-swatch" style={{ background: categoryColors[category] }} />
                                    <span>{categoryName(category, i18n.language)}</span>
                                    <small>{categoryCount}</small>
                                </UnstyledButton>
                                <PanelIconButton
                                    label={`${t('addLayer')} · ${categoryName(category, i18n.language)}`}
                                    onClick={() => addLayer(category)}
                                >
                                    <FiPlus aria-hidden="true" />
                                </PanelIconButton>
                            </div>
                            {isExpanded && (
                                <div className="rmw-sublayers">
                                    {layers.map((layer, index) => {
                                        const active = layer.id === project.activeLayerId;
                                        const selected = layer.id === selectedLayer;
                                        const count = layerFeatures.get(layer.id)?.length ?? 0;
                                        const displayName = layerDisplayName(layer.name, defaultLayerLabel);
                                        return (
                                            <div
                                                className={`rmw-layer-row${active ? ' is-active' : ''}${selected ? ' has-selection' : ''}${!layer.visible ? ' is-hidden' : ''}`}
                                                key={layer.id}
                                            >
                                                <LayerMinimap
                                                    project={project}
                                                    layer={layer}
                                                    features={layerFeatures.get(layer.id)}
                                                    label={`${t('preview')} · ${categoryName(category, i18n.language)} / ${displayName}`}
                                                    onSelect={() => onActiveLayer(layer.id)}
                                                />
                                                <div className="rmw-layer-row-main">
                                                    <span className="rmw-layer-branch" aria-hidden="true" />
                                                    {renaming === layer.id ? (
                                                        <TextInput
                                                            className="rmw-layer-rename"
                                                            aria-label={t('rename')}
                                                            value={newName}
                                                            autoFocus
                                                            onFocus={event => event.currentTarget.select()}
                                                            onChange={event => setNewName(event.currentTarget.value)}
                                                            onBlur={() => finishRename(layer.id)}
                                                            onKeyDown={event => {
                                                                event.stopPropagation();
                                                                if (event.key === 'Enter') event.currentTarget.blur();
                                                                if (event.key === 'Escape') setRenaming(null);
                                                            }}
                                                        />
                                                    ) : (
                                                        <UnstyledButton
                                                            type="button"
                                                            className="rmw-layer-name"
                                                            disabled={layer.locked || !layer.visible}
                                                            title={
                                                                layer.locked || !layer.visible
                                                                    ? t('lockedLayer')
                                                                    : t('activeLayer')
                                                            }
                                                            onClick={() => onActiveLayer(layer.id)}
                                                            onDoubleClick={() => rename(layer)}
                                                        >
                                                            <span>{displayName}</span>
                                                            <small>{count}</small>
                                                            {active && <FiCheck aria-label={t('activeLayer')} />}
                                                        </UnstyledButton>
                                                    )}
                                                    <PanelIconButton
                                                        label={`${t('hide')} · ${displayName}`}
                                                        active={!layer.visible}
                                                        onClick={() =>
                                                            updateLayer(layer.id, item => {
                                                                item.visible = !item.visible;
                                                            })
                                                        }
                                                    >
                                                        {layer.visible ? (
                                                            <FiEye aria-hidden="true" />
                                                        ) : (
                                                            <FiEyeOff aria-hidden="true" />
                                                        )}
                                                    </PanelIconButton>
                                                    <PanelIconButton
                                                        label={`${t('lock')} · ${displayName}`}
                                                        active={layer.locked}
                                                        onClick={() =>
                                                            updateLayer(layer.id, item => {
                                                                item.locked = !item.locked;
                                                            })
                                                        }
                                                    >
                                                        {layer.locked ? (
                                                            <FiLock aria-hidden="true" />
                                                        ) : (
                                                            <FiUnlock aria-hidden="true" />
                                                        )}
                                                    </PanelIconButton>
                                                    <PanelIconButton
                                                        label={`${t('solo')} · ${displayName}`}
                                                        active={solo === layer.id}
                                                        onClick={() => onSolo(solo === layer.id ? null : layer.id)}
                                                    >
                                                        <FiTarget aria-hidden="true" />
                                                    </PanelIconButton>
                                                </div>
                                                <div className="rmw-layer-row-actions">
                                                    <PanelIconButton
                                                        label={`${t('rename')} · ${displayName}`}
                                                        onClick={() => rename(layer)}
                                                    >
                                                        <FiEdit2 aria-hidden="true" />
                                                    </PanelIconButton>
                                                    <PanelIconButton
                                                        label={`${t('up')} · ${displayName}`}
                                                        disabled={index === 0}
                                                        onClick={() => move(layer.id, layers[index - 1].id)}
                                                    >
                                                        <FiArrowUp aria-hidden="true" />
                                                    </PanelIconButton>
                                                    <PanelIconButton
                                                        label={`${t('down')} · ${displayName}`}
                                                        disabled={index === layers.length - 1}
                                                        onClick={() => move(layer.id, layers[index + 1].id)}
                                                    >
                                                        <FiArrowDown aria-hidden="true" />
                                                    </PanelIconButton>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    );
                })}
            </RMSectionBody>
        </RMSection>
    );
}
