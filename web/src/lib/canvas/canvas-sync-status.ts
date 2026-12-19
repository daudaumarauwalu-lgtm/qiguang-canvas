import type { CanvasCloudSyncBlockedReason, CanvasCloudSyncState } from "@/types/canvas-cloud-sync";

const RETRYABLE_CLOUD_SAVE_REASONS = new Set<CanvasCloudSyncBlockedReason>([
    "CANVAS_INCOMPATIBLE",
    "MEDIA_UNREADABLE",
    "MEDIA_CONTENT_INVALID",
    "MEDIA_UPLOAD_TOO_LARGE",
    "MEDIA_PROJECT_QUOTA_EXCEEDED",
    "ACCOUNT_STORAGE_QUOTA_EXCEEDED",
    "REQUEST_TOO_LARGE",
    "REMOTE_INVALID",
    "OUTCOME_UNKNOWN",
    "REMOTE_TEMPORARY",
    "REMOTE_REQUEST_FAILED",
]);

export type CanvasSyncStatusInput = {
    cloudState?: CanvasCloudSyncState;
    cloudBlockedReason?: CanvasCloudSyncBlockedReason;
    cloudHint?: string;
    documentConfirmed?: boolean;
    pendingMediaCount?: number;
    failedMediaCount?: number;
    activeConflict?: boolean;
    localSaveError?: boolean;
    historyReadFailed?: boolean;
};

export function canvasSaveRecoveryAction(input: CanvasSyncStatusInput): "retry-save" | undefined {
    if (input.activeConflict || input.cloudState === "conflict") return undefined;
    if (input.localSaveError) return "retry-save";
    if (input.cloudState === "blocked" && input.cloudBlockedReason && RETRYABLE_CLOUD_SAVE_REASONS.has(input.cloudBlockedReason)) return "retry-save";
    return undefined;
}

export function canvasSyncStatusModel(input: CanvasSyncStatusInput) {
    // Generation-history delivery is background maintenance, not the save state of
    // the document currently on screen. It may retry and keep diagnostics, but it
    // must never turn a successfully saved canvas into a user-facing conflict.
    const count = 0;
    const recoveryAction = canvasSaveRecoveryAction(input);
    const result = (state: "saved" | "saving" | "attention" | "local", message: string) => ({ state, message, count, ...(recoveryAction ? { recoveryAction } : {}) });
    if (input.activeConflict || input.cloudState === "conflict") return result("attention", "当前页面不是最新版本，已停止自动保存。请下载本页内容，或加载最新画布。");
    if (input.localSaveError) return result("attention", "本机暂存失败，请保留当前页面。云端保存情况请见下方。");
    if (input.documentConfirmed && (input.pendingMediaCount || 0) > 0) {
        const pending = input.pendingMediaCount || 0;
        const failed = input.failedMediaCount || 0;
        return failed > 0
            ? { state: "saved" as const, message: `画布修改已保存，${pending} 个原文件尚未同步，其中 ${failed} 个需要到对应节点查看并重试。`, count }
            : result("saving", `画布已保存到云端，${pending} 个原文件正在后台同步。`);
    }
    if (input.cloudState === "blocked") return result("attention", input.cloudHint || "当前画布尚未保存到云端，请保留本机内容。");
    if (input.cloudState === "pending" || input.cloudState === "syncing") return result("saving", "正在同步到云端，你可以继续编辑。");
    if (input.cloudState === "local" || !input.cloudState) return result("local", "内容保存在本机，登录后可同步到云端。");
    if (input.documentConfirmed === false) return result("saving", "正在核对当前画布的保存结果。");
    return result("saved", "已保存到本地");
}
