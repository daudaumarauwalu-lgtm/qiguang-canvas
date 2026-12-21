import { nanoid } from "nanoid";

import { getMediaBlob, resolveMediaUrl } from "@/services/file-storage";
import { canvasCloudMediaContentPathForStorageKey } from "@/services/canvas-cloud-media-identity";
import { downloadMediaBlobSegmented } from "@/services/segmented-media-download";
import { withLocalProxy } from "@/stores/use-config-store";

const PASSTHROUGH_BYTES = 15 * 1024 * 1024;

export type OutboundVideoInput = {
    name?: string;
    type?: string;
    url?: string;
    storageKey?: string;
    bytes?: number;
};

function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
    }
}

async function readCacheBlobFromDesktop(
    cacheUrl?: string,
    cacheFileName?: string,
    signal?: AbortSignal,
): Promise<Blob | null> {
    if (cacheUrl && typeof fetch === "function") {
        try {
            const response = await fetch(cacheUrl, { signal });
            if (response.ok) {
                const blob = await response.blob();
                if (blob.size > 0) return blob;
            }
        } catch (error) {
            throwIfAborted(signal);
            // Fall through to IPC read when custom protocol fetch is unavailable
            void error;
        }
    }
    const readCacheFile = typeof window !== "undefined" ? window.desktopApi?.readOutboundCacheFile : undefined;
    if (cacheFileName && typeof readCacheFile === "function") {
        const res = await readCacheFile(cacheFileName).catch(() => null);
        throwIfAborted(signal);
        if (res && res.exists && res.data?.byteLength) {
            const copy = new Uint8Array(res.data.byteLength);
            copy.set(res.data);
            return new Blob([copy], { type: res.mimeType || "video/mp4" });
        }
    }
    return null;
}

async function tryPrepareDesktopOutboundVideo(
    payload: { storageKey?: string; bytes?: Uint8Array; fileName?: string; mimeType?: string },
    signal?: AbortSignal,
): Promise<{ fileName: string; mimeType: string; blob: Blob } | null> {
    const prepare = typeof window !== "undefined" ? window.desktopApi?.prepareOutboundVideo : undefined;
    if (typeof prepare !== "function") return null;

    throwIfAborted(signal);
    const requestId = nanoid();
    const cancel = typeof window !== "undefined" ? window.desktopApi?.cancelOutboundVideo : undefined;
    const onAbort = () => {
        if (typeof cancel === "function") {
            void cancel(requestId).catch(() => undefined);
        }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
        const result = await prepare({ requestId, ...payload });
        throwIfAborted(signal);
        if (!result?.ok || !result.slimmed) {
            return null;
        }
        const blob = await readCacheBlobFromDesktop(result.cacheUrl, result.cacheFileName, signal);
        if (!blob || !blob.size) return null;
        return {
            blob,
            fileName: result.fileName || "reference.mp4",
            mimeType: result.mimeType || "video/mp4",
        };
    } catch (error) {
        if (signal?.aborted) throw error;
        return null;
    } finally {
        signal?.removeEventListener("abort", onAbort);
    }
}

/**
 * Prepare a local reference video as an outbound File, transparently creating and caching
 * an adaptive high-detail MP4 copy via desktop FFmpeg when oversized or incompatible.
 * Original local files are never modified.
 */
export async function outboundReferenceVideoToFile(
    item: OutboundVideoInput,
    options?: {
        signal?: AbortSignal;
        fallbackErrorMessage?: string;
    },
): Promise<File> {
    const signal = options?.signal;
    throwIfAborted(signal);
    const rawName = item.name || "ref.mp4";
    const rawMime = item.type || "video/mp4";

    if (item.storageKey && typeof window !== "undefined" && typeof window.desktopApi?.prepareOutboundVideo === "function") {
        const slimmed = await tryPrepareDesktopOutboundVideo(
            {
                storageKey: item.storageKey,
                fileName: rawName,
                mimeType: rawMime,
            },
            signal,
        );
        if (slimmed) {
            return new File([slimmed.blob], slimmed.fileName, { type: slimmed.mimeType });
        }
    }

    let blob = item.storageKey ? await getMediaBlob(item.storageKey) : null;
    throwIfAborted(signal);
    if (!blob) {
        const fallback = item.url || canvasCloudMediaContentPathForStorageKey(item.storageKey) || "";
        const url = item.storageKey ? await resolveMediaUrl(item.storageKey, fallback) : fallback;
        throwIfAborted(signal);
        if (!url) throw new Error(options?.fallbackErrorMessage || "参考视频读取失败");
        try {
            if (/^https?:\/\//i.test(url)) {
                blob = await downloadMediaBlobSegmented(withLocalProxy(url), { signal });
            } else {
                const response = await fetch(url, { signal });
                if (!response.ok) throw new Error(options?.fallbackErrorMessage || "参考视频读取失败");
                blob = await response.blob();
            }
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            throw new Error(options?.fallbackErrorMessage || "参考视频读取失败");
        }
    }
    throwIfAborted(signal);
    if (!blob.size) throw new Error(options?.fallbackErrorMessage || "参考视频读取失败");

    const needsFormatOrSizeCheck = blob.size > PASSTHROUGH_BYTES || !/\.mp4$/i.test(rawName);
    if (!item.storageKey && needsFormatOrSizeCheck && typeof window !== "undefined" && typeof window.desktopApi?.prepareOutboundVideo === "function") {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        throwIfAborted(signal);
        const slimmed = await tryPrepareDesktopOutboundVideo(
            {
                bytes,
                fileName: rawName,
                mimeType: item.type || blob.type || "video/mp4",
            },
            signal,
        );
        if (slimmed) {
            return new File([slimmed.blob], slimmed.fileName, { type: slimmed.mimeType });
        }
    }

    return new File([blob], rawName, { type: item.type || blob.type || "application/octet-stream" });
}
