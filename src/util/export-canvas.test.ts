import { describe, expect, it, vi } from 'vitest';
import canvasSize from 'canvas-size';
import { getExportCanvasSize, testExportCanvasSize } from './export-canvas';

vi.mock('canvas-size', () => ({
    default: {
        test: vi.fn(),
    },
}));

describe('export-canvas', () => {
    it('rounds scaled export canvas dimensions up to integers', () => {
        expect(getExportCanvasSize(768, 768, 400)).toEqual({ width: 3072, height: 3072 });
        expect(getExportCanvasSize(101, 51, 25)).toEqual({ width: 26, height: 13 });
    });

    it('rejects non-positive or non-finite sizes without calling canvas-size', async () => {
        vi.mocked(canvasSize.test).mockReset();
        expect(await testExportCanvasSize({ width: 0, height: 100 })).toBe(false);
        expect(await testExportCanvasSize({ width: Number.NaN, height: 100 })).toBe(false);
        expect(canvasSize.test).not.toHaveBeenCalled();
    });

    it('handles canvas-size v2 result objects, booleans, and thrown errors', async () => {
        vi.mocked(canvasSize.test).mockResolvedValueOnce({ success: true } as unknown as boolean);
        expect(await testExportCanvasSize({ width: 2048, height: 2048 })).toBe(true);
        expect(canvasSize.test).toHaveBeenCalledWith({
            width: 2048,
            height: 2048,
            usePromise: true,
            useWorker: true,
        });

        vi.mocked(canvasSize.test).mockResolvedValueOnce({ success: false } as unknown as boolean);
        expect(await testExportCanvasSize({ width: 32768, height: 32768 })).toBe(false);

        vi.mocked(canvasSize.test).mockRejectedValueOnce(new Error('worker unavailable'));
        expect(await testExportCanvasSize({ width: 1024, height: 1024 })).toBe(false);
    });
});
