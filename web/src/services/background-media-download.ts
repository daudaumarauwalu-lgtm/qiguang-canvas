import { create } from "zustand";
import { uploadMediaFile, type UploadedFile } from "./file-storage";
import type { SegmentedDownloadProgress } from "./segmented-media-download";

export type BackgroundVideoDownloadStatus = "queued" | "downloading" | "completed" | "error";

export interface BackgroundVideoDownloadEntry {
    remoteUrl: string;
    status: BackgroundVideoDownloadStatus;
    percent: number | null;
    loadedBytes: number;
    totalBytes: number;
    segmented: boolean;
    error?: string;
    storageKey?: string;
}

type StoreState = {
    entries: Record<string, BackgroundVideoDownloadEntry>;
    upsert: (remoteUrl: string, patch: Partial<BackgroundVideoDownloadEntry>) => void;
    remove: (remoteUrl: string) => void;
};

export const useBackgroundMediaDownloadStore = create<StoreState>((set) => ({
    entries: {},
    upsert: (remoteUrl, patch) =>
        set((state) => {
            const prev = state.entries[remoteUrl] || {
                remoteUrl,
                status: "queued" as const,
                percent: null,
                loadedBytes: 0,
                totalBytes: 0,
                segmented: false,
            };
            return {
                entries: {
                    ...state.entries,
                    [remoteUrl]: {
                        ...prev,
                        ...patch,
                        remoteUrl,
                    },
                },
            };
        }),
    remove: (remoteUrl) =>
        set((state) => {
            if (!state.entries[remoteUrl]) return state;
            const next = { ...state.entries };
            delete next[remoteUrl];
            return { entries: next };
        }),
}));

const MAX_CONCURRENT_BACKGROUND_VIDEOS = 2;
const MAX_ARCHIVED_CACHE_ENTRIES = 100;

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

type QueueTask = {
    remoteUrl: string;
    resolveList: Array<(file: UploadedFile) => void>;
    rejectList: Array<(error: unknown) => void>;
};

const activePromises = new Map<string, Promise<UploadedFile>>();
const archivedCache = new Map<string, UploadedFile>();
const archivedCallbacks = new Map<string, Set<(file: UploadedFile) => void>>();
const pendingQueue: QueueTask[] = [];
let runningCount = 0;

function isRemoteHttpUrl(url?: string): url is string {
    return Boolean(url && /^https?:\/\//i.test(url.trim()));
}

function pumpBackgroundQueue(): void {
    while (runningCount < MAX_CONCURRENT_BACKGROUND_VIDEOS && pendingQueue.length > 0) {
        const nextTask = pendingQueue.shift();
        if (!nextTask) break;
        runningCount += 1;
        void runSingleBackgroundArchive(nextTask).finally(() => {
            runningCount = Math.max(0, runningCount - 1);
            pumpBackgroundQueue();
        });
    }
}

async function runSingleBackgroundArchive(task: QueueTask): Promise<void> {
    const { remoteUrl } = task;
    const store = useBackgroundMediaDownloadStore.getState();
    store.upsert(remoteUrl, { status: "downloading", error: undefined });

    try {
        const uploaded = await uploadMediaFile(remoteUrl, "video", {
            onProgress: (progress: SegmentedDownloadProgress) => {
                useBackgroundMediaDownloadStore.getState().upsert(remoteUrl, {
                    status: "downloading",
                    loadedBytes: progress.loadedBytes,
                    totalBytes: progress.totalBytes,
                    percent: progress.percent,
                    segmented: progress.segmented,
                    error: undefined,
                });
            },
        });

        archivedCache.set(remoteUrl, uploaded);
        trimMapToLimit(archivedCache, MAX_ARCHIVED_CACHE_ENTRIES);
        trimStoreEntriesToLimit(MAX_ARCHIVED_CACHE_ENTRIES);
        useBackgroundMediaDownloadStore.getState().upsert(remoteUrl, {
            status: "completed",
            percent: 100,
            loadedBytes: uploaded.bytes,
            totalBytes: uploaded.bytes,
            storageKey: uploaded.storageKey,
            error: undefined,
        });

        const callbacks = archivedCallbacks.get(remoteUrl);
        if (callbacks) {
            for (const cb of callbacks) {
                try {
                    cb(uploaded);
                } catch {
                    // Node callback errors must not break remaining listeners
                }
            }
            archivedCallbacks.delete(remoteUrl);
        }

        for (const resolve of task.resolveList) resolve(uploaded);
    } catch (error) {
        const message = error instanceof Error ? error.message : "后台缓存失败";
        useBackgroundMediaDownloadStore.getState().upsert(remoteUrl, {
            status: "error",
            error: message,
        });
        for (const reject of task.rejectList) reject(error);
    } finally {
        activePromises.delete(remoteUrl);
    }
}

export function enqueueBackgroundVideoArchive(options: {
    remoteUrl: string;
    onArchived?: (file: UploadedFile) => void;
}): Promise<UploadedFile> {
    const cleanUrl = options.remoteUrl.trim();
    if (!isRemoteHttpUrl(cleanUrl)) {
        return Promise.reject(new Error("非远程视频链接无需后台缓存"));
    }

    if (options.onArchived) {
        let set = archivedCallbacks.get(cleanUrl);
        if (!set) {
            set = new Set();
            archivedCallbacks.set(cleanUrl, set);
        }
        set.add(options.onArchived);
        trimMapToLimit(archivedCallbacks, MAX_ARCHIVED_CACHE_ENTRIES);
    }

    const cached = archivedCache.get(cleanUrl);
    if (cached) {
        if (options.onArchived) {
            try {
                options.onArchived(cached);
            } catch {
                // Ignore listener error
            }
            archivedCallbacks.get(cleanUrl)?.delete(options.onArchived);
        }
        return Promise.resolve(cached);
    }

    const existingPromise = activePromises.get(cleanUrl);
    if (existingPromise) {
        return existingPromise;
    }

    useBackgroundMediaDownloadStore.getState().upsert(cleanUrl, {
        status: "queued",
        percent: null,
        loadedBytes: 0,
        totalBytes: 0,
        segmented: false,
        error: undefined,
    });

    const promise = new Promise<UploadedFile>((resolve, reject) => {
        pendingQueue.push({
            remoteUrl: cleanUrl,
            resolveList: [resolve],
            rejectList: [reject],
        });
        pumpBackgroundQueue();
    });

    activePromises.set(cleanUrl, promise);
    return promise;
}

export function retryBackgroundVideoDownload(remoteUrl?: string): Promise<UploadedFile> | undefined {
    const cleanUrl = remoteUrl?.trim();
    if (!cleanUrl || !isRemoteHttpUrl(cleanUrl)) return undefined;
    archivedCache.delete(cleanUrl);
    return enqueueBackgroundVideoArchive({ remoteUrl: cleanUrl });
}

export function useBackgroundVideoDownloadState(
    src?: string,
    hasStorageKey = false,
): BackgroundVideoDownloadEntry | null {
    const cleanSrc = !hasStorageKey && src && isRemoteHttpUrl(src) ? src.trim() : "";
    return useBackgroundMediaDownloadStore((state) => (cleanSrc ? state.entries[cleanSrc] || null : null));
}
