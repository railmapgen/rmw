import type { Feature, Point, Project, Tile } from '../core/model';
import { sortedFeatures } from '../core/model';
import {
    clipPolygons,
    formatCoordinate as n,
    geometryPath,
    intersectsBounds,
    riverPolygons,
    type Bounds,
} from '../core/geometry';
import { compileMapStyleCss, DEFAULT_MAP_STYLE } from './map-style';
import { featureLabels, featureRenderBounds, labelKindForFeature } from '../core/labels';

export const DEFAULT_STYLE_CSS = compileMapStyleCss(DEFAULT_MAP_STYLE);
/** Self-contained raster previews have no outer map-layer ancestor. Export SVG never contains this CSS. */
export const PREVIEW_STYLE_CSS = DEFAULT_STYLE_CSS.replaceAll('[data-map-layer] .rmp-map-tile', '.rmp-map-tile');
export const escapeXml = (text: string) =>
    text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

export function renderFeatureMarkup(
    feature: Feature,
    offset: Point = { x: 0, y: 0 },
    pass?: 'casing' | 'detail'
): string {
    const g = feature.geometry;
    if (g.type === 'text') {
        const x = n(g.position.x - offset.x),
            y = n(g.position.y - offset.y),
            rotation = g.rotation ? ` transform="rotate(${n(g.rotation)} ${x} ${y})"` : '';
        const lines = g.text.split('\n');
        const body =
            lines.length === 1
                ? escapeXml(g.text)
                : lines
                      .map(
                          (line, i) =>
                              `<tspan x="${x}" dy="${i ? '1.2em' : `${-(lines.length - 1) * 0.6}em`}">${escapeXml(line)}</tspan>`
                      )
                      .join('');
        return `<text class="labels ${feature.kind}" x="${x}" y="${y}"${rotation}>${body}</text>`;
    }
    const geometry =
        feature.kind === 'area-water' && g.type !== 'polygon'
            ? { type: 'polygon' as const, polygons: riverPolygons(feature) }
            : g;
    const d = geometryPath(geometry, offset);
    if (!d) return '';
    if ((feature.kind.startsWith('road-') && feature.kind !== 'road-area') || feature.kind.startsWith('rail-')) {
        const family = feature.kind.startsWith('rail-') ? 'rail' : 'road';
        const path = (p: 'casing' | 'detail') => `<path class="${family} ${feature.kind} ${p}" d="${d}"/>`;
        return pass
            ? feature.kind === 'road-path' && pass === 'casing'
                ? ''
                : path(pass)
            : `${feature.kind === 'road-path' ? '' : path('casing')}${path('detail')}`;
    }
    return `<path class="${feature.kind}" d="${d}"/>`;
}

/** Names use the same semantic, haloed OSM-like styles as independent labels. */
export function renderFeatureLabelsMarkup(feature: Feature, offset: Point = { x: 0, y: 0 }): string {
    if (!feature.name.trim()) return '';
    return featureLabels(feature)
        .map(label =>
            renderFeatureMarkup(
                {
                    ...feature,
                    kind: `label-${labelKindForFeature(feature)}`,
                    geometry: { type: 'text', position: label.position, text: feature.name, rotation: label.rotation },
                },
                offset
            )
        )
        .join('');
}

export function renderFeaturesMarkup(features: Feature[], offset: Point = { x: 0, y: 0 }, clipBounds?: Bounds): string {
    const output: string[] = [];
    for (let i = 0; i < features.length;) {
        const feature = features[i];
        if ((feature.kind.startsWith('road-') && feature.kind !== 'road-area') || feature.kind.startsWith('rail-')) {
            const same: Feature[] = [];
            while (i < features.length && features[i].kind === feature.kind) same.push(features[i++]);
            output.push(
                ...same.map(f => renderFeatureMarkup(f, offset, 'casing')),
                ...same.map(f => renderFeatureMarkup(f, offset, 'detail'))
            );
        } else {
            let rendered = feature;
            // Keep original building boundaries: clipping a stroked polygon would introduce a false seam.
            if (
                clipBounds &&
                feature.geometry.type === 'polygon' &&
                !feature.geometry.curve &&
                feature.kind !== 'building'
            )
                rendered = {
                    ...feature,
                    geometry: { type: 'polygon', polygons: clipPolygons(feature.geometry.polygons, clipBounds) },
                };
            output.push(renderFeatureMarkup(rendered, offset));
            i++;
        }
    }
    output.push(...features.map(feature => renderFeatureLabelsMarkup(feature, offset)));
    return output.join('');
}

export interface TileSvgOptions {
    solo?: string | null;
    styled?: boolean;
}
export function generateTileSvg(project: Project, tile: Tile, options: TileSvgOptions = {}): string {
    const offset = { x: tile.x * 256, y: tile.y * 256 };
    const bounds = { minX: offset.x, minY: offset.y, maxX: offset.x + 256, maxY: offset.y + 256 };
    const candidates = sortedFeatures(project, options.solo).filter(f =>
        intersectsBounds(featureRenderBounds(f), bounds)
    );
    // Live canvas previews rely on SVG viewBox clipping, avoiding expensive JS polygon-clipping on every tile.
    const markup = renderFeaturesMarkup(candidates, offset, options.styled ? undefined : bounds);
    const preview = options.styled ? ' class="rmp-map-tile" data-level="zoomed"' : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" data-z="13" data-x="${tile.x}" data-y="${tile.y}"${preview}>${options.styled ? `<style>${PREVIEW_STYLE_CSS}</style>` : ''}${markup}</svg>`;
}
