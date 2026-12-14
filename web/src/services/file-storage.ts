import { canvasDatabaseName } from "#canvas-database-scope";
import localforage from "localforage";
import { mediaLocalStorageError } from "./media-storage-error";
import { getCanvasPageMedia, getCanvasPageMediaUrl } from "./canvas-page-persistence";
import { nanoid } from "nanoid";

import { withLocalProxy } from "@/stores/use-config-store";
import { inspectMediaBlob, mediaBlobFingerprint, type MediaFileKind } from "./media-file-validation";
import { invalidateMediaPreview, primeMediaPreview } from "./media-preview-cache";
import { canvasCloudMediaContentPathForStorageKey } from "./canvas-cloud-media-identity";

export type UploadedFile = { url?: string; storageKey: string; bytes: number; mimeType: string; width?: number; height?: number; durationMs?: number };
export type StoredMediaFile = Omit<UploadedFile, "url" | "durationMs">;
export type MediaWriteOptions = { prefix?: string; storageKey?: string; kind?: Exclude<MediaFileKind, "image">; signal?: AbortSignal; trustedRawAudioFormat?: "pcm" };

const store = localforage.createInstance({ name: canvasDatabaseName(), storeName: "media_files" });
const objectUrls = new Map<string, string>();
const MEDIA_METADATA_TIMEOUT_MS = 10_000;
const MEDIA_FETCH_ACCESS_ERROR = "MediaFetchAccessError";

export async function uploadMediaFile(input: string | Blob, prefix = "file", options?: Omit<MediaWriteOptions, "prefix" | "storageKey">): Promise<UploadedFile> {
    const blob = typeof input === "string" ? await fetchMediaBlob(input, options?.signal) : input;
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
    let storageKey = `${options.storageKey ? inspected.kind : prefix}:${nanoid()}`;
    if (options.storageKey) {
        const fingerprint = await mediaBlobFingerprint(blob);
        const addressed = new RegExp(`^${inspected.kind}:cloud:([a-f0-9]{64})$`, "u").exec(options.storageKey)?.[1];
        const existing = !addressed ? await getMediaBlob(options.storageKey) : null;
        // Old references remain attached to their original bytes after a replacement.
        if (addressed === fingerprint || (existing && await mediaBlobFingerprint(existing) === fingerprint)) storageKey = options.storageKey;
    }
    throwIfAborted(options.signal);
    try { await store.setItem(storageKey, blob); }
    catch (error) { throw mediaLocalStorageError(error, { storageKey, bytes: blob.size, mimeType: inspected.mimeType }); }
    revokeCachedUrl(storageKey);
    invalidateMediaPreview(storageKey);
    return { storageKey, bytes: blob.size, mimeType: inspected.mimeType };
}

export async function resolveMediaUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const pageUrl = getCanvasPageMediaUrl(storageKey);
    if (pageUrl) return pageUrl;
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await getMediaBlob(storageKey);
    if (!blob) return fallback || canvasCloudMediaContentPathForStorageKey(storageKey) || "";
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function acquireMediaDisplayUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return { url: fallback, release: () => undefined };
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
    return getCanvasPageMedia(storageKey) || store.getItem<Blob>(storageKey);
}

export function isMediaFetchAccessError(error: unknown) {
    return error instanceof Error && error.name === MEDIA_FETCH_ACCESS_ERROR;
}

export async function setMediaBlob(storageKey: string, blob: Blob) {
    return storeMediaBlob(blob, { storageKey });
}

export async function deleteStoredMedia(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            revokeCachedUrl(key);
            await store.removeItem(key);
            invalidateMediaPreview(key);
        }),
    );
}

export async function cleanupUnusedMedia(usedData: unknown) {
    const usedKeys = collectMediaStorageKeys(usedData);
    const unused: string[] = [];
    await store.iterate((_value, key) => {
        if (!usedKeys.has(key)) unused.push(key);
    });
    await deleteStoredMedia(unused);
}

export function collectMediaStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.includes(":")) keys.add(value.storageKey);
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectMediaStorageKeys(child, keys)) : collectMediaStorageKeys(item, keys)));
    return keys;
}

async function fetchMediaBlob(url: string, signal?: AbortSignal) {
    let response: Response;
    try {
        response = await fetch(withLocalProxy(url), { signal });
    } catch (error) {
        throwIfAborted(signal);
        throw mediaFetchAccessError(error);
    }
    if (!response.ok) throw new Error(`媒体下载失败（HTTP ${response.status}）`);
    try {
        return await response.blob();
    } catch (error) {
        throwIfAborted(signal);
        throw mediaFetchAccessError(error);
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

function mediaFetchAccessError(cause: unknown) {
    const error = new Error("媒体下载失败，请重试", { cause });
    error.name = MEDIA_FETCH_ACCESS_ERROR;
    return error;
}

function revokeCachedUrl(storageKey: string) {
    const url = objectUrls.get(storageKey);
    if (url) URL.revokeObjectURL(url);
    objectUrls.delete(storageKey);
}
