import type { LocalImageResult } from "@/lib/canvas/canvas-local-image-result";

const SINGLE_IPC_WRITE_LIMIT_BYTES = 16 * 1024 * 1024;
const CHUNK_WRITE_BYTES = 8 * 1024 * 1024;

let knownDiskKeys: Set<string> | null = null;
let keyListPromise: Promise<Set<string>> | null = null;
const pendingBackgroundMigrations = new Map<string, Promise<void>>();
let silentMigrationStarted = false;

export function isDesktopMediaAvailable(): boolean {
    if (typeof window === "undefined") return false;
    const api = window.desktopApi;
    return Boolean(
        api?.isDesktop
        && typeof api.writeMediaFile === "function"
        && typeof api.readMediaFile === "function"
        && typeof api.hasMediaFile === "function",
    );
}

function mediaUrlPrefix(): string {
    if (typeof window === "undefined") return "";
    try {
        return window.desktopApi?.getRuntimeInfo?.()?.mediaUrlPrefix || "";
    } catch {
        return "";
    }
}

export function isDesktopMediaProtocolUrl(url: string | undefined): boolean {
    return Boolean(url && /^qiguang:\/\//i.test(url));
}

export function buildDesktopMediaProtocolUrl(storageKey: string): string | null {
    const prefix = mediaUrlPrefix();
    if (!prefix || !storageKey) return null;
    return `${prefix}${encodeURIComponent(storageKey)}`;
}

async function ensureKnownDiskKeys(): Promise<Set<string>> {
    if (knownDiskKeys) return knownDiskKeys;
    if (!keyListPromise) {
        keyListPromise = (async () => {
            const list = await Promise.resolve(window.desktopApi?.listMediaKeys?.()).catch(() => []);
            const set = new Set(Array.isArray(list) ? list : []);
            knownDiskKeys = set;
            return set;
        })().finally(() => {
            keyListPromise = null;
        });
    }
    return keyListPromise;
}

export function resetDesktopMediaKeyCacheForTests() {
    knownDiskKeys = null;
    keyListPromise = null;
    pendingBackgroundMigrations.clear();
    silentMigrationStarted = false;
}

export async function hasDesktopMediaBlob(storageKey: string): Promise<boolean> {
    if (!isDesktopMediaAvailable() || !storageKey) return false;
    const keys = await ensureKnownDiskKeys();
    if (keys.has(storageKey)) return true;
    const stat = await Promise.resolve(window.desktopApi!.hasMediaFile!(storageKey)).catch(() => ({ exists: false as const }));
    if (stat?.exists) {
        keys.add(storageKey);
        return true;
    }
    return false;
}

export async function findDesktopMediaByHash(payload: {
    sha256: string;
    prefix?: string;
    bytes?: number;
}): Promise<{ found: true; storageKey: string; mimeType: string; bytes: number } | null> {
    if (!isDesktopMediaAvailable() || typeof window.desktopApi?.findMediaByHash !== "function") {
        return null;
    }
    const res = await Promise.resolve(window.desktopApi.findMediaByHash(payload)).catch(() => ({ found: false as const }));
    if (res && res.found && res.storageKey) {
        if (knownDiskKeys) knownDiskKeys.add(res.storageKey);
        return res;
    }
    return null;
}

export async function getDesktopMediaProtocolUrl(storageKey: string): Promise<string | null> {
    if (!isDesktopMediaAvailable() || !storageKey) return null;
    const prefix = mediaUrlPrefix();
    if (!prefix) return null;
    if (!(await hasDesktopMediaBlob(storageKey))) return null;
    return `${prefix}${encodeURIComponent(storageKey)}`;
}

export async function listDesktopMediaKeys(): Promise<string[]> {
    if (!isDesktopMediaAvailable()) return [];
    const list = await Promise.resolve(window.desktopApi?.listMediaKeys?.()).catch(() => []);
    const keys = Array.isArray(list) ? list : [];
    knownDiskKeys = new Set(keys);
    return keys;
}

export async function writeDesktopMediaBlob(storageKey: string, blob: Blob, mimeType?: string): Promise<void> {
    if (!isDesktopMediaAvailable()) return;
    const api = window.desktopApi!;
    const resolvedMime = (mimeType || blob.type || "application/octet-stream").split(";")[0].trim();

    if (
        blob.size <= SINGLE_IPC_WRITE_LIMIT_BYTES
        || typeof api.beginMediaWrite !== "function"
        || typeof api.appendMediaWriteChunk !== "function"
        || typeof api.commitMediaWrite !== "function"
    ) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        await api.writeMediaFile!({ storageKey, bytes, mimeType: resolvedMime });
    } else {
        const { uploadId } = await api.beginMediaWrite({ storageKey, mimeType: resolvedMime });
        try {
            for (let offset = 0; offset < blob.size; offset += CHUNK_WRITE_BYTES) {
                const slice = blob.slice(offset, Math.min(blob.size, offset + CHUNK_WRITE_BYTES));
                const chunk = new Uint8Array(await slice.arrayBuffer());
                await api.appendMediaWriteChunk({ uploadId, chunk });
            }
            await api.commitMediaWrite({ uploadId });
        } catch (error) {
            await api.abortMediaWrite?.({ uploadId }).catch(() => undefined);
            throw error;
        }
    }

    if (knownDiskKeys) {
        knownDiskKeys.add(storageKey);
    }
}

export async function readDesktopMediaBlob(storageKey: string): Promise<Blob | null> {
    if (!isDesktopMediaAvailable() || !storageKey) return null;
    if (!(await hasDesktopMediaBlob(storageKey))) return null;

    const protocolUrl = buildDesktopMediaProtocolUrl(storageKey);
    if (protocolUrl && typeof fetch === "function") {
        try {
            const response = await fetch(protocolUrl);
            if (response.ok) {
                return await response.blob();
            }
        } catch {
            // Fall back to IPC read when fetch cannot handle custom protocol (e.g. Node unit tests)
        }
    }

    const result = await window.desktopApi!.readMediaFile!(storageKey).catch(() => null);
    if (!result || !result.exists) return null;
    const bytes = new Uint8Array(result.data.byteLength);
    bytes.set(result.data);
    return new Blob([bytes], { type: result.mimeType || "application/octet-stream" });
}

export async function deleteDesktopMediaFiles(keys: Iterable<string>): Promise<void> {
    if (!isDesktopMediaAvailable()) return;
    const list = Array.from(new Set(keys)).filter(Boolean);
    if (!list.length) return;
    await window.desktopApi!.deleteMediaFiles?.(list).catch(() => undefined);
    if (knownDiskKeys) {
        for (const key of list) knownDiskKeys.delete(key);
    }
}

export function migrateSingleLegacyBlobInBackground(storageKey: string, blob: Blob): Promise<void> {
    if (!isDesktopMediaAvailable() || !storageKey || !blob || !blob.size) {
        return Promise.resolve();
    }
    const existing = pendingBackgroundMigrations.get(storageKey);
    if (existing) return existing;

    const task = (async () => {
        try {
            if (await hasDesktopMediaBlob(storageKey)) return;
            await writeDesktopMediaBlob(storageKey, blob, blob.type);
        } catch {
            // Best-effort migration; legacy IndexedDB remains intact as fallback
        }
    })().finally(() => {
        if (pendingBackgroundMigrations.get(storageKey) === task) {
            pendingBackgroundMigrations.delete(storageKey);
        }
    });

    pendingBackgroundMigrations.set(storageKey, task);
    return task;
}

type KeyedStore = {
    keys(): Promise<string[]>;
    getItem<T>(key: string): Promise<T | null>;
};

function waitForNextIdleStep(delayMs = 120): Promise<void> {
    return new Promise((resolve) => {
        if (typeof window !== "undefined" && "requestIdleCallback" in window) {
            window.requestIdleCallback(() => resolve(), { timeout: 1500 });
            return;
        }
        setTimeout(resolve, delayMs);
    });
}

export async function runLegacyMediaSilentMigrationOnce(
    imageStore: KeyedStore,
    mediaStore: KeyedStore,
    options: { yieldBetweenItems?: boolean } = {},
): Promise<{ migrated: number }> {
    if (!isDesktopMediaAvailable()) return { migrated: 0 };
    const existingKeys = new Set(await listDesktopMediaKeys());
    let migrated = 0;

    const migrateStore = async (store: KeyedStore) => {
        let keys: string[] = [];
        try {
            keys = await store.keys();
        } catch {
            return;
        }
        for (const key of keys) {
            if (existingKeys.has(key)) continue;
            try {
                const value = await store.getItem<Blob | LocalImageResult>(key);
                let blob: Blob | null = null;
                if (value instanceof Blob) {
                    blob = value;
                } else if (value && typeof value === "object" && "original" in value && value.original instanceof Blob) {
                    blob = value.original;
                }
                if (blob && blob.size > 0) {
                    await writeDesktopMediaBlob(key, blob, blob.type);
                    existingKeys.add(key);
                    migrated += 1;
                }
            } catch {
                // Skip unreadable legacy entry; keep IndexedDB untouched
            }
            if (options.yieldBetweenItems !== false) {
                await waitForNextIdleStep();
            }
        }
    };

    await migrateStore(imageStore);
    await migrateStore(mediaStore);
    return { migrated };
}

export function scheduleLegacyMediaSilentMigration(imageStore: KeyedStore, mediaStore: KeyedStore): void {
    if (!isDesktopMediaAvailable() || silentMigrationStarted) return;
    silentMigrationStarted = true;
    const start = () => {
        void runLegacyMediaSilentMigrationOnce(imageStore, mediaStore).catch(() => undefined);
    };
    if (typeof window !== "undefined") {
        window.setTimeout(() => {
            if ("requestIdleCallback" in window) {
                window.requestIdleCallback(start, { timeout: 4000 });
            } else {
                start();
            }
        }, 3500);
    } else {
        start();
    }
}
