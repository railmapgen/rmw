import type { exportPackage } from './package';
import type { Project } from './core/model';
import { PREVIEW_STYLE_CSS, renderFeaturesMarkup } from './render/svg';
import { sortedFeatures } from './core/model';
export async function createThumbnail(project: Project): Promise<Blob | undefined> {
    try {
        await document.fonts.ready;
        const x = Math.min(...project.tiles.map(t => t.x)) * 256,
            y = Math.min(...project.tiles.map(t => t.y)) * 256;
        const w = (Math.max(...project.tiles.map(t => t.x)) + 1) * 256 - x,
            h = (Math.max(...project.tiles.map(t => t.y)) + 1) * 256 - y;
        const features = sortedFeatures(project),
            markup = renderFeaturesMarkup(features, { x, y });
        const clip = project.tiles
            .map(t => `<rect x="${t.x * 256 - x}" y="${t.y * 256 - y}" width="256" height="256"/>`)
            .join('');
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="384" height="216" viewBox="0 0 ${w} ${h}" data-map-layer="true"><style>${PREVIEW_STYLE_CSS}</style><defs><clipPath id="plots">${clip}</clipPath></defs><rect width="${w}" height="${h}" fill="#f8f5ef"/><g class="rmp-map-tile" data-level="zoomed" clip-path="url(#plots)">${markup}</g></svg>`;
        const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        try {
            const image = new Image();
            image.src = url;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = 384;
            canvas.height = 216;
            canvas.getContext('2d')!.drawImage(image, 0, 0, 384, 216);
            return await new Promise(resolve => canvas.toBlob(blob => resolve(blob ?? undefined), 'image/webp', 0.85));
        } finally {
            URL.revokeObjectURL(url);
        }
    } catch {
        return undefined;
    }
}
export async function buildPackage(project: Project) {
    const snapshot = structuredClone(project),
        thumbnail = await createThumbnail(snapshot);
    if (typeof Worker === 'undefined') return (await import('./package')).exportPackage(snapshot, thumbnail);
    return new Promise<Awaited<ReturnType<typeof exportPackage>>>((resolve, reject) => {
        const worker = new Worker(new URL('./workers/package.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = e => {
            worker.terminate();
            if (e.data.error) reject(new Error(e.data.error));
            else resolve(e.data.result);
        };
        worker.onerror = e => {
            worker.terminate();
            reject(new Error(e.message));
        };
        worker.postMessage({ project: snapshot, thumbnail });
    });
}
export function download(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}
