import type { ButtonHTMLAttributes } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BLOCK_ORIGIN_TILE,
    BLOCK_SIZE,
    TILE_SIZE,
    ORIGIN_TILE,
    blockTiles,
    createProject,
    tileKey,
    type Project,
} from '../core/model';
import { formatDimensionsKm } from '../core/map-scale';
import { LandPanel } from './land-panel';

const { draw } = vi.hoisted(() => ({ draw: vi.fn(() => Promise.resolve()) }));
vi.mock('../render/tile-renderer', () => ({
    TileRenderer: class {
        draw = draw;
        dispose() {}
    },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@mantine/core', () => ({
    Button: ({ children, onClick }: ButtonHTMLAttributes<HTMLButtonElement>) => (
        <button onClick={onClick}>{children}</button>
    ),
}));

beforeEach(() => {
    class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, options: PointerEventInit = {}) {
            super(type, options);
            this.pointerId = options.pointerId ?? 1;
        }
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: vi.fn() });
    draw.mockClear();
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

function setup(project = createProject()) {
    const onCommit = vi.fn((change: (draft: Project) => void) => change(project));
    const onClose = vi.fn();
    const result = render(<LandPanel project={project} onCommit={onCommit} onClose={onClose} />);
    const grid = result.container.querySelector('.land-grid')!;
    return { ...result, project, onCommit, onClose, grid };
}

describe('world expansion in map blocks', () => {
    it('shows one initial block and renders its nine tiles in one preview cell', () => {
        const panel = setup();
        expect(panel.getByText('1 tiles')).toBeInTheDocument();
        expect(panel.container.querySelector('.land-footer')).toHaveTextContent(formatDimensionsKm([{ x: 0, y: 0 }]));
        expect(panel.container.querySelectorAll('.land-cell.owned')).toHaveLength(1);
        expect(panel.container.querySelectorAll('.land-cell.available')).toHaveLength(4);
        expect(panel.container.querySelector('.land-footer')).not.toHaveTextContent('256');
        expect(draw).toHaveBeenCalledWith(
            expect.any(HTMLCanvasElement),
            panel.project,
            {
                x: BLOCK_ORIGIN_TILE.x * TILE_SIZE + BLOCK_SIZE / 2,
                y: BLOCK_ORIGIN_TILE.y * TILE_SIZE + BLOCK_SIZE / 2,
                scale: 108 / BLOCK_SIZE,
            },
            324,
            324
        );
    });

    it('adds all nine tiles of an adjacent block in one commit', () => {
        const panel = setup();
        fireEvent.pointerDown(panel.getByRole('button', { name: 'addLand 1, 0' }), {
            clientX: 270,
            clientY: 162,
            button: 0,
        });
        fireEvent.pointerUp(panel.grid);
        expect(panel.onCommit).toHaveBeenCalledOnce();
        expect(panel.project.tiles).toHaveLength(18);
        expect(panel.project.tiles.slice(9)).toEqual(blockTiles({ x: 1, y: 0 }));
        expect(new Set(panel.project.tiles.map(tileKey)).size).toBe(18);
    });

    it('supports keyboard expansion and finishes without changing the world', () => {
        const panel = setup();
        fireEvent.keyDown(panel.getByRole('button', { name: 'addLand 0, -1' }), { key: 'Enter' });
        expect(panel.project.tiles.slice(9)).toEqual(blockTiles({ x: 0, y: -1 }));
        fireEvent.click(panel.getByRole('button', { name: 'finish' }));
        expect(panel.onClose).toHaveBeenCalledOnce();
        expect(panel.onCommit).toHaveBeenCalledOnce();
    });

    it('keeps the latest rectangular selection even before React rerenders', () => {
        const panel = setup();
        act(() => {
            fireEvent.pointerDown(panel.grid, { clientX: 270, clientY: 162, button: 0 });
            fireEvent.pointerMove(panel.grid, { clientX: 270, clientY: 270 });
            fireEvent.pointerUp(panel.grid);
        });
        expect(panel.onCommit).toHaveBeenCalledOnce();
        expect(panel.project.tiles).toHaveLength(27);
        expect(panel.project.tiles.slice(9)).toEqual([...blockTiles({ x: 1, y: 0 }), ...blockTiles({ x: 1, y: 1 })]);
    });

    it('does not start from diagonal or owned cells, and cancels a pending selection', () => {
        const panel = setup();
        for (const p of [
            { clientX: 270, clientY: 270 },
            { clientX: 162, clientY: 162 },
        ]) {
            fireEvent.pointerDown(panel.grid, { ...p, button: 0 });
            fireEvent.pointerUp(panel.grid);
        }
        fireEvent.pointerDown(panel.grid, { clientX: 270, clientY: 162, button: 0 });
        fireEvent.pointerCancel(panel.grid);
        fireEvent.pointerUp(panel.grid);
        expect(panel.onCommit).not.toHaveBeenCalled();
        expect(panel.project.tiles).toHaveLength(9);
    });

    it('preserves partial legacy coverage until selected and fills only missing tiles', () => {
        const project = createProject();
        project.tiles = [{ ...ORIGIN_TILE }];
        const panel = setup(project);
        expect(project.tiles).toHaveLength(1);
        expect(panel.getByText('1 tiles')).toBeInTheDocument();
        fireEvent.keyDown(panel.getByRole('button', { name: 'addLand 0, 0' }), { key: ' ' });
        expect(panel.onCommit).toHaveBeenCalledOnce();
        expect(project.tiles).toHaveLength(9);
        expect(new Set(project.tiles.map(tileKey)).size).toBe(9);
        expect(new Set(project.tiles.map(tileKey))).toEqual(new Set(blockTiles({ x: 0, y: 0 }).map(tileKey)));
    });

    it('never offers a block extending beyond the z13 world boundary', () => {
        const project = createProject();
        project.tiles = blockTiles({ x: -2286, y: -1115 });
        const panel = setup(project);
        const west = panel.getByRole('button', { name: 'tile -2287, -1115' });
        expect(west).toHaveAttribute('aria-disabled', 'true');
        fireEvent.keyDown(west, { key: 'Enter' });
        expect(panel.onCommit).not.toHaveBeenCalled();
    });
});
