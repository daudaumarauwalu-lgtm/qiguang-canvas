import { acquireMediaPreview, acquireMediaPreviewFrame, createLocalImagePreviewFromUrl, createLocalMediaPreview, createLocalVideoPreviewFromUrl } from "@/services/media-preview-cache";
import { getDesktopMediaProtocolUrl, isDesktopMediaAvailable } from "@/services/desktop-media-storage";
import { withLocalProxy } from "@/stores/use-config-store";
import { type CanvasPreviewTier, type CanvasPreviewVariant, canvasImageTaskContentPath, canvasTaskPreviewDescriptorPath, canvasTaskVideoContentPath, isCanvasPendingUploadContent, resolveCanvasPreviewContent } from "@/services/canvas-media-preview-source";
import { readCanvasMediaPreview, readCanvasTaskPreviewDescriptor } from "@/services/api/canvas-media-preview";
import { restoreCanvasMissingImage } from "@/services/canvas-cloud-missing-media";
import { getImageBlob, getCanvasLocalImagePreview } from "@/services/image-storage";
import { getMediaBlob } from "@/services/file-storage";
import { canvasCloudMediaContentPathForStorageKey } from "@/services/canvas-cloud-media-identity";

export type CanvasPreviewSource = { storageKey?: string; previewKey?: string; fallback?: string; kind: "image" | "video"; scope: string; tier?: CanvasPreviewTier; projectIds?: readonly string[] };
const TASK_PREVIEW_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
// Keep the same 30-minute lifecycle already used for visible video-task
// observation. Image previews retain their existing six-read budget.
const VIDEO_TASK_PREVIEW_MAX_WAIT_MS = 30 * 60_000;

function waitForTaskPreviewRetry(milliseconds: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, milliseconds);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
    });
}

function transientTaskPreviewError(error: unknown) {
    return error !== null && typeof error === "object" && (
        "transient" in error && error.transient === true
        || "status" in error && [502, 503].includes(Number(error.status))
    );
}

export async function readCanvasTaskPreviewWhenReady(content: string, variant: Exclude<CanvasPreviewVariant, "video-preview">, signal: AbortSignal, allowOriginal: () => void = () => undefined) {
    const descriptorPath = canvasTaskPreviewDescriptorPath(content);
    if (!descriptorPath) {
        // A second device can open the document before the first device has
        // finished transferring bytes. Reuse the shared preview request and
        // its existing backoff while this reference remains visible.
        for (let attempt = 0; ; attempt++) {
            signal.throwIfAborted();
            try { return await readCanvasMediaPreview(content, variant, signal); }
            catch (error) {
                const status = error && typeof error === "object" && "status" in error ? Number(error.status) : undefined;
                if (!isCanvasPendingUploadContent(content) || ![404, 502, 503].includes(status || 0)) throw error;
                await waitForTaskPreviewRetry(TASK_PREVIEW_RETRY_DELAYS_MS[Math.min(attempt, TASK_PREVIEW_RETRY_DELAYS_MS.length - 1)], signal);
            }
        }
    }
    const videoDeadline = variant.startsWith("video-poster") ? Date.now() + VIDEO_TASK_PREVIEW_MAX_WAIT_MS : 0;
    for (let attempt = 0; ; attempt += 1) {
        signal.throwIfAborted();
        try {
            const descriptor = await readCanvasTaskPreviewDescriptor(descriptorPath, signal);
            signal.throwIfAborted();
            if (descriptor.previewReady) {
                try { return await readCanvasMediaPreview(content, variant, signal); }
                catch (error) {
                    // The ledger may be ready before a derivative is readable (or
                    // the derivative may have failed). Keep the same original
                    // available while the bounded shared read is retried.
                    if (error !== null && typeof error === "object" && "status" in error && [404, 502, 503].includes(Number(error.status))) {
                        allowOriginal();
                        if (Number(error.status) === 404) return null;
                    }
                    throw error;
                }
            }
            if (descriptor.readable !== false || descriptor.browserReadable) allowOriginal();
            const waitingForVideoPoster = variant.startsWith("video-poster") && descriptor.archiveState === "archived" && !descriptor.previewReady;
            if (descriptor.archiveState !== "pending" && !waitingForVideoPoster) return null;
        } catch (error) {
            if (!transientTaskPreviewError(error)) throw error;
            allowOriginal();
        }
        if (!videoDeadline && attempt >= TASK_PREVIEW_RETRY_DELAYS_MS.length) return null;
        const remaining = videoDeadline ? videoDeadline - Date.now() : Number.POSITIVE_INFINITY;
        if (remaining <= 0) return null;
        const delay = TASK_PREVIEW_RETRY_DELAYS_MS[Math.min(attempt, TASK_PREVIEW_RETRY_DELAYS_MS.length - 1)];
        await waitForTaskPreviewRetry(Math.min(delay, remaining), signal);
    }
}

// Stable media identity is shared by canvas, history and reference consumers.
// Signed fallback URLs remain exact and are not persisted by the cache.
export function canvasMediaPreviewCacheKey({ storageKey, previewKey, fallback, kind, scope, tier }: CanvasPreviewSource, large = false) {
    const taskImage = kind === "image" ? canvasImageTaskContentPath(fallback) : undefined;
    const sourceKey = canvasCloudMediaContentPathForStorageKey(storageKey) || (taskImage ? taskImage.replace("?index=", "\nindex=") : kind === "video" ? canvasTaskVideoContentPath(fallback) || storageKey || previewKey || fallback || "" : storageKey || previewKey || fallback || "");
    return `${scope}:${kind}:${sourceKey}` + (tier ? `\n${kind === "video" ? "video-poster" : "image"}-${tier}` : large ? "\nimage-preview" : "");
}

export function acquireCanvasMediaPreview(source: CanvasPreviewSource, signal: AbortSignal, options: { enabled?: boolean; large?: boolean; restoreMissingImage?: boolean } = {}) {
    const { enabled = true, large = false } = options;
    const key = canvasMediaPreviewCacheKey(source, large);
    const side = source.tier || (large ? 1280 : 640);
    const variant: Exclude<CanvasPreviewVariant, "video-preview"> = source.tier
        ? source.kind === "video" ? `video-poster-${source.tier}` : `image-${source.tier}`
        : source.kind === "video" ? "video-poster" : large ? "image-preview" : "image-thumbnail";
    if (!enabled) return acquireMediaPreview(key, source.kind, undefined, signal, side);
    // Resolve ownership/ledger only on a cache miss, including shared in-flight loads.
    return acquireMediaPreviewFrame(key, async (readSignal, allowOriginal) => {
        // An accepted local edit has its own lightweight pixels even while its
        // original is still exporting. Keep using the normal bounded cache.
        const editedPreview = source.kind === "image" && source.storageKey ? await getCanvasLocalImagePreview(source.storageKey) : null;
        readSignal.throwIfAborted();
        if (editedPreview) return createLocalMediaPreview("image", async () => editedPreview, readSignal, side);
        const content = await resolveCanvasPreviewContent(source, readSignal);
        readSignal.throwIfAborted();
        if (content) return readCanvasTaskPreviewWhenReady(content, variant, readSignal, allowOriginal);
        if (!source.storageKey) {
            const rawFallback = source.fallback?.trim();
            if (!rawFallback) return null;
            const resolvedUrl = /^https?:\/\//i.test(rawFallback) ? withLocalProxy(rawFallback) : rawFallback;
            return source.kind === "video"
                ? createLocalVideoPreviewFromUrl(resolvedUrl, readSignal, side)
                : createLocalImagePreviewFromUrl(resolvedUrl, readSignal, side);
        }
        if (source.kind === "video" && isDesktopMediaAvailable()) {
            const protocolUrl = await getDesktopMediaProtocolUrl(source.storageKey);
            readSignal.throwIfAborted();
            if (protocolUrl) {
                try {
                    const streamedPoster = await createLocalVideoPreviewFromUrl(protocolUrl, readSignal, side);
                    if (streamedPoster) return streamedPoster;
                } catch (error) {
                    if (readSignal.aborted) throw error;
                    // Fall through to Blob reader if protocol frame read fails
                }
            }
        }
        return createLocalMediaPreview(source.kind, async localSignal => {
            const read = () => source.kind === "image" ? getImageBlob(source.storageKey!) : getMediaBlob(source.storageKey!);
            let blob = await read();
            localSignal.throwIfAborted();
            if (!blob && options.restoreMissingImage && source.kind === "image" && await restoreCanvasMissingImage({ scope: source.scope, storageKey: source.storageKey!, signal: localSignal })) blob = await read();
            localSignal.throwIfAborted();
            return blob;
        }, readSignal, side);
    }, signal);
}
