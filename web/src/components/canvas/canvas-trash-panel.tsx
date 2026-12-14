import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Drawer, Empty, Spin } from "antd";
import { RotateCcw, Trash2 } from "lucide-react";
import type { CanvasCloudTrashProject } from "@/types/canvas-cloud";
import { useUserStore } from "@/stores/use-user-store";
import { CleanupResults, CleanupSelectionActions, useCleanupSelection } from "./cleanup-selection";
import type { CleanupResult } from "@/services/cleanup-batch";

export function CanvasTrashPanel({
    open,
    projects,
    loading,
    error,
    restoringId,
    purgingId,
    onClose,
    onRefresh,
    onRestore,
    onPurge,
    onPurgeMany,
}: {
    open: boolean;
    projects: CanvasCloudTrashProject[];
    loading: boolean;
    error?: string;
    restoringId?: string;
    purgingId?: string;
    onClose: () => void;
    onRefresh: () => void;
    onRestore: (id: string) => void;
    onPurge: (id: string) => void;
    onPurgeMany: (ids: string[]) => Promise<CleanupResult[]>;
}) {
    const { modal } = App.useApp();
    const accountId = useUserStore(state => state.user?.id);
    const eligible = projects.filter(item => item.purgeState !== "cleanup_pending").map(item => item.id);
    const selection = useCleanupSelection(`${accountId}:${open}`, eligible);
    const [results, setResults] = useState<CleanupResult[]>();
    const [submitting, setSubmitting] = useState(false);
    const session = useRef(0);
    const pending = useRef(false);
    const busy = Boolean(restoringId || purgingId || submitting);
    useEffect(() => {
        session.current++; selection.reset(); setResults(undefined); setSubmitting(false); pending.current = false;
        return () => { session.current++; };
    }, [accountId, open]);
    const confirmBatch = () => {
        const ids = [...selection.ids], version = session.current, account = accountId;
        if (!ids.length || pending.current || busy) return;
        const current = () => session.current === version && useUserStore.getState().user?.id === account;
        modal.confirm({ title: `彻底删除 ${ids.length} 个画布？`, content: "确认后这些项目无法恢复。仍被其他画布、历史或素材库使用的素材会保留。",
            okText: "确认彻底删除", cancelText: "取消", okButtonProps: { danger: true }, onOk: async () => {
                if (!current() || pending.current) return;
                pending.current = true; setSubmitting(true);
                try {
                    const outcome = await onPurgeMany(ids);
                    if (!current()) return;
                    setResults(outcome); selection.remove(outcome.filter(item => item.status === "completed").map(item => item.id));
                } finally {
                    if (current()) { pending.current = false; setSubmitting(false); }
                }
            } });
    };
    return (
        <Drawer title="回收站" placement="right" width={420} open={open} onClose={() => { if (!busy) onClose(); }} closable={!busy}
            footer={<div className="space-y-2"><CleanupSelectionActions selection={selection} total={eligible.length} disabled={busy || loading || Boolean(error)} onDelete={confirmBatch} label="彻底删除" />
                {selection.selecting && <p className="text-xs opacity-65">全选包含屏幕外项目，正在处理的项目会跳过。</p>}
                {busy && <p role="status" className="text-sm">正在提交删除，请保持页面打开</p>}
            </div>}>
            <p className="mb-5 text-sm text-stone-500">项目在回收站保留 3 天，也可提前彻底删除。项目删除与素材释放分开处理：生成历史仍保留 30 天，其他项目、资产库使用中的素材和受保护的备份会继续保留；云空间以实际释放结果为准。</p>
            <CleanupResults results={results} accepted />
            {error ? (
                <Alert
                    type="warning"
                    showIcon
                    message={error}
                    action={
                        <Button size="small" onClick={onRefresh}>
                            重试
                        </Button>
                    }
                />
            ) : null}
            {loading ? (
                <div className="py-12 text-center">
                    <Spin size="small" /> <span className="ml-2 text-sm text-stone-500">正在读取回收站…</span>
                </div>
            ) : projects.length ? (
                <div className="space-y-3">
                    {projects.map((item) => {
                        const cleaning = item.purgeState === "cleanup_pending";
                        const failed = item.purgeState === "cleanup_failed";
                        const canRestore = item.purgeState === "trashed";
                        const itemBusy = busy || cleaning;
                        return (
                            <article key={item.id} className="rounded-xl border border-stone-200 p-4 dark:border-stone-700">
                                <div className="flex items-center gap-2">
                                    {selection.selecting && <Checkbox aria-label={`选择画布 ${item.name}`} checked={selection.ids.includes(item.id)} disabled={itemBusy} onChange={() => selection.toggle(item.id)} />}
                                    <h3 className="font-medium">{item.name}</h3>
                                </div>
                                <p className="mt-2 text-xs text-stone-500">
                                    删除于 {new Date(item.deletedAt).toLocaleString()} · 到期于 {new Date(item.expiresAt).toLocaleString()}
                                </p>
                                <p className="mt-1 text-xs text-stone-500">
                                    {item.nodeCount} 个节点 · {item.edgeCount} 条连线
                                </p>
                                <div className="mt-3 flex flex-wrap gap-2">
                                    {canRestore ? (
                                        <Button size="small" loading={restoringId === item.id} disabled={itemBusy} icon={<RotateCcw className="size-3" />} onClick={() => onRestore(item.id)}>
                                            恢复
                                        </Button>
                                    ) : null}
                                    <Button danger size="small" loading={purgingId === item.id || cleaning} disabled={itemBusy} icon={<Trash2 className="size-3" />} onClick={() => onPurge(item.id)}>
                                        {failed ? "重试彻底删除" : cleaning ? "后台处理中" : "彻底删除"}
                                    </Button>
                                </div>
                                <p className="mt-2 text-xs text-stone-500">
                                    {cleaning ? "项目已不可恢复，正在处理删除；受保护的素材会继续保留。" : failed ? "上次处理未完成，可重试；尚未确认释放的素材仍会保留。" : "彻底删除后项目无法恢复；素材有其他用途或保护要求时，不会立即释放空间。"}
                                </p>
                            </article>
                        );
                    })}
                </div>
            ) : !loading ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="回收站是空的" />
            ) : null}
        </Drawer>
    );
}
