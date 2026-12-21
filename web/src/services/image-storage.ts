import { canvasDatabaseName } from "#canvas-database-scope";
import localforage from "localforage";
import { mediaLocalStorageError } from "./media-storage-error";
import { getCanvasPageMedia, getCanvasPageMediaUrl } from "./canvas-page-persistence";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { withLocalProxy } from "@/stores/use-config-store";
import { inspectMediaBlob, mediaBlobFingerprint } from "./media-file-validation";
import { dataUrlToFile, readFileAsDataUrl } from "@/lib/image-utils";
import { invalidateMediaPreview, primeMediaPreview } from "./media-preview-cache";
import { canvasCloudMediaContentPathForStorageKey } from "./canvas-cloud-media-identity";
import { isCanvasLocalImageKey, localImageDependencies, type LocalImageResult } from "@/lib/canvas/canvas-local-image-result";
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

export type UploadedImage = {
    url?: string;
    storageKey?: string;
    width?: number;
    height?: number;
    bytes: number;
    mimeType: string;
};
export type StoredImage = { storageKey: string; width?: number; height?: number; bytes: number; mimeType: string; deduplicated?: boolean };
export type ImageWriteOptions = { storageKey?: string; signal?: AbortSignal; expectedFingerprint?: string };

const store = localforage.createInstance({ name: canvasDatabaseName(), storeName: "image_files" });
export const legacyImageFilesStore = store;
const imageLogStore = localforage.createInstance({ name: canvasDatabaseName(), storeName: "image_generation_logs" });
const videoLogStore = localforage.createInstance({ name: canvasDatabaseName(), storeName: "video_generation_logs" });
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
const IMAGE_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const IMAGE_DECODE_TIMEOUT_MS = 10_000;
const IMAGE_RESPONSE_ERROR = "ImageResponseError";
const IMAGE_TIMEOUT_ERROR = "ImageTimeoutError";
const IMAGE_NETWORK_ERROR = "ImageNetworkError";

type ImageReadOptions = {
    signal?: AbortSignal;
    generatedDimensions?: { width: number; height: number };
    onProgress?: (progress: SegmentedDownloadProgress) => void;
    crossOrigin?: "anonymous";
};

export type ImmediateGeneratedImagePrepared = {
    uploaded: UploadedImage;
    displayUrl: string;
    pendingRemoteUrl?: string;
};

function inferImageMimeTypeFromUrl(url: string): string {
    const clean = String(url || "").split(/[?#]/)[0].toLowerCase();
    if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
    if (clean.endsWith(".webp")) return "image/webp";
    if (clean.endsWith(".gif")) return "image/gif";
    if (clean.endsWith(".avif")) return "image/avif";
    if (clean.endsWith(".svg")) return "image/svg+xml";
    return "image/png";
}

export async function prepareImmediateGeneratedImage(
    image: { blob?: Blob; dataUrl: string },
    options?: ImageReadOptions & { probeTimeoutMs?: number },
): Promise<ImmediateGeneratedImagePrepared> {
    if (image.blob || !/^https?:\/\//i.test(String(image.dataUrl || "").trim())) {
        const uploaded = await uploadImage(image.blob || image.dataUrl, options);
        return {
            uploaded,
            displayUrl: uploaded.url || (image.blob ? "" : image.dataUrl),
        };
    }

    const remoteUrl = image.dataUrl.trim();
    throwIfAborted(options?.signal);

    let meta: { width: number; height: number } | null = null;
    if (typeof window !== "undefined" && !options?.generatedDimensions) {
        try {
            const proxiedUrl = withLocalProxy(remoteUrl);
            meta = await readImageUrlMeta(
                proxiedUrl,
                {
                    signal: options?.signal,
                    ...(proxiedUrl !== remoteUrl ? { crossOrigin: "anonymous" as const } : {}),
                },
                options?.probeTimeoutMs ?? 900,
            );
        } catch {
            throwIfAborted(options?.signal);
            meta = null;
        }
    } else if (options?.generatedDimensions) {
        meta = options.generatedDimensions;
    }

    throwIfAborted(options?.signal);

    return {
        uploaded: {
            url: remoteUrl,
            storageKey: undefined,
            ...(meta ? { width: meta.width, height: meta.height } : {}),
            bytes: 0,
            mimeType: inferImageMimeTypeFromUrl(remoteUrl),
        },
        displayUrl: remoteUrl,
        pendingRemoteUrl: remoteUrl,
    };
}

export async function uploadImage(input: string | Blob, options?: ImageReadOptions): Promise<UploadedImage> {
    if (typeof input !== "string") return storeImage(input, options);
    const blob = await fetchImageBlob(input, options);
    return storeImage(blob, options);
}

async function storeImage(blob: Blob, options?: ImageReadOptions): Promise<UploadedImage> {
    const stored = await storeImageBlob(blob, options);
    primeMediaPreview(stored.storageKey, "image", blob);
    let decoded: { width: number; height: number } | null = null;
    try {
        // Internal canvas exports already know their dimensions; external files still decode.
        const typedBlob = blob.type || !stored.mimeType ? blob : blob.slice(0, blob.size, stored.mimeType);
        decoded = options?.generatedDimensions || await readImageBlobMeta(typedBlob, options);
    } catch {
        // The original is already durable; metadata cancellation or decode setup failure is a display concern.
    }
    const dimensions = decoded || (stored.width && stored.height ? { width: stored.width, height: stored.height } : null);
    let url: string | undefined;
    if (!options?.signal?.aborted) {
        try {
            url = (await resolveImageUrl(stored.storageKey)) || undefined;
        } catch {
            // A display URL can be acquired later from the stable storage key.
        }
    }
    return { ...stored, ...(dimensions || {}), ...(url ? { url } : {}) };
}

export async function storeImageBlob(blob: Blob, options: ImageWriteOptions = {}): Promise<StoredImage> {
    throwIfAborted(options.signal);
    const inspected = await inspectMediaBlob(blob, "image", { signal: options.signal });
    throwIfAborted(options.signal);
    const fingerprint = await mediaBlobFingerprint(blob);
    throwIfAborted(options.signal);
    let storageKey = `image:sha256:${fingerprint}`;
    if (options.storageKey) {
        storageKey = `image:${nanoid()}`;
        const addressed = /^image:(?:cloud|sha256):([a-f0-9]{64})$/u.exec(options.storageKey)?.[1];
        if (options.expectedFingerprint && fingerprint !== options.expectedFingerprint) throw Object.assign(new Error("恢复的图片与原件不一致"), { code: "MEDIA_UNREADABLE" });
        const existing = !addressed && !options.expectedFingerprint ? await getImageBlob(options.storageKey) : null;
        // Explicit keys are references held by undo, copies and other canvases.
        // A changed or unproven file must never overwrite those references.
        if (addressed === fingerprint || options.expectedFingerprint === fingerprint
            || (existing && await mediaBlobFingerprint(existing) === fingerprint)) storageKey = options.storageKey;
    } else if (isDesktopMediaAvailable()) {
        const matched = await findDesktopMediaByHash({ sha256: fingerprint, prefix: "image", bytes: blob.size });
        throwIfAborted(options.signal);
        if (matched) {
            return {
                storageKey: matched.storageKey,
                bytes: blob.size,
                mimeType: matched.mimeType || inspected.mimeType,
                deduplicated: true,
                ...(inspected.width && inspected.height ? { width: inspected.width, height: inspected.height } : {}),
            };
        }
    }
    throwIfAborted(options.signal);
    if (isCanvasLocalImageKey(storageKey)) {
        const record = await store.getItem<LocalImageResult | Blob>(storageKey);
        if (record && !(record instanceof Blob)) {
            const original = await getImageBlob(storageKey);
            throwIfAborted(options.signal);
            if (original && await mediaBlobFingerprint(original) === fingerprint) {
                // A verified restore must keep the bounded preview and its
                // history/ownership record instead of replacing it with a Blob.
                return { storageKey, bytes: blob.size, mimeType: inspected.mimeType, width: inspected.width, height: inspected.height, deduplicated: true };
            }
            storageKey = `image:sha256:${fingerprint}`;
        }
    }
    if (!options.storageKey && !isCanvasLocalImageKey(storageKey)) {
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
                ...(inspected.width && inspected.height ? { width: inspected.width, height: inspected.height } : {}),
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
    return {
        storageKey,
        bytes: blob.size,
        mimeType: inspected.mimeType,
        deduplicated: false,
        ...(inspected.width && inspected.height ? { width: inspected.width, height: inspected.height } : {}),
    };
}

async function fetchImageBlob(url: string, options?: ImageReadOptions) {
    if (/^https?:\/\//i.test(url)) {
        try {
            return await downloadMediaBlobSegmented(withLocalProxy(url), {
                signal: options?.signal,
                onProgress: options?.onProgress,
                chunkTimeoutMs: Math.min(IMAGE_DOWNLOAD_TIMEOUT_MS, 60_000),
                fallbackStreamTimeoutMs: IMAGE_DOWNLOAD_TIMEOUT_MS,
            });
        } catch (error) {
            if (options?.signal?.aborted) throw abortReason(options.signal);
            if (error instanceof SegmentedDownloadTimeoutError) {
                throw namedError(IMAGE_TIMEOUT_ERROR, "原图下载超时，请检查网络后重试");
            }
            if (error instanceof SegmentedDownloadHttpError) {
                throw Object.assign(
                    namedError(IMAGE_RESPONSE_ERROR, `原图下载失败（HTTP ${error.status}）`),
                    { status: error.status },
                );
            }
            throw namedError(IMAGE_NETWORK_ERROR, "原图下载失败：网络或跨域限制", error);
        }
    }
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    if (options?.signal?.aborted) abort();
    else options?.signal?.addEventListener("abort", abort, { once: true });
    const timer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, IMAGE_DOWNLOAD_TIMEOUT_MS);
    try {
        const response = await fetch(withLocalProxy(url), { signal: controller.signal });
        if (!response.ok) {
            throw Object.assign(
                namedError(IMAGE_RESPONSE_ERROR, `原图下载失败（HTTP ${response.status}）`),
                { status: response.status },
            );
        }
        return await response.blob();
    } catch (error) {
        if (timedOut) throw namedError(IMAGE_TIMEOUT_ERROR, "原图下载超时，请检查网络后重试");
        if (options?.signal?.aborted) throw abortReason(options.signal);
        throw error;
    } finally {
        window.clearTimeout(timer);
        options?.signal?.removeEventListener("abort", abort);
    }
}

/** Decode-only metadata read for an already selected image source. */
export function readImageUrlMeta(url: string, options?: ImageReadOptions, timeoutMs = IMAGE_DECODE_TIMEOUT_MS) {
    return new Promise<{ width: number; height: number } | null>((resolve, reject) => {
        if (options?.signal?.aborted) return reject(abortReason(options.signal));
        let image: HTMLImageElement | undefined;
        let timer: number | undefined;
        let settled = false;
        const finish = (value: { width: number; height: number } | null) => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) window.clearTimeout(timer);
            options?.signal?.removeEventListener("abort", abort);
            if (image) {
                image.onload = null;
                image.onerror = null;
                if (!value) {
                    // Cancel in-flight network transfer when a short dimension probe times out or fails
                    image.removeAttribute("src");
                    image.src = "";
                }
            }
            resolve(value);
        };
        const abort = () => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) window.clearTimeout(timer);
            if (image) {
                image.onload = null;
                image.onerror = null;
                image.removeAttribute("src");
                image.src = "";
            }
            reject(abortReason(options!.signal!));
        };
        try {
            image = new Image();
            const currentImage = image;
            if (options?.crossOrigin) currentImage.crossOrigin = options.crossOrigin;
            timer = window.setTimeout(() => finish(null), timeoutMs);
            options?.signal?.addEventListener("abort", abort, { once: true });
            currentImage.onload = () => finish(currentImage.naturalWidth && currentImage.naturalHeight ? { width: currentImage.naturalWidth, height: currentImage.naturalHeight } : null);
            currentImage.onerror = () => finish(null);
            currentImage.src = url;
        } catch {
            finish(null);
        }
    });
}

function namedError(name: string, message = i18n.t("common.imageReadFailed"), cause?: unknown) {
    const error = cause !== undefined ? new Error(message, { cause }) : new Error(message);
    error.name = name;
    return error;
}

function abortReason(signal: AbortSignal) {
    return signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw abortReason(signal);
}

export async function resolveImageUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const pageUrl = getCanvasPageMediaUrl(storageKey);
    if (pageUrl) return pageUrl;
    if (isDesktopMediaAvailable()) {
        const protocolUrl = await getDesktopMediaProtocolUrl(storageKey);
        if (protocolUrl) return protocolUrl;
    }
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await getImageBlob(storageKey);
    if (!blob) return fallback || canvasCloudMediaContentPathForStorageKey(storageKey) || "";
    const raced = objectUrls.get(storageKey);
    if (raced) return raced;
    return cacheObjectUrl(storageKey, URL.createObjectURL(blob));
}

export async function acquireImageDisplayUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return { url: fallback, release: () => undefined };
    if (isDesktopMediaAvailable()) {
        const protocolUrl = await getDesktopMediaProtocolUrl(storageKey);
        if (protocolUrl) return { url: protocolUrl, release: () => undefined };
    }
    const blob = await getImageBlob(storageKey);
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

export async function getImageBlob(storageKey: string) {
    const page = getCanvasPageMedia(storageKey);
    if (page) return page;
    if (isDesktopMediaAvailable()) {
        const diskBlob = await readDesktopMediaBlob(storageKey);
        if (diskBlob) return diskBlob;
    }
    const legacy = isCanvasLocalImageKey(storageKey)
        ? await materializeLocalImage(storageKey)
        : await store.getItem<Blob>(storageKey);
    if (legacy && isDesktopMediaAvailable()) {
        void migrateSingleLegacyBlobInBackground(storageKey, legacy);
    }
    return legacy;
}

/** One stable key owns a recoverable local edit and eventually its original. */
export async function storeCanvasLocalImage(result: Omit<LocalImageResult, "type" | "version">, signal?: AbortSignal): Promise<UploadedImage> {
    signal?.throwIfAborted();
    const storageKey = `image:local-result:${nanoid()}`;
    const value: LocalImageResult = { ...result, type: "canvas-local-image", version: 1, history: { ...result.history, storageKey } };
    try { await store.setItem(storageKey, value); }
    catch (cause) { throw Object.assign(new Error("本机未能保存编辑内容，请检查浏览器存储空间后重试；当前编辑仍保留", { cause }), { name: cause instanceof Error ? cause.name : "Error" }); }
    signal?.throwIfAborted();
    return { storageKey, width: result.width, height: result.height, bytes: 0, mimeType: "image/png" };
}

export async function getCanvasLocalImagePreview(storageKey: string) {
    if (!isCanvasLocalImageKey(storageKey)) return null;
    const value = await store.getItem<LocalImageResult | Blob>(storageKey);
    if (!value || value instanceof Blob || value.type !== "canvas-local-image" || value.version !== 1) return null;
    const { useUserStore } = await import("@/stores/use-user-store");
    const owner = value.scope.slice(0, value.scope.indexOf(":"));
    return owner === "local" || useUserStore.getState().user?.id === owner ? value.preview : null;
}

const localImageReads = new Map<string, Promise<Blob | null>>();
function materializeLocalImage(storageKey: string): Promise<Blob | null> {
    const active = localImageReads.get(storageKey);
    if (active) return active;
    const promise = (async () => {
        let value = await store.getItem<LocalImageResult | Blob>(storageKey);
        if (!value || value instanceof Blob) return value;
        if (value.type !== "canvas-local-image" || value.version !== 1) throw new Error("编辑结果版本无法读取，原内容已保留");
        const { useUserStore } = await import("@/stores/use-user-store");
        const owner = value.scope.slice(0, value.scope.indexOf(":"));
        const assertOwner = () => {
            if (owner !== "local" && useUserStore.getState().user?.id !== owner) throw new DOMException("账号已变化", "AbortError");
        };
        let stage = "original";
        try {
            assertOwner();
                let originalBlob = value.original;
                if (!originalBlob) {
                    if (!value.recipe) throw new Error("编辑内容不完整，请保留当前画布并重试");
                    const { materializeCanvasLocalImage } = await import("./canvas-local-image-render");
                    originalBlob = await materializeCanvasLocalImage(value.recipe, value.scope);
                    stage = "validate";
                    const inspected = await inspectMediaBlob(originalBlob, "image");
                    stage = "local_write";
                    assertOwner();
                    const persistedToDisk = isDesktopMediaAvailable();
                    if (persistedToDisk) {
                        await writeDesktopMediaBlob(storageKey, originalBlob, inspected.mimeType);
                    }
                    // On desktop, avoid duplicating the full-resolution original Blob inside IndexedDB
                    // once it has been durably written to data/media/.
                    value = {
                        ...value,
                        ...(persistedToDisk ? { original: undefined } : { original: originalBlob }),
                        recipe: undefined,
                        width: inspected.width,
                        height: inspected.height,
                    };
                    // Explicit deletion during export must not recreate a removed file.
                    if (!await store.getItem(storageKey)) return originalBlob;
                    await store.setItem(storageKey, value);
                } else if (isDesktopMediaAvailable()) {
                    await writeDesktopMediaBlob(storageKey, originalBlob, originalBlob.type).catch(() => undefined);
                }
                if (!value.historySaved) {
                    stage = "history";
                    const { recordDurableOutput } = await import("./generation-history-producers");
                    assertOwner();
                    const record = await recordDurableOutput({ ...value.history, storageKey, width: value.width, height: value.height, bytes: originalBlob.size, mimeType: originalBlob.type });
                    if (!record) throw new Error("结果记录尚未保存，图片与编辑内容已保留，请重试保存");
                    value = { ...value, historySaved: true };
                    if (await store.getItem(storageKey)) await store.setItem(storageKey, value);
                }
                const { publishCanvasLocalImageFailure } = await import("./canvas-upload-status");
                publishCanvasLocalImageFailure(value.scope, storageKey, false);
                return originalBlob;
        } catch (error) {
            const { publishCanvasLocalImageFailure } = await import("./canvas-upload-status");
            publishCanvasLocalImageFailure(value.scope, storageKey, true);
            throw error;
        }
    })();
    localImageReads.set(storageKey, promise);
    void promise.finally(() => { if (localImageReads.get(storageKey) === promise) localImageReads.delete(storageKey); }).catch(() => {});
    return promise;
}

export async function setImageBlob(storageKey: string, blob: Blob) {
    return storeImageBlob(blob, { storageKey });
}

export async function readImageBlobMeta(blob: Blob, options?: ImageReadOptions) {
    if (options?.signal?.aborted) throw abortReason(options.signal);
    if (typeof createImageBitmap === "function" && blob.type !== "image/svg+xml") {
        try {
            const bitmap = await createImageBitmap(blob);
            try {
                if (bitmap.width > 0 && bitmap.height > 0) {
                    return { width: bitmap.width, height: bitmap.height };
                }
            } finally {
                bitmap.close();
            }
        } catch {
            if (options?.signal?.aborted) throw abortReason(options.signal);
        }
    }
    const url = URL.createObjectURL(blob);
    try {
        return await readImageUrlMeta(url, options);
    } finally {
        URL.revokeObjectURL(url);
    }
}

export async function imageToDataUrl(image: { url?: string; dataUrl?: string; storageKey?: string }, options?: ImageReadOptions): Promise<string> {
    throwIfAborted(options?.signal);
    if (image.storageKey) {
        const blob = await getImageBlob(image.storageKey);
        throwIfAborted(options?.signal);
        if (blob) return readFileAsDataUrl(blob, options);
    }
    const url = image.dataUrl || image.url || canvasCloudMediaContentPathForStorageKey(image.storageKey) || "";
    if (!url) throw new Error(i18n.t("common.imageReadFailed"));
    if (url.startsWith("data:")) return url;
    return readFileAsDataUrl(await fetchImageBlob(url, options), options);
}

/** Read a ReferenceImage directly as a File without unnecessary Blob -> Base64 -> Uint8Array round-trips. */
export async function imageToFile(image: { storageKey?: string; dataUrl?: string; url?: string; name?: string; type?: string }, options?: { signal?: AbortSignal }): Promise<File> {
    throwIfAborted(options?.signal);
    if (image.storageKey) {
        const blob = await getImageBlob(image.storageKey);
        throwIfAborted(options?.signal);
        if (blob) {
            const mimeType = blob.type || image.type || "image/png";
            return new File([blob], image.name || "reference.png", { type: mimeType });
        }
    }
    const url = image.dataUrl || image.url || canvasCloudMediaContentPathForStorageKey(image.storageKey) || "";
    if (!url) throw new Error(i18n.t("common.imageReadFailed"));
    if (url.startsWith("data:")) {
        return dataUrlToFile({ id: image.storageKey || "ref", name: image.name || "reference.png", type: image.type || "image/png", dataUrl: url });
    }
    const blob = await fetchImageBlob(url, options);
    throwIfAborted(options?.signal);
    return new File([blob], image.name || "reference.png", { type: blob.type || image.type || "image/png" });
}

export async function deleteStoredImages(keys: Iterable<string>) {
    const requested = new Set(keys), pending = new Map<string, LocalImageResult>();
    await store.iterate<Blob | LocalImageResult, void>((value, key) => { if (!(value instanceof Blob) && value?.type === "canvas-local-image" && value.version === 1 && !value.original) pending.set(key, value); });
    // Retain the transitive inputs of results which remain referenced. A batch
    // deleting both a result and its inputs still removes them normally.
    const protect = (key: string, seen = new Set<string>()) => {
        if (seen.has(key)) return; seen.add(key); requested.delete(key);
        const result = pending.get(key); if (result) for (const input of localImageDependencies(result)) protect(input, seen);
    };
    for (const [key, value] of pending) if (!requested.has(key)) for (const input of localImageDependencies(value)) protect(input);
    await Promise.all(
        Array.from(requested).map(async (key) => {
            revokeCachedUrl(key);
            await store.removeItem(key);
            invalidateMediaPreview(key);
        }),
    );
    if (isDesktopMediaAvailable() && requested.size > 0) {
        await deleteDesktopMediaFiles(requested);
    }
}

export async function cleanupUnusedImages(usedData: unknown) {
    const usedKeys = collectImageStorageKeys(usedData);
    await Promise.all([
        imageLogStore.iterate((value) => {
            collectImageStorageKeys(value, usedKeys);
        }),
        videoLogStore.iterate((value) => {
            collectImageStorageKeys(value, usedKeys);
        }),
    ]);
    const unusedSet = new Set<string>();
    await store.iterate((_value, key) => {
        if (!usedKeys.has(key)) unusedSet.add(key);
    });
    if (isDesktopMediaAvailable()) {
        for (const key of await listDesktopMediaKeys()) {
            if (key.startsWith("image:") && !usedKeys.has(key)) unusedSet.add(key);
        }
    }
    await deleteStoredImages(unusedSet);
}

export function collectImageStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.startsWith("image:")) keys.add(value.storageKey);
    if ("references" in value && Array.isArray(value.references)) {
        value.references.forEach((item) => {
            if (typeof item === "string" && item.startsWith("image:")) keys.add(item);
        });
    }
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectImageStorageKeys(child, keys)) : collectImageStorageKeys(item, keys)));
    return keys;
}

function revokeCachedUrl(storageKey: string) {
    const url = objectUrls.get(storageKey);
    if (url) URL.revokeObjectURL(url);
    objectUrls.delete(storageKey);
}
