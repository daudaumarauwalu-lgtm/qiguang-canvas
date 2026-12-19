import { canvasDatabaseName } from "#canvas-database-scope";
import localforage from "localforage";
import { nanoid } from "nanoid";

import { createAtomicLocalStore, type AtomicLocalUpdateOptions } from "@/lib/atomic-local-store";
import { publishLocalDataInvalidation, subscribeLocalDataInvalidation } from "@/lib/local-data-invalidation";
import { collectCanvasReferenceKeys, planGenerationRetention, planManualGenerationDeletion, syncGenerationReferenceState } from "@/services/generation-retention";
import { mirrorDesktopStateJson } from "@/services/desktop-state-mirror";
import type { GenerationDeletionMarker, GenerationDeletionRuntime, GenerationHistoryIndex, GenerationHistoryInput, GenerationHistoryRecord, GenerationRetentionPlan, GenerationRetentionRuntime } from "@/types/generation-history";

const HISTORY_KEY = "index";
let publishingHistoryInvalidation = false;
const defaultHistoryStorage = localforage.createInstance({ name: canvasDatabaseName(), storeName: "generation_history" });
const defaultAtomicHistoryStorage = createAtomicLocalStore({
    name: () => String(defaultHistoryStorage.config("name") || "infinite-canvas"),
    storeName: () => String(defaultHistoryStorage.config("storeName") || "generation_history"),
    initialize: () => defaultHistoryStorage.ready(),
});

type HistoryStorage = {
    getItem<T>(key: string): Promise<T | null>;
    updateItem<T>(key: string, update: (current: T | null) => T, policy?: AtomicLocalUpdateOptions): Promise<T>;
};

type HistoryServiceOptions = {
    storage?: HistoryStorage;
    createId?: () => string;
    now?: () => number;
};

const EMPTY_INDEX: GenerationHistoryIndex = { version: 1, records: [], pendingDeletions: [] };

export function createGenerationHistoryService(options: HistoryServiceOptions = {}) {
    const storage = options.storage || defaultAtomicHistoryStorage;
    const createId = options.createId || nanoid;
    const currentTime = options.now || Date.now;
    let index: GenerationHistoryIndex = cloneIndex(EMPTY_INDEX);
    let hydrated = false;
    let historyIndexWasRepaired = false;
    let operation = Promise.resolve();
    const listeners = new Set<(records: GenerationHistoryRecord[]) => void>();

    const notifyListener = (listener: (records: GenerationHistoryRecord[]) => void, records: GenerationHistoryRecord[]) => {
        try {
            listener(records);
        } catch (error) {
            console.error("Generation History subscriber failed", error);
        }
    };

    const serial = <T>(work: () => Promise<T>) => {
        const result = operation.then(work, work);
        operation = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    };

    const publish = () => {
        const records = visibleRecords(index.records);
        listeners.forEach((listener) => notifyListener(listener, records));
    };

    const useCommittedIndex = (next: GenerationHistoryIndex, forcePublish = false) => {
        const changed = !sameIndexData(index, next);
        index = cloneIndex(next);
        const wasHydrated = hydrated;
        hydrated = true;
        if (forcePublish || changed || !wasHydrated) publish();
    };

    const commitIndex = async <T>(update: (current: GenerationHistoryIndex) => { next: GenerationHistoryIndex; result: T }) => {
        let result!: T;
        let repaired = false;
        let changed = false;
        const committed = await storage.updateItem<unknown>(HISTORY_KEY, (stored) => {
            const current = normalizeStoredIndex(stored, createId, currentTime());
            repaired = stored !== null && !sameStoredValue(stored, current);
            const outcome = update(current);
            result = outcome.result;
            changed = repaired || !sameIndexData(current, outcome.next);
            return cloneIndex(outcome.next);
        }, { shouldWrite: () => changed });
        if (repaired) historyIndexWasRepaired = true;
        const next = normalizeStoredIndex(committed, createId, currentTime());
        useCommittedIndex(next);
        if (changed) {
            void mirrorDesktopStateJson("generation-history", next);
            publishingHistoryInvalidation = true;
            try {
                publishLocalDataInvalidation({ domain: "generation-history" });
            } finally {
                publishingHistoryInvalidation = false;
            }
        }
        return result;
    };

    const readLatest = async (forcePublish = false) => {
        const stored = await storage.getItem<unknown>(HISTORY_KEY);
        const normalized = normalizeStoredIndex(stored, createId, currentTime());
        if (stored !== null && !sameStoredValue(stored, normalized)) {
            historyIndexWasRepaired = true;
            await commitIndex((current) => ({ next: current, result: undefined }));
            return cloneIndex(index);
        }
        useCommittedIndex(normalized, forcePublish);
        return cloneIndex(normalized);
    };

    const ensureHydrated = async () => {
        if (!hydrated) await readLatest(true);
    };

    const runDeletionEffects = async (plan: GenerationRetentionPlan, runtime: GenerationDeletionRuntime) => {
        const assetResult = plan.deleteAssetStorageKeys.length || plan.deleteTextAssetTargets.length ? await runtime.deleteAssets(plan.deleteAssetStorageKeys, plan.deleteTextAssetTargets) : { storageKeys: [], textContentIdentities: [] };
        const requestedAssetKeys = new Set(plan.deleteAssetStorageKeys);
        const requestedTextIdentities = new Set(plan.deleteTextAssetTargets.map((target) => target.contentIdentity));
        if (!validAssetDeletionResult(assetResult, requestedAssetKeys, requestedTextIdentities)) throw new Error("生成历史清理未返回准确的素材删除结果");
        const blobResult = plan.deleteBlobStorageKeys.length ? await runtime.deleteBlobs(plan.deleteBlobStorageKeys) : [];
        if (!validDeletionKeys(blobResult, new Set(plan.deleteBlobStorageKeys))) throw new Error("生成历史清理未返回准确的文件删除结果");
        return {
            assetStorageKeys: new Set(assetResult.storageKeys),
            textContentIdentities: new Set(assetResult.textContentIdentities),
            blobStorageKeys: new Set(blobResult),
        };
    };

    const confirmedDeletionPlan = (plan: GenerationRetentionPlan, candidates: GenerationHistoryIndex, effects: Awaited<ReturnType<typeof runDeletionEffects>>): GenerationRetentionPlan => {
        const assetRequests = new Set(plan.deleteAssetStorageKeys);
        const textRequests = new Set(plan.deleteTextAssetTargets.map((target) => target.contentIdentity));
        const blobRequests = new Set(plan.deleteBlobStorageKeys);
        const markers = new Map(candidates.pendingDeletions.map((marker) => [marker.recordId, marker]));
        const confirmed = (recordId: string) => {
            const marker = markers.get(recordId);
            if (!marker) return false;
            if (marker.storageKey && assetRequests.has(marker.storageKey) && !effects.assetStorageKeys.has(marker.storageKey)) return false;
            if (marker.storageKey && blobRequests.has(marker.storageKey) && !effects.blobStorageKeys.has(marker.storageKey)) return false;
            if (textRequests.has(marker.contentIdentity) && !effects.textContentIdentities.has(marker.contentIdentity)) return false;
            return true;
        };
        return { ...plan, deletePendingDeletionIds: plan.deletePendingDeletionIds.filter(confirmed) };
    };

    const finalizeSuccessfulDeletion = async (plan: GenerationRetentionPlan, candidates: GenerationHistoryIndex) => {
        if (!plan.deleteRecordIds.length && !plan.deletePendingDeletionIds.length) return;
        const recordCandidates = new Map(candidates.records.filter((record) => plan.deleteRecordIds.includes(record.id)).map((record) => [record.id, record]));
        const markerCandidates = new Map(candidates.pendingDeletions.filter((marker) => plan.deletePendingDeletionIds.includes(marker.recordId)).map((marker) => [marker.recordId, marker]));
        await commitIndex((current) => ({
            next: {
                version: 1,
                records: current.records.filter((record) => !sameStoredValue(recordCandidates.get(record.id), record)),
                pendingDeletions: current.pendingDeletions.map((marker) => (sameStoredValue(markerCandidates.get(marker.recordId), marker) ? completedDeletionMarker(marker, currentTime()) : marker)),
            },
            result: undefined,
        }));
    };

    const stageAutomaticDeletion = async (plan: GenerationRetentionPlan, candidates: GenerationHistoryIndex, now: number) => {
        if (!plan.deleteRecordIds.length) return candidates;
        const plannedIds = new Set(plan.deleteRecordIds);
        const candidateRecords = new Map(candidates.records.filter((record) => plannedIds.has(record.id)).map((record) => [record.id, record]));
        return commitIndex((current) => {
            const stagedRecords: GenerationHistoryRecord[] = [];
            const markers: GenerationDeletionMarker[] = [];
            for (const record of current.records) {
                const candidate = candidateRecords.get(record.id);
                if (!candidate || !sameStoredValue(candidate, record)) {
                    stagedRecords.push(record);
                    continue;
                }
                markers.push(...planManualGenerationDeletion(record, new Set([record.contentIdentity]), now).addPendingDeletions);
            }
            const next = { version: 1 as const, records: stagedRecords, pendingDeletions: mergeMarkers(current.pendingDeletions, markers) };
            return { next, result: cloneIndex(next) };
        });
    };

    const adoptExistingOutputs = (inputs: GenerationHistoryInput[]) => {
        const candidateIds = inputs.map(() => clean(createId()) || "history");
        return serial(async () => {
            await ensureHydrated();
            if (!inputs.length) return [];
            const now = currentTime();
            return commitIndex((current) => {
                const recordsById = new Map<string, GenerationHistoryRecord>();
                const recordsByContentIdentity = new Map<string, GenerationHistoryRecord>();
                const recordsByResultIdentity = new Map<string, GenerationHistoryRecord>();
                const recordsByMigrationIdentity = new Map<string, GenerationHistoryRecord>();
                const originalRecordIds: string[] = [];
                for (const record of current.records) {
                    recordsById.set(record.id, record);
                    recordsByContentIdentity.set(record.contentIdentity, record);
                    if (record.resultIdentity) recordsByResultIdentity.set(record.resultIdentity, record);
                    if (record.migrationIdentity) recordsByMigrationIdentity.set(record.migrationIdentity, record);
                    originalRecordIds.push(record.id);
                }
                const tombstonedRecordIds = new Set<string>();
                const tombstonedContentIdentities = new Set<string>();
                const tombstonedResultIdentities = new Set<string>();
                const tombstonedMigrationIdentities = new Set<string>();
                for (const marker of current.pendingDeletions) {
                    tombstonedRecordIds.add(marker.recordId);
                    tombstonedContentIdentities.add(marker.contentIdentity);
                    if (marker.resultIdentity) tombstonedResultIdentities.add(marker.resultIdentity);
                    if (marker.migrationIdentity) tombstonedMigrationIdentities.add(marker.migrationIdentity);
                }
                const usedIds = new Set([...recordsById.keys(), ...tombstonedRecordIds]);
                const newRecordIds: string[] = [];
                const resultIds: Array<string | null> = [];
                let changed = false;

                for (const [inputIndex, input] of inputs.entries()) {
                    const requestedRecordId = clean(input.id);
                    const normalized = normalizeSuccessfulOutput(input, () => requestedRecordId || uniqueRecordId(() => candidateIds[inputIndex], usedIds), now);
                    if (
                        tombstonedContentIdentities.has(normalized.contentIdentity) ||
                        (requestedRecordId && tombstonedRecordIds.has(requestedRecordId)) ||
                        (normalized.resultIdentity && tombstonedResultIdentities.has(normalized.resultIdentity)) ||
                        (normalized.migrationIdentity && tombstonedMigrationIdentities.has(normalized.migrationIdentity))
                    ) {
                        resultIds.push(null);
                        continue;
                    }

                    const byRequestedId = requestedRecordId ? recordsById.get(requestedRecordId) : undefined;
                    const incomingCanvasNodeId = normalized.canvasNodeIds?.[0];
                    // A cloud document with no receipt is already a durable visible snapshot.
                    // Do not invent a local generation identity merely because the page reopened;
                    // real generations attach their receipt before the cloud media key is saved.
                    if (!requestedRecordId && normalized.storageKey?.startsWith(`${normalized.kind}:cloud-media:`)) {
                        resultIds.push(null);
                        continue;
                    }
                    if (byRequestedId && !sameAdoptedOutput(byRequestedId, normalized)) {
                        // Older copies reused the source receipt. Detach only when another node is
                        // presenting different bytes under that receipt; the source owner's own
                        // mismatch remains a real integrity conflict.
                        if (!mayAdoptRecordForCanvasNode(byRequestedId, incomingCanvasNodeId)) {
                            resultIds.push(null);
                            continue;
                        }
                        throw historyIdentityConflict(byRequestedId, normalized);
                    }
                    const existing =
                        (normalized.resultIdentity ? recordsByResultIdentity.get(normalized.resultIdentity) : undefined) ||
                        recordsByContentIdentity.get(normalized.contentIdentity) ||
                        (normalized.migrationIdentity ? recordsByMigrationIdentity.get(normalized.migrationIdentity) : undefined) ||
                        (byRequestedId && sameAdoptedOutput(byRequestedId, normalized) ? byRequestedId : undefined);

                    if (existing) {
                        const mergedNodeIds = canvasNodeIds(existing.canvasNodeIds, ...(normalized.canvasNodeIds || []));
                        const record = sameStringValues(mergedNodeIds, existing.canvasNodeIds) ? existing : { ...existing, canvasNodeIds: mergedNodeIds };
                        if (record !== existing) {
                            changed = true;
                            recordsById.set(record.id, record);
                            recordsByContentIdentity.set(record.contentIdentity, record);
                            if (record.resultIdentity) recordsByResultIdentity.set(record.resultIdentity, record);
                            if (record.migrationIdentity) recordsByMigrationIdentity.set(record.migrationIdentity, record);
                        }
                        resultIds.push(record.id);
                        continue;
                    }

                    changed = true;
                    usedIds.add(normalized.id);
                    recordsById.set(normalized.id, normalized);
                    recordsByContentIdentity.set(normalized.contentIdentity, normalized);
                    if (normalized.resultIdentity) recordsByResultIdentity.set(normalized.resultIdentity, normalized);
                    if (normalized.migrationIdentity) recordsByMigrationIdentity.set(normalized.migrationIdentity, normalized);
                    newRecordIds.push(normalized.id);
                    resultIds.push(normalized.id);
                }

                const records = changed
                    ? [...newRecordIds]
                          .reverse()
                          .concat(originalRecordIds)
                          .map((id) => recordsById.get(id)!)
                    : current.records;
                return {
                    next: { ...current, records },
                    result: resultIds.map((id) => (id ? { ...recordsById.get(id)! } : null)),
                };
            });
        });
    };

    return {
        hydrate: () =>
            serial(async () => {
                await ensureHydrated();
                return visibleRecords(index.records);
            }),
        subscribe(listener: (records: GenerationHistoryRecord[]) => void) {
            listeners.add(listener);
            if (hydrated) notifyListener(listener, visibleRecords(index.records));
            return () => {
                listeners.delete(listener);
            };
        },
        getSnapshot() {
            return cloneIndex(index);
        },
        listGenerationRecords: () =>
            serial(async () => {
                await ensureHydrated();
                return visibleRecords(index.records);
            }),
        refresh: () => serial(async () => visibleRecords((await readLatest(true)).records)),
        // Retention effects call this while the owner operation is awaiting them.
        // Keep the authoritative read outside the page-local queue to avoid reentrant deadlocks.
        readGenerationHistoryIndex: async () => {
            const stored = await storage.getItem<unknown>(HISTORY_KEY);
            const persisted = normalizeStoredIndex(stored, createId, currentTime());
            if (historyIndexWasRepaired || (stored !== null && !sameStoredValue(stored, persisted))) {
                throw new Error("生成历史索引无法完整确认，已暂停素材回收");
            }
            return cloneIndex(persisted);
        },
        recordSuccessfulOutput: (input: GenerationHistoryInput) => {
            const candidateId = clean(createId()) || "history";
            return serial(async () => {
                await ensureHydrated();
                const now = currentTime();
                return commitIndex((current) => {
                    const usedIds = new Set([...current.records.map((record) => record.id), ...current.pendingDeletions.map((marker) => marker.recordId)]);
                    const requestedRecordId = clean(input.id);
                    const normalized = normalizeSuccessfulOutput(input, () => requestedRecordId || uniqueRecordId(() => candidateId, usedIds), now);
                    const tombstoned = current.pendingDeletions.some(
                        (marker) =>
                            marker.contentIdentity === normalized.contentIdentity ||
                            (requestedRecordId && marker.recordId === requestedRecordId) ||
                            (normalized.resultIdentity && marker.resultIdentity === normalized.resultIdentity) ||
                            (normalized.migrationIdentity && marker.migrationIdentity === normalized.migrationIdentity),
                    );
                    if (tombstoned) throw new Error("这条生成记录已删除，迟到结果不会重新加入历史");
                    const byRequestedId = requestedRecordId ? current.records.find((record) => record.id === requestedRecordId) : undefined;
                    if (byRequestedId && !sameAdoptedOutput(byRequestedId, normalized)) throw historyIdentityConflict(byRequestedId, normalized);
                    const existing = current.records.find(
                        (record) =>
                            (normalized.resultIdentity && record.resultIdentity === normalized.resultIdentity) ||
                            (normalized.storageKey && record.storageKey === normalized.storageKey) ||
                            (normalized.migrationIdentity && record.migrationIdentity === normalized.migrationIdentity) ||
                            (byRequestedId?.id === record.id),
                    );
                    const record = existing ? mergeRecord(existing, normalized, now) : normalized;
                    const records = existing ? current.records.map((item) => (item.id === existing.id ? record : item)) : [record, ...current.records];
                    return { next: { ...current, records }, result: { ...record } };
                });
            });
        },
        isMediaIdentityConfirmed: (expected: GenerationHistoryRecord, storageKey: string) => serial(async () => {
            const current = normalizeStoredIndex(await storage.getItem<unknown>(HISTORY_KEY), createId, currentTime());
            const record = current.records.find(item => item.id === expected.id);
            return Boolean(record && record.kind === expected.kind && record.contentIdentity === expected.contentIdentity
                && record.resultIdentity === expected.resultIdentity && record.migrationIdentity === expected.migrationIdentity
                && record.verifiedMediaKeys?.includes(storageKey));
        }),
        // No network work inside the transaction. Commit only against the exact
        // record that was verified, and never recreate a removed record.
        confirmMediaIdentity: (expected: GenerationHistoryRecord, storageKey: string, isCurrent: () => boolean) => serial(async () => {
            if (!isCurrent() || !storageKey.startsWith(`${expected.kind}:cloud-media:`)) return false;
            return commitIndex(current => {
                const record = current.records.find(item => item.id === expected.id);
                if (!isCurrent() || !record || record.kind !== expected.kind || record.contentIdentity !== expected.contentIdentity
                    || record.resultIdentity !== expected.resultIdentity || record.migrationIdentity !== expected.migrationIdentity
                    || current.pendingDeletions.some(marker => marker.recordId === expected.id)) return { next: current, result: false };
                if (record.verifiedMediaKeys?.includes(storageKey)) return { next: current, result: true };
                const confirmed = { ...record, verifiedMediaKeys: [...(record.verifiedMediaKeys || []), storageKey], updatedAt: new Date(currentTime()).toISOString() };
                return { next: { ...current, records: current.records.map(item => item.id === record.id ? confirmed : item) }, result: true };
            });
        }),
        adoptExistingOutputs,
        adoptExistingOutput: async (input: GenerationHistoryInput) => (await adoptExistingOutputs([input]))[0],
        syncCanvasReferenceState: (projects: unknown[], liveNodes: unknown[], now = currentTime()) =>
            serial(async () => {
                await ensureHydrated();
                const references = collectCanvasReferenceKeys(projects, liveNodes);
                return commitIndex((current) => {
                    const records = syncGenerationReferenceState(current.records, references, now);
                    return { next: sameRecords(records, current.records) ? current : { ...current, records }, result: visibleRecords(records) };
                });
            }),
        deleteGenerationRecord: (id: string, runtime: GenerationDeletionRuntime) =>
            serial(async () => {
                await ensureHydrated();
                let record: GenerationHistoryRecord | undefined;
                const hidden = await commitIndex((current) => {
                    record = current.records.find((item) => item.id === id);
                    if (!record) return { next: current, result: false };
                    const hidePlan = planManualGenerationDeletion(record, new Set([record.contentIdentity]), runtime.now ?? currentTime());
                    const removing = new Set(hidePlan.deleteRecordIds);
                    return {
                        next: { version: 1, records: current.records.filter((item) => !removing.has(item.id)), pendingDeletions: mergeMarkers(current.pendingDeletions, hidePlan.addPendingDeletions) },
                        result: true,
                    };
                });
                if (!hidden || !record) return false;
                const now = runtime.now ?? currentTime();

                const firstReferences = await runtime.readCanvasReferences();
                const firstIndex = await readLatest();
                const firstPlan = pendingManualDeletionPlan(firstIndex, record, firstReferences, now);
                if (!firstPlan.deletePendingDeletionIds.length) return true;

                const latestReferences = await runtime.readCanvasReferences();
                const latestIndex = await readLatest();
                const plan = pendingManualDeletionPlan(latestIndex, record, latestReferences, now);
                if (!plan.deletePendingDeletionIds.length) return true;
                const effects = await runDeletionEffects(plan, runtime);
                await finalizeSuccessfulDeletion(confirmedDeletionPlan(plan, latestIndex, effects), latestIndex);
                return true;
            }),
        removeGenerationRecords: (ids: readonly string[]) =>
            serial(async () => {
                await ensureHydrated();
                const requested = new Set(ids);
                return commitIndex((current) => {
                    const records = current.records.filter((record) => requested.has(record.id));
                    const markers = records.flatMap((record) => planManualGenerationDeletion(record, new Set([record.contentIdentity]), currentTime()).addPendingDeletions);
                    return {
                        next: records.length ? { ...current, records: current.records.filter((record) => !requested.has(record.id)), pendingDeletions: mergeMarkers(current.pendingDeletions, markers) } : current,
                        result: records.map((record) => record.id),
                    };
                });
            }),
        cleanupGenerationRetention: (runtime: GenerationRetentionRuntime) =>
            serial(async () => {
                await ensureHydrated();
                const now = runtime.now ?? currentTime();
                const initialReferences = collectCanvasReferenceKeys(runtime.projects, runtime.liveNodes);
                const initialIndex = await commitIndex((current) => {
                    const records = syncGenerationReferenceState(current.records, initialReferences, now);
                    const next = sameRecords(records, current.records) ? current : { ...current, records };
                    return { next, result: cloneIndex(next) };
                });
                const initialPlan = planGenerationRetention([...initialIndex.records, ...initialIndex.pendingDeletions], initialReferences, now);
                if (!hasDeletion(initialPlan)) return initialPlan;

                const latestReferences = await runtime.readCanvasReferences();
                const latestIndex = await commitIndex((current) => {
                    const records = syncGenerationReferenceState(current.records, latestReferences, now);
                    const next = sameRecords(records, current.records) ? current : { ...current, records };
                    return { next, result: cloneIndex(next) };
                });
                const plan = planGenerationRetention([...latestIndex.records, ...latestIndex.pendingDeletions], latestReferences, now);
                if (!hasDeletion(plan)) return plan;

                const stagedIndex = await stageAutomaticDeletion(plan, latestIndex, now);
                const stagedPlan = planGenerationRetention([...stagedIndex.records, ...stagedIndex.pendingDeletions], latestReferences, now);
                if (!hasDeletion(stagedPlan)) return stagedPlan;
                const effects = await runDeletionEffects(stagedPlan, runtime);
                await finalizeSuccessfulDeletion(confirmedDeletionPlan(stagedPlan, stagedIndex, effects), stagedIndex);
                return stagedPlan;
            }),
        hasActiveConsumers: () => hydrated && listeners.size > 0,
    };
}

export const generationHistoryService = createGenerationHistoryService();
export const hydrateGenerationHistory = () => generationHistoryService.hydrate();
export const refreshGenerationHistory = () => generationHistoryService.refresh();
export const subscribeGenerationHistory = (listener: (records: GenerationHistoryRecord[]) => void) => generationHistoryService.subscribe(listener);
export const recordSuccessfulOutput = (input: GenerationHistoryInput) => generationHistoryService.recordSuccessfulOutput(input);
export const adoptExistingOutputs = (inputs: GenerationHistoryInput[]) => generationHistoryService.adoptExistingOutputs(inputs);
export const adoptExistingCanvasOutput = (input: GenerationHistoryInput) => generationHistoryService.adoptExistingOutput(input);
export const listGenerationRecords = () => generationHistoryService.listGenerationRecords();
// Undo is synchronous. It may use the already-hydrated terminal facts, but must
// never wait for an IndexedDB read that could arrive after a newer user edit.
export const getLoadedGenerationRecords = () => visibleRecords(generationHistoryService.getSnapshot().records);
export const readGenerationHistoryIndex = () => generationHistoryService.readGenerationHistoryIndex();
export const deleteGenerationRecord = (id: string, runtime: GenerationDeletionRuntime) => generationHistoryService.deleteGenerationRecord(id, runtime);
export const removeGenerationRecords = (ids: readonly string[]) => generationHistoryService.removeGenerationRecords(ids);
export const syncCanvasReferenceState = (projects: unknown[], liveNodes: unknown[], now?: number) => generationHistoryService.syncCanvasReferenceState(projects, liveNodes, now);
export const cleanupGenerationRetention = (runtime: GenerationRetentionRuntime) => generationHistoryService.cleanupGenerationRetention(runtime);

let refreshScheduled = false;
function scheduleGenerationHistoryRefresh() {
    if (refreshScheduled || !generationHistoryService.hasActiveConsumers()) return;
    refreshScheduled = true;
    queueMicrotask(() => {
        refreshScheduled = false;
        if (!generationHistoryService.hasActiveConsumers()) return;
        void generationHistoryService.refresh().catch((error) => console.error("Generation History refresh failed", error));
    });
}

subscribeLocalDataInvalidation((event) => {
    if (event.domain === "generation-history" && !publishingHistoryInvalidation) scheduleGenerationHistoryRefresh();
});
if (typeof window !== "undefined") window.addEventListener("focus", scheduleGenerationHistoryRefresh);

function normalizeSuccessfulOutput(input: GenerationHistoryInput, createId: () => string, now: number): GenerationHistoryRecord {
    const storageKey = validStorageKey(input.storageKey);
    const fallbackUrl = persistentUrl(input.fallbackUrl);
    const text = clean(input.text);
    if (input.status !== "success" || !validKind(input.kind) || !validOrigin(input.origin) || (input.kind === "text" ? !text : !storageKey && !fallbackUrl)) {
        throw Object.assign(new Error("只有成功且包含实际内容的结果才能写入生成记录"), { code: "HISTORY_OUTPUT_INVALID" });
    }
    const id = createId();
    const createdAt = validDate(input.createdAt) || new Date(now).toISOString();
    const detachedAt = input.detachedAt === null ? null : validDate(input.detachedAt) || null;
    const contentIdentity = storageKey || fallbackUrl || `text:${id}`;
    return compactRecord({
        id,
        canvasNodeIds: canvasNodeIds(input.canvasNodeIds, input.canvasNodeId),
        resultIdentity: clean(input.resultIdentity) || undefined,
        migrationIdentity: clean(input.migrationIdentity) || undefined,
        kind: input.kind,
        origin: input.origin,
        source: clean(input.source) || "unknown",
        title: clean(input.title) || clean(input.prompt) || text || input.kind,
        prompt: clean(input.prompt),
        model: clean(input.model),
        createdAt,
        updatedAt: new Date(now).toISOString(),
        detachedAt,
        contentIdentity,
        storageKey,
        fallbackUrl,
        width: positiveNumber(input.width),
        height: positiveNumber(input.height),
        bytes: nonNegativeNumber(input.bytes),
        mimeType: clean(input.mimeType),
        durationMs: nonNegativeNumber(input.durationMs),
        text,
    });
}

function mergeRecord(existing: GenerationHistoryRecord, incoming: GenerationHistoryRecord, now: number): GenerationHistoryRecord {
    const earliestCreatedAt = Date.parse(existing.createdAt) <= Date.parse(incoming.createdAt) ? existing.createdAt : incoming.createdAt;
    return compactRecord({
        ...existing,
        canvasNodeIds: canvasNodeIds(existing.canvasNodeIds, ...(incoming.canvasNodeIds || [])),
        title: incoming.title || existing.title,
        prompt: incoming.prompt || existing.prompt,
        model: incoming.model || existing.model,
        source: incoming.source === "unknown" ? existing.source : incoming.source,
        resultIdentity: incoming.resultIdentity || existing.resultIdentity,
        migrationIdentity: incoming.migrationIdentity || existing.migrationIdentity,
        fallbackUrl: incoming.fallbackUrl || existing.fallbackUrl,
        width: incoming.width ?? existing.width,
        height: incoming.height ?? existing.height,
        bytes: incoming.bytes ?? existing.bytes,
        mimeType: incoming.mimeType || existing.mimeType,
        durationMs: incoming.durationMs ?? existing.durationMs,
        text: incoming.text || existing.text,
        createdAt: earliestCreatedAt,
        updatedAt: new Date(now).toISOString(),
    });
}

function normalizeStoredIndex(value: unknown, createId: () => string, now: number): GenerationHistoryIndex {
    if (value === null) return cloneIndex(EMPTY_INDEX);
    if (!value || typeof value !== "object") throw Object.assign(new Error("生成历史数据已损坏"), { code: "HISTORY_INDEX_INVALID" });
    if ((value as { version?: unknown }).version !== 1) throw Object.assign(new Error("生成历史数据版本不受支持"), { code: "HISTORY_VERSION_UNSUPPORTED" });
    const source = value as { records?: unknown; pendingDeletions?: unknown };
    if (!Array.isArray(source.records) || !Array.isArray(source.pendingDeletions)) throw Object.assign(new Error("生成历史数据已损坏"), { code: "HISTORY_INDEX_INVALID" });
    const rawRecords = source.records;
    const usedIds = new Set<string>();
    const byIdentity = new Map<string, GenerationHistoryRecord>();

    for (const raw of rawRecords) {
        const preferredId = raw && typeof raw === "object" ? clean((raw as { id?: unknown }).id) : "";
        const id = uniqueStoredId(preferredId, createId, usedIds);
        const record = normalizeStoredRecord(raw, id, now);
        if (!record) continue;
        usedIds.add(record.id);
        const existing = byIdentity.get(record.contentIdentity);
        byIdentity.set(record.contentIdentity, existing ? mergeStoredRecords(existing, record) : record);
    }

    const records = Array.from(byIdentity.values());
    const rawMarkers = source.pendingDeletions;
    const markersByKey = new Map<string, GenerationDeletionMarker>();
    for (const raw of rawMarkers) {
        const marker = normalizeStoredMarker(raw, createId, usedIds, now);
        if (!marker || markersByKey.has(marker.contentIdentity)) continue;
        usedIds.add(marker.recordId);
        markersByKey.set(marker.contentIdentity, marker);
    }
    const pendingDeletions = Array.from(markersByKey.values());
    const visibleRecords = records.filter(
        (record) =>
            !pendingDeletions.some(
                (marker) => marker.contentIdentity === record.contentIdentity || (record.resultIdentity && marker.resultIdentity === record.resultIdentity) || (record.migrationIdentity && marker.migrationIdentity === record.migrationIdentity),
            ),
    );
    return { version: 1, records: visibleRecords, pendingDeletions };
}

function normalizeStoredRecord(value: unknown, id: string, now: number) {
    if (!value || typeof value !== "object") return null;
    const raw = value as Record<string, unknown>;
    try {
        const record = normalizeSuccessfulOutput(
            {
                status: "success",
                canvasNodeIds: Array.isArray(raw.canvasNodeIds) ? raw.canvasNodeIds : undefined,
                resultIdentity: clean(raw.resultIdentity),
                migrationIdentity: clean(raw.migrationIdentity),
                kind: raw.kind as GenerationHistoryInput["kind"],
                origin: raw.origin as GenerationHistoryInput["origin"],
                source: clean(raw.source),
                title: clean(raw.title),
                prompt: clean(raw.prompt),
                model: clean(raw.model),
                createdAt: clean(raw.createdAt),
                detachedAt: raw.detachedAt === null ? null : clean(raw.detachedAt),
                storageKey: clean(raw.storageKey),
                fallbackUrl: clean(raw.fallbackUrl),
                width: raw.width as number | undefined,
                height: raw.height as number | undefined,
                bytes: raw.bytes as number | undefined,
                mimeType: clean(raw.mimeType),
                durationMs: raw.durationMs as number | undefined,
                text: clean(raw.text),
            },
            () => id,
            now,
        );
        const verifiedMediaKeys = Array.isArray(raw.verifiedMediaKeys) ? [...new Set(raw.verifiedMediaKeys.filter((key): key is string => typeof key === "string" && key.startsWith(`${record.kind}:cloud-media:`) && Boolean(validStorageKey(key))))] : [];
        return { ...record, ...(verifiedMediaKeys.length ? { verifiedMediaKeys } : {}), updatedAt: validDate(raw.updatedAt) || record.createdAt };
    } catch {
        return null;
    }
}

function normalizeStoredMarker(value: unknown, createId: () => string, usedIds: ReadonlySet<string>, now: number) {
    if (!value || typeof value !== "object") return null;
    const raw = value as Record<string, unknown>;
    const storageKey = validStorageKey(raw.storageKey);
    if (!validKind(raw.kind)) return null;
    const markerText = raw.kind === "text" ? clean(raw.text) : "";
    const completedAt = validDate(raw.completedAt);
    if (!storageKey && !markerText && !completedAt) return null;
    const recordId = uniqueStoredId(clean(raw.recordId), createId, usedIds);
    return {
        recordId,
        resultIdentity: clean(raw.resultIdentity) || undefined,
        kind: raw.kind,
        contentIdentity: storageKey || clean(raw.contentIdentity) || `text:${recordId}`,
        requestedAt: validDate(raw.requestedAt) || new Date(now).toISOString(),
        completedAt: completedAt || undefined,
        storageKey: storageKey || undefined,
        text: markerText || undefined,
        migrationIdentity: clean(raw.migrationIdentity) || undefined,
    } satisfies GenerationDeletionMarker;
}

function mergeStoredRecords(first: GenerationHistoryRecord, second: GenerationHistoryRecord) {
    const firstCreated = Date.parse(first.createdAt);
    const secondCreated = Date.parse(second.createdAt);
    const original = firstCreated <= secondCreated ? first : second;
    const recent = Date.parse(first.updatedAt) >= Date.parse(second.updatedAt) ? first : second;
    const older = recent === first ? second : first;
    return compactRecord({
        ...original,
        canvasNodeIds: canvasNodeIds(first.canvasNodeIds, ...(second.canvasNodeIds || [])),
        title: recent.title || older.title,
        prompt: recent.prompt || older.prompt,
        model: recent.model || older.model,
        source: recent.source === "unknown" ? older.source : recent.source,
        resultIdentity: recent.resultIdentity || older.resultIdentity,
        migrationIdentity: recent.migrationIdentity || older.migrationIdentity,
        fallbackUrl: recent.fallbackUrl || older.fallbackUrl,
        width: recent.width ?? older.width,
        height: recent.height ?? older.height,
        bytes: recent.bytes ?? older.bytes,
        mimeType: recent.mimeType || older.mimeType,
        durationMs: recent.durationMs ?? older.durationMs,
        text: recent.text || older.text,
        createdAt: original.createdAt,
        updatedAt: recent.updatedAt,
        detachedAt: conservativeDetachedAt(first.detachedAt, second.detachedAt),
    });
}

function conservativeDetachedAt(first: string | null, second: string | null) {
    if (first === null || second === null) return null;
    return Date.parse(first) >= Date.parse(second) ? first : second;
}

function compactRecord(record: GenerationHistoryRecord): GenerationHistoryRecord {
    return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined && value !== "")) as GenerationHistoryRecord;
}

function canvasNodeIds(existing: unknown[] | undefined, ...incoming: unknown[]) {
    const ids = [...new Set([...(existing || []), ...incoming].map(clean).filter(Boolean))];
    return ids.length ? ids : undefined;
}

function sameStringValues(left: string[] | undefined, right: string[] | undefined) {
    return (left?.length || 0) === (right?.length || 0) && (left || []).every((value, index) => value === right?.[index]);
}

function historyIdentityConflict(existing: GenerationHistoryRecord, incoming: GenerationHistoryRecord) {
    // Capture the conflicting pair in the transaction that rejected it, not a
    // later read which may already describe another result. Never include text,
    // prompts, credentials or external signed media URLs in this diagnostic.
    const mediaIdentity = (value: string) => /^(image|video|audio):/.test(value)
        ? value.split(/[?#]/, 1)[0].slice(0, 512)
        : "[media-address]";
    return Object.assign(new Error("历史记录编号已被其他结果占用"), {
        code: "HISTORY_IDENTITY_CONFLICT",
        diagnostic: {
            recordId: existing.id,
            existingKind: existing.kind,
            incomingKind: incoming.kind,
            existingIdentity: existing.kind === "text" ? "[text]" : mediaIdentity(existing.contentIdentity),
            incomingIdentity: incoming.kind === "text" ? "[text]" : mediaIdentity(incoming.contentIdentity),
            verifiedMediaKeys: (existing.verifiedMediaKeys || []).map(mediaIdentity),
            canvasNodeIds: incoming.canvasNodeIds,
        },
    });
}

function sameAdoptedOutput(existing: GenerationHistoryRecord, incoming: GenerationHistoryRecord) {
    if (existing.kind !== incoming.kind) return false;
    if (existing.resultIdentity && incoming.resultIdentity && existing.resultIdentity === incoming.resultIdentity) return true;
    if (existing.kind === "text") {
        return existing.text === incoming.text && (!existing.migrationIdentity || !incoming.migrationIdentity || existing.migrationIdentity === incoming.migrationIdentity);
    }
    return existing.contentIdentity === incoming.contentIdentity || Boolean(existing.verifiedMediaKeys?.includes(incoming.contentIdentity));
}

function mayAdoptRecordForCanvasNode(record: GenerationHistoryRecord, incomingCanvasNodeId?: string) {
    const originalCanvasNodeId = record.canvasNodeIds?.[0];
    return !originalCanvasNodeId || !incomingCanvasNodeId || originalCanvasNodeId === incomingCanvasNodeId;
}

function visibleRecords(records: GenerationHistoryRecord[]) {
    return records
        .slice()
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
        .map((record) => ({ ...record, ...(record.verifiedMediaKeys ? { verifiedMediaKeys: [...record.verifiedMediaKeys] } : {}) }));
}

function cloneIndex(index: GenerationHistoryIndex): GenerationHistoryIndex {
    return {
        version: 1,
        records: index.records.map((record) => ({ ...record, ...(record.verifiedMediaKeys ? { verifiedMediaKeys: [...record.verifiedMediaKeys] } : {}) })),
        pendingDeletions: index.pendingDeletions.map((marker) => ({ ...marker })),
    };
}

function sameIndexData(left: GenerationHistoryIndex, right: GenerationHistoryIndex) {
    return sameStoredValue(left, right);
}

function sameStoredValue(left: unknown, right: unknown) {
    return JSON.stringify(left) === JSON.stringify(right);
}

function mergeMarkers(existing: GenerationDeletionMarker[], incoming: GenerationDeletionMarker[]) {
    const byIdentity = new Map(existing.map((marker) => [marker.contentIdentity, marker]));
    incoming.forEach((marker) => {
        if (!byIdentity.get(marker.contentIdentity)?.completedAt) byIdentity.set(marker.contentIdentity, marker);
    });
    return Array.from(byIdentity.values());
}

function completedDeletionMarker(marker: GenerationDeletionMarker, now: number): GenerationDeletionMarker {
    return compactMarker({
        recordId: marker.recordId,
        resultIdentity: marker.resultIdentity,
        migrationIdentity: marker.migrationIdentity,
        kind: marker.kind,
        contentIdentity: marker.contentIdentity,
        requestedAt: marker.requestedAt,
        completedAt: new Date(now).toISOString(),
        storageKey: marker.storageKey,
    });
}

function compactMarker(marker: GenerationDeletionMarker) {
    return Object.fromEntries(Object.entries(marker).filter(([, value]) => value !== undefined && value !== "")) as GenerationDeletionMarker;
}

function sameRecords(left: GenerationHistoryRecord[], right: GenerationHistoryRecord[]) {
    return left.length === right.length && left.every((record, index) => record === right[index]);
}

function hasDeletion(plan: GenerationRetentionPlan) {
    return Boolean(plan.deleteRecordIds.length || plan.deletePendingDeletionIds.length);
}

function validAssetDeletionResult(value: unknown, requestedStorageKeys: ReadonlySet<string>, requestedTextIdentities: ReadonlySet<string>): value is { storageKeys: string[]; textContentIdentities: string[] } {
    if (!value || typeof value !== "object") return false;
    const result = value as { storageKeys?: unknown; textContentIdentities?: unknown };
    return validDeletionKeys(result.storageKeys, requestedStorageKeys) && validDeletionKeys(result.textContentIdentities, requestedTextIdentities);
}

function validDeletionKeys(value: unknown, requested: ReadonlySet<string>): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === "string" && requested.has(item));
}

function pendingManualDeletionPlan(index: GenerationHistoryIndex, record: GenerationHistoryRecord, canvasReferences: ReadonlySet<string>, now: number): GenerationRetentionPlan {
    const fullPlan = planGenerationRetention([...index.records, ...index.pendingDeletions], canvasReferences, now);
    if (!fullPlan.deletePendingDeletionIds.includes(record.id)) return { ...fullPlan, updateRecords: [], deleteRecordIds: [], deletePendingDeletionIds: [], deleteAssetStorageKeys: [], deleteTextAssetTargets: [], deleteBlobStorageKeys: [] };
    return {
        ...fullPlan,
        updateRecords: [],
        deleteRecordIds: [],
        deletePendingDeletionIds: [record.id],
        deleteAssetStorageKeys: fullPlan.deleteAssetStorageKeys.filter((key) => key === record.storageKey),
        deleteTextAssetTargets: fullPlan.deleteTextAssetTargets.filter((target) => target.contentIdentity === record.contentIdentity),
        deleteBlobStorageKeys: fullPlan.deleteBlobStorageKeys.filter((key) => key === record.storageKey),
    };
}

function persistentUrl(value: unknown) {
    const url = clean(value);
    return /^https?:\/\//i.test(url) ? url : "";
}

function validStorageKey(value: unknown) {
    const storageKey = clean(value);
    return /^(?:image|video|audio|file|video-reference|audio-reference):[^\s]+$/i.test(storageKey) ? storageKey : "";
}

function clean(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

function validDate(value: unknown) {
    const text = clean(value);
    return text && Number.isFinite(Date.parse(text)) ? new Date(Date.parse(text)).toISOString() : "";
}

function positiveNumber(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function nonNegativeNumber(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function validKind(value: unknown): value is GenerationHistoryRecord["kind"] {
    return value === "image" || value === "video" || value === "audio" || value === "text";
}

function validOrigin(value: unknown): value is GenerationHistoryRecord["origin"] {
    return value === "ai" || value === "upload";
}

function uniqueRecordId(createId: () => string, usedIds: ReadonlySet<string>) {
    const base = clean(createId()) || "history";
    if (!usedIds.has(base)) return base;
    let suffix = 2;
    while (usedIds.has(`${base}-${suffix}`)) suffix += 1;
    return `${base}-${suffix}`;
}

function uniqueStoredId(preferredId: string, createId: () => string, usedIds: ReadonlySet<string>) {
    return uniqueRecordId(() => preferredId || createId(), usedIds);
}
