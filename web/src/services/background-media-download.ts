import { create } from "zustand";
import { acquireCanvasMediaPreview } from "./canvas-media-preview";
import type { CanvasPreviewTier } from "./canvas-media-preview-source";
import { uploadMediaFile } from "./file-storage";
import { uploadImage } from "./image-storage";
import { isMediaValidationError } from "./media-file-validation";
import type { SegmentedDownloadProgress } from "./segmented-media-download";

export type BackgroundMediaKind = "video" | "image" | "audio";
export type BackgroundMediaDownloadStatus = "queued" | "downloading" | "completed" | "error";

export interface BackgroundArchivedMedia {
    storageKey: string;
    url?: string;
    bytes: number;
    mimeType: string;
    width?: number;
    height?: number;
    durationMs?: number;
}

export interface BackgroundMediaDownloadEntry {
    key: string;
    remoteUrl: string;
    kind: BackgroundMediaKind;
    status: BackgroundMediaDownloadStatus;
    percent: number | null;
    loadedBytes: number;
    totalBytes: number;
    segmented: boolean;
    error?: string;
    storageKey?: string;
}

export interface BackgroundPreviewWarmup {
    scope: string;
    previewKey?: string;
    tiers?: readonly CanvasPreviewTier[];
}

type StoreState = {
    entries: Record<string, BackgroundMediaDownloadEntry>;
    upsert: (key: string, remoteUrl: string, kind: BackgroundMediaKind, patch: Partial<BackgroundMediaDownloadEntry>) => void;
    remove: (key: string) => void;
};

export const useBackgroundMediaDownloadStore = create<StoreState>((set) => ({
    entries: {},
    upsert: (key, remoteUrl, kind, patch) =>
        set((state) => {
            const prev = state.entries[key] || {
                key,
                remoteUrl,
                kind,
                status: "queued" as const,
                percent: null,
                loadedBytes: 0,
                totalBytes: 0,
                segmented: false,
            };
            return {
                entries: {
                    ...state.entries,
                    [key]: {
                        ...prev,
                        ...patch,
                        key,
                        remoteUrl,
                        kind,
                    },
                },
            };
        }),
    remove: (key) =>
        set((state) => {
            if (!state.entries[key]) return state;
            const next = { ...state.entries };
            delete next[key];
            return { entries: next };
        }),
}));

const MAX_CONCURRENT_BACKGROUND_MEDIA = 2;
const MAX_ARCHIVED_CACHE_ENTRIES = 150;
const FOREGROUND_FIRST_YIELD_MS = 120;
const AUTO_RETRY_DELAYS_MS = [1500, 4500];
const PREVIEW_WARMUP_TIMEOUT_MS = 4000;

function buildEntryKey(kind: BackgroundMediaKind, remoteUrl: string): string {
    return `${kind}:${remoteUrl}`;
}

export function isRemoteHttpMediaUrl(url?: string): url is string {
    return Boolean(url && /^https?:\/\//i.test(url.trim()));
}

function trimMapToLimit<K, V>(map: Map<K, V>, limit: number) {
    while (map.size > limit) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        map.delete(oldestKey);
    }
}

function trimStoreEntriesToLimit(limit: number) {
    const state = useBackgroundMediaDownloadStore.getState();
    const keys = Object.keys(state.entries);
    if (keys.length <= limit) return;
    for (const key of keys.slice(0, keys.length - limit)) {
        const entry = state.entries[key];
        if (entry && (entry.status === "completed" || entry.status === "error")) {
            state.remove(key);
        }
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

async function warmLocalPreviewBeforeHandoff(
    kind: BackgroundMediaKind,
    storageKey: string,
    warmups: readonly BackgroundPreviewWarmup[],
): Promise<void> {
    if ((kind !== "image" && kind !== "video") || !storageKey || !warmups.length) return;
    if (typeof window === "undefined") return;

    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), PREVIEW_WARMUP_TIMEOUT_MS);
    try {
        const tasks: Promise<void>[] = [];
        const seen = new Set<string>();
        for (const item of warmups) {
            if (!item.scope) continue;
            const tiers: readonly CanvasPreviewTier[] = item.tiers?.length ? item.tiers : [320, 1600];
            for (const tier of tiers) {
                const dedup = `${item.scope}\n${item.previewKey || ""}\n${tier}`;
                if (seen.has(dedup)) continue;
                seen.add(dedup);
                tasks.push(
                    acquireCanvasMediaPreview(
                        {
                            storageKey,
                            previewKey: item.previewKey,
                            kind,
                            scope: item.scope,
                            tier,
                        },
                        controller.signal,
                    )
                        .then((handle) => {
                            handle?.release();
                        })
                        .catch(() => undefined),
                );
            }
        }
        if (tasks.length) {
            await Promise.all(tasks);
        }
    } finally {
        globalThis.clearTimeout(timer);
        controller.abort();
    }
}

type QueueTask = {
    key: string;
    remoteUrl: string;
    kind: BackgroundMediaKind;
    resolveList: Array<(file: BackgroundArchivedMedia) => void>;
    rejectList: Array<(error: unknown) => void>;
};

const activePromises = new Map<string, Promise<BackgroundArchivedMedia>>();
const archivedCache = new Map<string, BackgroundArchivedMedia>();
const archivedCallbacks = new Map<string, Set<(file: BackgroundArchivedMedia) => void>>();
const warmupConfigs = new Map<string, BackgroundPreviewWarmup[]>();
const pendingQueue: QueueTask[] = [];
let runningCount = 0;

function pumpBackgroundQueue(): void {
    while (runningCount < MAX_CONCURRENT_BACKGROUND_MEDIA && pendingQueue.length > 0) {
        const nextTask = pendingQueue.shift();
        if (!nextTask) break;
        runningCount += 1;
        void runSingleBackgroundArchive(nextTask).finally(() => {
            runningCount = Math.max(0, runningCount - 1);
            pumpBackgroundQueue();
        });
    }
}

async function archiveSingleMediaOnce(
    kind: BackgroundMediaKind,
    remoteUrl: string,
    onProgress: (progress: SegmentedDownloadProgress) => void,
): Promise<BackgroundArchivedMedia> {
    if (kind === "image") {
        const uploaded = await uploadImage(remoteUrl, { onProgress });
        if (!uploaded.storageKey) {
            throw new Error("原图未能写入本地存储，请重试下载");
        }
        onProgress({
            loadedBytes: uploaded.bytes,
            totalBytes: uploaded.bytes,
            percent: 100,
            segmented: false,
        });
        return {
            storageKey: uploaded.storageKey,
            url: uploaded.url,
            bytes: uploaded.bytes,
            mimeType: uploaded.mimeType,
            width: uploaded.width,
            height: uploaded.height,
        };
    }

    let uploaded;
    try {
        uploaded = await uploadMediaFile(remoteUrl, kind, {
            kind,
            onProgress,
        });
    } catch (err) {
        // Some audio dubbing endpoints return an MP4 container carrying the audio track.
        if (kind === "audio" && isMediaValidationError(err)) {
            uploaded = await uploadMediaFile(remoteUrl, "video", {
                kind: "video",
                onProgress,
            });
        } else {
            throw err;
        }
    }
    return {
        storageKey: uploaded.storageKey,
        url: uploaded.url,
        bytes: uploaded.bytes,
        mimeType: uploaded.mimeType,
        width: uploaded.width,
        height: uploaded.height,
        durationMs: uploaded.durationMs,
    };
}

async function runSingleBackgroundArchive(task: QueueTask): Promise<void> {
    const { key, remoteUrl, kind } = task;
    const store = useBackgroundMediaDownloadStore.getState();
    store.upsert(key, remoteUrl, kind, { status: "downloading", error: undefined });

    // Let foreground image/poster first-frame requests claim connection priority first.
    if (FOREGROUND_FIRST_YIELD_MS > 0) {
        await sleep(FOREGROUND_FIRST_YIELD_MS);
    }

    let lastError: unknown;
    try {
        let uploaded: BackgroundArchivedMedia | undefined;
        for (let attempt = 0; attempt <= AUTO_RETRY_DELAYS_MS.length; attempt += 1) {
            try {
                uploaded = await archiveSingleMediaOnce(kind, remoteUrl, (progress: SegmentedDownloadProgress) => {
                    useBackgroundMediaDownloadStore.getState().upsert(key, remoteUrl, kind, {
                        status: "downloading",
                        loadedBytes: progress.loadedBytes,
                        totalBytes: progress.totalBytes,
                        percent: progress.percent,
                        segmented: progress.segmented,
                        error: undefined,
                    });
                });
                break;
            } catch (err) {
                lastError = err;
                if (isMediaValidationError(err) || attempt >= AUTO_RETRY_DELAYS_MS.length) {
                    throw err;
                }
                await sleep(AUTO_RETRY_DELAYS_MS[attempt]);
            }
        }

        if (!uploaded) {
            throw lastError instanceof Error ? lastError : new Error("后台下载失败");
        }

        const warmups = warmupConfigs.get(key) || [];
        warmupConfigs.delete(key);
        await warmLocalPreviewBeforeHandoff(kind, uploaded.storageKey, warmups);

        archivedCache.set(key, uploaded);
        trimMapToLimit(archivedCache, MAX_ARCHIVED_CACHE_ENTRIES);
        trimStoreEntriesToLimit(MAX_ARCHIVED_CACHE_ENTRIES);
        useBackgroundMediaDownloadStore.getState().upsert(key, remoteUrl, kind, {
            status: "completed",
            percent: 100,
            loadedBytes: uploaded.bytes,
            totalBytes: uploaded.bytes,
            storageKey: uploaded.storageKey,
            error: undefined,
        });

        const callbacks = archivedCallbacks.get(key);
        if (callbacks) {
            for (const cb of [...callbacks]) {
                try {
                    cb(uploaded);
                } catch {
                    // Listener errors must not break remaining listeners
                }
            }
            archivedCallbacks.delete(key);
        }

        for (const resolve of task.resolveList) resolve(uploaded);
    } catch (error) {
        const message = error instanceof Error ? error.message : "后台下载失败";
        useBackgroundMediaDownloadStore.getState().upsert(key, remoteUrl, kind, {
            status: "error",
            error: message,
        });
        for (const reject of task.rejectList) reject(error);
    } finally {
        activePromises.delete(key);
    }
}

export function enqueueBackgroundMediaArchive(options: {
    remoteUrl: string;
    kind: BackgroundMediaKind;
    previewWarmup?: BackgroundPreviewWarmup;
    onArchived?: (file: BackgroundArchivedMedia) => void;
}): Promise<BackgroundArchivedMedia> {
    const cleanUrl = options.remoteUrl.trim();
    const { kind } = options;
    if (!isRemoteHttpMediaUrl(cleanUrl)) {
        return Promise.reject(new Error("非远程媒体链接无需后台下载"));
    }

    const key = buildEntryKey(kind, cleanUrl);

    if (options.previewWarmup?.scope) {
        const list = warmupConfigs.get(key) || [];
        list.push(options.previewWarmup);
        warmupConfigs.set(key, list);
        trimMapToLimit(warmupConfigs, MAX_ARCHIVED_CACHE_ENTRIES);
    }

    if (options.onArchived) {
        let set = archivedCallbacks.get(key);
        if (!set) {
            set = new Set();
            archivedCallbacks.set(key, set);
        }
        set.add(options.onArchived);
        trimMapToLimit(archivedCallbacks, MAX_ARCHIVED_CACHE_ENTRIES);
    }

    const cached = archivedCache.get(key);
    if (cached) {
        warmupConfigs.delete(key);
        if (options.onArchived) {
            try {
                options.onArchived(cached);
            } catch {
                // Ignore listener error
            }
            archivedCallbacks.get(key)?.delete(options.onArchived);
        }
        return Promise.resolve(cached);
    }

    const existingPromise = activePromises.get(key);
    if (existingPromise) {
        return existingPromise;
    }

    const existingQueued = pendingQueue.find((item) => item.key === key);
    if (existingQueued) {
        return new Promise<BackgroundArchivedMedia>((resolve, reject) => {
            existingQueued.resolveList.push(resolve);
            existingQueued.rejectList.push(reject);
        });
    }

    useBackgroundMediaDownloadStore.getState().upsert(key, cleanUrl, kind, {
        status: "queued",
        percent: null,
        loadedBytes: 0,
        totalBytes: 0,
        segmented: false,
        error: undefined,
    });

    const promise = new Promise<BackgroundArchivedMedia>((resolve, reject) => {
        pendingQueue.push({
            key,
            remoteUrl: cleanUrl,
            kind,
            resolveList: [resolve],
            rejectList: [reject],
        });
        pumpBackgroundQueue();
    });

    activePromises.set(key, promise);
    return promise;
}

export function retryBackgroundMediaDownload(
    remoteUrl?: string,
    kind: BackgroundMediaKind = "video",
    onArchived?: (file: BackgroundArchivedMedia) => void,
): Promise<BackgroundArchivedMedia> | undefined {
    const cleanUrl = remoteUrl?.trim();
    if (!cleanUrl || !isRemoteHttpMediaUrl(cleanUrl)) return undefined;
    const key = buildEntryKey(kind, cleanUrl);
    archivedCache.delete(key);
    return enqueueBackgroundMediaArchive({ remoteUrl: cleanUrl, kind, onArchived });
}

export function useBackgroundMediaDownloadState(
    src?: string,
    kind: BackgroundMediaKind = "video",
    hasStorageKey = false,
): BackgroundMediaDownloadEntry | null {
    const cleanSrc = !hasStorageKey && src && isRemoteHttpMediaUrl(src) ? src.trim() : "";
    const key = cleanSrc ? buildEntryKey(kind, cleanSrc) : "";
    return useBackgroundMediaDownloadStore((state) => (key ? state.entries[key] || null : null));
}
