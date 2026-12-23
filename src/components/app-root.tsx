import {
    memo,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ActionIcon, Button, Menu, useComputedColorScheme, useMantineColorScheme } from '@mantine/core';
import { RMWindow, RMPage, RMPageBody } from '@railmapgen/mantine-components';
import WindowHeader from './window-header';
import type { IconType } from 'react-icons';
import {
    FiArrowUpRight,
    FiAlertCircle,
    FiAlertTriangle,
    FiCheck,
    FiCheckCircle,
    FiChevronDown,
    FiDownload,
    FiEdit3,
    FiGrid,
    FiImage,
    FiInfo,
    FiLayers,
    FiMap,
    FiMaximize,
    FiMinus,
    FiMousePointer,
    FiPlus,
    FiSettings,
    FiType,
    FiX,
} from 'react-icons/fi';
import { MdAutoAwesome, MdDownload, MdGridOn, MdRedo, MdUndo, MdUpload } from 'react-icons/md';
import { TbBuildings, TbHandStop, TbMountain, TbRipple, TbRoad, TbTrack } from 'react-icons/tb';
import { CATEGORIES, categoryOf, uid, type CategoryId, type Tool } from '../core/model';
import {
    clampSidebarSplit,
    DEFAULT_SIDEBAR_SPLIT,
    drawingStyle,
    editableSelectionIds,
    preferredDrawingLayer,
    projectExportName,
    SIDEBAR_SPLIT_MAX_RATIO,
    SIDEBAR_SPLIT_MIN_RATIO,
    SIDEBAR_SPLIT_STEP,
    sidebarSplitBounds,
    type DrawingStyle,
} from '../core/app-root';
import { resolveLanguage } from '../i18n';
import { db, useEditor } from '../use-editor';
import { buildPackage, download } from '../package-client';
import { exportProjectConfig, importProjectConfig } from '../package/project-config';
import { prepareRmpTransfer } from '../bridge/map-transfer';
import { useRmwMapExporter } from '../bridge/use-map-exporter';
import { MapCanvas, type CanvasActions } from './map-canvas';
import { AppContextToolbar } from './app-context-toolbar';
import { AppDialogs, type AppDialog, type ToastOptions, type ToastStatus } from './app-dialogs';
import ExportImageModal from './export-image-modal';
import LayerPanel from './layer-panel';
import PropertiesPanel from './properties-panel';
import { PREVIEW_STYLE_CSS } from '../render/svg';
import type { SelectionMode } from '../core/selection';
import rmgRuntime from '@railmapgen/rmg-runtime';

const MemoWindowHeader = memo(WindowHeader);
const MemoAppContextToolbar = memo(AppContextToolbar);
const MemoLayerPanel = memo(LayerPanel);
const MemoPropertiesPanel = memo(PropertiesPanel);
const MemoAppDialogs = memo(AppDialogs);
const MemoExportImageModal = memo(ExportImageModal);

const tools: { id: Tool; icon: IconType; key: string }[] = [
    { id: 'select', icon: FiMousePointer, key: 'F' },
    { id: 'pan', icon: TbHandStop, key: 'G' },
    { id: 'road', icon: TbRoad, key: '1' },
    { id: 'rail', icon: TbTrack, key: '2' },
    { id: 'river', icon: TbRipple, key: '3' },
    { id: 'terrain', icon: TbMountain, key: '4' },
    { id: 'building', icon: TbBuildings, key: '5' },
    { id: 'text', icon: FiType, key: '6' },
];
type Preview = { name: string; tiles: { tile: { x: number; y: number }; svg: string }[] };
const drawingStyleKey = (tool: CategoryId) => `drawingStyle.${tool}`;
const SIDEBAR_SPLIT_KEY = 'sidebarSplit';

interface ToastNotice {
    message: string;
    title?: string;
    status: ToastStatus;
}

const MOBILE_SHEET_ANIM_MS = 360;
const MOBILE_SHEET_MIN_HEIGHT = 180;
const MOBILE_SHEET_TOP_GAP = 56;
const MOBILE_SHEET_STEP = 32;
type MobileTab = 'tools' | 'layers' | 'details';
export default function App() {
    const { setColorScheme } = useMantineColorScheme();
    const theme = useComputedColorScheme('light');
    const editor = useEditor(),
        { project, commit, transient } = editor;
    const editorViewRef = useRef(editor.view);
    editorViewRef.current = editor.view;
    const { t, i18n } = useTranslation();
    const [tool, setTool] = useState<Tool>('select');
    const [drawingStyles, setDrawingStyles] = useState<Partial<Record<CategoryId, Partial<DrawingStyle>>>>({});
    const [resumedStyle, setResumedStyle] = useState<Pick<DrawingStyle, 'kind' | 'mode'> | null>(null);
    const drawingTool = tool === 'select' || tool === 'pan' ? null : tool;
    const { kind, mode, buildingMode, populationDensity, buildingSize, brushSize, brushDensity } = {
        ...drawingStyle(drawingTool ?? 'road', drawingTool ? drawingStyles[drawingTool] : undefined),
        ...resumedStyle,
    };
    const [snapEnabled, setSnapEnabled] = useState(true);
    const savedStyles = useRef(new Map<CategoryId, Promise<DrawingStyle>>());
    const loadDrawingStyle = useCallback((category: CategoryId) => {
        const pending = savedStyles.current.get(category);
        if (pending) return pending;
        const loaded = db.getSetting<Partial<DrawingStyle>>(drawingStyleKey(category)).then(
            value => drawingStyle(category, value),
            () => drawingStyle(category)
        );
        savedStyles.current.set(category, loaded);
        return loaded;
    }, []);
    useEffect(() => {
        let active = true;
        void Promise.all(CATEGORIES.map(async category => [category, await loadDrawingStyle(category)] as const)).then(
            entries => {
                if (!active) return;
                setDrawingStyles(current => {
                    const next = { ...current };
                    for (const [category, saved] of entries) next[category] = { ...saved, ...current[category] };
                    return next;
                });
            }
        );
        return () => {
            active = false;
        };
    }, [loadDrawingStyle]);
    const [selectedId, setSelectedId] = useState<string | null>(null),
        [selectedIds, setSelectedIds] = useState<string[]>([]),
        [selectionMode, setSelectionMode] = useState<SelectionMode>('single'),
        [nodeIndex, setNodeIndex] = useState<number | null>(null),
        [solo, setSolo] = useState<string | null>(null);
    const [draft, setDraft] = useState(false),
        [polygonOp, setPolygonOp] = useState<'new' | 'union' | 'difference'>('new');
    const onDraftChange = useCallback((active: boolean) => {
        setDraft(active);
        if (!active) setResumedStyle(null);
    }, []);
    const [dialog, setDialog] = useState<AppDialog>(null),
        [projectList, setProjectList] = useState<Awaited<ReturnType<typeof db.listProjects>>>([]);
    const [notice, setNotice] = useState<ToastNotice | null>(null),
        [busy, setBusy] = useState(false),
        [preview, setPreview] = useState<Preview | null>(null);
    const [transferPending, setTransferPending] = useState(false);
    const [transferFallback, setTransferFallback] = useState<{ blob: Blob; name: string } | null>(null);
    const activeTransfer = useRef<ReturnType<typeof prepareRmpTransfer> | undefined>(undefined);
    useEffect(() => () => activeTransfer.current?.cancel(), []);
    const [mobileTab, setMobileTab] = useState<MobileTab | null>(null),
        [renderedMobileTab, setRenderedMobileTab] = useState<MobileTab | null>(null),
        [mobileSheetClosing, setMobileSheetClosing] = useState(false),
        [mobileSheetHeight, setMobileSheetHeight] = useState<number | null>(null),
        [resizingMobileSheet, setResizingMobileSheet] = useState(false),
        [rmpExportOpen, setRmpExportOpen] = useState(false),
        [exportImageOpen, setExportImageOpen] = useState(false),
        [sidebarSplit, setSidebarSplit] = useState(DEFAULT_SIDEBAR_SPLIT),
        [resizingSidebar, setResizingSidebar] = useState(false);
    const canvas = useRef<CanvasActions>(null),
        file = useRef<HTMLInputElement>(null),
        rightSidebar = useRef<HTMLElement>(null),
        layersSection = useRef<HTMLElement>(null),
        sidebarSplitter = useRef<HTMLDivElement>(null),
        mobileSheetRef = useRef<HTMLDivElement>(null),
        mobileNavRef = useRef<HTMLElement>(null),
        mobileSheetDrag = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null),
        sidebarSplitValue = useRef(DEFAULT_SIDEBAR_SPLIT),
        sidebarSplitTouched = useRef(false),
        sidebarDrag = useRef<{
            pointerId: number;
            startY: number;
            startRatio: number;
            availableHeight: number;
        } | null>(null),
        publishing = useRef(false),
        noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
        importSequence = useRef(0);
    const notify = useCallback((message: string, options?: ToastOptions) => {
        const status: ToastStatus = options?.status ?? 'info';
        setNotice({ message, title: options?.title, status });
        clearTimeout(noticeTimer.current);
        noticeTimer.current = setTimeout(
            () => setNotice(null),
            options?.duration ?? (status === 'error' ? 9000 : 5000)
        );
    }, []);
    useEffect(() => {
        if (editor.status !== 'error') return;
        notify(editor.saveError ? `${t('saveError')}: ${editor.saveError}` : t('saveError'), {
            title: t('error'),
            status: 'error',
        });
    }, [editor.status, editor.saveError, notify, t]);
    const availableSidebarHeight = useCallback(() => {
        const sidebarHeight = rightSidebar.current?.getBoundingClientRect().height ?? 0;
        const splitterHeight = sidebarSplitter.current?.getBoundingClientRect().height ?? 0;
        const available = sidebarHeight - splitterHeight;
        return available > 0 ? available : undefined;
    }, []);
    const updateSidebarSplit = useCallback((next: number, persist = false) => {
        sidebarSplitTouched.current = true;
        sidebarSplitValue.current = next;
        setSidebarSplit(next);
        if (persist) void db.setSetting(SIDEBAR_SPLIT_KEY, next).catch(() => {});
    }, []);
    const startSidebarResize = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        const availableHeight = availableSidebarHeight();
        if (!availableHeight) return;
        e.preventDefault();
        const layersHeight = layersSection.current?.getBoundingClientRect().height ?? 0;
        const startRatio =
            layersHeight > 0
                ? clampSidebarSplit(layersHeight / availableHeight, availableHeight)
                : clampSidebarSplit(sidebarSplitValue.current, availableHeight);
        sidebarDrag.current = { pointerId: e.pointerId, startY: e.clientY, startRatio, availableHeight };
        setResizingSidebar(true);
        try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
            // Synthetic events or unsupported environments fall back to window listeners.
        }
    };
    const handleSidebarSplitterKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
        const availableHeight = availableSidebarHeight();
        const { min, max } = sidebarSplitBounds(availableHeight);
        const step = e.shiftKey ? SIDEBAR_SPLIT_STEP * 2 : SIDEBAR_SPLIT_STEP;
        const current = clampSidebarSplit(sidebarSplitValue.current, availableHeight);
        let next: number | null = null;
        if (e.key === 'ArrowUp') next = clampSidebarSplit(current - step, availableHeight);
        else if (e.key === 'ArrowDown') next = clampSidebarSplit(current + step, availableHeight);
        else if (e.key === 'Home') next = min;
        else if (e.key === 'End') next = max;
        if (next === null) return;
        e.preventDefault();
        updateSidebarSplit(next, true);
    };
    useEffect(() => {
        if (!resizingSidebar) return;
        const move = (e: PointerEvent) => {
            const current = sidebarDrag.current;
            if (!current || e.pointerId !== current.pointerId) return;
            const next = clampSidebarSplit(
                current.startRatio + (e.clientY - current.startY) / current.availableHeight,
                current.availableHeight
            );
            updateSidebarSplit(next);
        };
        const finish = (e: PointerEvent) => {
            const current = sidebarDrag.current;
            if (!current || e.pointerId !== current.pointerId) return;
            if (e.type === 'pointerup') {
                const next = clampSidebarSplit(
                    current.startRatio + (e.clientY - current.startY) / current.availableHeight,
                    current.availableHeight
                );
                updateSidebarSplit(next, true);
            } else {
                void db.setSetting(SIDEBAR_SPLIT_KEY, sidebarSplitValue.current).catch(() => {});
            }
            sidebarDrag.current = null;
            setResizingSidebar(false);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', finish);
        window.addEventListener('pointercancel', finish);
        return () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', finish);
            window.removeEventListener('pointercancel', finish);
        };
    }, [resizingSidebar, updateSidebarSplit]);
    const clampMobileSheetHeight = useCallback((height: number) => {
        const parentHeight = mobileSheetRef.current?.offsetParent?.clientHeight ?? window.innerHeight;
        const navHeight = mobileNavRef.current?.getBoundingClientRect().height ?? 56;
        const maxHeight = Math.max(
            MOBILE_SHEET_MIN_HEIGHT,
            Math.round(parentHeight - navHeight - MOBILE_SHEET_TOP_GAP)
        );
        return Math.round(Math.max(MOBILE_SHEET_MIN_HEIGHT, Math.min(maxHeight, height)));
    }, []);
    useEffect(() => {
        if (mobileTab) {
            setRenderedMobileTab(mobileTab);
            setMobileSheetClosing(false);
            return;
        }
        if (!renderedMobileTab) return;
        setMobileSheetClosing(true);
        const timer = window.setTimeout(() => {
            setRenderedMobileTab(null);
            setMobileSheetClosing(false);
            mobileSheetDrag.current = null;
            setResizingMobileSheet(false);
        }, MOBILE_SHEET_ANIM_MS);
        return () => window.clearTimeout(timer);
    }, [mobileTab, renderedMobileTab]);
    useEffect(() => {
        if (!resizingMobileSheet) return;
        const move = (e: PointerEvent) => {
            const current = mobileSheetDrag.current;
            if (!current || e.pointerId !== current.pointerId) return;
            setMobileSheetHeight(clampMobileSheetHeight(current.startHeight + (current.startY - e.clientY)));
        };
        const finish = (e: PointerEvent) => {
            const current = mobileSheetDrag.current;
            if (!current || e.pointerId !== current.pointerId) return;
            if (e.type === 'pointerup') {
                setMobileSheetHeight(clampMobileSheetHeight(current.startHeight + (current.startY - e.clientY)));
            }
            mobileSheetDrag.current = null;
            setResizingMobileSheet(false);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', finish);
        window.addEventListener('pointercancel', finish);
        return () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', finish);
            window.removeEventListener('pointercancel', finish);
        };
    }, [resizingMobileSheet, clampMobileSheetHeight]);
    const handleMobileSheetKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
        const currentHeight = mobileSheetRef.current?.getBoundingClientRect().height ?? 320;
        const step = e.shiftKey ? MOBILE_SHEET_STEP * 2 : MOBILE_SHEET_STEP;
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            setMobileSheetHeight(clampMobileSheetHeight(currentHeight + step));
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setMobileSheetHeight(clampMobileSheetHeight(currentHeight - step));
        }
    };
    useEffect(() => {
        let active = true;
        void db.getSetting<string>('language').then(l => {
            if (active && l) void i18n.changeLanguage(resolveLanguage(l));
        });
        void db.getSetting<number>(SIDEBAR_SPLIT_KEY).then(v => {
            if (active && !sidebarSplitTouched.current && typeof v === 'number' && Number.isFinite(v)) {
                const next = clampSidebarSplit(v);
                sidebarSplitValue.current = next;
                setSidebarSplit(next);
            }
        });
        return () => {
            active = false;
        };
    }, [i18n]);
    useEffect(() => {
        rmgRuntime.onLanguageChange(language => {
            const next = resolveLanguage(language);
            void i18n.changeLanguage(next);
            void db.setSetting('language', next);
        });
    }, [i18n]);
    useEffect(() => {
        document.documentElement.lang = resolveLanguage(i18n.resolvedLanguage ?? i18n.language);
    }, [i18n.resolvedLanguage, i18n.language]);
    useEffect(() => {
        const mode = rmgRuntime.getColourMode();
        setColorScheme(mode === 'system' ? 'auto' : mode);
    }, [setColorScheme]);
    useEffect(() => {
        document.documentElement.dataset.theme = theme;
    }, [theme]);
    useEffect(() => {
        setSelectedId(null);
        setSelectedIds([]);
        setSelectionMode('single');
        setSolo(null);
        setNodeIndex(null);
        setPreview(null);
    }, [project.projectId]);
    useEffect(() => {
        const available = new Set(project.features.map(feature => feature.id));
        const remaining = selectedIds.filter(id => available.has(id));
        if (remaining.length !== selectedIds.length) setSelectedIds(remaining);
        if (selectedId && !available.has(selectedId)) {
            setSelectedId(remaining[0] ?? null);
            setNodeIndex(null);
        }
    }, [project.features, selectedId, selectedIds]);
    const select = useCallback((id: string | null) => {
        setSelectedId(id);
        setSelectedIds(id ? [id] : []);
        setNodeIndex(null);
    }, []);
    const selectMany = useCallback(
        (ids: string[]) => {
            const available = new Set(project.features.map(feature => feature.id));
            const selected = [...new Set(ids)].filter(id => available.has(id));
            setSelectedIds(selected);
            setSelectedId(selected[0] ?? null);
            setNodeIndex(null);
        },
        [project.features]
    );
    function activateDrawingLayer(category: CategoryId) {
        const layer = preferredDrawingLayer(project, category);
        if (layer && layer.id !== project.activeLayerId)
            transient(d => {
                d.activeLayerId = layer.id;
            });
    }
    function changeTool(next: Tool) {
        setTool(next);
        if (next !== tool) setResumedStyle(null);
        setPolygonOp('new');
        setNodeIndex(null);
        if (next !== 'select' && next !== 'pan') activateDrawingLayer(next);
    }
    function changeDrawingStyle(changes: Partial<DrawingStyle>) {
        if (!drawingTool) return;
        setDrawingStyles(current => ({ ...current, [drawingTool]: { ...current[drawingTool], ...changes } }));
        setResumedStyle(current => current && { ...current, ...changes });
        if (changes.kind) activateDrawingLayer(drawingTool);
        // A change can arrive before the initial read finishes. Merge it with the stored choices.
        const next = loadDrawingStyle(drawingTool).then(current => {
            const updated = { ...current, ...changes };
            void db.setSetting(drawingStyleKey(drawingTool), updated).catch(() => {});
            return updated;
        });
        savedStyles.current.set(drawingTool, next);
    }
    const deleteSelection = useCallback(() => {
        const ids = new Set(selectedIds.length ? selectedIds : selectedId ? [selectedId] : []);
        const editableIds = editableSelectionIds(project, ids, solo);
        if (!editableIds.size) return;
        canvas.current?.cancel();
        commit(d => {
            d.features = d.features.filter(f => !editableIds.has(f.id));
        });
        selectMany([...ids].filter(id => !editableIds.has(id)));
    }, [selectedIds, selectedId, project, solo, commit, selectMany]);
    const buildCurrentMapPackage = useCallback(async () => {
        if (!editor.ready || busy || draft || preview || publishing.current) throw new Error(t('mapNotReady'));
        publishing.current = true;
        try {
            const { blob, project: published } = await buildPackage({ ...project, view: editorViewRef.current });
            // Keep edits made during publication and never move a revision backwards.
            transient(d => {
                if (d.projectId === published.projectId) d.revision = Math.max(d.revision, published.revision);
            });
            await editor.save();
            return blob;
        } finally {
            publishing.current = false;
        }
    }, [project, transient, editor.ready, editor.save, busy, draft, preview, t]);
    useRmwMapExporter(buildCurrentMapPackage, editor.ready);
    function exportConfig() {
        if (busy || preview || draft || !editor.ready) return;
        try {
            download(
                exportProjectConfig({ ...project, view: editorViewRef.current }),
                `${projectExportName(project.name)}.rmw`
            );
            notify(t('configExportDone'), { status: 'success' });
        } catch (error) {
            notify(String(error), { title: t('error'), status: 'error' });
        }
    }
    async function exportMap(action: 'download' | 'send') {
        if (busy || preview || draft || !editor.ready) return;
        let transfer: ReturnType<typeof prepareRmpTransfer> | undefined;
        let generated: Blob | undefined;
        const name = projectExportName(project.name);
        setBusy(true);
        setTransferFallback(null);
        notify(t('exporting'));
        try {
            // Open the receiver in the click event, before package generation yields.
            if (action === 'send') {
                transfer = prepareRmpTransfer();
                activeTransfer.current = transfer;
                setTransferPending(true);
            }
            const blob = (generated = await buildCurrentMapPackage());
            if (transfer) await transfer.send(blob);
            else download(blob, `${name}.rmpmap`);
            notify(t(transfer ? 'rmpTransferDone' : 'exportDone'), { status: 'success' });
        } catch (e) {
            transfer?.cancel();
            if (transfer && generated) setTransferFallback({ blob: generated, name: `${name}.rmpmap` });
            notify(String(e), { title: t('error'), status: 'error' });
        } finally {
            activeTransfer.current = undefined;
            setTransferPending(false);
            setBusy(false);
        }
    }
    async function openFile(blob: Blob) {
        if (draft) {
            notify(t('finish'));
            return;
        }
        const sequence = ++importSequence.current;
        setBusy(true);
        try {
            const signature = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
            if (signature[0] !== 0x50 || signature[1] !== 0x4b) {
                const imported = await importProjectConfig(blob);
                if (sequence !== importSequence.current) return;
                await editor.open({ ...imported, projectId: uid(), contentVersion: 0 });
                notify(t('importCopy'));
                return;
            }
            const { importPackage } = await import('../package');
            const result = await importPackage(blob);
            if (sequence !== importSequence.current) return;
            if (!result.report.valid) throw new Error(result.report.errors.join('; '));
            if (result.preview) {
                select(null);
                setPreview(result.preview);
                notify(t('readOnly'));
            }
        } catch (e) {
            if (sequence === importSequence.current)
                notify(`${t('importError')}: ${String(e)}`, { title: t('importError'), status: 'error' });
        } finally {
            if (sequence === importSequence.current) setBusy(false);
        }
    }
    async function library() {
        if (draft || busy || !editor.ready) {
            if (draft) notify(t('finish'));
            return;
        }
        await editor.save().catch(() => {});
        setProjectList(await db.listProjects());
        setDialog('projects');
    }
    async function loadExample() {
        setBusy(true);
        try {
            const response = await fetch(`${import.meta.env.BASE_URL}examples/example-world.rmw`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            await openFile(await response.blob());
            setDialog(null);
            setTimeout(() => canvas.current?.fit(), 150);
        } catch (e) {
            notify(String(e));
        } finally {
            setBusy(false);
        }
    }
    useEffect(() => {
        const key = (e: KeyboardEvent) => {
            if (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable="true"]'))
                return;
            if (dialog || busy || !editor.ready) return;
            if (preview) {
                if (e.key === 'Escape') setPreview(null);
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                void editor.save().catch(() => {});
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) editor.redo();
                else if (!canvas.current?.undoDraft()) editor.undo();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                editor.redo();
                return;
            }
            if (e.key === 'Escape') {
                if (draft) e.preventDefault();
                canvas.current?.cancel();
                select(null);
                return;
            }
            if (e.key === 'Enter') {
                if (draft) e.preventDefault();
                canvas.current?.finish();
                return;
            }
            if ((e.key === 'Backspace' || e.key === 'Delete') && draft) {
                e.preventDefault();
                canvas.current?.removePoint();
                return;
            }
            if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                if (tool !== 'select') return;
                if (selectedIds.length <= 1 && nodeIndex !== null) canvas.current?.removePoint();
                else deleteSelection();
                return;
            }
            if (!e.ctrlKey && !e.metaKey) {
                const match = tools.find(tool => tool.key.toLowerCase() === e.key.toLowerCase());
                if (match) changeTool(match.id);
            }
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    });
    useEffect(() => {
        const enter = (e: DragEvent) => {
            e.preventDefault();
        };
        const drop = (e: DragEvent) => {
            e.preventDefault();
            const f = e.dataTransfer?.files[0];
            if (f) void openFile(f);
        };
        window.addEventListener('dragover', enter);
        window.addEventListener('drop', drop);
        return () => {
            window.removeEventListener('dragover', enter);
            window.removeEventListener('drop', drop);
        };
    });
    const iconButton = (label: string, Icon: IconType, action: () => void, disabled = false) => (
        <ActionIcon
            className="icon-button"
            variant="subtle"
            color="gray"
            size="sm"
            aria-label={label}
            title={label}
            onClick={action}
            disabled={disabled}
        >
            <Icon size={17} />
        </ActionIcon>
    );
    const toolList = (
        <>
            {tools.map(({ id, icon: Icon, key }) => (
                <Button
                    variant="subtle"
                    size="sm"
                    key={id}
                    className={`tool-button ${tool === id ? 'active' : ''}`}
                    onClick={() => {
                        changeTool(id);
                        setMobileTab(null);
                    }}
                    aria-label={t(id)}
                    title={`${t(id)} (${key})`}
                >
                    <Icon size={20} aria-hidden="true" />
                    <span>{t(id)}</span>
                    <kbd>{key}</kbd>
                </Button>
            ))}
        </>
    );
    const handleActiveLayer = useCallback(
        (id: string) =>
            transient(d => {
                d.activeLayerId = id;
            }),
        [transient]
    );
    const handleSelectFeature = useCallback(
        (id: string) => {
            setSelectionMode('single');
            select(id);
        },
        [select]
    );
    const handleResume = useCallback(() => {
        const feature = project.features.find(f => f.id === selectedId);
        if (!feature) return;
        setTool(categoryOf(feature.kind, feature.geometry));
        setResumedStyle({ kind: feature.kind, mode: 'bezier' });
        setTimeout(() => canvas.current?.resume(), 0);
    }, [project.features, selectedId]);
    const handleDeletePoint = useCallback(() => canvas.current?.removePoint(), []);
    const handleInsertPoint = useCallback(() => canvas.current?.insertPoint(), []);
    const handleHelp = useCallback(() => setDialog('help'), []);
    const handleLanguage = useCallback(
        (language: string) => {
            const next = resolveLanguage(language);
            rmgRuntime.setLanguage(next);
            void i18n.changeLanguage(next);
            void db.setSetting('language', next);
        },
        [i18n]
    );
    const handleContinue = useCallback((nextKind: typeof kind) => setResumedStyle({ kind: nextKind, mode }), [mode]);
    const handleCreated = useCallback(() => setTool('select'), []);
    const handleOpenFile = useCallback(() => file.current?.click(), []);
    const handleCloseExportImage = useCallback(() => setExportImageOpen(false), []);
    const activeLayer = useMemo(
        () => project.layers.find(layer => layer.id === project.activeLayerId),
        [project.layers, project.activeLayerId]
    );
    const handleSelectionModeChange = useCallback((value: SelectionMode) => {
        setSelectionMode(value);
        setNodeIndex(null);
    }, []);
    const changeDrawingStyleRef = useRef(changeDrawingStyle);
    changeDrawingStyleRef.current = changeDrawingStyle;
    const handleModeChange = useCallback((value: typeof mode) => changeDrawingStyleRef.current({ mode: value }), []);
    const handleKindChange = useCallback((value: typeof kind) => changeDrawingStyleRef.current({ kind: value }), []);
    const handleBuildingModeChange = useCallback(
        (value: typeof buildingMode) => changeDrawingStyleRef.current({ buildingMode: value }),
        []
    );
    const handlePopulationDensityChange = useCallback(
        (value: typeof populationDensity) => changeDrawingStyleRef.current({ populationDensity: value }),
        []
    );
    const handleBuildingSizeChange = useCallback(
        (value: typeof buildingSize) => changeDrawingStyleRef.current({ buildingSize: value }),
        []
    );
    const handleBrushSizeChange = useCallback(
        (value: typeof brushSize) => changeDrawingStyleRef.current({ brushSize: value }),
        []
    );
    const handleBrushDensityChange = useCallback(
        (value: typeof brushDensity) => changeDrawingStyleRef.current({ brushDensity: value }),
        []
    );
    const layerPanel = useMemo(
        () => (
            <MemoLayerPanel
                project={project}
                selectedId={selectedId}
                solo={solo}
                onSolo={setSolo}
                onActiveLayer={handleActiveLayer}
                onCommit={commit}
            />
        ),
        [project, selectedId, solo, handleActiveLayer, commit]
    );
    const properties = useMemo(
        () => (
            <MemoPropertiesPanel
                project={project}
                selectedId={tool === 'select' ? selectedId : null}
                selectedIds={tool === 'select' ? selectedIds : []}
                onSelectFeature={handleSelectFeature}
                nodeIndex={tool === 'select' ? nodeIndex : null}
                onCommit={commit}
                onDelete={deleteSelection}
                onResume={handleResume}
                onDeletePoint={handleDeletePoint}
                onInsertPoint={handleInsertPoint}
            />
        ),
        [
            project,
            tool,
            selectedId,
            selectedIds,
            handleSelectFeature,
            nodeIndex,
            commit,
            deleteSelection,
            handleResume,
            handleDeletePoint,
            handleInsertPoint,
        ]
    );
    const loadExampleRef = useRef(loadExample);
    loadExampleRef.current = loadExample;
    const stableLoadExample = useCallback(() => loadExampleRef.current(), []);
    const headerLeading = useMemo(
        () => (
            <Button
                variant="subtle"
                color="gray"
                size="sm"
                className="project-switch"
                leftSection={<FiMap size={16} aria-hidden="true" />}
                rightSection={<FiChevronDown size={14} aria-hidden="true" />}
                aria-haspopup="dialog"
                aria-expanded={dialog === 'projects'}
                disabled={draft || busy || !editor.ready}
                onClick={() => void library()}
            >
                <span>{project.name}</span>
            </Button>
        ),
        [dialog, draft, busy, editor.ready, project.name]
    );
    return (
        <RMWindow
            className={`rmw-app ${preview ? 'preview-mode' : ''} ${resizingSidebar ? 'resizing-sidebar' : ''}`}
            data-theme={theme}
        >
            <MemoWindowHeader onHelp={handleHelp} onLanguage={handleLanguage} leading={headerLeading}>
                {transferPending && (
                    <Button size="xs" variant="default" onClick={() => activeTransfer.current?.cancel()}>
                        {t('cancelTransfer')}
                    </Button>
                )}
                {transferFallback && (
                    <Button
                        size="xs"
                        variant="default"
                        onClick={() => download(transferFallback.blob, transferFallback.name)}
                    >
                        {t('downloadRmpPackage')}
                    </Button>
                )}
                <ActionIcon
                    variant="subtle"
                    color="gray"
                    size={32}
                    aria-label={t('undo')}
                    title={t('undo')}
                    disabled={(!editor.canUndo && !draft) || !!preview || busy}
                    onClick={() => {
                        if (!canvas.current?.undoDraft()) editor.undo();
                    }}
                >
                    <MdUndo size={16} />
                </ActionIcon>
                <ActionIcon
                    variant="subtle"
                    color="gray"
                    size={32}
                    aria-label={t('redo')}
                    title={t('redo')}
                    disabled={!editor.canRedo || !!preview || busy}
                    onClick={editor.redo}
                >
                    <MdRedo size={16} />
                </ActionIcon>
                <ActionIcon
                    variant="subtle"
                    color="gray"
                    size={32}
                    aria-label={t('open')}
                    title={t('open')}
                    disabled={draft || busy || !editor.ready}
                    onClick={() => file.current?.click()}
                >
                    <MdUpload size={16} />
                </ActionIcon>
                <Menu
                    position="bottom-end"
                    withinPortal
                    onChange={opened => {
                        if (!opened) setRmpExportOpen(false);
                    }}
                >
                    <Menu.Target>
                        <ActionIcon
                            variant="subtle"
                            color="gray"
                            size={32}
                            aria-label={t('export')}
                            title={t('export')}
                            disabled={busy || draft || !!preview || !editor.ready}
                        >
                            <MdDownload size={16} />
                        </ActionIcon>
                    </Menu.Target>
                    <Menu.Dropdown>
                        <Menu.Item leftSection={<FiDownload size={16} />} onClick={exportConfig}>
                            {t('exportConfig')}
                        </Menu.Item>
                        <Menu.Item leftSection={<FiImage size={16} />} onClick={() => setExportImageOpen(true)}>
                            {t('exportImage')}
                        </Menu.Item>
                        <Menu.Sub opened={rmpExportOpen} onChange={setRmpExportOpen}>
                            <Menu.Sub.Target>
                                <Menu.Sub.Item
                                    leftSection={<FiArrowUpRight size={16} />}
                                    onClick={() => setRmpExportOpen(true)}
                                >
                                    {t('exportToRmp')}
                                </Menu.Sub.Item>
                            </Menu.Sub.Target>
                            <Menu.Sub.Dropdown>
                                <Menu.Item onClick={() => void exportMap('download')}>
                                    {t('downloadRmpPackage')}
                                </Menu.Item>
                                <Menu.Item onClick={() => void exportMap('send')}>{t('sendToRmp')}</Menu.Item>
                            </Menu.Sub.Dropdown>
                        </Menu.Sub>
                    </Menu.Dropdown>
                </Menu>
                <ActionIcon
                    variant="subtle"
                    color="gray"
                    size={32}
                    aria-label={t('expand')}
                    title={t('expand')}
                    disabled={!!preview}
                    onClick={() => setDialog('land')}
                >
                    <MdGridOn size={16} />
                </ActionIcon>
                <ActionIcon
                    variant="subtle"
                    color="gray"
                    size={32}
                    aria-label={t('worldGen.title')}
                    title={t('worldGen.title')}
                    disabled={!!preview || draft || busy}
                    onClick={() => setDialog('generate')}
                >
                    <MdAutoAwesome size={16} />
                </ActionIcon>
            </MemoWindowHeader>
            <RMPage className="editor-page">
                <input
                    type="file"
                    ref={file}
                    accept=".rmw,.json,.rmpmap,application/json,application/zip"
                    hidden
                    onChange={e => {
                        const selected = e.target.files?.[0];
                        if (selected) void openFile(selected);
                        e.target.value = '';
                    }}
                />
                <RMPageBody className={`workspace ${busy ? 'processing' : ''}`}>
                    <aside className="left-toolbar">
                        <div className="toolbar-label">{t('mapTools')}</div>
                        <div className="tool-list">{toolList}</div>
                    </aside>
                    <main className="map-workspace">
                        <MemoAppContextToolbar
                            tool={tool}
                            selectionMode={selectionMode}
                            mode={mode}
                            kind={kind}
                            snapEnabled={snapEnabled}
                            polygonOp={polygonOp}
                            buildingMode={buildingMode}
                            populationDensity={populationDensity}
                            buildingSize={buildingSize}
                            brushSize={brushSize}
                            brushDensity={brushDensity}
                            activeLayer={activeLayer}
                            onSelectionModeChange={handleSelectionModeChange}
                            onModeChange={handleModeChange}
                            onKindChange={handleKindChange}
                            onSnapChange={setSnapEnabled}
                            onPolygonOpChange={setPolygonOp}
                            onBuildingModeChange={handleBuildingModeChange}
                            onPopulationDensityChange={handlePopulationDensityChange}
                            onBuildingSizeChange={handleBuildingSizeChange}
                            onBrushSizeChange={handleBrushSizeChange}
                            onBrushDensityChange={handleBrushDensityChange}
                        />
                        <div className="canvas-container">
                            {preview ? (
                                <ReadonlyPreview preview={preview} onClose={() => setPreview(null)} />
                            ) : (
                                <MapCanvas
                                    ref={canvas}
                                    project={project}
                                    view={editor.view}
                                    tool={tool}
                                    kind={kind}
                                    mode={mode}
                                    snapEnabled={snapEnabled}
                                    keyboardPanEnabled={editor.ready && !dialog && !busy}
                                    buildingMode={buildingMode}
                                    populationDensity={populationDensity}
                                    buildingSize={buildingSize}
                                    brushSize={brushSize}
                                    brushDensity={brushDensity}
                                    solo={solo}
                                    selectedId={selectedId}
                                    selectedIds={selectedIds}
                                    selectionMode={selectionMode}
                                    nodeIndex={nodeIndex}
                                    polygonOp={polygonOp}
                                    onSelect={select}
                                    onSelectMany={selectMany}
                                    onNode={setNodeIndex}
                                    onDraft={onDraftChange}
                                    onContinue={handleContinue}
                                    onOpenGenerator={() => {
                                        if (!busy) setDialog('generate');
                                    }}
                                    onMessage={notify}
                                    onCommit={commit}
                                    onView={editor.setView}
                                />
                            )}
                            <div className="view-controls">
                                {iconButton(t('fit'), FiMaximize, () => canvas.current?.fit())}
                                <span />
                                {iconButton(t('zoomOut'), FiMinus, () =>
                                    editor.setView({
                                        ...editor.view,
                                        scale: Math.max(0.04, editor.view.scale / 1.3),
                                    })
                                )}
                                <Button
                                    variant="subtle"
                                    size="sm"
                                    className="zoom-label"
                                    onClick={() => editor.setView({ ...editor.view, scale: 1 })}
                                >
                                    {Math.round(editor.view.scale * 100)}%
                                </Button>
                                {iconButton(t('zoomIn'), FiPlus, () =>
                                    editor.setView({
                                        ...editor.view,
                                        scale: Math.min(32, editor.view.scale * 1.3),
                                    })
                                )}
                            </div>
                            {draft && (
                                <div className="draft-actions">
                                    <span className="draft-badge">
                                        <i />
                                        {t('draft')}
                                    </span>
                                    <Button
                                        variant="default"
                                        size="sm"
                                        className="quiet-button"
                                        onClick={() => canvas.current?.removePoint()}
                                    >
                                        {t('deletePoint')}
                                    </Button>
                                    <Button
                                        variant="default"
                                        size="sm"
                                        className="quiet-button"
                                        onClick={() => canvas.current?.cancel()}
                                    >
                                        {t('cancel')}
                                    </Button>
                                    <Button
                                        variant="filled"
                                        size="sm"
                                        className="primary-button"
                                        onClick={() => canvas.current?.finish()}
                                    >
                                        <FiCheck />
                                        {t('finish')}
                                    </Button>
                                </div>
                            )}
                            {solo && (
                                <Button
                                    variant="subtle"
                                    size="sm"
                                    className="solo-banner"
                                    onClick={() => setSolo(null)}
                                >
                                    <FiLayers />
                                    {t('clearSolo')}
                                    <FiX />
                                </Button>
                            )}
                        </div>
                    </main>
                    <aside className="right-sidebar" ref={rightSidebar}>
                        <section
                            className="layers-section"
                            ref={layersSection}
                            style={{ flex: `${sidebarSplit} 1 0%` }}
                        >
                            {layerPanel}
                        </section>
                        <div
                            ref={sidebarSplitter}
                            role="separator"
                            tabIndex={0}
                            aria-orientation="horizontal"
                            aria-label={t('resizePanels')}
                            aria-valuemin={Math.round(SIDEBAR_SPLIT_MIN_RATIO * 100)}
                            aria-valuemax={Math.round(SIDEBAR_SPLIT_MAX_RATIO * 100)}
                            aria-valuenow={Math.round(sidebarSplit * 100)}
                            className={`sidebar-splitter ${resizingSidebar ? 'dragging' : ''}`}
                            onPointerDown={startSidebarResize}
                            onLostPointerCapture={() => {
                                if (!sidebarDrag.current) return;
                                sidebarDrag.current = null;
                                setResizingSidebar(false);
                                void db.setSetting(SIDEBAR_SPLIT_KEY, sidebarSplitValue.current).catch(() => {});
                            }}
                            onKeyDown={handleSidebarSplitterKeyDown}
                            onDoubleClick={() =>
                                updateSidebarSplit(
                                    clampSidebarSplit(DEFAULT_SIDEBAR_SPLIT, availableSidebarHeight()),
                                    true
                                )
                            }
                        />
                        <section className="properties-section" style={{ flex: `${1 - sidebarSplit} 1 0%` }}>
                            {properties}
                        </section>
                    </aside>
                </RMPageBody>
                <nav ref={mobileNavRef} className="mobile-nav">
                    <Button
                        variant="subtle"
                        size="sm"
                        className={mobileTab === 'tools' ? 'active' : ''}
                        aria-label={t('compact')}
                        title={t('compact')}
                        onClick={() => setMobileTab(mobileTab === 'tools' ? null : 'tools')}
                    >
                        <FiEdit3 aria-hidden="true" />
                    </Button>
                    <Button
                        variant="subtle"
                        size="sm"
                        aria-label={t('expand')}
                        title={t('expand')}
                        onClick={() => setDialog('land')}
                    >
                        <FiGrid aria-hidden="true" />
                    </Button>
                    <Button
                        variant="subtle"
                        size="sm"
                        className={mobileTab === 'layers' ? 'active' : ''}
                        aria-label={t('layers')}
                        title={t('layers')}
                        onClick={() => setMobileTab(mobileTab === 'layers' ? null : 'layers')}
                    >
                        <FiLayers aria-hidden="true" />
                    </Button>
                    <Button
                        variant="subtle"
                        size="sm"
                        className={mobileTab === 'details' ? 'active' : ''}
                        aria-label={t('details')}
                        title={t('details')}
                        onClick={() => setMobileTab(mobileTab === 'details' ? null : 'details')}
                    >
                        <FiSettings aria-hidden="true" />
                    </Button>
                </nav>
                {renderedMobileTab && (
                    <div
                        ref={mobileSheetRef}
                        className="mobile-sheet"
                        data-panel={renderedMobileTab}
                        data-state={mobileSheetClosing ? 'closing' : 'open'}
                        data-resizing={resizingMobileSheet || undefined}
                        onAnimationEnd={e => {
                            if (e.target !== e.currentTarget || !mobileSheetClosing) return;
                            setRenderedMobileTab(null);
                            setMobileSheetClosing(false);
                            mobileSheetDrag.current = null;
                            setResizingMobileSheet(false);
                        }}
                        style={
                            mobileSheetHeight != null
                                ? {
                                      height: mobileSheetHeight,
                                      maxHeight: 'calc(100% - var(--mobile-nav-height) - 16px)',
                                  }
                                : undefined
                        }
                    >
                        <div
                            className="sheet-drag-handle"
                            role="separator"
                            aria-orientation="horizontal"
                            aria-label={t('resizeSheet')}
                            tabIndex={0}
                            onPointerDown={e => {
                                if (e.button !== 0 || !mobileSheetRef.current) return;
                                e.preventDefault();
                                e.currentTarget.setPointerCapture?.(e.pointerId);
                                mobileSheetDrag.current = {
                                    pointerId: e.pointerId,
                                    startY: e.clientY,
                                    startHeight: mobileSheetRef.current.getBoundingClientRect().height,
                                };
                                setResizingMobileSheet(true);
                            }}
                            onLostPointerCapture={() => {
                                if (!mobileSheetDrag.current) return;
                                mobileSheetDrag.current = null;
                                setResizingMobileSheet(false);
                            }}
                            onKeyDown={handleMobileSheetKeyDown}
                            onDoubleClick={() => setMobileSheetHeight(null)}
                        >
                            <span className="sheet-drag-pill" aria-hidden="true" />
                        </div>
                        <div className="sheet-header">
                            <strong>{t(renderedMobileTab === 'tools' ? 'compact' : renderedMobileTab)}</strong>
                            <Button
                                variant="subtle"
                                size="sm"
                                className="icon-button"
                                onClick={() => setMobileTab(null)}
                                aria-label={t('close')}
                            >
                                <FiX />
                            </Button>
                        </div>
                        {renderedMobileTab === 'tools' ? (
                            <div className="mobile-tools">{toolList}</div>
                        ) : renderedMobileTab === 'layers' ? (
                            layerPanel
                        ) : (
                            properties
                        )}
                    </div>
                )}
                {notice && (
                    <div
                        className={`toast toast-${notice.status}`}
                        role={notice.status === 'error' ? 'alert' : 'status'}
                        aria-live={notice.status === 'error' ? 'assertive' : 'polite'}
                    >
                        <span className="toast-icon" aria-hidden>
                            {notice.status === 'success' ? (
                                <FiCheckCircle size={18} />
                            ) : notice.status === 'warning' ? (
                                <FiAlertTriangle size={18} />
                            ) : notice.status === 'error' ? (
                                <FiAlertCircle size={18} />
                            ) : (
                                <FiInfo size={18} />
                            )}
                        </span>
                        <div className="toast-body">
                            {notice.title && <div className="toast-title">{notice.title}</div>}
                            <div className="toast-message">{notice.message}</div>
                        </div>
                        <button
                            type="button"
                            className="toast-close"
                            onClick={() => setNotice(null)}
                            aria-label={t('close')}
                        >
                            <FiX size={15} />
                        </button>
                    </div>
                )}
                {!editor.ready && (
                    <div className="startup-overlay" role="status">
                        <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" />
                        <span>{t('loading')}</span>
                    </div>
                )}
                <MemoAppDialogs
                    dialog={dialog}
                    project={project}
                    projectList={projectList}
                    busy={busy}
                    onChange={setDialog}
                    onProjectsChange={setProjectList}
                    onCreated={handleCreated}
                    onOpenFile={handleOpenFile}
                    loadExample={stableLoadExample}
                    openProject={editor.open}
                    commit={commit}
                    notify={notify}
                />
                <MemoExportImageModal
                    opened={exportImageOpen}
                    onClose={handleCloseExportImage}
                    project={project}
                    onNotify={notify}
                />
            </RMPage>
        </RMWindow>
    );
}
function ReadonlyPreview({ preview, onClose }: { preview: Preview; onClose: () => void }) {
    const { t } = useTranslation();
    const minX = Math.min(...preview.tiles.map(i => i.tile.x)),
        maxX = Math.max(...preview.tiles.map(i => i.tile.x));
    const minY = Math.min(...preview.tiles.map(i => i.tile.y)),
        maxY = Math.max(...preview.tiles.map(i => i.tile.y));
    return (
        <div className="readonly-preview">
            <style>{PREVIEW_STYLE_CSS}</style>
            <div className="preview-banner">
                {preview.name} · {t('readOnly')}{' '}
                <Button variant="subtle" size="sm" onClick={onClose}>
                    {t('close')}
                </Button>
            </div>
            <div
                className="preview-tiles"
                data-map-layer
                style={{ position: 'relative', width: (maxX - minX + 1) * 256, height: (maxY - minY + 1) * 256 }}
            >
                {preview.tiles.map(item => (
                    <div
                        style={{
                            position: 'absolute',
                            left: (item.tile.x - minX) * 256,
                            top: (item.tile.y - minY) * 256,
                        }}
                        key={`${item.tile.x}/${item.tile.y}`}
                        dangerouslySetInnerHTML={{
                            __html: item.svg.replace('<svg ', '<svg class="rmp-map-tile" data-level="zoomed" '),
                        }}
                    />
                ))}
            </div>
        </div>
    );
}
