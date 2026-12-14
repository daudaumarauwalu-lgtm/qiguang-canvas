import { getImageBlob, imageToDataUrl } from '@/services/image-storage';
import { canvasMediaImportSource, canvasSharedFileContentPath } from '@/services/canvas-cloud-media-identity';
import { getCanvasProjectMediaMetadata, importCanvasProjectMedia, uploadCanvasProjectMedia } from '@/services/api/canvas-project-media';
import { PlatformHttpError } from '@/services/api/platform-http-error';
import type { AssistantImage } from './assistant-messages';

const digest = async (bytes: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('');

/** Stable receipts let a lost response/reload reuse an uploaded original. */
export async function encodeAssistantCloudImage(projectId: string, image: AssistantImage, signal: AbortSignal): Promise<AssistantImage> {
    if (image.fileReference) return { id: image.id, name: image.name, url: '', fileReference: image.fileReference,...(image.canvasSource?{canvasSource:image.canvasSource}:{}) };
    const source = image.source ? canvasMediaImportSource(image.source.storageKey, image.source.url) : undefined;
    let blob: Blob | undefined;
    if (!source) {
        blob = image.source?.storageKey ? await getImageBlob(image.source.storageKey) || undefined : undefined;
        if (!blob) {
            const url = image.source ? await imageToDataUrl(image.source, { signal }) : image.url;
            blob = await (await fetch(url, { signal })).blob();
        }
    }
    signal.throwIfAborted();
    const hash = await digest(source ? new TextEncoder().encode(JSON.stringify(source)).buffer : await blob!.arrayBuffer());
    const uploadId = `assistant-${hash}`;
    let media;
    try { media = await getCanvasProjectMediaMetadata(projectId, `upload:${uploadId}`, { signal }); }
    catch (error) { if (!(error instanceof PlatformHttpError) || error.status !== 404) throw error; }
    signal.throwIfAborted();
    media ??= source ? await importCanvasProjectMedia(projectId, { source, uploadId, mediaKind: 'image' })
        : await uploadCanvasProjectMedia(projectId, blob!, { uploadId, mediaKind: 'image', signal });
    if (!media.fileReference || !canvasSharedFileContentPath(media.fileReference)) throw new Error('图片云端确认失败，本机原件已保留');
    return { id: image.id, name: image.name, url: '', fileReference: media.fileReference,...(image.canvasSource?{canvasSource:{...image.canvasSource,mediaRef:image.canvasSource.mediaRef||(source?.kind==='canvas'?source.mediaId:media.fileReference)}}:{}) };
}

export function decodeAssistantCloudImage(image: AssistantImage): AssistantImage {
    return image.fileReference ? { ...image, url: canvasSharedFileContentPath(image.fileReference) || '' } : image;
}
