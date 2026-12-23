import rmgRuntime from '@railmapgen/rmg-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProject } from '../core/model';
import { download } from '../package-client';
import { exportMapImage } from './export-image-download';

vi.mock('../package-client', () => ({
    download: vi.fn(),
}));

vi.hoisted(() => {
    const values = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
            removeItem: (key: string) => values.delete(key),
        },
    });
});

describe('exportMapImage', () => {
    afterEach(() => {
        vi.mocked(download).mockReset();
        delete (window.parent as Window & { __TAURI__?: unknown }).__TAURI__;
        vi.restoreAllMocks();
    });

    it('downloads an SVG blob directly when format is svg', async () => {
        const project = createProject('Harbor City');
        await exportMapImage({
            project,
            format: 'svg',
            svgVersion: 2,
            scale: 400,
            isTransparent: false,
            isSystemFontsOnly: false,
            includeWatermark: true,
            isTauri: false,
        });

        expect(download).toHaveBeenCalledWith(expect.any(Blob), 'Harbor City.svg');
    });

    it('invokes Tauri render_image (resvg) with exact payload when running in Tauri desktop', async () => {
        const invoke = vi.fn().mockResolvedValue(undefined);
        (window.parent as Window & { __TAURI__?: { core: { invoke: typeof invoke } } }).__TAURI__ = {
            core: { invoke },
        };

        const project = createProject('Desktop World');
        await exportMapImage({
            project,
            format: 'png',
            svgVersion: 2,
            scale: 1000,
            isTransparent: true,
            isSystemFontsOnly: true,
            includeWatermark: false,
            isTauri: true,
        });

        expect(invoke).toHaveBeenCalledOnce();
        expect(invoke).toHaveBeenCalledWith(
            'render_image',
            expect.objectContaining({
                scale: 1000,
                isTransparent: true,
                isSystemFontsOnly: true,
                svgString: expect.stringContaining('width="768" height="768"'),
            })
        );
        const [{ svgString }] = invoke.mock.calls[0].slice(1) as [{ svgString: string }];
        expect(svgString).not.toContain('id="rmw_watermark"');
        expect(svgString).not.toContain('fill="#f8f6f0"');
        expect(download).not.toHaveBeenCalled();
    });

    it('detects Tauri through rmgRuntime when no override is provided', async () => {
        const isTauriSpy = vi.spyOn(rmgRuntime, 'isTauri').mockReturnValue(true);
        const invoke = vi.fn().mockResolvedValue(undefined);
        const parentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
        Object.defineProperty(window, 'parent', { configurable: true, value: {} });
        (window as Window & { __TAURI__?: { core: { invoke: typeof invoke } } }).__TAURI__ = {
            core: { invoke },
        };

        try {
            await exportMapImage({
                project: createProject('Runtime Desktop'),
                format: 'png',
                svgVersion: 2,
                scale: 1000,
                isTransparent: true,
                isSystemFontsOnly: true,
                includeWatermark: false,
            });
        } finally {
            if (parentDescriptor) Object.defineProperty(window, 'parent', parentDescriptor);
        }

        expect(isTauriSpy).toHaveBeenCalledOnce();
        expect(invoke).toHaveBeenCalledWith('render_image', expect.any(Object));
    });
});
