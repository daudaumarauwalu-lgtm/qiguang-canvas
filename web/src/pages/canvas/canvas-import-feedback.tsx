import { Check, ChevronDown, ChevronUp, FileImage, Film, Music, X } from "lucide-react";
import { readCanvasUploadRows, subscribeCanvasUploadRows, dismissCanvasUploadRows, canvasUploadStatusText, canvasUploadPercent, type CanvasUploadRow } from "@/services/canvas-upload-status";
import { useCanvasMediaPreview } from "@/components/canvas/use-canvas-media-preview";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CanvasImportFeedback } from "./hooks/use-canvas-file-imports";
import type { CanvasTheme } from "@/lib/canvas-theme";

function UploadThumbnail({ scope, row }: { scope: string; row: CanvasUploadRow }) {
    const kind = row.kind === "video" ? "video" : row.kind === "audio" ? "audio" : "image";
    const preview = useCanvasMediaPreview({ scope, kind: kind === "video" ? "video" : "image", storageKey: row.localKey, previewKey: row.previewKey, fallback: row.fallback, tier: 320 }, kind !== "audio", false, undefined, false, { previewOnly: true });
    if (preview.url) return <img src={preview.url} alt="" className="size-6 shrink-0 rounded object-cover" />;
    return kind === "video" ? <Film className="size-6 shrink-0" /> : kind === "audio" ? <Music className="size-6 shrink-0" /> : <FileImage className="size-6 shrink-0" />;
}

export function CanvasImportFeedbackPanel({ scope, batches, retry, dismiss, theme }: { scope: string; batches: CanvasImportFeedback[]; retry: (id: string) => unknown; dismiss: (id: string) => void; theme: CanvasTheme }) {
    const [copyStatus, setCopyStatus] = useState("");
    const rows = useSyncExternalStore(useCallback(listener => subscribeCanvasUploadRows(scope, listener), [scope]), useCallback(() => readCanvasUploadRows(scope), [scope]));
    const [collapsed, setCollapsed] = useState(false);
    const [hiddenBatches, setHiddenBatches] = useState<readonly string[]>([]);
    const [retrying, setRetrying] = useState(false);
    const [retryError, setRetryError] = useState("");
    const visibleBatches = batches.filter(batch => !hiddenBatches.includes(batch.id));
    const successKey = rows.length && rows.every(row => row.complete) && !visibleBatches.length
        ? JSON.stringify(rows.map(row => row.localKey)) : "";
    const latestSuccess = useRef(successKey);
    latestSuccess.current = successKey;
    const [fadingKey, setFadingKey] = useState("");
    useEffect(() => {
        setFadingKey("");
        if (!successKey) return;
        // Only a settled successful batch expires. New work/failure cancels both timers.
        const fade = window.setTimeout(() => setFadingKey(successKey), 3000);
        const hide = window.setTimeout(() => {
            const current = readCanvasUploadRows(scope);
            if (latestSuccess.current === successKey && current.every(row => row.complete)
                && JSON.stringify(current.map(row => row.localKey)) === successKey) dismissCanvasUploadRows(scope);
        }, 3300);
        return () => { window.clearTimeout(fade); window.clearTimeout(hide); };
    }, [scope, successKey]);
    if (!visibleBatches.length && !rows.length) return null;
    const complete = rows.filter(row => row.complete).length;
    const pending = visibleBatches.reduce((sum, batch) => sum + batch.pending.length, 0);
    const total = rows.length + pending;
    const title = rows.some(row => row.error) || visibleBatches.some(batch => batch.failures.length) ? "部分上传失败" : complete === total ? "上传完成" : "正在上传";
    return (
        <aside
            aria-label="文件导入状态" data-canvas-upload-panel data-canvas-no-zoom
            style={{ background: theme.toolbar.panel, color: theme.node.text }}
            className={`pointer-events-auto relative z-30 only:mb-1 max-h-[40vh] w-80 max-w-[80vw] overflow-auto rounded-lg p-3 text-sm transition-opacity duration-300 motion-reduce:transition-none ${successKey && fadingKey === successKey ? "opacity-0 pointer-events-none" : "opacity-100"}`}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <div className="flex items-center gap-2">
                {title === "上传完成" && <Check className="size-4" />}<span role="status" className="flex-1">{title} {complete}/{total}</span>
                <button type="button" aria-label={collapsed ? "展开上传列表" : "折叠上传列表"} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}</button>
                <button type="button" aria-label="隐藏上传列表" onClick={() => { dismissCanvasUploadRows(scope); setHiddenBatches(batches.map(batch => batch.id)); }}><X className="size-4" /></button>
            </div>
            {!collapsed && <div className="mt-2 space-y-2">
            {rows.map(row => <div key={row.localKey} className="flex items-center gap-2" data-upload-file={row.localKey}>
                <UploadThumbnail scope={scope} row={row} />
                <span className="min-w-0 flex-1 truncate" title={row.name}>{row.name}</span>
                <span className="flex items-center gap-1 text-xs tabular-nums" aria-label={canvasUploadStatusText(row)}>
                    {!row.complete && !row.error && !row.saveError && <svg className="size-4 shrink-0 -rotate-90" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2" opacity=".2" /><circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2" pathLength="100" strokeDasharray={`${canvasUploadPercent(row)} 100`} /></svg>}
                    {canvasUploadStatusText(row)}
                </span>
            </div>)}
            {rows.some(row => row.error || row.saveError) && <button type="button" disabled={retrying} onClick={async () => {
                setRetrying(true); setRetryError("");
                try { const { retryCanvasMediaUpload } = await import("@/services/canvas-project-persistence"); await retryCanvasMediaUpload(scope.slice(scope.indexOf(":") + 1)); }
                catch { setRetryError("重试未能完成，请保留页面后再试"); }
                finally { setRetrying(false); }
            }}>{retrying ? "正在重试" : rows.some(row => row.error) ? "重试上传" : "重试保存"}</button>}
            {retryError && <p role="alert">{retryError}</p>}
            {visibleBatches.map((batch) => (
                <div key={batch.id} className="mb-2 last:mb-0">
                    <p role="status">{batch.running ? `0%` : `${batch.failures.length} 个文件准备失败，等待重试`}</p>
                    {batch.placeholders.map(item => <p key={item.index} className="truncate text-xs">{item.name} · 0%</p>)}
                    {batch.failures.length > 0 && (
                        <details>
                            <summary className="cursor-pointer py-1">查看原因</summary>
                            <ul className="space-y-1">
                                {batch.failures.map((file) => (
                                    <li key={file.index}>
                                        <span className="break-all">{file.name}</span>：{file.error.message}
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                    <div className="flex flex-wrap gap-3 pt-1">
                        {batch.failures.length > 0 && (
                            <button type="button" disabled={batch.running} onClick={() => void retry(batch.id)} className="rounded px-1 py-1 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50">
                                重试失败项
                            </button>
                        )}
                        {batch.failures.length > 0 && (
                            <button
                                type="button"
                                className="rounded px-1 py-1 hover:bg-black/5 dark:hover:bg-white/10"
                                onClick={async () => {
                                    // No filename, URL, stack, credentials or file contents in diagnostics.
                                    const info = JSON.stringify({ version: 1, browser: navigator.userAgent, failures: batch.failures.map((file) => ({ item: file.index + 1, code: file.error.code })) });
                                    try {
                                        await navigator.clipboard.writeText(info);
                                        setCopyStatus("诊断信息已复制");
                                    } catch {
                                        setCopyStatus(`复制不可用，错误编号：${batch.failures.map((file) => file.error.code).join("、")}`);
                                    }
                                }}
                            >
                                复制诊断信息
                            </button>
                        )}
                        <button type="button" onClick={() => dismiss(batch.id)} className="rounded px-1 py-1 hover:bg-black/5 dark:hover:bg-white/10">
                            {batch.running ? "取消导入" : "结束此次导入"}
                        </button>
                    </div>
                </div>
            ))}
            </div>}
            {copyStatus && (
                <p role="status" className="break-all pt-1">
                    {copyStatus}
                </p>
            )}
        </aside>
    );
}
