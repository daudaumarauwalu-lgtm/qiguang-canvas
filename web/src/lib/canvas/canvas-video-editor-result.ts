import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { CanvasCloudMedia } from "@/types/canvas-cloud";

/** One undoable document change, called only inside an active media operation. */
export function applyCanvasVideoEditorResult(nodes: CanvasNodeData[], source: CanvasNodeData, result: { media: CanvasCloudMedia; durationSeconds: number }, resultKey: string, baselineKey: string, baseline: CanvasCloudMedia, recordId?: string) {
    return nodes.map((node) => {
        if (node.type !== CanvasNodeType.Video) return node;
        if (node.id === source.id)
            return {
                ...node,
                metadata: {
                    ...node.metadata,
                    storageKey: resultKey,
                    generationHistoryRecordId: recordId,
                    generationHistoryDetachedIdentity: undefined,
                    content: result.media.contentPath,
                    mimeType: result.media.contentType,
                    bytes: result.media.byteSize,
                    durationMs: Math.round(result.durationSeconds * 1000),
                    ...(result.media.width && result.media.height ? { naturalWidth: result.media.width, naturalHeight: result.media.height } : {}),
                    sourceVideoStorageKey: baselineKey,
                    status: "success" as const,
                    errorDetails: undefined,
                },
            };
        // A local upload and its confirmed cloud key identify the same original.
        // Normalize same-file originals in this command so delete/restore need no
        // second alias registry. Already edited copies retain their own content.
        if (!source.metadata?.storageKey || node.metadata?.storageKey !== source.metadata.storageKey) return node;
        if (source.metadata.sourceVideoStorageKey) {
            return { ...node, metadata: { ...node.metadata, sourceVideoStorageKey: baselineKey } };
        }
        return { ...node, metadata: { ...node.metadata, storageKey: baselineKey, content: baseline.contentPath } };
    });
}
