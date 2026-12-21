import { describe, expect, it } from 'vitest';
import { hitTestFeature, translateFeature } from './geometry';
import {
    defaultFeatureLabel,
    duplicateFeatureLabel,
    featureLabels,
    featureRenderBounds,
    hitTestFeatureLabel,
    labelKindForFeature,
    nameLabelBounds,
} from './labels';
import type { Feature } from './model';

const road = (): Feature => ({
    id: 'road',
    name: 'Main Street',
    kind: 'road-local',
    layerId: 'road-layer',
    geometry: {
        type: 'freeform',
        smoothing: 0,
        points: [
            { x: 0, y: 0 },
            { x: 10, y: 0 },
            { x: 10, y: 30 },
        ],
    },
});

describe('object name labels', () => {
    it('uses the length midpoint and keeps line text upright', () => {
        const label = defaultFeatureLabel(road());
        expect(label.position).toEqual({ x: 10, y: 10 });
        expect(label.rotation).toBeCloseTo(90);
        const reversed = road();
        if (reversed.geometry.type === 'freeform') reversed.geometry.points.reverse();
        expect(Math.abs(defaultFeatureLabel(reversed).rotation)).toBeCloseTo(90);
        expect(labelKindForFeature(road())).toBe('road-collector');
        expect(labelKindForFeature({ ...road(), kind: 'road-trunk' })).toBe('road-arterial');
        expect(labelKindForFeature({ ...road(), kind: 'road-motorway' })).toBe('road-arterial');
    });
    it('places an area name inside a concave region, outside holes', () => {
        const feature: Feature = {
            ...road(),
            kind: 'building',
            geometry: {
                type: 'polygon',
                polygons: [
                    [
                        [
                            [0, 0],
                            [30, 0],
                            [30, 30],
                            [0, 30],
                        ],
                        [
                            [5, 5],
                            [25, 5],
                            [25, 25],
                            [5, 25],
                        ],
                    ],
                ],
            },
        };
        expect(hitTestFeature(feature, defaultFeatureLabel(feature).position, 0)).toBe(true);
        const position = defaultFeatureLabel(feature).position;
        expect(position.x < 5 || position.x > 25 || position.y < 5 || position.y > 25).toBe(true);
    });
    it('copies independent positions, preserves deleted defaults and moves explicit names with objects', () => {
        const feature = road();
        feature.labels = duplicateFeatureLabel(feature);
        expect(feature.labels).toHaveLength(2);
        expect(feature.labels[0].position).not.toBe(feature.labels[1].position);
        const moved = translateFeature(feature, 100, 200);
        expect(moved.labels![0].position).toEqual({ x: 110, y: 210 });
        expect(feature.labels[0].position).toEqual({ x: 10, y: 10 });
        expect(featureRenderBounds(moved).maxY).toBeGreaterThan(218);
        feature.labels = [];
        expect(featureLabels(feature)).toEqual([]);
        expect(duplicateFeatureLabel(feature)).toHaveLength(1);
    });
    it('hits the outer Chinese characters and reserves their full width across tile edges', () => {
        const feature = road();
        feature.name = '中文建筑名称'.repeat(4);
        feature.labels = [{ id: 'chinese', position: { x: 100, y: 100 }, rotation: 0 }];
        const rightCharacter = { x: 100 + (Array.from(feature.name).length * 4) / 2 - 1, y: 100 };
        expect(hitTestFeatureLabel(feature, rightCharacter)?.id).toBe('chinese');
        const bounds = nameLabelBounds(feature)!;
        // Full-em glyphs at the supported 4× label size extend into the next tile.
        expect(bounds.maxX).toBeGreaterThan(256);
        expect(bounds.maxX - bounds.minX).toBeGreaterThanOrEqual(Array.from(feature.name).length * 16);
        feature.labels[0].rotation = 90;
        const below = { x: 100, y: rightCharacter.x };
        expect(hitTestFeatureLabel(feature, below)?.id).toBe('chinese');
        feature.name = '商场🏢';
        feature.labels[0].rotation = 0;
        expect(hitTestFeatureLabel(feature, { x: 105, y: 100 })?.id).toBe('chinese');
    });

    it('hits visible names separately from geometry and ignores empty names', () => {
        const feature = road();
        feature.labels = [{ id: 'copy', position: { x: 100, y: 100 }, rotation: 30 }];
        expect(hitTestFeatureLabel(feature, { x: 100, y: 100 })?.id).toBe('copy');
        expect(hitTestFeature(feature, { x: 100, y: 100 }, 0)).toBe(false);
        feature.name = '';
        expect(hitTestFeatureLabel(feature, { x: 100, y: 100 })).toBeUndefined();
    });
});
