import { nanoid } from "nanoid";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { isAudioFile } from "@/lib/canvas/canvas-generation-helpers";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { imageMetadata, audioMetadata, videoMetadata, replaceImageMetadata, replaceAudioMetadata, replaceVideoMetadata } from "@/lib/canvas/canvas-node-factory";
import { uploadImage, readImageBlobMeta, type UploadedImage } from "@/services/image-storage";
import { uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { getCanvasPageMediaUrl, mayUseCanvasPagePersistence, releaseCanvasPageMedia, retainCanvasPageMedia } from "@/services/canvas-page-persistence";
import type { UnstoredMedia } from "@/services/media-storage-error";
import { assertCanvasMediaUploadSize } from "@/services/api/canvas-project-media";
import { recordDurableOutput } from "@/services/generation-history-producers";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";

/** Prepare durable media once. Applying it is synchronous and uses the current node geometry. */
export async function prepareCanvasFile(file: File, signal: AbortSignal, page?: { projectId: string; userId: string }) {
    signal.throwIfAborted();
    if (page?.userId) await assertCanvasMediaUploadSize(file, signal);
    const type = isAudioFile(file) ? CanvasNodeType.Audio : file.type.startsWith("video/") ? CanvasNodeType.Video : CanvasNodeType.Image;
    let prepared: UploadedImage | UploadedFile;
    let volatile = false;
    let acceptPageMedia = () => {};
    try {
        prepared = type === CanvasNodeType.Image ? await uploadImage(file, { signal }) : await uploadMediaFile(file, type, { signal });
    } catch (error) {
        signal.throwIfAborted();
        const failed = error as { name?: string; media?: UnstoredMedia };
        if (failed?.name !== "MediaLocalStorageError" || !failed.media || !page || !mayUseCanvasPagePersistence(page.projectId, page.userId)) throw error;
        retainCanvasPageMedia(page.projectId, page.userId, failed.media.storageKey, file);
        const release = () => releaseCanvasPageMedia(failed.media!.storageKey);
        signal.addEventListener("abort", release, { once: true });
        acceptPageMedia = () => signal.removeEventListener("abort", release);
        volatile = true;
        let dimensions = null;
        if (type === CanvasNodeType.Image) {
            try {
                dimensions = await readImageBlobMeta(file, { signal });
            } catch {
                /* Display metadata is optional. */
            }
        }
        try {
            prepared = { ...failed.media, ...dimensions, url: getCanvasPageMediaUrl(failed.media.storageKey) };
        } catch (error) {
            acceptPageMedia();
            release();
            throw error;
        }
    }
    const image = type === CanvasNodeType.Image ? prepared : null;
    const fileMedia = image ? null : (prepared as UploadedFile);
    const media = image || fileMedia!;
    // Storage can finish before cancellation. Keep that successful file recoverable in history.
    const record = !volatile ? await recordDurableOutput({
            status: "success",
            kind: type,
            origin: "upload",
            source: "canvas-upload",
            title: file.name,
            storageKey: media.storageKey,
            width: media.width,
            height: media.height,
            bytes: media.bytes,
            mimeType: media.mimeType,
            durationMs: fileMedia?.durationMs,
        }) : null;
    signal.throwIfAborted();
    const defaults = NODE_DEFAULT_SIZE[type];
    const legacySize = type === CanvasNodeType.Audio ? defaults : type === CanvasNodeType.Video ? fitNodeSize(media.width || 1280, media.height || 720, 420, 420) : fitNodeSize(media.width || defaults.width, media.height || defaults.height);
    const id = `${type}-${nanoid()}`;
    return (position: Position, source?: CanvasNodeData): CanvasNodeData => {
        acceptPageMedia();
        const size = type === CanvasNodeType.Image
            ? source ? { width: source.width, height: source.height } : defaults
            : legacySize;
        // A cross-kind replacement keeps only shared user context and settled
        // billing. Old result slots, task identities and model settings belong
        // to the previous medium and remain available through undo/history.
        const previous =
            source?.type === type
                ? source.metadata
                : source
                  ? {
                        groupId: source.metadata?.groupId,
                        prompt: source.metadata?.prompt,
                        composerContent: source.metadata?.composerContent,
                        generationBilling: source.metadata?.generationBilling,
                    }
                  : undefined;
        const metadata = image
            ? source
                ? { ...replaceImageMetadata(previous, image), freeResize: false, images: undefined, generationType: undefined, model: undefined, size: undefined, quality: undefined, count: undefined, references: undefined, primaryImageId: undefined }
                : imageMetadata(image)
            : type === CanvasNodeType.Audio
              ? source
                  ? replaceAudioMetadata(previous, fileMedia!)
                  : audioMetadata(fileMedia!)
              : source
                ? replaceVideoMetadata(previous, fileMedia!)
                : videoMetadata(fileMedia!);
        return {
            ...source,
            id: source?.id || id,
            type,
            title: file.name,
            position:
                source && type === CanvasNodeType.Image
                    ? source.position
                    : {
                          x: (source ? source.position.x + source.width / 2 : position.x) - size.width / 2,
                          y: (source ? source.position.y + source.height / 2 : position.y) - size.height / 2,
                      },
            width: size.width,
            height: size.height,
            metadata: { ...metadata, errorDetails: undefined, generationHistoryRecordId: record?.id,
                generationHistoryDetachedIdentity: undefined },
        };
    };
}
