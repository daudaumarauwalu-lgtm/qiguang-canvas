import { getCanvasProjectMediaMetadata } from "@/services/api/canvas-project-media";
import { canvasCloudMediaContentPathForStorageKey } from "@/services/canvas-cloud-media-identity";
import { getMediaBlob, readMediaMeta } from "@/services/file-storage";
import type { ReferenceVideo } from "@/types/media";

const defaults = { getCanvasProjectMediaMetadata, getMediaBlob, readMediaMeta };

/** Preview quotes may use browser facts; the server verifies billing independently. */
export async function resolveReferenceVideoSeconds(videos: readonly ReferenceVideo[], dependencies = defaults, signal?: AbortSignal) {
    const durations = await resolveReferenceVideoDurationMilliseconds(videos, dependencies, signal);
    return durations.reduce((total, milliseconds) => total + milliseconds / 1000, 0);
}

/** Keeps per-video results so the canvas can repair an invalid edit connection after legacy metadata is hydrated. */
export async function resolveReferenceVideoDurationMilliseconds(videos: readonly ReferenceVideo[], dependencies = defaults, signal?: AbortSignal) {
    const durations: number[] = [];
    for (const video of videos) {
        signal?.throwIfAborted();
        let milliseconds = video.durationMs;
        if (!milliseconds || !Number.isFinite(milliseconds) || milliseconds <= 0) {
            const cloud = cloudMediaPath(video.storageKey, video.url);
            if (cloud) {
                const media = await dependencies.getCanvasProjectMediaMetadata(decodeURIComponent(cloud[1]), decodeURIComponent(cloud[2]), { signal });
                milliseconds = media.durationSeconds === undefined ? undefined : media.durationSeconds * 1000;
            }
            if (!milliseconds || !Number.isFinite(milliseconds) || milliseconds <= 0) {
                const blob = video.storageKey ? await dependencies.getMediaBlob(video.storageKey) : null;
                signal?.throwIfAborted();
                const source = blob || video.url;
                if (source) milliseconds = (await dependencies.readMediaMeta(source, "video", signal)).durationMs;
            }
        }
        signal?.throwIfAborted();
        if (!milliseconds || !Number.isFinite(milliseconds) || milliseconds <= 0) throw new Error("参考视频时长暂时无法读取，请重试读取素材信息");
        durations.push(milliseconds);
    }
    return durations;
}

function cloudMediaPath(storageKey: string | undefined, url: string | undefined) {
    const fromKey = canvasCloudMediaContentPathForStorageKey(storageKey);
    if (fromKey) return /^\/api\/v1\/canvas-projects\/([^/]+)\/media\/([^/?#]+)$/.exec(fromKey);
    // A signed content URL must remain intact.  It is not safe to silently
    // remove its query string just to turn it into a metadata request.
    if (!url || /[?#]/.test(url)) return null;
    try {
        const parsed = new URL(url, typeof window === "undefined" ? "https://canvas.local" : window.location.origin);
        if (!url.startsWith("/") && (typeof window === "undefined" || parsed.origin !== window.location.origin)) return null;
        return /^\/api\/v1\/canvas-projects\/([^/]+)\/media\/([^/?#]+)$/.exec(parsed.pathname);
    } catch {
        return null;
    }
}
