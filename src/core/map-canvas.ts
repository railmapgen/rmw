import { cubicSegments, resolveBezierAnchors, simplifyPoints } from './geometry';
import { categoryOf } from './model';
import type {
    Anchor,
    CurveMode,
    Feature,
    FeatureKind,
    FreeformPoint,
    Geometry,
    Point,
    Project,
    Tile,
    View,
} from './model';
import { parallelRoute, type ParallelSnapResult } from './parallel-snapping';
import type { SnapResult } from './snapping';

export type Draft = {
    feature: Feature;
    continuation?: LineContinuationSnap;
    points?: Point[];
    parallelPoints?: Point[];
    parallelSnaps?: Record<string, ParallelSnapResult>;
    placements?: number[];
};
export type LineContinuationSnap = {
    type: 'continuation';
    point: Point;
    feature: Feature;
    end: 'start' | 'end';
};
export type CanvasSnapResult = SnapResult | ParallelSnapResult | LineContinuationSnap;

type LineGeometry = Extract<Geometry, { type: 'bezier' | 'freeform' }>;

function isLineGeometry(geometry: Geometry): geometry is LineGeometry {
    return geometry.type === 'bezier' || geometry.type === 'freeform';
}

function linePoints(geometry: LineGeometry): Point[] {
    return geometry.type === 'bezier' ? geometry.anchors : geometry.points;
}

export function snapLineContinuation(
    point: Point,
    features: Feature[],
    tolerance: number,
    isEligible: (point: Point) => boolean = () => true
): LineContinuationSnap | null {
    if (!Number.isFinite(tolerance) || tolerance <= 0) return null;
    let result: LineContinuationSnap | null = null;
    let nearest = tolerance;
    for (const feature of features) {
        if (!isLineGeometry(feature.geometry)) continue;
        const points = linePoints(feature.geometry);
        if (points.length < 2) continue;
        const first = points[0];
        const last = points[points.length - 1];
        if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-8) continue;
        for (const [end, endpoint] of [
            ['start', first],
            ['end', last],
        ] as const) {
            const distance = Math.hypot(point.x - endpoint.x, point.y - endpoint.y);
            if (distance <= nearest && isEligible(endpoint)) {
                nearest = distance;
                result = { type: 'continuation', point: { x: endpoint.x, y: endpoint.y }, feature, end };
            }
        }
    }
    return result;
}

function toLineAnchors(geometry: LineGeometry, createId: () => string): Anchor[] {
    if (geometry.type === 'bezier') return resolveBezierAnchors(geometry.anchors);
    const segments = cubicSegments(geometry);
    return geometry.points.map(({ x, y }, i) => {
        const incoming = segments[i - 1]?.c2;
        const outgoing = segments[i]?.c1;
        return {
            x,
            y,
            id: createId(),
            auto: false,
            in: incoming ? { x: incoming.x - x, y: incoming.y - y } : { x: 0, y: 0 },
            out: outgoing ? { x: outgoing.x - x, y: outgoing.y - y } : { x: 0, y: 0 },
            mode: 'corner',
        };
    });
}

function joinFreeformLines(
    source: Extract<LineGeometry, { type: 'freeform' }>,
    extension: Extract<LineGeometry, { type: 'freeform' }>,
    end: LineContinuationSnap['end']
): LineGeometry {
    if (end === 'end') return { ...source, points: [...source.points, ...extension.points.slice(1)] };
    // A flag marks the incoming segment, so it moves to the other endpoint when reversing.
    const prefix = extension.points
        .map(({ x, y }, i) => {
            const linear = extension.points[i + 1]?.linear;
            return linear === undefined ? { x, y } : { x, y, linear };
        })
        .reverse();
    return { ...source, points: [...prefix, ...source.points.slice(1)] };
}

export function materializeLineContinuation(draft: Draft, createId: (index: number) => string): Feature {
    const { feature, continuation } = draft;
    if (!continuation) return feature;
    const source = continuation.feature.geometry;
    const extension = feature.geometry;
    if (!isLineGeometry(source) || !isLineGeometry(extension)) return feature;
    if (linePoints(extension).length < 2) return { ...feature, geometry: source };
    const { end } = continuation;
    if (source.type === 'freeform' && extension.type === 'freeform' && source.smoothing === extension.smoothing)
        return { ...feature, geometry: joinFreeformLines(source, extension, end) };

    let index = 0;
    const nextId = () => createId(index++);
    const original = toLineAnchors(source, nextId);
    const added = toLineAnchors(extension, nextId);
    const atStart = end === 'start';
    const joining = original[atStart ? 0 : original.length - 1];
    // Resolve each side before joining and freeze the shared handles so the newly
    // adjacent points can't change the curve already drawn on either side.
    const shared: Anchor = {
        ...joining,
        auto: false,
        ...(atStart ? { in: added[0].out } : { out: added[0].out }),
    };
    const anchors = atStart
        ? [
              ...added
                  .slice(1)
                  .reverse()
                  .map(anchor => ({ ...anchor, in: anchor.out, out: anchor.in })),
              shared,
              ...original.slice(1),
          ]
        : [...original.slice(0, -1), shared, ...added.slice(1)];
    return { ...feature, geometry: { type: 'bezier', anchors } };
}

export function restyleLineDraft(value: Draft, mode: CurveMode, createId: () => string): Draft {
    const geometry = value.feature.geometry;
    if (geometry.type !== 'bezier' && geometry.type !== 'freeform') return value;
    if (mode === 'freeform') {
        if (geometry.type === 'freeform') return value;
        const original = value.continuation?.feature.geometry;
        return {
            ...value,
            feature: {
                ...value.feature,
                geometry: {
                    type: 'freeform',
                    points: geometry.anchors.map(({ x, y }) => ({ x, y })),
                    smoothing: original?.type === 'freeform' ? original.smoothing : 0.65,
                },
            },
            placements: undefined,
            parallelSnaps: undefined,
        };
    }
    const smooth = mode === 'bezier';
    const points = geometry.type === 'bezier' ? geometry.anchors : geometry.points;
    const anchors = points.map<Anchor>(({ x, y }, index) => ({
        x,
        y,
        id: geometry.type === 'bezier' ? geometry.anchors[index].id : createId(),
        auto: smooth,
        in: { x: 0, y: 0 },
        out: { x: 0, y: 0 },
        mode: smooth ? 'smooth' : 'corner',
    }));
    return {
        ...value,
        feature: { ...value.feature, geometry: { type: 'bezier', anchors } },
        parallelPoints: undefined,
        parallelSnaps: undefined,
    };
}

const pointKey = (point: Point) => `${point.x},${point.y}`;

export function lastParallelSnap(value: Draft): ParallelSnapResult | undefined {
    const g = value.feature.geometry;
    const last = g.type === 'bezier' ? g.anchors.at(-1) : g.type === 'freeform' ? g.points.at(-1) : undefined;
    if (!last) return undefined;
    return value.parallelSnaps?.[g.type === 'bezier' ? g.anchors.at(-1)!.id : pointKey(last)];
}
export function rememberParallel(value: Draft, result: CanvasSnapResult | null): Draft {
    const g = value.feature.geometry;
    const last = g.type === 'bezier' ? g.anchors.at(-1) : g.type === 'freeform' ? g.points.at(-1) : undefined;
    if (!last) return value;
    const key = g.type === 'bezier' ? g.anchors.at(-1)!.id : pointKey(last);
    const parallelSnaps = { ...value.parallelSnaps };
    if (result?.type === 'parallel') parallelSnaps[key] = result;
    else delete parallelSnaps[key];
    return { ...value, parallelSnaps };
}
function followingRoute(
    value: Draft | null | undefined,
    result: CanvasSnapResult | null,
    visibleFeatures: Feature[]
): Point[] | null {
    const previous = value && lastParallelSnap(value);
    if (!value || !previous || result?.type !== 'parallel') return null;
    return parallelRoute(previous, result, visibleFeatures, value.feature);
}
interface LineAnchorOptions {
    mode: CurveMode;
    visibleFeatures: Feature[];
    draft?: Draft | null;
    createId?: (previewId: string) => string;
}

export function appendLineAnchors(
    point: Point,
    result: CanvasSnapResult | null,
    { mode, visibleFeatures, draft, createId = id => id }: LineAnchorOptions
): Anchor[] {
    const anchors = draft?.feature.geometry.type === 'bezier' ? draft.feature.geometry.anchors : [];
    const parallel = result?.type === 'parallel' ? result : null;
    const route = followingRoute(draft, result, visibleFeatures);
    if (route && anchors.length) {
        const next = [...resolveBezierAnchors(anchors)];
        next[next.length - 1] = { ...next.at(-1)!, auto: false, out: { x: 0, y: 0 } };
        for (const [index, p] of route.slice(1).entries()) {
            const last = next.at(-1)!;
            if (Math.hypot(p.x - last.x, p.y - last.y) < 1e-8) continue;
            next.push({
                ...p,
                id: createId(`preview-route-${index}`),
                auto: false,
                in: { x: 0, y: 0 },
                out: { x: 0, y: 0 },
                mode: 'corner',
            });
        }
        return next;
    }
    const positions = parallel?.leadIn ? [parallel.leadIn, point] : [point];
    const next = parallel ? [...resolveBezierAnchors(anchors)] : [...anchors];
    const previousSnap = draft && lastParallelSnap(draft);
    if (previousSnap && next.length && mode !== 'straight') {
        const last = next.at(-1)!;
        const length = Math.hypot(positions[0].x - last.x, positions[0].y - last.y) / 3;
        const forward =
            (positions[0].x - last.x) * previousSnap.direction.x +
                (positions[0].y - last.y) * previousSnap.direction.y <
            0
                ? -1
                : 1;
        next[next.length - 1] = {
            ...last,
            auto: false,
            out: {
                x: previousSnap.direction.x * length * forward,
                y: previousSnap.direction.y * length * forward,
            },
        };
    }
    for (let i = 0; i < positions.length; i++) {
        const p = positions[i],
            previous = next.at(-1);
        if (previous && Math.hypot(p.x - previous.x, p.y - previous.y) < 1e-8) continue;
        const length = previous ? Math.hypot(p.x - previous.x, p.y - previous.y) / 3 : 0;
        const handleLength =
            i + 1 < positions.length ? Math.min(length, Math.hypot(point.x - p.x, point.y - p.y) / 3) : length;
        const tangent = parallel && mode !== 'straight' ? parallel.direction : { x: 0, y: 0 };
        // A parallel span must retain its tangent when automatic anchors are resolved.
        if (parallel && !parallel.leadIn && previous && !previousSnap && mode !== 'straight')
            next[next.length - 1] = {
                ...previous,
                auto: false,
                out: { x: tangent.x * handleLength, y: tangent.y * handleLength },
            };
        next.push({
            ...p,
            id: createId(`preview-${i}`),
            auto: !parallel && mode !== 'straight',
            in: { x: -tangent.x * handleLength, y: -tangent.y * handleLength },
            out:
                parallel && i === positions.length - 1
                    ? { x: 0, y: 0 }
                    : { x: tangent.x * handleLength, y: tangent.y * handleLength },
            mode: mode === 'straight' ? 'corner' : 'smooth',
        });
    }
    return next;
}
export function appendFreehandPoints(
    value: Draft,
    point: Point,
    result: CanvasSnapResult | null,
    visibleFeatures: Feature[]
): Draft {
    const g = value.feature.geometry;
    if (g.type !== 'freeform') return value;
    const parallel = result?.type === 'parallel' ? result : null;
    const route = followingRoute(value, result, visibleFeatures);
    const leadIn = parallel?.leadIn;
    // Two collinear spans keep the smoothed freehand endpoint parallel too.
    const added: FreeformPoint[] = route
        ? route.slice(1).map(p => ({ ...p, linear: true }))
        : leadIn
          ? [leadIn, { x: (leadIn.x + point.x) / 2, y: (leadIn.y + point.y) / 2 }, point]
          : [point];
    return rememberParallel(
        {
            ...value,
            feature: { ...value.feature, geometry: { ...g, points: [...g.points, ...added] } },
            parallelPoints: [...(value.parallelPoints ?? []), ...(parallel ? added : [])],
        },
        result
    );
}

export function simplifyFreehandDraft(value: Draft, tolerance: number): Draft {
    const geometry = value.feature.geometry;
    if (geometry.type !== 'freeform') return value;
    const fixed = new Set(value.parallelPoints?.map(pointKey) ?? []);
    const points: Point[] = [];
    let start = 0;
    for (let i = 1; i < geometry.points.length; i++) {
        if (!fixed.has(pointKey(geometry.points[i])) && i !== geometry.points.length - 1) continue;
        const span = simplifyPoints(geometry.points.slice(start, i + 1), tolerance);
        points.push(...(points.length ? span.slice(1) : span));
        start = i;
    }
    return {
        ...value,
        parallelPoints: points.filter(point => fixed.has(pointKey(point))),
        feature: {
            ...value.feature,
            geometry: { ...geometry, points: points.length ? points : geometry.points },
        },
    };
}

export function polygonDraftGeometry(points: Point[], mode: CurveMode): Extract<Geometry, { type: 'polygon' }> {
    return {
        type: 'polygon',
        polygons: [[points.map(p => [p.x, p.y])]],
        ...(mode === 'bezier' ? { curve: 'bezier' } : {}),
    };
}

export function canvasTargetLayer(project: Project, solo: string | null, featureKind: FeatureKind, geometry: Geometry) {
    const category = categoryOf(featureKind, geometry);
    if (solo) return project.layers.find(l => l.id === solo && l.category === category);
    const active = project.layers.find(l => l.id === project.activeLayerId && l.category === category);
    return (
        active ??
        project.layers
            .filter(l => l.category === category)
            .sort((a, b) => a.order - b.order)
            .find(l => l.visible && !l.locked)
    );
}

export function rectangleSelection(a: Point, b: Point): Point[] {
    return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
}

export function fitCanvasView(tiles: Tile[], size: { width: number; height: number }): View {
    const xs = tiles.map(t => t.x),
        ys = tiles.map(t => t.y),
        left = Math.min(...xs) * 256,
        top = Math.min(...ys) * 256;
    const width = (Math.max(...xs) + 1) * 256 - left,
        height = (Math.max(...ys) + 1) * 256 - top;
    return {
        x: left + width / 2,
        y: top + height / 2,
        scale: Math.min(8, Math.max(0.04, Math.min((size.width - 110) / width, (size.height - 110) / height))),
    };
}

export function isInteractiveTarget(target: EventTarget | null) {
    return (
        target instanceof HTMLElement &&
        !!target.closest('input,textarea,select,button,a,[role="button"],[contenteditable="true"]')
    );
}

export function isTextEntryTarget(target: EventTarget | null) {
    return (
        target instanceof HTMLElement &&
        !!target.closest(
            'input:not([type="checkbox"], [type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="listbox"]'
        )
    );
}

export function keyboardPanView(view: View, keys: ReadonlySet<string>, pixels: number): View {
    const x = Number(keys.has('d')) - Number(keys.has('a'));
    const y = Number(keys.has('s')) - Number(keys.has('w'));
    if (!x && !y) return view;
    const distance = pixels / (view.scale * Math.hypot(x, y));
    return { ...view, x: view.x + x * distance, y: view.y + y * distance };
}

export type WheelGestureKind = 'pinch-zoom' | 'trackpad-pan' | 'wheel-zoom';

export interface WheelGestureInput {
    deltaX: number;
    deltaY: number;
    deltaMode: number;
    ctrlKey: boolean;
    metaKey: boolean;
    wheelDeltaX?: number;
    wheelDeltaY?: number;
    wheelDelta?: number;
}

export interface WheelGestureState {
    lastKind: 'trackpad-pan' | 'wheel-zoom' | null;
    lastAt: number;
}

export const TRACKPAD_PAN_LOCK_MS = 180;
export const WHEEL_GESTURE_LOCK_MS = TRACKPAD_PAN_LOCK_MS;
const MIN_VIEW_SCALE = 0.04;
const MAX_VIEW_SCALE = 32;

const normalizeWheelDelta = (delta: number, deltaMode: number) =>
    deltaMode === 1 ? delta * 16 : deltaMode === 2 ? delta * 100 : delta;

const getLegacyWheelDeltaY = (event: WheelGestureInput): number | undefined => {
    if (typeof event.wheelDeltaY === 'number' && Number.isFinite(event.wheelDeltaY) && event.wheelDeltaY !== 0) {
        return event.wheelDeltaY;
    }
    if (typeof event.wheelDelta === 'number' && Number.isFinite(event.wheelDelta) && event.wheelDelta !== 0) {
        return event.wheelDelta;
    }
    return undefined;
};

const isMacMouseWheelFixedPointDelta = (deltaY: number): boolean => {
    const absY = Math.abs(deltaY);
    if (absY < 3.9 || Number.isInteger(deltaY)) return false;
    // macOS encodes coarse mouse-wheel detents as 16.16 fixed-point ticks scaled by 40px
    // (e.g. 0.1 -> 4.000244140625, 0.25 -> 10.0006103515625, 0.525 -> 21.00128173828125).
    return Math.abs(deltaY - Math.round(deltaY)) < 0.02;
};

/**
 * Classifies wheel events across trackpad pinch-zoom (ctrl/meta + wheel),
 * trackpad two-finger pan, and discrete mouse-wheel zoom across macOS, Windows,
 * and Linux browsers.
 */
export function classifyWheelGesture(
    event: WheelGestureInput,
    state: WheelGestureState,
    now: number
): WheelGestureKind {
    if (event.ctrlKey || event.metaKey) return 'pinch-zoom';
    if (event.deltaMode !== 0) return 'wheel-zoom';
    if (event.deltaX !== 0 || (typeof event.wheelDeltaX === 'number' && event.wheelDeltaX !== 0)) {
        return 'trackpad-pan';
    }
    if (state.lastKind && now - state.lastAt < WHEEL_GESTURE_LOCK_MS) {
        return state.lastKind;
    }

    const absY = Math.abs(event.deltaY);
    if (absY === 0) return 'wheel-zoom';

    const wheelDeltaY = getLegacyWheelDeltaY(event);
    if (wheelDeltaY !== undefined) {
        // Discrete notched mouse wheels on Windows/Linux (including HiDPI/1-line settings)
        // and many macOS mice report wheelDeltaY in exact multiples of 120.
        if (wheelDeltaY % 120 === 0) return 'wheel-zoom';

        // macOS Blink/WebKit trackpads report exact integer pixel deltas with
        // wheelDeltaY === deltaY * -3 (120 / 40px per line step).
        if (Number.isInteger(event.deltaY) && wheelDeltaY === event.deltaY * -3) {
            return 'trackpad-pan';
        }

        // macOS Blink/WebKit notched mouse wheels report 16.16 fixed-point deltas
        // (e.g. ±4.000244140625) with integer wheelDeltaY ≈ -3 * deltaY.
        if (
            !Number.isInteger(event.deltaY) &&
            absY >= 3.9 &&
            Math.abs(wheelDeltaY + event.deltaY * 3) / Math.abs(wheelDeltaY) < 0.005
        ) {
            return 'wheel-zoom';
        }

        // Windows Precision Touchpads and zoomed macOS trackpads emit small pixel
        // deltas whose wheelDeltaY is not a multiple of 120.
        if (absY < 40) return 'trackpad-pan';
        return 'wheel-zoom';
    }

    if (isMacMouseWheelFixedPointDelta(event.deltaY)) return 'wheel-zoom';
    if (absY < 40) return 'trackpad-pan';
    return 'wheel-zoom';
}

export function applyWheelGesture(
    view: View,
    gesture: WheelGestureKind,
    event: WheelGestureInput,
    pointer: Point,
    viewportSize: { width: number; height: number }
): View {
    if (gesture === 'trackpad-pan') {
        const dx = normalizeWheelDelta(event.deltaX, event.deltaMode);
        const dy = normalizeWheelDelta(event.deltaY, event.deltaMode);
        return {
            ...view,
            x: view.x + dx / view.scale,
            y: view.y + dy / view.scale,
        };
    }
    const isTrackpadPinch = gesture === 'pinch-zoom' && event.deltaMode === 0 && event.ctrlKey;
    const rawDelta = normalizeWheelDelta(event.deltaY, event.deltaMode);
    const delta = isTrackpadPinch ? Math.max(-60, Math.min(60, rawDelta)) : rawDelta;
    const sensitivity = isTrackpadPinch ? 0.01 : 0.0015;
    const scale = Math.min(MAX_VIEW_SCALE, Math.max(MIN_VIEW_SCALE, view.scale * Math.exp(-delta * sensitivity)));
    const worldX = (pointer.x - viewportSize.width / 2) / view.scale + view.x;
    const worldY = (pointer.y - viewportSize.height / 2) / view.scale + view.y;
    return {
        x: worldX - (pointer.x - viewportSize.width / 2) / scale,
        y: worldY - (pointer.y - viewportSize.height / 2) / scale,
        scale,
    };
}

export function computePinchView(
    initial: { a: Point; b: Point; view: View },
    a: Point,
    b: Point,
    viewportSize: { width: number; height: number }
): View {
    const startDistance = Math.max(16, Math.hypot(initial.a.x - initial.b.x, initial.a.y - initial.b.y));
    const currentDistance = Math.hypot(a.x - b.x, a.y - b.y);
    const scale = Math.min(
        MAX_VIEW_SCALE,
        Math.max(MIN_VIEW_SCALE, (initial.view.scale * currentDistance) / startDistance)
    );
    const fromX = (initial.a.x + initial.b.x) / 2;
    const fromY = (initial.a.y + initial.b.y) / 2;
    const toX = (a.x + b.x) / 2;
    const toY = (a.y + b.y) / 2;
    const centerX = (fromX - viewportSize.width / 2) / initial.view.scale + initial.view.x;
    const centerY = (fromY - viewportSize.height / 2) / initial.view.scale + initial.view.y;
    return {
        x: centerX - (toX - viewportSize.width / 2) / scale,
        y: centerY - (toY - viewportSize.height / 2) / scale,
        scale,
    };
}
