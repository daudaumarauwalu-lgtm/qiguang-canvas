import { getCanvasProject } from "@/services/api/canvas-projects";
import { createCanvasCloudSyncLedgerRepository } from "@/services/canvas-cloud-sync-ledger";
import { parseCanvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { getCanvasProjectMediaMetadata, getCanvasProjectVideoEditorInfo } from "@/services/api/canvas-project-media";

export type CanvasVideoEditorOpeningRequest = {
    userId: string;
    localProjectId: string;
    cloudProjectId: string;
    confirmedRevision: string;
    nodeId: string;
    storageKey?: string;
    signal?: AbortSignal;
};

/** Resolve one confirmed video binding without making the page own sync-ledger rules. */
export async function resolveCanvasVideoEditorMediaId(request: CanvasVideoEditorOpeningRequest) {
    request.signal?.throwIfAborted();
    const storedIdentity = parseCanvasCloudMediaStorageKey(request.storageKey);
    if (storedIdentity?.projectId === request.cloudProjectId && storedIdentity.mediaKind === "video") return storedIdentity.mediaId;

    if (request.storageKey) {
        const ledger = await createCanvasCloudSyncLedgerRepository().get(request.userId, request.localProjectId);
        request.signal?.throwIfAborted();
        const binding = ledger?.mediaBindings[request.storageKey];
        if (
            ledger?.userId === request.userId
            && ledger.localProjectId === request.localProjectId
            && ledger.cloudProjectId === request.cloudProjectId
            && ledger.confirmedRevision === request.confirmedRevision
            && binding?.localKey === request.storageKey
            && binding.mediaKind === "video"
            && binding.mediaId
        ) return binding.mediaId;
    }

    // Older confirmed projects may predate a durable local binding. The remote
    // document remains the compatibility authority for that existing data.
    const remote = await getCanvasProject(request.cloudProjectId, request.signal);
    const remoteNode = remote.document.nodes.find((node) => node.id === request.nodeId);
    return remoteNode?.type === "video" ? remoteNode.data.mediaId : undefined;
}

type VideoRead = { projectId: string; nodeId: string; mediaId: string; signal?: AbortSignal };

function isMissingReference(error: unknown) {
    const failure = error as { status?: number; code?: string } | null;
    return failure?.status === 404 && ["CANVAS_VIDEO_EDITOR_SOURCE_GONE", "CANVAS_MEDIA_GONE"].includes(failure.code || "");
}

/** Recovery changes only this read's identity, never the document or sync ledger.
 * A task/upload alias is accepted only when the server proves it names the exact
 * immutable file currently selected, including when the cloud node changed. */
async function recoverVideoReference(request: VideoRead, failure: unknown) {
    if (!isMissingReference(failure) || !request.mediaId.startsWith("file:")) throw failure;
    request.signal?.throwIfAborted();
    const remote = await getCanvasProject(request.projectId, request.signal);
    request.signal?.throwIfAborted();
    const node = remote.document.nodes.find((item) => item.id === request.nodeId);
    const candidates = node?.type === "video" ? [...new Set([node.data.mediaId, node.data.sourceMediaId])] : [];
    for (const mediaId of candidates) {
        if (!mediaId || mediaId === request.mediaId) continue;
        try {
            const media = await getCanvasProjectMediaMetadata(request.projectId, mediaId, { signal: request.signal });
            request.signal?.throwIfAborted();
            if (media.mediaKind === "video" && media.fileReference === request.mediaId) return media;
        } catch (error) {
            if (!isMissingReference(error)) throw error;
        }
    }
    throw new Error("无法确认当前视频的画布关联，请保存画布后重新打开剪辑");
}

export async function readCanvasVideoEditorInfo(request: VideoRead) {
    try {
        return await getCanvasProjectVideoEditorInfo(request.projectId, request.mediaId, request.signal);
    } catch (error) {
        const media = await recoverVideoReference(request, error);
        return getCanvasProjectVideoEditorInfo(request.projectId, media.id, request.signal);
    }
}

export async function readCanvasVideoEditorOriginal(request: VideoRead) {
    try {
        return await getCanvasProjectMediaMetadata(request.projectId, request.mediaId, { signal: request.signal });
    } catch (error) {
        return recoverVideoReference(request, error);
    }
}

export function canvasVideoEditorReadError(error: unknown) {
    return isMissingReference(error) ? "无法读取这段视频的剪辑信息，请保存画布后重新打开"
        : error instanceof Error ? error.message : "剪辑信息暂时不可用";
}
