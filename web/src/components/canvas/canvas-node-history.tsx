import { useCanvasNodeHistoryResults } from "./use-canvas-node-history-results";
import { useCanvasOriginalNode } from "./use-canvas-original-url";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { App } from "antd";
import { AlertCircle, Check, CheckCircle2, Copy, Download, History, ListFilter, LoaderCircle, Maximize2, Music2, PauseCircle, RefreshCw, Star, Trash2, X } from "lucide-react";

import { CanvasViewportContext } from "@/components/canvas/canvas-viewport-context";
import { resolveCanvasNodeHistorySummary, summarizeCanvasNodeHistoryCount } from "@/lib/canvas/canvas-cloud-continuity";
import { selectNodeGenerationHistoryCount, type CanvasNodeHistoryEntry } from "@/lib/canvas/canvas-node-history";
import { canvasGenerationCardHasHistoryResults, canvasGenerationCardHistoryPresentation, type CanvasGenerationTaskFacts, isCanvasGenerationCardHistoryRecoveryPending, isCanvasGenerationHistoryCard, resolveCanvasGenerationCardView, selectedCanvasGenerationCardView } from "@/lib/canvas/canvas-generation-cards";
import { canSelectHistoryResult, historyResultKey } from "@/lib/canvas/canvas-history-bulk-selection";
import { canvasThemes } from "@/lib/canvas-theme";
import { APP_LAYERS } from "@/lib/app-layers";
import { downloadCanvasHistoryResult } from "@/services/canvas-history-download";
import { useGenerationHistoryStore } from "@/stores/use-generation-history-store";
import { canvasCloudHistoryCount, canvasContinuityKey, useCanvasContinuityStore } from "@/stores/use-canvas-continuity-store";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasGenerationCard, CanvasNodeData, Position } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import { CanvasMediaPreview } from "./canvas-media-preview";
import { useCanvasMediaPreview } from "./use-canvas-media-preview";
import { CanvasVideoPoster } from "./canvas-video-poster";
import { useCanvasLayout } from "./canvas-layout-context";
import { resolveCanvasTouchChromeMetrics } from "./canvas-touch-chrome";
import { useCanvasNodeHistoryBulk } from "./use-canvas-node-history-bulk";

type Props = {
    projectId: string;
    node: CanvasNodeData;
    onSelect: (nodeId: string, record: GenerationHistoryRecord, url: string) => void;
    onCopy: (nodeId: string, record: GenerationHistoryRecord, url: string, screenPosition: Position) => void;
    onSelectGenerationCard?: (nodeId: string, cardId: string) => void;
    onDeleteGenerationCard?: (nodeId: string, cardId: string) => void;
    onDeleteGenerationCards?: (nodeId: string, cardIds: string[]) => void;
    onRecoverGenerationCard?: (nodeId: string, cardId: string) => void;
};

type ExactHistorySummary = { key: string; count: number };
const EMPTY_HISTORY_RECORDS: GenerationHistoryRecord[] = [];

export function CanvasNodeHistory({ projectId, node, onSelect, onCopy, onSelectGenerationCard, onDeleteGenerationCard, onDeleteGenerationCards, onRecoverGenerationCard }: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { touch } = useCanvasLayout();
    const localResultCount = useGenerationHistoryStore((state) => selectNodeGenerationHistoryCount(node, state.historySummaryIndex, projectId));
    const cloud = useCanvasStore((state) => state.projects.find((project) => project.id === projectId)?.cloud);
    const cloudProjectId = cloud?.cloudProjectId;
    const accountId = useUserStore((state) => (state.sessionStatus === "authenticated" ? state.user?.id : undefined));
    const continuityKey = accountId && cloudProjectId ? canvasContinuityKey(accountId, cloudProjectId) : "";
    const continuity = useCanvasContinuityStore((state) => (continuityKey ? state.continuity[continuityKey] : undefined));
    const cloudResultCount = cloudProjectId ? canvasCloudHistoryCount(continuity, node.id, node.type as GenerationHistoryRecord["kind"]) : 0;
    const [open, setOpen] = useState(false);
    // Closed history normally reads only its scalar summary. A recovery card is rare and must
    // check durable IDs immediately so a late history write never leaves a duplicate card.
    const needsRecoveryHistoryLookup = Boolean(node.metadata?.generationCards?.some((card) => isCanvasGenerationCardHistoryRecoveryPending(node, card)
        || ((card.status === "loading" || card.status === "paused") && continuity?.tasks.some(task => task.id === card.taskId && task.status === "completed"))));
    const knownHistoryRecords = useGenerationHistoryStore((state) => needsRecoveryHistoryLookup ? state.records : EMPTY_HISTORY_RECORDS);
    const historySummaryCacheKey = `${projectId}:${node.id}:${localResultCount}:${cloudResultCount ?? "unknown"}:${continuity?.historyRepairPending ? "repairing" : "ready"}`;
    const historyRefreshKey = `${historySummaryCacheKey}:${continuity?.generation || 0}`;
    const [exactHistorySummary, setExactHistorySummary] = useState<ExactHistorySummary>();
    const summaryFromCounts = summarizeCanvasNodeHistoryCount(localResultCount, cloudResultCount);
    const resultSummary = resolveCanvasNodeHistorySummary(summaryFromCounts, exactHistorySummary?.key === historySummaryCacheKey ? exactHistorySummary.count : undefined);
    const onExactHistorySummary = useCallback(
        (count: number) => {
            setExactHistorySummary((current) => (current?.key === historySummaryCacheKey && current.count === count ? current : { key: historySummaryCacheKey, count }));
        },
        [historySummaryCacheKey],
    );
    const [preview, setPreview] = useState<{ record: GenerationHistoryRecord; url: string } | null>(null);
    const anchorRef = useRef<HTMLButtonElement>(null);
    const switchableCards = useMemo(() => node.metadata?.generationCards?.flatMap((card) => {
        if (!isCanvasGenerationHistoryCard(card)) return [];
        const view = resolveCanvasGenerationCardView(node, card);
        return view.selectable && !canvasGenerationCardHasHistoryResults(node, card, knownHistoryRecords, continuity?.tasks.find(task => task.id === card.taskId)) ? [view.card] : [];
    }).sort((left, right) => right.startedAt - left.startedAt) || [], [knownHistoryRecords, node, continuity]);
    const totalEntries = resultSummary.count + switchableCards.length;

    const hasCardAction = switchableCards.some(card => card.status === "error" || isCanvasGenerationCardHistoryRecoveryPending(node, card));
    if (totalEntries < 2 && !hasCardAction && !open) return null;
    return (
        <>
            <button
                ref={anchorRef}
                type="button"
                data-node-history-trigger={node.id}
                aria-label={`${node.title}的生成记录（${resultSummary.exact ? "" : "至少"}${totalEntries}项）`}
                aria-expanded={open}
                title="生成记录"
                className={`pointer-events-auto absolute right-0 top-0 flex items-center gap-1 rounded-bl-lg rounded-tr-lg text-xs transition hover:brightness-105 ${touch ? "h-10 px-2" : "h-9 px-2.5"}`}
                style={{ background: theme.toolbar.panel, color: theme.node.text }}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                onClick={(event) => {
                    event.stopPropagation();
                    setOpen((value) => !value);
                }}
            >
                <History className="size-4" />
                <span>
                    {totalEntries}
                    {resultSummary.exact ? "" : "+"}
                </span>
            </button>
            {open ? (
                <OpenNodeHistoryPanel
                    projectId={projectId}
                    cloudProjectId={cloudProjectId}
                    node={node}
                    anchorRef={anchorRef}
                    previewOpen={Boolean(preview)}
                    historyRefreshKey={historyRefreshKey}
                    onExactHistorySummary={onExactHistorySummary}
                    onClose={() => setOpen(false)}
                    onSelect={onSelect}
                    onPreview={(record, url) => setPreview({ record, url })}
                    onCopy={(record, url, screenPosition) => {
                        onCopy(node.id, record, url, screenPosition);
                        setOpen(false);
                    }}
                    switchableCards={switchableCards}
                    selectedGenerationCardId={node.metadata?.selectedGenerationCardId}
                    onSelectGenerationCard={onSelectGenerationCard ? (cardId) => onSelectGenerationCard(node.id, cardId) : undefined}
                    onDeleteGenerationCard={onDeleteGenerationCard ? (cardId) => onDeleteGenerationCard(node.id, cardId) : undefined}
                    onDeleteGenerationCards={onDeleteGenerationCards ? (cardIds) => onDeleteGenerationCards(node.id, cardIds) : undefined}
                    onRecoverGenerationCard={onRecoverGenerationCard ? (cardId) => onRecoverGenerationCard(node.id, cardId) : undefined}
                />
            ) : null}
            {preview ? <HistoryOriginalPreview node={node} record={preview.record} mediaScope={`${accountId || "anonymous"}:${projectId}`} onClose={() => setPreview(null)} /> : null}
        </>
    );
}

function HistoryOriginalPreview({ node, record, mediaScope, onClose }: { node: CanvasNodeData; record: GenerationHistoryRecord; mediaScope: string; onClose: () => void }) {
    const original = useCanvasOriginalNode({ ...node, type: record.kind, metadata: { storageKey: record.storageKey, content: record.fallbackUrl } }, mediaScope);
    return (
        <CanvasMediaPreview
            kind={record.kind === "video" ? "video" : record.kind === "audio" ? "audio" : "image"}
            url={original.node?.metadata?.content}
            loading={!original.error && !original.node?.metadata?.content}
            error={original.error}
            onRetry={original.retry}
            title={record.title}
            onClose={onClose}
        />
    );
}

function OpenNodeHistoryPanel({
    projectId,
    cloudProjectId,
    node,
    anchorRef,
    previewOpen,
    historyRefreshKey,
    onExactHistorySummary,
    onClose,
    onSelect,
    onPreview,
    onCopy,
    switchableCards,
    selectedGenerationCardId,
    onSelectGenerationCard,
    onDeleteGenerationCard,
    onDeleteGenerationCards,
    onRecoverGenerationCard,
}: {
    projectId: string;
    cloudProjectId?: string;
    node: CanvasNodeData;
    anchorRef: RefObject<HTMLButtonElement | null>;
    previewOpen: boolean;
    historyRefreshKey: string;
    onExactHistorySummary: (count: number) => void;
    onClose: () => void;
    onSelect: Props["onSelect"];
    onPreview: (record: GenerationHistoryRecord, url: string) => void;
    onCopy: (record: GenerationHistoryRecord, url: string, screenPosition: Position) => void;
    switchableCards: CanvasGenerationCard[];
    selectedGenerationCardId?: string;
    onSelectGenerationCard?: (id: string) => void;
    onDeleteGenerationCard?: (id: string) => void;
    onDeleteGenerationCards?: (ids: string[]) => void;
    onRecoverGenerationCard?: (id: string) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { touch } = useCanvasLayout();
    const viewport = useContext(CanvasViewportContext);
    const { accountId, localResults, cloudHistory, loadNodeHistory, results, continuity, cloudResultCount } = useCanvasNodeHistoryResults(projectId, node, cloudProjectId, historyRefreshKey);
    const resultSummary = summarizeCanvasNodeHistoryCount(localResults.length, cloudResultCount);
    const exactResultCount = !cloudProjectId || (cloudHistory?.hasLoaded === true && cloudHistory.complete && cloudHistory.refreshKey === historyRefreshKey && !cloudHistory.historyRepairPending && !continuity?.historyRepairPending);
    const displayedSwitchableCards = useMemo(() => switchableCards.filter((card) => !canvasGenerationCardHasHistoryResults(node, card, results, continuity?.tasks.find(task => task.id === card.taskId))), [node, results, switchableCards, continuity]);
    const displayedResultCount = (exactResultCount ? results.length : Math.max(results.length, resultSummary.count)) + displayedSwitchableCards.length;
    const [position, setPosition] = useState({ left: 0, top: 0, width: 300, maxHeight: 560 });
    const panelRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const mediaScope = `${accountId || "anonymous"}:${projectId}`;
    const refreshAfterDelete = useCallback(async () => {
        if (!accountId || !cloudProjectId) return;
        await Promise.all([
            // Replace cached pages after deletion: refresh mode intentionally merges old pages.
            loadNodeHistory(accountId, cloudProjectId, node.id, { refreshKey: historyRefreshKey }),
            useCanvasContinuityStore.getState().loadContinuity(accountId, cloudProjectId),
        ]);
    }, [accountId, cloudProjectId, historyRefreshKey, loadNodeHistory, node.id]);
    const bulk = useCanvasNodeHistoryBulk({ projectId, cloudProjectId, nodeId: node.id, localResults, cards: displayedSwitchableCards, mediaScope, onDeleteCards: onDeleteGenerationCards, refresh: refreshAfterDelete });
    const shownCards = displayedSwitchableCards.filter((card) => !bulk.hiddenKeys.has(`card:${card.id}`));
    const shownResults = results.filter((record) => !bulk.hiddenKeys.has(historyResultKey(record)));


    useEffect(() => {
        if (exactResultCount) onExactHistorySummary(results.length);
    }, [exactResultCount, onExactHistorySummary, results.length]);

    useLayoutEffect(() => {
        const update = () => {
            const rect = anchorRef.current?.closest("[data-node-id]")?.getBoundingClientRect();
            if (!rect) return;
            const visual = window.visualViewport;
            const viewportWidth = visual?.width || window.innerWidth;
            const viewportHeight = visual?.height || window.innerHeight;
            const viewportLeft = visual?.offsetLeft || 0;
            const viewportTop = visual?.offsetTop || 0;
            const metrics = resolveCanvasTouchChromeMetrics(touch, viewportWidth, viewportHeight);
            if (touch) {
                setPosition({ left: viewportLeft + viewportWidth - metrics.historyWidth - 8, top: viewportTop + 64 + metrics.historyMaxHeight, width: metrics.historyWidth, maxHeight: metrics.historyMaxHeight });
                return;
            }
            const width = Math.min(metrics.historyWidth, viewportWidth - 24);
            const centre = Math.max(72, Math.min(rect.top + rect.height / 2, window.innerHeight - 72));
            setPosition({
                left: Math.max(12, rect.right + width + 12 < window.innerWidth ? rect.right + 12 : rect.left - width - 12),
                top: centre,
                width,
                maxHeight: Math.min(metrics.historyMaxHeight, 2 * Math.min(centre - 12, window.innerHeight - 12 - centre)),
            });
        };
        update();
        const visual = window.visualViewport;
        window.addEventListener("resize", update);
        visual?.addEventListener("resize", update);
        visual?.addEventListener("scroll", update);
        return () => {
            window.removeEventListener("resize", update);
            visual?.removeEventListener("resize", update);
            visual?.removeEventListener("scroll", update);
        };
    }, [anchorRef, node.position.x, node.position.y, node.width, node.height, touch, viewport]);

    useEffect(() => {
        if (previewOpen || bulk.confirmOpen) return;
        const outside = (event: PointerEvent) => {
            const target = event.target as Node;
            if (!panelRef.current?.contains(target) && !anchorRef.current?.contains(target)) onClose();
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.stopPropagation();
                onClose();
                anchorRef.current?.focus();
            }
        };
        document.addEventListener("pointerdown", outside, true);
        document.addEventListener("keydown", escape, true);
        return () => {
            document.removeEventListener("pointerdown", outside, true);
            document.removeEventListener("keydown", escape, true);
        };
    }, [anchorRef, onClose, previewOpen, bulk.confirmOpen]);

    return createPortal(
        <div
            ref={panelRef}
            role="dialog"
            aria-label={`${node.title}的生成记录`}
            data-node-history-panel={node.id}
            data-canvas-no-zoom
            className={`fixed flex max-w-[calc(100vw-16px)] flex-col border shadow-xl ${touch ? "rounded-xl p-1.5" : "rounded-2xl p-2"}`}
            style={{ ...position, zIndex: APP_LAYERS.history, transform: touch ? "translateY(-100%)" : "translateY(-50%)", background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.stopPropagation()}
        >
            <div className={`flex shrink-0 items-center justify-between gap-1 px-1 text-xs font-medium ${touch ? "pb-0.5" : "pb-1"}`}>
                <span className="shrink-0">
                    生成记录{" "}
                    <span className="ml-1 opacity-50">
                        {displayedResultCount}
                        {exactResultCount ? "" : "+"}
                    </span>
                </span>
                {!bulk.filtering ? <span className="min-w-0 flex-1 text-right text-[11px] font-normal leading-4 opacity-55">不在节点上的素材只保留30天</span> : <span className="min-w-0 flex-1" />}
                {bulk.filtering ? <div className="flex shrink-0 items-center gap-1 text-[11px]">
                    <button type="button" disabled={Boolean(bulk.busy)} className="px-1 py-1 disabled:opacity-50" onClick={() => void bulk.toggleAll()}>{bulk.allSelected ? "取消全选" : "全选"}</button>
                    {bulk.selected.size ? <>
                        <button type="button" disabled={!bulk.downloadableCount || Boolean(bulk.busy)} className="px-1 py-1 disabled:opacity-40" onClick={() => void bulk.download()}>下载</button>
                        <button type="button" disabled={Boolean(bulk.busy)} className="px-1 py-1 disabled:opacity-40" onClick={bulk.confirmDelete}>删除</button>
                    </> : null}
                </div> : null}
                <button type="button" aria-label="筛选生成记录" aria-pressed={bulk.filtering} title={bulk.filtering ? "退出筛选" : "筛选"} disabled={bulk.busy === "deleting"} className={`grid shrink-0 place-items-center rounded-full transition hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10 ${touch ? "size-10" : "size-7"}`} onClick={bulk.toggleFilter}>
                    <ListFilter className="size-4" />
                </button>
                {touch ? <button
                    type="button"
                    aria-label="关闭生成记录"
                    title="关闭"
                    className="grid size-10 shrink-0 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10"
                    onClick={onClose}
                >
                    <X className="size-4" />
                </button> : null}
            </div>
            {bulk.progress ? <div className="shrink-0 px-2 pb-1 text-[11px] opacity-65" aria-live="polite">{bulk.progress}</div> : null}
            <div ref={scrollRef} className="thin-scrollbar min-h-0 space-y-2 overflow-y-auto overscroll-contain">
                {shownCards.map((card) => (
                    <GenerationCardHistoryResult
                        key={card.id}
                        card={card}
                        task={continuity?.tasks.find(task => task.id === card.taskId)}
                        recoveryPending={isCanvasGenerationCardHistoryRecoveryPending(node, card)}
                        selected={selectedGenerationCardId === card.id}
                        onSelect={onSelectGenerationCard}
                        onDelete={onDeleteGenerationCard}
                        onRecover={onRecoverGenerationCard}
                        filtering={bulk.filtering}
                        checked={bulk.selected.has(`card:${card.id}`)}
                        onToggle={() => bulk.toggleCard(card)}
                    />
                ))}
                {shownResults.map((record) => (
                    <NodeHistoryResult
                        key={record.id}
                        record={record}
                        mediaScope={mediaScope}
                        scrollRef={scrollRef}
                        touch={touch}
                        selected={isSelectedHistoryRecord(node, record)}
                        onSelect={(url) => onSelect(node.id, record, url)}
                        onPreview={(url) => onPreview(record, url)}
                        onCopy={(url, screenPosition) => onCopy(record, url, screenPosition)}
                        filtering={bulk.filtering}
                        checked={bulk.selected.has(historyResultKey(record))}
                        onToggle={() => bulk.toggleResult(record)}
                    />
                ))}
                {cloudHistory?.status === "loading" && !cloudHistory.records.length ? <div className="px-2 py-5 text-center text-xs opacity-60">云端记录读取中…</div> : null}
                {cloudHistory?.status === "error" ? (
                    <button
                        type="button"
                        className="w-full rounded-lg px-3 py-2 text-xs hover:bg-black/5 dark:hover:bg-white/10"
                        onClick={() => accountId && cloudProjectId && void loadNodeHistory(accountId, cloudProjectId, node.id, { refresh: cloudHistory.hasLoaded, refreshKey: historyRefreshKey }).catch(() => undefined)}
                    >
                        云端记录读取失败，点击重试
                    </button>
                ) : null}
                {cloudHistory?.nextCursor ? (
                    <button
                        type="button"
                        disabled={cloudHistory.status === "loading"}
                        className="w-full rounded-lg px-3 py-2 text-xs hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"
                        onClick={() => accountId && cloudProjectId && void loadNodeHistory(accountId, cloudProjectId, node.id, { append: true }).catch(() => undefined)}
                    >
                        {cloudHistory.status === "loading" ? "读取中…" : "加载更多"}
                    </button>
                ) : null}
            </div>
        </div>,
        document.body,
    );
}

function GenerationCardHistoryResult({ card, task, recoveryPending, selected, onSelect, onDelete, onRecover, filtering, checked, onToggle }: { card: CanvasGenerationCard; task?: CanvasGenerationTaskFacts; recoveryPending: boolean; selected: boolean; onSelect?: (id: string) => void; onDelete?: (id: string) => void; onRecover?: (id: string) => void; filtering: boolean; checked: boolean; onToggle: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { touch } = useCanvasLayout();
    const loading = card.status === "loading";
    const paused = card.status === "paused";
    const { label, detail } = canvasGenerationCardHistoryPresentation(card, recoveryPending, task);
    const cardBody = <span className={`flex size-full items-center gap-3 pr-12 ${filtering ? "pl-10" : "pl-3"}`}>
        {loading ? <LoaderCircle className="size-5 shrink-0 animate-spin" style={{ color: theme.node.activeStroke }} /> : paused ? <PauseCircle className="size-5 shrink-0" /> : recoveryPending ? <CheckCircle2 className="size-5 shrink-0" style={{ color: theme.node.activeStroke }} /> : <AlertCircle className="size-5 shrink-0 text-red-400" />}
        <span className="min-w-0">
            <span className="block text-xs font-medium">{label}</span>
            <span className="mt-1 block line-clamp-2 text-[11px] leading-4 opacity-60">{detail}</span>
        </span>
    </span>;
    return (
        <div
            data-generation-card-history={card.id}
            data-generation-card-status={card.status}
            className={`relative shrink-0 overflow-hidden rounded-xl border-2 ${touch ? "h-24" : "min-h-24"}`}
            style={{ borderColor: (filtering ? checked : selected) ? theme.node.selectionStroke : "transparent", background: theme.node.panel }}
        >
            {(filtering && card.status !== "error") || (!filtering && recoveryPending) ? <div className="absolute inset-0 size-full text-left">{cardBody}</div> : <button
                type="button"
                aria-label={filtering ? `选择${label}任务` : `切换到${label}任务`}
                aria-checked={filtering ? checked : undefined}
                role={filtering ? "checkbox" : undefined}
                aria-pressed={filtering ? undefined : selected}
                className="absolute inset-0 size-full cursor-pointer text-left"
                onClick={() => filtering ? onToggle() : onSelect?.(card.id)}
            >{cardBody}</button>}
            {filtering && card.status === "error" ? <span aria-hidden="true" className="pointer-events-none absolute left-2 top-2 z-30 grid size-5 place-items-center rounded border" style={{ borderColor: checked ? theme.node.selectionStroke : theme.toolbar.border, background: theme.toolbar.panel, color: theme.node.text }}>{checked ? <Check className="size-4" /> : null}</span> : null}
            {!filtering && recoveryPending ? (
                <button
                    type="button"
                    title="恢复记录"
                    aria-label="恢复记录"
                    className={`absolute right-2 top-2 z-20 rounded-full px-2.5 text-xs font-medium transition hover:scale-105 ${touch ? "h-10" : "h-8"}`}
                    style={{ background: theme.toolbar.panel, color: theme.node.text }}
                    onClick={(event) => {
                        event.stopPropagation();
                        onRecover?.(card.id);
                    }}
                >
                    恢复记录
                </button>
            ) : null}
            {!filtering && card.status === "error" ? (
                <button
                    type="button"
                    title="删除失败任务"
                    aria-label="删除失败任务"
                    className={`absolute right-2 top-2 z-20 grid place-items-center rounded-full transition hover:scale-105 ${touch ? "size-10" : "size-8"}`}
                    style={{ background: theme.toolbar.panel, color: theme.node.text }}
                    onClick={(event) => {
                        event.stopPropagation();
                        onDelete?.(card.id);
                    }}
                >
                    <Trash2 className="size-3.5" />
                </button>
            ) : null}
        </div>
    );
}
function NodeHistoryResult({
    record,
    mediaScope,
    scrollRef,
    touch,
    selected,
    onSelect,
    onPreview,
    onCopy,
    filtering,
    checked,
    onToggle,
}: {
    record: CanvasNodeHistoryEntry;
    mediaScope: string;
    scrollRef: RefObject<HTMLDivElement | null>;
    touch: boolean;
    selected: boolean;
    onSelect: (url: string) => void;
    onPreview: (url: string) => void;
    onCopy: (url: string, position: Position) => void;
    filtering: boolean;
    checked: boolean;
    onToggle: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { message } = App.useApp();
    const cardRef = useRef<HTMLDivElement>(null);
    const downloadRef = useRef<AbortController | null>(null);
    const [downloading, setDownloading] = useState(false);
    useEffect(() => () => { downloadRef.current?.abort(); downloadRef.current = null; }, []);
    const visible = useHistoryRowVisible(cardRef, scrollRef, record.kind === "text");
    const textUnavailable = record.kind === "text" && record.nodeTextStatus && record.nodeTextStatus !== "success";
    const resultLabel = record.kind === "text" ? "记录" : record.kind === "video" ? "视频" : record.kind === "audio" ? "音频" : "图";
    const actionStyle = { background: theme.toolbar.panel, color: theme.node.text };
    const withOriginalUrl = (callback: (url: string) => void) => {
        const fallback = record.fallbackUrl || "";
        if (record.storageKey) callback(fallback.startsWith("blob:") ? "" : fallback);
        else if (fallback) callback(fallback);
        else message.warning("素材暂时无法读取，请稍后再试");
    };
    return (
        <div
            ref={cardRef}
            data-history-result={record.id}
            className={`relative shrink-0 overflow-hidden rounded-xl border-2 ${touch ? record.kind === "text" ? "h-20" : "h-24" : record.kind === "text" ? "min-h-28" : "aspect-video"}`}
            style={{ borderColor: (filtering ? checked : selected) ? theme.node.selectionStroke : "transparent", background: theme.node.panel }}
        >
            {record.kind !== "text" && record.kind !== "audio" && visible ? (
                <div inert={filtering} className={touch ? "pointer-events-none absolute inset-y-0 left-0 w-24 overflow-hidden" : "absolute inset-0"}>
                    <HistoryMediaThumbnail record={record} mediaScope={mediaScope} />
                </div>
            ) : null}
            {record.kind === "audio" ? (
                <div className={`pointer-events-none absolute flex flex-col items-center justify-center gap-2 ${touch ? "inset-y-0 left-0 w-24" : "inset-0 size-full px-8"}`}>
                    <Music2 className={touch ? "size-6 opacity-50" : "size-10 opacity-50"} />
                    {!touch ? <span className="line-clamp-2 text-xs">{record.title}</span> : null}
                </div>
            ) : null}
            <button
                type="button"
                aria-label={filtering ? `选择${resultLabel}：${record.title}` : `设为主${resultLabel}：${record.title}`}
                aria-checked={filtering ? checked : undefined}
                role={filtering ? "checkbox" : undefined}
                aria-pressed={filtering ? undefined : selected}
                disabled={filtering ? !canSelectHistoryResult(record) : Boolean(textUnavailable)}
                className="absolute inset-0 size-full cursor-pointer text-left disabled:cursor-default"
                onClick={() => filtering ? onToggle() : (record.kind === "text" ? record.text && onSelect(record.text) : withOriginalUrl(onSelect))}
            >
                {record.kind === "text" ? (
                    <span className={`canvas-text-content block whitespace-pre-wrap break-words text-xs ${touch ? `line-clamp-3 py-1.5 pr-20 leading-5 ${filtering ? "pl-9" : "pl-2"}` : "p-3 pt-11 leading-5"}`}>
                        {record.nodeTextStatus === "loading" ? "生成中…" : record.nodeTextStatus === "error" ? record.nodeTextErrorDetails || "生成失败" : record.text}
                    </span>
                ) : touch ? (
                    <span className="absolute inset-y-0 left-24 right-20 flex min-w-0 flex-col justify-center px-2 text-xs leading-4">
                        <span className="truncate font-medium">{record.title}</span>
                        <span className="mt-1 line-clamp-2 opacity-55">{record.prompt || record.model || (record.kind === "video" ? "视频结果" : record.kind === "audio" ? "音频结果" : "图片结果")}</span>
                    </span>
                ) : null}
            </button>
            {filtering && canSelectHistoryResult(record) ? <span aria-hidden="true" className="pointer-events-none absolute left-2 top-2 z-30 grid size-5 place-items-center rounded border" style={{ borderColor: checked ? theme.node.selectionStroke : theme.toolbar.border, background: theme.toolbar.panel, color: theme.node.text }}>{checked ? <Check className="size-4" /> : null}</span> : null}
            {!filtering && selected ? (
                <span className={`pointer-events-none absolute z-20 flex items-center gap-1 rounded-full text-[10px] ${touch ? "left-1 top-1 px-1.5 py-0.5" : "left-2 top-2 px-2 py-1"}`} style={actionStyle}>
                    <Star className="size-3" />主{resultLabel}
                </span>
            ) : null}
            {!filtering && !textUnavailable ? (
                <div className={`absolute z-20 flex ${touch ? "right-0 top-0 gap-0" : "right-2 top-2 gap-1"}`}>
                    <button
                        type="button"
                        title="创建副本"
                        aria-label="创建副本"
                        className={`grid place-items-center rounded-full transition hover:scale-105 ${touch ? "size-10" : "size-8"}`}
                        style={actionStyle}
                        onClick={(event) => {
                            event.stopPropagation();
                            const copy = (url: string) => {
                                const rect = cardRef.current?.getBoundingClientRect();
                                if (rect) onCopy(url, { x: rect.left, y: rect.top });
                            };
                            if (record.kind === "text") {
                                if (record.text) copy(record.text);
                            } else withOriginalUrl(copy);
                        }}
                    >
                        <Copy className="size-3.5" />
                    </button>
                    {record.kind !== "text" ? (
                        <button
                            type="button"
                            title="放大预览"
                            aria-label="放大预览"
                            className={`grid place-items-center rounded-full transition hover:scale-105 ${touch ? "size-10" : "size-8"}`}
                            style={actionStyle}
                            onClick={(event) => {
                                event.stopPropagation();
                                withOriginalUrl(onPreview);
                            }}
                        >
                            <Maximize2 className="size-3.5" />
                        </button>
                    ) : null}
                </div>
            ) : null}
            {!filtering && record.kind !== "text" ? (
                <button
                    type="button"
                    title={downloading ? "取消下载" : "下载"}
                    aria-label={downloading ? "取消下载" : "下载"}
                    className={`absolute z-20 grid place-items-center rounded-full transition hover:scale-105 ${touch ? "bottom-0 right-0 size-10" : "bottom-2 right-2 size-8"}`}
                    style={actionStyle}
                    onClick={(event) => {
                        event.stopPropagation();
                        if (downloadRef.current) { downloadRef.current.abort(); return; }
                        const controller = new AbortController();
                        downloadRef.current = controller;
                        setDownloading(true);
                        void downloadCanvasHistoryResult(record, mediaScope, { signal: controller.signal }).catch(error => {
                            if (error instanceof DOMException && error.name === "AbortError") return;
                            message.warning(error instanceof Error ? error.message : "素材暂时无法读取，请稍后再试");
                        }).finally(() => {
                            if (downloadRef.current === controller) { downloadRef.current = null; setDownloading(false); }
                        });
                    }}
                >
                    {downloading ? <X className="size-3.5" /> : <Download className="size-3.5" />}
                </button>
            ) : null}
        </div>
    );
}

export function HistoryMediaThumbnail({ record, mediaScope }: { record: CanvasNodeHistoryEntry; mediaScope: string }) {
    const kind = record.kind === "image" ? "image" : "video";
    const previewKey = record.storageKey || record.id;
    const preview = useCanvasMediaPreview({ storageKey: record.storageKey, fallback: record.fallbackUrl, kind, scope: mediaScope, previewKey, tier: 320 }, record.kind === "image");
    if (record.kind === "video" && !preview.url) {
        return (
            <div className="absolute inset-0">
                <CanvasVideoPoster storageKey={record.storageKey} src={record.fallbackUrl} previewKey={previewKey} scope={mediaScope} tier={320} enabled />
            </div>
        );
    }
    if (preview.url) return <img src={preview.url} alt={record.title} draggable={false} className="pointer-events-none absolute inset-0 size-full object-contain" />;
    return (
        <div className="pointer-events-none absolute inset-0 flex size-full flex-col items-center justify-center gap-2 px-8 text-center">
            <span className="line-clamp-2 text-xs opacity-60">{preview.status === "loading" ? "缩略图读取中…" : "图片暂时无法预览"}</span>
            {record.kind === "image" && preview.status === "error" ? (
                <button
                    type="button"
                    className="pointer-events-auto relative z-10 flex items-center gap-1 rounded px-2 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10"
                    onClick={(event) => {
                        event.stopPropagation();
                        preview.retry();
                    }}
                >
                    <RefreshCw className="size-3" />
                    重试加载
                </button>
            ) : null}
        </div>
    );
}

function useHistoryRowVisible(cardRef: RefObject<HTMLDivElement | null>, scrollRef: RefObject<HTMLDivElement | null>, immediatelyVisible: boolean) {
    const [visible, setVisible] = useState(immediatelyVisible);
    useEffect(() => {
        if (immediatelyVisible) {
            setVisible(true);
            return;
        }
        const card = cardRef.current;
        const root = scrollRef.current;
        if (!card || !root) {
            setVisible(false);
            return;
        }
        if (typeof IntersectionObserver === "undefined") {
            const update = () => {
                const cardBounds = card.getBoundingClientRect();
                const rootBounds = root.getBoundingClientRect();
                setVisible(cardBounds.bottom > rootBounds.top && cardBounds.top < rootBounds.bottom);
            };
            update();
            root.addEventListener("scroll", update, { passive: true });
            window.addEventListener("resize", update);
            return () => {
                root.removeEventListener("scroll", update);
                window.removeEventListener("resize", update);
            };
        }
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { root, threshold: 0.01 });
        observer.observe(card);
        return () => observer.disconnect();
    }, [cardRef, immediatelyVisible, scrollRef]);
    return visible;
}

export function isSelectedHistoryRecord(node: CanvasNodeData, record: CanvasNodeHistoryEntry) {
    // A selected pending/paused/error task owns the canvas surface until it settles.
    // The visible old image remains a fallback only, so it must not look selected too.
    if (selectedCanvasGenerationCardView(node)) return false;
    if (record.kind === "text") {
        return record.nodeTextId === node.metadata?.primaryTextId || record.id === node.metadata?.generationHistoryRecordId || record.id === (node.metadata?.texts || []).find((text) => text.id === node.metadata?.primaryTextId)?.generationHistoryRecordId;
    }
    return Boolean(record.storageKey ? record.storageKey === node.metadata?.storageKey : record.fallbackUrl === node.metadata?.content);
}
