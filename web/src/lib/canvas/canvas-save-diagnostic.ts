import type { CanvasCloudSyncBlockedReason, CanvasCloudSyncAttemptResult } from "@/types/canvas-cloud-sync";
import type { CanvasValidationDetails } from "@/types/canvas-cloud";
import { sanitizeCanvasValidationDetails } from "@/types/canvas-change-records";

/** Observation only. Never a save receipt or a second queue. */
export type CanvasSaveDiagnostic = CanvasValidationDetails & {
    stage: "document" | "media" | "request" | "local";
    code: string;
    nodeId?: string;
    nodeIndex?: number;
    requestId?: string;
};

export function canvasSaveDiagnostic(value: unknown, stage: CanvasSaveDiagnostic["stage"], fallback: string): CanvasSaveDiagnostic {
    const error = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const source = error.saveDiagnostic && typeof error.saveDiagnostic === "object" ? error.saveDiagnostic as Record<string, unknown> : error;
    const safeId = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : undefined;
    const code = typeof source.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(source.code) ? source.code : fallback;
    return {
        stage: ["document", "media", "request", "local"].includes(String(source.stage)) ? source.stage as CanvasSaveDiagnostic["stage"] : stage,
        code,
        ...sanitizeCanvasValidationDetails(source),
        ...(safeId(source.nodeId) ? { nodeId: safeId(source.nodeId) } : {}),
        ...(Number.isSafeInteger(source.nodeIndex) && Number(source.nodeIndex) >= 0 && Number(source.nodeIndex) < 500 ? { nodeIndex: Number(source.nodeIndex) } : {}),
        ...(safeId(source.requestId ?? error.requestId) ? { requestId: safeId(source.requestId ?? error.requestId) } : {}),
    };
}

export function canvasSaveFailureMessage(reason?: CanvasCloudSyncBlockedReason, diagnostic?: CanvasSaveDiagnostic, nodes: readonly { id: string; title?: string }[] = []) {
    if (diagnostic?.code === "CANVAS_FIELD_UNSUPPORTED" && (!reason || ["CANVAS_INCOMPATIBLE", "REMOTE_INVALID", "OUTCOME_UNKNOWN"].includes(reason))) return "当前页面无法读取画布中的新版字段，请保留本机编辑，保存后返回项目列表刷新使用新版。";
    const node = diagnostic?.nodeId ? nodes.find(node => node.id === diagnostic.nodeId) : diagnostic?.nodeIndex !== undefined ? nodes[diagnostic.nodeIndex] : undefined;
    const label = node ? `“${(node.title || "未命名节点").slice(0,60)}”` : "部分内容";
    if (reason === "MEDIA_UNREADABLE") return `${label}的原文件无法读取，尚未同步。请保留本页，重新提供该素材后保存。`;
    if (reason === "CANVAS_INCOMPATIBLE") {
        if (diagnostic?.reason === "TEXT_BYTES_EXCEEDED") return `${label}的${diagnostic.field === "composerDocument" || diagnostic.field === "promptDocument" ? "提示词" : "文字内容"}超过保存大小限制，尚未同步。请先备份内容，再缩短文字。`;
        if (diagnostic?.reason === "DOCUMENT_BYTES_EXCEEDED") return `${label}的数据超过画布保存大小限制，尚未同步。请先导出备份。`;
        return `${label}的保存格式需要修复，尚未同步。请保留本页或导出备份，并联系管理员。`;
    }
    if (reason === "AUTH_REQUIRED" || reason === "AUTH_BLOCKED") return "登录状态需要重新确认，尚未同步。请保留本页并重新登录。";
    if (reason === "EDITOR_REQUIRED") return "请先确认此页面的画布编辑权，再继续保存。";
    if (reason === "ACCOUNT_STORAGE_QUOTA_EXCEEDED" || reason === "MEDIA_PROJECT_QUOTA_EXCEEDED") return "云空间不足，尚未同步。请释放空间后保存，当前编辑已保留。";
    if (reason === "MEDIA_UPLOAD_TOO_LARGE" || reason === "REQUEST_TOO_LARGE") return "上传内容超过当前限制，尚未同步。请保留本页或导出备份。";
    if (reason === "REMOTE_INVALID") return `${label}的云端素材关联需要检查，尚未同步。请保留本页或导出备份。`;
    if (reason === "OUTCOME_UNKNOWN" || reason === "REMOTE_TEMPORARY") return "云端尚未确认保存，恢复连接后会继续核对。请保留本页。";
    return "尚未保存到云端，请查看同步状态并重试";
}

export function canvasUnconfirmedSaveIssue(attempt?: Partial<CanvasCloudSyncAttemptResult> & { newerEdits?: boolean }, diagnostic?: CanvasSaveDiagnostic, nodes?: readonly { id: string; title?: string }[]) {
    if (attempt?.state === "conflict") return { stage: "document", code: "SAVE_CONFLICT", message: "当前画布和云端版本有冲突，请先查看同步状态处理冲突。" };
    if (attempt?.blockedReason && !attempt.mediaOnlyFailure) {
        const detail = diagnostic?.code === "CANVAS_FIELD_UNSUPPORTED" || diagnostic?.stage === "document" || diagnostic?.code === attempt.blockedReason ? diagnostic : undefined;
        return { stage: detail?.stage || "document", code: attempt.blockedReason, message: canvasSaveFailureMessage(attempt.blockedReason, detail, nodes) };
    }
    if (attempt?.waitingForMediaImport) return { stage: "media_import", code: "WAITING_MEDIA_IMPORT", message: "画布正在等待引用素材导入云端。请保留本页，到对应节点查看导入状态。" };
    if (attempt?.newerEdits) return { stage: "document", code: "NEWER_EDITS", message: "保存期间画布又有修改，最新内容仍待云端确认。请保留本页。" };
    return { stage: "page_receipt", code: "PAGE_RECEIPT_UNCONFIRMED", message: "当前页面的修改尚未得到云端确认，请保留本页并重试保存。" };
}
