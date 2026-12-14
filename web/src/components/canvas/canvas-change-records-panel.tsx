import { useEffect, useRef, useState } from "react";
import { Alert, Button, Drawer, Empty, Input, Spin, Tag } from "antd";
import { FileClock, RefreshCw } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { listCanvasProjectChanges } from "@/services/api/canvas-project-changes";
import { flushCanvasChangeDiagnostics, readCanvasChangeDiagnosticStatus, type CanvasChangeDiagnosticStatus } from "@/services/canvas-change-diagnostics";
import { createCanvasChangeRecordLoader, emptyCanvasChangeRecordsView, type CanvasChangeRecordsView } from "@/services/canvas-change-record-loader";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasChangeRecord } from "@/types/canvas-change-records";

const PAGE_LIMIT = 30;
const ID_PREVIEW_LIMIT = 6;

const SOURCE_LABELS: Record<string, string> = {
    edit: "编辑",
    delete: "删除",
    connect: "连线",
    undo: "撤销",
    redo: "重做",
    restore: "恢复",
    task_result: "生成结果",
    history_link: "历史关联",
    cloud_adoption: "云端接纳",
    save_failed: "保存失败",
    save_conflict: "保存冲突",
    diagnostic: "运行诊断",
    unknown: "未知",
};

/**
 * 画布菜单里的只读面板：服务器确认的节点增删与浏览器自报的事实分开显示。
 * 它不提供自动恢复，也不能复活素材或重新启动任务。
 */
export function CanvasChangeRecordsPanel({ open, projectId, currentNodeIds = [], onClose }: {
    open: boolean;
    projectId: string;
    currentNodeIds?: readonly string[];
    onClose: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [view, setView] = useState<CanvasChangeRecordsView>(emptyCanvasChangeRecordsView);
    const [filterDraft, setFilterDraft] = useState("");
    const [nodeFilter, setNodeFilter] = useState("");
    const [refreshKey, setRefreshKey] = useState(0);
    const [status, setStatus] = useState<{ value: CanvasChangeDiagnosticStatus; unavailable: boolean }>({ value: { pending: 0, blocked: 0, dropped: 0 }, unavailable: false });
    const loaderRef = useRef<ReturnType<typeof createCanvasChangeRecordLoader> | undefined>(undefined);

    useEffect(() => {
        const loader = createCanvasChangeRecordLoader({
            load: (projectIdOfQuery, query, signal) => listCanvasProjectChanges(projectIdOfQuery, query, signal),
            onChange: setView,
            onError: (error) => errorMessage(error, "读取节点变更记录失败，请稍后重试"),
            pageSize: PAGE_LIMIT,
        });
        loaderRef.current = loader;
        return () => {
            loader.dispose();
            loaderRef.current = undefined;
        };
    }, []);

    useEffect(() => {
        if (!open || !projectId) {
            loaderRef.current?.dispose();
            setView(emptyCanvasChangeRecordsView);
            return;
        }
        // 打开面板是一个已有触发点：先补报等待中的本机诊断，再读取缓存缺口。
        // 本机诊断失败只影响本机那一段，绝不阻塞服务器记录查询，也不返回业务失败。
        void flushCanvasChangeDiagnostics()
            .then(() => readCanvasChangeDiagnosticStatus())
            .then((value) => setStatus({ value, unavailable: false }))
            .catch(() => setStatus((current) => ({ ...current, unavailable: true })));
        void loaderRef.current?.open({ projectId, filter: nodeFilter });
    }, [nodeFilter, open, projectId, refreshKey]);

    const records = view.records;
    const savedCount = records.filter((record) => record.kind === "saved").length;
    const reportedCount = records.length - savedCount;

    return (
        <Drawer title={<span className="flex items-center gap-2"><FileClock className="size-4" />节点变更记录</span>} placement="right" width={620} open={open} onClose={onClose}>
            <p className="mb-3 text-sm" style={{ color: theme.node.muted }}>
                服务器确认：已经保存到云端的节点和连线增删。操作来源由浏览器提供，仅供排查，不能据此认定是用户主动删除。浏览器报告：本机观察到的情况，未经服务器核实。记录保留 7 天。
            </p>
            <div className="mb-3 flex flex-wrap items-center gap-2">
                <Input.Search
                    allowClear
                    value={filterDraft}
                    placeholder="按节点编号筛选（可粘贴当前画布节点编号）"
                    onChange={(event) => setFilterDraft(event.target.value)}
                    onSearch={(value) => setNodeFilter(value.trim())}
                    style={{ maxWidth: 360 }}
                />
                {nodeFilter ? <Tag closable onClose={() => { setFilterDraft(""); setNodeFilter(""); }}>仅看节点 {nodeFilter}</Tag> : null}
                <Button size="small" icon={<RefreshCw className="size-3" />} onClick={() => setRefreshKey((value) => value + 1)}>刷新</Button>
                <span className="text-xs" style={{ color: theme.node.muted }}>
                    本次已加载 {records.length} 条（服务器确认 {savedCount} · 浏览器报告 {reportedCount}）{currentNodeIds.length ? ` · 当前画布 ${currentNodeIds.length} 个节点` : ""}
                </span>
            </div>
            {status.unavailable ? (
                <Alert className="mb-3" type="warning" showIcon message="本机诊断不可用，本机报告可能不完整；服务器确认的记录不受影响。" />
            ) : status.value.dropped > 0 || status.value.pending > 0 || status.value.blocked > 0 ? (
                <Alert
                    className="mb-3"
                    type={status.value.dropped > 0 ? "warning" : "info"}
                    showIcon
                    message={`本机诊断：待补报 ${status.value.pending} 条${status.value.blocked ? `，暂缓 ${status.value.blocked} 条` : ""}${status.value.dropped ? `；因过期、容量或写入失败未保留 ${status.value.dropped} 条，本机报告不完整` : ""}`}
                />
            ) : null}
            {view.error ? <Alert className="mb-3" type="warning" showIcon message={view.error} action={<Button size="small" onClick={() => setRefreshKey((value) => value + 1)}>重试</Button>} /> : null}
            {view.loading ? (
                <div className="py-10 text-center"><Spin size="small" /><span className="ml-2 text-sm" style={{ color: theme.node.muted }}>正在读取节点变更记录…</span></div>
            ) : records.length ? (
                <div className="space-y-2">
                    {records.map((record) => <ChangeRecordRow key={record.id} record={record} muted={theme.node.muted} text={theme.node.text} border={theme.toolbar.border} />)}
                    {view.nextCursor ? (
                        <div className="pt-2 text-center">
                            <Button loading={view.loadingMore} onClick={() => void loaderRef.current?.loadMore()}>加载更多</Button>
                        </div>
                    ) : <p className="pt-2 text-center text-xs" style={{ color: theme.node.muted }}>已到最早一条记录</p>}
                </div>
            ) : !view.error ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={nodeFilter ? "这个节点还没有变更记录" : "还没有节点变更记录"} /> : null}
        </Drawer>
    );
}

function ChangeRecordRow({ record, muted, text, border }: { record: CanvasChangeRecord; muted: string; text: string; border: string }) {
    const saved = record.kind === "saved";
    const added = saved ? (record.delta?.addedNodes.map((node) => node.id) || []) : (record.addedNodeIds || []);
    const removed = saved ? (record.delta?.removedNodes.map((node) => node.id) || []) : (record.removedNodeIds || []);
    const addedEdges = saved ? (record.delta?.addedEdges || []) : [];
    const removedEdges = saved ? (record.delta?.removedEdges || []) : [];
    return (
        <article className="rounded-lg border p-3" style={{ borderColor: border, color: text }}>
            <header className="flex flex-wrap items-center gap-2">
                <Tag color={saved ? "blue" : "orange"}>{saved ? "服务器确认" : "浏览器报告"}</Tag>
                <span className="text-xs" style={{ color: muted }}>#{record.sequence} · {saved ? `记录时间（服务器）${formatTime(record.createdAt)}` : `收到时间（服务器）${formatTime(record.createdAt)}`}</span>
                {!saved ? <span className="text-xs" style={{ color: muted }}>本机观察时间（浏览器提供）：{record.observedAt ? formatTime(record.observedAt) : "未知"}</span> : null}
                {record.source ? <span className="text-xs">事件：{SOURCE_LABELS[record.source] || record.source}{record.outcome ? `（${outcomeLabel(record.outcome)}）` : ""}</span> : null}
                <span className="text-xs" style={{ color: muted }}>操作来源（浏览器提供）：{sourceLabels(record.context)}</span>
            </header>
            <p className="mt-2 text-sm">
                {saved
                    ? `服务器确认：保存后新增 ${added.length} 个节点、移除 ${removed.length} 个节点；新增 ${addedEdges.length} 条连线、移除 ${removedEdges.length} 条连线。`
                    : record.diagnostic ? `本机诊断：${({ operation: "画布操作", sync: "保存与同步", generation: "生成任务", media: "素材转存", display: "资源显示", runtime: "运行异常" })[record.diagnostic.category]}${record.diagnostic.code ? ` · ${record.diagnostic.code}` : ""}。`
                    : `本机自报（未经服务器确认）：新增 ${added.length} 个节点、移除 ${removed.length} 个节点。`}
            </p>
            {added.length || removed.length ? (
                <p className="mt-1 break-all text-xs" style={{ color: muted }}>
                    {added.length ? <span>新增：{preview(added)}{added.length > ID_PREVIEW_LIMIT ? ` 等 ${added.length} 个` : ""}　</span> : null}
                    {removed.length ? <span>移除：{preview(removed)}{removed.length > ID_PREVIEW_LIMIT ? ` 等 ${removed.length} 个` : ""}</span> : null}
                </p>
            ) : null}
            {saved && (record.baseRevision || record.editorSessionId) ? (
                <p className="mt-1 break-all text-xs" style={{ color: muted }}>
                    {record.baseRevision ? `保存前版本 ${short(record.baseRevision)}` : ""}
                    {record.editorSessionId ? ` · 编辑会话 ${short(record.editorSessionId)}` : ""}
                </p>
            ) : null}
        </article>
    );
}

function preview(ids: string[]) {
    return ids.slice(0, ID_PREVIEW_LIMIT).join("、");
}

/** 旧记录或来源不足时明确显示未知/不完整，不把浏览器提供的标签当成已证实事实。 */
function sourceLabels(context: CanvasChangeRecord["context"]) {
    const labels = (context?.sources || []).map((source) => SOURCE_LABELS[source] || source);
    const value = labels.length ? labels.join("、") : "未知";
    return context && context.complete ? value : `${value} · 来源不完整`;
}

function short(value: string) {
    return value.length > 12 ? `${value.slice(0, 8)}…` : value;
}

function outcomeLabel(outcome: string) {
    return ({ started: "已开始", completed: "已完成", failed: "失败" } as Record<string, string>)[outcome] || outcome;
}

function formatTime(value: string) {
    return new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function errorMessage(error: unknown, fallback: string) {
    return error instanceof Error && error.message ? error.message : fallback;
}
