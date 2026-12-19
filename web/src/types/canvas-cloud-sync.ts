import type { PlatformSessionStatus } from "@/services/api/platform-session";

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
    failedMediaCount?: number;
    mediaOnlyFailure?: true;
};

export type CanvasGenerationSaveTarget = { nodeId: string; taskId: string; kind: "image" | "video" | "audio" };

export type CanvasCloudSyncAttemptResult = Omit<CanvasCloudSummary, "userId"> & {
    userId?: string;
    confirmedGeneration?: CanvasGenerationSaveTarget;
    waitingForMediaImport?: true;
};

export type CanvasCloudSyncSession = {
    status: PlatformSessionStatus;
    user: { id: string } | null;
};
