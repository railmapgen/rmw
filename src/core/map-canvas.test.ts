import { describe, expect, it } from 'vitest';
import {
    classifyWheelGesture,
    WHEEL_GESTURE_LOCK_MS,
    type WheelGestureInput,
    type WheelGestureState,
} from './map-canvas';

const emptyState: WheelGestureState = { lastKind: null, lastAt: -Infinity };

const wheelEvent = (overrides: Partial<WheelGestureInput> = {}): WheelGestureInput => ({
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
});

describe('classifyWheelGesture', () => {
    it('classifies macOS notched mouse wheel fixed-point deltas as wheel-zoom', () => {
        expect(classifyWheelGesture(wheelEvent({ deltaY: -4.000244140625, wheelDeltaY: 12 }), emptyState, 1000)).toBe(
            'wheel-zoom'
        );
        expect(classifyWheelGesture(wheelEvent({ deltaY: 10.0006103515625, wheelDeltaY: -30 }), emptyState, 1000)).toBe(
            'wheel-zoom'
        );
        expect(
            classifyWheelGesture(wheelEvent({ deltaY: 21.00128173828125, wheelDeltaY: -63 }), emptyState, 1000)
        ).toBe('wheel-zoom');
        // Without legacy wheelDeltaY (e.g. Firefox or synthetic event)
        expect(classifyWheelGesture(wheelEvent({ deltaY: -4.000244140625 }), emptyState, 1000)).toBe('wheel-zoom');
    });

    it('classifies Windows/Linux mouse wheels with 120-unit wheelDeltaY as wheel-zoom at any DPI or line setting', () => {
        // 100% DPI, 3 lines
        expect(classifyWheelGesture(wheelEvent({ deltaY: -100, wheelDeltaY: 120 }), emptyState, 1000)).toBe(
            'wheel-zoom'
        );
        // 125% DPI, 3 lines
        expect(
            classifyWheelGesture(wheelEvent({ deltaY: -80.00000762939453, wheelDeltaY: 120 }), emptyState, 1000)
        ).toBe('wheel-zoom');
        // 150% DPI, 3 lines
        expect(
            classifyWheelGesture(wheelEvent({ deltaY: 66.66666412353516, wheelDeltaY: -120 }), emptyState, 1000)
        ).toBe('wheel-zoom');
        // 100% DPI, 1 line (< 40px and non-integer)
        expect(
            classifyWheelGesture(wheelEvent({ deltaY: -33.33333206176758, wheelDeltaY: 120 }), emptyState, 1000)
        ).toBe('wheel-zoom');
        // macOS 1.0 tick / discrete wheel driver
        expect(classifyWheelGesture(wheelEvent({ deltaY: 40, wheelDeltaY: -120 }), emptyState, 1000)).toBe(
            'wheel-zoom'
        );
    });

    it('classifies non-pixel deltaMode events as wheel-zoom', () => {
        expect(classifyWheelGesture(wheelEvent({ deltaY: -3, deltaMode: 1 }), emptyState, 1000)).toBe('wheel-zoom');
        expect(classifyWheelGesture(wheelEvent({ deltaY: 1, deltaMode: 2 }), emptyState, 1000)).toBe('wheel-zoom');
    });

    it('classifies macOS and Windows trackpad two-finger scroll as trackpad-pan', () => {
        // Horizontal or diagonal trackpad scroll
        expect(classifyWheelGesture(wheelEvent({ deltaX: 5, deltaY: 12, wheelDeltaY: -36 }), emptyState, 1000)).toBe(
            'trackpad-pan'
        );
        // macOS purely vertical slow & fast trackpad scroll (exact -3x integer ratio)
        expect(classifyWheelGesture(wheelEvent({ deltaY: 4, wheelDeltaY: -12 }), emptyState, 1000)).toBe(
            'trackpad-pan'
        );
        expect(classifyWheelGesture(wheelEvent({ deltaY: 50, wheelDeltaY: -150 }), emptyState, 1000)).toBe(
            'trackpad-pan'
        );
        // macOS trackpad at 125% browser zoom
        expect(classifyWheelGesture(wheelEvent({ deltaY: 2.4, wheelDeltaY: -9 }), emptyState, 1000)).toBe(
            'trackpad-pan'
        );
        // Windows Precision Touchpad purely vertical scroll
        expect(classifyWheelGesture(wheelEvent({ deltaY: 5, wheelDeltaY: -6 }), emptyState, 1000)).toBe('trackpad-pan');
        expect(classifyWheelGesture(wheelEvent({ deltaY: 4.8, wheelDeltaY: -6 }), emptyState, 1000)).toBe(
            'trackpad-pan'
        );
        // Firefox trackpad (no wheelDeltaY)
        expect(classifyWheelGesture(wheelEvent({ deltaY: 8 }), emptyState, 1000)).toBe('trackpad-pan');
    });

    it('locks active wheel-zoom and trackpad-pan gestures briefly without cross-flipping', () => {
        // Mouse wheel burst stays wheel-zoom even if an accelerated tick lands on an integer binary fraction like 20
        const zoomState: WheelGestureState = { lastKind: 'wheel-zoom', lastAt: 1000 };
        expect(
            classifyWheelGesture(
                wheelEvent({ deltaY: -20, wheelDeltaY: 60 }),
                zoomState,
                1000 + WHEEL_GESTURE_LOCK_MS - 1
            )
        ).toBe('wheel-zoom');
        // After lock expires, integer -3x event classifies as trackpad-pan again
        expect(
            classifyWheelGesture(wheelEvent({ deltaY: -20, wheelDeltaY: 60 }), zoomState, 1000 + WHEEL_GESTURE_LOCK_MS)
        ).toBe('trackpad-pan');
        // Explicit horizontal scroll immediately breaks out of wheel-zoom lock
        expect(classifyWheelGesture(wheelEvent({ deltaX: 3, deltaY: 4, wheelDeltaY: -12 }), zoomState, 1050)).toBe(
            'trackpad-pan'
        );

        // Active trackpad pan stays trackpad-pan even if a vertical swipe frame hits deltaY=40 / wheelDeltaY=-120
        const panState: WheelGestureState = { lastKind: 'trackpad-pan', lastAt: 1000 };
        expect(classifyWheelGesture(wheelEvent({ deltaY: 40, wheelDeltaY: -120 }), panState, 1050)).toBe(
            'trackpad-pan'
        );
    });

    it('classifies ctrl/meta wheel events as pinch-zoom regardless of lock state', () => {
        const panState: WheelGestureState = { lastKind: 'trackpad-pan', lastAt: 1000 };
        expect(classifyWheelGesture(wheelEvent({ deltaY: -10, ctrlKey: true }), panState, 1020)).toBe('pinch-zoom');
        expect(classifyWheelGesture(wheelEvent({ deltaY: -10, metaKey: true }), panState, 1020)).toBe('pinch-zoom');
    });
});
