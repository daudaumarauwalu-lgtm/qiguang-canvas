import { useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, FileText, Image as ImageIcon, Music2, Search, Video } from "lucide-react";

import { appPopupLayer } from "@/lib/app-layers";
import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasResourceKind, CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { isImeComposing } from "@/lib/keyboard-event";
import { CanvasViewportContext } from "./canvas-viewport-context";
import { CANVAS_RESOURCE_MENTION_PANEL_WIDTH, resolveCanvasResourceMentionLayout, type CanvasResourceMentionViewport } from "./canvas-resource-mention-layout";
import { useCanvasReferenceUrls } from "./use-canvas-reference-urls";

const ROW_HEIGHT = 40;
const BUFFER_ROWS = 4;
const CATEGORY_CLOSE_DELAY_MS = 120;
const EMPTY_LIST_HEIGHT = 64;
const MAIN_PANEL_FIXED_HEIGHT = 288;
const DETAIL_PANEL_FIXED_HEIGHT = 54;
const COMPACT_DETAIL_FIXED_HEIGHT = 102;

const categories: Array<{ kind: CanvasResourceKind; label: string; Icon: typeof ImageIcon }> = [
    { kind: "image", label: "图片", Icon: ImageIcon },
    { kind: "video", label: "视频", Icon: Video },
    { kind: "audio", label: "音频", Icon: Music2 },
    { kind: "text", label: "文本", Icon: FileText },
];

export type CanvasResourceMentionAnchorSource = {
    getRect: () => DOMRect | null;
};

type Props = {
    editor: HTMLElement | null;
    anchor: CanvasResourceMentionAnchorSource;
    mediaScope: string;
    mode: "insert" | "replace";
    query: string;
    currentReferences: CanvasResourceReference[];
    currentPreviewUrls: Map<string, string>;
    candidates: CanvasResourceReference[];
    selectedReferenceNodeId?: string;
    touch?: boolean;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    onSelect: (reference: CanvasResourceReference) => boolean | void;
    onClose: (restoreFocus?: boolean) => void;
};

export function CanvasResourceMentionMenu({ editor, anchor, mediaScope, mode, query, currentReferences, currentPreviewUrls, candidates, selectedReferenceNodeId, touch = false, theme, onSelect, onClose }: Props) {
    const rootRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const categoryCloseTimerRef = useRef<number | null>(null);
    const middleCanvasPointerRef = useRef<number | null>(null);
    const restoreSearchAfterPanRef = useRef(false);
    const canvasViewport = useContext(CanvasViewportContext);
    const [search, setSearch] = useState(query);
    const [activeKind, setActiveKind] = useState<CanvasResourceKind | null>(null);
    const [currentIndex, setCurrentIndex] = useState<number | null>(null);
    const [detailIndex, setDetailIndex] = useState<number | null>(null);
    const [viewport, setViewport] = useState(readViewport);
    const [anchorRect, setAnchorRect] = useState(() => anchor.getRect() || editor?.getBoundingClientRect() || new DOMRect(16, 16, 0, 0));
    const normalizedSearch = search.trim().toLocaleLowerCase();
    const deferredSearch = useDeferredValue(normalizedSearch);
    const selectedRef = useRef(false);
    const currentIds = useMemo(() => new Set(currentReferences.map((reference) => reference.nodeId)), [currentReferences]);
    const searchable = useMemo(() => candidates.map((reference) => ({
        reference,
        value: `${reference.title} ${reference.label} ${kindLabel(reference.kind)}`.toLocaleLowerCase(),
    })), [candidates]);
    const searchableCurrent = useMemo(() => currentReferences.map((reference) => ({
        reference,
        value: `${reference.title} ${reference.label} ${kindLabel(reference.kind)}`.toLocaleLowerCase(),
    })), [currentReferences]);
    const visibleCurrentReferences = useMemo(() => normalizedSearch
        ? searchableCurrent.filter((item) => item.value.includes(normalizedSearch)).map((item) => item.reference)
        : currentReferences, [currentReferences, normalizedSearch, searchableCurrent]);
    const detailReferences = useMemo(() => {
        if (deferredSearch) return searchable.filter((item) => item.value.includes(deferredSearch)).map((item) => item.reference);
        return activeKind ? candidates.filter((reference) => reference.kind === activeKind) : [];
    }, [activeKind, candidates, deferredSearch, searchable]);
    const showDetail = Boolean(deferredSearch || activeKind);
    const maximumLayout = resolveCanvasResourceMentionLayout(anchorRect, viewport, showDetail, touch);
    const mainContentHeight = maximumLayout.compact && showDetail
        ? COMPACT_DETAIL_FIXED_HEIGHT + resourceListContentHeight(detailReferences.length)
        : MAIN_PANEL_FIXED_HEIGHT + Math.max(ROW_HEIGHT, visibleCurrentReferences.length * ROW_HEIGHT);
    const detailContentHeight = showDetail && !maximumLayout.compact
        ? DETAIL_PANEL_FIXED_HEIGHT + resourceListContentHeight(detailReferences.length)
        : 0;
    const layout = resolveCanvasResourceMentionLayout(anchorRect, viewport, showDetail, touch, Math.max(mainContentHeight, detailContentHeight));
    const mainHeight = Math.min(layout.maxHeight, mainContentHeight);
    const detailHeight = Math.min(layout.maxHeight, detailContentHeight);
    const activeCategory = activeKind ? categories.find((category) => category.kind === activeKind) : undefined;
    const activeDetailReferenceId = detailIndex === null ? undefined : detailReferences[detailIndex]?.id;
    const activeCurrentReferenceId = currentIndex === null ? undefined : visibleCurrentReferences[currentIndex]?.id;

    useLayoutEffect(() => {
        const input = searchRef.current;
        if (!input) return;
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
    }, []);

    useLayoutEffect(() => {
        const next = anchor.getRect();
        if (!next) {
            onClose(false);
            return;
        }
        setAnchorRect((current) => sameRect(current, next) ? current : next);
    }, [anchor, canvasViewport.k, canvasViewport.x, canvasViewport.y, onClose]);

    useEffect(() => setCurrentIndex(null), [normalizedSearch, currentReferences]);
    useEffect(() => setDetailIndex(null), [activeKind, deferredSearch]);
    useEffect(() => {
        if (!activeCurrentReferenceId) return;
        rootRef.current?.querySelector<HTMLElement>(`[data-canvas-mention-current-active="${cssEscape(activeCurrentReferenceId)}"]`)?.scrollIntoView({ block: "nearest" });
    }, [activeCurrentReferenceId]);

    useEffect(() => {
        let frame = 0;
        const refresh = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                setViewport(readViewport());
                const next = anchor.getRect();
                if (next) setAnchorRect((current) => sameRect(current, next) ? current : next);
                else onClose(false);
            });
        };
        const visualViewport = window.visualViewport;
        window.addEventListener("resize", refresh);
        window.addEventListener("scroll", refresh, true);
        visualViewport?.addEventListener("resize", refresh);
        visualViewport?.addEventListener("scroll", refresh);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("resize", refresh);
            window.removeEventListener("scroll", refresh, true);
            visualViewport?.removeEventListener("resize", refresh);
            visualViewport?.removeEventListener("scroll", refresh);
        };
    }, [anchor, onClose]);

    useEffect(() => {
        const closeForCanvasGesture = (event: Event) => {
            if (rootRef.current?.contains(event.target as Node)) return;
            if (event instanceof window.PointerEvent && event.button === 1 && event.target instanceof Element && event.target.closest("[data-infinite-canvas-root]")) {
                middleCanvasPointerRef.current = event.pointerId;
                restoreSearchAfterPanRef.current = document.activeElement === searchRef.current;
                return;
            }
            onClose(false);
        };
        const finishMiddleCanvasGesture = (event: globalThis.PointerEvent) => {
            if (middleCanvasPointerRef.current !== event.pointerId) return;
            middleCanvasPointerRef.current = null;
            if (!restoreSearchAfterPanRef.current) return;
            restoreSearchAfterPanRef.current = false;
            queueMicrotask(() => searchRef.current?.focus({ preventScroll: true }));
        };
        document.addEventListener("pointerdown", closeForCanvasGesture, true);
        document.addEventListener("wheel", closeForCanvasGesture, true);
        window.addEventListener("pointerup", finishMiddleCanvasGesture, true);
        window.addEventListener("pointercancel", finishMiddleCanvasGesture, true);
        return () => {
            document.removeEventListener("pointerdown", closeForCanvasGesture, true);
            document.removeEventListener("wheel", closeForCanvasGesture, true);
            window.removeEventListener("pointerup", finishMiddleCanvasGesture, true);
            window.removeEventListener("pointercancel", finishMiddleCanvasGesture, true);
        };
    }, [onClose]);

    useEffect(() => () => {
        if (categoryCloseTimerRef.current !== null) window.clearTimeout(categoryCloseTimerRef.current);
    }, []);

    const cancelCategoryClose = () => {
        if (categoryCloseTimerRef.current === null) return;
        window.clearTimeout(categoryCloseTimerRef.current);
        categoryCloseTimerRef.current = null;
    };
    const scheduleCategoryClose = () => {
        if (touch) return;
        cancelCategoryClose();
        categoryCloseTimerRef.current = window.setTimeout(() => {
            categoryCloseTimerRef.current = null;
            setActiveKind(null);
            setDetailIndex(null);
        }, CATEGORY_CLOSE_DELAY_MS);
    };
    const activateCurrentReference = (index: number) => {
        cancelCategoryClose();
        setCurrentIndex(index);
        if (deferredSearch || !activeKind) return;
        setActiveKind(null);
        setDetailIndex(null);
    };
    const select = (reference: CanvasResourceReference) => {
        if (selectedRef.current) return;
        selectedRef.current = true;
        let accepted = false;
        try {
            accepted = onSelect(reference) !== false;
        } finally {
            selectedRef.current = accepted;
        }
    };
    const stopCanvasInteraction = (event: ReactPointerEvent | ReactMouseEvent) => event.stopPropagation();
    const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        event.stopPropagation();
        if (isImeComposing(event)) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!visibleCurrentReferences.length) return;
            const delta = event.key === "ArrowDown" ? 1 : -1;
            setCurrentIndex((index) => index === null
                ? (delta > 0 ? 0 : visibleCurrentReferences.length - 1)
                : (index + delta + visibleCurrentReferences.length) % visibleCurrentReferences.length);
            return;
        }
        if (event.key === "Enter" && currentIndex !== null && visibleCurrentReferences[currentIndex]) {
            event.preventDefault();
            select(visibleCurrentReferences[currentIndex]);
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            onClose(true);
        }
    };

    return createPortal(
        <div
            ref={rootRef}
            data-canvas-resource-mention-menu="true"
            data-canvas-mention-mode={mode}
            data-canvas-no-zoom
            className="fixed flex items-end gap-1.5"
            style={{ zIndex: appPopupLayer(editor), left: layout.left, top: layout.top, flexDirection: layout.detailSide === "left" && showDetail && !layout.compact ? "row-reverse" : "row" }}
            onPointerDown={stopCanvasInteraction}
            onPointerMove={cancelCategoryClose}
            onPointerLeave={scheduleCategoryClose}
            onMouseDown={stopCanvasInteraction}
            onClick={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
            onBlurCapture={(event) => {
                if (middleCanvasPointerRef.current !== null) return;
                if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                queueMicrotask(() => {
                    if (middleCanvasPointerRef.current !== null || rootRef.current?.contains(document.activeElement)) return;
                    onClose(false);
                });
            }}
        >
            <div className="flex flex-col overflow-hidden rounded-2xl border p-2 shadow-2xl backdrop-blur-md" style={{ ...panelStyle(theme), width: layout.mainWidth, height: mainHeight }}>
                <label className="flex h-10 shrink-0 items-center gap-2 rounded-xl border px-3" style={{ borderColor: theme.toolbar.border }}>
                    <Search className="size-4 shrink-0 opacity-60" />
                    <input
                        ref={searchRef}
                        data-canvas-mention-search="true"
                        value={search}
                        onChange={(event) => {
                            setSearch(event.target.value);
                            setCurrentIndex(null);
                            if (event.target.value) setActiveKind(null);
                        }}
                        onKeyDown={handleSearchKeyDown}
                        className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:opacity-55"
                        placeholder={mode === "replace" ? "搜索替换素材" : "搜索当前画布素材"}
                        autoComplete="off"
                    />
                </label>

                {layout.compact && showDetail ? (
                    <>
                        <button type="button" className="mt-2 flex h-9 shrink-0 items-center gap-2 rounded-xl px-2 text-sm" onClick={() => { setSearch(""); setActiveKind(null); }}>
                            <ChevronLeft className="size-4" />
                            <span>{deferredSearch ? `搜索结果 · ${detailReferences.length}` : `${activeCategory?.label || "素材"} · ${detailReferences.length}`}</span>
                        </button>
                        <VirtualResourceList references={detailReferences} currentIds={currentIds} activeReferenceId={activeDetailReferenceId} selectedReferenceNodeId={selectedReferenceNodeId} mediaScope={mediaScope} theme={theme} onSelect={select} onActiveIndex={setDetailIndex} height={Math.max(0, mainHeight - COMPACT_DETAIL_FIXED_HEIGHT)} />
                    </>
                ) : (
                    <div data-canvas-mention-main-scroll className="thin-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain">
                        <div className="mt-3 shrink-0 px-2 text-xs opacity-55">当前节点素材</div>
                        <div data-canvas-mention-current className="mt-1 min-h-10">
                            {visibleCurrentReferences.length ? visibleCurrentReferences.map((reference, index) => (
                                <ResourceRow key={reference.id} reference={reference} active={reference.id === activeCurrentReferenceId} currentActiveId={reference.id === activeCurrentReferenceId ? reference.id : undefined} selected={reference.nodeId === selectedReferenceNodeId} added previewUrl={currentPreviewUrls.get(reference.id) || inlinePreview(reference.previewUrl)} theme={theme} onSelect={select} onPointerEnter={() => activateCurrentReference(index)} />
                            )) : <div className="px-2 py-3 text-xs opacity-45">{normalizedSearch ? "当前节点无匹配素材" : "暂无已添加素材"}</div>}
                        </div>

                        <div className="mt-2 shrink-0 px-2 text-xs opacity-55">当前画布</div>
                        <div className="mt-1 grid gap-0.5">
                            {categories.map(({ kind, label, Icon }) => (
                                <button
                                    key={kind}
                                    type="button"
                                    data-canvas-mention-category={kind}
                                    className="flex h-10 items-center gap-3 rounded-xl px-3 text-left text-sm transition"
                                    style={{ background: activeKind === kind && !deferredSearch ? theme.toolbar.activeBg : "transparent", color: theme.node.text }}
                                    onPointerEnter={() => {
                                        if (layout.compact) return;
                                        cancelCategoryClose();
                                        setCurrentIndex(null);
                                        setActiveKind(kind);
                                    }}
                                    onPointerLeave={scheduleCategoryClose}
                                    onFocus={() => { if (!layout.compact) setActiveKind(kind); }}
                                    onBlur={scheduleCategoryClose}
                                    onClick={() => setActiveKind(kind)}
                                >
                                    <Icon className="size-4 opacity-65" />
                                    <span className="flex-1">{label}</span>
                                    <ChevronRight className="size-4 opacity-45" />
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>

            {showDetail && !layout.compact ? (
                <div
                    data-canvas-mention-detail
                    className="overflow-hidden rounded-2xl border p-2 shadow-2xl backdrop-blur-md"
                    style={{ ...panelStyle(theme), width: layout.mainWidth, height: detailHeight }}
                    onPointerEnter={cancelCategoryClose}
                    onPointerLeave={() => { setDetailIndex(null); scheduleCategoryClose(); }}
                >
                    <div className="flex h-9 items-center px-2 text-sm font-medium">
                        {deferredSearch ? `搜索结果 · ${detailReferences.length}` : `${activeCategory?.label || "素材"} · ${detailReferences.length}`}
                    </div>
                    <VirtualResourceList references={detailReferences} currentIds={currentIds} activeReferenceId={activeDetailReferenceId} selectedReferenceNodeId={selectedReferenceNodeId} mediaScope={mediaScope} theme={theme} onSelect={select} onActiveIndex={setDetailIndex} height={Math.max(0, detailHeight - DETAIL_PANEL_FIXED_HEIGHT)} />
                </div>
            ) : null}
        </div>,
        document.body,
    );
}

function VirtualResourceList({ references, currentIds, activeReferenceId, selectedReferenceNodeId, mediaScope, theme, onSelect, onActiveIndex, height }: {
    references: CanvasResourceReference[];
    currentIds: Set<string>;
    activeReferenceId?: string;
    selectedReferenceNodeId?: string;
    mediaScope: string;
    theme: Props["theme"];
    onSelect: Props["onSelect"];
    onActiveIndex: (index: number) => void;
    height: number;
}) {
    const listRef = useRef<HTMLDivElement>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const pageRows = Math.ceil(height / ROW_HEIGHT);
    const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - BUFFER_ROWS);
    const end = Math.min(references.length, start + pageRows + BUFFER_ROWS * 2);
    const visible = references.slice(start, end);
    const previewUrls = useCanvasReferenceUrls(visible, mediaScope);

    useEffect(() => setScrollTop(0), [references]);
    useEffect(() => {
        const list = listRef.current;
        const index = references.findIndex((reference) => reference.id === activeReferenceId);
        if (!list || index < 0) return;
        const rowTop = index * ROW_HEIGHT;
        const rowBottom = rowTop + ROW_HEIGHT;
        const nextScrollTop = rowTop < list.scrollTop
            ? rowTop
            : rowBottom > list.scrollTop + height
                ? rowBottom - height
                : list.scrollTop;
        if (nextScrollTop === list.scrollTop) return;
        list.scrollTop = nextScrollTop;
        setScrollTop(nextScrollTop);
    }, [activeReferenceId, height, references]);

    if (!references.length) return <div className="grid place-items-center px-6 text-center text-xs opacity-45" style={{ height }}>当前画布暂无这类素材</div>;
    return (
        <div ref={listRef} data-canvas-mention-resource-list className="thin-scrollbar overflow-y-auto overscroll-contain" style={{ height }} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
            <div className="relative" style={{ height: references.length * ROW_HEIGHT }}>
                {visible.map((reference, offset) => (
                    <div key={reference.id} className="absolute left-0 right-0" style={{ top: (start + offset) * ROW_HEIGHT, height: ROW_HEIGHT }}>
                        <ResourceRow reference={reference} active={reference.id === activeReferenceId} selected={reference.nodeId === selectedReferenceNodeId} added={currentIds.has(reference.nodeId)} previewUrl={previewUrls.get(reference.id) || inlinePreview(reference.previewUrl)} theme={theme} onSelect={onSelect} onPointerEnter={() => onActiveIndex(start + offset)} />
                    </div>
                ))}
            </div>
        </div>
    );
}

function ResourceRow({ reference, active, currentActiveId, selected, added, previewUrl, theme, onSelect, onPointerEnter }: {
    reference: CanvasResourceReference;
    active: boolean;
    currentActiveId?: string;
    selected: boolean;
    added: boolean;
    previewUrl?: string;
    theme: Props["theme"];
    onSelect: Props["onSelect"];
    onPointerEnter?: () => void;
}) {
    return (
        <button
            type="button"
            data-canvas-mention-resource={reference.nodeId}
            data-canvas-mention-active={active ? "true" : undefined}
            data-canvas-mention-current-active={currentActiveId}
            className="flex h-10 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-xs transition"
            style={{ background: active || selected ? theme.toolbar.activeBg : "transparent", color: active || selected ? theme.toolbar.activeText : theme.node.text }}
            onPointerEnter={onPointerEnter}
            onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                onSelect(reference);
            }}
        >
            <ResourcePreview reference={reference} previewUrl={previewUrl} />
            <span className="min-w-0 flex-1 truncate font-medium">{reference.title}</span>
            {selected ? <span className="shrink-0 text-[11px] opacity-55">当前</span> : added ? <span className="shrink-0 text-[11px] opacity-55">已添加</span> : null}
        </button>
    );
}

function ResourcePreview({ reference, previewUrl }: { reference: CanvasResourceReference; previewUrl?: string }) {
    if ((reference.kind === "image" || reference.kind === "video") && previewUrl) return <img src={previewUrl} alt="" loading="lazy" decoding="async" className="size-7 shrink-0 rounded-md object-cover" />;
    const category = categories.find((item) => item.kind === reference.kind);
    const Icon = category?.Icon || FileText;
    return <span className="grid size-7 shrink-0 place-items-center rounded-md"><Icon className="size-4 opacity-60" /></span>;
}

function kindLabel(kind: CanvasResourceKind) {
    return categories.find((category) => category.kind === kind)?.label || kind;
}

function resourceListContentHeight(count: number) {
    return count ? count * ROW_HEIGHT : EMPTY_LIST_HEIGHT;
}

function inlinePreview(url?: string) {
    return url?.startsWith("data:") || url?.startsWith("blob:") ? url : undefined;
}

function panelStyle(theme: Props["theme"]): CSSProperties {
    return { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text };
}

function readViewport(): CanvasResourceMentionViewport {
    const viewport = window.visualViewport;
    return viewport
        ? { left: viewport.offsetLeft, top: viewport.offsetTop, width: viewport.width, height: viewport.height }
        : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}

function sameRect(left: DOMRect, right: DOMRect) {
    return left.left === right.left && left.top === right.top && left.right === right.right && left.bottom === right.bottom;
}

function cssEscape(value: string) {
    return globalThis.CSS?.escape ? globalThis.CSS.escape(value) : value.replace(/["\\]/g, "\\$&");
}
