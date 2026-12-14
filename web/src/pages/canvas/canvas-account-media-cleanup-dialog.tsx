import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, List, Modal, Tag } from "antd";
import { CleanupResults, CleanupSelectionActions, useCleanupSelection } from "@/components/canvas/cleanup-selection";
import { formatAccountMediaStorageBytes } from "@/services/account-media-storage";
import { publishLocalDataInvalidation } from "@/lib/local-data-invalidation";
import { evaluateAccountMediaStorageObjectCleanup } from "@/services/account-media-storage-cleanup";
import { deleteAccountMediaStorageObject, listAccountMediaStorageObjects } from "@/services/api/account-media-storage";
import { collectCanvasCloudMediaRetentionManifest } from "@/services/canvas-cloud-media-retention";
import { runCleanupBatch, type CleanupResult } from "@/services/cleanup-batch";
import { useUserStore } from "@/stores/use-user-store";
import type { AccountMediaStorageObject } from "@/types/account-media-storage";

export function CanvasAccountMediaCleanupDialog({ userId, open, onClose }: { userId: string; open: boolean; onClose: () => void }) {
    const { modal } = App.useApp();
    const [items, setItems] = useState<AccountMediaStorageObject[]>([]);
    const [error, setError] = useState<string>();
    const [loading, setLoading] = useState(false);
    const [progress, setProgress] = useState<{ done: number; total: number }>();
    const [results, setResults] = useState<CleanupResult[]>();
    const requestRef = useRef(0);
    const operationRef = useRef(false);
    const session = useRef(0);
    const currentProps = useRef({ userId, open });
    currentProps.current = { userId, open };
    const selection = useCleanupSelection(`${userId}:${open}`, items.map(item => item.id));
    const current = (account: string, version: number) => session.current === version && currentProps.current.open
        && currentProps.current.userId === account && useUserStore.getState().user?.id === account
        && useUserStore.getState().sessionStatus === "authenticated";

    const load = async () => {
        const version = session.current, account = userId, request = ++requestRef.current;
        setLoading(true); setError(undefined); setItems([]);
        try {
            const [response, manifest] = await Promise.all([listAccountMediaStorageObjects(), collectCanvasCloudMediaRetentionManifest(undefined, userId)]);
            if (!current(account, version) || request !== requestRef.current) return;
            if (!manifest.completeLocalRoots) throw new Error("本机素材引用尚未完整读取，暂时无法确认可删除素材，请稍后刷新。");
            setItems(response.items.filter(item => evaluateAccountMediaStorageObjectCleanup(item, manifest).allowed));
        } catch (reason) {
            if (current(account, version) && request === requestRef.current) setError(reason instanceof Error ? reason.message : "可清理素材读取失败，请重试");
        } finally {
            if (current(account, version) && request === requestRef.current) setLoading(false);
        }
    };
    useEffect(() => {
        session.current++; requestRef.current++; operationRef.current = false;
        setItems([]); setError(undefined); setResults(undefined); setProgress(undefined); setLoading(false); selection.reset();
        if (open) void load();
        return () => { session.current++; requestRef.current++; };
    }, [open, userId]);

    const remove = async (chosen: AccountMediaStorageObject[], account = userId, version = session.current) => {
        if (!chosen.length || operationRef.current || !current(account, version)) return;
        operationRef.current = true; setResults(undefined); setProgress({ done: 0, total: chosen.length });
        try {
            const byId = new Map(chosen.map(item => [item.id, item]));
            const outcome = await runCleanupBatch(chosen.map(item => item.id), {
                current: () => current(account, version),
                onProgress: (done, total) => setProgress({ done, total }),
                remove: async id => {
                    const manifest = await collectCanvasCloudMediaRetentionManifest(undefined, userId);
                    if (!current(account, version)) throw new Error("账号或页面已变化，停止后续删除");
                    if (!evaluateAccountMediaStorageObjectCleanup(byId.get(id)!, manifest).allowed) {
                        throw Object.assign(new Error("本机仍有引用或引用读取不完整，素材已保留"), { code: "LOCAL_MEDIA_PROTECTED" });
                    }
                    await deleteAccountMediaStorageObject(id);
                },
            });
            if (!current(account, version)) return;
            setResults(outcome);
            selection.remove(outcome.filter(item => item.status !== "failed").map(item => item.id));
            publishLocalDataInvalidation({ domain: "account-media-storage", userId: account });
            await load();
        } finally {
            if (current(account, version)) { operationRef.current = false; setProgress(undefined); }
        }
    };
    const confirmBatch = () => {
        const chosen = items.filter(item => selection.ids.includes(item.id));
        const account = userId, version = session.current;
        if (!chosen.length || operationRef.current) return;
        modal.confirm({ title: `删除 ${chosen.length} 个素材？`, content: "删除后无法恢复。删除前会重新检查引用，仍在使用的素材会自动跳过。",
            okText: "确认删除", cancelText: "取消", okButtonProps: { danger: true }, onOk: () => remove(chosen, account, version) });
    };
    const busy = Boolean(progress);
    return <Modal open={open} onCancel={() => { if (!operationRef.current) onClose(); }} title="清理生成原文件" width={620}
        styles={{ body: { maxHeight: "60vh", overflowY: "auto" } }}
        closable={!busy} maskClosable={!busy} footer={<div className="space-y-3 text-left">
            <CleanupSelectionActions selection={selection} disabled={busy || loading || Boolean(error)} total={items.length} onDelete={confirmBatch} />
            <div className="flex justify-between gap-2"><Button disabled={busy || loading} onClick={() => void load()}>刷新</Button><Button disabled={busy} onClick={onClose}>关闭</Button></div>
        </div>}>
        <Alert className="mb-4" type="info" showIcon title="这里只显示已确认可以清理的原文件"
            description="仍被画布、历史、草稿、素材库或任务使用，以及需要继续保留的原文件不会显示。删除前会再次核对；全选包含屏幕外的全部候选素材。" />
        {error && <Alert className="mb-4" type="warning" showIcon title={error} />}
        <CleanupResults results={results} />
        {progress && <p role="status">正在处理 {progress.done} / {progress.total}，请保持页面打开</p>}
        <List loading={loading} dataSource={items} locale={{ emptyText: error ? "暂时无法确认可删除素材" : "没有可清理的生成原文件" }}
            renderItem={item => <List.Item actions={selection.selecting ? [] : [<Button key="delete" danger disabled={busy || loading} onClick={() => void remove([item])}>删除并释放空间</Button>]}>
                {selection.selecting && <Checkbox className="mr-3" aria-label={`选择素材 ${item.id}`} checked={selection.ids.includes(item.id)} disabled={busy || loading} onChange={() => selection.toggle(item.id)} />}
                <List.Item.Meta title={<span className="flex items-center gap-2"><Tag>{mediaKindLabel(item.mediaKind)}</Tag>{formatAccountMediaStorageBytes(item.byteSize)}</span>}
                    description={`${new Date(item.createdAt).toLocaleString()} · 任务 ${item.sourceId}`} />
            </List.Item>} />
    </Modal>;
}

function mediaKindLabel(kind: AccountMediaStorageObject["mediaKind"]) {
    return kind === "image" ? "图片" : kind === "video" ? "视频" : "音频";
}
