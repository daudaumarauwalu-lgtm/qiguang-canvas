import type { Asset } from "@/stores/use-asset-store";

export function accountAssetContentPath(assetId: string) {
    return `/local-assets/${encodeURIComponent(assetId)}`;
}

export type RemoteAccountAsset = {
    id: string;
    version: number;
    updatedAt: string;
    deleted: boolean;
    deletedAt?: string;
    createdAt?: string;
    kind?: Asset["kind"];
    title?: string;
    coverUrl?: string;
    tags?: string[];
    source?: string;
    note?: string;
    textContent?: string;
    metadata?: Record<string, unknown>;
    media?: {
        ready: boolean;
        needsUpload: boolean;
        contentPath?: string;
        contentType?: string;
        byteSize?: number;
        width?: number;
        height?: number;
        durationSeconds?: number;
    };
};

export class AccountAssetConflictError extends Error {
    constructor(readonly current: RemoteAccountAsset) {
        super("资产冲突");
        this.name = "AccountAssetConflictError";
    }
}

export async function listAllAccountAssets(_signal?: AbortSignal): Promise<RemoteAccountAsset[]> {
    return [];
}

export async function putAccountAsset(
    asset: Asset,
    baseVersion: number | null,
    _mutationId: string,
    _signal?: AbortSignal,
    _options?: { useLocalOriginal?: boolean },
): Promise<RemoteAccountAsset> {
    return {
        id: asset.id,
        version: (baseVersion ?? 0) + 1,
        updatedAt: new Date().toISOString(),
        deleted: false,
        kind: asset.kind,
        title: asset.title,
    };
}

export async function deleteAccountAsset(
    assetId: string,
    baseVersion: number,
    _mutationId: string,
    _signal?: AbortSignal,
): Promise<RemoteAccountAsset> {
    return {
        id: assetId,
        version: baseVersion + 1,
        updatedAt: new Date().toISOString(),
        deleted: true,
    };
}

export async function uploadAccountAssetContent(
    asset: Asset,
    _blob: Blob,
    _uploadId?: string,
    _signal?: AbortSignal,
): Promise<RemoteAccountAsset> {
    return {
        id: asset.id,
        version: 1,
        updatedAt: new Date().toISOString(),
        deleted: false,
        kind: asset.kind,
        title: asset.title,
    };
}

export function remoteAccountAssetToLocal(item: RemoteAccountAsset): Asset {
    return {
        id: item.id,
        kind: "text",
        title: item.title || "未命名",
        coverUrl: "",
        tags: item.tags || [],
        createdAt: item.createdAt || new Date().toISOString(),
        updatedAt: item.updatedAt,
        metadata: item.metadata || {},
        data: { content: item.textContent || "" },
    };
}
