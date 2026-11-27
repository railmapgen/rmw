import { useEffect, useState } from 'react';
import { Button, NumberInput, Textarea } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { FiPlus, FiTrash2 } from 'react-icons/fi';
import { translateFeature } from '../core/geometry';
import { duplicateFeatureLabel, featureLabels } from '../core/labels';
import { WORLD_ORIGIN, uid, type Feature, type Project } from '../core/model';

export function NumericField({
    label,
    value,
    onCommit,
    min,
    max,
    step = 1,
    disabled = false,
}: {
    label: string;
    value: number;
    onCommit: (value: number) => void;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
}) {
    const [draft, setDraft] = useState(String(Number(value.toFixed(3))));
    useEffect(() => {
        setDraft(String(Number(value.toFixed(3))));
    }, [value]);
    return (
        <NumberInput
            label={label}
            className="rmw-number-field"
            value={draft}
            disabled={disabled}
            min={min}
            max={max}
            step={step}
            clampBehavior="none"
            onChange={value => setDraft(String(value))}
            onBlur={() => {
                const parsed = draft.trim() ? Number(draft) : NaN;
                if (Number.isFinite(parsed)) {
                    const next = Math.max(min ?? -Infinity, Math.min(max ?? Infinity, parsed));
                    if (draft !== String(Number(value.toFixed(3))) && next !== value) onCommit(next);
                    setDraft(String(Number(next.toFixed(3))));
                } else setDraft(String(Number(value.toFixed(3))));
            }}
            onKeyDown={event => {
                event.stopPropagation();
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') setDraft(String(Number(value.toFixed(3))));
            }}
        />
    );
}

export function PropertyLabelFields({
    feature,
    editable,
    updateFeature,
    onCommit,
}: {
    feature: Feature;
    editable: boolean;
    updateFeature: (update: (feature: Feature) => void) => void;
    onCommit: (change: (draft: Project) => void) => void;
}) {
    const { t } = useTranslation();
    const { geometry } = feature;
    if (geometry.type === 'text')
        return (
            <>
                <Button
                    type="button"
                    variant="light"
                    disabled={!editable}
                    onClick={() => {
                        if (!editable) return;
                        const copy = translateFeature(structuredClone(feature), 0, 8);
                        copy.id = uid();
                        onCommit(draft => {
                            draft.features.push(copy);
                        });
                    }}
                    leftSection={<FiPlus aria-hidden="true" />}
                >
                    {t('addNameLabel')}
                </Button>
                <Textarea
                    label={t('labelText')}
                    disabled={!editable}
                    minRows={3}
                    autosize
                    value={geometry.text}
                    onChange={event => {
                        const value = event.currentTarget.value;
                        updateFeature(next => {
                            if (next.geometry.type === 'text') next.geometry.text = value;
                        });
                    }}
                />
                <div className="rmw-number-grid">
                    <NumericField
                        label="X"
                        value={geometry.position.x - WORLD_ORIGIN.x}
                        step={0.1}
                        onCommit={value =>
                            updateFeature(next => {
                                if (next.geometry.type === 'text') next.geometry.position.x = value + WORLD_ORIGIN.x;
                            })
                        }
                    />
                    <NumericField
                        label="Y"
                        value={geometry.position.y - WORLD_ORIGIN.y}
                        step={0.1}
                        onCommit={value =>
                            updateFeature(next => {
                                if (next.geometry.type === 'text') next.geometry.position.y = value + WORLD_ORIGIN.y;
                            })
                        }
                    />
                </div>
                <NumericField
                    label={`${t('rotation')} °`}
                    value={geometry.rotation}
                    step={1}
                    onCommit={value =>
                        updateFeature(next => {
                            if (next.geometry.type === 'text') next.geometry.rotation = value;
                        })
                    }
                />
            </>
        );

    const nameLabels = featureLabels(feature);
    const updateLabel = (id: string, update: (label: NonNullable<Feature['labels']>[number]) => void) =>
        updateFeature(next => {
            next.labels = featureLabels(next).map(label => ({ ...label, position: { ...label.position } }));
            const label = next.labels.find(item => item.id === id);
            if (label) update(label);
        });
    return (
        <div className="rmw-node-editor">
            <div className="rmw-property-subheading">
                <span>{t('nameLabels')}</span>
                <Button
                    type="button"
                    size="compact-xs"
                    variant="subtle"
                    aria-label={t('addNameLabel')}
                    title={t('addNameLabel')}
                    disabled={!editable}
                    onClick={() =>
                        updateFeature(next => {
                            next.labels = duplicateFeatureLabel(next);
                        })
                    }
                >
                    <FiPlus aria-hidden="true" />
                </Button>
            </div>
            {nameLabels.map((label, index) => (
                <div className="rmw-node-editor" key={label.id}>
                    <div className="rmw-number-grid">
                        <NumericField
                            label={`${t('labelPosition')} ${index + 1} X`}
                            value={label.position.x - WORLD_ORIGIN.x}
                            step={0.1}
                            disabled={!editable}
                            onCommit={value =>
                                updateLabel(label.id, next => {
                                    next.position.x = value + WORLD_ORIGIN.x;
                                })
                            }
                        />
                        <NumericField
                            label={`${t('labelPosition')} ${index + 1} Y`}
                            value={label.position.y - WORLD_ORIGIN.y}
                            step={0.1}
                            disabled={!editable}
                            onCommit={value =>
                                updateLabel(label.id, next => {
                                    next.position.y = value + WORLD_ORIGIN.y;
                                })
                            }
                        />
                    </div>
                    <NumericField
                        label={`${t('labelPosition')} ${index + 1} ${t('rotation')} °`}
                        value={label.rotation}
                        step={1}
                        disabled={!editable}
                        onCommit={value =>
                            updateLabel(label.id, next => {
                                next.rotation = value;
                            })
                        }
                    />
                    <Button
                        type="button"
                        size="compact-xs"
                        variant="subtle"
                        color="red"
                        disabled={!editable}
                        aria-label={`${t('delete')} · ${t('labelPosition')} ${index + 1}`}
                        onClick={() =>
                            updateFeature(next => {
                                next.labels = featureLabels(next).filter(item => item.id !== label.id);
                            })
                        }
                        leftSection={<FiTrash2 aria-hidden="true" />}
                    >
                        {t('delete')} · {t('labelPosition')} {index + 1}
                    </Button>
                </div>
            ))}
        </div>
    );
}
