export type GenerationHistoryKind = "image" | "video" | "audio" | "text";
export type GenerationHistoryOrigin = "ai" | "upload";

export type GenerationHistoryInput = {
    canvasNodeId?: string;
    canvasNodeIds?: string[];
    id?: string;
    resultIdentity?: string;
    migrationIdentity?: string;
    status: string;
    kind: GenerationHistoryKind;
    origin: GenerationHistoryOrigin;
    source: string;
    title?: string;
    prompt?: string;
    model?: string;
    createdAt?: string;
    detachedAt?: string | null;
    storageKey?: string;
    fallbackUrl?: string;
    width?: number;
    height?: number;
    bytes?: number;
    mimeType?: string;
    durationMs?: number;
    text?: string;
};

export type GenerationHistoryRecord = {
    /** Cloud keys proven equivalent by the media reconciliation service; never accepted from generation inputs. */
    verifiedMediaKeys?: string[];
    canvasNodeIds?: string[];
    id: string;
    resultIdentity?: string;
    migrationIdentity?: string;
    kind: GenerationHistoryKind;
    origin: GenerationHistoryOrigin;
    source: string;
    title: string;
    prompt?: string;
    model?: string;
    createdAt: string;
    updatedAt: string;
    detachedAt: string | null;
    contentIdentity: string;
    storageKey?: string;
    fallbackUrl?: string;
    width?: number;
    height?: number;
    bytes?: number;
    mimeType?: string;
    durationMs?: number;
    text?: string;
};

export type GenerationDeletionMarker = {
    recordId: string;
    resultIdentity?: string;
    migrationIdentity?: string;
    kind: GenerationHistoryKind;
    contentIdentity: string;
    requestedAt: string;
    completedAt?: string;
    storageKey?: string;
    text?: string;
};

export type GenerationHistoryIndex = {
    version: 1;
    records: GenerationHistoryRecord[];
    pendingDeletions: GenerationDeletionMarker[];
};

export type GenerationTextAssetDeletionTarget = {
    contentIdentity: string;
    text: string;
};

export type GenerationRetentionPlan = {
    updateRecords: GenerationHistoryRecord[];
    deleteRecordIds: string[];
    deletePendingDeletionIds: string[];
    deleteAssetStorageKeys: string[];
    deleteTextAssetTargets: GenerationTextAssetDeletionTarget[];
    deleteBlobStorageKeys: string[];
    addPendingDeletions: GenerationDeletionMarker[];
};

export type GenerationDeletionRuntime = {
    now?: number;
    readCanvasReferences: () => Promise<ReadonlySet<string>>;
    deleteAssets: (storageKeys: string[], textTargets: GenerationTextAssetDeletionTarget[]) => Promise<{ storageKeys: string[]; textContentIdentities: string[] }>;
    deleteBlobs: (storageKeys: string[]) => Promise<string[]>;
};

export type GenerationRetentionRuntime = GenerationDeletionRuntime & {
    projects: unknown[];
    liveNodes: unknown[];
};
