import { combinePolygons, geometryBounds, intersectsBounds, resolveBezierAnchors, type Bounds } from '../geometry';
import {
    categoryOf,
    ownedBlocks as computeOwnedBlocks,
    tileKey,
    type CategoryId,
    type Feature,
    type FeatureKind,
    type FeatureLabel,
    type Layer,
    type MultiPolygon,
    type Point,
    type Project,
    type Tile,
} from '../model';
import { generateBuildings } from './buildings';
import { extractTerrain, polygonArea, splitIntoSinglePolygons, unionRects } from './contours';
import { createNamePicker } from './names';
import { createRng } from './prng';
import { generateRivers } from './rivers';
import { clipPolylineExactToBlocks, generateRoads } from './roads';
import { createTensorField } from './tensor-field';
import { blockBounds, createTerrainField } from './terrain-field';
import {
    DEFAULT_WORLD_GEN_CORE_SIZE,
    DEFAULT_WORLD_GEN_DENSITY,
    type NameBucket,
    type WorldGenOptions,
    type WorldGenStyle,
} from './types';

export * from './types';
export { randomSeedString } from './prng';
export { loadNamePool, parseNamePool, createNamePicker } from './names';
export { blockBounds, blockCenter, createTerrainField, resolveCityCenter } from './terrain-field';
export { createTensorField } from './tensor-field';

/** Returns owned blocks whose slightly inset interior contains no intersecting feature geometry. */
export function detectBlankBlocks(project: Project): Tile[] {
    const blocks = computeOwnedBlocks(project.tiles);
    if (!project.features.length || !blocks.length) return blocks;
    const inset = 28;
    const remaining = blocks.map(block => {
        const b = blockBounds(block);
        return {
            block,
            inner: {
                minX: b.minX + inset,
                minY: b.minY + inset,
                maxX: b.maxX - inset,
                maxY: b.maxY - inset,
            } as Bounds,
        };
    });
    for (const feature of project.features) {
        const fb =
            feature.geometry.type === 'text'
                ? {
                      minX: feature.geometry.position.x,
                      minY: feature.geometry.position.y,
                      maxX: feature.geometry.position.x,
                      maxY: feature.geometry.position.y,
                  }
                : geometryBounds(feature);
        for (let i = remaining.length - 1; i >= 0; i--) {
            if (intersectsBounds(fb, remaining[i].inner)) {
                remaining.splice(i, 1);
            }
        }
        if (!remaining.length) break;
    }
    return remaining.map(item => item.block);
}

function featureCenter(bounds: Bounds) {
    return { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
}

function pointInAnyBounds(p: Point, boundsList: readonly Bounds[]): boolean {
    return boundsList.some(b => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY);
}

/**
 * Removes or geometrically clips features overlapping the specified blocks (when regenerating populated blocks).
 * Straddling terrain/water/building polygons are cleanly subtracted along exact block boundaries so untouched
 * neighbor blocks never lose their ocean/terrain, and straddling roads/rivers are clipped flush to the seam.
 */
export function removeFeaturesInBlocks(
    features: readonly Feature[],
    blocks: readonly Tile[],
    allOwnedBlocks?: readonly Tile[]
): Feature[] {
    if (!blocks.length) return [...features];
    const targetKeys = new Set(blocks.map(tileKey));
    if (allOwnedBlocks && allOwnedBlocks.length > 0 && allOwnedBlocks.every(b => targetKeys.has(tileKey(b)))) {
        return [];
    }
    const targetBounds = blocks.map(blockBounds);
    const targetMask = unionRects(blocks);
    const keptBlocks = (allOwnedBlocks ?? []).filter(b => !targetKeys.has(tileKey(b)));
    const takenIds = new Set(features.map(f => f.id));
    const result: Feature[] = [];

    for (const feature of features) {
        const fb =
            feature.geometry.type === 'text'
                ? {
                      minX: feature.geometry.position.x,
                      minY: feature.geometry.position.y,
                      maxX: feature.geometry.position.x,
                      maxY: feature.geometry.position.y,
                  }
                : geometryBounds(feature);
        if (!targetBounds.some(b => intersectsBounds(fb, b))) {
            result.push(feature);
            continue;
        }
        if (feature.geometry.type === 'text') {
            if (!pointInAnyBounds(feature.geometry.position, targetBounds)) result.push(feature);
            continue;
        }
        if (feature.geometry.type === 'polygon') {
            const minArea = feature.kind === 'building' ? 4 : 40;
            const remaining = combinePolygons(feature.geometry.polygons, targetMask, 'difference').filter(
                p => polygonArea([p]) >= minArea
            );
            if (!remaining.length) continue;
            let nextLabels = feature.labels;
            if (nextLabels) {
                nextLabels = nextLabels.filter(l => !pointInAnyBounds(l.position, targetBounds));
                if (feature.name.trim() && nextLabels.length === 0) {
                    nextLabels = polygonCenterLabel(remaining);
                }
            }
            result.push({
                ...feature,
                geometry: { ...feature.geometry, polygons: remaining },
                ...(nextLabels !== undefined ? { labels: nextLabels } : {}),
            });
            continue;
        }
        if (feature.geometry.type === 'bezier') {
            if (keptBlocks.length > 0) {
                const pts = feature.geometry.anchors.map(a => ({ x: a.x, y: a.y }));
                const runs = clipPolylineExactToBlocks(pts, keptBlocks);
                let runIdx = 0;
                for (const run of runs) {
                    let len = 0;
                    for (let i = 1; i < run.length; i++) {
                        len += Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y);
                    }
                    if (len < 6) continue;
                    const id = runIdx === 0 ? feature.id : uniqueId(`${feature.id}-k${runIdx}`, takenIds);
                    runIdx++;
                    const anchors = resolveBezierAnchors(
                        run.map((p, idx) => ({
                            id: `${id}-a${idx}`,
                            x: p.x,
                            y: p.y,
                            auto: true,
                            in: { x: 0, y: 0 },
                            out: { x: 0, y: 0 },
                            mode: 'smooth' as const,
                        }))
                    );
                    const hadLabel = Boolean(feature.name.trim() && feature.labels && feature.labels.length > 0);
                    const nextMid = hadLabel ? samplePolylineAtFraction(run, 0.5) : null;
                    result.push({
                        ...feature,
                        id,
                        geometry: { type: 'bezier', anchors },
                        labels: nextMid ? [nextMid.label] : [],
                    });
                }
                continue;
            }
            const c = featureCenter(fb);
            if (!pointInAnyBounds(c, targetBounds)) result.push(feature);
            continue;
        }
        const c = featureCenter(fb);
        if (!pointInAnyBounds(c, targetBounds)) result.push(feature);
    }
    return result;
}

function resolveLayerId(layers: readonly Layer[], category: CategoryId): string {
    return (
        layers.find(l => l.category === category && l.visible && !l.locked)?.id ??
        layers.find(l => l.category === category)!.id
    );
}

function placeBucketForStyle(style: WorldGenStyle): NameBucket {
    if (style === 'mountain') return 'mountain';
    if (style === 'coastal' || style === 'island') return 'island';
    if (style === 'fjord') return 'fjord';
    if (style === 'hills') return 'mountain';
    return 'urban';
}

function uniqueId(base: string, taken: Set<string>): string {
    if (!taken.has(base)) {
        taken.add(base);
        return base;
    }
    let i = 1;
    while (taken.has(`${base}-${i}`)) i++;
    const id = `${base}-${i}`;
    taken.add(id);
    return id;
}

const wideCharacter =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u;
const zeroWidthCharacter = /\p{Mark}|\u200d|\ufe0e|\ufe0f/u;

function estimateLabelTextWidth(text: string, font: number): number {
    return Array.from(text).reduce(
        (width, character) =>
            width + (zeroWidthCharacter.test(character) ? 0 : wideCharacter.test(character) ? font : font * 0.65),
        0
    );
}

function rotatedLabelBox(label: FeatureLabel, text: string, font: number, pad: number): Bounds {
    const lines = text.split('\n');
    const halfWidth = Math.max(font * 0.65, ...lines.map(line => estimateLabelTextWidth(line, font))) / 2 + pad;
    const halfHeight = lines.length * font * 0.6 + pad;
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

function samplePolylineAtFraction(
    points: readonly Point[],
    frac: number
): { label: FeatureLabel; distFromStart: number; distFromEnd: number } | null {
    if (points.length < 2) return null;
    const lens = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
    const total = lens.reduce((s, l) => s + l, 0);
    if (total <= 0) return null;
    const target = Math.max(0, Math.min(total, total * frac));
    let rem = target;
    for (let i = 0; i < lens.length; i++) {
        if ((rem <= lens[i] || i === lens.length - 1) && lens[i] > 0) {
            const a = points[i];
            const b = points[i + 1];
            const t = Math.max(0, Math.min(1, rem / lens[i]));
            let rotation = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
            if (rotation > 90) rotation -= 180;
            if (rotation < -90) rotation += 180;
            return {
                label: {
                    id: 'name',
                    position: {
                        x: Number((a.x + (b.x - a.x) * t).toFixed(2)),
                        y: Number((a.y + (b.y - a.y) * t).toFixed(2)),
                    },
                    rotation: Number(rotation.toFixed(1)),
                },
                distFromStart: target,
                distFromEnd: total - target,
            };
        }
        rem -= lens[i];
    }
    return null;
}

const POLYLINE_LABEL_FRACTIONS = [0.5, 0.36, 0.64, 0.26, 0.74, 0.43, 0.57, 0.18, 0.82];

function tryPlacePolylineLabel(
    points: readonly Point[],
    text: string,
    labelBoxes: Bounds[],
    font = 6.5,
    pad = 4,
    endMargin = 16,
    commit = true
): FeatureLabel | null {
    const lens = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
    const total = lens.reduce((s, l) => s + l, 0);
    const fractions = total < endMargin * 2.2 ? [0.5] : POLYLINE_LABEL_FRACTIONS;
    for (const frac of fractions) {
        const sampled = samplePolylineAtFraction(points, frac);
        if (!sampled) continue;
        if (total >= endMargin * 2.2 && (sampled.distFromStart < endMargin || sampled.distFromEnd < endMargin)) {
            continue;
        }
        const box = rotatedLabelBox(sampled.label, text, font, pad);
        if (!labelBoxes.some(existing => intersectsBounds(existing, box))) {
            if (commit) labelBoxes.push(box);
            return sampled.label;
        }
    }
    return null;
}

function polygonCenterLabel(mp: MultiPolygon): FeatureLabel[] {
    const ring = mp[0]?.[0];
    if (!ring?.length) return [];
    let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
    for (const [x, y] of ring) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
    }
    return [
        {
            id: 'name',
            position: { x: Number(((minX + maxX) / 2).toFixed(2)), y: Number(((minY + maxY) / 2).toFixed(2)) },
            rotation: 0,
        },
    ];
}

/**
 * Deterministically generates a cohesive, terrain-adaptive city with:
 * - Monocentric metropolis core + peripheral suburban satellite towns
 * - ProbableTrain dual-grid RK4 tensor streamlines + `d3-delaunay` trunks
 * - Half-edge extracted city blocks zoned into compact MultiPolygon RMP `landuse-*` features
 * - MultiPolygon-clustered OBB street-aligned buildings for smooth 60 FPS editing
 * - Pre-computed explicit `labels` eliminating expensive runtime resampling
 */
export function generateBlocksFeatures(options: WorldGenOptions): Feature[] {
    const {
        seed: rawSeed,
        style,
        populationDensity = DEFAULT_WORLD_GEN_DENSITY,
        coreSize = DEFAULT_WORLD_GEN_CORE_SIZE,
        cityCenter,
        includeRoads,
        includeBuildings,
        blocks,
        ownedBlocks,
        blockStyles,
        existingNames,
        existingIds,
        existingFeatures,
        layers,
        namePool,
    } = options;
    if (!blocks.length) return [];

    const seed = rawSeed.trim() || 'RMW-DEFAULT';
    const rng = createRng(`${seed}:${style}:${populationDensity}:gen:${blocks.map(tileKey).sort().join('|')}`);
    const field = createTerrainField(seed, style, {
        populationDensity,
        coreSize,
        cityCenter,
        ownedBlocks: ownedBlocks ?? blocks,
        targetBlocks: blocks,
        blockStyles,
        existingFeatures,
    });
    const hubs = field.hubsForBlocks(blocks);
    const namePicker = createNamePicker(namePool, rng, existingNames);
    const usedIds = new Set<string>(existingIds ?? []);
    const layerId = (kind: FeatureKind, geometryType?: Feature['geometry']['type']) =>
        resolveLayerId(
            layers,
            categoryOf(kind, geometryType ? ({ type: geometryType } as Feature['geometry']) : undefined)
        );

    const rivers = generateRivers(field, blocks, seed, existingFeatures);
    const tensorField = createTensorField(field, hubs, rivers, seed);
    const roadNetwork = includeRoads
        ? generateRoads(field, tensorField, blocks, seed, rivers, hubs, existingFeatures)
        : { roads: [], cityBlocks: [] };
    const terrain = extractTerrain(field, blocks, hubs, roadNetwork.cityBlocks);
    const buildings = includeBuildings
        ? generateBuildings(
              field,
              tensorField,
              seed,
              blocks,
              hubs,
              terrain.zonedBlocks,
              terrain.urbanPolygons,
              terrain.waterPolygons,
              rivers,
              roadNetwork.roads
          )
        : [];

    const features: Feature[] = [];
    const labelBoxes: Bounds[] = [];

    const canPlaceLabel = (x: number, y: number, halfW: number, halfH: number): boolean => {
        const box: Bounds = { minX: x - halfW, minY: y - halfH, maxX: x + halfW, maxY: y + halfH };
        if (labelBoxes.some(existing => intersectsBounds(existing, box))) return false;
        labelBoxes.push(box);
        return true;
    };

    // Pre-seed occupied label envelopes from existing features so block continuations avoid overlap near seams.
    if (existingFeatures?.length) {
        for (const f of existingFeatures) {
            if (f.geometry.type === 'text' && f.geometry.text.trim()) {
                const font = f.kind === 'label-place-major' ? 12.8 : 6.5;
                labelBoxes.push(
                    rotatedLabelBox(
                        { id: f.id, position: f.geometry.position, rotation: f.geometry.rotation },
                        f.geometry.text,
                        font,
                        4
                    )
                );
            } else if (f.name.trim() && f.labels?.length) {
                for (const label of f.labels) {
                    labelBoxes.push(rotatedLabelBox(label, f.name, 6.5, 4));
                }
            }
        }
    }

    // Reserve place labels FIRST so roads/rivers/areas yield to city & district names.
    const placeBucket = placeBucketForStyle(style);
    const orderedHubs = [...hubs].sort((a, b) => {
        const rank = { core: 0, district: 1, satellite: 2 };
        return rank[a.role] - rank[b.role];
    });
    const reservedPlaceHubs: {
        hub: (typeof orderedHubs)[number];
        labelKind: 'label-place-major' | 'label-place-medium' | 'label-place-minor';
        bucket: NameBucket;
    }[] = [];
    for (const hub of orderedHubs) {
        const labelKind =
            hub.role === 'core'
                ? 'label-place-major'
                : hub.tier === 'medium'
                  ? 'label-place-medium'
                  : 'label-place-minor';
        const halfW = hub.role === 'core' ? 48 : 26;
        const halfH = hub.role === 'core' ? 16 : 10;
        if (!canPlaceLabel(hub.x, hub.y, halfW, halfH)) continue;
        reservedPlaceHubs.push({ hub, labelKind, bucket: hub.role === 'core' ? 'urban' : placeBucket });
    }

    // 1. Terrain / water / street-framed landuse (group unnamed polygons by 256u tile/chunk
    // so SVG tile clipping stays localized and LayerMinimap stays blazing fast)
    for (const entry of terrain.layers) {
        const singles = splitIntoSinglePolygons(entry.polygons);
        const unnamedChunks = new Map<string, MultiPolygon>();
        let namedCount = 0;

        singles.forEach((mp, idx) => {
            const area = polygonArea(mp);
            const wantsName =
                (entry.kind === 'area-water' && area >= 22000 && namedCount < 2) ||
                (entry.kind === 'area-park' && area >= 6500 && namedCount < 2);
            const candidateLabels = wantsName ? polygonCenterLabel(mp) : [];
            const canReserveArea =
                candidateLabels.length > 0 &&
                !labelBoxes.some(existing =>
                    intersectsBounds(existing, rotatedLabelBox(candidateLabels[0], '公园名称', 6.5, 4))
                );
            if (wantsName && canReserveArea) {
                const name = namePicker.pick(entry.kind === 'area-water' ? 'water' : 'park');
                const box = rotatedLabelBox(candidateLabels[0], name, 6.5, 4);
                if (!labelBoxes.some(existing => intersectsBounds(existing, box))) {
                    namedCount++;
                    labelBoxes.push(box);
                    const id = uniqueId(`gen-${entry.kind}-n${idx}`, usedIds);
                    features.push({
                        id,
                        name,
                        kind: entry.kind,
                        layerId: layerId(entry.kind, 'polygon'),
                        geometry: { type: 'polygon', polygons: mp },
                        labels: candidateLabels,
                    });
                    return;
                }
            }
            const pt = mp[0]?.[0]?.[0];
            const chunkKey = pt ? `${Math.floor(pt[0] / 384)},${Math.floor(pt[1] / 384)}` : '0,0';
            const list = unnamedChunks.get(chunkKey) ?? [];
            list.push(...mp);
            unnamedChunks.set(chunkKey, list);
        });

        let chunkIdx = 0;
        for (const group of unnamedChunks.values()) {
            const id = uniqueId(`gen-${entry.kind}-${chunkIdx++}`, usedIds);
            features.push({
                id,
                name: '',
                kind: entry.kind,
                layerId: layerId(entry.kind, 'polygon'),
                geometry: { type: 'polygon', polygons: group },
                labels: [],
            });
        }
    }

    // 2. Native smooth Bézier rivers (`area-water` with finite `riverWidth`)
    rivers.forEach((river, idx) => {
        const id = uniqueId(`gen-${river.id}`, usedIds);
        const anchors = river.anchors.map((a, ai) => ({ ...a, id: `${id}-a${ai}` }));
        let name = '';
        let labels: FeatureLabel[] = [];
        if (idx < 2 && tryPlacePolylineLabel(river.points, '河流名称', labelBoxes, 6.5, 4, 16, false)) {
            const candidate = namePicker.pick('water');
            const placed = tryPlacePolylineLabel(river.points, candidate, labelBoxes, 6.5, 4, 16, true);
            if (placed) {
                name = candidate;
                labels = [placed];
            }
        }
        features.push({
            id,
            name,
            kind: 'area-water',
            layerId: resolveLayerId(layers, 'river'),
            riverWidth: Number(river.width.toFixed(2)),
            geometry: { type: 'bezier', anchors },
            labels,
        });
    });

    // 3. Optional continuous dual-grid planar roads (prioritized non-overlapping labels)
    const roadKindRank: Record<string, number> = {
        'road-motorway': 0,
        'road-trunk': 1,
        'road-arterial': 2,
        'road-collector': 3,
    };
    const roadLabelMap = new Map<number, { name: string; labels: FeatureLabel[] }>();
    const roadPriority = roadNetwork.roads
        .map((road, idx) => {
            let len = 0;
            for (let i = 1; i < road.points.length; i++) {
                len += Math.hypot(road.points[i].x - road.points[i - 1].x, road.points[i].y - road.points[i - 1].y);
            }
            return { idx, road, rank: roadKindRank[road.kind] ?? 4, len };
        })
        .filter(item => item.road.nameBucket !== undefined)
        .sort((a, b) => a.rank - b.rank || b.len - a.len);

    for (const item of roadPriority) {
        if (!tryPlacePolylineLabel(item.road.points, '道路名称', labelBoxes, 6.5, 4, 16, false)) continue;
        const candidateName = namePicker.pick(item.road.nameBucket!);
        const placed = tryPlacePolylineLabel(item.road.points, candidateName, labelBoxes, 6.5, 4, 16, true);
        if (placed) {
            roadLabelMap.set(item.idx, { name: candidateName, labels: [placed] });
        }
    }

    roadNetwork.roads.forEach((road, idx) => {
        const id = uniqueId(`gen-${road.id}`, usedIds);
        const anchors = road.anchors.map((a, ai) => ({ ...a, id: `${id}-a${ai}` }));
        const assigned = roadLabelMap.get(idx);
        features.push({
            id,
            name: assigned?.name ?? '',
            kind: road.kind,
            layerId: resolveLayerId(layers, 'road'),
            geometry: { type: 'bezier', anchors },
            labels: assigned?.labels ?? [],
        });
    });

    // 4. Optional MultiPolygon-clustered buildings (explicit `labels: []`)
    for (const bld of buildings) {
        const id = uniqueId(`gen-${bld.id}`, usedIds);
        features.push({
            id,
            name: '',
            kind: 'building',
            layerId: resolveLayerId(layers, 'building'),
            populationDensity: bld.populationDensity,
            geometry: { type: 'polygon', polygons: bld.polygons },
            labels: [],
        });
    }

    // 5. Place labels (reserved earlier so roads/rivers yield to city & district names)
    for (const { hub, labelKind, bucket } of reservedPlaceHubs) {
        const id = uniqueId(`gen-label-${hub.id}`, usedIds);
        features.push({
            id,
            name: '',
            kind: labelKind,
            layerId: resolveLayerId(layers, 'text'),
            geometry: {
                type: 'text',
                position: { x: Number(hub.x.toFixed(2)), y: Number(hub.y.toFixed(2)) },
                text: namePicker.pick(bucket),
                rotation: 0,
            },
        });
    }

    return features;
}
