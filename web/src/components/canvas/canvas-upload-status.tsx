import { animateCanvasNode } from "./canvas-node-motion";
import { useCallback, useRef, useState, useLayoutEffect, useSyncExternalStore } from "react";
import { readCanvasUploadStatus, subscribeCanvasUploadStatus, isCanvasUploadComplete, canvasUploadStatusText } from "@/services/canvas-upload-status";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasCloudSyncBlockedReason } from "@/types/canvas-cloud-sync";
import { isCanvasLocalImageKey } from "@/lib/canvas/canvas-local-image-result";
const reasons: Partial<Record<CanvasCloudSyncBlockedReason, string>> = {
    MEDIA_UNREADABLE: "无法读取本机原文件", MEDIA_UPLOAD_TOO_LARGE: "文件超过上传大小限制",
    ACCOUNT_STORAGE_QUOTA_EXCEEDED: "云空间不足", MEDIA_PROJECT_QUOTA_EXCEEDED: "素材数量超过限制",
    REQUEST_TOO_LARGE: "文件超过上传大小限制", AUTH_REQUIRED: "登录后重试", AUTH_BLOCKED: "当前账号没有上传权限",
    EDITOR_REQUIRED: "请先取得画布编辑权限", REMOTE_TEMPORARY: "网络或服务暂时不可用",
    OUTCOME_UNKNOWN: "服务器保存结果待确认", REMOTE_INVALID: "云端原件确认失败",
    MEDIA_CONTENT_INVALID: "平台未能完整读取文件。图片请另存为 PNG 后重新上传；视频或音频请重新导出后上传。",
    REMOTE_REQUEST_FAILED: "服务器未能完成上传",
};
export function CanvasUploadStatus({ scope = "", node, theme, previewUrl, previewStatus }: { scope?: string; node: CanvasNodeData; theme: CanvasTheme; previewUrl?: string; previewStatus?: string }) {
    const overlayRef = useRef<HTMLDivElement>(null);
    const nodeElement = useRef<HTMLElement | null>(null);
    const animated = useRef("");
    const key = node.metadata?.storageKey || "";
    const subscribe = useCallback((listener: () => void) => subscribeCanvasUploadStatus(scope, key, listener), [scope, key]);
    const read = useCallback(() => readCanvasUploadStatus(scope, key), [scope, key]);
    const status = useSyncExternalStore(subscribe, read, read);
    const uploadErrorMessage = status?.error === "MEDIA_CONTENT_INVALID" && node.type === "image"
        ? "平台未能完整读取这张图片，请另存为 PNG 后重新上传"
        : status?.error && (reasons[status.error] || "素材尚未保存，请重试");
    const [retrying, setRetrying] = useState(false);
    const [retryError, setRetryError] = useState("");
    const waiting = useRef("");
    const [loaded, setLoaded] = useState("");
    if (status) waiting.current = key;
    const preview = previewUrl;
    const currentPreview = useRef(preview);
    currentPreview.current = preview;
    const decoding = waiting.current === key && Boolean(preview) && loaded !== preview && previewStatus !== "error";
    useLayoutEffect(() => {
        if (isCanvasLocalImageKey(key)) return;
        if (overlayRef.current) nodeElement.current = overlayRef.current.closest<HTMLElement>("[data-node-id]");
        if (status) animated.current = "";
        if (!status && !decoding && waiting.current === key && isCanvasUploadComplete(scope, key) && animated.current !== key) {
            if (nodeElement.current?.isConnected) animateCanvasNode(nodeElement.current, true);
            animated.current = key;
            waiting.current = "";
        }
    }, [status, decoding, key, scope]);
    if ((!status && !decoding) || !key) { return null; }
    if (isCanvasLocalImageKey(key)) return status?.error || status?.saveError
        ? <button type="button" data-canvas-internal-save-error className="pointer-events-auto absolute bottom-2 right-2 z-[66] rounded px-2 py-1 text-xs" style={{ background: theme.toolbar.panel, color: theme.node.text }} onPointerDown={event => event.stopPropagation()} onClick={async event => {
            event.stopPropagation(); if (retrying) return; setRetrying(true);
            try {
                const { getImageBlob } = await import("@/services/image-storage"); await getImageBlob(key);
                if (!scope.startsWith("local:")) { const { retryCanvasMediaUpload } = await import("@/services/canvas-project-persistence"); await retryCanvasMediaUpload(scope.slice(scope.indexOf(":") + 1)); }
            } catch { setRetryError("保存尚未完成，请保留当前结果后重试"); }
            finally { setRetrying(false); }
        }} title={retryError || undefined}>{retrying ? "正在重试保存" : "结果尚未保存 · 重试"}</button>
        : null;
    return <div ref={overlayRef} data-canvas-upload-status role="status" className="absolute inset-0 z-[66] flex flex-col items-center justify-center gap-2 rounded-[inherit] p-4 text-xs overflow-hidden pointer-events-none" style={{ background: theme.canvas.background, color: theme.node.text }}>
        {preview ? <img aria-hidden src={preview} className="absolute left-1/2 top-1/2 max-w-none object-cover opacity-40" style={{ width: 128, height: 128 * node.height / node.width, filter: "blur(2px)", transform: `translate(-50%, -50%) scale(${node.width / 128 * 1.08})` }} onLoad={event => {
            const image = event.currentTarget;
            void image.decode().catch(() => {}).then(() => { if (currentPreview.current === preview) setLoaded(preview); });
        }} onError={() => setLoaded(preview)} /> : null}
        <span className="relative">{status ? canvasUploadStatusText(status) : "正在显示…"}</span>
        {status?.phase === "confirming" && status.saveError && <span className="relative">图片已上传，无需重新传输</span>}
        {status?.error || status?.saveError ? <><span className="relative">{status.error ? uploadErrorMessage : "修改已保留在本机"}</span><button type="button" disabled={retrying} className="relative pointer-events-auto px-2 py-1 hover:opacity-70" onPointerDown={event => event.stopPropagation()} onClick={async event => {
            event.stopPropagation(); if (retrying) return; setRetrying(true); setRetryError("");
            try { const { retryCanvasMediaUpload } = await import("@/services/canvas-project-persistence"); await retryCanvasMediaUpload(scope.slice(scope.indexOf(":") + 1)); } catch { setRetryError("重试未能完成，请保留当前页面后再试"); } finally { setRetrying(false); }
        }}>{retrying ? "正在重试" : status.error ? "重试上传" : "重试保存"}</button>{retryError ? <span role="alert">{retryError}</span> : null}</> : null}
    </div>;
}
