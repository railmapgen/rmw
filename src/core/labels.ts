import { geometryBounds, polygonGeometry, sampleGeometry, type Bounds } from './geometry';
import { uid, type Feature, type FeatureLabel, type LabelKind, type Point } from './model';

export function labelKindForFeature(feature: Feature): LabelKind {
    const kind = feature.kind;
    if (kind.startsWith('label-')) return kind.slice(6) as LabelKind;
    if (kind.startsWith('landuse-')) return `area-${kind.slice(8)}` as LabelKind;
    if (kind === 'road-motorway') return 'road-motorway';
    if (kind === 'road-arterial') return 'road-arterial';
    if (kind.startsWith('road-')) return 'road-collector';
    if (kind === 'rail-metro') return 'transport-metro';
    if (kind === 'rail-national') return 'transport-rail';
    return kind as LabelKind;
}

function inRing(point: Point, ring: number[][]) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i],
            b = ring[j];
        if (a[1] > point.y !== b[1] > point.y && point.x < ((b[0] - a[0]) * (point.y - a[1])) / (b[1] - a[1]) + a[0])
            inside = !inside;
    }
    return inside;
}

/** Scan-line intervals place names inside concave areas and outside their holes. */
function areaPosition(feature: Feature): Point {
    if (feature.geometry.type !== 'polygon') return { x: 0, y: 0 };
    const polygons = polygonGeometry(feature.geometry);
    let best = { point: { x: polygons[0]?.[0]?.[0]?.[0] ?? 0, y: polygons[0]?.[0]?.[0]?.[1] ?? 0 }, width: -1 };
    for (const polygon of polygons) {
        const ys = [...new Set(polygon.flatMap(ring => ring.map(p => p[1])))].sort((a, b) => a - b);
        const candidates = [(ys[0] + ys.at(-1)!) / 2];
        const stride = Math.max(1, Math.ceil(ys.length / 64));
        for (let i = 0; i < ys.length - 1; i += stride)
            candidates.push((ys[i] + ys[Math.min(ys.length - 1, i + stride)]) / 2);
        for (const y of candidates) {
            const xs: number[] = [];
            for (const ring of polygon) {
                for (let i = 0; i < ring.length; i++) {
                    const a = ring[i],
                        b = ring[(i + 1) % ring.length];
                    if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
                }
            }
            xs.sort((a, b) => a - b);
            for (let i = 0; i < xs.length - 1; i++) {
                const point = { x: (xs[i] + xs[i + 1]) / 2, y };
                const width = xs[i + 1] - xs[i];
                if (
                    width > best.width &&
                    inRing(point, polygon[0]) &&
                    !polygon.slice(1).some(ring => inRing(point, ring))
                )
                    best = { point, width };
            }
        }
    }
    return best.point;
}

export function defaultFeatureLabel(feature: Feature): FeatureLabel {
    if (feature.geometry.type === 'polygon') return { id: 'name', position: areaPosition(feature), rotation: 0 };
    if (feature.geometry.type === 'text')
        return { id: 'name', position: { ...feature.geometry.position }, rotation: feature.geometry.rotation };
    const points = sampleGeometry(feature.geometry, 1);
    const lengths = points.slice(1).map((point, i) => Math.hypot(point.x - points[i].x, point.y - points[i].y));
    let remaining = lengths.reduce((sum, length) => sum + length, 0) / 2;
    for (let i = 0; i < lengths.length; i++) {
        if (remaining <= lengths[i] && lengths[i] > 0) {
            const a = points[i],
                b = points[i + 1],
                t = remaining / lengths[i];
            let rotation = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
            if (rotation > 90) rotation -= 180;
            if (rotation < -90) rotation += 180;
            return { id: 'name', position: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, rotation };
        }
        remaining -= lengths[i];
    }
    return { id: 'name', position: { x: points[0]?.x ?? 0, y: points[0]?.y ?? 0 }, rotation: 0 };
}

/** Undefined preserves automatic placement; an explicit empty list hides all copies. */
export function featureLabels(feature: Feature): FeatureLabel[] {
    return feature.geometry.type === 'text' ? [] : (feature.labels ?? [defaultFeatureLabel(feature)]);
}

export function duplicateFeatureLabel(feature: Feature): FeatureLabel[] {
    const labels = featureLabels(feature).map(label => ({ ...label, position: { ...label.position } }));
    const source = labels.at(-1) ?? defaultFeatureLabel(feature);
    return [...labels, { ...source, id: uid(), position: { x: source.position.x, y: source.position.y + 8 } }];
}

const wideCharacter =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u;
const zeroWidthCharacter = /\p{Mark}|\u200d|\ufe0e|\ufe0f/u;

/** CJK and emoji occupy a full em; Latin names use a narrower estimate. */
function labelLineWidth(line: string, font: number) {
    return Array.from(line).reduce(
        (width, character) =>
            width + (zeroWidthCharacter.test(character) ? 0 : wideCharacter.test(character) ? font : font * 0.65),
        0
    );
}

function labelBounds(label: FeatureLabel, text: string, font: number): Bounds {
    const lines = text.split('\n');
    const halfWidth = Math.max(font * 0.65, ...lines.map(line => labelLineWidth(line, font))) / 2 + 1.5;
    const halfHeight = lines.length * font * 0.6 + 1.5;
    const angle = (label.rotation * Math.PI) / 180;
    const width = Math.abs(Math.cos(angle)) * halfWidth + Math.abs(Math.sin(angle)) * halfHeight;
    const height = Math.abs(Math.sin(angle)) * halfWidth + Math.abs(Math.cos(angle)) * halfHeight;
    return {
        minX: label.position.x - width,
        minY: label.position.y - height,
        maxX: label.position.x + width,
        maxY: label.position.y + height,
    };
}

export function nameLabelBounds(feature: Feature): Bounds | null {
    if (!feature.name.trim()) return null;
    const labels = featureLabels(feature);
    if (!labels.length) return null;
    // Reserve the same 4× consumer style envelope as standalone label geometry.
    const bounds = labels.map(label => labelBounds(label, feature.name, 16));
    return {
        minX: Math.min(...bounds.map(b => b.minX)),
        minY: Math.min(...bounds.map(b => b.minY)),
        maxX: Math.max(...bounds.map(b => b.maxX)),
        maxY: Math.max(...bounds.map(b => b.maxY)),
    };
}

export function featureRenderBounds(feature: Feature): Bounds {
    const geometry = geometryBounds(feature),
        labels = nameLabelBounds(feature);
    return labels
        ? {
              minX: Math.min(geometry.minX, labels.minX),
              minY: Math.min(geometry.minY, labels.minY),
              maxX: Math.max(geometry.maxX, labels.maxX),
              maxY: Math.max(geometry.maxY, labels.maxY),
          }
        : geometry;
}

export function hitTestFeatureLabel(feature: Feature, point: Point, tolerance = 0): FeatureLabel | undefined {
    if (!feature.name.trim()) return undefined;
    return [...featureLabels(feature)].reverse().find(label => {
        // Transform the hit into local label coordinates so rotated labels stay precise.
        const angle = (-label.rotation * Math.PI) / 180,
            dx = point.x - label.position.x,
            dy = point.y - label.position.y;
        const local = {
            x: dx * Math.cos(angle) - dy * Math.sin(angle),
            y: dx * Math.sin(angle) + dy * Math.cos(angle),
        };
        const b = labelBounds({ ...label, position: { x: 0, y: 0 }, rotation: 0 }, feature.name, 4);
        return (
            local.x >= b.minX - tolerance &&
            local.x <= b.maxX + tolerance &&
            local.y >= b.minY - tolerance &&
            local.y <= b.maxY + tolerance
        );
    });
}
