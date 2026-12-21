import localforage from "localforage";
import { canvasDatabaseName } from "#canvas-database-scope";

const PREFERENCE_KEY_PATTERN = /^(infinite-canvas:|canvas-agent-|i18nextLng$)/;
const pendingWrites = new Set<Promise<unknown>>();
const debouncedTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; flush: () => void }>();

let localStorageMirrorInstalled = false;
let preferenceSnapshotDirty = false;
let seedStarted = false;

export function isDesktopStateMirrorAvailable(): boolean {
    if (typeof window === "undefined") return false;
    const api = window.desktopApi;
    return Boolean(api?.isDesktop && typeof api.writeStateJson === "function" && typeof api.readStateJson === "function");
}

function trackWrite<T>(promise: Promise<T>): Promise<T> {
    pendingWrites.add(promise);
    void promise.finally(() => {
        pendingWrites.delete(promise);
    }).catch(() => undefined);
    return promise;
}

export function mirrorDesktopStateJson(name: string, data: unknown, debounceMs = 0): Promise<void> {
    if (!isDesktopStateMirrorAvailable()) return Promise.resolve();
    const api = window.desktopApi!;
    const timerKey = `state:${name}`;

    const existing = debouncedTimers.get(timerKey);
    if (existing) {
        clearTimeout(existing.timer);
        debouncedTimers.delete(timerKey);
    }

    const execute = () => {
        debouncedTimers.delete(timerKey);
        return trackWrite(api.writeStateJson!(name, data).catch(() => undefined)).then(() => undefined);
    };

    if (debounceMs <= 0) {
        return execute();
    }

    return new Promise<void>((resolve) => {
        const flush = () => {
            clearTimeout(entry.timer);
            void execute().then(resolve);
        };
        const entry = {
            timer: setTimeout(flush, debounceMs),
            flush,
        };
        debouncedTimers.set(timerKey, entry);
    });
}

export async function readDesktopStateJson<T = unknown>(name: string): Promise<T | null> {
    if (!isDesktopStateMirrorAvailable()) return null;
    try {
        return (await window.desktopApi!.readStateJson!<T>(name)) ?? null;
    } catch {
        return null;
    }
}

function hasPersistedCanvasProjects(parsed: unknown): boolean {
    if (!parsed || typeof parsed !== "object") return false;
    const state = (parsed as { state?: Record<string, unknown> }).state;
    if (!state || typeof state !== "object") return false;
    if (state.storageLayout === "per-project-v2" && Array.isArray(state.projectIds) && state.projectIds.length > 0) {
        return true;
    }
    if (Array.isArray(state.projects) && state.projects.length > 0) {
        return true;
    }
    if (Array.isArray(state.deletedProjects) && state.deletedProjects.length > 0) {
        return true;
    }
    return false;
}

function collectPreferenceSnapshot(): Record<string, string> {
    if (typeof window === "undefined" || !window.localStorage) return {};
    const snapshot: Record<string, string> = {};
    try {
        for (let i = 0; i < window.localStorage.length; i += 1) {
            const key = window.localStorage.key(i);
            if (!key || !PREFERENCE_KEY_PATTERN.test(key)) continue;
            const val = window.localStorage.getItem(key);
            if (val !== null) snapshot[key] = val;
        }
    } catch {
        // Ignore localStorage read failure
    }
    return snapshot;
}

function writePreferenceSnapshotNow(): Promise<void> {
    if (!isDesktopStateMirrorAvailable() || typeof window.desktopApi?.writeUserPreferences !== "function") {
        return Promise.resolve();
    }
    preferenceSnapshotDirty = false;
    const snapshot = collectPreferenceSnapshot();
    return trackWrite(window.desktopApi.writeUserPreferences(snapshot).catch(() => undefined)).then(() => undefined);
}

function schedulePreferenceSnapshot(debounceMs = 200) {
    if (!isDesktopStateMirrorAvailable()) return;
    preferenceSnapshotDirty = true;
    const timerKey = "preferences";
    const existing = debouncedTimers.get(timerKey);
    if (existing) {
        clearTimeout(existing.timer);
        debouncedTimers.delete(timerKey);
    }
    const flush = () => {
        clearTimeout(entry.timer);
        debouncedTimers.delete(timerKey);
        void writePreferenceSnapshotNow();
    };
    const entry = {
        timer: setTimeout(flush, debounceMs),
        flush,
    };
    debouncedTimers.set(timerKey, entry);
}

function applyPreferencesToLocalStorage(prefs: Record<string, string> | undefined) {
    if (typeof window === "undefined" || !window.localStorage || !prefs || typeof prefs !== "object") return;
    for (const [key, value] of Object.entries(prefs)) {
        if (!PREFERENCE_KEY_PATTERN.test(key) || typeof value !== "string") continue;
        try {
            if (window.localStorage.getItem(key) === null) {
                window.localStorage.setItem(key, value);
            }
        } catch {
            // Ignore localStorage quota failure
        }
    }
}

export function installDesktopLocalStorageMirror(): void {
    if (!isDesktopStateMirrorAvailable() || localStorageMirrorInstalled || typeof window === "undefined") return;
    localStorageMirrorInstalled = true;

    try {
        const runtime = window.desktopApi?.getRuntimeInfo?.();
        applyPreferencesToLocalStorage(runtime?.initialPreferences);
    } catch {
        // Ignore runtime snapshot read failure
    }

    const storageProto = window.Storage?.prototype;
    const storageObj = window.localStorage;
    if (!storageProto || !storageObj) return;

    const origSetItem = storageProto.setItem;
    const origRemoveItem = storageProto.removeItem;
    const origClear = storageProto.clear;

    storageProto.setItem = function patchedSetItem(key: string, value: string) {
        origSetItem.call(this, key, value);
        if (this === storageObj && PREFERENCE_KEY_PATTERN.test(String(key))) {
            schedulePreferenceSnapshot(200);
        }
    };
    storageProto.removeItem = function patchedRemoveItem(key: string) {
        origRemoveItem.call(this, key);
        if (this === storageObj && PREFERENCE_KEY_PATTERN.test(String(key))) {
            schedulePreferenceSnapshot(200);
        }
    };
    storageProto.clear = function patchedClear() {
        origClear.call(this);
        if (this === storageObj) {
            schedulePreferenceSnapshot(200);
        }
    };
}

function isTransientDisplayUrl(url: unknown): boolean {
    return typeof url === "string" && (url.startsWith("blob:") || url.startsWith("qiguang:"));
}

export function sanitizeAssetsForDisk<T extends Record<string, unknown>>(assets: T[]): T[] {
    return assets.map((asset) => {
        if (!asset || typeof asset !== "object") return asset;
        const data = (asset.data && typeof asset.data === "object" ? asset.data : null) as Record<string, unknown> | null;
        if (!data || typeof data.storageKey !== "string" || !data.storageKey) return asset;
        const cleanCover = isTransientDisplayUrl(asset.coverUrl) ? "" : asset.coverUrl;
        const cleanDataUrl = isTransientDisplayUrl(data.dataUrl) ? undefined : data.dataUrl;
        const cleanUrl = isTransientDisplayUrl(data.url) ? undefined : data.url;
        if (cleanCover === asset.coverUrl && cleanDataUrl === data.dataUrl && cleanUrl === data.url) return asset;
        const nextData = { ...data };
        if (cleanDataUrl === undefined) delete nextData.dataUrl;
        else nextData.dataUrl = cleanDataUrl;
        if (cleanUrl === undefined) delete nextData.url;
        else nextData.url = cleanUrl;
        return { ...asset, coverUrl: cleanCover, data: nextData };
    });
}

export async function mirrorDesktopAssetsFromAppState(): Promise<void> {
    if (!isDesktopStateMirrorAvailable()) return;
    try {
        const appStateStore = localforage.createInstance({ name: canvasDatabaseName(), storeName: "app_state" });
        await appStateStore.ready();
        const scopes: Record<string, unknown[]> = {};
        await appStateStore.iterate<unknown, void>((value, key) => {
            if (key !== "infinite-canvas:asset_store" && !key.startsWith("infinite-canvas:asset_store:account:")) return;
            const parsed = typeof value === "string" ? JSON.parse(value) : value;
            const assets = parsed?.state?.assets;
            if (Array.isArray(assets)) {
                scopes[key] = sanitizeAssetsForDisk(assets as Record<string, unknown>[]);
            }
        });
        await mirrorDesktopStateJson("assets", { schemaVersion: 1, scopes });
    } catch {
        // Best-effort state mirror
    }
}

export async function restoreDesktopStateBeforeBoot(): Promise<void> {
    if (!isDesktopStateMirrorAvailable()) return;
    const api = window.desktopApi!;
    installDesktopLocalStorageMirror();

    if (Object.keys(collectPreferenceSnapshot()).length === 0 && typeof api.readUserPreferences === "function") {
        const remotePrefs = await api.readUserPreferences().catch(() => ({}));
        applyPreferencesToLocalStorage(remotePrefs);
    }

    const dbName = canvasDatabaseName();
    const appStateStore = localforage.createInstance({ name: dbName, storeName: "app_state" });
    const genHistoryStore = localforage.createInstance({ name: dbName, storeName: "generation_history" });
    const promptStore = localforage.createInstance({ name: dbName, storeName: "local_prompt_library" });

    try {
        await Promise.all([
            appStateStore.ready(),
            genHistoryStore.ready(),
            promptStore.ready(),
        ]);
    } catch {
        return;
    }

    // 1. Restore canvas projects & deleted markers if empty (per-project-v2 aware)
    try {
        const rawCanvas = await appStateStore.getItem<string>("infinite-canvas:canvas_store");
        let needsCanvasRestore = !rawCanvas;
        if (rawCanvas) {
            try {
                const parsed = JSON.parse(rawCanvas);
                needsCanvasRestore = !hasPersistedCanvasProjects(parsed);
            } catch {
                needsCanvasRestore = false;
            }
        }
        if (needsCanvasRestore) {
            const [backups, deleted] = await Promise.all([
                api.listProjectBackupJsons().catch(() => []),
                readDesktopStateJson<Array<{ id: string; deletedAt: string }>>("deleted-projects"),
            ]);
            const validBackups = (Array.isArray(backups) ? backups : []).filter(
                (p): p is { id: string } & Record<string, unknown> =>
                    Boolean(p && typeof p === "object" && typeof (p as { id?: unknown }).id === "string" && (p as { id: string }).id.trim()),
            );
            const validDeleted = Array.isArray(deleted) ? deleted : [];
            if (validBackups.length > 0 || validDeleted.length > 0) {
                const projectVersions: Record<string, number> = {};
                const projectIds: string[] = [];
                await Promise.all(
                    validBackups.map(async (p) => {
                        projectIds.push(p.id);
                        projectVersions[p.id] = 1;
                        await appStateStore.setItem(`infinite-canvas:canvas_store:project:${p.id}`, JSON.stringify(p));
                    }),
                );
                for (const d of validDeleted) {
                    if (d && typeof d.id === "string" && projectVersions[d.id] === undefined) {
                        projectVersions[d.id] = 1;
                    }
                }
                await appStateStore.setItem(
                    "infinite-canvas:canvas_store",
                    JSON.stringify({
                        version: 1,
                        state: {
                            storageLayout: "per-project-v2",
                            projectIds,
                            projects: [],
                            deletedProjects: validDeleted,
                            projectVersions,
                        },
                    }),
                );
            }
        }
    } catch {
        // Keep booting even if canvas pre-restore fails
    }

    // 2. Restore asset library if empty
    try {
        const rawAssets = await appStateStore.getItem<unknown>("infinite-canvas:asset_store");
        if (rawAssets === null || rawAssets === undefined) {
            const savedAssets = await readDesktopStateJson<{ scopes?: Record<string, unknown[]> }>("assets");
            if (savedAssets?.scopes && typeof savedAssets.scopes === "object") {
                for (const [scopeKey, list] of Object.entries(savedAssets.scopes)) {
                    if (!Array.isArray(list)) continue;
                    await appStateStore.setItem(scopeKey, JSON.stringify({ state: { assets: list }, version: 0 }));
                }
            }
        }
    } catch {
        // Ignore asset pre-restore error
    }

    // 3. Restore plugins store if empty
    try {
        const rawPlugins = await appStateStore.getItem<unknown>("infinite-canvas:plugin_store");
        if (rawPlugins === null || rawPlugins === undefined) {
            const savedPlugins = await readDesktopStateJson<{ plugins?: unknown[]; version?: number }>("plugins");
            if (Array.isArray(savedPlugins?.plugins)) {
                await appStateStore.setItem(
                    "infinite-canvas:plugin_store",
                    JSON.stringify({ state: { plugins: savedPlugins.plugins }, version: savedPlugins.version ?? 0 }),
                );
            }
        }
    } catch {
        // Ignore plugin pre-restore error
    }

    // 4. Restore generation history if empty
    try {
        const rawHistory = await genHistoryStore.getItem<unknown>("index");
        if (rawHistory === null || rawHistory === undefined) {
            const savedHistory = await readDesktopStateJson<{ version?: number; records?: unknown[] }>("generation-history");
            if (savedHistory && savedHistory.version === 1 && Array.isArray(savedHistory.records)) {
                await genHistoryStore.setItem("index", savedHistory);
            }
        }
    } catch {
        // Ignore generation history pre-restore error
    }

    // 5. Restore prompt library if uninitialized
    try {
        const promptInitialized = await promptStore.getItem<boolean>("__initialized__");
        if (!promptInitialized) {
            const savedPrompts = await readDesktopStateJson<{ items?: unknown[] }>("prompt-library");
            if (savedPrompts && Array.isArray(savedPrompts.items)) {
                await promptStore.setItem("items", savedPrompts.items);
                await promptStore.setItem("__initialized__", true);
            }
        }
    } catch {
        // Ignore prompt pre-restore error
    }
}

export async function seedMissingDesktopStateFilesFromExistingDb(): Promise<void> {
    if (!isDesktopStateMirrorAvailable() || seedStarted) return;
    seedStarted = true;
    const api = window.desktopApi!;
    const dbName = canvasDatabaseName();

    try {
        // Seed user preferences if missing on disk
        if (typeof api.readUserPreferences === "function") {
            const existingPrefs = await api.readUserPreferences().catch(() => ({}));
            if (Object.keys(existingPrefs || {}).length === 0 && Object.keys(collectPreferenceSnapshot()).length > 0) {
                await writePreferenceSnapshotNow();
            }
        }

        // Seed project JSONs & deleted-projects if missing on disk (supports both v1 and per-project-v2)
        const appStateStore = localforage.createInstance({ name: dbName, storeName: "app_state" });
        await appStateStore.ready();
        const rawCanvas = await appStateStore.getItem<string>("infinite-canvas:canvas_store");
        if (rawCanvas) {
            const parsed = JSON.parse(rawCanvas);
            const isV2 = parsed?.state?.storageLayout === "per-project-v2" && Array.isArray(parsed?.state?.projectIds);
            const deleted = Array.isArray(parsed?.state?.deletedProjects) ? parsed.state.deletedProjects : [];
            const existingBackups = await api.listProjectBackupJsons().catch(() => []);
            const existingIds = new Set(
                (Array.isArray(existingBackups) ? existingBackups : [])
                    .map((p) => (p && typeof p === "object" ? (p as { id?: unknown }).id : null))
                    .filter((id): id is string => typeof id === "string"),
            );
            if (isV2) {
                for (const rawId of parsed.state.projectIds as unknown[]) {
                    if (typeof rawId !== "string" || !rawId || existingIds.has(rawId)) continue;
                    const rawProj = await appStateStore.getItem<string>(`infinite-canvas:canvas_store:project:${rawId}`);
                    if (!rawProj) continue;
                    try {
                        const proj = JSON.parse(rawProj);
                        if (proj && typeof proj.id === "string") {
                            await api.saveProjectBackupJson(proj).catch(() => undefined);
                        }
                    } catch {
                        // Skip malformed project entry
                    }
                }
            } else {
                const projects = Array.isArray(parsed?.state?.projects) ? parsed.state.projects : [];
                for (const proj of projects) {
                    if (proj && typeof proj.id === "string" && !existingIds.has(proj.id)) {
                        await api.saveProjectBackupJson(proj).catch(() => undefined);
                    }
                }
            }
            if (deleted.length > 0 && !(await readDesktopStateJson("deleted-projects"))) {
                await mirrorDesktopStateJson("deleted-projects", deleted);
            }
        }

        // Seed generation history
        if (!(await readDesktopStateJson("generation-history"))) {
            const genHistoryStore = localforage.createInstance({ name: dbName, storeName: "generation_history" });
            await genHistoryStore.ready();
            const hist = await genHistoryStore.getItem("index");
            if (hist) await mirrorDesktopStateJson("generation-history", hist);
        }

        // Seed assets
        if (!(await readDesktopStateJson("assets"))) {
            await mirrorDesktopAssetsFromAppState();
        }

        // Seed prompt library
        if (!(await readDesktopStateJson("prompt-library"))) {
            const promptStore = localforage.createInstance({ name: dbName, storeName: "local_prompt_library" });
            await promptStore.ready();
            const initialized = await promptStore.getItem<boolean>("__initialized__");
            const items = await promptStore.getItem<unknown[]>("items");
            if (initialized && Array.isArray(items)) {
                await mirrorDesktopStateJson("prompt-library", { schemaVersion: 1, initialized: true, items });
            }
        }

        // Seed plugins
        if (!(await readDesktopStateJson("plugins"))) {
            const rawPlugins = await appStateStore.getItem<string>("infinite-canvas:plugin_store");
            if (rawPlugins) {
                const parsedPlugins = JSON.parse(rawPlugins);
                if (Array.isArray(parsedPlugins?.state?.plugins) && parsedPlugins.state.plugins.length > 0) {
                    await mirrorDesktopStateJson("plugins", {
                        version: parsedPlugins.version ?? 0,
                        plugins: parsedPlugins.state.plugins,
                    });
                }
            }
        }
    } catch {
        // Best-effort background seeding
    }
}

export async function flushDesktopStateMirrors(): Promise<void> {
    const flushes = Array.from(debouncedTimers.values()).map((entry) => entry.flush);
    for (const flush of flushes) {
        try {
            flush();
        } catch {}
    }
    if (preferenceSnapshotDirty) {
        await writePreferenceSnapshotNow();
    }
    if (pendingWrites.size > 0) {
        await Promise.allSettled(Array.from(pendingWrites));
    }
}
