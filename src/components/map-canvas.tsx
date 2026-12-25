import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { MdAutoAwesome } from 'react-icons/md';
import {
    FeatureIndex,
    combinePolygons,
    geometryPath,
    hitTestFeature,
    polygonGeometry,
    resolveBezierAnchors,
    translateFeature,
    withAutomaticCurvature,
} from '../core/geometry';
import {
    categoryOf,
    DEFAULT_POPULATION_DENSITY,
    isOwned,
    sortedFeatures,
    uid,
    WORLD_ORIGIN,
    type CurveMode,
    type Feature,
    type FeatureKind,
    type Geometry,
    type Point,
    type PopulationDensity,
    type Project,
    type Tool,
    type View,
} from '../core/model';
import { TileRenderer } from '../render/tile-renderer';
import { PREVIEW_STYLE_CSS, renderFeatureMarkup, renderFeatureLabelsMarkup } from '../render/svg';
import { featureLabels, featureRenderBounds, hitTestFeatureLabel } from '../core/labels';
import { snapPoint } from '../core/snapping';
import { parallelRoute, parallelSnapRadius, snapParallel } from '../core/parallel-snapping';
import { paintBuildings, type BrushDensity, type BrushSize } from '../core/building-brush';
import { featuresInSelection, type SelectionMode } from '../core/selection';
import { blockGridPath } from '../core/map-grid';
import { mapScale } from '../core/map-scale';
import {
    appendFreehandPoints,
    appendLineAnchors,
    applyWheelGesture,
    canvasTargetLayer,
    classifyWheelGesture,
    computePinchView,
    fitCanvasView,
    isInteractiveTarget,
    isTextEntryTarget,
    keyboardPanView,
    lastParallelSnap,
    materializeLineContinuation,
    polygonDraftGeometry,
    rectangleSelection,
    rememberParallel,
    restyleLineDraft,
    simplifyFreehandDraft,
    snapLineContinuation,
    type CanvasSnapResult,
    type WheelGestureState,
    type Draft,
} from '../core/map-canvas';
import { insertCanvasNode, removeCanvasNode } from '../core/map-canvas-nodes';

export interface CanvasActions {
    finish(): void;
    cancel(): void;
    removePoint(): void;
    insertPoint(): void;
    undoDraft(): boolean;
    resume(): void;
    fit(): void;
}
interface Props {
    project: Project;
    view?: View;
    tool: Tool;
    kind: FeatureKind;
    mode: CurveMode;
    snapEnabled?: boolean;
    keyboardPanEnabled?: boolean;
    buildingMode?: 'outline' | 'brush';
    populationDensity?: PopulationDensity;
    buildingSize?: BrushSize;
    brushSize?: BrushSize;
    brushDensity?: BrushDensity;
    solo: string | null;
    selectedId: string | null;
    selectedIds?: string[];
    selectionMode?: SelectionMode;
    nodeIndex: number | null;
    polygonOp: 'new' | 'union' | 'difference';
    onSelect: (id: string | null) => void;
    onSelectMany?: (ids: string[]) => void;
    onNode: (index: number | null) => void;
    onDraft: (active: boolean) => void;
    onContinue?: (kind: FeatureKind) => void;
    onOpenGenerator?: () => void;
    onMessage: (text: string) => void;
    onCommit: (change: (draft: Project) => void) => void;
    onView: (view: View) => void;
}
interface Drag {
    type:
        | 'pan'
        | 'move'
        | 'node'
        | 'pen-point'
        | 'freehand'
        | 'label'
        | 'finish'
        | 'name-label'
        | 'brush'
        | 'select-box'
        | 'select-lasso'
        | 'group-move';
    screen: Point;
    world: Point;
    view: View;
    feature?: Feature;
    index?: number;
    poly?: number;
    ring?: number;
    button?: number;
    labelId?: string;
    features?: Feature[];
}
const GUIDE_COLOR = 'var(--mantine-primary-color-filled, #12b8cb)';
const CONTINUATION_COLOR = '#2563eb';
const KEYBOARD_PAN_KEYS = new Set(['w', 'a', 's', 'd']);
const KEYBOARD_PAN_STEP = 24;
const KEYBOARD_PAN_HOLD_DELAY = 120;
const KEYBOARD_PAN_SPEED = 480;
export const MapCanvas = forwardRef<CanvasActions, Props>(function MapCanvas(props, ref) {
    const { project, tool, kind, mode, solo, selectedId, nodeIndex, onSelect, onNode, onCommit, onView, onMessage } =
        props;
    const activeView = props.view ?? project.view;
    const featureKind = tool === 'river' ? 'area-water' : tool === 'building' ? 'building' : kind;
    const lineTool = tool === 'road' || tool === 'rail' || tool === 'river';
    const populationDensity = props.populationDensity ?? DEFAULT_POPULATION_DENSITY;
    const { t, i18n } = useTranslation();
    const host = useRef<HTMLDivElement>(null),
        canvas = useRef<HTMLCanvasElement>(null),
        renderer = useRef<TileRenderer | null>(null);
    const [size, setSize] = useState({ width: 800, height: 600 });
    const scale = mapScale(activeView, Math.min(128, size.width * 0.3));
    const scaleDistance = t(scale.meters >= 1000 ? 'scaleKilometers' : 'scaleMeters', {
        distance: (scale.meters >= 1000 ? scale.meters / 1000 : scale.meters).toLocaleString(i18n?.language),
    });
    const [draft, setDraftState] = useState<Draft | null>(null),
        [hover, setHover] = useState<Point | null>(null),
        [moving, setMovingState] = useState<Feature | null>(null);
    const [snap, setSnapState] = useState<CanvasSnapResult | null>(null),
        [brushPreview, setBrushPreview] = useState<Feature[]>([]),
        [selectionPath, setSelectionPathState] = useState<Point[]>([]),
        [movingGroup, setMovingGroupState] = useState<Feature[]>([]);
    const snapRef = useRef<CanvasSnapResult | null>(null);
    const setSnap = (value: CanvasSnapResult | null) => {
        snapRef.current = value;
        setSnapState(value);
    };
    const selectionPathRef = useRef<Point[]>([]),
        movingGroupRef = useRef<Feature[]>([]);
    const setSelectionPath = (points: Point[]) => {
        selectionPathRef.current = points;
        setSelectionPathState(points);
    };
    const setMovingGroup = (features: Feature[]) => {
        movingGroupRef.current = features;
        setMovingGroupState(features);
    };
    const brush = useRef<{
        features: Feature[];
        previous: Point;
        layerId: string;
    } | null>(null);
    const draftRef = useRef<Draft | null>(null),
        movingRef = useRef<Feature | null>(null),
        drag = useRef<Drag | null>(null);
    // Pointer-up can flush a pending RAF before React renders. Keep the latest
    // gesture value synchronously, and keep React updater functions free of commits.
    const setDraft = (next: Draft | null | ((value: Draft | null) => Draft | null)) => {
        const value = typeof next === 'function' ? next(draftRef.current) : next;
        draftRef.current = value;
        setDraftState(value);
    };
    const setMoving = (value: Feature | null) => {
        movingRef.current = value;
        setMovingState(value);
    };
    const gesture = useRef<{ pointerId: number; beforeDraft: Draft | null } | null>(null);
    const pointers = useRef(new Map<number, Point>()),
        pinch = useRef<{ a: Point; b: Point; view: View } | null>(null);
    const space = useRef(false),
        raf = useRef<number | undefined>(undefined),
        latestMove = useRef<(() => void) | null>(null);
    const wheelRaf = useRef<number | undefined>(undefined),
        pendingWheelView = useRef<View | null>(null),
        pinchRaf = useRef<number | undefined>(undefined),
        pendingPinchView = useRef<View | null>(null),
        wheelGestureRef = useRef<WheelGestureState>({ lastKind: null, lastAt: -Infinity });
    const keyboardView = useRef(activeView);
    const viewRef = useRef(activeView);
    const sizeRef = useRef(size);
    const onViewRef = useRef(onView);
    useLayoutEffect(() => {
        keyboardView.current = activeView;
        viewRef.current = activeView;
    }, [activeView]);
    useLayoutEffect(() => {
        sizeRef.current = size;
    }, [size]);
    useLayoutEffect(() => {
        onViewRef.current = onView;
    }, [onView]);
    const featureById = useMemo(() => new Map(project.features.map(f => [f.id, f])), [project.features]);
    // Read selected directly from project.features so in-place fixture mutations in tests stay visible.
    const selected = selectedId ? project.features.find(f => f.id === selectedId) : undefined;
    const selectedLayer = selected ? project.layers.find(l => l.id === selected.layerId) : undefined;
    const canEditSelection =
        !!selectedLayer?.visible && !selectedLayer?.locked && (!solo || solo === selected?.layerId);
    const editable = tool === 'select' && canEditSelection;
    const selectionMode = props.selectionMode ?? 'single';
    const selectedIds = useMemo(
        () => new Set(props.selectedIds ?? (selectedId ? [selectedId] : [])),
        [props.selectedIds, selectedId]
    );
    const visibleFeatures = useMemo(() => sortedFeatures(project, solo), [project.features, project.layers, solo]);
    const selectedFeatures = useMemo(
        () => visibleFeatures.filter(feature => selectedIds.has(feature.id)),
        [visibleFeatures, selectedIds]
    );
    const multiSelection = selectedFeatures.length > 1;
    const canEditFeature = (feature: Feature) => {
        const layer = project.layers.find(item => item.id === feature.layerId);
        return !!layer?.visible && !layer.locked && (!solo || solo === feature.layerId);
    };
    const featureIndexRef = useRef<FeatureIndex | null>(null);
    const prevFeaturesRef = useRef<Feature[] | null>(null);
    const prevFeatureMapRef = useRef<Map<string, Feature>>(new Map());
    const featureIndex = useMemo(() => {
        if (!featureIndexRef.current) {
            featureIndexRef.current = new FeatureIndex(project.features, featureRenderBounds);
            prevFeaturesRef.current = project.features;
            prevFeatureMapRef.current = featureById;
            return featureIndexRef.current;
        }
        const index = featureIndexRef.current;
        if (prevFeaturesRef.current === project.features) return index;
        const prevMap = prevFeatureMapRef.current;
        const changedIds: string[] = [];
        const removedIds: string[] = [];
        for (const feature of project.features) {
            if (prevMap.get(feature.id) !== feature) changedIds.push(feature.id);
        }
        for (const id of prevMap.keys()) {
            if (!featureById.has(id)) removedIds.push(id);
        }
        index.sync(project.features, changedIds, removedIds);
        prevFeaturesRef.current = project.features;
        prevFeatureMapRef.current = featureById;
        return index;
    }, [project.features, featureById]);
    const order = useMemo(() => new Map(visibleFeatures.map((f, i) => [f.id, i])), [visibleFeatures]);
    const world = (p: Point, view = activeView): Point => ({
        x: (p.x - size.width / 2) / view.scale + view.x,
        y: (p.y - size.height / 2) / view.scale + view.y,
    });
    const screen = (p: Point): Point => ({
        x: (p.x - activeView.x) * activeView.scale + size.width / 2,
        y: (p.y - activeView.y) * activeView.scale + size.height / 2,
    });
    const pointer = (e: { clientX: number; clientY: number }): Point => {
        const b = host.current!.getBoundingClientRect();
        return { x: e.clientX - b.left, y: e.clientY - b.top };
    };
    useEffect(() => {
        const element = host.current!;
        const observer = new ResizeObserver(([entry]) =>
            setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        renderer.current = new TileRenderer();
        return () => {
            renderer.current?.dispose();
            renderer.current = null;
        };
    }, []);
    const editingKey = JSON.stringify(
        movingGroup.length
            ? movingGroup.map(feature => feature.id)
            : moving
              ? [moving.id]
              : draft && featureById.has(draft.feature.id)
                ? [draft.feature.id]
                : []
    );
    useEffect(() => {
        if (canvas.current)
            void renderer.current
                ?.draw(
                    canvas.current,
                    project,
                    activeView,
                    size.width,
                    size.height,
                    solo,
                    editingKey !== '[]' ? new Set<string>(JSON.parse(editingKey)) : undefined
                )
                .catch(e => onMessage(String(e)));
    }, [project, activeView, size, solo, editingKey, onMessage]);
    useEffect(() => props.onDraft(!!draft || !!brushPreview.length), [!!draft, !!brushPreview.length]);
    useEffect(() => {
        discardMove();
        setDraft(null);
        setMoving(null);
        setMovingGroup([]);
        setSelectionPath([]);
        drag.current = null;
        gesture.current = null;
        pointers.current.clear();
        pinch.current = null;
        brush.current = null;
        setBrushPreview([]);
        setSnap(null);
        onNode(null);
    }, [project.projectId]);
    useEffect(() => {
        const keys = new Set<string>();
        let frame: number | undefined;
        let moveFrom: number | undefined;
        const stopKeyboardPan = () => {
            keys.clear();
            if (frame !== undefined) cancelAnimationFrame(frame);
            frame = undefined;
            moveFrom = undefined;
        };
        const pan = (pixels: number) => {
            if (drag.current || pinch.current) return;
            const view = keyboardView.current;
            const next = keyboardPanView(view, keys, pixels);
            if (next === view) return;
            keyboardView.current = next;
            discardMove();
            setHover(null);
            setSnap(null);
            onView(next);
        };
        const tick = (time: number) => {
            frame = undefined;
            if (!keys.size) return;
            moveFrom ??= time + KEYBOARD_PAN_HOLD_DELAY;
            if (time > moveFrom) {
                // Avoid a large jump if the browser stalls between frames.
                const elapsed = Math.min(time - moveFrom, 50);
                moveFrom = time;
                pan((KEYBOARD_PAN_SPEED * elapsed) / 1000);
            }
            if (keys.size) frame = requestAnimationFrame(tick);
        };
        const down = (e: KeyboardEvent) => {
            if (e.code === 'Space' && !isInteractiveTarget(e.target)) {
                space.current = true;
                e.preventDefault();
                return;
            }
            if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) {
                stopKeyboardPan();
                return;
            }
            const key = e.key.toLowerCase();
            if (
                props.keyboardPanEnabled === false ||
                e.defaultPrevented ||
                !KEYBOARD_PAN_KEYS.has(key) ||
                isTextEntryTarget(e.target)
            )
                return;
            e.preventDefault();
            if (e.repeat || keys.has(key)) return;
            keys.add(key);
            if (frame === undefined) frame = requestAnimationFrame(tick);
            pan(KEYBOARD_PAN_STEP);
        };
        const up = (e: KeyboardEvent) => {
            if (e.code === 'Space') space.current = false;
            if (keys.delete(e.key.toLowerCase()) && !keys.size) stopKeyboardPan();
        };
        const reset = () => {
            space.current = false;
            stopKeyboardPan();
        };
        const visibility = () => {
            if (document.hidden) reset();
        };
        const focus = (e: FocusEvent) => {
            if (isTextEntryTarget(e.target)) stopKeyboardPan();
        };
        window.addEventListener('keydown', down);
        window.addEventListener('keyup', up);
        window.addEventListener('blur', reset);
        document.addEventListener('visibilitychange', visibility);
        document.addEventListener('focusin', focus);
        return () => {
            window.removeEventListener('keydown', down);
            window.removeEventListener('keyup', up);
            window.removeEventListener('blur', reset);
            document.removeEventListener('visibilitychange', visibility);
            document.removeEventListener('focusin', focus);
            reset();
        };
    }, [project.projectId, props.keyboardPanEnabled, onView]);
    const cancel = () => {
        discardMove();
        setDraft(null);
        setMoving(null);
        setMovingGroup([]);
        setSelectionPath([]);
        clearGesture();
        setHover(null);
        brush.current = null;
        setBrushPreview([]);
        setSnap(null);
    };
    useLayoutEffect(() => {
        cancel();
    }, [tool, selectionMode]);
    const previousStyle = useRef({ featureKind, mode });
    useLayoutEffect(() => {
        const previous = previousStyle.current;
        previousStyle.current = { featureKind, mode };
        if (previous.featureKind === featureKind && previous.mode === mode) return;
        if (!draftRef.current) {
            discardMove();
            setSnap(null);
            return;
        }
        flushMove();
        if (previous.mode !== mode && drag.current?.type === 'freehand') {
            finalizeFreehand();
            drag.current = null;
        }
        const restyle = (value: Draft | null) => {
            if (!value) return null;
            const next = previous.mode === mode ? value : restyleLineDraft(value, mode, uid);
            return previous.featureKind === featureKind || next.feature.kind === featureKind
                ? next
                : { ...next, feature: { ...next.feature, kind: featureKind }, parallelSnaps: undefined };
        };
        setDraft(restyle);
        if (gesture.current) gesture.current.beforeDraft = restyle(gesture.current.beforeDraft);
        setHover(null);
        setSnap(null);
    }, [featureKind, mode]);
    useEffect(() => {
        if (!props.snapEnabled) setSnap(null);
    }, [props.snapEnabled]);
    function snapped(point: Point, excludeId?: string, parallel = false): Point {
        const tolerance = 12 / activeView.scale;
        const value = draftRef.current;
        const sourceFeature = parallel && lineTool ? value?.feature : undefined;
        const source = parallel && lineTool ? (sourceFeature ?? { kind: featureKind, riverWidth: 8 }) : undefined;
        const g = sourceFeature?.geometry;
        const previous = g?.type === 'bezier' ? g.anchors.at(-1) : g?.type === 'freeform' ? g.points.at(-1) : undefined;
        const previousSnap = value ? lastParallelSnap(value) : undefined;
        const radius = tolerance + (source ? parallelSnapRadius(source) : 0);
        const candidates = props.snapEnabled
            ? featureIndex
                  .search({
                      minX: point.x - radius,
                      minY: point.y - radius,
                      maxX: point.x + radius,
                      maxY: point.y + radius,
                  })
                  .filter(feature => feature.id !== (excludeId ?? sourceFeature?.id) && order.has(feature.id))
            : [];
        const ordinary = snapPoint(point, candidates, tolerance);
        let candidate: CanvasSnapResult | null = ordinary;
        if (source) {
            if (!value) {
                const eligible = candidates
                    .filter(feature => categoryOf(feature.kind, feature.geometry) === tool && canEditFeature(feature))
                    .sort((a, b) => order.get(a.id)! - order.get(b.id)!);
                const continuation = snapLineContinuation(point, eligible, tolerance, p => isOwned(p, project.tiles));
                if (
                    continuation &&
                    (candidate?.type !== 'vertex' ||
                        Math.hypot(point.x - continuation.point.x, point.y - continuation.point.y) <=
                            Math.hypot(point.x - candidate.point.x, point.y - candidate.point.y))
                )
                    candidate = continuation;
            }
            let parallelCandidate = snapParallel(point, candidates, tolerance, source, previous);
            if (previousSnap) {
                const following = snapParallel(
                    point,
                    candidates.filter(feature => feature.id === previousSnap.featureId),
                    tolerance,
                    source
                );
                if (
                    following &&
                    parallelRoute(previousSnap, following, candidates, source) &&
                    (!parallelCandidate ||
                        Math.hypot(point.x - following.point.x, point.y - following.point.y) <=
                            Math.hypot(point.x - parallelCandidate.point.x, point.y - parallelCandidate.point.y))
                )
                    parallelCandidate = following;
            }
            // Keep authored polygon corners easy to connect to on first placement.
            // Line endpoints also offer their nearby, width-aware parallel position.
            const polygonVertex =
                candidate === ordinary &&
                ordinary?.type === 'vertex' &&
                !previousSnap &&
                candidates.find(feature => feature.id === ordinary.featureId)?.geometry.type === 'polygon';
            if (
                parallelCandidate &&
                !polygonVertex &&
                (!candidate ||
                    Math.hypot(point.x - parallelCandidate.point.x, point.y - parallelCandidate.point.y) <
                        Math.hypot(point.x - candidate.point.x, point.y - candidate.point.y)) &&
                (!parallelCandidate.leadIn || isOwned(parallelCandidate.leadIn, project.tiles))
            )
                candidate = parallelCandidate;
        }
        const result = candidate && isOwned(candidate.point, project.tiles) ? candidate : null;
        setSnap(result);
        return result?.point ?? point;
    }
    function nameLabelAt(point: Point) {
        const tolerance = 3 / activeView.scale;
        const candidates = featureIndex
            .search({
                minX: point.x - tolerance,
                minY: point.y - tolerance,
                maxX: point.x + tolerance,
                maxY: point.y + tolerance,
            })
            .filter(feature => order.has(feature.id))
            .sort((a, b) => order.get(b.id)! - order.get(a.id)!);
        for (const feature of candidates) {
            const label = hitTestFeatureLabel(feature, point, tolerance);
            if (label) return { feature, label };
        }
        return undefined;
    }
    function hitAt(point: Point) {
        const name = nameLabelAt(point);
        if (name) return { feature: name.feature, labelId: name.label.id };
        const tolerance = 8 / activeView.scale;
        const feature = featureIndex
            .search({
                minX: point.x - tolerance,
                minY: point.y - tolerance,
                maxX: point.x + tolerance,
                maxY: point.y + tolerance,
            })
            .filter(feature => order.has(feature.id))
            .sort((a, b) => order.get(b.id)! - order.get(a.id)!)
            .find(feature => hitTestFeature(feature, point, 6 / activeView.scale));
        return feature ? { feature, labelId: undefined } : undefined;
    }
    function selectMany(ids: string[]) {
        if (props.onSelectMany) props.onSelectMany(ids);
        else onSelect(ids[0] ?? null);
        onNode(null);
    }
    function beginGroupMove(p: Point, w: Point) {
        const features = selectedFeatures.filter(canEditFeature);
        if (!features.length) return;
        drag.current = { type: 'group-move', features, screen: p, world: w, view: activeView };
        onNode(null);
    }
    function finishGroupMove() {
        const features = movingGroupRef.current;
        if (!features.length) return;
        const moved = new Map(features.map(feature => [feature.id, feature]));
        onCommit(draft => {
            draft.features = draft.features.map(feature => {
                const layer = draft.layers.find(item => item.id === feature.layerId);
                return layer?.visible && !layer.locked ? (moved.get(feature.id) ?? feature) : feature;
            });
        });
        setMovingGroup([]);
        onNode(null);
    }
    function finishSelection(d: Drag, p: Point) {
        const points = selectionPathRef.current;
        setSelectionPath([]);
        const extended = points.some(
            point => Math.hypot(point.x - d.world.x, point.y - d.world.y) * activeView.scale >= 3
        );
        if (!extended && Math.hypot(p.x - d.screen.x, p.y - d.screen.y) < 3) {
            const hit = isOwned(world(p), project.tiles) ? hitAt(world(p)) : undefined;
            selectMany(hit && canEditFeature(hit.feature) ? [hit.feature.id] : []);
            return;
        }
        const candidates = visibleFeatures.filter(canEditFeature);
        const features = featuresInSelection(candidates, points, 1 / activeView.scale, project.tiles);
        selectMany(features.map(feature => feature.id));
    }
    function paintAt(point: Point) {
        const stroke = brush.current;
        if (!stroke) return;
        const placed = paintBuildings({
            point,
            previous: stroke.previous,
            features: [...visibleFeatures, ...stroke.features],
            tiles: project.tiles,
            layerId: stroke.layerId,
            buildingSize: props.buildingSize ?? 'medium',
            brushSize: props.brushSize ?? 'medium',
            density: props.brushDensity ?? 'medium',
            populationDensity,
            ...(mode === 'bezier' ? { curve: 'bezier' as const } : {}),
        });
        stroke.features.push(...placed);
        stroke.previous = point;
        setBrushPreview([...stroke.features]);
    }
    function finishBrush() {
        const features = brush.current?.features.map(feature => ({ ...feature, populationDensity })) ?? [];
        brush.current = null;
        setBrushPreview([]);
        if (!features.length) return;
        onCommit(draft => {
            const layer = draft.layers.find(item => item.id === features[0].layerId);
            if (!layer?.visible || layer.locked) return;
            draft.features.push(...features);
            draft.activeLayerId = layer.id;
        });
        onSelect(features.at(-1)!.id);
    }
    function newFeature(geometry: Geometry): Feature | null {
        const layer = canvasTargetLayer(project, solo, featureKind, geometry);
        if (!layer || layer.locked || !layer.visible) {
            onMessage(t('lockedLayer'));
            return null;
        }
        return {
            id: uid(),
            name: '',
            kind: featureKind,
            layerId: layer.id,
            geometry,
            ...(tool === 'river' ? { riverWidth: 8 } : {}),
        };
    }
    function newLineDraft(geometry: Geometry): Draft | null {
        const match = snapRef.current;
        if (match?.type === 'continuation') {
            props.onContinue?.(match.feature.kind);
            const original = match.feature.geometry;
            return {
                feature: {
                    ...match.feature,
                    geometry:
                        geometry.type === 'freeform' && original.type === 'freeform'
                            ? { ...geometry, smoothing: original.smoothing }
                            : geometry,
                },
                continuation: match,
            };
        }
        const feature = newFeature(geometry);
        return feature ? { feature } : null;
    }
    function putFeature(feature: Feature) {
        if (feature.geometry.type === 'bezier')
            feature = {
                ...feature,
                geometry: { ...feature.geometry, anchors: resolveBezierAnchors(feature.geometry.anchors) },
            };
        onCommit(d => {
            const i = d.features.findIndex(f => f.id === feature.id);
            if (i < 0) d.features.push(feature);
            else d.features[i] = feature;
            d.activeLayerId = feature.layerId;
        });
        // Retain the active node/control after editing the current feature.
        // Selecting it again would reset the properties panel's node context.
        if (feature.id !== selectedId) onSelect(feature.id);
    }
    function finish() {
        flushMove();
        finishGroupMove();
        if (brush.current) finishBrush();
        if (drag.current?.type === 'freehand') finalizeFreehand();
        clearGesture();
        setMoving(null);
        setMovingGroup([]);
        setSelectionPath([]);
        const value = draftRef.current;
        if (!value) return;
        let feature = value.feature;
        if (value.points) {
            if (value.points.length < 3) {
                onMessage(t('regionError'));
                return;
            }
            try {
                const source = polygonDraftGeometry(value.points, mode);
                const polygons = combinePolygons([], polygonGeometry(source), 'union');
                if (!polygons.length) {
                    onMessage(t('regionError'));
                    return;
                }
                feature = {
                    ...feature,
                    geometry: mode === 'bezier' ? source : { type: 'polygon', polygons },
                    ...(feature.kind === 'building' ? { populationDensity } : {}),
                };
                if (props.polygonOp !== 'new') {
                    if (
                        !selected ||
                        selected.geometry.type !== 'polygon' ||
                        !canEditSelection ||
                        selected.kind !== feature.kind
                    ) {
                        onMessage(t('noTarget'));
                        return;
                    }
                    const result = combinePolygons(polygonGeometry(selected.geometry), polygons, props.polygonOp);
                    if (!result.length) {
                        onCommit(d => {
                            d.features = d.features.filter(f => f.id !== selected.id);
                        });
                        onSelect(null);
                        setDraft(null);
                        setHover(null);
                        return;
                    }
                    feature = { ...selected, geometry: { type: 'polygon', polygons: result } };
                }
            } catch {
                onMessage(t('regionError'));
                return;
            }
        } else if (
            (feature.geometry.type === 'bezier' && feature.geometry.anchors.length < 2) ||
            (feature.geometry.type === 'freeform' && feature.geometry.points.length < 2)
        ) {
            cancel();
            return;
        }
        if (value.continuation) {
            const source = value.continuation.feature;
            if (!project.features.includes(source) || !canEditFeature(source)) {
                cancel();
                return;
            }
            feature = materializeLineContinuation(value, uid);
        }
        putFeature(feature);
        setDraft(null);
        setHover(null);
        setSnap(null);
    }
    function removePoint() {
        const value = draftRef.current;
        if (value) {
            discardMove();
            setHover(null);
            setSnap(null);
            if (value.points) {
                if (value.points.length <= 1) cancel();
                else setDraft({ ...value, points: value.points.slice(0, -1) });
            } else if (value.feature.geometry.type === 'bezier') {
                const count = value.placements?.at(-1) ?? value.feature.geometry.anchors.length - 1;
                const anchors = value.feature.geometry.anchors.slice(0, count);
                if (!anchors.length) cancel();
                else
                    setDraft({
                        ...value,
                        placements: value.placements?.slice(0, -1),
                        feature: { ...value.feature, geometry: { type: 'bezier', anchors } },
                    });
            } else if (value.feature.geometry.type === 'freeform') {
                const geometry = value.feature.geometry;
                if (geometry.points.length <= 1) cancel();
                else
                    setDraft({
                        ...value,
                        feature: { ...value.feature, geometry: { ...geometry, points: geometry.points.slice(0, -1) } },
                        parallelPoints: value.parallelPoints?.filter(
                            point => point.x !== geometry.points.at(-1)?.x || point.y !== geometry.points.at(-1)?.y
                        ),
                    });
            }
            return;
        }
        if (!selected || !editable || nodeIndex === null) return;
        const feature = removeCanvasNode(selected, nodeIndex);
        if (!feature) return;
        putFeature(feature);
        onNode(null);
    }
    function insertPoint() {
        if (!selected || !editable || draftRef.current) return;
        const result = insertCanvasNode(selected, nodeIndex, uid);
        if (!result) return;
        putFeature(result.feature);
        onNode(result.nodeIndex);
    }
    useImperativeHandle(ref, () => ({
        finish,
        cancel,
        removePoint,
        insertPoint,
        undoDraft: () => {
            if (
                selectionPathRef.current.length ||
                movingGroupRef.current.length ||
                drag.current?.type === 'group-move'
            ) {
                cancel();
                return true;
            }
            if (brush.current) {
                cancel();
                return true;
            }
            if (!draftRef.current) return false;
            removePoint();
            return true;
        },
        resume: () => {
            if (selected?.geometry.type === 'bezier' && canEditSelection) {
                setDraft({ feature: structuredClone(selected) });
                onNode(null);
            }
        },
        fit: () => onView(fitCanvasView(project.tiles, size)),
    }));
    function discardMove() {
        if (raf.current !== undefined) {
            cancelAnimationFrame(raf.current);
            raf.current = undefined;
        }
        latestMove.current = null;
    }
    function discardPinchRaf() {
        if (pinchRaf.current !== undefined) {
            cancelAnimationFrame(pinchRaf.current);
            pinchRaf.current = undefined;
        }
        pendingPinchView.current = null;
    }
    function flushPinchRaf() {
        if (pinchRaf.current !== undefined) {
            cancelAnimationFrame(pinchRaf.current);
            pinchRaf.current = undefined;
        }
        const pending = pendingPinchView.current;
        pendingPinchView.current = null;
        if (pending) {
            viewRef.current = pending;
            keyboardView.current = pending;
            onViewRef.current(pending);
        }
    }
    function flushMove() {
        if (raf.current !== undefined) {
            cancelAnimationFrame(raf.current);
            raf.current = undefined;
        }
        const pending = latestMove.current;
        latestMove.current = null;
        pending?.();
    }
    function clearGesture() {
        discardPinchRaf();
        for (const id of pointers.current.keys()) {
            if (host.current?.hasPointerCapture?.(id)) host.current.releasePointerCapture(id);
        }
        pointers.current.clear();
        pinch.current = null;
        drag.current = null;
        gesture.current = null;
    }
    function finalizeFreehand() {
        const value = draftRef.current;
        if (value?.feature.geometry.type === 'freeform') setDraft(simplifyFreehandDraft(value, 1 / activeView.scale));
    }
    function beginPan(e: ReactPointerEvent, p: Point) {
        // A mouse button chord can interrupt a stroke without another pointerdown.
        // Keep sampled drawing points, but discard uncommitted object movement.
        flushMove();
        if (drag.current?.type === 'freehand') finalizeFreehand();
        if (brush.current) finishBrush();
        clearGesture();
        setMoving(null);
        setMovingGroup([]);
        setSelectionPath([]);
        pointers.current.set(e.pointerId, p);
        host.current?.setPointerCapture(e.pointerId);
        gesture.current = { pointerId: e.pointerId, beforeDraft: draftRef.current };
        drag.current = { type: 'pan', screen: p, world: world(p), view: activeView, button: e.button };
    }
    function start(e: ReactPointerEvent<HTMLDivElement>) {
        if ((e.target as HTMLElement).closest('[data-map-control]')) return;
        const p = pointer(e);
        if (e.button === 2) {
            e.preventDefault();
            const w = world(p);
            const visible = isOwned(w, project.tiles);
            const name = visible ? nameLabelAt(w) : undefined;
            const text = visible
                ? [...visibleFeatures]
                      .reverse()
                      .find(
                          feature =>
                              feature.geometry.type === 'text' && hitTestFeature(feature, w, 3 / activeView.scale)
                      )
                : undefined;
            const feature = name?.feature ?? text;
            if (feature && !project.layers.find(layer => layer.id === feature.layerId)?.locked) {
                onCommit(draft => {
                    const next = draft.features.find(item => item.id === feature.id);
                    if (!next) return;
                    if (name) next.labels = featureLabels(next).filter(label => label.id !== name.label.id);
                    else draft.features = draft.features.filter(item => item.id !== feature.id);
                });
                return;
            }
            beginPan(e, p);
            return;
        }
        pointers.current.set(e.pointerId, p);
        host.current?.setPointerCapture(e.pointerId);
        if (pointers.current.size === 2) {
            // The first finger might already have added an anchor or polygon vertex.
            // Restore exactly the state before this gesture, preserving earlier clicks.
            discardMove();
            discardPinchRaf();
            if (gesture.current) setDraft(gesture.current.beforeDraft);
            setSnap(null);
            setHover(null);
            gesture.current = null;
            setMoving(null);
            setMovingGroup([]);
            setSelectionPath([]);
            brush.current = null;
            setBrushPreview([]);
            drag.current = null;
            const [a, b] = [...pointers.current.values()];
            pinch.current = { a, b, view: { ...viewRef.current } };
            return;
        }
        if (pointers.current.size > 1) return;
        gesture.current = { pointerId: e.pointerId, beforeDraft: draftRef.current };
        let w = world(p);
        if (tool === 'pan' || space.current || e.button === 1) {
            drag.current = { type: 'pan', screen: p, world: w, view: activeView, button: e.button };
            return;
        }
        if (e.button !== 0) return;
        if (tool === 'select') {
            const hit = isOwned(w, project.tiles) ? hitAt(w) : undefined;
            if (multiSelection && hit && selectedIds.has(hit.feature.id)) {
                if (canEditFeature(hit.feature)) beginGroupMove(p, w);
                return;
            }
            if (selectionMode !== 'single') {
                drag.current = {
                    type: selectionMode === 'box' ? 'select-box' : 'select-lasso',
                    screen: p,
                    world: w,
                    view: activeView,
                };
                setSelectionPath(selectionMode === 'box' ? rectangleSelection(w, w) : [w]);
                return;
            }
            if (!isOwned(w, project.tiles)) {
                onSelect(null);
                onNode(null);
                return;
            }
            if (hit?.labelId) {
                onSelect(hit.feature.id);
                onNode(null);
                if (canEditFeature(hit.feature))
                    drag.current = {
                        type: 'name-label',
                        feature: hit.feature,
                        labelId: hit.labelId,
                        screen: p,
                        world: w,
                        view: activeView,
                    };
                return;
            }
            onSelect(hit?.feature.id ?? null);
            onNode(null);
            if (hit && hit.feature.id === selectedId) {
                if (canEditFeature(hit.feature))
                    drag.current = { type: 'move', feature: hit.feature, screen: p, world: w, view: activeView };
            }
            return;
        }
        w = snapped(w, undefined, true);
        if (!draftRef.current && !isOwned(w, project.tiles)) {
            onMessage(t('onOwned'));
            return;
        }
        if (tool === 'text') {
            const feature = newFeature({ type: 'text', position: w, text: t('labelDefault'), rotation: 0 });
            if (feature) drag.current = { type: 'label', feature, screen: p, world: w, view: activeView };
            return;
        }
        if (tool === 'building' && props.buildingMode === 'brush' && !draftRef.current?.points) {
            const layer = canvasTargetLayer(project, solo, 'building', { type: 'polygon', polygons: [] });
            if (!layer || layer.locked || !layer.visible) {
                onMessage(t('lockedLayer'));
                return;
            }
            brush.current = { features: [], previous: w, layerId: layer.id };
            drag.current = { type: 'brush', screen: p, world: w, view: activeView };
            paintAt(w);
            return;
        }
        if (tool === 'terrain' || tool === 'building') {
            const value = draftRef.current;
            if (value?.points) {
                if (
                    value.points.length >= 3 &&
                    Math.hypot(w.x - value.points[0].x, w.y - value.points[0].y) * activeView.scale < 14
                ) {
                    drag.current = { type: 'finish', screen: p, world: w, view: activeView };
                    return;
                }
                setDraft({ ...value, points: [...value.points, w] });
            } else {
                const feature = newFeature({ type: 'polygon', polygons: [] });
                if (feature) setDraft({ feature, points: [w] });
            }
            return;
        }
        const value = draftRef.current;
        if (mode === 'freeform') {
            const next =
                value?.feature.geometry.type === 'freeform'
                    ? appendFreehandPoints(value, w, snapRef.current, visibleFeatures)
                    : newLineDraft({ type: 'freeform', points: [w], smoothing: 0.65 });
            if (next) {
                setDraft(value ? next : rememberParallel(next, snapRef.current));
                drag.current = { type: 'freehand', screen: p, world: w, view: activeView };
            }
            return;
        }
        const lineDraft = value?.feature.geometry.type === 'bezier' ? value : null;
        const anchors = appendLineAnchors(w, snapRef.current, {
            mode,
            visibleFeatures,
            draft: lineDraft,
            createId: uid,
        });
        const geometry = { type: 'bezier' as const, anchors };
        const next = lineDraft ? { ...lineDraft, feature: { ...lineDraft.feature, geometry } } : newLineDraft(geometry);
        if (next) {
            const previousCount = value?.feature.geometry.type === 'bezier' ? value.feature.geometry.anchors.length : 0;
            const placements =
                anchors.length > previousCount ? [...(value?.placements ?? []), previousCount] : value?.placements;
            setDraft(rememberParallel({ ...next, placements }, snapRef.current));
            setHover(w);
            drag.current = {
                type: 'pen-point',
                screen: p,
                world: w,
                view: activeView,
            };
        }
    }
    function move(e: ReactPointerEvent<HTMLDivElement>) {
        const p = pointer(e);
        if ((e.buttons & 2) !== 0 && !(drag.current?.type === 'pan' && drag.current.button === 2)) {
            beginPan(e, p);
            drag.current!.button = 2;
            return;
        }
        // With another mouse button held, releasing right arrives as pointermove.
        if (e.type === 'pointermove' && e.button === 2 && !(e.buttons & 2) && drag.current?.button === 2) {
            flushMove();
            clearGesture();
            return;
        }
        if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, p);
        if (pinch.current && pointers.current.size >= 2) {
            const [a, b] = [...pointers.current.values()];
            const next = computePinchView(pinch.current, a, b, sizeRef.current);
            if (pinchRaf.current === undefined) {
                viewRef.current = next;
                keyboardView.current = next;
                onViewRef.current(next);
                pinchRaf.current = requestAnimationFrame(() => {
                    pinchRaf.current = undefined;
                    const pending = pendingPinchView.current;
                    pendingPinchView.current = null;
                    if (pending) {
                        viewRef.current = pending;
                        keyboardView.current = pending;
                        onViewRef.current(pending);
                    }
                });
            } else {
                pendingPinchView.current = next;
            }
            return;
        }
        const moveSlop = e.pointerType === 'touch' ? 6 : 2;
        latestMove.current = () => {
            const d = drag.current;
            const current = draftRef.current;
            const geometry = current?.feature.geometry;
            const awaitingContinuationStroke =
                d?.type === 'freehand' &&
                current?.continuation &&
                geometry?.type === 'freeform' &&
                geometry.points.length === 1;
            if (
                (d?.type === 'pen-point' || awaitingContinuationStroke) &&
                Math.hypot(p.x - d.screen.x, p.y - d.screen.y) < 0.5
            ) {
                setHover(d.world);
                return;
            }
            const raw = world(p);
            const shouldSnap =
                d?.type === 'node' ||
                (!d && !['select', 'pan'].includes(tool)) ||
                d?.type === 'pen-point' ||
                d?.type === 'freehand' ||
                d?.type === 'brush';
            let candidate = raw;
            if (d?.type === 'node' && d.feature) {
                const g = d.feature.geometry;
                const node =
                    g.type === 'bezier'
                        ? g.anchors[d.index!]
                        : g.type === 'freeform'
                          ? g.points[d.index!]
                          : g.type === 'polygon'
                            ? {
                                  x: g.polygons[d.poly!][d.ring!][d.index!][0],
                                  y: g.polygons[d.poly!][d.ring!][d.index!][1],
                              }
                            : g.position;
                candidate = { x: node.x + raw.x - d.world.x, y: node.y + raw.y - d.world.y };
            }
            const w = shouldSnap
                ? snapped(candidate, d?.feature?.id, !d || d.type === 'freehand' || d.type === 'pen-point')
                : raw;
            if (!shouldSnap) setSnap(null);
            // Skip hover state updates when idle (no active draft and not using building brush)
            // to avoid re-rendering the entire canvas on plain pointer movement.
            if (current !== null || (tool === 'building' && props.buildingMode === 'brush')) setHover(w);
            if (!d) return;
            if (d.type === 'label' || d.type === 'finish') return;
            if (d.type === 'pan') {
                onView({
                    ...d.view,
                    x: d.view.x - (p.x - d.screen.x) / d.view.scale,
                    y: d.view.y - (p.y - d.screen.y) / d.view.scale,
                });
                return;
            }
            if (d.type === 'select-box') {
                setSelectionPath(rectangleSelection(d.world, w));
                return;
            }
            if (d.type === 'select-lasso') {
                const points = selectionPathRef.current;
                const last = points.at(-1);
                if (!last || Math.hypot(w.x - last.x, w.y - last.y) * activeView.scale >= 2)
                    setSelectionPath([...points, w]);
                return;
            }
            if (d.type === 'group-move') {
                if (Math.hypot(p.x - d.screen.x, p.y - d.screen.y) > moveSlop)
                    setMovingGroup(
                        d.features!.map(feature => translateFeature(feature, w.x - d.world.x, w.y - d.world.y))
                    );
                else setMovingGroup([]);
                return;
            }
            // Pen gestures only place points. A held pointer never becomes a handle drag.
            if (d.type === 'pen-point') return;
            if (d.type === 'brush') {
                paintAt(w);
                return;
            }
            if (d.type === 'freehand') {
                setDraft(value => {
                    if (value?.feature.geometry.type !== 'freeform') return value;
                    const g = value.feature.geometry,
                        last = g.points.at(-1)!;
                    if (Math.hypot(w.x - last.x, w.y - last.y) * activeView.scale < 2) return value;
                    return appendFreehandPoints(value, w, snapRef.current, visibleFeatures);
                });
                return;
            }
            if (!d.feature) return;
            if (Math.hypot(p.x - d.screen.x, p.y - d.screen.y) < 0.01) return;
            const dx = w.x - d.world.x,
                dy = w.y - d.world.y;
            if (d.type === 'name-label') {
                const labels = featureLabels(d.feature).map(label =>
                    label.id === d.labelId
                        ? { ...label, position: { x: label.position.x + dx, y: label.position.y + dy } }
                        : label
                );
                setMoving({ ...d.feature, labels });
                return;
            }
            if (d.type === 'move') {
                if (Math.hypot(p.x - d.screen.x, p.y - d.screen.y) > moveSlop)
                    setMoving(translateFeature(d.feature, dx, dy));
                return;
            }
            const g = d.feature.geometry;
            let nextGeometry: Geometry;
            if (g.type === 'bezier') {
                const anchors = resolveBezierAnchors(g.anchors).map((anchor, i) =>
                    i === d.index! && d.type === 'node' ? { ...anchor, x: w.x, y: w.y } : anchor
                );
                nextGeometry = { ...g, anchors: resolveBezierAnchors(anchors) };
            } else if (g.type === 'freeform') {
                const points = g.points.map((pt, i) => (i === d.index! ? { ...pt, ...w } : pt));
                nextGeometry = { ...g, points };
            } else if (g.type === 'polygon') {
                const polygons = g.polygons.map((poly, pi) =>
                    pi === d.poly!
                        ? poly.map((ring, ri) =>
                              ri === d.ring! ? ring.map((coord, i) => (i === d.index! ? [w.x, w.y] : coord)) : ring
                          )
                        : poly
                );
                nextGeometry = { ...g, polygons };
            } else {
                nextGeometry = { ...g, position: w };
            }
            setMoving({ ...d.feature, geometry: withAutomaticCurvature(nextGeometry) });
        };
        if (raf.current === undefined)
            raf.current = requestAnimationFrame(() => {
                raf.current = undefined;
                latestMove.current?.();
                latestMove.current = null;
            });
    }
    function end(e: ReactPointerEvent<HTMLDivElement>, cancelled = false) {
        if (pinch.current || cancelled) {
            discardMove();
            if (cancelled) discardPinchRaf();
            else flushPinchRaf();
        } else {
            // Use the release coordinate as the final sample even when the browser
            // coalesces its last pointermove into the pointerup event.
            if (drag.current && drag.current.type !== 'label' && drag.current.type !== 'finish') move(e);
            flushMove();
        }
        pointers.current.delete(e.pointerId);
        if (pinch.current) {
            if (pointers.current.size === 1 && !cancelled) {
                // Seamlessly hand off the remaining touch finger to panning without jumping.
                pinch.current = null;
                const [remainingPoint] = [...pointers.current.values()];
                const v = viewRef.current;
                drag.current = {
                    type: 'pan',
                    screen: remainingPoint,
                    world: world(remainingPoint, v),
                    view: v,
                    button: 0,
                };
                return;
            }
            if (pointers.current.size < 2) pinch.current = null;
            drag.current = null;
            return;
        }
        const d = drag.current;
        drag.current = null;
        const initial = gesture.current;
        gesture.current = null;
        if (cancelled) {
            setMoving(null);
            setMovingGroup([]);
            setSelectionPath([]);
            brush.current = null;
            setBrushPreview([]);
            setSnap(null);
            setHover(null);
            if (initial) setDraft(initial.beforeDraft);
            return;
        }
        if (d?.type === 'select-box' || d?.type === 'select-lasso') {
            finishSelection(d, pointer(e));
            return;
        }
        if (d?.type === 'group-move') {
            finishGroupMove();
            return;
        }
        if (d?.type === 'brush') {
            finishBrush();
            return;
        }
        if (d?.type === 'label') {
            if (d.feature) putFeature({ ...d.feature, kind: featureKind });
            return;
        }
        if (d?.type === 'finish') {
            finish();
            return;
        }
        if (d?.type === 'freehand') {
            finalizeFreehand();
        }
        const finalFeature = movingRef.current;
        if (finalFeature) {
            putFeature(finalFeature);
            setMoving(null);
        }
    }
    function beginNode(
        e: ReactPointerEvent,
        feature: Feature,
        type: Drag['type'],
        index: number,
        poly?: number,
        ring?: number
    ) {
        if (tool !== 'select' || !canEditFeature(feature)) return;
        e.stopPropagation();
        e.preventDefault();
        if (e.button !== 0 || space.current) {
            start(e as unknown as ReactPointerEvent<HTMLDivElement>);
            return;
        }
        // A second finger on a handle still starts the canvas pinch gesture.
        if ([...pointers.current.keys()].some(id => id !== e.pointerId)) {
            start(e as unknown as ReactPointerEvent<HTMLDivElement>);
            return;
        }
        const layer = project.layers.find(item => item.id === feature.layerId);
        if (!layer?.visible || layer.locked || (solo && solo !== feature.layerId)) return;
        const p = pointer(e);
        host.current?.setPointerCapture(e.pointerId);
        pointers.current.set(e.pointerId, p);
        gesture.current = { pointerId: e.pointerId, beforeDraft: draftRef.current };
        if (multiSelection && selectedIds.has(feature.id)) {
            beginGroupMove(p, world(p));
            return true;
        }
        drag.current = {
            type,
            feature,
            index,
            poly,
            ring,
            screen: p,
            world: world(p),
            view: activeView,
        };
        if (poly !== undefined && ring !== undefined && feature.geometry.type === 'polygon') {
            let offset = 0;
            feature.geometry.polygons.forEach((polygon, pi) =>
                polygon.forEach((points, ri) => {
                    if (pi < poly || (pi === poly && ri < ring)) offset += points.length;
                })
            );
            onNode(offset + index);
        } else onNode(index);
        return true;
    }
    useEffect(() => {
        const element = host.current!;
        const wheel = (e: WheelEvent & { wheelDelta?: number; wheelDeltaX?: number; wheelDeltaY?: number }) => {
            e.preventDefault();
            if (e.deltaX === 0 && e.deltaY === 0) return;
            const now = performance.now();
            const gesture = classifyWheelGesture(e, wheelGestureRef.current, now);
            wheelGestureRef.current =
                gesture === 'pinch-zoom' ? { lastKind: null, lastAt: -Infinity } : { lastKind: gesture, lastAt: now };
            const next = applyWheelGesture(viewRef.current, gesture, e, pointer(e), sizeRef.current);
            viewRef.current = next;
            keyboardView.current = next;
            if (wheelRaf.current === undefined) {
                onViewRef.current(next);
                wheelRaf.current = requestAnimationFrame(() => {
                    wheelRaf.current = undefined;
                    const pending = pendingWheelView.current;
                    pendingWheelView.current = null;
                    if (pending) {
                        viewRef.current = pending;
                        keyboardView.current = pending;
                        onViewRef.current(pending);
                    }
                });
            } else {
                pendingWheelView.current = next;
            }
        };
        const preventGesture = (e: Event) => {
            e.preventDefault();
        };
        element.addEventListener('wheel', wheel, { passive: false });
        // Prevent macOS Safari trackpad pinch from zooming the whole page.
        element.addEventListener('gesturestart', preventGesture, { passive: false });
        element.addEventListener('gesturechange', preventGesture, { passive: false });
        return () => {
            element.removeEventListener('wheel', wheel);
            element.removeEventListener('gesturestart', preventGesture);
            element.removeEventListener('gesturechange', preventGesture);
            if (wheelRaf.current !== undefined) {
                cancelAnimationFrame(wheelRaf.current);
                wheelRaf.current = undefined;
            }
            pendingWheelView.current = null;
        };
    }, []);
    useEffect(
        () => () => {
            discardMove();
            discardPinchRaf();
        },
        []
    );
    let preview = draft?.feature;
    if (draft?.points) {
        const points = hover ? [...draft.points, hover] : draft.points;
        preview = {
            ...draft.feature,
            geometry: polygonDraftGeometry(points, mode),
            ...(draft.feature.kind === 'building' ? { populationDensity } : {}),
        };
    } else if (preview?.geometry.type === 'bezier' && hover && (!drag.current || drag.current.type === 'pen-point')) {
        const last = preview.geometry.anchors.at(-1);
        if (!last || Math.hypot(hover.x - last.x, hover.y - last.y) * activeView.scale > 0.5)
            preview = {
                ...preview,
                geometry: {
                    type: 'bezier',
                    anchors: appendLineAnchors(hover, snap, { mode, visibleFeatures, draft }),
                },
            };
    } else if (draft && preview?.geometry.type === 'freeform' && hover && !drag.current) {
        const last = preview.geometry.points.at(-1);
        if (last && Math.hypot(hover.x - last.x, hover.y - last.y) * activeView.scale > 0.5)
            preview = appendFreehandPoints(draft, hover, snap, visibleFeatures).feature;
    }
    if (preview && draft?.continuation)
        preview = materializeLineContinuation({ ...draft, feature: preview }, index => `continuation-preview-${index}`);
    const overlay = tool === 'select' && !multiSelection ? (moving ?? (!draft ? selected : undefined)) : undefined;
    const groupOverlay =
        tool === 'select' && multiSelection ? (movingGroup.length ? movingGroup : selectedFeatures) : [];
    const offset = {
        x: activeView.x - size.width / (2 * activeView.scale),
        y: activeView.y - size.height / (2 * activeView.scale),
    };
    const tileFillPath = useMemo(
        () =>
            project.tiles
                .map(tile => `M${tile.x * 256 - WORLD_ORIGIN.x} ${tile.y * 256 - WORLD_ORIGIN.y}h256v256h-256Z`)
                .join(''),
        [project.tiles]
    );
    const gridPath = useMemo(() => blockGridPath(project.tiles, WORLD_ORIGIN), [project.tiles]);
    const ownedClipRects = useMemo(
        () =>
            project.tiles.map(tile => (
                <rect
                    key={`${tile.x}/${tile.y}`}
                    x={tile.x * 256 - WORLD_ORIGIN.x}
                    y={tile.y * 256 - WORLD_ORIGIN.y}
                    width={256}
                    height={256}
                />
            )),
        [project.tiles]
    );
    const previewStyleTag = useMemo(() => <style>{PREVIEW_STYLE_CSS}</style>, []);
    const groundTx = (WORLD_ORIGIN.x - activeView.x) * activeView.scale + size.width / 2;
    const groundTy = (WORLD_ORIGIN.y - activeView.y) * activeView.scale + size.height / 2;
    const groundTransform = `translate(${groundTx} ${groundTy}) scale(${activeView.scale})`;
    const handle = (p: Point, key: string, callback?: (e: ReactPointerEvent) => void, active = false) => {
        const s = screen(p);
        return (
            <g key={key} onPointerDown={callback} className={callback ? 'node-target' : ''}>
                <circle cx={s.x} cy={s.y} r={22} fill="transparent" />
                <circle
                    cx={s.x}
                    cy={s.y}
                    r={active ? 5.5 : 4.5}
                    fill={active ? GUIDE_COLOR : 'white'}
                    stroke={GUIDE_COLOR}
                    strokeWidth="2"
                />
            </g>
        );
    };
    let nodeCounter = 0;
    return (
        <div
            ref={host}
            className={`map-canvas tool-${tool}`}
            aria-label="Map canvas"
            data-testid="map-canvas"
            onPointerDown={start}
            onPointerMove={move}
            onPointerLeave={() => {
                if (drag.current) return;
                discardMove();
                setHover(null);
                setSnap(null);
            }}
            onPointerUp={end}
            onPointerCancel={e => end(e, true)}
            onContextMenu={e => e.preventDefault()}
        >
            <svg className="map-ground" width={size.width} height={size.height} aria-hidden="true">
                <defs>
                    <pattern id="world-grid" width={32} height={32} patternUnits="userSpaceOnUse">
                        <circle cx="1" cy="1" r=".7" fill="var(--grid-dot)" />
                    </pattern>
                </defs>
                <rect width="100%" height="100%" fill="url(#world-grid)" />
                <g transform={groundTransform}>
                    <path d={tileFillPath} fill="var(--map-paper)" />
                    <path
                        data-testid="block-grid"
                        d={gridPath}
                        fill="none"
                        stroke="var(--plot-line)"
                        strokeWidth={1 / activeView.scale}
                    />
                </g>
            </svg>
            <canvas ref={canvas} className="map-raster" aria-hidden="true" />
            <svg
                className="map-overlay"
                width={size.width}
                height={size.height}
                data-map-layer="true"
                aria-hidden="true"
            >
                {previewStyleTag}
                <defs>
                    <clipPath id="owned-clip" clipPathUnits="userSpaceOnUse" transform={groundTransform}>
                        {ownedClipRects}
                    </clipPath>
                </defs>
                <g clipPath="url(#owned-clip)">
                    <g transform={`scale(${activeView.scale})`}>
                        <g
                            className="rmp-map-tile"
                            data-level="zoomed"
                            dangerouslySetInnerHTML={{
                                __html: [
                                    moving
                                        ? renderFeatureMarkup(moving, offset) +
                                          renderFeatureLabelsMarkup(moving, offset)
                                        : '',
                                    preview ? renderFeatureMarkup(preview, offset) : '',
                                    preview && draft?.continuation ? renderFeatureLabelsMarkup(preview, offset) : '',
                                    ...brushPreview.map(feature =>
                                        renderFeatureMarkup({ ...feature, populationDensity }, offset)
                                    ),
                                    ...movingGroup.map(feature => renderFeatureMarkup(feature, offset)),
                                    ...movingGroup.map(feature => renderFeatureLabelsMarkup(feature, offset)),
                                ].join(''),
                            }}
                        />
                    </g>
                </g>
                {overlay && selectedLayer?.visible && (!solo || solo === overlay.layerId) && (
                    <g>
                        {overlay.geometry.type !== 'text' && (
                            <path
                                d={geometryPath(overlay.geometry, offset)}
                                transform={`scale(${activeView.scale})`}
                                fill="none"
                                stroke={GUIDE_COLOR}
                                strokeWidth={1.3 / activeView.scale}
                                strokeDasharray={`${4 / activeView.scale} ${3 / activeView.scale}`}
                                opacity=".8"
                            />
                        )}
                        {editable &&
                            overlay.geometry.type === 'bezier' &&
                            overlay.geometry.anchors.map((anchor, index) => (
                                <g key={anchor.id} data-testid={`selected-anchor-${index}`}>
                                    {handle(
                                        anchor,
                                        anchor.id,
                                        event => beginNode(event, overlay, 'node', index),
                                        nodeIndex === index
                                    )}
                                </g>
                            ))}
                        {editable &&
                            overlay.geometry.type === 'freeform' &&
                            overlay.geometry.points.map((p, i) =>
                                handle(p, `f${i}`, e => beginNode(e, selected!, 'node', i), nodeIndex === i)
                            )}
                        {editable &&
                            overlay.geometry.type === 'polygon' &&
                            overlay.geometry.polygons.flatMap((poly, pi) =>
                                poly.flatMap((ring, ri) =>
                                    ring.map(([x, y], i) => {
                                        const globalIndex = nodeCounter++;
                                        return handle(
                                            { x, y },
                                            `p${pi}-${ri}-${i}`,
                                            e => {
                                                beginNode(e, selected!, 'node', i, pi, ri);
                                            },
                                            nodeIndex === globalIndex
                                        );
                                    })
                                )
                            )}
                        {editable &&
                            overlay.geometry.type === 'text' &&
                            handle(overlay.geometry.position, 'text', e => beginNode(e, selected!, 'node', 0), true)}
                    </g>
                )}
                <g clipPath="url(#owned-clip)">
                    {groupOverlay.map(feature => {
                        const geometry = feature.geometry;
                        const points =
                            geometry.type === 'bezier'
                                ? geometry.anchors
                                : geometry.type === 'freeform'
                                  ? geometry.points
                                  : geometry.type === 'text'
                                    ? [geometry.position]
                                    : geometry.polygons.flatMap(polygon =>
                                          polygon.flatMap(ring => ring.map(([x, y]) => ({ x, y })))
                                      );
                        return (
                            <g key={feature.id} data-testid={`selected-feature-${feature.id}`}>
                                {geometry.type !== 'text' && (
                                    <path
                                        d={geometryPath(geometry, offset)}
                                        transform={`scale(${activeView.scale})`}
                                        fill="none"
                                        stroke={GUIDE_COLOR}
                                        strokeWidth={1.5 / activeView.scale}
                                        strokeDasharray={`${4 / activeView.scale} ${3 / activeView.scale}`}
                                    />
                                )}
                                {points.map((point, index) =>
                                    handle(
                                        point,
                                        `${feature.id}-${index}`,
                                        canEditFeature(feature)
                                            ? event => beginNode(event, feature, 'node', index)
                                            : undefined
                                    )
                                )}
                            </g>
                        );
                    })}
                </g>
                {selectionPath.length > 0 && (
                    <path
                        data-testid="selection-region"
                        data-selection-mode={selectionMode}
                        d={
                            selectionPath
                                .map((point, index) => {
                                    const p = screen(point);
                                    return `${index ? 'L' : 'M'}${p.x} ${p.y}`;
                                })
                                .join(' ') + ' Z'
                        }
                        fill={GUIDE_COLOR}
                        fillOpacity={0.18}
                        fillRule="nonzero"
                        stroke={GUIDE_COLOR}
                        strokeWidth="1.5"
                        strokeDasharray="5 4"
                        pointerEvents="none"
                    />
                )}
                {draft?.points && (
                    <>
                        <polyline
                            points={[...draft.points, ...(hover ? [hover] : [])]
                                .map(p => {
                                    const s = screen(p);
                                    return `${s.x},${s.y}`;
                                })
                                .join(' ')}
                            fill="none"
                            stroke={GUIDE_COLOR}
                            strokeWidth="1.7"
                            strokeDasharray="5 4"
                        />
                        {draft.points.map((p, i) => handle(p, `draft${i}`))}
                    </>
                )}
                {tool === 'building' && props.buildingMode === 'brush' && !draft?.points && hover && (
                    <circle
                        data-testid="building-brush-cursor"
                        cx={screen(hover).x}
                        cy={screen(hover).y}
                        r={{ small: 12, medium: 24, large: 40 }[props.brushSize ?? 'medium'] * activeView.scale}
                        fill="none"
                        stroke={GUIDE_COLOR}
                        strokeWidth="1.5"
                        strokeDasharray="5 4"
                    />
                )}
                {snap && (
                    <g data-testid="snap-indicator" data-snap-type={snap.type} pointerEvents="none">
                        {snap.type === 'parallel' && (
                            <>
                                <line
                                    x1={screen(snap.referencePoint).x}
                                    y1={screen(snap.referencePoint).y}
                                    x2={screen(snap.point).x}
                                    y2={screen(snap.point).y}
                                    stroke={GUIDE_COLOR}
                                    strokeWidth="1"
                                    strokeDasharray="3 3"
                                />
                                <line
                                    data-testid="parallel-snap-guide"
                                    x1={screen(snap.leadIn ?? snap.point).x - snap.direction.x * 12}
                                    y1={screen(snap.leadIn ?? snap.point).y - snap.direction.y * 12}
                                    x2={screen(snap.point).x + snap.direction.x * 24}
                                    y2={screen(snap.point).y + snap.direction.y * 24}
                                    stroke={GUIDE_COLOR}
                                    strokeWidth="1.5"
                                    strokeDasharray="5 4"
                                />
                            </>
                        )}
                        <circle
                            cx={screen(snap.point).x}
                            cy={screen(snap.point).y}
                            r={snap.type === 'vertex' || snap.type === 'continuation' ? 8 : 6}
                            fill="white"
                            stroke={snap.type === 'continuation' ? CONTINUATION_COLOR : GUIDE_COLOR}
                            strokeWidth="2"
                        />
                        {(snap.type === 'vertex' || snap.type === 'continuation') && (
                            <circle
                                cx={screen(snap.point).x}
                                cy={screen(snap.point).y}
                                r="3"
                                fill={snap.type === 'continuation' ? CONTINUATION_COLOR : GUIDE_COLOR}
                            />
                        )}
                    </g>
                )}
            </svg>
            {!project.features.length && !draft && !brushPreview.length && (
                <div className="canvas-welcome">
                    <span className="welcome-eyebrow">RAIL MAP WORLD</span>
                    <h2>{t('emptyTitle')}</h2>
                    <p>{t('emptyHint')}</p>
                    {props.onOpenGenerator && (
                        <div className="canvas-welcome-gen">
                            <p className="canvas-welcome-gen-hint">{t('emptyGenHint')}</p>
                            <button
                                type="button"
                                className="canvas-welcome-action"
                                data-map-control
                                onClick={props.onOpenGenerator}
                            >
                                <MdAutoAwesome size={15} aria-hidden="true" />
                                <span>{t('worldGen.openPanel')}</span>
                            </button>
                        </div>
                    )}
                </div>
            )}
            <div className="canvas-coordinate">
                {Math.round(activeView.x - WORLD_ORIGIN.x)} , {Math.round(activeView.y - WORLD_ORIGIN.y)}{' '}
                <span>· z13</span>
            </div>
            <div
                className="canvas-scale"
                role="img"
                aria-label={`${t('mapScale')}: ${scaleDistance}`}
                data-testid="map-scale"
                data-distance-meters={scale.meters}
                style={{ width: scale.pixels }}
            >
                <div className="scale-labels">
                    <span>0</span>
                    <span>{scaleDistance}</span>
                </div>
                <div className="scale-bar" />
            </div>
        </div>
    );
});
