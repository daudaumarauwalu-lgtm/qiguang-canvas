import type { PlatformSessionStatus } from "@/services/api/platform-session";
import type { CanvasChangeContext } from "@/types/canvas-change-records";
import type { CanvasCloudDocument, CanvasCloudLocalSnapshot, CanvasCloudMediaKind } from "@/types/canvas-cloud";
import type { CanvasCloudMediaUploadPlan } from "@/lib/canvas/canvas-cloud-media-plan";
import type { CanvasPropertyUpdate } from "@/lib/canvas/canvas-cloud-property-update";

export type CanvasCloudSyncState = "local" | "pending" | "syncing" | "synced" | "conflict" | "blocked";

export const canvasCloudSyncBlockedReasons = [
    "EDITOR_REQUIRED",
    "AUTH_REQUIRED",
    "AUTH_BLOCKED",
    "SESSION_LOADING",
    "SESSION_UNAVAILABLE",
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
] as const;

export type CanvasCloudSyncBlockedReason = (typeof canvasCloudSyncBlockedReasons)[number];

export type CanvasCloudSummary = {
    userId: string;
    state: CanvasCloudSyncState;
    cloudProjectId?: string;
    revision?: string;
    blockedReason?: CanvasCloudSyncBlockedReason;
    remoteRevision?: string;
    pendingMediaCount?: number;
    /** Pending original-file transfers whose latest attempt needs attention. */
    failedMediaCount?: number;
    /** The document queue is synced; the blocked state comes solely from outstanding files. */
    mediaOnlyFailure?: true;
};

export type CanvasGenerationSaveTarget = { nodeId: string; taskId: string; kind: "image" | "video" | "audio" };
export type CanvasCloudSyncAttemptResult = Omit<CanvasCloudSummary, "userId"> & {
    userId?: string;
    /** Receipt for this target only; later document edits can still be pending. */
    confirmedGeneration?: CanvasGenerationSaveTarget;
    waitingForMediaImport?: true;
};

export type CanvasCloudQueuedSnapshot = {
    queueId: string;
    /** Source receipt identity before media resolution adds local storage keys. */
    sourceContentFingerprint?: string;
    snapshot: CanvasCloudLocalSnapshot;
    /** Local change origins that produced this snapshot; never part of the document. */
    changeContext?: CanvasChangeContext;
};

export type CanvasCloudMediaLedgerBinding = {
    localKey: string;
    fingerprint: string;
    mediaKind: CanvasCloudMediaKind;
    contentType: string;
    uploadId: string;
    mediaId?: string;
    sourceIdentities?: string[];
    sourceIdentityComplete?: boolean;
};

export type CanvasCloudRetiredMediaBinding = CanvasCloudMediaLedgerBinding & {
    mediaId: string;
    reclaimable: boolean;
};

export type CanvasCloudCreateIntent = {
    kind: "create";
    clientCreateId: string;
    name: string;
    document: CanvasCloudDocument;
};

export type CanvasCloudUploadIntent = {
    kind: "upload";
    localKey: string;
    fingerprint: string;
    uploadId: string;
    mediaKind: CanvasCloudMediaKind;
    contentType: string;
};

export type CanvasCloudSaveIntent = {
    kind: "save";
    baseRevision: string;
    name: string;
    document: CanvasCloudDocument;
    changeContext?: CanvasChangeContext;
    merge?: true;
    localDocument?: CanvasCloudDocument;
    update?: CanvasPropertyUpdate;
};

export type CanvasCloudMediaTransfer = {
    plan: CanvasCloudMediaUploadPlan;
    requestedQueueId: string;
    checkedQueueId?: string;
    fingerprint?: string;
    physicalMediaId?: string;
    cloudMediaId?: string;
    error?: CanvasCloudSyncBlockedReason;
};

export type CanvasCloudActiveIntent = CanvasCloudCreateIntent | CanvasCloudUploadIntent | CanvasCloudSaveIntent;

export type CanvasCloudSyncLedger = {
    version: 1;
    userId: string;
    localProjectId: string;
    clientCreateId: string;
    state: CanvasCloudSyncState;
    cloudProjectId?: string;
    confirmedRevision?: string;
    confirmedName?: string;
    archivedDraftRevision?: string;
    blockedReason?: CanvasCloudSyncBlockedReason;
    remoteRevision?: string;
    mediaBindings: Record<string, CanvasCloudMediaLedgerBinding>;
    retiredMediaBindings?: Record<string, CanvasCloudRetiredMediaBinding>;
    active?: CanvasCloudActiveIntent;
    workingSnapshot?: CanvasCloudQueuedSnapshot;
    latestQueuedSnapshot?: CanvasCloudQueuedSnapshot;
    /** Independent durable media work. No document request waits for these bytes. */
    mediaTransfers?: Record<string, CanvasCloudMediaTransfer>;
    confirmedDocument?: CanvasCloudDocument;
    projectedDocument?: CanvasCloudDocument;
    savedSnapshot?: CanvasCloudQueuedSnapshot;
};

export type CanvasCloudSyncSession = {
    status: PlatformSessionStatus;
    user: { id: string } | null;
};
