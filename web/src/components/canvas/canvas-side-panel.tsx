import { APP_LAYERS } from "@/lib/app-layers";
import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { App, Input, Select } from "antd";
import { Check, ChevronRight, Download, Eye, FileText, Image as ImageIcon, ListChecks, Music2, PanelLeftClose, Search, Square, Type, Video } from "lucide-react";
import VirtualList from "@rc-component/virtual-list";
import { useTranslation } from "react-i18next";

import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { CanvasGenerationHistoryTab } from "@/components/canvas/canvas-generation-history-tab";
import { CanvasAssetsTab } from "@/components/canvas/canvas-assets-tab";
import { exportCanvasNodes } from "@/lib/canvas/canvas-export";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { cn } from "@/lib/utils";
import { CANVAS_SIDE_PANEL_MAX_WIDTH, CANVAS_SIDE_PANEL_MIN_WIDTH, CANVAS_SIDE_PANEL_MOTION_MS, useCanvasSidePanelStore } from "@/stores/use-canvas-side-panel-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { useCanvasMediaPreview } from "./use-canvas-media-preview";
import { useCanvasCompactLayout } from "./use-canvas-compact-layout";
import { useCanvasLayout } from "./canvas-layout-context";

import type { InsertAssetPayload } from "./asset-picker-modal";

const PANEL_MOTION_SECONDS = CANVAS_SIDE_PANEL_MOTION_MS / 1000;
const PANEL_EASE_CSS = "cubic-bezier(0.22, 1, 0.36, 1)";

export type CanvasSidePanelNode = Pick<CanvasNodeData, "id" | "type" | "title" | "metadata">;

/**
 * The canvas list has no geometry UI. Keeping this projection stable lets node
 * movement update the canvas without rebuilding every row in the side panel.
 */
export function isCanvasSidePanelPresentationEqual(previous: readonly CanvasNodeData[], next: readonly CanvasNodeData[]) {
    return (
        previous.length === next.length &&
        previous.every((node, index) => {
            const candidate = next[index];
            return candidate?.id === node.id && candidate.type === node.type && candidate.title === node.title && candidate.metadata === node.metadata;
        })
    );
}

export function projectCanvasSidePanelNodes(nodes: readonly CanvasNodeData[]): CanvasSidePanelNode[] {
    return nodes.map(({ id, type, title, metadata }) => ({ id, type, title, metadata }));
}

type Props = {
    projectId: string;
    cloudProjectId?: string;
    nodes: CanvasNodeData[];
    /** Reads the current document nodes for operations, including export. */
    readNodes: () => CanvasNodeData[];
    selectedNodeIds: Set<string>;
    onFocusNode: (nodeId: string) => void;
    onPreviewNode: (nodeId: string) => void;
    onInsertAsset: (payload: InsertAssetPayload) => void;
    mobileOpen?: boolean;
    onMobileOpenChange?: (open: boolean) => void;
};

const NODE_TYPE_ICON: Record<string, typeof Square> = {
    [CanvasNodeType.Image]: ImageIcon,
    [CanvasNodeType.Video]: Video,
    [CanvasNodeType.Audio]: Music2,
    [CanvasNodeType.Text]: Type,
    [CanvasNodeType.Group]: Square,
};

const STATUS_COLOR: Record<string, string> = {
    success: "#22c55e",
    loading: "#f59e0b",
    error: "#ef4444",
    idle: "transparent",
};

export const CanvasSidePanel = memo(function CanvasSidePanel({ projectId, cloudProjectId, nodes, readNodes, selectedNodeIds, onFocusNode, onPreviewNode, onInsertAsset, mobileOpen = false, onMobileOpenChange }: Props) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const tab = useCanvasSidePanelStore((state) => state.activeTab);
    const setTab = useCanvasSidePanelStore((state) => state.setActiveTab);
    const width = useCanvasSidePanelStore((state) => state.width);
    const panelOpen = useCanvasSidePanelStore((state) => state.panelOpen);
    const panelMounted = useCanvasSidePanelStore((state) => state.panelMounted);
    const panelClosing = useCanvasSidePanelStore((state) => state.panelClosing);
    const setWidth = useCanvasSidePanelStore((state) => state.setWidth);
    const [resizing, setResizing] = useState(false);
    const compactLayout = useCanvasCompactLayout();
    const { touch } = useCanvasLayout();
    const overlayPanel = compactLayout || touch;
    const mobilePanelRef = useRef<HTMLElement>(null);
    const stopResizeRef = useRef<(() => void) | null>(null);
    const displayNodes = useMemo(() => projectCanvasSidePanelNodes(nodes), [nodes]);
    useEffect(() => () => stopResizeRef.current?.(), []);
    useEffect(() => { if (!panelOpen || overlayPanel) stopResizeRef.current?.(); }, [overlayPanel, panelOpen]);
    useEffect(() => {
        if (!overlayPanel || !mobileOpen) return;
        const previousFocus = document.activeElement;
        const panel = mobilePanelRef.current;
        panel?.focus({ preventScroll: true });
        return () => {
            // Return only our own focus; never steal it from a later modal/input.
            if (panel?.contains(document.activeElement) && previousFocus instanceof HTMLElement && previousFocus.isConnected) {
                previousFocus.focus({ preventScroll: true });
            }
        };
    }, [mobileOpen, overlayPanel]);
    // Restoring an already-open panel must not repeatedly resize the canvas.
    // Later explicit open/close actions keep their existing transition.
    const initialMount = useRef(true);
    const [entered, setEntered] = useState(() => panelOpen);
    useEffect(() => {
        initialMount.current = false;
    }, []);
    useEffect(() => {
        if (!panelMounted) {
            setEntered(false);
            return;
        }
        if (initialMount.current && panelOpen) {
            setEntered(true);
            return;
        }
        const raf = requestAnimationFrame(() => setEntered(panelOpen));
        return () => cancelAnimationFrame(raf);
    }, [panelMounted, panelOpen]);

    const startResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0) return;
        stopResizeRef.current?.();
        event.preventDefault();
        const pointerId = event.pointerId;
        const startX = event.clientX;
        const startWidth = width;
        let nextWidth = startWidth;
        const onMove = (moveEvent: PointerEvent) => {
            if (moveEvent.pointerId !== pointerId) return;
            if (moveEvent.pointerType === "mouse" && moveEvent.buttons === 0) { stop(); return; }
            nextWidth = Math.min(CANVAS_SIDE_PANEL_MAX_WIDTH, Math.max(CANVAS_SIDE_PANEL_MIN_WIDTH, startWidth + moveEvent.clientX - startX));
            setWidth(nextWidth);
        };
        const stop = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onEnd);
            window.removeEventListener("pointercancel", onEnd);
            window.removeEventListener("blur", stop);
            stopResizeRef.current = null;
            setResizing(false);
            setWidth(nextWidth, true);
        };
        const onEnd = (endEvent: PointerEvent) => { if (endEvent.pointerId === pointerId) stop(); };
        stopResizeRef.current = stop;
        setResizing(true);
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onEnd);
        window.addEventListener("pointercancel", onEnd);
        window.addEventListener("blur", stop);
    };

    const panelContents = (
        <>
            <div className={`flex items-center ${touch ? "gap-3 px-3 pt-2.5" : "gap-5 px-4 pt-3.5"}`}>
                <TabButton label="画布" active={tab === "canvas"} theme={theme} onClick={() => setTab("canvas")} />
                <TabButton label="资产" active={tab === "assets"} theme={theme} onClick={() => setTab("assets")} />
                <TabButton label="生成记录" active={tab === "history"} theme={theme} onClick={() => setTab("history")} />
            </div>
            <div className="mt-2 min-h-0 flex-1 overflow-hidden">
                {tab === "canvas" ? (
                    <CanvasNodesTab nodes={displayNodes} readNodes={readNodes} selectedNodeIds={selectedNodeIds} onFocusNode={onFocusNode} onPreviewNode={onPreviewNode} theme={theme} />
                ) : tab === "assets" ? (
                    <CanvasAssetsTab onInsert={onInsertAsset} theme={theme} />
                ) : (
                    <CanvasGenerationHistoryTab projectId={projectId} cloudProjectId={cloudProjectId} projectNodes={displayNodes} onInsert={onInsertAsset} theme={theme} />
                )}
            </div>
        </>
    );

    if (overlayPanel) {
        return (
            <>
                {mobileOpen ? (
                    <div
                        data-canvas-mobile-side-panel-backdrop
                        className={`fixed inset-0 `}
                        style={{ zIndex: APP_LAYERS.sidebar - 1 }}
                        onPointerDown={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            onMobileOpenChange?.(false);
                        }}
                    />
                ) : null}
                <aside
                    ref={mobilePanelRef}
                    tabIndex={-1}
                    data-canvas-mobile-side-panel
                    data-canvas-side-panel
                    className="fixed inset-y-0 left-0 flex flex-col overflow-hidden border-r shadow-2xl"
                    style={{
                        zIndex: APP_LAYERS.sidebar,
                        width: `min(${width}px, calc(100vw - 24px))`,
                        transform: `translate3d(${mobileOpen ? 0 : -width}px, 0, 0)`,
                        opacity: mobileOpen ? 1 : 0,
                        transition: `transform ${PANEL_MOTION_SECONDS}s ${PANEL_EASE_CSS}, opacity ${PANEL_MOTION_SECONDS}s ${PANEL_EASE_CSS}`,
                        background: theme.toolbar.panel,
                        borderColor: theme.toolbar.border,
                        color: theme.node.text,
                        pointerEvents: mobileOpen ? undefined : "none",
                    }}
                    data-canvas-no-zoom
                    onKeyDown={(event) => {
                        if (!mobileOpen || event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
                        event.stopPropagation();
                        onMobileOpenChange?.(false);
                    }}
                >
                    <button type="button" className="absolute right-3 top-3 z-10 grid size-9 place-items-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10" aria-label="收起侧栏" onClick={() => onMobileOpenChange?.(false)}>
                        <PanelLeftClose className="size-4" />
                    </button>
                    {panelContents}
                </aside>
            </>
        );
    }

    if (!panelMounted) return null;

    return (
        <div
            className="relative flex h-full shrink-0"
            style={{
                width: entered ? width + 1 : 0,
                opacity: entered ? 1 : 0,
                transition: resizing ? "none" : `width ${PANEL_MOTION_SECONDS}s ${PANEL_EASE_CSS}, opacity ${PANEL_MOTION_SECONDS}s ${PANEL_EASE_CSS}`,
                zIndex: APP_LAYERS.sidebar,
                overflow: "clip",
                pointerEvents: panelClosing ? "none" : undefined,
            }}
        >
            <aside
                data-canvas-side-panel
                className="relative flex h-full shrink-0 flex-col overflow-hidden border-r"
                style={{
                    width,
                    transform: `translate3d(${panelClosing ? -28 : entered ? 0 : -48}px, 0, 0)`,
                    transition: resizing ? "none" : `transform ${PANEL_MOTION_SECONDS}s ${PANEL_EASE_CSS}`,
                    background: theme.toolbar.panel,
                    borderColor: theme.toolbar.border,
                    color: theme.node.text,
                }}
                data-canvas-no-zoom
            >
                {panelContents}
                <button type="button" className="absolute inset-y-0 right-0 z-40 w-4 translate-x-1/2 touch-none cursor-col-resize" onPointerDown={startResize} aria-label={t("canvas.sidePanel.resize")} />
            </aside>
        </div>
    );
}, (previous, next) => {
    // Apply the existing geometry-free list contract to the panel boundary too.
    // Otherwise each drag frame remeasures its unchanged animated tab indicator.
    // Commands read live geometry through readNodes/onFocusNode, never this list.
    if (!isCanvasSidePanelPresentationEqual(previous.nodes, next.nodes)) return false;
    return (Object.keys(next) as Array<keyof Props>).every(key => key === "nodes" || Object.is(previous[key], next[key]))
        && Object.keys(previous).length === Object.keys(next).length;
});

function TabButton({ label, active, theme, onClick }: { label: string; active: boolean; theme: CanvasTheme; onClick: () => void }) {
    const { touch } = useCanvasLayout();
    return (
        <button type="button" onClick={onClick} className={`relative text-sm font-semibold transition-opacity ${touch ? "pb-1" : "pb-1.5"}`} style={{ color: theme.node.text, opacity: active ? 1 : 0.45 }}>
            {label}
            {active ? <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full transition-all duration-200" style={{ background: theme.toolbar.activeText }} /> : null}
        </button>
    );
}

// ---------------------------------------------------------------------------
// Canvas tab: list nodes and center, zoom, and select the clicked node.
// ---------------------------------------------------------------------------

const NODE_FILTER_VALUES = ["all", CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Text, CanvasNodeType.Audio, CanvasNodeType.Group];

function nodePreviewText(node: CanvasSidePanelNode) {
    if (node.type === CanvasNodeType.Text) return (node.metadata?.content || node.metadata?.prompt || "").slice(0, 180);
    return getNodeDefinition(node.type)?.title || node.type;
}

const CanvasNodesTab = memo(function CanvasNodesTab({
    nodes,
    readNodes,
    selectedNodeIds,
    onFocusNode,
    onPreviewNode,
    theme,
}: {
    nodes: CanvasSidePanelNode[];
    readNodes: () => CanvasNodeData[];
    selectedNodeIds: Set<string>;
    onFocusNode: (nodeId: string) => void;
    onPreviewNode: (nodeId: string) => void;
    theme: CanvasTheme;
}) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const [keyword, setKeyword] = useState("");
    const [typeFilter, setTypeFilter] = useState<string>("all");
    const [selectMode, setSelectMode] = useState(false);
    const [checked, setChecked] = useState<Set<string>>(new Set());
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
    const [exporting, setExporting] = useState(false);
    const focusLabel = t("canvas.sidePanel.focusNode");
    const previewLabel = t("canvas.sidePanel.preview");
    const listContainer = useRef<HTMLDivElement>(null);
    const [listHeight, setListHeight] = useState(1);
    const { touch } = useCanvasLayout();
    useEffect(() => {
        const element = listContainer.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => {
            if (entry) setListHeight(Math.max(1, entry.contentRect.height));
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const filtered = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return nodes.filter((node) => (typeFilter === "all" || node.type === typeFilter) && (!query || [node.title, node.metadata?.content, node.metadata?.prompt].filter(Boolean).join(" ").toLowerCase().includes(query)));
    }, [nodes, keyword, typeFilter]);
    const treeRows = useMemo(() => {
        const filteredIds = new Set(filtered.map((node) => node.id));
        const groups = new Set(nodes.filter((node) => node.type === CanvasNodeType.Group).map((node) => node.id));
        const children = new Map<string, CanvasSidePanelNode[]>();
        filtered.forEach((node) => {
            const groupId = node.metadata?.groupId;
            if (groupId && groups.has(groupId)) children.set(groupId, [...(children.get(groupId) || []), node]);
        });
        return nodes.flatMap((node) => {
            if (node.metadata?.groupId && groups.has(node.metadata.groupId)) return [];
            if (node.type !== CanvasNodeType.Group) return filteredIds.has(node.id) ? [{ node, depth: 0, hasChildren: false }] : [];
            const groupChildren = children.get(node.id) || [];
            if (!filteredIds.has(node.id) && !groupChildren.length) return [];
            return [{ node, depth: 0, hasChildren: groupChildren.length > 0 }, ...(collapsedGroups.has(node.id) ? [] : groupChildren.map((child) => ({ node: child, depth: 1, hasChildren: false })))];
        });
    }, [collapsedGroups, filtered, nodes]);

    const exitSelect = () => {
        setSelectMode(false);
        setChecked(new Set());
    };
    const toggleChecked = (id: string) =>
        setChecked((prev) => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });
    const allChecked = filtered.length > 0 && filtered.every((node) => checked.has(node.id));
    const toggleAll = () => setChecked(allChecked ? new Set() : new Set(filtered.map((node) => node.id)));

    const handleExport = async () => {
        const targets = readNodes().filter((node) => checked.has(node.id));
        if (!targets.length) return;
        setExporting(true);
        const hide = message.loading(t("canvas.sidePanel.exporting"), 0);
        try {
            await exportCanvasNodes(targets, t("canvas.sidePanel.exportName", { count: targets.length }));
            message.success(t("canvas.sidePanel.exported", { count: targets.length }));
            exitSelect();
        } catch (error) {
            console.error(error);
            message.error(t("canvas.sidePanel.exportFailed"));
        } finally {
            hide();
            setExporting(false);
        }
    };

    return (
        <div className="flex h-full flex-col">
            <div className={`flex items-center gap-2 px-3 pt-1 ${touch ? "pb-1.5" : "pb-2.5"}`}>
                <span className="text-xs font-medium opacity-60">{t("canvas.sidePanel.elements")}</span>
                {filtered.length ? <span className="text-xs opacity-35">{filtered.length}</span> : null}
                <button
                    type="button"
                    onClick={() => (selectMode ? exitSelect() : setSelectMode(true))}
                    className="ml-auto flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium opacity-70 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                    style={selectMode ? { color: theme.toolbar.activeText, opacity: 1 } : undefined}
                >
                    <ListChecks className="size-3.5" />
                    {selectMode ? t("common.cancel") : t("canvas.sidePanel.select")}
                </button>
                {selectMode ? null : (
                    <Select
                        size="small"
                        variant="borderless"
                        className="w-20"
                        value={typeFilter}
                        onChange={setTypeFilter}
                        options={NODE_FILTER_VALUES.map((value) => ({ value, label: value === "all" ? t("common.all") : t(`canvas.sidePanel.filter.${value}`) }))}
                    />
                )}
            </div>
            <div className={`px-3 ${touch ? "pb-1.5" : "pb-2.5"}`}>
                <Input size="small" allowClear prefix={<Search className="size-3.5 text-stone-400" />} placeholder={t("canvas.sidePanel.searchNodes")} value={keyword} onChange={(e) => setKeyword(e.target.value)} />
            </div>
            <div ref={listContainer} className="min-h-0 flex-1 overflow-hidden px-2" data-canvas-node-list>
                {treeRows.length ? (
                    <VirtualList data={treeRows} height={listHeight} itemHeight={touch ? 52 : 62} itemKey={(row) => row.node.id}>
                        {({ node, depth, hasChildren }) => {
                            const Icon = NODE_TYPE_ICON[node.type] || FileText;
                            const isImage = node.type === CanvasNodeType.Image && (node.metadata?.content || node.metadata?.storageKey);
                            const isChecked = checked.has(node.id);
                            const active = selectMode ? isChecked : selectedNodeIds.has(node.id);
                            return (
                                <div
                                    data-canvas-list-node={node.id}
                                    className={cn("group relative flex items-center rounded-lg transition", touch ? "mb-1" : "mb-1.5", depth && "ml-5", active ? "" : "hover:bg-black/5 dark:hover:bg-white/5")}
                                    style={active ? { background: theme.toolbar.activeBg } : undefined}
                                >
                                    {depth ? <span className="pointer-events-none absolute -left-3 top-[calc(-50%-0.4rem)] h-[calc(100%+0.4rem)] w-3 rounded-bl-md border-b border-l opacity-45" style={{ borderColor: theme.node.stroke }} /> : null}
                                    {node.type === CanvasNodeType.Group && hasChildren ? (
                                        <button
                                            type="button"
                                            onClick={() => setCollapsedGroups((prev) => (prev.has(node.id) ? new Set([...prev].filter((id) => id !== node.id)) : new Set(prev).add(node.id)))}
                                            className="ml-1 grid size-6 shrink-0 place-items-center opacity-55 transition hover:opacity-100"
                                            aria-label={node.title}
                                        >
                                            <ChevronRight className={cn("size-3.5 transition-transform", !collapsedGroups.has(node.id) && "rotate-90")} />
                                        </button>
                                    ) : null}
                                    <button
                                        type="button"
                                        onClick={() => (selectMode ? toggleChecked(node.id) : onFocusNode(node.id))}
                                        className={cn("flex min-w-0 flex-1 items-center pr-2 text-left", touch ? "gap-2 py-1.5" : "gap-3 py-2", node.type === CanvasNodeType.Group && hasChildren ? "pl-0" : "pl-2")}
                                        title={selectMode ? undefined : focusLabel}
                                    >
                                        {selectMode ? <CheckMark checked={isChecked} theme={theme} /> : null}
                                        <span className={`grid shrink-0 place-items-center overflow-hidden rounded-md ${touch ? "size-8" : "size-10"}`}>
                                            {isImage ? <SideNodeThumbnail storageKey={node.metadata?.storageKey} fallback={node.metadata?.content} title={node.title} /> : <Icon className="size-5 opacity-60" />}
                                        </span>
                                        <span className="min-w-0 flex-1 space-y-0.5">
                                            <span className="block truncate text-sm font-medium leading-snug">{node.title || getNodeDefinition(node.type)?.title || t("canvas.node.untitled")}</span>
                                            <span className="block truncate text-xs leading-snug opacity-50">{nodePreviewText(node)}</span>
                                        </span>
                                        {node.metadata?.status && node.metadata.status !== "idle" ? <span className="size-1.5 shrink-0 rounded-full" style={{ background: STATUS_COLOR[node.metadata.status] || "transparent" }} /> : null}
                                    </button>
                                    {selectMode || !isImage ? null : (
                                        <div className="flex shrink-0 flex-col items-center gap-0.5 pr-1.5">
                                            <button
                                                type="button"
                                                onClick={() => onPreviewNode(node.id)}
                                                className="grid size-7 place-items-center rounded-md opacity-55 transition hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                                                aria-label={previewLabel}
                                                title={previewLabel}
                                            >
                                                <Eye className="size-3.5" />
                                            </button>
                                        </div>
                                    )}
                                </div>
                            );
                        }}
                    </VirtualList>
                ) : (
                    <div className="pt-16 text-center text-sm opacity-40">{t("canvas.sidePanel.noNodes")}</div>
                )}
            </div>
            {selectMode ? (
                <div className="flex items-center gap-2 border-t px-3 py-2.5" style={{ borderColor: theme.toolbar.border }}>
                    <button type="button" onClick={toggleAll} className="rounded-md px-2 py-1 text-xs font-medium opacity-70 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10">
                        {allChecked ? t("canvas.sidePanel.clearAll") : t("workbench.selectAll")}
                    </button>
                    <span className="text-xs opacity-45">{t("canvas.sidePanel.selected", { count: checked.size })}</span>
                    <button
                        type="button"
                        onClick={() => void handleExport()}
                        disabled={!checked.size || exporting}
                        className="ml-auto flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
                        style={{ color: theme.node.text }}
                    >
                        <Download className="size-3.5" />
                        {t("canvas.exportSelected")}
                    </button>
                </div>
            ) : null}
        </div>
    );
});

function CheckMark({ checked, theme }: { checked: boolean; theme: CanvasTheme }) {
    return (
        <span className="grid size-4 shrink-0 place-items-center rounded border transition" style={{ borderColor: checked ? theme.toolbar.activeText : theme.node.stroke, background: checked ? theme.toolbar.activeText : "transparent" }}>
            {checked ? <Check className="size-3 text-white" /> : null}
        </span>
    );
}

const SideNodeThumbnail = memo(function SideNodeThumbnail({ storageKey, fallback, title }: { storageKey?: string; fallback?: string; title: string }) {
    const ref = useRef<HTMLSpanElement>(null);
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        if (!ref.current) return;
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
        observer.observe(ref.current);
        return () => observer.disconnect();
    }, []);
    return (
        <span ref={ref} className="grid size-full place-items-center">
            {visible ? <SideNodePreview storageKey={storageKey} fallback={fallback} title={title} /> : <ImageIcon className="size-5 opacity-60" />}
        </span>
    );
});

function SideNodePreview({ storageKey, fallback, title }: { storageKey?: string; fallback?: string; title: string }) {
    const account = useUserStore((state) => state.user?.id || "local");
    const preview = useCanvasMediaPreview({ storageKey, fallback, kind: "image", scope: account, tier: 320 }, Boolean(storageKey || fallback));
    return preview.url ? <img src={preview.url} alt={title} className="size-full object-cover" /> : <ImageIcon className="size-5 opacity-60" />;
}
