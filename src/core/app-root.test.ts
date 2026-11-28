import { describe, expect, it } from 'vitest';
import {
    clampSidebarSplit,
    DEFAULT_SIDEBAR_SPLIT,
    SIDEBAR_SPLIT_MAX_RATIO,
    SIDEBAR_SPLIT_MIN_HEIGHT,
    SIDEBAR_SPLIT_MIN_RATIO,
    sidebarSplitBounds,
} from './app-root';

describe('sidebar split bounds and clamping', () => {
    it('falls back to ratio bounds when sidebar height is unavailable', () => {
        expect(sidebarSplitBounds()).toEqual({ min: SIDEBAR_SPLIT_MIN_RATIO, max: SIDEBAR_SPLIT_MAX_RATIO });
        expect(sidebarSplitBounds(0)).toEqual({ min: SIDEBAR_SPLIT_MIN_RATIO, max: SIDEBAR_SPLIT_MAX_RATIO });
        expect(clampSidebarSplit(0.05)).toBe(SIDEBAR_SPLIT_MIN_RATIO);
        expect(clampSidebarSplit(0.95)).toBe(SIDEBAR_SPLIT_MAX_RATIO);
        expect(clampSidebarSplit(Number.NaN)).toBe(DEFAULT_SIDEBAR_SPLIT);
    });

    it('enforces minimum panel heights on typical desktop viewports', () => {
        expect(sidebarSplitBounds(800, SIDEBAR_SPLIT_MIN_HEIGHT)).toEqual({ min: 0.2, max: 0.8 });
        expect(clampSidebarSplit(0.1, 800)).toBe(0.2);
        expect(clampSidebarSplit(0.9, 800)).toBe(0.8);
        expect(clampSidebarSplit(0.55, 800)).toBe(0.55);
    });

    it('caps split ratios on very tall sidebars and centers when height is tighter than both minimums', () => {
        expect(sidebarSplitBounds(2000, SIDEBAR_SPLIT_MIN_HEIGHT)).toEqual({
            min: SIDEBAR_SPLIT_MIN_RATIO,
            max: SIDEBAR_SPLIT_MAX_RATIO,
        });
        expect(sidebarSplitBounds(300, SIDEBAR_SPLIT_MIN_HEIGHT)).toEqual({ min: 0.5, max: 0.5 });
        expect(clampSidebarSplit(0.75, 300)).toBe(0.5);
    });
});
