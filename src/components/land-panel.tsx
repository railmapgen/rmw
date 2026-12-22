import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@mantine/core';
import { TileRenderer } from '../render/tile-renderer';
import {
    BLOCK_ORIGIN_TILE,
    BLOCK_SIZE,
    BLOCK_TILE_SIDE,
    TILE_SIZE,
    ownedBlocks,
    tileKey,
    type Project,
    type Tile,
} from '../core/model';
import { isAvailableBlock, landGrid, missingTilesBetweenBlocks } from '../core/land-panel';
import { formatDimensionsKm } from '../core/map-scale';
interface Props {
    project: Project;
    onCommit: (change: (draft: Project) => void) => void;
    onClose: () => void;
    onOpenGenerator?: () => void;
}
export function LandPanel({ project, onCommit, onClose, onOpenGenerator }: Props) {
    const { t } = useTranslation();
    const [end, setEnd] = useState<Tile | null>(null);
    const start = useRef<Tile | null>(null),
        endpoint = useRef<Tile | null>(null);
    const canvas = useRef<HTMLCanvasElement | null>(null),
        renderer = useRef<TileRenderer | null>(null);
    const keys = useMemo(() => new Set(project.tiles.map(tileKey)), [project.tiles]);
    const blocks = useMemo(() => ownedBlocks(project.tiles), [project.tiles]);
    const blockKeys = useMemo(() => new Set(blocks.map(tileKey)), [blocks]);
    const dimensions = useMemo(() => formatDimensionsKm(blocks), [blocks]);
    const { minX, maxX, minY, maxY, cell, columns, rows, width, height } = landGrid(blocks);
    useEffect(() => {
        const instance = new TileRenderer(32 * 1024 * 1024);
        renderer.current = instance;
        return () => {
            instance.dispose();
            renderer.current = null;
        };
    }, []);
    useEffect(() => {
        if (!canvas.current || !renderer.current) return;
        const view = {
            x: BLOCK_ORIGIN_TILE.x * TILE_SIZE + ((minX + maxX + 1) * BLOCK_SIZE) / 2,
            y: BLOCK_ORIGIN_TILE.y * TILE_SIZE + ((minY + maxY + 1) * BLOCK_SIZE) / 2,
            scale: cell / BLOCK_SIZE,
        };
        void renderer.current
            .draw(canvas.current, project, view, width, height)
            .catch(error => console.error('Unable to render land preview', error));
    }, [project, minX, maxX, minY, maxY, cell, width, height]);
    const coordinate = (clientX: number, clientY: number, element: HTMLElement) => {
        const box = element.getBoundingClientRect();
        return {
            x: Math.max(minX, Math.min(maxX, minX + Math.floor((clientX - box.left) / cell))),
            y: Math.max(minY, Math.min(maxY, minY + Math.floor((clientY - box.top) / cell))),
        };
    };
    const reset = () => {
        start.current = null;
        endpoint.current = null;
        setEnd(null);
    };
    function addBlocks(a: Tile, b: Tile) {
        const additions = missingTilesBetweenBlocks(a, b, keys);
        if (additions.length)
            onCommit(d => {
                const existing = new Set(d.tiles.map(tileKey));
                d.tiles.push(...additions.filter(tile => !existing.has(tileKey(tile))));
            });
    }
    function complete() {
        if (start.current && endpoint.current) addBlocks(start.current, endpoint.current);
        reset();
    }
    return (
        <div className="land-panel">
            <p className="dialog-intro">{t('landHint')}</p>
            <div className="land-scroll">
                <div
                    className="land-grid"
                    style={{ width, height }}
                    onPointerDown={e => {
                        const p = coordinate(e.clientX, e.clientY, e.currentTarget);
                        if (e.button === 0 && isAvailableBlock(p, blockKeys, keys)) {
                            start.current = p;
                            endpoint.current = p;
                            setEnd(p);
                            e.currentTarget.setPointerCapture(e.pointerId);
                        }
                    }}
                    onPointerMove={e => {
                        if (start.current) {
                            const p = coordinate(e.clientX, e.clientY, e.currentTarget);
                            endpoint.current = p;
                            setEnd(p);
                        }
                    }}
                    onPointerUp={complete}
                    onPointerCancel={reset}
                    onLostPointerCapture={reset}
                >
                    {project.tiles.map(tile => (
                        <div
                            key={`background-${tileKey(tile)}`}
                            aria-hidden
                            style={{
                                position: 'absolute',
                                left: ((tile.x - BLOCK_ORIGIN_TILE.x) / BLOCK_TILE_SIDE - minX) * cell,
                                top: ((tile.y - BLOCK_ORIGIN_TILE.y) / BLOCK_TILE_SIDE - minY) * cell,
                                width: cell / BLOCK_TILE_SIDE,
                                height: cell / BLOCK_TILE_SIDE,
                                background: '#f8f6f0',
                                pointerEvents: 'none',
                            }}
                        />
                    ))}
                    <canvas
                        ref={canvas}
                        aria-label={t('preview')}
                        style={{ position: 'absolute', inset: 0, width, height, pointerEvents: 'none', zIndex: 1 }}
                    />
                    {Array.from({ length: rows }, (_, dy) =>
                        Array.from({ length: columns }, (_, dx) => {
                            const tile = { x: minX + dx, y: minY + dy },
                                owned = blockKeys.has(tileKey(tile)),
                                canAdd = isAvailableBlock(tile, blockKeys, keys),
                                a = start.current;
                            const selected =
                                a &&
                                end &&
                                tile.x >= Math.min(a.x, end.x) &&
                                tile.x <= Math.max(a.x, end.x) &&
                                tile.y >= Math.min(a.y, end.y) &&
                                tile.y <= Math.max(a.y, end.y);
                            return (
                                <div
                                    key={tileKey(tile)}
                                    role="button"
                                    tabIndex={canAdd ? 0 : -1}
                                    aria-disabled={!canAdd}
                                    aria-label={`${t(canAdd ? 'addLand' : 'tile')} ${tile.x}, ${tile.y}`}
                                    className={`land-cell ${owned ? 'owned' : ''} ${canAdd ? 'available' : ''} ${selected ? 'chosen' : ''}`}
                                    onKeyDown={e => {
                                        if (canAdd && (e.key === 'Enter' || e.key === ' ')) {
                                            e.preventDefault();
                                            addBlocks(tile, tile);
                                        }
                                    }}
                                    style={{
                                        left: dx * cell,
                                        top: dy * cell,
                                        width: cell,
                                        height: cell,
                                        zIndex: 2,
                                        background: 'transparent',
                                        ...(owned ? { border: '1px solid #cad6c4' } : {}),
                                    }}
                                >
                                    {canAdd ? <span>+</span> : null}
                                </div>
                            );
                        })
                    )}
                </div>
            </div>
            <div className="land-footer">
                <div className="land-footer-meta">
                    <span>
                        {blocks.length} {t('tiles')}
                    </span>
                    {dimensions && <span>· {dimensions}</span>}
                </div>
                <div className="land-footer-actions">
                    {onOpenGenerator && (
                        <Button variant="subtle" onClick={onOpenGenerator}>
                            {t('worldGen.openPanel')}
                        </Button>
                    )}
                    <Button variant="default" onClick={onClose}>
                        {t('finish')}
                    </Button>
                </div>
            </div>
        </div>
    );
}
