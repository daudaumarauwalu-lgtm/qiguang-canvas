import { canvasDatabaseName } from "#canvas-database-scope";
import localforage from "localforage";
import { mediaLocalStorageError } from "./media-storage-error";
import { getCanvasPageMedia, getCanvasPageMediaUrl } from "./canvas-page-persistence";
import { nanoid } from "nanoid";

import { withLocalProxy } from "@/stores/use-config-store";
import { inspectMediaBlob, mediaBlobFingerprint, type MediaFileKind } from "./media-file-validation";
import { invalidateMediaPreview, primeMediaPreview } from "./media-preview-cache";
import { canvasCloudMediaContentPathForStorageKey } from "./canvas-cloud-media-identity";
import { downloadMediaBlobSegmented, SegmentedDownloadHttpError, SegmentedDownloadTimeoutError, type SegmentedDownloadProgress } from "./segmented-media-download";
import {
    deleteDesktopMediaFiles,
    findDesktopMediaByHash,
    getDesktopMediaProtocolUrl,
    hasDesktopMediaBlob,
    isDesktopMediaAvailable,
    listDesktopMediaKeys,
    migrateSingleLegacyBlobInBackground,
    readDesktopMediaBlob,
    writeDesktopMediaBlob,
} from "./desktop-media-storage";

export type UploadedFile = { url?: string; storageKey: string; bytes: number; mimeType: string; width?: number; height?: number; durationMs?: number; deduplicated?: boolean };
export type StoredMediaFile = Omit<UploadedFile, "url" | "durationMs">;
export type MediaWriteOptions = { prefix?: string; storageKey?: string; kind?: Exclude<MediaFileKind, "image">; signal?: AbortSignal; trustedRawAudioFormat?: "pcm"; onProgress?: (progress: SegmentedDownloadProgress) => void };

const store = localforage.createInstance({ name: canvasDatabaseName(), storeName: "media_files" });
export const legacyMediaFilesStore = store;
const objectUrls = new Map<string, string>();
const MAX_CACHED_OBJECT_URLS = 200;

function cacheObjectUrl(storageKey: string, url: string) {
    const existing = objectUrls.get(storageKey);
    if (existing && existing !== url) {
        URL.revokeObjectURL(url);
        return existing;
    }
    if (!existing && objectUrls.size >= MAX_CACHED_OBJECT_URLS) {
        const oldestKey = objectUrls.keys().next().value;
        if (oldestKey !== undefined) revokeCachedUrl(oldestKey);
    }
    objectUrls.set(storageKey, url);
    return url;
}
const MEDIA_METADATA_TIMEOUT_MS = 10_000;
const MEDIA_FETCH_ACCESS_ERROR = "MediaFetchAccessError";

export async function uploadMediaFile(input: string | Blob, prefix = "file", options?: Omit<MediaWriteOptions, "prefix" | "storageKey">): Promise<UploadedFile> {
    const blob = typeof input === "string" ? await fetchMediaBlob(input, options?.signal, options?.onProgress) : input;
    const stored = await storeMediaBlob(blob, { ...options, prefix });
    if (stored.mimeType.startsWith("video/")) primeMediaPreview(stored.storageKey, "video", blob);
    let meta: { width?: number; height?: number; durationMs?: number } = {};
    try {
        meta = stored.mimeType.startsWith("video/") ? await readMediaMeta(blob, "video", options?.signal) : stored.mimeType.startsWith("audio/") ? await readMediaMeta(blob, "audio", options?.signal) : {};
    } catch {
        // Persistence already succeeded. Browser metadata is optional display information.
    }
    let url: string | undefined;
    if (!options?.signal?.aborted) {
        try {
            url = (await resolveMediaUrl(stored.storageKey)) || undefined;
        } catch {
            // The stable storage key remains usable even when this display URL cannot be created.
        }
    }
    return { ...stored, ...meta, ...(url ? { url } : {}) };
}

export async function storeMediaBlob(blob: Blob, options: MediaWriteOptions = {}): Promise<StoredMediaFile> {
    throwIfAborted(options.signal);
    const prefix = options.storageKey?.split(":", 1)[0] || options.prefix || "file";
    const expectedKind = options.kind || (prefix === "audio" || prefix === "video" ? prefix : undefined);
    const inspected = await inspectMediaBlob(blob, expectedKind, { signal: options.signal, trustedRawAudioFormat: options.trustedRawAudioFormat });
    if (inspected.kind === "image") throw invalidMediaStoreError();
    throwIfAborted(options.signal);
    const fingerprint = await mediaBlobFingerprint(blob);
    throwIfAborted(options.signal);
    const effectivePrefix = options.storageKey ? inspected.kind : prefix;
    let storageKey = `${effectivePrefix}:sha256:${fingerprint}`;
    if (options.storageKey) {
        storageKey = `${inspected.kind}:${nanoid()}`;
        const addressed = new RegExp(`^${inspected.kind}:(?:cloud|sha256):([a-f0-9]{64})$`, "u").exec(options.storageKey)?.[1];
        const existing = !addressed ? await getMediaBlob(options.storageKey) : null;
        // Old references remain attached to their original bytes after a replacement.
        if (addressed === fingerprint || (existing && await mediaBlobFingerprint(existing) === fingerprint)) storageKey = options.storageKey;
    } else if (isDesktopMediaAvailable()) {
        const matched = await findDesktopMediaByHash({ sha256: fingerprint, prefix: effectivePrefix, bytes: blob.size });
        throwIfAborted(options.signal);
        if (matched) {
            return {
                storageKey: matched.storageKey,
                bytes: blob.size,
                mimeType: matched.mimeType || inspected.mimeType,
                deduplicated: true,
            };
        }
    }
    throwIfAborted(options.signal);
    if (!options.storageKey) {
        const alreadyStored = isDesktopMediaAvailable()
            ? await hasDesktopMediaBlob(storageKey)
            : Boolean(await store.getItem(storageKey));
        throwIfAborted(options.signal);
        if (alreadyStored) {
            return {
                storageKey,
                bytes: blob.size,
                mimeType: inspected.mimeType,
                deduplicated: true,
            };
        }
    }
    if (isDesktopMediaAvailable()) {
        try {
            await writeDesktopMediaBlob(storageKey, blob, inspected.mimeType);
        } catch (error) {
            throw mediaLocalStorageError(error, { storageKey, bytes: blob.size, mimeType: inspected.mimeType });
        }
    } else {
        try { await store.setItem(storageKey, blob); }
        catch (error) { throw mediaLocalStorageError(error, { storageKey, bytes: blob.size, mimeType: inspected.mimeType }); }
    }
    revokeCachedUrl(storageKey);
    invalidateMediaPreview(storageKey);
    return { storageKey, bytes: blob.size, mimeType: inspected.mimeType, deduplicated: false };
}

export async function resolveMediaUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const pageUrl = getCanvasPageMediaUrl(storageKey);
    if (pageUrl) return pageUrl;
    if (isDesktopMediaAvailable()) {
        const protocolUrl = await getDesktopMediaProtocolUrl(storageKey);
        if (protocolUrl) return protocolUrl;
    }
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await getMediaBlob(storageKey);
    if (!blob) return fallback || canvasCloudMediaContentPathForStorageKey(storageKey) || "";
    const raced = objectUrls.get(storageKey);
    if (raced) return raced;
    return cacheObjectUrl(storageKey, URL.createObjectURL(blob));
}

export async function acquireMediaDisplayUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return { url: fallback, release: () => undefined };
    if (isDesktopMediaAvailable()) {
        const protocolUrl = await getDesktopMediaProtocolUrl(storageKey);
        if (protocolUrl) return { url: protocolUrl, release: () => undefined };
    }
    const blob = await getMediaBlob(storageKey);
    if (!blob) return { url: fallback || canvasCloudMediaContentPathForStorageKey(storageKey) || "", release: () => undefined };
    const url = URL.createObjectURL(blob);
    let released = false;
    return {
        url,
        release: () => {
            if (released) return;
            released = true;
            URL.revokeObjectURL(url);
        },
    };
}

export async function getMediaBlob(storageKey: string) {
    const page = getCanvasPageMedia(storageKey);
    if (page) return page;
    if (isDesktopMediaAvailable()) {
        const diskBlob = await readDesktopMediaBlob(storageKey);
        if (diskBlob) return diskBlob;
    }
    const legacy = await store.getItem<Blob>(storageKey);
    if (legacy && isDesktopMediaAvailable()) {
        void migrateSingleLegacyBlobInBackground(storageKey, legacy);
    }
    return legacy;
}

export function isMediaFetchAccessError(error: unknown) {
    return error instanceof Error && error.name === MEDIA_FETCH_ACCESS_ERROR;
}

export async function setMediaBlob(storageKey: string, blob: Blob) {
    return storeMediaBlob(blob, { storageKey });
}

export async function deleteStoredMedia(keys: Iterable<string>) {
    const uniqueKeys = Array.from(new Set(keys));
    await Promise.all(
        uniqueKeys.map(async (key) => {
            revokeCachedUrl(key);
            await store.removeItem(key);
            invalidateMediaPreview(key);
        }),
    );
    if (isDesktopMediaAvailable() && uniqueKeys.length > 0) {
        await deleteDesktopMediaFiles(uniqueKeys);
    }
}

export async function cleanupUnusedMedia(usedData: unknown) {
    const usedKeys = collectMediaStorageKeys(usedData);
    const unusedSet = new Set<string>();
    await store.iterate((_value, key) => {
        if (!usedKeys.has(key)) unusedSet.add(key);
    });
    if (isDesktopMediaAvailable()) {
        for (const key of await listDesktopMediaKeys()) {
            if (!key.startsWith("image:") && !usedKeys.has(key)) unusedSet.add(key);
        }
    }
    await deleteStoredMedia(unusedSet);
}

export function collectMediaStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.includes(":")) keys.add(value.storageKey);
    if ("sourceVideoStorageKey" in value && typeof value.sourceVideoStorageKey === "string" && value.sourceVideoStorageKey.includes(":")) keys.add(value.sourceVideoStorageKey);
    if ("references" in value && Array.isArray(value.references)) {
        value.references.forEach((item) => {
            if (typeof item === "string" && /^(image|video|audio|file):/.test(item)) keys.add(item);
        });
    }
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectMediaStorageKeys(child, keys)) : collectMediaStorageKeys(item, keys)));
    return keys;
}

async function fetchMediaBlob(url: string, signal?: AbortSignal, onProgress?: (progress: SegmentedDownloadProgress) => void) {
    try {
        return await downloadMediaBlobSegmented(withLocalProxy(url), { signal, onProgress });
    } catch (error) {
        throwIfAborted(signal);
        if (error instanceof SegmentedDownloadHttpError) {
            throw new Error(`媒体下载失败（HTTP ${error.status}）`);
        }
        if (error instanceof SegmentedDownloadTimeoutError) {
            throw mediaFetchAccessError(error, "媒体下载超时，请检查网络后重试");
        }
        throw mediaFetchAccessError(error, "媒体下载失败：网络或跨域限制");
    }
}

/** Metadata-only reader. A string source is never persisted or cached. */
export function readMediaMeta(source: Blob | string, kind: "video" | "audio", signal?: AbortSignal) {
    return new Promise<{ width?: number; height?: number; durationMs?: number }>((resolve) => {
        let url: string | undefined;
        let media: HTMLMediaElement | undefined;
        let timer: number | undefined;
        let settled = false;
        const finish = (includeMetadata: boolean) => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) window.clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            if (media) {
                media.onloadedmetadata = null;
                media.onerror = null;
            }
            const video = includeMetadata && kind === "video" ? (media as HTMLVideoElement | undefined) : undefined;
            const width = video && video.videoWidth > 0 ? video.videoWidth : undefined;
            const height = video && video.videoHeight > 0 ? video.videoHeight : undefined;
            const durationMs = includeMetadata && media && Number.isFinite(media.duration) && media.duration >= 0 ? Math.round(media.duration * 1000) : undefined;
            if (media) {
                try {
                    media.removeAttribute("src");
                    media.load();
                } catch {
                    // Cleanup failure must not alter the already completed write.
                }
            }
            if (url && typeof source !== "string") URL.revokeObjectURL(url);
            resolve({ ...(width && height ? { width, height } : {}), ...(durationMs !== undefined ? { durationMs } : {}) });
        };
        const abort = () => finish(false);
        try {
            if (signal?.aborted) return abort();
            url = typeof source === "string" ? source : URL.createObjectURL(source);
            media = document.createElement(kind);
            media.preload = "metadata";
            timer = window.setTimeout(() => finish(true), MEDIA_METADATA_TIMEOUT_MS);
            signal?.addEventListener("abort", abort, { once: true });
            media.onloadedmetadata = () => finish(true);
            media.onerror = () => finish(false);
            media.src = url;
        } catch {
            finish(false);
        }
    });
}

function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

function invalidMediaStoreError() {
    const error = new Error("图片文件不能写入媒体仓库");
    error.name = "MediaValidationError";
    return error;
}

function mediaFetchAccessError(cause: unknown, message = "媒体下载失败，请重试") {
    const error = new Error(message, { cause });
    error.name = MEDIA_FETCH_ACCESS_ERROR;
    return error;
}

function revokeCachedUrl(storageKey: string) {
    const url = objectUrls.get(storageKey);
    if (url) URL.revokeObjectURL(url);
    objectUrls.delete(storageKey);
}
