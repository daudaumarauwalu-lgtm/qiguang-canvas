import { nanoid } from "nanoid";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { isAudioFile, isVideoFile } from "@/lib/canvas/canvas-generation-helpers";
import { isDesktopMediaAvailable } from "@/services/desktop-media-storage";
import { fitCanvasNodeToMedia, fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { imageMetadata, audioMetadata, videoMetadata, replaceImageMetadata, replaceAudioMetadata, replaceVideoMetadata } from "@/lib/canvas/canvas-node-factory";
import { getImageBlob, resolveImageUrl, uploadImage, readImageBlobMeta, type UploadedImage } from "@/services/image-storage";
import { readClipboardImageOrigin } from "@/services/clipboard-image-origin";
import { uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { getCanvasPageMediaUrl, mayUseCanvasPagePersistence, releaseCanvasPageMedia, retainCanvasPageMedia } from "@/services/canvas-page-persistence";
import type { UnstoredMedia } from "@/services/media-storage-error";
import { assertCanvasMediaUploadSize } from "@/services/api/canvas-project-media";
import { recordDurableOutput } from "@/services/generation-history-producers";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";

/** Prepare durable media once. Applying it is synchronous and uses the current node geometry. */
export async function prepareCanvasFile(file: File, signal: AbortSignal, page?: { projectId: string; userId: string }) {
    signal.throwIfAborted();
    if (page?.userId && page.userId !== "local" && !isDesktopMediaAvailable()) await assertCanvasMediaUploadSize(file, signal);
    const type = isAudioFile(file) ? CanvasNodeType.Audio : isVideoFile(file) ? CanvasNodeType.Video : CanvasNodeType.Image;
    let prepared: UploadedImage | UploadedFile;
    let volatile = false;
    let acceptPageMedia = () => {};
    try {
        const clipboardOrigin = type === CanvasNodeType.Image ? readClipboardImageOrigin(file) : undefined;
        const originBlob = clipboardOrigin ? await getImageBlob(clipboardOrigin.storageKey) : null;
        if (clipboardOrigin && originBlob && originBlob.size > 0) {
            signal.throwIfAborted();
            let dimensions: { width: number; height: number } | null = null;
            try {
                dimensions = await readImageBlobMeta(originBlob, { signal });
            } catch {
                // Display metadata is optional
            }
            const url = !signal.aborted ? (await resolveImageUrl(clipboardOrigin.storageKey)) || undefined : undefined;
            prepared = {
                storageKey: clipboardOrigin.storageKey,
                mimeType: clipboardOrigin.mimeType || originBlob.type || "image/png",
                bytes: originBlob.size,
                ...(dimensions || {}),
                ...(url ? { url } : {}),
            };
        } else {
            prepared = type === CanvasNodeType.Image ? await uploadImage(file, { signal }) : await uploadMediaFile(file, type, { signal });
        }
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
    const fittedDefaultImage = type === CanvasNodeType.Image && media.width && media.height
        ? fitCanvasNodeToMedia({ width: defaults.width, height: defaults.height, position: { x: 0, y: 0 } }, media.width, media.height)
        : null;
    const legacySize = type === CanvasNodeType.Audio
        ? defaults
        : type === CanvasNodeType.Video
          ? fitNodeSize(media.width || 1280, media.height || 720, 420, 420)
          : fittedDefaultImage
            ? { width: fittedDefaultImage.width, height: fittedDefaultImage.height }
            : defaults;
    const id = `${type}-${nanoid()}`;
    return (position: Position, source?: CanvasNodeData): CanvasNodeData => {
        acceptPageMedia();
        const fittedSource = source && type === CanvasNodeType.Image && media.width && media.height
            ? fitCanvasNodeToMedia(source, media.width, media.height)
            : null;
        const size = type === CanvasNodeType.Image
            ? source
                ? { width: fittedSource?.width ?? source.width, height: fittedSource?.height ?? source.height }
                : legacySize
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
                    ? fittedSource?.position ?? source.position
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
