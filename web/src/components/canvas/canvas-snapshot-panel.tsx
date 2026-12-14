import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Checkbox, Drawer, Empty, Spin } from "antd";
import { ChevronDown, ChevronUp, CopyPlus, History, RefreshCw, RotateCcw } from "lucide-react";

import type { CanvasSnapshotRestorePlan } from "@/lib/canvas/canvas-snapshot-restore";
import { canvasThemes } from "@/lib/canvas-theme";
import { getCanvasProjectSnapshot, listCanvasProjectSnapshots, type CanvasProjectSnapshot, type CanvasProjectSnapshotSummary } from "@/services/api/canvas-project-snapshots";
import { prepareCanvasSnapshotRestore, type PreparedCanvasSnapshotRestore } from "@/services/canvas-snapshot-restore";
import { useThemeStore } from "@/stores/use-theme-store";

export type CanvasSnapshotPanelProps = {
    open: boolean;
    projectId: string;
    currentNodeIds?: readonly string[];
    canRestore?: boolean;
    onClose: () => void;
    onRestoreSelection: (prepared: PreparedCanvasSnapshotRestore, selectedNodeIds: readonly string[], signal: AbortSignal) => Promise<CanvasSnapshotRestorePlan>;
    onCreateProjectCopy?: (prepared: PreparedCanvasSnapshotRestore, signal: AbortSignal) => Promise<void>;
};

export function CanvasSnapshotPanel({ open, projectId, currentNodeIds = [], canRestore = true, onClose, onRestoreSelection, onCreateProjectCopy }: CanvasSnapshotPanelProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [refreshKey, setRefreshKey] = useState(0);
    const [detailRefreshKey, setDetailRefreshKey] = useState(0);
    const [snapshots, setSnapshots] = useState<CanvasProjectSnapshotSummary[]>([]);
    const [listState, setListState] = useState<{ loading: boolean; error?: string }>({ loading: false });
    const [snapshotId, setSnapshotId] = useState<string>();
    const [snapshot, setSnapshot] = useState<CanvasProjectSnapshot>();
    const [showRecoveryPoints, setShowRecoveryPoints] = useState(false);
    const [detailState, setDetailState] = useState<{ loading: boolean; error?: string }>({ loading: false });
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [action, setAction] = useState<"restore" | "copy">();
    const [feedback, setFeedback] = useState<string>();
    const actionController = useRef<AbortController | undefined>(undefined);
    const currentNodeKey = currentNodeIds.join("\u0000");
    const existingIds = useMemo(() => new Set(currentNodeIds), [currentNodeKey]);
    const existingIdsRef = useRef(existingIds);
    existingIdsRef.current = existingIds;
    const recentSnapshots = snapshots.slice(0, 50);
    const recoverySnapshots = snapshots.slice(50);

    useEffect(() => {
        if (!open || !projectId) return;
        const controller = new AbortController();
        setListState({ loading: true });
        setFeedback(undefined);
        void listCanvasProjectSnapshots(projectId, controller.signal).then((items) => {
            if (controller.signal.aborted) return;
            setSnapshots(items);
            setListState({ loading: false });
            setSnapshotId((current) => current && items.some((item) => item.id === current) ? current : items[0]?.id);
        }).catch((error) => {
            if (!controller.signal.aborted) setListState({ loading: false, error: errorMessage(error, "读取保存版本失败，请稍后重试") });
        });
        return () => controller.abort();
    }, [open, projectId, refreshKey]);

    useEffect(() => {
        if (!open || !projectId || !snapshotId) {
            setSnapshot(undefined);
            return;
        }
        const controller = new AbortController();
        setSnapshot(undefined);
        setSelectedIds(new Set());
        setDetailState({ loading: true });
        setFeedback(undefined);
        void getCanvasProjectSnapshot(projectId, snapshotId, controller.signal).then((detail) => {
            if (controller.signal.aborted) return;
            setSnapshot(detail);
            setSelectedIds(new Set(detail.document.nodes.filter((node) => !existingIdsRef.current.has(node.id)).map((node) => node.id)));
            setDetailState({ loading: false });
        }).catch((error) => {
            if (!controller.signal.aborted) setDetailState({ loading: false, error: errorMessage(error, "读取版本内容失败，请稍后重试") });
        });
        return () => controller.abort();
    }, [detailRefreshKey, open, projectId, snapshotId]);

    useEffect(() => () => actionController.current?.abort(), []);

    const close = () => {
        actionController.current?.abort();
        onClose();
    };
    const toggleNode = (id: string, checked: boolean) => setSelectedIds((current) => {
        const next = new Set(current);
        if (checked) next.add(id); else next.delete(id);
        return next;
    });
    const runAction = async (kind: "restore" | "copy") => {
        if (!snapshot || action || (kind === "restore" && (!selectedIds.size || !canRestore))) return;
        const controller = new AbortController();
        actionController.current?.abort();
        actionController.current = controller;
        setAction(kind);
        setFeedback(undefined);
        try {
            const selectedNodeIds = [...selectedIds];
            const prepared = await prepareCanvasSnapshotRestore(snapshot, projectId, controller.signal, kind === "restore" ? {
                selectedNodeIds,
                existingNodeIds: [...existingIdsRef.current],
            } : undefined);
            controller.signal.throwIfAborted();
            if (kind === "copy") {
                await onCreateProjectCopy?.(prepared, controller.signal);
                setFeedback("已创建独立项目副本，素材已复制为新项目自己的原件。");
            } else {
                const result = await onRestoreSelection(prepared, selectedNodeIds, controller.signal);
                setFeedback(restoreFeedback(result));
            }
        } catch (error) {
            if (!controller.signal.aborted) setFeedback(errorMessage(error, kind === "copy" ? "创建项目副本失败，请稍后重试" : "恢复所选节点失败，请稍后重试"));
        } finally {
            if (actionController.current === controller) {
                actionController.current = undefined;
                setAction(undefined);
            }
        }
    };

    return (
        <Drawer title={<span className="flex items-center gap-2"><History className="size-4" />保存版本</span>} placement="right" width={560} open={open} onClose={close}>
            <p className="mb-4 text-sm" style={{ color: theme.node.muted }}>选择过去保存的版本，只恢复需要的节点。当前画布内容不会被覆盖，也不会重新启动生成任务。</p>
            {listState.error ? <Alert className="mb-3" type="warning" showIcon message={listState.error} action={<Button size="small" onClick={() => setRefreshKey((value) => value + 1)}>重试</Button>} /> : null}
            {listState.loading ? <Loading label="正在读取保存版本…" color={theme.node.muted} /> : snapshots.length ? <div className="mb-5">
                <div className="mb-2 flex items-center justify-between">
                    <span className="text-sm font-medium" style={{ color: theme.node.text }}>最近保存</span>
                    <span className="text-xs" style={{ color: theme.node.muted }}>最多 50 个版本</span>
                </div>
                <div className="flex gap-2 overflow-x-auto pb-1">
                    {recentSnapshots.map((item) => {
                        const active = item.id === snapshotId;
                        return <button key={item.id} type="button" className="min-w-44 rounded-lg border p-3 text-left transition" style={{ borderColor: active ? theme.node.selectionStroke : theme.toolbar.border, background: active ? theme.toolbar.itemHover : "transparent", color: theme.node.text }} onClick={() => setSnapshotId(item.id)}>
                            <span className="block truncate text-sm font-medium">{formatTime(item.createdAt)}</span>
                            <span className="mt-1 block text-xs" style={{ color: theme.node.muted }}>{item.nodeCount} 个节点 · {item.edgeCount} 条连线</span>
                        </button>;
                    })}
                </div>
                {recoverySnapshots.length ? <div className="mt-3 border-t pt-3" style={{ borderColor: theme.toolbar.border }}>
                    <button type="button" aria-expanded={showRecoveryPoints} className="flex w-full items-center justify-between py-1 text-sm" style={{ color: theme.node.text }} onClick={() => setShowRecoveryPoints((value) => !value)}>
                        <span>更早恢复点（{recoverySnapshots.length}）</span>
                        {showRecoveryPoints ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                    </button>
                    <p className="mt-1 text-xs" style={{ color: theme.node.muted }}>最近 7 天按小时保留，用于找回被频繁保存挤出的内容。</p>
                    {showRecoveryPoints ? <div aria-label="更早恢复点" className="mt-2 grid max-h-56 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                        {recoverySnapshots.map((item) => {
                            const active = item.id === snapshotId;
                            return <button key={item.id} type="button" className="min-w-0 rounded-lg border p-3 text-left transition" style={{ borderColor: active ? theme.node.selectionStroke : theme.toolbar.border, background: active ? theme.toolbar.itemHover : "transparent", color: theme.node.text }} onClick={() => setSnapshotId(item.id)}>
                                <span className="block truncate text-sm font-medium">{formatTime(item.createdAt)}</span>
                                <span className="mt-1 block text-xs" style={{ color: theme.node.muted }}>{item.nodeCount} 个节点 · {item.edgeCount} 条连线</span>
                            </button>;
                        })}
                    </div> : null}
                </div> : null}
            </div> : !listState.error ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有可恢复的保存版本" /> : null}

            {detailState.error ? <Alert type="warning" showIcon message={detailState.error} action={<Button size="small" onClick={() => setDetailRefreshKey((value) => value + 1)}>重试</Button>} /> : null}
            {detailState.loading ? <Loading label="正在读取版本内容…" color={theme.node.muted} /> : snapshot ? <>
                <div className="mb-2 flex items-center justify-between">
                    <span className="text-sm font-medium">选择要恢复的节点（{selectedIds.size}/{snapshot.document.nodes.length}）</span>
                    <button type="button" className="flex items-center gap-1 px-2 py-1 text-xs" style={{ color: theme.node.muted }} onClick={() => setSelectedIds(new Set(snapshot.document.nodes.filter((node) => !existingIds.has(node.id)).map((node) => node.id)))}><RefreshCw className="size-3" />重新全选</button>
                </div>
                <div className="max-h-[45vh] space-y-1 overflow-y-auto pr-1">
                    {snapshot.document.nodes.map((node) => {
                        const exists = existingIds.has(node.id);
                        return <label key={node.id} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3" style={{ borderColor: theme.toolbar.border, color: theme.node.text, opacity: exists ? 0.65 : 1 }}>
                            <Checkbox checked={selectedIds.has(node.id)} onChange={(event) => toggleNode(node.id, event.target.checked)} />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium">{node.title || nodeTypeLabel(node.type)}</span>
                                <span className="mt-1 block text-xs" style={{ color: theme.node.muted }}>位置 X {formatCoordinate(node.position.x)} · Y {formatCoordinate(node.position.y)} · {nodeTypeLabel(node.type)}</span>
                                {exists ? <span className="mt-1 block text-xs" style={{ color: theme.node.muted }}>当前画布已有同编号节点，恢复时会跳过，不会覆盖。</span> : null}
                            </span>
                        </label>;
                    })}
                </div>
                {feedback ? <Alert className="mt-3" type={feedback.includes("失败") ? "warning" : "info"} showIcon message={feedback} /> : null}
                {!canRestore ? <Alert className="mt-3" type="warning" showIcon message="当前页面没有编辑权，暂时不能把节点恢复到此画布。" /> : null}
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                    {onCreateProjectCopy ? <Button icon={<CopyPlus className="size-4" />} loading={action === "copy"} disabled={Boolean(action)} onClick={() => void runAction("copy")}>另存为新项目</Button> : null}
                    <Button type="primary" icon={<RotateCcw className="size-4" />} loading={action === "restore"} disabled={Boolean(action) || !selectedIds.size || !canRestore} onClick={() => void runAction("restore")}>恢复所选节点</Button>
                </div>
            </> : null}
        </Drawer>
    );
}

function Loading({ label, color }: { label: string; color: string }) {
    return <div className="py-10 text-center"><Spin size="small" /><span className="ml-2 text-sm" style={{ color }}>{label}</span></div>;
}

function restoreFeedback(result: CanvasSnapshotRestorePlan) {
    const skipped = result.skippedExistingNodeIds.length + result.skippedExistingEdgeIds.length;
    const invalid = result.skippedDanglingEdgeIds.length + result.clearedGroupNodeIds.length;
    return `已恢复 ${result.addedNodes.length} 个节点、${result.addedConnections.length} 条连线${skipped ? `；跳过 ${skipped} 个已有编号` : ""}${invalid ? `；安全移除 ${invalid} 个失效关系` : ""}${result.skippedUnknownNodeIds.length ? "；部分节点状态已变化，请重新选择后恢复" : ""}。`;
}

function nodeTypeLabel(type: string) {
    return ({ image: "图片", video: "视频", audio: "音频", text: "文本", group: "分组", "panorama:viewer": "全景图" } as Record<string, string>)[type] || "节点";
}

function errorMessage(error: unknown, fallback: string) {
    return error instanceof Error && error.message ? error.message : fallback;
}

function formatTime(value: string) {
    return new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function formatCoordinate(value: number) {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
