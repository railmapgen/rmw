import canvasSize from 'canvas-size';

export interface ExportCanvasSize {
    width: number;
    height: number;
}

interface CanvasSizeTestResult {
    success: boolean;
}

type AsyncCanvasSizeTest = (options: {
    width: number;
    height: number;
    usePromise: true;
    useWorker: true;
}) => boolean | Promise<CanvasSizeTestResult>;

/**
 * Converts an SVG size and export scale percentage into integer pixel dimensions
 * assigned to the browser canvas. Rounding up matches the capability probe.
 */
export const getExportCanvasSize = (width: number, height: number, scale: number): ExportCanvasSize => ({
    width: Math.ceil((width * scale) / 100),
    height: Math.ceil((height * scale) / 100),
});

/**
 * Probes exact export dimensions in a Web Worker so large probes do not block
 * the editor UI thread.
 */
export const testExportCanvasSize = async (size: ExportCanvasSize): Promise<boolean> => {
    if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) {
        return false;
    }
    try {
        const result = await (canvasSize.test as unknown as AsyncCanvasSizeTest)({
            ...size,
            usePromise: true,
            useWorker: true,
        });
        return typeof result === 'boolean' ? result : result.success;
    } catch {
        return false;
    }
};
