import type { ResolvedCanvasCloudMediaSource } from "@/lib/canvas/canvas-cloud-media-resolver";
import { mergeCanvasChangeOperations, type CanvasChangeContext } from "@/types/canvas-change-records";
import type { CanvasCloudMediaBindings } from "@/types/canvas-cloud";
import type { CanvasCloudMediaLedgerBinding, CanvasCloudSyncAttemptResult, CanvasCloudSyncBlockedReason, CanvasCloudSyncLedger, CanvasCloudSyncSession } from "@/types/canvas-cloud-sync";

/**
 * 合并同一请求覆盖的两份来源批次。被替换的队列条目内容仍在这份更新的快照里，
 * 它的来源不能因为换了一个批次身份而消失（跨刷新后内存里已经没有这份来源）。
 * 不同批次合并成一个请求时生成新的请求编号，避免两个请求共用同一批次身份。
 */
export function mergeCanvasChangeContexts(previous: CanvasChangeContext, next: CanvasChangeContext, makeBatchId: () => string): CanvasChangeContext {
    const sources = [...new Set([...previous.sources, ...next.sources])];
    const evidence = mergeCanvasChangeOperations(previous.operations, next.operations);
    const complete = previous.complete && next.complete && evidence.complete;
    return { batchId: previous.batchId === next.batchId ? next.batchId : makeBatchId(), sources, ...evidence, complete };
}

export function unauthenticatedCloudSyncResult(status: CanvasCloudSyncSession["status"]): CanvasCloudSyncAttemptResult {
    if (status === "loading") return { state: "pending", blockedReason: "SESSION_LOADING" };
    if (status === "unavailable") return { state: "pending", blockedReason: "SESSION_UNAVAILABLE" };
    if (status === "blocked") return { state: "blocked", blockedReason: "AUTH_BLOCKED" };
    return { state: "local", blockedReason: "AUTH_REQUIRED" };
}

export function normalizeCanvasCloudProjectName(value: string) {
    const name = value.trim();
    return name && Array.from(name).length <= 200 ? name : null;
}

export function reconcileCloudMediaBindings(current: Record<string, CanvasCloudMediaLedgerBinding>, sources: ResolvedCanvasCloudMediaSource[], makeId: () => string) {
    const next = { ...current };
    for (const source of sources) {
        const existing = current[source.localKey];
        next[source.localKey] =
            existing && existing.fingerprint === source.fingerprint && existing.mediaKind === source.mediaKind && existing.contentType === source.contentType
                ? {
                    ...existing,
                    sourceIdentities: Array.from(new Set([...(existing.sourceIdentities || []), ...(source.sourceIdentities || [])])),
                    sourceIdentityComplete: existing.sourceIdentityComplete === false || source.sourceIdentityComplete === false
                        || (source.sourceIdentityComplete === undefined && source.localKey.includes(":cloud:")) ? false : true,
                }
                : {
                    localKey: source.localKey,
                    fingerprint: source.fingerprint,
                    mediaKind: source.mediaKind,
                    contentType: source.contentType,
                    uploadId: makeId(),
                    sourceIdentities: source.sourceIdentities || [],
                    sourceIdentityComplete: source.sourceIdentityComplete ?? !source.localKey.includes(":cloud:"),
                };
    }
    return next;
}

export function confirmedCloudMediaBindings(bindings: Record<string, CanvasCloudMediaLedgerBinding>, preservedCloudProjectId?: string): CanvasCloudMediaBindings {
    return {
        mediaIdsByLocalKey: Object.fromEntries(Object.values(bindings).flatMap((binding) => (binding.mediaId ? [[binding.localKey, binding.mediaId]] : []))),
        ...(preservedCloudProjectId ? { preservedCloudProjectId } : {}),
    };
}

// A saved document may still reference an original whose upload was rejected.
// Keep that transfer in the ledger for an explicit retry, without making each
// ordinary document edit repeat the rejected request.
export function mediaTransferNeedsUserRetry(reason?: CanvasCloudSyncBlockedReason) {
    return reason === "EDITOR_REQUIRED" || reason === "AUTH_REQUIRED" || reason === "AUTH_BLOCKED"
        || reason === "MEDIA_UPLOAD_TOO_LARGE" || reason === "MEDIA_PROJECT_QUOTA_EXCEEDED"
        || reason === "ACCOUNT_STORAGE_QUOTA_EXCEEDED" || reason === "REQUEST_TOO_LARGE"
        || reason === "REMOTE_INVALID" || reason === "REMOTE_REQUEST_FAILED" || reason === "CANVAS_INCOMPATIBLE"
        || reason === "MEDIA_UNREADABLE" || reason === "MEDIA_CONTENT_INVALID";
}

export function cloudSyncSummary(ledger: CanvasCloudSyncLedger | null): CanvasCloudSyncAttemptResult {
    if (!ledger) return { state: "local" };
    const currentMediaIds = ledger.projectedDocument ? documentMediaIds(ledger.projectedDocument) : undefined;
    const pendingMediaTransfers = Object.values(ledger.mediaTransfers || {}).filter(transfer =>
        (!currentMediaIds || currentMediaIds.has(transfer.cloudMediaId || `upload:${transfer.plan.uploadId}`))
        && (!transfer.physicalMediaId || transfer.checkedQueueId !== transfer.requestedQueueId));
    const pendingMediaCount = pendingMediaTransfers.length;
    const failedMediaCount = pendingMediaTransfers.filter(transfer => Boolean(transfer.error)).length;
    const mediaNeedsUserRetry = ledger.state === "synced" && pendingMediaCount > 0
        && pendingMediaTransfers.every(transfer => mediaTransferNeedsUserRetry(transfer.error));
    return {
        userId: ledger.userId,
        state: mediaNeedsUserRetry ? "blocked" : ledger.state === "synced" && pendingMediaCount > 0 ? "syncing" : ledger.state,
        pendingMediaCount,
        failedMediaCount,
        ...(mediaNeedsUserRetry ? { mediaOnlyFailure: true as const } : {}),
        cloudProjectId: ledger.cloudProjectId,
        revision: ledger.confirmedRevision,
        blockedReason: mediaNeedsUserRetry ? pendingMediaTransfers[0].error : ledger.blockedReason,
        remoteRevision: ledger.remoteRevision,
    };
}

export function documentMediaIds(document: unknown): Set<string> {
    const ids = new Set<string>();
    const visit = (value: unknown) => {
        if (!value || typeof value !== "object") return;
        if (Array.isArray(value)) { value.forEach(visit); return; }
        for (const [key, child] of Object.entries(value)) {
            if ((key === "mediaId" || key === "sourceMediaId") && typeof child === "string") ids.add(child);
            else if (key === "referenceMediaIds" && Array.isArray(child)) {
                for (const id of child) if (typeof id === "string") ids.add(id);
            }
            else visit(child);
        }
    };
    visit(document);
    return ids;
}

export function cloudErrorStatus(error: unknown) {
    return error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : undefined;
}

export function cloudErrorCode(error: unknown) {
    return error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : undefined;
}

export function cloudErrorRevision(error: unknown) {
    return error && typeof error === "object" && typeof (error as { currentRevision?: unknown }).currentRevision === "string" ? (error as { currentRevision: string }).currentRevision : undefined;
}

export function isUnknownCloudMutationOutcome(error: unknown) {
    const status = cloudErrorStatus(error);
    // A gateway/server failure may occur after the write landed. Recover the
    // existing create/upload/save identity instead of replacing it on a retry.
    return status === undefined || status === 408 || (status >= 500 && status <= 599) || cloudErrorCode(error) === "PLATFORM_RESPONSE_INVALID";
}

export function cloudBlockedReason(error: unknown): CanvasCloudSyncBlockedReason {
    if (cloudErrorCode(error) === "CANVAS_EDITOR_LOST") return "EDITOR_REQUIRED";
    if (cloudErrorStatus(error) === 401) return "AUTH_REQUIRED";
    if (cloudErrorStatus(error) === 403) return "AUTH_BLOCKED";
    if (cloudErrorCode(error) === "CANVAS_FIELD_UNSUPPORTED" || (error as { saveDiagnostic?: { code?: string } })?.saveDiagnostic?.code === "CANVAS_FIELD_UNSUPPORTED")
        return "CANVAS_INCOMPATIBLE";
    if (cloudErrorCode(error) === "CANVAS_MEDIA_CONTENT_INVALID") return "MEDIA_CONTENT_INVALID";
    if (cloudErrorCode(error) === "CANVAS_MEDIA_UPLOAD_TOO_LARGE") return "MEDIA_UPLOAD_TOO_LARGE";
    if (cloudErrorCode(error) === "CANVAS_MEDIA_PROJECT_QUOTA_EXCEEDED") return "MEDIA_PROJECT_QUOTA_EXCEEDED";
    if (cloudErrorCode(error) === "ACCOUNT_MEDIA_STORAGE_QUOTA_EXCEEDED") return "ACCOUNT_STORAGE_QUOTA_EXCEEDED";
    if (cloudErrorStatus(error) === 413) return "REQUEST_TOO_LARGE";
    if (cloudErrorCode(error) === "CANVAS_DOCUMENT_INVALID") return "CANVAS_INCOMPATIBLE";
    if (cloudErrorCode(error) === "CANVAS_MEDIA_INVALID") return "REMOTE_INVALID";
    if (cloudErrorCode(error) === "PLATFORM_RESPONSE_INVALID") return "REMOTE_INVALID";
    const status = cloudErrorStatus(error);
    if (status === 429 || status === 408 || (status !== undefined && status >= 500 && status <= 599)
        || (status === undefined && error instanceof Error && ["TypeError", "AbortError", "TimeoutError"].includes(error.name))) return "REMOTE_TEMPORARY";
    return "REMOTE_REQUEST_FAILED";
}
