import { useEffect, useMemo, useRef, useState } from "react";
import { App, Dropdown, Empty } from "antd";
import { Check, CheckSquare2, ChevronRight, FileText, Image as ImageIcon, LoaderCircle, Music2, SlidersHorizontal, Trash2, Video, X } from "lucide-react";
import VirtualList from "@rc-component/virtual-list";

import { CanvasLibraryCard } from "@/components/canvas/canvas-library-grid";
import { CanvasMediaPreview } from "@/components/canvas/canvas-media-preview";
import { useCanvasOriginalNode } from "@/components/canvas/use-canvas-original-url";
import { historyResultKey } from "@/lib/canvas/canvas-history-bulk-selection";
import { mergeCanvasProjectCloudHistory, type CloudCanvasGenerationRecord } from "@/lib/canvas/canvas-cloud-continuity";
import { filterCanvasProjectHistory, selectCanvasProjectLocalHistory, type CanvasHistoryFilter, type CanvasHistoryProjectNode } from "@/lib/canvas/canvas-project-generation-history";
import { toCanvasInsertPayload, type CanvasInsertPayload } from "@/lib/canvas/canvas-asset-insert";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { cn } from "@/lib/utils";
import { deleteSelectedCanvasProjectHistoryResults, readAllCanvasProjectHistory } from "@/services/canvas-history-bulk";
import { canvasHistoryPreviewProjectIds } from "@/services/canvas-media-preview-source";
import { useCanvasSidePanelStore } from "@/stores/use-canvas-side-panel-store";
import { useUserStore } from "@/stores/use-user-store";
import { useGenerationHistoryStore } from "@/stores/use-generation-history-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationHistoryKind, GenerationHistoryRecord } from "@/types/generation-history";
import { useCanvasMediaPreview } from "./use-canvas-media-preview";

const GROUPS = [
    { kind: "image", label: "图片", icon: ImageIcon },
    { kind: "video", label: "视频", icon: Video },
    { kind: "audio", label: "音频", icon: Music2 },
    { kind: "text", label: "文字", icon: FileText },
] as const;
const FILTERS: { value: CanvasHistoryFilter; label: string }[] = [
    { value: "ai", label: "AI生成" },
    { value: "upload", label: "上传" },
    { value: "all", label: "全部" },
];
type HistoryRow = { key: string; kind: GenerationHistoryKind; count?: number; items?: GenerationHistoryRecord[] };

type Props = {
    theme: CanvasTheme;
    projectId: string;
    cloudProjectId?: string;
    projectNodes: readonly CanvasHistoryProjectNode[];
    onInsert: (payload: CanvasInsertPayload) => void;
};

export function CanvasGenerationHistoryTab({ theme, projectId, cloudProjectId, projectNodes, onInsert }: Props) {
    const { message, modal } = App.useApp();
    const accountId = useUserStore((state) => state.user?.id || "local");
    const localRecords = useGenerationHistoryStore((state) => state.records);
    const columns = useCanvasSidePanelStore((state) => state.historyColumns);
    const setColumns = useCanvasSidePanelStore((state) => state.setHistoryColumns);
    const [filter, setFilter] = useState<CanvasHistoryFilter>("ai");
    const [collapsed, setCollapsed] = useState<Partial<Record<GenerationHistoryKind, boolean>>>({});
    const [cloudRecords, setCloudRecords] = useState<CloudCanvasGenerationRecord[]>([]);
    const [cloudStatus, setCloudStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
    const [refreshKey, setRefreshKey] = useState(0);
    const [selectionMode, setSelectionMode] = useState(false);
    const [selectedKeys, setSelectedKeys] = useState(() => new Set<string>());
    const [deleting, setDeleting] = useState(false);
    const [previewRecord, setPreviewRecord] = useState<GenerationHistoryRecord | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const [viewport, setViewport] = useState({ width: 0, height: 0 });

    useEffect(() => {
        setCloudRecords([]);
        if (!cloudProjectId) {
            setCloudStatus("ready");
            return;
        }
        const controller = new AbortController();
        setCloudStatus("loading");
        void readAllCanvasProjectHistory(cloudProjectId, controller.signal)
            .then((records) => {
                if (controller.signal.aborted) return;
                setCloudRecords(records);
                setCloudStatus("ready");
            })
            .catch(() => {
                if (!controller.signal.aborted) setCloudStatus("error");
            });
        return () => controller.abort();
    }, [cloudProjectId, projectId, refreshKey]);

    useEffect(() => {
        const element = listRef.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => setViewport({ width: Math.max(0, entry.contentRect.width), height: Math.max(0, entry.contentRect.height) }));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const localProjectRecords = useMemo(() => selectCanvasProjectLocalHistory(localRecords, projectNodes, projectId), [localRecords, projectNodes, projectId]);
    const projectRecords = useMemo(() => mergeCanvasProjectCloudHistory(localProjectRecords, cloudRecords, projectId), [localProjectRecords, cloudRecords, projectId]);
    const visibleRecords = useMemo(() => filterCanvasProjectHistory(projectRecords, filter), [projectRecords, filter]);
    const groups = useMemo(() => GROUPS.map((group) => ({ ...group, items: visibleRecords.filter((record) => record.kind === group.kind) })).filter((group) => group.items.length), [visibleRecords]);
    const rows = useMemo(
        () => groups.flatMap((group) => {
            const result: HistoryRow[] = [{ key: `header:${group.kind}`, kind: group.kind, count: group.items.length }];
            if (!collapsed[group.kind]) for (let index = 0; index < group.items.length; index += columns) result.push({ key: `${group.kind}:${group.items[index].id}:${columns}`, kind: group.kind, items: group.items.slice(index, index + columns) });
            return result;
        }),
        [groups, collapsed, columns],
    );
    const visibleKeys = useMemo(() => new Set(visibleRecords.map(historyResultKey)), [visibleRecords]);
    const selectedRecords = useMemo(() => projectRecords.filter((record) => selectedKeys.has(historyResultKey(record))), [projectRecords, selectedKeys]);
    const allVisibleSelected = visibleKeys.size > 0 && [...visibleKeys].every((key) => selectedKeys.has(key));

    useEffect(() => {
        const available = new Set(projectRecords.map(historyResultKey));
        setSelectedKeys((current) => new Set([...current].filter((key) => available.has(key))));
    }, [projectRecords]);

    const deleteRecords = async (records: GenerationHistoryRecord[]) => {
        if (!records.length || deleting) return;
        setDeleting(true);
        try {
            const result = await deleteSelectedCanvasProjectHistoryResults({ cloudProjectId, localProjectId: projectId, selected: records, localRecords });
            setSelectedKeys(result.failedKeys);
            if (result.failedKeys.size) message.error(`已删除 ${result.deletedKeys.size} 条，${result.failedKeys.size} 条未完成，可重试`);
            else message.success(records.length > 1 ? `已永久删除 ${records.length} 条记录` : "生成记录已永久删除");
            setRefreshKey((value) => value + 1);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "删除失败，请重试");
        } finally {
            setDeleting(false);
        }
    };
    const confirmBatchDelete = () => {
        if (!selectedRecords.length) return;
        modal.confirm({
            title: `永久删除已选的 ${selectedRecords.length} 条记录？`,
            content: "删除后无法恢复；正在被画布引用的素材不会在这里自动解除节点引用。",
            okText: "永久删除",
            okButtonProps: { danger: true },
            cancelText: "取消",
            onOk: () => deleteRecords(selectedRecords),
        });
    };
    const rowHeight = Math.max(88, Math.floor((Math.max(viewport.width, 220) - 16 - (columns - 1) * 8) / columns) + 12);

    return (
        <div className="flex h-full flex-col" data-canvas-generation-history data-history-project-id={projectId}>
            <div className="space-y-2 px-3 pb-2 pt-1">
                <div className="flex items-center gap-1 rounded-lg p-0.5" style={{ background: theme.node.panel }}>
                    {FILTERS.map((item) => (
                        <button key={item.value} type="button" onClick={() => setFilter(item.value)} className={cn("min-w-0 flex-1 rounded-md px-2 py-1.5 text-[11px] transition", filter === item.value ? "font-semibold shadow-sm" : "opacity-55 hover:opacity-90")} style={filter === item.value ? { background: theme.node.fill } : undefined} aria-pressed={filter === item.value}>
                            {item.label}
                        </button>
                    ))}
                </div>
                <div className="flex min-h-7 items-center gap-1.5 text-[11px]">
                    <Dropdown trigger={["click"]} menu={{ items: ([2, 3, 4] as const).map((value) => ({ key: String(value), label: `${value}排`, icon: columns === value ? <Check className="size-3.5" /> : undefined })), onClick: ({ key }) => setColumns(Number(key) as 2 | 3 | 4) }}>
                        <button type="button" className="flex items-center gap-1 rounded-md border px-2 py-1 opacity-70 hover:opacity-100" style={{ borderColor: theme.node.stroke }} aria-label="调整每排素材数量"><SlidersHorizontal className="size-3.5" /> {columns}排</button>
                    </Dropdown>
                    <button type="button" className="flex items-center gap-1 rounded-md border px-2 py-1 opacity-70 hover:opacity-100" style={{ borderColor: theme.node.stroke }} onClick={() => { setSelectionMode((value) => !value); setSelectedKeys(new Set()); }}>
                        {selectionMode ? <X className="size-3.5" /> : <CheckSquare2 className="size-3.5" />} {selectionMode ? "退出" : "批量"}
                    </button>
                    {selectionMode ? (
                        <>
                            <button type="button" className="rounded-md border px-2 py-1 opacity-70 hover:opacity-100" style={{ borderColor: theme.node.stroke }} onClick={() => setSelectedKeys((current) => {
                                const next = new Set(current);
                                if (allVisibleSelected) visibleKeys.forEach((key) => next.delete(key)); else visibleKeys.forEach((key) => next.add(key));
                                return next;
                            })}>{allVisibleSelected ? "取消全选" : "全选"}</button>
                            <button type="button" disabled={!selectedRecords.length || deleting} className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-red-500 disabled:opacity-35" onClick={confirmBatchDelete}>
                                {deleting ? <LoaderCircle className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />} 删除 {selectedRecords.length || ""}
                            </button>
                        </>
                    ) : null}
                    {!selectionMode && cloudStatus === "loading" ? <LoaderCircle className="ml-auto size-3.5 animate-spin opacity-45" aria-label="正在同步生成记录" /> : null}
                    {!selectionMode && cloudStatus === "error" ? <button type="button" className="ml-auto text-amber-600" onClick={() => setRefreshKey((value) => value + 1)}>云端读取失败，重试</button> : null}
                </div>
            </div>
            <div ref={listRef} data-canvas-history-list className="min-h-0 flex-1 overflow-hidden px-2 pb-3">
                {rows.length ? (
                    viewport.height > 0 && (
                        <VirtualList key={`${columns}:${filter}`} data={rows} height={viewport.height} itemHeight={rowHeight} itemKey="key">
                            {(row) => {
                                const group = GROUPS.find((item) => item.kind === row.kind)!;
                                if (row.count !== undefined) return (
                                    <button type="button" onClick={() => setCollapsed((current) => ({ ...current, [row.kind]: !current[row.kind] }))} className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-xs font-semibold opacity-75 transition hover:opacity-100">
                                        <ChevronRight className={cn("size-3.5 transition-transform", !collapsed[row.kind] && "rotate-90")} /><group.icon className="size-3.5" /><span>{group.label}</span><span className="opacity-50">{row.count}</span>
                                    </button>
                                );
                                return (
                                    <div className="grid gap-2 px-1 pb-2 pt-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                                        {row.items?.map((record) => {
                                            const key = historyResultKey(record);
                                            const selected = selectedKeys.has(key);
                                            return (
                                                <div key={key} className="relative min-w-0">
                                                    {selectionMode ? <button type="button" className={cn("absolute left-1.5 top-1.5 z-20 grid size-5 place-items-center rounded-full border shadow-sm", selected ? "bg-blue-500 text-white" : "bg-white/90 text-transparent")} style={{ borderColor: selected ? "#3b82f6" : theme.node.stroke }} aria-label={selected ? "取消选择" : "选择记录"} onClick={() => setSelectedKeys((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; })}><Check className="size-3" /></button> : null}
                                                    <CanvasLibraryCard theme={theme} onOpen={record.kind === "text" ? undefined : () => setPreviewRecord(record)} openLabel="放大预览素材" onInsert={() => onInsert(toCanvasInsertPayload(record))} onRemove={() => void deleteRecords([record])} insertLabel="插入画布" removeLabel="永久删除生成记录" removeTitle="永久删除该生成记录？" removeText="永久删除" cancelText="取消">
                                                        <HistoryCover record={record} scope={`${accountId}:${projectId}`} />
                                                    </CanvasLibraryCard>
                                                </div>
                                            );
                                        })}
                                    </div>
                                );
                            }}
                        </VirtualList>
                    )
                ) : cloudStatus === "loading" ? (
                    <div className="flex items-center justify-center gap-2 pt-16 text-xs opacity-55"><LoaderCircle className="size-4 animate-spin" />正在读取当前项目记录…</div>
                ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={filter === "ai" ? "当前项目暂无 AI 生成记录" : filter === "upload" ? "当前项目暂无上传记录" : "当前项目暂无素材记录"} className="pt-16" />
                )}
            </div>
            {previewRecord ? <HistoryOriginalPreview record={previewRecord} scope={`${accountId}:${projectId}`} onClose={() => setPreviewRecord(null)} /> : null}
        </div>
    );
}

function HistoryCover({ record, scope }: { record: GenerationHistoryRecord; scope: string }) {
    if (record.kind === "text") return <div className="size-full overflow-hidden whitespace-pre-wrap break-words p-2.5 text-[11px] leading-snug opacity-80">{record.text}</div>;
    if (record.kind === "audio") return <div className="flex size-full flex-col items-center justify-center gap-2 p-3 text-center"><Music2 className="size-8 opacity-60" /><span className="line-clamp-2 text-xs opacity-70">{record.title}</span></div>;
    return <HistoryMediaCover record={record} scope={scope} />;
}

function HistoryMediaCover({ record, scope }: { record: GenerationHistoryRecord; scope: string }) {
    const preview = useCanvasMediaPreview({ storageKey: record.storageKey, previewKey: record.id, fallback: record.fallbackUrl, kind: record.kind === "video" ? "video" : "image", scope, projectIds: canvasHistoryPreviewProjectIds(record.canvasNodeIds) }, true);
    return preview.url ? <img src={preview.url} alt="" className="size-full object-cover transition duration-300 group-hover:scale-[1.04]" /> : <HistoryMediaPlaceholder kind={record.kind} />;
}

function HistoryOriginalPreview({ record, scope, onClose }: { record: GenerationHistoryRecord; scope: string; onClose: () => void }) {
    const node = useMemo(() => ({ id: `history-preview:${record.id}`, type: record.kind, title: record.title, position: { x: 0, y: 0 }, width: record.width || 1, height: record.height || 1, metadata: { storageKey: record.storageKey, content: record.fallbackUrl } }) as CanvasNodeData, [record]);
    const original = useCanvasOriginalNode(node, scope);
    const thumbnail = useCanvasMediaPreview({ storageKey: record.storageKey, previewKey: record.id, fallback: record.fallbackUrl, kind: record.kind === "video" ? "video" : "image", scope, projectIds: canvasHistoryPreviewProjectIds(record.canvasNodeIds) }, record.kind !== "audio");
    return <CanvasMediaPreview kind={record.kind === "video" ? "video" : record.kind === "audio" ? "audio" : "image"} url={original.node?.metadata?.content} previewUrl={thumbnail.url} loading={!original.error && !original.node?.metadata?.content} error={original.error} onRetry={original.retry} title={record.title} onClose={onClose} />;
}

function HistoryMediaPlaceholder({ kind }: { kind: GenerationHistoryKind }) {
    const Icon = kind === "video" ? Video : ImageIcon;
    return <div className="grid size-full place-items-center"><Icon className="size-8 opacity-50" /></div>;
}
