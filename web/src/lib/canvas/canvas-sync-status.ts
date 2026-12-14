import type { CanvasHistorySyncResult } from "@/services/canvas-history-sync-runner";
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
    history?: CanvasHistorySyncResult | null;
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
    if (input.documentConfirmed === false) return result("saving", "正在核对当前画布的云端保存结果。");
    return result("saved", "已保存到云端");
}

export function canvasHistoryItemMessage(code: string, history: CanvasHistorySyncResult) {
    if (["HTTP_401", "HTTP_403", "CANVAS_EDITOR_LOST", "AUTH_REQUIRED", "AUTH_SESSION_INVALID"].includes(code)) return "需要重新确认登录或画布编辑权限";
    if (["CANVAS_GENERATION_RESULT_NOT_FOUND", "HTTP_404"].includes(code)) return "云端暂时找不到这项内容，需要检查";
    if (["MEDIA_UNREADABLE", "HISTORY_CONTENT_UNAVAILABLE"].includes(code)) return "原文件暂时无法读取，请保留现有内容";
    if (["CLOUD_HISTORY_IDENTITY_CONFLICT", "CANVAS_GENERATION_RESULT_CONFLICT"].includes(code)) return "内容关联需要核对，暂未同步";
    if (code === "HISTORY_REGISTRATION_REQUIRED") return "云端尚缺对应登记，原内容已保留";
    if (history.paused) return "同步已暂停";
    return history.retryable ? "尚未完成同步" : "尚未确认保存到云端，需要检查";
}
