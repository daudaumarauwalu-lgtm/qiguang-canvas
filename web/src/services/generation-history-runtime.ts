import { canvasDatabaseName } from "#canvas-database-scope";
import localforage from "localforage";
import { createCanvasOriginalCleanupGuard } from "@/services/canvas-original-cleanup-guard";

import { adoptExistingOutputs, cleanupGenerationRetention, deleteGenerationRecord, hydrateGenerationHistory, listGenerationRecords, readGenerationHistoryIndex, syncCanvasReferenceState } from "@/services/generation-history";
import { collectLegacyHistoryInputs } from "@/services/generation-history-migration";
import { collectCanvasReferenceKeys, filterRetainedGenerationAssets } from "@/services/generation-retention";
import { deleteStoredMedia } from "@/services/file-storage";
import { deleteStoredImages } from "@/services/image-storage";
import { canvasCloudMediaRetentionIdentity } from "@/services/canvas-cloud-media-identity";
import { getCanvasLocalProjectReferenceRoots, useCanvasLocalReadStatus, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { readAssetCanonicalState, useAssetLocalReadStatus, useAssetStore } from "@/stores/use-asset-store";
import type { GenerationHistoryInput, GenerationTextAssetDeletionTarget } from "@/types/generation-history";

const assistantStore = localforage.createInstance({ name: canvasDatabaseName(), storeName: "canvas_assistant" });

const MIGRATION_KEY = "canvas-history-4b-v1";
const migrationStore = localforage.createInstance({ name: canvasDatabaseName(), storeName: "generation_history_migrations" });
const imageLogStore = localforage.createInstance({ name: canvasDatabaseName(), storeName: "image_generation_logs" });
const videoLogStore = localforage.createInstance({ name: canvasDatabaseName(), storeName: "video_generation_logs" });
type LiveCanvasReferenceNodes = {
    currentNodes: unknown[];
    recoveryNodes: unknown[];
};

const liveCanvasNodes = new Map<string, LiveCanvasReferenceNodes>();
const originalCleanup = createCanvasOriginalCleanupGuard(typeof navigator === "undefined" ? undefined : navigator.locks);

type InitializerDependencies = {
    getHydration: () => { canvas: LocalReadStatus | boolean; assets: LocalReadStatus | boolean };
    hydrateHistory: () => Promise<unknown>;
    readMigrationMarker: () => Promise<unknown>;
    writeMigrationMarker: () => Promise<unknown>;
    readLegacyInputs: () => Promise<GenerationHistoryInput[]>;
    adoptBatch: (inputs: GenerationHistoryInput[]) => Promise<unknown>;
    sync: () => Promise<unknown>;
    scheduleCleanup: () => void;
};

type LocalReadStatus = "pending" | "ready" | "error";

type RetentionSchedulerDependencies = {
    defer: (run: () => void) => void;
    idle?: (run: () => void) => void;
    run: () => Promise<unknown>;
    reportError: (error: unknown) => void | Promise<unknown>;
};

export function createRetentionScheduler(dependencies: RetentionSchedulerDependencies) {
    let scheduledOrRunning = false;
    const reportError = (error: unknown) => {
        try {
            void Promise.resolve(dependencies.reportError(error)).catch(() => undefined);
        } catch {
            // Retention diagnostics must never escape the best-effort scheduler.
        }
    };
    return () => {
        if (scheduledOrRunning) return;
        scheduledOrRunning = true;
        const finish = () => {
            let cleanup: Promise<unknown>;
            try {
                cleanup = dependencies.run();
            } catch (error) {
                scheduledOrRunning = false;
                reportError(error);
                return;
            }
            void cleanup.catch(reportError).finally(() => {
                scheduledOrRunning = false;
            });
        };
        try {
            dependencies.defer(() => {
                try {
                    dependencies.idle ? dependencies.idle(finish) : finish();
                } catch (error) {
                    scheduledOrRunning = false;
                    reportError(error);
                }
            });
        } catch (error) {
            scheduledOrRunning = false;
            reportError(error);
        }
    };
}

export function createGenerationHistoryInitializer(dependencies: InitializerDependencies) {
    let initialized = false;
    let initializing: Promise<boolean> | null = null;
    return async (requested?: { canvasHydrated: boolean; assetsHydrated: boolean }) => {
        const hydration = requested ? { canvas: requested.canvasHydrated, assets: requested.assetsHydrated } : dependencies.getHydration();
        if (normalizeReadStatus(hydration.canvas) === "pending" || normalizeReadStatus(hydration.assets) === "pending") return Promise.resolve(false);
        assertLocalDataReadable(dependencies.getHydration());
        if (initialized) return Promise.resolve(true);
        if (initializing) return initializing;
        initializing = (async () => {
            await dependencies.hydrateHistory();
            assertLocalDataReadable(dependencies.getHydration());
            if (!(await dependencies.readMigrationMarker())) {
                assertLocalDataReadable(dependencies.getHydration());
                const inputs = await dependencies.readLegacyInputs();
                assertLocalDataReadable(dependencies.getHydration());
                // Existing outputs share the same tombstone-aware batch owner as
                // project restoration; never rewrite the complete index per item.
                if (inputs.length) await dependencies.adoptBatch(inputs);
                assertLocalDataReadable(dependencies.getHydration());
                await dependencies.writeMigrationMarker();
            }
            assertLocalDataReadable(dependencies.getHydration());
            await dependencies.sync();
            assertLocalDataReadable(dependencies.getHydration());
            dependencies.scheduleCleanup();
            initialized = true;
            return true;
        })().finally(() => {
            initializing = null;
        });
        return initializing;
    };
}

function normalizeReadStatus(status: LocalReadStatus | boolean): LocalReadStatus {
    return status === true ? "ready" : status === false ? "pending" : status;
}

function assertLocalDataReadable(hydration: { canvas: LocalReadStatus | boolean; assets: LocalReadStatus | boolean } = currentLocalReadStatus()) {
    if (normalizeReadStatus(hydration.canvas) !== "ready" || normalizeReadStatus(hydration.assets) !== "ready") {
        throw new Error("本机数据读取未就绪，已暂停生成历史维护");
    }
}

function currentLocalReadStatus() {
    return {
        canvas: useCanvasLocalReadStatus?.getState?.().status || fallbackReadStatus(useCanvasStore.getState()),
        assets: useAssetLocalReadStatus?.getState?.().status || fallbackReadStatus(useAssetStore.getState()),
    };
}

function fallbackReadStatus(state: { hydrated?: boolean; hydrationStatus?: LocalReadStatus }): LocalReadStatus {
    return state.hydrationStatus || (state.hydrated === false ? "pending" : "ready");
}

export function setLiveCanvasHistoryNodes(projectId: string, liveNodes: unknown[], recoveryNodes: unknown[] = []) {
    liveCanvasNodes.set(projectId, { currentNodes: liveNodes, recoveryNodes });
    originalCleanup.setEditing(true);
}

export function clearLiveCanvasHistoryNodes(projectId: string) {
    liveCanvasNodes.delete(projectId);
    originalCleanup.setEditing(liveCanvasNodes.size > 0);
    if (!liveCanvasNodes.size) scheduleGenerationRetention();
}

export async function readCurrentCanvasHistoryReferences() {
    assertLocalDataReadable();
    const [projects, { assets }] = await Promise.all([readCurrentCanvasHistoryProjects(), readAssetCanonicalState()]);
    return collectCanvasReferenceKeys([...projects, ...assets], allLocalLiveCanvasNodes());
}

export async function readCurrentCanvasCloudReferences() {
    assertLocalDataReadable();
    const references = collectCanvasReferenceKeys(await readCurrentCanvasHistoryProjects(), currentLiveCanvasNodes());
    for (const reference of collectCanvasReferenceKeys([], recoveryLiveCanvasNodes())) {
        // Local undo Blobs can recreate a private backup. URL/task-only undo
        // still depends on its remote original, so it must prevent reclamation.
        const identity = canvasCloudMediaRetentionIdentity(reference);
        if (identity && !identity.startsWith("storageKey:")) references.add(reference);
    }
    return references;
}

async function readCurrentCanvasHistoryProjects() {
    // A page can hold a stale or conflicted editor snapshot. Canonical projects and
    // every durable draft also keep their media alive, including after tab closure.
    const assistantReferences: unknown[] = [];
    // Drafts and pending questions can now own originals without a canvas node.
    // Include backups too: unreadable/migrated histories must not lose their material.
    await assistantStore.iterate(value => { assistantReferences.push(value); });
    return [...await getCanvasLocalProjectReferenceRoots(), ...useCanvasStore.getState().projects, ...assistantReferences];
}

const scheduleBrowserRetention = createRetentionScheduler({
    defer: (run) => void window.setTimeout(run, 0),
    idle: (run) => {
        if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 2000 });
        else run();
    },
    run: runGenerationRetention,
    reportError: (error) => console.error("Generation retention cleanup failed", error),
});

export function scheduleGenerationRetention() {
    if (typeof window !== "undefined") scheduleBrowserRetention();
}

export async function runGenerationRetention() {
    assertLocalDataReadable();
    const projects = await readCurrentCanvasHistoryProjects();
    const liveNodes = allLocalLiveCanvasNodes();
    return cleanupGenerationRetention({
        projects,
        liveNodes,
        readCanvasReferences: readCurrentCanvasHistoryReferences,
        ...await createHistoryDeletionEffects(),
    });
}

export async function deleteCanonicalGenerationRecords(ids: Iterable<string>) {
    for (const id of new Set(ids)) {
        await deleteGenerationRecord(id, {
            readCanvasReferences: readCurrentCanvasHistoryReferences,
            ...await createHistoryDeletionEffects(),
        });
    }
}

async function createHistoryDeletionEffects() {
    const { assets } = await readAssetCanonicalState();
    const candidates = new Map(assets.map((asset) => [asset.id, JSON.stringify(asset)]));
    return {
        deleteAssets: async (storageKeys: string[], textTargets: GenerationTextAssetDeletionTarget[]) => {
            assertLocalDataReadable();
            const history = await readGenerationHistoryIndex();
            const references = await readCurrentCanvasHistoryReferences();
            collectCanvasReferenceKeys([], history.records).forEach((key) => references.add(key));
            const keys = storageKeys.filter((key) => !references.has(key));
            const targets = textTargets.filter((target) => !references.has(target.contentIdentity) && !references.has(target.text));
            await useAssetStore.getState().removeAssetsMatchingPersisted((asset) => {
                if (candidates.get(asset.id) !== JSON.stringify(asset)) return false;
                if (filterRetainedGenerationAssets([asset], keys, targets).length) return false;
                // A later cleanup pass must not turn a new collection into an old
                // deletion candidate merely because it uses the same original.
                const matchingMarkers = history.pendingDeletions.filter((marker) =>
                    filterRetainedGenerationAssets([asset], marker.storageKey ? [marker.storageKey] : [], marker.text ? [{ contentIdentity: marker.contentIdentity, text: marker.text }] : []).length === 0,
                );
                const createdAt = Date.parse(asset.createdAt);
                return Number.isFinite(createdAt) && matchingMarkers.length > 0 && matchingMarkers.every((marker) => createdAt < Date.parse(marker.requestedAt));
            });
            const remaining = (await readAssetCanonicalState()).assets;
            return {
                storageKeys: keys.filter((key) => filterRetainedGenerationAssets(remaining, [key], []).length === remaining.length),
                textContentIdentities: targets.filter((target) => filterRetainedGenerationAssets(remaining, [], [target]).length === remaining.length).map((target) => target.contentIdentity),
            };
        },
        deleteBlobs: deleteHistoryBlobs,
    };
}

async function deleteHistoryBlobs(storageKeys: string[]) {
    // Reference scans cannot see another tab's in-memory undo stack. Keep the
    // deletion marker pending until editors release their originals; then scan
    // canonical projects/assets/history again inside the exclusive boundary.
    return typeof navigator === "undefined" ? deleteUnusedHistoryBlobs(storageKeys)
        : originalCleanup.deleteUnused(() => deleteUnusedHistoryBlobs(storageKeys));
}

async function deleteUnusedHistoryBlobs(storageKeys: string[]) {
    const unreferencedKeys = async (keys: string[]) => {
        if (!keys.length) return [];
        assertLocalDataReadable();
        const references = await readCurrentCanvasHistoryReferences();
        const [{ assets }, history] = await Promise.all([readAssetCanonicalState(), readGenerationHistoryIndex()]);
        collectCanvasReferenceKeys([], [...assets, ...history.records]).forEach((key) => references.add(key));
        return keys.filter((key) => !references.has(key));
    };
    const imageKeys = await unreferencedKeys(storageKeys.filter((key) => key.startsWith("image:")));
    if (imageKeys.length) await deleteStoredImages(imageKeys);
    // Image deletion can yield long enough for a new video/audio reference to land.
    const mediaKeys = await unreferencedKeys(storageKeys.filter((key) => !key.startsWith("image:")));
    if (mediaKeys.length) await deleteStoredMedia(mediaKeys);
    return [...imageKeys, ...mediaKeys];
}

async function readStoreValues(store: LocalForage) {
    const values: unknown[] = [];
    await store.iterate((value) => {
        values.push(value);
    });
    return values;
}

const initialize = createGenerationHistoryInitializer({
    getHydration: currentLocalReadStatus,
    hydrateHistory: hydrateGenerationHistory,
    readMigrationMarker: () => migrationStore.getItem(MIGRATION_KEY),
    writeMigrationMarker: () => migrationStore.setItem(MIGRATION_KEY, { completedAt: new Date().toISOString() }),
    readLegacyInputs: async () =>
        collectLegacyHistoryInputs({
            imageLogs: await readStoreValues(imageLogStore),
            videoLogs: await readStoreValues(videoLogStore),
            projects: await readCurrentCanvasHistoryProjects(),
            assets: (await readAssetCanonicalState()).assets,
            now: Date.now(),
        }),
    adoptBatch: adoptExistingOutputs,
    sync: async () => {
        await syncCanvasReferenceState(await readCurrentCanvasHistoryProjects(), allLocalLiveCanvasNodes());
    },
    scheduleCleanup: scheduleGenerationRetention,
});

export function initializeGenerationHistory(canvasHydrated = useCanvasStore.getState().hydrated, assetsHydrated = useAssetStore.getState().hydrated) {
    return initialize({ canvasHydrated, assetsHydrated });
}

export function canonicalGenerationRecords() {
    return listGenerationRecords();
}

export function readCanonicalGenerationHistoryIndex() {
    return readGenerationHistoryIndex();
}

function currentLiveCanvasNodes() {
    return Array.from(liveCanvasNodes.values()).flatMap((nodes) => nodes.currentNodes);
}

function recoveryLiveCanvasNodes() {
    return Array.from(liveCanvasNodes.values()).flatMap((nodes) => nodes.recoveryNodes);
}

function allLocalLiveCanvasNodes() {
    return [...currentLiveCanvasNodes(), ...recoveryLiveCanvasNodes()];
}
