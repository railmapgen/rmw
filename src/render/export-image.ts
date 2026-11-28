import { BUILDING_STROKE_WIDTH, DEFAULT_LINE_WIDTHS } from '../core/feature-width';
import { formatCoordinate as n, geometryPath, intersectsBounds, riverPolygons, type Bounds } from '../core/geometry';
import { featureLabels, featureRenderBounds, labelKindForFeature } from '../core/labels';
import { sortedFeatures, type Feature, type Point, type Project } from '../core/model';
import { DEFAULT_MAP_STYLE, type MapLabelKind } from './map-style';
import { escapeXml } from './svg';

export type SvgExportVersion = 1.1 | 2;

export interface ExportBounds extends Bounds {
    width: number;
    height: number;
}

export interface ExportSvgOptions {
    svgVersion?: SvgExportVersion;
    isTransparent?: boolean;
    includeWatermark?: boolean;
    watermarkUrl?: string;
    appName?: string;
}

const AREA_FILLS: Record<string, string> = {
    'area-water': '#d3e3e8',
    'landuse-residential': '#e8e5dc',
    'landuse-commercial': '#f2d6d6',
    'landuse-industrial': '#ded7e8',
    'landuse-education': '#f2dfb7',
    'landuse-healthcare': '#f6d4dc',
    'area-farmland': '#f6f3e2',
    'area-forest': '#e4ecd9',
    'area-grass': '#eef3e3',
    'area-park': '#e9f1de',
    'area-cemetery': '#edf0e5',
    'road-area': DEFAULT_MAP_STYLE.roads.local.color,
};

const LABEL_FONT_FAMILY = "'Noto Sans CJK SC', 'Microsoft YaHei', 'PingFang SC', sans-serif";
const WATERMARK_BASE_WIDTH = 280;
const WATERMARK_BASE_HEIGHT = 54;

const RMW_LOGO_WORDMARK_PATHS = [
    'M86 205.1V104.9H130.4Q143.8 104.9 150.8 107.6Q157.8 110.3 161.9 117.1Q166.1 124 166.1 132.2Q166.1 142.9 159.2 150.2Q152.3 157.5 137.9 159.5Q143.1 162 145.9 164.5Q151.7 169.8 156.9 177.8L174.3 205.1H157.6L144.4 184.3Q138.6 175.2 134.8 170.4Q131 165.7 128.1 163.7Q125.1 161.8 122 161.1Q119.8 160.6 114.6 160.6H99.3V205.1ZM99.3 149.1H127.8Q136.9 149.1 142 147.2Q147.1 145.4 149.8 141.2Q152.4 137.1 152.4 132.2Q152.4 125.1 147.3 120.5Q142.1 116 131 116H99.3Z',
    'M187.8 205.1V104.9H207.8L231.5 175.8Q234.8 185.8 236.3 190.7Q238 185.2 241.6 174.6L265.6 104.9H283.5V205.1H270.7V121.2L241.6 205.1H229.6L200.6 119.8V205.1Z',
    'M323.7 205.1 297.1 104.9H310.8L326 170.6Q328.5 180.9 330.2 191.1Q334.1 175 334.7 172.6L353.8 104.9H369.8L384.2 155.6Q389.6 174.5 392 191.1Q393.9 181.6 396.9 169.3L412.7 104.9H426L398.5 205.1H385.7L364.6 128.8Q362 119.2 361.5 117Q359.9 123.9 358.5 128.8L337.3 205.1Z',
];

export function calculateProjectExportBounds(project: Project): ExportBounds | null {
    if (project.tiles.length === 0) return null;
    const minX = Math.min(...project.tiles.map(tile => tile.x)) * 256;
    const minY = Math.min(...project.tiles.map(tile => tile.y)) * 256;
    const maxX = (Math.max(...project.tiles.map(tile => tile.x)) + 1) * 256;
    const maxY = (Math.max(...project.tiles.map(tile => tile.y)) + 1) * 256;
    return {
        minX,
        minY,
        maxX,
        maxY,
        width: maxX - minX,
        height: maxY - minY,
    };
}

export function getRmwWatermarkUrl(origin?: string): string {
    const resolvedOrigin = origin ?? (typeof window !== 'undefined' ? (window.location?.origin ?? '') : '');
    let url = 'https://railmapgen.org/';
    if (resolvedOrigin.includes('github')) url = 'https://railmapgen.github.io/';
    else if (resolvedOrigin.includes('gitlab')) url = 'https://railmapgen.gitlab.io/';
    return `${url}?app=rmw`;
}

function strokeAttributesForLine(kind: string, pass: 'casing' | 'detail'): string | null {
    const { roads, rails } = DEFAULT_MAP_STYLE;
    if (kind === 'road-path') {
        if (pass === 'casing') return null;
        return `fill="none" stroke="${roads.path.color}" stroke-width="${DEFAULT_LINE_WIDTHS['road-path']}" stroke-linecap="round" stroke-linejoin="round"`;
    }
    if (kind === 'road-local') {
        return pass === 'casing'
            ? `fill="none" stroke="${roads.local.casingColor}" stroke-width="${DEFAULT_LINE_WIDTHS['road-local']}" stroke-linecap="round" stroke-linejoin="round"`
            : `fill="none" stroke="${roads.local.color}" stroke-width="0.6" stroke-linecap="round" stroke-linejoin="round"`;
    }
    if (kind === 'road-collector') {
        return pass === 'casing'
            ? `fill="none" stroke="${roads.collector.casingColor}" stroke-width="${DEFAULT_LINE_WIDTHS['road-collector']}" stroke-linecap="round" stroke-linejoin="round"`
            : `fill="none" stroke="${roads.collector.color}" stroke-width="0.9" stroke-linecap="round" stroke-linejoin="round"`;
    }
    if (kind === 'road-arterial') {
        return pass === 'casing'
            ? `fill="none" stroke="${roads.arterial.casingColor}" stroke-width="${DEFAULT_LINE_WIDTHS['road-arterial']}" stroke-linecap="round" stroke-linejoin="round"`
            : `fill="none" stroke="${roads.arterial.color}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"`;
    }
    if (kind === 'rail-metro') {
        return pass === 'casing'
            ? `fill="none" stroke="${rails.metro.color}" stroke-width="${DEFAULT_LINE_WIDTHS['rail-metro']}" stroke-linecap="round" stroke-linejoin="round"`
            : `fill="none" stroke="#f8f5ef" stroke-width="0.55" stroke-dasharray="2 2" stroke-linecap="round" stroke-linejoin="round"`;
    }
    if (kind === 'rail-national') {
        return pass === 'casing'
            ? `fill="none" stroke="${rails.national.color}" stroke-width="${DEFAULT_LINE_WIDTHS['rail-national']}" stroke-linecap="round" stroke-linejoin="round"`
            : `fill="none" stroke="#f8f5ef" stroke-width="0.55" stroke-dasharray="2 2" stroke-linecap="round" stroke-linejoin="round"`;
    }
    return null;
}

function renderExportText(
    kind: string,
    position: Point,
    text: string,
    rotation: number | undefined,
    offset: Point,
    svgVersion: SvgExportVersion
): string {
    const labelKind = kind.replace(/^label-/, '') as MapLabelKind;
    const style = DEFAULT_MAP_STYLE.labels.categories[labelKind] ?? DEFAULT_MAP_STYLE.labels.categories['place-minor'];
    const fontSize = labelKind === 'place-major' ? '12.8' : '4';
    const x = n(position.x - offset.x);
    const y = n(position.y - offset.y);
    const transform = rotation ? ` transform="rotate(${n(rotation)} ${x} ${y})"` : '';
    const lines = text.split('\n');
    const body =
        lines.length === 1
            ? escapeXml(text)
            : lines
                  .map(
                      (line, index) =>
                          `<tspan x="${x}" dy="${index ? '1.2em' : `${-(lines.length - 1) * 0.6}em`}">${escapeXml(line)}</tspan>`
                  )
                  .join('');

    const common = `class="labels ${kind}" x="${x}" y="${y}"${transform} font-family="${LABEL_FONT_FAMILY}" font-size="${fontSize}" text-anchor="middle" dominant-baseline="middle"`;
    if (svgVersion === 1.1) {
        // SVG 1.1 / Adobe Illustrator does not support paint-order; draw halo then crisp fill on top.
        const halo = `<text ${common} fill="none" stroke="${style.strokeColor}" stroke-linejoin="round" stroke-width="1.4">${body}</text>`;
        const fill = `<text ${common} fill="${style.color}">${body}</text>`;
        return `${halo}${fill}`;
    }
    return `<text ${common} fill="${style.color}" stroke="${style.strokeColor}" stroke-linejoin="round" stroke-width="1.4" paint-order="stroke fill">${body}</text>`;
}

function renderExportFeature(
    feature: Feature,
    offset: Point,
    svgVersion: SvgExportVersion,
    pass?: 'casing' | 'detail'
): string {
    const g = feature.geometry;
    if (g.type === 'text') {
        return renderExportText(feature.kind, g.position, g.text, g.rotation, offset, svgVersion);
    }
    const geometry =
        feature.kind === 'area-water' && g.type !== 'polygon'
            ? { type: 'polygon' as const, polygons: riverPolygons(feature) }
            : g;
    const d = geometryPath(geometry, offset);
    if (!d) return '';
    if ((feature.kind.startsWith('road-') && feature.kind !== 'road-area') || feature.kind.startsWith('rail-')) {
        const family = feature.kind.startsWith('rail-') ? 'rail' : 'road';
        const makePath = (p: 'casing' | 'detail') => {
            const attrs = strokeAttributesForLine(feature.kind, p);
            return attrs ? `<path class="${family} ${feature.kind} ${p}" d="${d}" ${attrs}/>` : '';
        };
        return pass ? makePath(pass) : `${makePath('casing')}${makePath('detail')}`;
    }
    if (feature.kind === 'building') {
        return `<path class="building" d="${d}" fill="#e8e5dc" fill-rule="nonzero" stroke="#d5d1c8" stroke-linejoin="round" stroke-width="${BUILDING_STROKE_WIDTH}"/>`;
    }
    const fill = AREA_FILLS[feature.kind] ?? '#e8e5dc';
    return `<path class="${feature.kind}" d="${d}" fill="${fill}" fill-rule="nonzero" stroke="none"/>`;
}

function renderExportFeatures(features: Feature[], offset: Point, svgVersion: SvgExportVersion): string {
    const output: string[] = [];
    for (let i = 0; i < features.length;) {
        const feature = features[i];
        if ((feature.kind.startsWith('road-') && feature.kind !== 'road-area') || feature.kind.startsWith('rail-')) {
            const same: Feature[] = [];
            while (i < features.length && features[i].kind === feature.kind) same.push(features[i++]);
            output.push(
                ...same.map(f => renderExportFeature(f, offset, svgVersion, 'casing')),
                ...same.map(f => renderExportFeature(f, offset, svgVersion, 'detail'))
            );
        } else {
            output.push(renderExportFeature(feature, offset, svgVersion));
            i++;
        }
    }
    for (const feature of features) {
        if (!feature.name.trim()) continue;
        const kind = `label-${labelKindForFeature(feature)}`;
        for (const label of featureLabels(feature)) {
            output.push(renderExportText(kind, label.position, feature.name, label.rotation, offset, svgVersion));
        }
    }
    return output.join('');
}

export function findWatermarkPlacement(
    bounds: ExportBounds,
    features: Feature[]
): { x: number; y: number; scale: number; width: number; height: number } {
    const padding = Math.max(8, Math.min(24, Math.round(Math.min(bounds.width, bounds.height) * 0.025)));
    const maxAllowedWidth = Math.max(80, bounds.width - padding * 2);
    const targetWidth = Math.min(maxAllowedWidth, Math.max(140, Math.min(320, bounds.width * 0.24)));
    const scale = targetWidth / WATERMARK_BASE_WIDTH;
    const width = WATERMARK_BASE_WIDTH * scale;
    const height = WATERMARK_BASE_HEIGHT * scale;

    const centerX = (bounds.width - width) / 2;
    const candidates: [number, number][] = [
        [bounds.width - width - padding, bounds.height - height - padding], // bottom-right
        [padding, bounds.height - height - padding], // bottom-left
        [bounds.width - width - padding, padding], // top-right
        [padding, padding], // top-left
        [centerX, bounds.height - height - padding], // bottom-center
        [centerX, padding], // top-center
    ];

    const featureBoxes = features.map(featureRenderBounds);
    let bestIndex = 0;
    let bestOverlaps = Number.POSITIVE_INFINITY;

    for (let i = 0; i < candidates.length; i++) {
        const [cx, cy] = candidates[i];
        const candidateWorldBounds: Bounds = {
            minX: bounds.minX + cx,
            minY: bounds.minY + cy,
            maxX: bounds.minX + cx + width,
            maxY: bounds.minY + cy + height,
        };
        let overlaps = 0;
        for (const box of featureBoxes) {
            if (intersectsBounds(candidateWorldBounds, box)) overlaps++;
        }
        if (overlaps === 0) {
            bestIndex = i;
            break;
        }
        if (overlaps < bestOverlaps) {
            bestOverlaps = overlaps;
            bestIndex = i;
        }
    }

    const [x, y] = candidates[bestIndex];
    return { x, y, scale, width, height };
}

/**
 * Cartographic badge watermark derived from public/logo.svg.
 * Uses pure SVG 1.1 primitives so browsers, Adobe Illustrator, and desktop resvg
 * all render it identically without external assets or CSS variables.
 */
export function buildRmwWatermark(
    bounds: ExportBounds,
    features: Feature[],
    options: { watermarkUrl?: string; appName?: string } = {}
): string {
    const placement = findWatermarkPlacement(bounds, features);
    const url = options.watermarkUrl ?? getRmwWatermarkUrl();
    const appName = options.appName ?? 'Rail Map World';
    const wordmark = RMW_LOGO_WORDMARK_PATHS.map(d => `<path d="${d}"/>`).join('');

    return (
        `<g id="rmw_watermark" transform="translate(${n(placement.x)} ${n(placement.y)}) scale(${n(placement.scale)})" opacity="0.88">` +
        `<rect x="0.5" y="0.5" width="${WATERMARK_BASE_WIDTH - 1}" height="${WATERMARK_BASE_HEIGHT - 1}" rx="9" fill="#ffffff" fill-opacity="0.84" stroke="#27382f" stroke-opacity="0.18" stroke-width="1"/>` +
        `<g id="rmw_watermark_logo" transform="translate(10 9) scale(0.0703125)">` +
        `<rect x="56" y="44" width="400" height="222" rx="22" fill="#18211c"/>` +
        `<g fill="#ffffff">${wordmark}</g>` +
        `<path d="M18 359H256V459H18A18 18 0 0 1 0 441V377A18 18 0 0 1 18 359Z" fill="#1E88E5"/>` +
        `<path d="M256 359H494A18 18 0 0 1 512 377V441A18 18 0 0 1 494 459H256Z" fill="#1F9D6E"/>` +
        `<circle cx="256" cy="409" r="83.5" fill="#18211c"/>` +
        `<circle cx="256" cy="409" r="64.5" fill="#ffffff"/>` +
        `</g>` +
        `<line x1="55" y1="11" x2="55" y2="43" stroke="#27382f" stroke-opacity="0.16" stroke-width="1"/>` +
        `<text x="65" y="23.5" font-family="${LABEL_FONT_FAMILY}" font-size="14.5" font-weight="700" fill="#18211c">${escapeXml(appName)}</text>` +
        `<rect x="65" y="28.5" width="24" height="2" rx="1" fill="#1E88E5"/>` +
        `<rect x="89" y="28.5" width="24" height="2" rx="1" fill="#1F9D6E"/>` +
        `<circle cx="89" cy="29.5" r="2.2" fill="#18211c"/>` +
        `<circle cx="89" cy="29.5" r="1.15" fill="#ffffff"/>` +
        `<text x="65" y="43.5" font-family="Arial, Helvetica, sans-serif" font-size="10.2" fill="#526058">${escapeXml(url)}</text>` +
        `</g>`
    );
}

/**
 * Sanitizes XML strings for browser Canvas and Rust resvg/xmltree parsing
 * (mirrors RMP's export sanitization).
 */
export function sanitizeExportSvg(svg: string): string {
    return svg.replace(/&nbsp;/g, ' ').replace(/\p{Cc}/gu, '');
}

/**
 * Generates a complete, self-contained SVG of all visible features clipped to owned plots.
 * Uses direct presentation attributes so browser SVG/Canvas, Adobe Illustrator (SVG 1.1),
 * and desktop Tauri resvg render the exported map identically.
 */
export function buildExportSvg(
    project: Project,
    options: ExportSvgOptions = {}
): {
    svgString: string;
    bounds: ExportBounds;
} {
    const bounds = calculateProjectExportBounds(project);
    if (!bounds) throw new Error('Project has no owned plots to export.');

    const svgVersion = options.svgVersion ?? 2;
    const isTransparent = options.isTransparent ?? false;
    const includeWatermark = options.includeWatermark ?? true;
    const offset: Point = { x: bounds.minX, y: bounds.minY };

    const visibleFeatures = sortedFeatures(project).filter(feature =>
        intersectsBounds(featureRenderBounds(feature), bounds)
    );
    const plotsPath = project.tiles
        .map(tile => `M${n(tile.x * 256 - offset.x)} ${n(tile.y * 256 - offset.y)}h256v256h-256Z`)
        .join('');
    const featuresMarkup = renderExportFeatures(visibleFeatures, offset, svgVersion);
    const backgroundMarkup = isTransparent
        ? ''
        : `<rect width="${n(bounds.width)}" height="${n(bounds.height)}" fill="#ffffff"/><path d="${plotsPath}" fill="#f8f6f0"/>`;
    const watermarkMarkup = includeWatermark
        ? buildRmwWatermark(bounds, visibleFeatures, {
              watermarkUrl: options.watermarkUrl,
              appName: options.appName,
          })
        : '';

    const raw =
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
        `width="${n(bounds.width)}" height="${n(bounds.height)}" viewBox="0 0 ${n(bounds.width)} ${n(bounds.height)}">` +
        `<defs><clipPath id="rmw-owned-plots"><path d="${plotsPath}"/></clipPath></defs>` +
        `${backgroundMarkup}` +
        `<g clip-path="url(#rmw-owned-plots)">${featuresMarkup}</g>` +
        `${watermarkMarkup}` +
        `</svg>`;

    return { svgString: sanitizeExportSvg(raw), bounds };
}
