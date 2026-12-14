import { getCanvasProjectMediaMetadata } from "@/services/api/canvas-project-media";
import { canvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { readMediaMeta, type UploadedFile } from "@/services/file-storage";
import { readImageUrlMeta } from "@/services/image-storage";
import type { CanvasCloudMediaKind } from "@/types/canvas-cloud";
import { prefetchCanvasOriginal, readCanvasOriginal } from "@/services/canvas-original-read";

/** The server owns generated originals. Delivery accepts its durable receipt,
 * never downloads a preview to manufacture another upload of the same result. */
export async function readCanvasGeneratedMedia(
    projectId: string,
    taskId: string,
    ordinal: number,
    kind: CanvasCloudMediaKind,
    signal?: AbortSignal,
    scope?: string,
): Promise<UploadedFile> {
    const mediaId = `task:${taskId}:${ordinal}`;
    const media = await getCanvasProjectMediaMetadata(projectId, mediaId, { signal });
    if (media.mediaKind !== kind) throw new Error("生成结果类型与节点不一致");
    const storageKey = canvasCloudMediaStorageKey(kind, projectId, media.fileReference || mediaId);
    let display: { width?: number; height?: number; durationMs?: number } = {};
    // Dimensions are presentation facts. A failed preview must not revoke the
    // server's original or turn it into a local-upload obligation.
    const needsDisplayMetadata = kind === "image" ? !media.width || !media.height
        : media.durationSeconds === undefined || (kind === "video" && (!media.width || !media.height));
    if (needsDisplayMetadata && kind !== "audio" && typeof document !== "undefined") {
        try {
            if (kind === "image" && scope) {
                const blob = await readCanvasOriginal(storageKey, { kind, scope, signal, content: media.contentPath });
                if (blob) {
                    const url = URL.createObjectURL(blob);
                    try { display = await readImageUrlMeta(url, { signal }) || {}; }
                    finally { URL.revokeObjectURL(url); }
                }
            } else {
                display = kind === "image" ? await readImageUrlMeta(media.contentPath, { signal }) || {}
                    : await readMediaMeta(media.contentPath, kind, signal);
            }
        } catch { signal?.throwIfAborted(); }
    }
    signal?.throwIfAborted();
    if (scope && kind !== "audio") prefetchCanvasOriginal(storageKey, { kind, scope, signal, content: media.contentPath, bytes: media.byteSize });
    return {
        storageKey,
        url: media.contentPath,
        bytes: media.byteSize,
        mimeType: media.contentType,
        ...display,
        // Browser duration fallback must not replace trusted original geometry.
        width: media.width ?? display.width,
        height: media.height ?? display.height,
        ...(media.durationSeconds === undefined ? {} : { durationMs: media.durationSeconds * 1000 }),
    };
}
