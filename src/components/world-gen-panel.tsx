import { useEffect, useMemo, useRef, useState } from 'react';
import { ActionIcon, Button, Checkbox, Group, Loader, Modal, SegmentedControl, Text, TextInput } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { FiGrid, FiRefreshCw } from 'react-icons/fi';
import { MdAutoAwesome } from 'react-icons/md';
import { resolveLanguage } from '../i18n/languages';
import { formatDimensionsKm } from '../core/map-scale';
import { TileRenderer } from '../render/tile-renderer';
import {
    BLOCK_ORIGIN_TILE,
    BLOCK_SIZE,
    TILE_SIZE,
    ownedBlocks,
    tileKey,
    type Point,
    type Project,
    type Tile,
} from '../core/model';
import {
    DEFAULT_WORLD_GEN_CORE_SIZE,
    DEFAULT_WORLD_GEN_DENSITY,
    WORLD_GEN_CORE_SIZES,
    WORLD_GEN_DENSITIES,
    WORLD_GEN_STYLES,
    type NamePool,
    type WorldGenCoreSize,
    type WorldGenDensity,
    type WorldGenSettings,
    type WorldGenStyle,
} from '../core/world-gen/types';
import { detectBlankBlocks } from '../core/world-gen/client-utils';
import { loadNamePool } from '../core/world-gen/names';
import { randomSeedString } from '../core/world-gen/prng';
import type { ToastOptions } from './app-dialogs';
import { db } from '../use-editor';
import { generateBlocksFeaturesInWorker, isAbortError } from '../world-gen-client';

interface Props {
    project: Project;
    onCommit: (change: (draft: Project) => void) => void;
    onClose: () => void;
    onOpenExpand?: () => void;
    onNotify?: (message: string, options?: ToastOptions) => void;
}

const settingsKey = (projectId: string) => `worldGen.${projectId}`;
const blockKey = (block: Tile) => `${block.x},${block.y}`;

function scheduleAfterPaint(fn: () => void): () => void {
    let cancelled = false;
    let rafId: number | undefined;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
        if (!cancelled) fn();
    };
    if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
            timerId = setTimeout(run, 0);
        });
    } else {
        timerId = setTimeout(run, 0);
    }
    return () => {
        cancelled = true;
        if (rafId !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
        if (timerId !== undefined) clearTimeout(timerId);
    };
}

function previewGrid(blocks: readonly Tile[]) {
    const minX = Math.min(...blocks.map(b => b.x));
    const maxX = Math.max(...blocks.map(b => b.x));
    const minY = Math.min(...blocks.map(b => b.y));
    const maxY = Math.max(...blocks.map(b => b.y));
    const columns = maxX - minX + 1;
    const rows = maxY - minY + 1;
    const cell = Math.max(28, Math.min(116, 460 / columns, 340 / rows));
    return { minX, maxX, minY, maxY, columns, rows, cell, width: columns * cell, height: rows * cell };
}

export function WorldGenPanel({ project, onCommit, onClose, onOpenExpand, onNotify }: Props) {
    const { t, i18n } = useTranslation();
    const activeLanguage = resolveLanguage(i18n.resolvedLanguage ?? i18n.language);

    const blocks = useMemo(() => ownedBlocks(project.tiles), [project.tiles]);
    const blockKeys = useMemo(() => new Set(blocks.map(tileKey)), [blocks]);
    const dimensions = useMemo(() => formatDimensionsKm(blocks), [blocks]);
    const blankBlocks = useMemo(() => detectBlankBlocks(project), [project]);
    const blankKeys = useMemo(() => new Set(blankBlocks.map(tileKey)), [blankBlocks]);

    const [seed, setSeed] = useState<string>(() => randomSeedString());
    const [style, setStyle] = useState<WorldGenStyle>('plain');
    const [populationDensity, setPopulationDensity] = useState<WorldGenDensity>(DEFAULT_WORLD_GEN_DENSITY);
    const [coreSize, setCoreSize] = useState<WorldGenCoreSize>(DEFAULT_WORLD_GEN_CORE_SIZE);
    const [cityCenter, setCityCenter] = useState<Point | undefined>(undefined);
    const [blockStyles, setBlockStyles] = useState<Record<string, WorldGenStyle>>({});
    const [includeRoads, setIncludeRoads] = useState(true);
    const [includeBuildings, setIncludeBuildings] = useState(false);
    const [namePool, setNamePool] = useState<NamePool | null>(null);
    const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => {
        if (blankBlocks.length > 0 && blankBlocks.length < blocks.length) {
            return new Set(blankBlocks.map(tileKey));
        }
        return new Set(blocks.map(tileKey));
    });
    const [generating, setGenerating] = useState(false);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [previewLoading, setPreviewLoading] = useState(false);

    const canvas = useRef<HTMLCanvasElement | null>(null);
    const renderer = useRef<TileRenderer | null>(null);
    const mountedRef = useRef(true);
    const abortRef = useRef<AbortController | null>(null);
    const savedStyleRef = useRef<WorldGenStyle | null>(null);
    const notifyRef = useRef(onNotify);
    notifyRef.current = onNotify;
    const tRef = useRef(t);
    tRef.current = t;
    const initialBlocksRef = useRef({ blocks, blankKeys });
    initialBlocksRef.current = { blocks, blankKeys };
    const grid = useMemo(() => previewGrid(blocks), [blocks]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            abortRef.current?.abort();
            abortRef.current = null;
        };
    }, []);

    // Load persisted generator settings for this project (if any).
    useEffect(() => {
        let active = true;
        void db
            .getSetting<Partial<WorldGenSettings>>(settingsKey(project.projectId))
            .then(saved => {
                if (!active || !saved) return;
                if (typeof saved.seed === 'string' && saved.seed.trim()) setSeed(saved.seed);
                if (saved.style && WORLD_GEN_STYLES.includes(saved.style)) {
                    setStyle(saved.style);
                    savedStyleRef.current = saved.style;
                }
                if (saved.populationDensity && WORLD_GEN_DENSITIES.includes(saved.populationDensity)) {
                    setPopulationDensity(saved.populationDensity);
                }
                if (saved.coreSize && WORLD_GEN_CORE_SIZES.includes(saved.coreSize)) {
                    setCoreSize(saved.coreSize);
                }
                if (
                    saved.cityCenter &&
                    typeof saved.cityCenter.x === 'number' &&
                    Number.isFinite(saved.cityCenter.x) &&
                    typeof saved.cityCenter.y === 'number' &&
                    Number.isFinite(saved.cityCenter.y)
                ) {
                    setCityCenter(saved.cityCenter);
                }
                if (typeof saved.includeRoads === 'boolean') setIncludeRoads(saved.includeRoads);
                if (typeof saved.includeBuildings === 'boolean') setIncludeBuildings(saved.includeBuildings);
                const validStyles: Record<string, WorldGenStyle> = {};
                if (saved.blockStyles && typeof saved.blockStyles === 'object') {
                    for (const [key, val] of Object.entries(saved.blockStyles)) {
                        if (WORLD_GEN_STYLES.includes(val)) validStyles[key.replace('/', ',')] = val;
                    }
                }
                if (Object.keys(validStyles).length === 0 && saved.style && WORLD_GEN_STYLES.includes(saved.style)) {
                    const { blocks: initBlocks, blankKeys: initBlankKeys } = initialBlocksRef.current;
                    for (const b of initBlocks) {
                        if (!initBlankKeys.has(tileKey(b))) validStyles[blockKey(b)] = saved.style;
                    }
                }
                if (Object.keys(validStyles).length > 0) setBlockStyles(validStyles);
            })
            .catch(() => undefined);
        return () => {
            active = false;
        };
    }, [project.projectId]);

    // Keep selected set synchronized with currently owned blocks; when new blank
    // blocks appear on an already-populated world, default to selecting them.
    useEffect(() => {
        setSelectedKeys(prev => {
            const valid = [...prev].filter(k => blockKeys.has(k));
            if (valid.length > 0) return new Set(valid);
            if (blankBlocks.length > 0 && blankBlocks.length < blocks.length) {
                return new Set(blankBlocks.map(tileKey));
            }
            return new Set(blocks.map(tileKey));
        });
    }, [blockKeys, blankBlocks, blocks]);

    // Lazy-load the localized name pool for the current UI language.
    useEffect(() => {
        let active = true;
        setNamePool(null);
        void loadNamePool(activeLanguage)
            .then(pool => {
                if (active) setNamePool(pool);
            })
            .catch(error => {
                console.error('Unable to load world-gen name pool', error);
                if (active)
                    notifyRef.current?.(tRef.current('worldGen.namePoolError'), {
                        title: tRef.current('error'),
                        status: 'error',
                    });
            });
        return () => {
            active = false;
        };
    }, [activeLanguage]);

    useEffect(() => {
        return () => {
            renderer.current?.dispose();
            renderer.current = null;
        };
    }, []);

    useEffect(() => {
        if (!project.features.length) {
            const context = canvas.current?.getContext('2d');
            if (context && canvas.current) context.clearRect(0, 0, canvas.current.width, canvas.current.height);
            setPreviewLoading(false);
            return;
        }
        let cancelled = false;
        setPreviewLoading(true);
        const cancelSchedule = scheduleAfterPaint(() => {
            if (cancelled || !canvas.current) return;
            const instance = renderer.current ?? new TileRenderer(32 * 1024 * 1024);
            renderer.current = instance;
            const view = {
                x: BLOCK_ORIGIN_TILE.x * TILE_SIZE + ((grid.minX + grid.maxX + 1) * BLOCK_SIZE) / 2,
                y: BLOCK_ORIGIN_TILE.y * TILE_SIZE + ((grid.minY + grid.maxY + 1) * BLOCK_SIZE) / 2,
                scale: grid.cell / BLOCK_SIZE,
            };
            void instance
                .draw(canvas.current, project, view, grid.width, grid.height)
                .catch(error => {
                    if (!cancelled) console.error('Unable to render world-gen preview', error);
                })
                .finally(() => {
                    if (!cancelled) setPreviewLoading(false);
                });
        });
        return () => {
            cancelled = true;
            cancelSchedule();
        };
    }, [project, grid]);

    const selectedBlocks = useMemo(() => blocks.filter(b => selectedKeys.has(tileKey(b))), [blocks, selectedKeys]);
    const hasPopulatedSelection = selectedBlocks.some(b => !blankKeys.has(tileKey(b)));
    const isContinuation = selectedBlocks.length > 0 && !hasPopulatedSelection && blankBlocks.length < blocks.length;

    const toggleBlock = (block: Tile) => {
        const key = tileKey(block);
        setSelectedKeys(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const runGenerate = async () => {
        if (!selectedBlocks.length || !namePool || generating) return;

        const cleanSeed = seed.trim() || randomSeedString();
        setSeed(cleanSeed);
        // Reuse the persisted metropolitan center when continuing on expanded blank
        // plots; let the worker recompute centered on all owned blocks when regenerating.
        const isFullGeneration =
            selectedBlocks.length === blocks.length && (hasPopulatedSelection || blankBlocks.length === blocks.length);
        const inputCityCenter = !isFullGeneration && cityCenter ? cityCenter : undefined;
        const selectedBlockKeys = new Set(selectedBlocks.map(blockKey));
        const neighborBlockStyles: Record<string, WorldGenStyle> = {};
        for (const [key, s] of Object.entries(blockStyles)) {
            const normKey = key.replace('/', ',');
            if (!selectedBlockKeys.has(normKey)) neighborBlockStyles[normKey] = s;
        }
        if (savedStyleRef.current) {
            for (const b of blocks) {
                const bk = blockKey(b);
                if (!selectedBlockKeys.has(bk) && !blankKeys.has(tileKey(b)) && !neighborBlockStyles[bk]) {
                    neighborBlockStyles[bk] = savedStyleRef.current;
                }
            }
        }
        const nextBlockStyles: Record<string, WorldGenStyle> = { ...neighborBlockStyles };
        for (const b of selectedBlocks) nextBlockStyles[blockKey(b)] = style;

        const targetsToReplace = hasPopulatedSelection ? selectedBlocks.filter(b => !blankKeys.has(tileKey(b))) : [];

        const controller = new AbortController();
        abortRef.current = controller;
        setGenerating(true);
        try {
            const {
                features: generated,
                keptFeatures,
                cityCenter: resolvedCenter,
            } = await generateBlocksFeaturesInWorker(
                {
                    seed: cleanSeed,
                    style,
                    populationDensity,
                    coreSize,
                    cityCenter: inputCityCenter,
                    includeRoads,
                    includeBuildings,
                    blocks: selectedBlocks,
                    ownedBlocks: blocks,
                    blockStyles: neighborBlockStyles,
                    existingFeatures: project.features,
                    targetsToReplace,
                    layers: project.layers,
                    namePool,
                },
                controller.signal
            );
            if (controller.signal.aborted || !mountedRef.current) return;
            if (resolvedCenter) setCityCenter(resolvedCenter);
            savedStyleRef.current = style;
            setBlockStyles(nextBlockStyles);

            const settings: WorldGenSettings = {
                seed: cleanSeed,
                style,
                populationDensity,
                coreSize,
                includeRoads,
                includeBuildings,
                ...(resolvedCenter ? { cityCenter: resolvedCenter } : {}),
                blockStyles: nextBlockStyles,
            };
            void db.setSetting(settingsKey(project.projectId), settings).catch(() => undefined);

            onCommit(draft => {
                if (hasPopulatedSelection && keptFeatures) {
                    draft.features = [...keptFeatures, ...generated];
                } else {
                    draft.features.push(...generated);
                }
            });
            onClose();
        } catch (error) {
            if (!isAbortError(error)) {
                console.error('Unable to generate world features', error);
            }
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            if (mountedRef.current) setGenerating(false);
        }
    };

    const handleGenerate = () => {
        if (!selectedBlocks.length || !namePool || generating) return;
        if (hasPopulatedSelection) {
            setConfirmOpen(true);
            return;
        }
        void runGenerate();
    };

    const actionLabel = hasPopulatedSelection
        ? t('worldGen.regenerate')
        : isContinuation
          ? t('worldGen.continueGenerate')
          : t('worldGen.generate');

    return (
        <div className="world-gen-panel">
            <p className="dialog-intro">{t('worldGen.intro')}</p>
            <div className="world-gen-layout">
                <div className="world-gen-preview">
                    <div className="world-gen-selection-bar">
                        <Button
                            variant="default"
                            size="xs"
                            disabled={!blankBlocks.length}
                            onClick={() => setSelectedKeys(new Set(blankBlocks.map(tileKey)))}
                        >
                            {t('worldGen.selectBlank', { count: blankBlocks.length })}
                        </Button>
                        <Button
                            variant="default"
                            size="xs"
                            onClick={() => setSelectedKeys(new Set(blocks.map(tileKey)))}
                        >
                            {t('worldGen.selectAll', { count: blocks.length })}
                        </Button>
                        {onOpenExpand && (
                            <Button
                                variant="subtle"
                                size="xs"
                                leftSection={<FiGrid size={13} />}
                                onClick={onOpenExpand}
                            >
                                {t('worldGen.openExpand')}
                            </Button>
                        )}
                    </div>
                    <div className="world-gen-preview-frame">
                        {previewLoading && (
                            <div className="world-gen-preview-loading" role="status" aria-live="polite">
                                <Loader size={12} />
                                <span>{t('worldGen.loadingPreview')}</span>
                            </div>
                        )}
                        <div className="world-gen-scroll">
                            <div className="world-gen-grid" style={{ width: grid.width, height: grid.height }}>
                                {blocks.map(block => {
                                    const dx = block.x - grid.minX;
                                    const dy = block.y - grid.minY;
                                    return (
                                        <div
                                            key={`bg-${tileKey(block)}`}
                                            aria-hidden
                                            style={{
                                                position: 'absolute',
                                                left: dx * grid.cell,
                                                top: dy * grid.cell,
                                                width: grid.cell,
                                                height: grid.cell,
                                                background: '#f8f6f0',
                                                pointerEvents: 'none',
                                            }}
                                        />
                                    );
                                })}
                                <canvas
                                    ref={canvas}
                                    aria-label={t('preview')}
                                    style={{
                                        position: 'absolute',
                                        inset: 0,
                                        width: grid.width,
                                        height: grid.height,
                                        pointerEvents: 'none',
                                        zIndex: 1,
                                    }}
                                />
                                {blocks.map(block => {
                                    const key = tileKey(block);
                                    const isBlank = blankKeys.has(key);
                                    const isSelected = selectedKeys.has(key);
                                    const dx = block.x - grid.minX;
                                    const dy = block.y - grid.minY;
                                    const badge = t(isBlank ? 'worldGen.blankBadge' : 'worldGen.populatedBadge');
                                    return (
                                        <button
                                            key={key}
                                            type="button"
                                            aria-pressed={isSelected}
                                            aria-label={`${t('tile')} ${block.x}, ${block.y} · ${badge}`}
                                            className={`world-gen-cell ${isBlank ? 'is-blank' : 'is-populated'} ${isSelected ? 'is-selected' : ''}`}
                                            style={{
                                                left: dx * grid.cell,
                                                top: dy * grid.cell,
                                                width: grid.cell,
                                                height: grid.cell,
                                            }}
                                            onClick={() => toggleBlock(block)}
                                        >
                                            <span className="world-gen-badge">{badge}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                    <Text size="xs" c="dimmed">
                        {selectedBlocks.length > 0
                            ? t('worldGen.selectedSummary', { count: selectedBlocks.length, total: blocks.length })
                            : t('worldGen.noSelection')}
                        {dimensions ? ` · ${dimensions}` : ''}
                    </Text>
                </div>

                <div className="world-gen-controls">
                    <div className="world-gen-field">
                        <Text size="sm" fw={500}>
                            {t('worldGen.style')}
                        </Text>
                        <SegmentedControl
                            fullWidth
                            size="xs"
                            value={style}
                            onChange={val => setStyle(val as WorldGenStyle)}
                            data={WORLD_GEN_STYLES.map(s => ({
                                value: s,
                                label: t(`worldGen.styles.${s}`),
                            }))}
                        />
                    </div>

                    <div className="world-gen-field">
                        <Text size="sm" fw={500}>
                            {t('populationDensity')}
                        </Text>
                        <SegmentedControl
                            fullWidth
                            size="xs"
                            value={populationDensity}
                            onChange={val => setPopulationDensity(val as WorldGenDensity)}
                            data={[
                                { value: 'low', label: t('densityLow') },
                                { value: 'medium', label: t('densityMedium') },
                                { value: 'high', label: t('densityHigh') },
                                { value: 'extreme', label: t('worldGen.densityExtreme') },
                            ]}
                        />
                    </div>

                    <div className="world-gen-field">
                        <Text size="sm" fw={500}>
                            {t('worldGen.coreSize')}
                        </Text>
                        <SegmentedControl
                            fullWidth
                            size="xs"
                            value={coreSize}
                            onChange={val => setCoreSize(val as WorldGenCoreSize)}
                            data={WORLD_GEN_CORE_SIZES.map(s => ({
                                value: s,
                                label: t(`worldGen.coreSizes.${s}`),
                            }))}
                        />
                    </div>

                    <div className="world-gen-field">
                        <TextInput
                            label={t('worldGen.seed')}
                            value={seed}
                            onChange={e => setSeed(e.currentTarget.value)}
                            rightSection={
                                <ActionIcon
                                    variant="subtle"
                                    color="gray"
                                    size="sm"
                                    aria-label={t('worldGen.randomizeSeed')}
                                    title={t('worldGen.randomizeSeed')}
                                    onClick={() => setSeed(randomSeedString())}
                                >
                                    <FiRefreshCw size={14} />
                                </ActionIcon>
                            }
                        />
                    </div>

                    <div className="world-gen-field">
                        <Text size="sm" fw={500}>
                            {t('worldGen.options')}
                        </Text>
                        <Checkbox
                            label={t('worldGen.includeRoads')}
                            checked={includeRoads}
                            onChange={e => setIncludeRoads(e.currentTarget.checked)}
                        />
                        <Checkbox
                            label={t('worldGen.includeBuildings')}
                            checked={includeBuildings}
                            onChange={e => setIncludeBuildings(e.currentTarget.checked)}
                        />
                    </div>
                </div>
            </div>

            <div className="world-gen-footer">
                <Button
                    variant="default"
                    onClick={() => {
                        abortRef.current?.abort();
                        onClose();
                    }}
                >
                    {t('close')}
                </Button>
                <Button
                    variant="filled"
                    leftSection={<MdAutoAwesome size={16} />}
                    loading={generating}
                    disabled={!selectedBlocks.length || !namePool}
                    onClick={handleGenerate}
                >
                    {actionLabel}
                </Button>
            </div>

            <Modal
                opened={confirmOpen}
                onClose={() => setConfirmOpen(false)}
                title={t('worldGen.regenerate')}
                size="sm"
                centered
            >
                <Text size="sm">{t('worldGen.regenerateConfirm')}</Text>
                <Group justify="flex-end" gap="xs" mt="lg">
                    <Button variant="default" onClick={() => setConfirmOpen(false)}>
                        {t('cancel')}
                    </Button>
                    <Button
                        variant="filled"
                        color="red"
                        onClick={() => {
                            setConfirmOpen(false);
                            void runGenerate();
                        }}
                    >
                        {t('confirm')}
                    </Button>
                </Group>
            </Modal>
        </div>
    );
}
