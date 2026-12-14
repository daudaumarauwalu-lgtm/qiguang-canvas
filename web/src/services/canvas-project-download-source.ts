import { restoreCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-document";
import { canvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { getCanvasProjectMediaMetadata } from "@/services/api/canvas-project-media";
import { getCanvasProject } from "@/services/api/canvas-projects";
import type { CanvasLibraryProject } from "@/pages/canvas/hooks/use-canvas-project-library";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasCloudLocalMediaBinding, CanvasCloudMedia } from "@/types/canvas-cloud";

type DownloadSourceDependencies = {
    getProject: typeof getCanvasProject;
    getMediaMetadata: typeof getCanvasProjectMediaMetadata;
};

const defaultDependencies: DownloadSourceDependencies = {
    getProject: getCanvasProject,
    getMediaMetadata: getCanvasProjectMediaMetadata,
};

export async function prepareCanvasProjectDownloadSource(entry: Pick<CanvasLibraryProject, "local" | "cloud">, dependencies: DownloadSourceDependencies = defaultDependencies, signal?: AbortSignal): Promise<CanvasProject> {
    const local = entry.local;
    const cloud = entry.cloud;
    const pendingLocal = local?.cloud?.state === "pending" || local?.cloud?.state === "syncing" || local?.cloud?.state === "blocked";
    const confirmedCurrent = local && (!cloud || (local.cloud?.cloudProjectId === cloud.id && local.cloud.revision === cloud.revision));
    if (local && (pendingLocal || confirmedCurrent)) return local;
    if (!cloud) {
        if (local) return local;
        throw new Error("项目不存在或已被移除");
    }

    signal?.throwIfAborted();
    const project = await dependencies.getProject(cloud.id, signal);
    signal?.throwIfAborted();
    const restored = restoreCanvasCloudDocument(project.document);
    const metadata = await readMediaMetadata(project.id, restored.mediaBindings, dependencies, signal);
    bindMediaForExport(project.id, restored.nodes, restored.mediaBindings, metadata);
    return {
        id: project.id,
        title: project.name,
        createdAt: new Date(project.createdAt).toISOString(),
        updatedAt: new Date(project.updatedAt).toISOString(),
        nodes: restored.nodes,
        connections: restored.connections,
        chatSessions: [],
        activeChatId: null,
        backgroundMode: restored.backgroundMode,
        showImageInfo: restored.showImageInfo,
        viewport: restored.viewport,
        recentEditedNodeIds: restored.recentEditedNodeIds,
    };
}

async function readMediaMetadata(projectId: string, bindings: CanvasCloudLocalMediaBinding[], dependencies: DownloadSourceDependencies, signal?: AbortSignal) {
    const ids = new Set<string>();
    for (const binding of bindings) {
        if (binding.mediaId) ids.add(binding.mediaId);
        if (binding.sourceMediaId) ids.add(binding.sourceMediaId);
        for (const slot of binding.imageMediaIds || []) ids.add(slot.mediaId);
        for (const slot of binding.retainedMediaIds || []) ids.add(slot.mediaId);
        for (const mediaId of binding.referenceMediaIds || []) ids.add(mediaId);
    }
    const records = new Map<string, CanvasCloudMedia>();
    const values = [...ids];
    for (let cursor = 0; cursor < values.length; cursor += 3) {
        signal?.throwIfAborted();
        const batch = await Promise.all(values.slice(cursor, cursor + 3).map((mediaId) => dependencies.getMediaMetadata(projectId, mediaId, { signal })));
        for (const media of batch) {
            if (media.projectId !== projectId || !ids.has(media.id)) throw new Error("云端素材身份不匹配，已停止下载");
            records.set(media.id, media);
        }
    }
    return records;
}

function bindMediaForExport(projectId: string, nodes: CanvasProject["nodes"], bindings: CanvasCloudLocalMediaBinding[], metadata: Map<string, CanvasCloudMedia>) {
    const byNode = new Map(nodes.map((node) => [node.id, node]));
    for (const binding of bindings) {
        const node = byNode.get(binding.nodeId);
        if (!node) throw new Error("云端画布素材节点不存在，已停止下载");
        const data = { ...node.metadata };
        if (binding.mediaId) Object.assign(data, primaryMetadata(requireMedia(metadata, binding.mediaId), projectId));
        if (binding.sourceMediaId) {
            const source = requireMedia(metadata, binding.sourceMediaId);
            if (source.mediaKind !== "video") throw new Error("云端原视频素材类型不一致，已停止下载");
            data.sourceVideoStorageKey = canvasCloudMediaStorageKey("video", projectId, source.id);
        }
        if (binding.imageMediaIds)
            data.images = binding.imageMediaIds.map((slot) => ({
                id: slot.id,
                ...primaryMetadata(requireMedia(metadata, slot.mediaId), projectId),
                ...(slot.generationHistoryRecordId ? { generationHistoryRecordId: slot.generationHistoryRecordId } : {}),
            }));
        if (binding.retainedMediaIds) data.retainedMedia = binding.retainedMediaIds.map(slot => ({ ...primaryMetadata(requireMedia(metadata, slot.mediaId), projectId), id: slot.id, status: "success", generationHistoryRecordId: slot.generationHistoryRecordId }));
        if (binding.referenceMediaIds)
            data.references = binding.referenceMediaIds.map((mediaId) => {
                const media = requireMedia(metadata, mediaId);
                return canvasCloudMediaStorageKey(media.mediaKind, projectId, media.id);
            });
        node.metadata = data;
    }
}

function requireMedia(metadata: Map<string, CanvasCloudMedia>, mediaId: string) {
    const media = metadata.get(mediaId);
    if (!media) throw new Error("云端素材说明缺失，已停止下载");
    return media;
}

function primaryMetadata(media: CanvasCloudMedia, projectId: string) {
    return {
        storageKey: canvasCloudMediaStorageKey(media.mediaKind, projectId, media.id),
        content: `/api/v1/canvas-projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(media.id)}`,
        bytes: media.byteSize,
        mimeType: media.contentType,
        status: "success" as const,
        ...(media.width && media.height ? { naturalWidth: media.width, naturalHeight: media.height } : {}),
        ...(media.durationSeconds !== undefined ? { durationMs: Math.round(media.durationSeconds * 1000) } : {}),
    };
}
