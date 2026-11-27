import { escapeXml, PREVIEW_STYLE_CSS, renderFeaturesMarkup } from './svg';
import { blockGridPath } from '../core/map-grid';
import { intersectsBounds, type Bounds } from '../core/geometry';
import { featureRenderBounds } from '../core/labels';
import { sortedFeatures, type Project } from '../core/model';

function layerMinimapFrame(project: Project, layerId: string, candidates = project.features) {
    const layer = project.layers.find(item => item.id === layerId);
    if (!layer || project.tiles.length === 0) return undefined;
    const owned: Bounds = {
        minX: Math.min(...project.tiles.map(tile => tile.x)) * 256,
        minY: Math.min(...project.tiles.map(tile => tile.y)) * 256,
        maxX: (Math.max(...project.tiles.map(tile => tile.x)) + 1) * 256,
        maxY: (Math.max(...project.tiles.map(tile => tile.y)) + 1) * 256,
    };
    const features = sortedFeatures({
        ...project,
        layers: [{ ...layer, visible: true }],
        features: candidates.filter(feature => feature.layerId === layerId),
    });
    const bounds = features.map(featureRenderBounds).filter(bounds => intersectsBounds(bounds, owned));
    let frame = owned;
    if (bounds.length) {
        const content = {
            minX: Math.max(owned.minX, Math.min(...bounds.map(bounds => bounds.minX))),
            minY: Math.max(owned.minY, Math.min(...bounds.map(bounds => bounds.minY))),
            maxX: Math.min(owned.maxX, Math.max(...bounds.map(bounds => bounds.maxX))),
            maxY: Math.min(owned.maxY, Math.max(...bounds.map(bounds => bounds.maxY))),
        };
        const pad = Math.max(8, Math.max(content.maxX - content.minX, content.maxY - content.minY) * 0.12);
        frame = {
            minX: content.minX - pad,
            minY: content.minY - pad,
            maxX: content.maxX + pad,
            maxY: content.maxY + pad,
        };
    }
    const width = Math.max(1, frame.maxX - frame.minX),
        height = Math.max(1, frame.maxY - frame.minY);
    const offset = { x: frame.minX, y: frame.minY };
    return { features, offset, width, height };
}

export const LAYER_PREVIEW_WIDTH = 70;
export const LAYER_PREVIEW_HEIGHT = 48;
const coordinate = (value: number) => String(Number(value.toFixed(4)));

/** One small, self-contained preview containing only the requested sublayer. */
export function buildLayerPreviewSvg(project: Project, layerId: string, candidates = project.features): string {
    const frame = layerMinimapFrame(project, layerId, candidates);
    if (!frame) return '';
    const { features, offset, width, height } = frame;
    const plots = project.tiles
        .map(tile => {
            const x = coordinate(tile.x * 256 - offset.x),
                y = coordinate(tile.y * 256 - offset.y);
            return `M${x} ${y}h256v256h-256Z`;
        })
        .join('');
    const markup = renderFeaturesMarkup(features, offset);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${LAYER_PREVIEW_WIDTH}" height="${LAYER_PREVIEW_HEIGHT}" viewBox="0 0 ${coordinate(width)} ${coordinate(height)}" data-layer-id="${escapeXml(layerId)}"><style>${PREVIEW_STYLE_CSS}</style><defs><clipPath id="owned"><path d="${plots}"/></clipPath></defs><rect width="100%" height="100%" fill="#f1f3f0"/><path d="${plots}" fill="#f8f6f0"/><path d="${blockGridPath(project.tiles, offset)}" fill="none" stroke="#cbd5cc" stroke-width="0.7" vector-effect="non-scaling-stroke"/><g clip-path="url(#owned)"><g class="rmp-map-tile" data-level="zoomed">${markup}</g></g></svg>`;
}
