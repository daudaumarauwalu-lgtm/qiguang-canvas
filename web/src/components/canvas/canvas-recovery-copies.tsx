import { useCallback, useEffect, useRef, useState } from "react";
import { App, Button, Modal } from "antd";
import { History } from "lucide-react";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { readCanvasRecoveryCopies, removeCanvasRecoveryCopy, type CanvasRecoveryCopy } from "@/stores/canvas/use-canvas-store";
import { useCanvasBackupOperation } from "./use-canvas-backup-operation";
import { CanvasBackupProgress } from "./canvas-backup-progress";

import { readRecoveryCheckRecords, requestCanvasRecoveryCheck, recoveryCheckMessage, type RecoveryCheckRecords } from "@/services/canvas-cloud-recovery-storage";
import { RECOVERY_ACTIVITY_EVENT, type RecoveryActivity } from '@/services/canvas-cloud-recovery-storage';

const activityMessage: Record<RecoveryActivity['activity'], string> = {
    queued: '已排队，稍后核对', running: '正在核对云端内容', offline: '当前离线，联网后自动核对',
    unsupported: '当前浏览器不支持安全核对，记录已保留', failed: '核对未完成，稍后自动重试', finished: '',
};

/** Explicit downloads of rejected edits; never imports or changes a cloud project. */
export function CanvasRecoveryCopies({ userId, compact = false }: { userId?: string; compact?: boolean }) {
    const currentUser = useRef(userId);
    currentUser.current = userId;
    const [copies, setCopies] = useState<CanvasRecoveryCopy[]>([]);
    const [checks, setChecks] = useState<RecoveryCheckRecords>({});
    const [activity, setActivity] = useState<Record<string, RecoveryActivity['activity']>>({});
    const [open, setOpen] = useState(false);
    const [error, setError] = useState("");
    const [readError, setReadError] = useState("");
    const [backupResult, setBackupResult] = useState("");
    const [exportingDiagnostics, setExportingDiagnostics] = useState(false);
    const [diagnosticStage, setDiagnosticStage] = useState("");
    const [diagnosticText, setDiagnosticText] = useState("");
    useEffect(() => { setDiagnosticText(""); }, [userId, open]);
    const backup = useCanvasBackupOperation();
    useEffect(() => {
        setError(""); setBackupResult("");
        backup.cancel();
    }, [userId, backup.cancel]);
    const { modal } = App.useApp();
    useEffect(() => {
        setActivity({});
        const changed = (event: Event) => {
            const detail = (event as CustomEvent<RecoveryActivity>).detail;
            if (detail.userId === currentUser.current) setActivity(value => ({ ...value, [detail.cloudProjectId]: detail.activity }));
        };
        window.addEventListener(RECOVERY_ACTIVITY_EVENT, changed);
        return () => window.removeEventListener(RECOVERY_ACTIVITY_EVENT, changed);
    }, [userId]);
    const refresh = useCallback(async () => {
        try {
            const [next, records] = await Promise.all([readCanvasRecoveryCopies(userId), userId ? readRecoveryCheckRecords(userId) : null]);
            if (currentUser.current !== userId) return;
            setCopies(next); setChecks(records || {}); setReadError("");
            if (!next.length) setOpen(false);
        }
        catch { if (currentUser.current !== userId) return; setReadError("本机待恢复内容暂时无法读取，请保留浏览器数据后重试。"); }
    }, [userId]);
    useEffect(() => {
        void refresh();
        const focus = () => { void refresh(); };
        window.addEventListener("focus", focus);
        window.addEventListener("canvas-recovery-copies-changed", focus);
        window.addEventListener("canvas-recovery-checks-changed", focus);
        return () => { window.removeEventListener("canvas-recovery-checks-changed", focus); window.removeEventListener("focus", focus); window.removeEventListener("canvas-recovery-copies-changed", focus); };
    }, [refresh]);
    const download = async (copy: CanvasRecoveryCopy) => {
        setError(""); setBackupResult("");
        try {
            const completed = await backup.run(options => exportCanvasProjects([copy.project], `${copy.project.title}-待恢复内容`, options));
            if (completed && currentUser.current === userId) setBackupResult(`“${copy.project.title}”备份已打包，已向浏览器发起 ZIP 下载。请到浏览器下载列表确认是否保存成功；网页无法确认文件已写入磁盘。`);
        }
        catch (cause) {
            if (currentUser.current === userId) setError(`“${copy.project.title}”下载未完成：${cause instanceof Error ? cause.message : "请重试"}。待恢复内容仍保留。`);
        }
    };
    const remove = (copy: CanvasRecoveryCopy) => modal.confirm({
        title: "删除这份本机恢复记录？",
        content: "请先确认已下载或不再需要。此操作只删除这份恢复记录，不修改当前画布或云端作品。",
        okText: "删除恢复记录", cancelText: "保留", okButtonProps: { danger: true },
        onOk: async () => { await removeCanvasRecoveryCopy(copy.id, userId); await refresh(); },
    });
    if (!copies.length && !readError && !error) return null;
    const trigger = <Button type="text" icon={<History className="size-4" />} onClick={() => { setOpen(true); void refresh(); }}>待处理本机修改{copies.length ? ` (${copies.length})` : ""}</Button>;
    return <>
        {compact ? <details className="relative text-sm"><summary className="cursor-pointer px-3 py-1">更多</summary><div className="absolute right-0 top-full z-20 bg-background p-2 whitespace-nowrap">{trigger}</div></details> : trigger}
        <Modal open={open} title="待处理本机修改" onCancel={() => { if (!backup.active) setOpen(false); }} footer={null}>
            <p className="mb-4 text-sm opacity-70">这里保留尚未确认处理完成的本机修改。素材上传进度和失败原因在节点显示。旧记录未确认不代表上传失败；可下载保留，通过“导入”找回。已确认保存、合并或被较新编辑取代的内容会自动清理。</p>
            <p className="mb-3 text-sm opacity-70">排查问题请先下载顶部的核对信息，无需等待全部图片、视频。“下载保留”会读取原件并打包，可能较慢；准备期间请保留此页面。</p>
            {userId ? <Button type="text" loading={exportingDiagnostics} disabled={backup.active} onClick={async () => {
                setExportingDiagnostics(true); setError(""); setDiagnosticStage("准备核对信息");
                try {
                    const { collectCanvasRecoveryDiagnostics } = await import("@/services/canvas-recovery-diagnostics");
                    const data = await collectCanvasRecoveryDiagnostics(userId, setDiagnosticStage);
                    if (currentUser.current !== userId) return;
                    const serialized = JSON.stringify(data);
                    setDiagnosticText(serialized);
                    const { saveAs } = await import("file-saver");
                    saveAs(new Blob([serialized], { type: "application/json" }), "canvas-recovery-diagnostics.json");
                } catch (cause) { setError(cause instanceof Error ? cause.message : "核对信息导出失败，原内容仍保留"); }
                finally { setExportingDiagnostics(false); setDiagnosticStage(""); }
            }}>下载核对信息（含画布内容，不含素材原文件）</Button> : null}
            {diagnosticStage ? <p role="status" className="text-sm opacity-70">{diagnosticStage}</p> : null}
            {diagnosticText ? <details className="mb-3 text-sm"><summary>查看核对信息</summary><textarea aria-label="核对信息" readOnly value={diagnosticText} className="mt-2 h-40 w-full" /></details> : null}
            {readError ? <p role="alert" className="mb-3">{readError} <Button size="small" onClick={() => void refresh()}>重试读取</Button></p> : null}
            {error ? <p role="alert" className="mb-3">{error}</p> : null}
            {backupResult ? <p role="status" className="mb-3 text-sm">{backupResult}</p> : null}
            {backup.active ? <CanvasBackupProgress progress={backup.progress} onCancel={backup.cancel} /> : null}
            <div className="max-h-96 space-y-4 overflow-auto">
                {copies.map(copy => <div key={copy.id} className="flex items-center justify-between gap-3">
                    <div className="min-w-0"><p className="truncate">{copy.project.title}</p><p className="text-xs opacity-60">{new Date(copy.savedAt).toLocaleString()} · {copy.project.nodes.length} 个节点</p><p className="mt-1 text-xs opacity-70">{copy.reason === "deleted-project-draft" ? "删除项目时保留的本机修改；可下载后通过导入找回" : checks[copy.id] ? recoveryCheckMessage[checks[copy.id].reason] : "等待后台核对"}</p>
                        {checks[copy.id] ? <p className="mt-1 text-xs opacity-60">上次核对：{new Date(checks[copy.id].checkedAt).toLocaleString()}</p> : null}
                        {copy.project.cloud?.cloudProjectId && activity[copy.project.cloud.cloudProjectId] && activityMessage[activity[copy.project.cloud.cloudProjectId]]
                            ? <p role="status" className="mt-1 text-xs opacity-70">{activityMessage[activity[copy.project.cloud.cloudProjectId]]}</p> : null}
                    </div>
                    <div className="flex shrink-0 flex-col gap-1">
                        {userId && copy.project.cloud?.cloudProjectId && copy.reason !== "deleted-project-draft" ? <Button type="text" disabled={backup.active} onClick={() => {
                            requestCanvasRecoveryCheck(userId, copy.project.cloud!.cloudProjectId!, `manual:${crypto.randomUUID()}`);
                        }}>重新核对</Button> : null}
                        <Button type="text" disabled={backup.active} onClick={() => void download(copy)}>下载保留</Button>
                        <Button type="text" disabled={backup.active} onClick={() => remove(copy)}>删除</Button>
                    </div>
                </div>)}
            </div>
        </Modal>
    </>;
}
