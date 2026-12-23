import rmgRuntime from '@railmapgen/rmg-runtime';
import { projectExportName } from '../core/app-root';
import type { Project } from '../core/model';
import { download } from '../package-client';
import { buildExportSvg, type SvgExportVersion } from '../render/export-image';
import { getExportCanvasSize } from './export-canvas';

export class ImageTooBigError extends Error {
    readonly name = 'ImageTooBigError';

    constructor() {
        super('The image is too big for your browser to generate.');
    }
}

export function isSafari(): boolean {
    if (typeof navigator === 'undefined') return false;
    return /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
}

export function getTauriDownloadUrl(): string {
    const baseUrl = 'https://ghfast.top/https://github.com/railmapgen/railmapgen.github.io/releases/download';
    const d = new Date();
    const tag = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}01`;
    const ver = `${String(d.getFullYear()).slice(-2)}.${d.getMonth() + 1}.1`;
    const platform = typeof navigator !== 'undefined' ? navigator.platform : '';
    const suffix = platform.includes('Linux')
        ? 'amd64.AppImage'
        : platform.includes('Mac')
          ? 'aarch64.dmg'
          : 'x64-setup.exe';
    return `${baseUrl}/tauri-${tag}/Rail.Map.Toolkit_${ver}_${suffix}`;
}

interface TauriWindow extends Window {
    __TAURI__?: {
        core?: {
            invoke?: (command: string, payload: Record<string, unknown>) => Promise<unknown>;
        };
    };
}

function getTauriInvoke(): ((command: string, payload: Record<string, unknown>) => Promise<unknown>) | undefined {
    const targets: Array<() => Window | null> = [() => window, () => window.top, () => window.parent];
    for (const getTarget of targets) {
        try {
            const invoke = (getTarget() as TauriWindow | null)?.__TAURI__?.core?.invoke;
            if (typeof invoke === 'function') return (command, payload) => invoke(command, payload);
        } catch {
            // Ignore cross-origin frame access and check the next candidate.
        }
    }
    return undefined;
}

export function svgToDataUrl(svgString: string): string {
    const bytes = new TextEncoder().encode(svgString);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return `data:image/svg+xml;base64,${btoa(binary)}`;
}

export interface ExportMapImageParams {
    project: Project;
    format: 'png' | 'svg';
    svgVersion: SvgExportVersion;
    scale: number;
    isTransparent: boolean;
    isSystemFontsOnly: boolean;
    includeWatermark: boolean;
    appName?: string;
    isTauri?: boolean;
}

export async function exportMapImage({
    project,
    format,
    svgVersion,
    scale,
    isTransparent,
    isSystemFontsOnly,
    includeWatermark,
    appName,
    isTauri = rmgRuntime.isTauri(),
}: ExportMapImageParams): Promise<void> {
    const { svgString, bounds } = buildExportSvg(project, {
        svgVersion: format === 'svg' ? svgVersion : 2,
        isTransparent,
        includeWatermark,
        appName,
    });
    const baseName = projectExportName(project.name);

    if (format === 'svg') {
        download(new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' }), `${baseName}.svg`);
        return;
    }

    // Always use Tauri/resvg on desktop as macOS WebView has download saving issues (tauri-apps/tauri#4633).
    if (isTauri) {
        const invoke = getTauriInvoke();
        if (!invoke) throw new Error('Tauri core API is unavailable.');
        await invoke('render_image', {
            svgString,
            scale,
            isTransparent,
            isSystemFontsOnly,
        });
        return;
    }

    const { width: canvasWidth, height: canvasHeight } = getExportCanvasSize(bounds.width, bounds.height, scale);
    const canvas = document.createElement('canvas');
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable.');

    if (!isTransparent) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    }

    const src = svgToDataUrl(svgString);
    await new Promise<void>((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
            setTimeout(
                () => {
                    try {
                        ctx.drawImage(img, 0, 0, canvasWidth, canvasHeight);
                        canvas.toBlob(blob => {
                            try {
                                if (!blob) {
                                    reject(new ImageTooBigError());
                                    return;
                                }
                                download(blob, `${baseName}.png`);
                                resolve();
                            } catch (error) {
                                reject(error);
                            }
                        }, 'image/png');
                    } catch (error) {
                        reject(error);
                    }
                },
                isSafari() ? 2000 : 0
            );
        };
        img.onerror = () => reject(new Error('Failed to load the generated SVG image.'));
        img.src = src;
    });
}
