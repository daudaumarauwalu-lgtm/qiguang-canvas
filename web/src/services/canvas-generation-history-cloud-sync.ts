import { timeCanvasSave } from "@/services/canvas-save-timing";
import { resolveCanvasCloudMedia } from "@/lib/canvas/canvas-cloud-media-resolver";
import { canvasNodeUsesGenerationHistoryRecord } from "@/lib/canvas/canvas-generation-history-association";
import { randomId } from "@/lib/utils";
import { associateCanvasLegacyTaskResults, getCanvasGenerationRecord, getCanvasGenerationResults, writeCanvasGenerationResults, type CanvasLegacyTaskResultAssociation, type CanvasLegacyTaskResultsAssociationResponse } from "@/services/api/canvas-generation-results";
import { getCanvasProjectMediaMetadata, uploadCanvasProjectMedia } from "@/services/api/canvas-project-media";
import { canvasCloudSyncIdentityKey, createCanvasCloudSyncLedgerRepository, type CanvasCloudSyncLedgerRepository } from "@/services/canvas-cloud-sync-ledger";
import { parseCanvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { reconcileCloudMediaBindings } from "@/services/canvas-project-cloud-sync-state";
import { collectCanvasReferenceKeys, GENERATION_RETENTION_MS, isGenerationEntryReferenced } from "@/services/generation-retention";
import type { CloudCanvasGenerationRecord, CloudCanvasGenerationRecordWrite } from "@/lib/canvas/canvas-cloud-continuity";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasCloudMedia, CanvasCloudMediaKind, CanvasCloudLocalSnapshot } from "@/types/canvas-cloud";
import type { CanvasCloudMediaLedgerBinding, CanvasCloudMediaTransfer, CanvasCloudSyncLedger } from "@/types/canvas-cloud-sync";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import { canvasHistoryFailureCode as errorCode } from "@/services/canvas-history-recovery-budget";

const MAX_RECORDS_PER_WRITE = 50;
const MAX_WRITE_BODY_BYTES = 512 * 1024;

type CloudGenerationHistoryWrite = CloudCanvasGenerationRecordWrite & { detachedAt?: string };
type CloudSyncLockManager = { request<T>(name: string, callback: () => Promise<T>): Promise<T> };

export type CanvasGenerationHistoryCloudSyncInput = {
    accountId: string;
    localProjectId: string;
    cloudProjectId: string;
    nodes: readonly CanvasNodeData[];
    records: readonly GenerationHistoryRecord[];
    signal?: AbortSignal;
    isIdentityCurrent?: () => boolean;
    verifyOnly?: boolean;
};

export type CanvasGenerationHistoryCloudSyncFailure = { recordId: string; code: string; stage?: "registration" | "media"; checkedAt?: number };

export type CanvasGenerationHistoryCloudSyncResult = {
    status: "synced" | "partial" | "stopped";
    retryable: boolean;
    attempted: number;
    registered: number;
    skippedLight: number;
    failed: CanvasGenerationHistoryCloudSyncFailure[];
};

export type CanvasGenerationHistoryCloudSyncDependencies = {
    invalidateReadCache?: () => void;
    ledger?: CanvasCloudSyncLedgerRepository;
    locks?: CloudSyncLockManager;
    now?: () => number;
    makeId?: () => string;
    resolveMedia?: typeof resolveCanvasCloudMedia;
    uploadMedia?: (projectId: string, blob: Blob, input: { accountId?: string; fingerprint?: string; uploadId: string; mediaKind: CanvasCloudMediaKind; contentType: string; signal?: AbortSignal }) => Promise<Pick<CanvasCloudMedia, "id" | "projectId" | "mediaKind">>;
    readResults?: typeof getCanvasGenerationResults;
    readRecord?: typeof getCanvasGenerationRecord;
    readMediaMetadata?: typeof getCanvasProjectMediaMetadata;
    writeResults?: (projectId: string, records: readonly CloudGenerationHistoryWrite[], signal?: AbortSignal) => Promise<CloudCanvasGenerationRecord[]>;
    associateLegacyTaskResults?: (projectId: string, legacyTaskResults: readonly CanvasLegacyTaskResultAssociation[], signal?: AbortSignal) => Promise<CanvasLegacyTaskResultsAssociationResponse>;
};

/** One history run owns these read receipts. A mutation invalidates them even
 * when its response fails, since the server may already have accepted it. */
export function createCanvasGenerationHistorySyncRunScope(readResults = getCanvasGenerationResults): CanvasGenerationHistoryCloudSyncDependencies {
    const pages = new Map<string, Awaited<ReturnType<typeof getCanvasGenerationResults>>>();
    let revision = 0;
    return {
        invalidateReadCache() { revision++; pages.clear(); },
        async readResults(projectId, input) {
            input.signal?.throwIfAborted();
            const key = JSON.stringify([projectId, input.nodeId, input.limit, input.cursor]);
            const cached = pages.get(key);
            if (cached) return cached;
            const started = revision;
            const page = await readResults(projectId, input);
            input.signal?.throwIfAborted();
            if (started === revision) pages.set(key, page);
            return page;
        },
    };
}

type PlannedRecord = { record: GenerationHistoryRecord; nodeId: string; detachedAt: string | null; canonicalLightAliasIds?: string[]; orderedCanonicalLightAliasId?: string; verifiedAliasMediaId?: string };
type LegacyLightPlan = PlannedRecord & CanvasLegacyTaskResultAssociation;
type LookupState = { kind: "existing" } | { kind: "verified-media"; mediaId: string } | { kind: "failed"; code: string };

export type CanvasGenerationHistorySyncIdentity = {
    accountId: string;
    authenticatedAccountId?: string;
    cloudOwnerId?: string;
    cloudProjectId: string;
    currentCloudProjectId?: string;
    confirmedRevision?: string;
    canEdit: boolean;
    aborted: boolean;
};

type WakeListenerTarget = {
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
};

export function canSyncCanvasGenerationHistory(identity: CanvasGenerationHistorySyncIdentity) {
    return (
        !identity.aborted && identity.canEdit && Boolean(identity.confirmedRevision) && identity.authenticatedAccountId === identity.accountId && identity.cloudOwnerId === identity.accountId && identity.currentCloudProjectId === identity.cloudProjectId
    );
}

export function startCanvasGenerationHistoryWakeListeners(wake: () => void, targets: { window?: WakeListenerTarget; document?: WakeListenerTarget & { visibilityState: string } } = {}) {
    const windowTarget = targets.window || (typeof window === "undefined" ? undefined : window);
    const documentTarget = targets.document || (typeof document === "undefined" ? undefined : document);
    const visible = () => {
        if (documentTarget?.visibilityState === "visible") wake();
    };
    windowTarget?.addEventListener("online", wake);
    documentTarget?.addEventListener("visibilitychange", visible);
    return () => {
        windowTarget?.removeEventListener("online", wake);
        documentTarget?.removeEventListener("visibilitychange", visible);
    };
}

export async function syncCanvasGenerationHistoryToCloud(input: CanvasGenerationHistoryCloudSyncInput, dependencies: CanvasGenerationHistoryCloudSyncDependencies = {}): Promise<CanvasGenerationHistoryCloudSyncResult> {
    const ledger = dependencies.ledger || createCanvasCloudSyncLedgerRepository();
    const locks = dependencies.locks ?? browserLocks();
    const resolveMedia = dependencies.resolveMedia || resolveCanvasCloudMedia;
    const uploadMedia = dependencies.uploadMedia || uploadCanvasProjectMedia;
    const readMediaMetadata = dependencies.readMediaMetadata || getCanvasProjectMediaMetadata;
    const readResults = dependencies.readResults || getCanvasGenerationResults;
    const withInvalidatedReads = async <T>(write: () => Promise<T>): Promise<T> => {
        dependencies.invalidateReadCache?.();
        try { return await write(); } finally { dependencies.invalidateReadCache?.(); }
    };
    const writeResults: typeof writeCanvasGenerationResults = (...args) => withInvalidatedReads(() => (dependencies.writeResults || writeCanvasGenerationResults)(...args));
    const associateLegacyTaskResults: typeof associateCanvasLegacyTaskResults = (...args) => withInvalidatedReads(() => (dependencies.associateLegacyTaskResults || associateCanvasLegacyTaskResults)(...args));
    const makeId = dependencies.makeId || randomId;
    const now = (dependencies.now || Date.now)();
    const stopped = () => input.signal?.aborted === true || input.isIdentityCurrent?.() === false;
    const plannedRecords = planRecords(input, now);
    const lightPlans = plannedRecords.flatMap(asLegacyLightPlan);
    const plans = plannedRecords.filter((plan) => !plan.record.id.startsWith("light:"));
    const skippedLight = input.records.filter((record) => record.id.startsWith("light:")).length - lightPlans.length;
    const failed: CanvasGenerationHistoryCloudSyncFailure[] = [];
    let attempted = 0;
    let registered = 0;
    let batch: CloudGenerationHistoryWrite[] = [];
    const mediaAvailability = new Map<string, Promise<boolean>>();
    const uploadReceipts = new Map<string, string>();

    const finish = (status?: "stopped"): CanvasGenerationHistoryCloudSyncResult => ({
        status: status || (failed.length ? "partial" : "synced"),
        retryable: status ? false : failed.some((failure) => !terminalFailure(failure.code)),
        attempted,
        registered,
        skippedLight,
        failed,
    });

    const lightLookup = await lookupExistingLightResults(input, lightPlans, readResults, stopped);
    if (lightLookup.stopped || stopped()) {
        for (const [recordId, state] of lightLookup.states) if (state.kind === "failed") failed.push({ recordId, code: state.code });
        return finish("stopped");
    }
    const unregisteredLight: LegacyLightPlan[] = [];
    for (const plan of lightPlans) {
        attempted += 1;
        const state = lightLookup.states.get(plan.record.id);
        if (state?.kind === "existing") registered += 1;
        else if (state?.kind === "failed") failed.push({ recordId: plan.record.id, code: state.code });
        else if (input.verifyOnly) failed.push({ recordId: plan.record.id, code: "HISTORY_REGISTRATION_REQUIRED" });
        else unregisteredLight.push(plan);
    }
    const linkedLight = await linkLegacyLightResults(input, unregisteredLight, associateLegacyTaskResults, stopped, failed);
    registered += linkedLight.registered;
    if (linkedLight.stopped || stopped()) return finish("stopped");

    const lookup = await lookupExistingRecords(input, plans, readResults, stopped, ledger, dependencies.readRecord || getCanvasGenerationRecord, {
        resolveMedia, readMediaMetadata,
    });
    if (lookup.stopped || stopped()) {
        for (const [recordId, state] of lookup.states) if (state.kind === "failed") failed.push({ recordId, code: state.code });
        return finish("stopped");
    }

    const flush = async () => {
        if (!batch.length) return true;
        if (stopped()) return false;
        const writing = batch;
        batch = [];
        return send(writing);
    };

    const send = async (writing: CloudGenerationHistoryWrite[]): Promise<boolean> => {
        if (stopped()) return false;
        try {
            const remote = await writeResults(input.cloudProjectId, writing, input.signal);
            const remoteById = new Map(remote.map((record) => [record.id, record]));
            for (const record of writing) {
                const alias = record.canvasMediaId?.startsWith("upload:") ? record.canvasMediaId : undefined;
                if (!alias) continue;
                const physicalMediaId = uploadReceipts.get(alias);
                if (!validUploadAliasWriteReceipt(record, remoteById.get(record.recordId), physicalMediaId)) {
                    throw codedError("REMOTE_RESPONSE_INVALID");
                }
            }
            registered += remote.length;
            if (remote.length !== writing.length) {
                const registeredIds = new Set(remote.map((record) => record.id));
                writing.filter((record) => !registeredIds.has(record.recordId)).forEach((record) => failed.push({ recordId: record.recordId, code: "REMOTE_RESPONSE_INCOMPLETE" }));
            }
            return !stopped();
        } catch (error) {
            const code = errorCode(error);
            if (!stopError(error) && isolateBatchError(error) && writing.length > 1) {
                const middle = Math.ceil(writing.length / 2);
                return (await send(writing.slice(0, middle))) && (await send(writing.slice(middle)));
            }
            writing.forEach((record) => failed.push({ recordId: record.recordId, code }));
            return !stopError(error) && !stopped();
        }
    };

    for (const plan of plans) {
        if (stopped()) return finish("stopped");
        attempted += 1;
        const lookupState = lookup.states.get(plan.record.id);
        if (lookupState?.kind === "existing") {
            registered += 1;
            continue;
        }
        if (lookupState?.kind === "failed") {
            failed.push({ recordId: plan.record.id, code: lookupState.code });
            continue;
        }
        if (input.verifyOnly) {
            failed.push({ recordId: plan.record.id, code: "HISTORY_REGISTRATION_REQUIRED" });
            continue;
        }
        let write: CloudGenerationHistoryWrite;
        try {
            write = await prepareWrite(input, lookupState?.kind === "verified-media" ? { ...plan, verifiedAliasMediaId: lookupState.mediaId } : plan, { ledger, locks, resolveMedia, uploadMedia, readMediaMetadata, mediaAvailability, uploadReceipts, makeId, stopped, now });
        } catch (error) {
            failed.push({ recordId: plan.record.id, code: errorCode(error) });
            if (stopError(error) || stopped()) return finish("stopped");
            continue;
        }
        if (stopped()) return finish("stopped");
        if (writeBodyBytes([write]) > MAX_WRITE_BODY_BYTES) {
            failed.push({ recordId: plan.record.id, code: "REQUEST_TOO_LARGE" });
            continue;
        }
        if (batch.length >= MAX_RECORDS_PER_WRITE || writeBodyBytes([...batch, write]) > MAX_WRITE_BODY_BYTES) {
            if (!(await flush())) return finish("stopped");
        }
        batch.push(write);
    }
    if (!(await flush())) return finish("stopped");
    return finish();
}

async function linkLegacyLightResults(
    input: CanvasGenerationHistoryCloudSyncInput,
    plans: readonly LegacyLightPlan[],
    associateLegacyTaskResults: NonNullable<CanvasGenerationHistoryCloudSyncDependencies["associateLegacyTaskResults"]>,
    stopped: () => boolean,
    failed: CanvasGenerationHistoryCloudSyncFailure[],
) {
    let registered = 0;
    const linkBatch = async (batch: readonly LegacyLightPlan[]): Promise<boolean> => {
        if (!batch.length) return true;
        if (stopped()) return false;
        try {
            const response = await associateLegacyTaskResults(
                input.cloudProjectId,
                batch.map(({ taskId, resultOrdinal, nodeId }) => ({ taskId, resultOrdinal, nodeId })),
                input.signal,
            );
            const remoteIds = new Set(response.records.map((record) => record.id));
            const outcomes = new Map(response.outcomes.map((outcome) => [legacyTaskOutcomeKey(outcome), outcome]));
            let editorLost = false;
            for (const plan of batch) {
                const outcome = outcomes.get(legacyTaskOutcomeKey(plan));
                if (!outcome) failed.push({ recordId: plan.record.id, code: "REMOTE_RESPONSE_INCOMPLETE" });
                else if (outcome.status === "rejected") {
                    const code = outcome.code || "REMOTE_RESPONSE_INCOMPLETE";
                    failed.push({ recordId: plan.record.id, code });
                    if (code === "CANVAS_EDITOR_LOST") editorLost = true;
                } else if (remoteIds.has(plan.record.id) || outcome.record?.id === plan.record.id) registered += 1;
                else failed.push({ recordId: plan.record.id, code: "REMOTE_RESPONSE_INCOMPLETE" });
            }
            return !editorLost && !stopped();
        } catch (error) {
            const code = errorCode(error);
            if (!stopError(error) && isolateBatchError(error) && batch.length > 1) {
                const middle = Math.ceil(batch.length / 2);
                return (await linkBatch(batch.slice(0, middle))) && (await linkBatch(batch.slice(middle)));
            }
            batch.forEach((plan) => failed.push({ recordId: plan.record.id, code }));
            return !stopError(error) && !stopped();
        }
    };
    for (let index = 0; index < plans.length; index += MAX_RECORDS_PER_WRITE) {
        if (!(await linkBatch(plans.slice(index, index + MAX_RECORDS_PER_WRITE)))) return { registered, stopped: true };
    }
    return { registered, stopped: false };
}

function legacyTaskOutcomeKey(value: Pick<CanvasLegacyTaskResultAssociation, "taskId" | "resultOrdinal" | "nodeId">) {
    return JSON.stringify([value.taskId, value.resultOrdinal, value.nodeId]);
}

async function lookupExistingLightResults(input: CanvasGenerationHistoryCloudSyncInput, plans: readonly LegacyLightPlan[], readResults: typeof getCanvasGenerationResults, stopped: () => boolean) {
    const states = new Map<string, LookupState>();
    const byNode = new Map<string, LegacyLightPlan[]>();
    for (const plan of plans) byNode.set(plan.nodeId, [...(byNode.get(plan.nodeId) || []), plan]);
    for (const [nodeId, nodePlans] of byNode) {
        if (stopped()) return { states, stopped: true };
        const pending = new Set(nodePlans.map((plan) => plan.record.id));
        const cursors = new Set<string>();
        let cursor: string | undefined;
        try {
            while (pending.size > 0) {
                const page = await readResults(input.cloudProjectId, { nodeId, limit: 50, ...(cursor ? { cursor } : {}), ...(input.signal ? { signal: input.signal } : {}) });
                if (stopped()) return { states, stopped: true };
                page.records.forEach((remote) => {
                    if (!pending.delete(remote.id)) return;
                    states.set(remote.id, { kind: "existing" });
                });
                if (!page.nextCursor || pending.size === 0) break;
                if (cursors.has(page.nextCursor)) throw codedError("REMOTE_HISTORY_CURSOR_INVALID");
                cursors.add(page.nextCursor);
                cursor = page.nextCursor;
            }
        } catch (error) {
            const code = errorCode(error);
            pending.forEach((recordId) => states.set(recordId, { kind: "failed", code }));
            if (stopError(error) || stopped()) return { states, stopped: true };
        }
    }
    return { states, stopped: false };
}

type HistoryMediaVerification = { resolveMedia: typeof resolveCanvasCloudMedia; readMediaMetadata: typeof getCanvasProjectMediaMetadata };

async function lookupExistingRecords(input: CanvasGenerationHistoryCloudSyncInput, plans: readonly PlannedRecord[], readResults: typeof getCanvasGenerationResults, stopped: () => boolean, ledger: CanvasCloudSyncLedgerRepository, readRecord: typeof getCanvasGenerationRecord, mediaVerification: HistoryMediaVerification) {
    const states = new Map<string, LookupState>();
    const byNode = new Map<string, PlannedRecord[]>();
    for (const plan of plans) {
        const entries = byNode.get(plan.nodeId) || [];
        entries.push(plan);
        byNode.set(plan.nodeId, entries);
    }
    for (const [nodeId, nodePlans] of byNode) {
        if (stopped()) return { states, stopped: true };
        const pending = new Map(nodePlans.map((plan) => [plan.record.id, plan]));
        const byRecordId = lookupPlans(nodePlans, (plan) => plan.record.id);
        const byResultIdentity = lookupPlans(nodePlans, (plan) => `migrated:${plan.record.id}`);
        const byMigrationIdentity = lookupPlans(nodePlans, (plan) => migrationIdentityForLocal(plan.record));
        const cursors = new Set<string>();
        const cloudMediaIds = new Set<string>();
        let cloudMediaCandidatesOverflow = false;
        let cursor: string | undefined;
        try {
            for (const plan of [...pending.values()]) {
                if (!plan.canonicalLightAliasIds?.length || stopped()) continue;
                const mediaId = await confirmedCloudMediaId(input, plan.record, ledger);
                if (!mediaId || stopped()) continue;
                const verified: CloudCanvasGenerationRecord[] = [];
                let failedCode: string | undefined;
                for (const candidateId of plan.canonicalLightAliasIds) {
                    try {
                        const remote = await readRecord(input.cloudProjectId, candidateId, input.signal, mediaId);
                        if (stopped()) return { states, stopped: true };
                        if (sameCanonicalLightAlias(remote, plan, mediaId)) verified.push(remote);
                    } catch (error) {
                        if (stopError(error) || stopped()) {
                            states.set(plan.record.id, { kind: "failed", code: errorCode(error) });
                            return { states, stopped: true };
                        }
                        if (errorCode(error) !== "CANVAS_GENERATION_RESULT_NOT_FOUND") {
                            failedCode = errorCode(error);
                            break;
                        }
                    }
                }
                if (failedCode) {
                    states.set(plan.record.id, { kind: "failed", code: failedCode });
                    pending.delete(plan.record.id);
                } else if (verified.length === 1) {
                    states.set(plan.record.id, { kind: "existing" });
                    pending.delete(plan.record.id);
                } else if (verified.length > 1) {
                    states.set(plan.record.id, { kind: "failed", code: "CLOUD_HISTORY_IDENTITY_CONFLICT" });
                    pending.delete(plan.record.id);
                }
            }
            while (pending.size > 0) {
                if (stopped()) return { states, stopped: true };
                const page = await readResults(input.cloudProjectId, { nodeId, limit: 50, ...(cursor ? { cursor } : {}), ...(input.signal ? { signal: input.signal } : {}) });
                if (stopped()) return { states, stopped: true };
                for (const remote of page.records) {
                    if (remote.canvasMediaId && !cloudMediaIds.has(remote.canvasMediaId)) {
                        if (cloudMediaIds.size < 16) cloudMediaIds.add(remote.canvasMediaId);
                        else cloudMediaCandidatesOverflow = true;
                    }
                    const matches = new Set([...(byRecordId.get(remote.id) || []), ...(byResultIdentity.get(remote.resultIdentity) || []), ...(remote.migrationIdentity ? byMigrationIdentity.get(remote.migrationIdentity) || [] : [])]);
                    for (const plan of matches) {
                        if (!pending.has(plan.record.id)) continue;
                        const same = await confirmCloudRecord(input, remote, plan, ledger, readRecord, mediaVerification);
                        if (stopped()) return { states, stopped: true };
                        states.set(plan.record.id, same ? { kind: "existing" } : { kind: "failed", code: "CLOUD_HISTORY_IDENTITY_CONFLICT" });
                        pending.delete(plan.record.id);
                    }
                }
                if (!page.nextCursor || pending.size === 0) break;
                if (cursors.has(page.nextCursor)) throw codedError("REMOTE_HISTORY_CURSOR_INVALID");
                cursors.add(page.nextCursor);
                cursor = page.nextCursor;
            }
            // Older multi-image cards were saved as one ordered block of local
            // receipts, then one ordered block of canonical task receipts. If
            // the phone lost only the local Blob, reuse an already registered
            // media object only after the server proves that its bytes equal
            // this exact task slot. This still creates the missing legacy cloud
            // row, so the history card remains readable on another device.
            if (!cloudMediaCandidatesOverflow) {
                for (const plan of [...pending.values()]) {
                    const candidateId = plan.orderedCanonicalLightAliasId;
                    if (!candidateId || stopped()) continue;
                    const verifiedMediaIds: string[] = [];
                    let failedCode: string | undefined;
                    for (const mediaId of cloudMediaIds) {
                        try {
                            const remote = await readRecord(input.cloudProjectId, candidateId, input.signal, mediaId);
                            if (stopped()) return { states, stopped: true };
                            if (sameCanonicalLightAlias(remote, plan, mediaId)) verifiedMediaIds.push(mediaId);
                        } catch (error) {
                            if (stopError(error) || stopped()) {
                                states.set(plan.record.id, { kind: "failed", code: errorCode(error) });
                                return { states, stopped: true };
                            }
                            if (errorCode(error) !== "CANVAS_GENERATION_RESULT_NOT_FOUND") {
                                failedCode = errorCode(error);
                                break;
                            }
                        }
                    }
                    if (failedCode) {
                        states.set(plan.record.id, { kind: "failed", code: failedCode });
                        pending.delete(plan.record.id);
                    } else if (verifiedMediaIds.length) {
                        states.set(plan.record.id, { kind: "verified-media", mediaId: [...verifiedMediaIds].sort()[0] });
                        pending.delete(plan.record.id);
                    }
                }
            }
            // A copied node is a reference, not the original result owner. Look
            // up its exact cloud record before treating a node-page miss as new.
            for (const plan of pending.values()) {
                if (stopped()) return { states, stopped: true };
                if (!await hasCloudRecordEvidence(input, plan.record, ledger)) continue;
                if (stopped()) return { states, stopped: true };
                try {
                    const remote = await readRecord(input.cloudProjectId, plan.record.id, input.signal);
                    if (stopped()) return { states, stopped: true };
                    const same = await confirmCloudRecord(input, remote, plan, ledger, readRecord, mediaVerification);
                    states.set(plan.record.id, same ? { kind: "existing" } : { kind: "failed", code: "CLOUD_HISTORY_IDENTITY_CONFLICT" });
                    pending.delete(plan.record.id);
                } catch (error) {
                    if (stopError(error) || stopped()) {
                        states.set(plan.record.id, { kind: "failed", code: errorCode(error) });
                        return { states, stopped: true };
                    }
                    // Only an explicit absent record permits normal registration.
                    // Tombstones, unreadable responses, or server errors do not.
                    if (errorCode(error) === "CANVAS_GENERATION_RESULT_NOT_FOUND") continue;
                    states.set(plan.record.id, { kind: "failed", code: errorCode(error) });
                    pending.delete(plan.record.id);
                }
            }
        } catch (error) {
            const code = errorCode(error);
            pending.forEach((plan) => states.set(plan.record.id, { kind: "failed", code }));
            if (stopError(error) || stopped()) return { states, stopped: true };
        }
    }
    return { states, stopped: false };
}

function sameMigratedRecord(remote: CloudCanvasGenerationRecord, local: GenerationHistoryRecord) {
    return remote.id === local.id && remote.kind === local.kind && remote.resultIdentity === `migrated:${local.id}` && remote.migrationIdentity === migrationIdentityForLocal(local);
}

async function hasCloudRecordEvidence(input: CanvasGenerationHistoryCloudSyncInput, record: GenerationHistoryRecord, repository: CanvasCloudSyncLedgerRepository) {
    if (record.kind === "text") return Boolean(record.resultIdentity || record.migrationIdentity);
    if (!record.storageKey) return false;
    if (record.storageKey.startsWith(`${record.kind}:cloud-media:${encodeURIComponent(input.cloudProjectId)}:`)) return true;
    const ledger = await requireLedger(input, repository);
    const binding = ledger.mediaBindings[record.storageKey];
    return (binding?.localKey === record.storageKey && binding.mediaKind === record.kind && Boolean(binding.mediaId))
        || Object.values(ledger.retiredMediaBindings || {}).some(retired => retired.localKey === record.storageKey && retired.mediaKind === record.kind && Boolean(retired.mediaId));
}

async function confirmedCloudMediaId(input: CanvasGenerationHistoryCloudSyncInput, record: GenerationHistoryRecord, repository: CanvasCloudSyncLedgerRepository) {
    if (!record.storageKey || record.kind === "text") return;
    const prefix = `${record.kind}:cloud-media:${encodeURIComponent(input.cloudProjectId)}:`;
    if (record.storageKey.startsWith(prefix)) {
        const encoded = record.storageKey.slice(prefix.length);
        try {
            const mediaId = decodeURIComponent(encoded);
            if (mediaId && encodeURIComponent(mediaId) === encoded) return mediaId;
        } catch {
            return;
        }
    }
    const ledger = await requireLedger(input, repository);
    const active = ledger.mediaBindings[record.storageKey];
    if (active?.localKey === record.storageKey && active.mediaKind === record.kind && active.mediaId) return active.mediaId;
    return Object.values(ledger.retiredMediaBindings || {}).find(binding => binding.localKey === record.storageKey && binding.mediaKind === record.kind && binding.mediaId)?.mediaId;
}

function sameCanonicalLightAlias(remote: CloudCanvasGenerationRecord, plan: PlannedRecord, mediaId: string) {
    const match = /^light:([^:]+):(\d+)$/u.exec(remote.id);
    if (!match) return false;
    return plan.canonicalLightAliasIds?.includes(remote.id) === true
        && remote.nodeId === plan.nodeId
        && remote.kind === "image"
        && remote.origin === "ai"
        && remote.source === "canvas-image"
        && remote.contentIdentity === remote.id
        && remote.resultIdentity === `canvas-image-task:${match[1]}:${Number(match[2])}`
        && remote.verifiedMediaId === mediaId;
}

// Opening a cloud document adopts its outputs into the local history without
// manufacturing a migration identity. Confirm against the server's exact media
// and project, not the local source label or a matching record ID alone.
async function confirmCloudRecord(input: CanvasGenerationHistoryCloudSyncInput, remote: CloudCanvasGenerationRecord, plan: PlannedRecord, repository: CanvasCloudSyncLedgerRepository, readRecord: typeof getCanvasGenerationRecord, mediaVerification: HistoryMediaVerification) {
    const local = plan.record;
    if (await sameCloudRecord(input, remote, local, repository)) return true;
    if (plan.orderedCanonicalLightAliasId && remote.nodeId === plan.nodeId && remote.canvasMediaId && sameMigratedRecord(remote, local)) {
        try {
            const canonical = await readRecord(input.cloudProjectId, plan.orderedCanonicalLightAliasId, input.signal, remote.canvasMediaId);
            if (sameCanonicalLightAlias(canonical, plan, remote.canvasMediaId)) return true;
        } catch (error) {
            if (errorCode(error) !== "CANVAS_GENERATION_RESULT_NOT_FOUND") throw error;
        }
    }
    if (remote.id !== local.id || remote.kind !== local.kind || local.kind === "text" || !local.storageKey || !remote.canvasMediaId) return false;
    const prefix = `${local.kind}:cloud-media:${encodeURIComponent(input.cloudProjectId)}:`;
    let mediaId: string | undefined;
    if (local.storageKey.startsWith(prefix)) {
        try { mediaId = decodeURIComponent(local.storageKey.slice(prefix.length)); } catch { return false; }
        if (!mediaId || encodeURIComponent(mediaId) !== local.storageKey.slice(prefix.length)) return false;
    } else {
        const binding = (await requireLedger(input, repository)).mediaBindings[local.storageKey];
        if (binding?.localKey === local.storageKey && binding.mediaKind === local.kind) mediaId = binding.mediaId;
    }
    if (!mediaId) {
        // Older adoption discarded aliases for media still used by the canvas.
        // A matching legacy ID alone is insufficient: verify the actual bytes.
        if (!sameMigratedRecord(remote, local) || local.storageKey.includes(":cloud-media:")) return false;
        const media = await mediaVerification.readMediaMetadata(input.cloudProjectId, remote.canvasMediaId, { signal: input.signal });
        if (media.id !== remote.canvasMediaId || media.projectId !== input.cloudProjectId || media.mediaKind !== local.kind) return false;
        const resolved = await mediaVerification.resolveMedia(mediaSnapshot({ record: local, nodeId: remote.nodeId, detachedAt: local.detachedAt }), undefined, { signal: input.signal });
        const source = resolved.sources.length === 1 ? resolved.sources[0] : undefined;
        return Boolean(source && source.localKey === local.storageKey && source.mediaKind === local.kind
            && source.fingerprint === media.sha256 && source.blob?.size === media.byteSize);
    }
    if (mediaId === remote.canvasMediaId) return false;
    let confirmed: CloudCanvasGenerationRecord;
    try { confirmed = await readRecord(input.cloudProjectId, local.id, input.signal, mediaId); }
    catch (error) {
        if (errorCode(error) === "CANVAS_GENERATION_RESULT_NOT_FOUND") return false;
        throw error;
    }
    if (confirmed.verifiedMediaId !== mediaId || confirmed.detachedAt) return false;
    return sameCloudRecord(input, confirmed, local, repository, mediaId);
}

async function sameCloudRecord(input: CanvasGenerationHistoryCloudSyncInput, remote: CloudCanvasGenerationRecord, local: GenerationHistoryRecord, repository: CanvasCloudSyncLedgerRepository, verifiedMediaId?: string) {
    if (remote.id !== local.id || remote.kind !== local.kind) return false;
    if (!sameMigratedRecord(remote, local)) {
        if (local.resultIdentity && local.resultIdentity !== remote.resultIdentity) return false;
        if (local.migrationIdentity && local.migrationIdentity !== remote.migrationIdentity) return false;
    }
    if (local.kind === "text") return Boolean(local.text && remote.text === local.text);
    if (!remote.canvasMediaId || !local.storageKey) return false;
    const mediaId = verifiedMediaId || remote.canvasMediaId;
    const restoredKey = `${local.kind}:cloud-media:${encodeURIComponent(input.cloudProjectId)}:${encodeURIComponent(mediaId)}`;
    if (local.storageKey === restoredKey) return true;
    const ledger = await requireLedger(input, repository);
    const binding = ledger.mediaBindings[local.storageKey];
    if (binding?.localKey === local.storageKey && binding.mediaKind === local.kind && binding.mediaId === mediaId) return true;
    if (transferConfirmsPhysicalMedia(ledger, local, mediaId)) return true;
    const retired = ledger.retiredMediaBindings?.[mediaId];
    return retired?.localKey === local.storageKey && retired.mediaKind === local.kind && retired.mediaId === mediaId;
}

function lookupPlans(plans: readonly PlannedRecord[], identity: (plan: PlannedRecord) => string) {
    const result = new Map<string, PlannedRecord[]>();
    plans.forEach((plan) => result.set(identity(plan), [...(result.get(identity(plan)) || []), plan]));
    return result;
}

export function planRecords(input: CanvasGenerationHistoryCloudSyncInput, now: number): PlannedRecord[] {
    const nodeById = new Map(input.nodes.map((node) => [node.id, node]));
    const canvasReferences = collectCanvasReferenceKeys([], input.nodes);
    const cutoff = now - GENERATION_RETENTION_MS;
    const seen = new Set<string>();
    const plans: PlannedRecord[] = [];
    for (const record of input.records) {
        if (seen.has(record.id)) continue;
        seen.add(record.id);
        const associatedNodeIds = (record.canvasNodeIds || []).flatMap((encoded) => decodeNodeId(encoded, input.localProjectId));
        const directNode = input.nodes.find((node) => nodeUsesRecord(node, record.id));
        if (!directNode && associatedNodeIds.length === 0) continue;
        const contentNode = associatedNodeIds.map((id) => nodeById.get(id)).find((node) => node && isGenerationEntryReferenced(record, collectCanvasReferenceKeys([], [node])));
        const referenced = Boolean(directNode || (contentNode && isGenerationEntryReferenced(record, canvasReferences)));
        const detachedTime = record.detachedAt === null ? Number.NaN : Date.parse(record.detachedAt);
        if (!referenced && (!Number.isFinite(detachedTime) || detachedTime <= cutoff)) continue;
        const relationNode = directNode || contentNode || associatedNodeIds.map(id => nodeById.get(id)).find(Boolean);
        plans.push({
            record,
            nodeId: directNode?.id || contentNode?.id || associatedNodeIds[0],
            detachedAt: referenced ? null : record.detachedAt,
            ...(relationNode ? canonicalLightAliasIds(relationNode, record) : {}),
        });
    }
    return plans;
}

function canonicalLightAliasIds(node: CanvasNodeData, record: GenerationHistoryRecord) {
    if (record.kind !== "image" || record.id.startsWith("light:") || !record.storageKey || node.type !== "image") return {};
    const image = node.metadata?.images?.find(item => item.generationHistoryRecordId === record.id
        && item.storageKey === record.storageKey
        && typeof item.generationTaskId === "string"
        && /^[^\s:]{1,100}$/u.test(item.generationTaskId)
        && Number.isSafeInteger(item.generationResultOrdinal)
        && (item.generationResultOrdinal ?? -1) >= 0);
    if (image) {
        const exactId = `light:${image.generationTaskId}:${image.generationResultOrdinal}`;
        return { canonicalLightAliasIds: [exactId], orderedCanonicalLightAliasId: exactId };
    }
    const cards = node.metadata?.generationCards || [];
    const candidates = Array.from(new Set(cards.flatMap(card => {
        if (card.kind !== "image" || !card.resultIds?.includes(record.id) || !card.taskId || !/^[^\s:]{1,100}$/u.test(card.taskId)) return [];
        const prefix = `light:${card.taskId}:`;
        return card.resultIds.filter(id => id.startsWith(prefix) && /^light:[^:]+:\d+$/u.test(id));
    })));
    if (!candidates.length || candidates.length > 16) return {};
    const ordered = Array.from(new Set(cards.flatMap(card => orderedCanonicalLightAlias(card, record.id))));
    return { canonicalLightAliasIds: candidates, ...(ordered.length === 1 ? { orderedCanonicalLightAliasId: ordered[0] } : {}) };
}

function orderedCanonicalLightAlias(card: NonNullable<NonNullable<CanvasNodeData["metadata"]>["generationCards"]>[number], recordId: string) {
    if (card.kind !== "image" || !card.taskId || !/^[^\s:]{1,100}$/u.test(card.taskId) || !card.resultIds?.length) return [];
    const canonicalPrefix = `light:${card.taskId}:`;
    const firstCanonical = card.resultIds.findIndex(id => id.startsWith(canonicalPrefix));
    if (firstCanonical < 1 || firstCanonical > 16 || card.resultIds.length !== firstCanonical * 2) return [];
    const legacyIds = card.resultIds.slice(0, firstCanonical);
    const canonicalIds = card.resultIds.slice(firstCanonical);
    if (legacyIds.some(id => id.startsWith("light:")) || canonicalIds.some((id, ordinal) => id !== `${canonicalPrefix}${ordinal}`)) return [];
    const legacyIndex = legacyIds.indexOf(recordId);
    return legacyIndex >= 0 && legacyIds.lastIndexOf(recordId) === legacyIndex ? [canonicalIds[legacyIndex]] : [];
}

function asLegacyLightPlan(plan: PlannedRecord): LegacyLightPlan[] {
    const match = /^light:([^:]+):(\d+)$/u.exec(plan.record.id);
    if (!match) return [];
    const resultOrdinal = Number(match[2]);
    if (!Number.isSafeInteger(resultOrdinal)) return [];
    return [{ ...plan, taskId: match[1], resultOrdinal }];
}

async function prepareWrite(
    input: CanvasGenerationHistoryCloudSyncInput,
    plan: PlannedRecord,
    runtime: {
        ledger: CanvasCloudSyncLedgerRepository;
        locks?: CloudSyncLockManager;
        resolveMedia: typeof resolveCanvasCloudMedia;
        uploadMedia: NonNullable<CanvasGenerationHistoryCloudSyncDependencies["uploadMedia"]>;
        readMediaMetadata: typeof getCanvasProjectMediaMetadata;
        mediaAvailability: Map<string, Promise<boolean>>;
        uploadReceipts: Map<string, string>;
        makeId: () => string;
        stopped: () => boolean;
        now: number;
    },
): Promise<CloudGenerationHistoryWrite> {
    const record = plan.record;
    const base = {
        nodeId: requireIdentifier(plan.nodeId),
        recordId: requireIdentifier(record.id),
        resultIdentity: `migrated:${record.id}`,
        migrationIdentity: requireBoundedText(migrationIdentityForLocal(record), 2048),
        kind: record.kind,
        origin: record.origin,
        source: requireBoundedText(record.source, 128),
        title: requireBoundedText(record.title, 200, true),
        ...(record.prompt !== undefined ? { prompt: requireBoundedText(record.prompt, 100_000, true) } : {}),
        ...(record.model !== undefined ? { model: requireBoundedText(record.model, 500, true) } : {}),
        createdAt: requireDate(record.createdAt),
        ...(plan.detachedAt ? { detachedAt: requireDetachedDate(plan.detachedAt, runtime.now) } : {}),
        contentIdentity: requireBoundedText(record.contentIdentity, 2048),
        ...positiveMetadata(record),
        ...(record.mimeType ? { mimeType: requireBoundedText(record.mimeType, 200, true) } : {}),
    };
    if (record.kind === "text") {
        if (typeof record.text !== "string" || !record.text) throw codedError("HISTORY_CONTENT_UNAVAILABLE");
        return { ...base, text: requireBoundedText(record.text, 200_000, true) };
    }
    const canvasMediaId = await ensureCloudMedia(input, plan, runtime);
    return { ...base, canvasMediaId };
}

function migrationIdentityForLocal(record: Pick<GenerationHistoryRecord, "id" | "resultIdentity" | "migrationIdentity">) {
    const migratedIdentity = `migrated:${record.id}`;
    return record.resultIdentity === migratedIdentity ? record.migrationIdentity || record.id : record.resultIdentity || record.migrationIdentity || record.id;
}

async function ensureCloudMedia(
    input: CanvasGenerationHistoryCloudSyncInput,
    plan: PlannedRecord,
    runtime: {
        ledger: CanvasCloudSyncLedgerRepository;
        locks?: CloudSyncLockManager;
        resolveMedia: typeof resolveCanvasCloudMedia;
        uploadMedia: NonNullable<CanvasGenerationHistoryCloudSyncDependencies["uploadMedia"]>;
        readMediaMetadata: typeof getCanvasProjectMediaMetadata;
        mediaAvailability: Map<string, Promise<boolean>>;
        uploadReceipts: Map<string, string>;
        makeId: () => string;
        stopped: () => boolean;
    },
) {
    if (runtime.stopped()) throw codedError("SYNC_STOPPED");
    if (plan.verifiedAliasMediaId) return plan.verifiedAliasMediaId;
    const confirmed = await requireLedger(input, runtime.ledger);
    const hasBinding = plan.record.storageKey && confirmed.mediaBindings[plan.record.storageKey];
    const directCloudMedia = parseCanvasCloudMediaStorageKey(plan.record.storageKey);
    // The authenticated metadata endpoint attests ownership and kind. A history
    // record needs that immutable identity, not a browser copy of the original.
    // Missing media still follows the existing local-original / equivalent-row
    // recovery path; auth, network and malformed replies must not trigger upload.
    if (!hasBinding && !plan.canonicalLightAliasIds?.length && directCloudMedia?.projectId === input.cloudProjectId
        && directCloudMedia.mediaKind === plan.record.kind
        && await cloudMediaAvailable(input, directCloudMedia.mediaId, directCloudMedia.mediaKind, runtime)) {
        if (runtime.stopped()) throw codedError("SYNC_STOPPED");
        return directCloudMedia.mediaId;
    }
    let resolved;
    try {
        resolved = await runtime.resolveMedia(mediaSnapshot(plan), undefined, {
            signal: input.signal,
            // Detached history without an active binding keeps its original recovery path.
            ...(hasBinding ? { confirmedCloudProjectId: confirmed.cloudProjectId, confirmedBindings: confirmed.mediaBindings } : {}),
        });
    } catch (error) {
        // A restored record can carry the cloud-media key itself without a
        // ledger binding. Its first resolution therefore reads the deleted
        // route and fails before the binding recovery branch below. Pass only
        // that same-project stale id to the server after an explicit 404; the
        // server still requires an active, byte-identical replacement.
        if (directCloudMedia?.projectId === input.cloudProjectId
            && directCloudMedia.mediaKind === plan.record.kind
            && isMissingMediaError(error)) return directCloudMedia.mediaId;
        throw error;
    }
    if (resolved.sources.length !== 1) throw codedError("MEDIA_UNREADABLE");
    const source = resolved.sources[0];
    let binding = await withLedgerLock(input, runtime.locks, async () => {
        const current = await requireLedger(input, runtime.ledger);
        const existing = current.mediaBindings[source.localKey];
        if (existing && !sameSource(existing, source)) throw codedError("MEDIA_BINDING_CONFLICT");
        const originalLocalKey = historyOriginalSourceKey(plan.record, source);
        const original = originalLocalKey ? current.mediaBindings[originalLocalKey] : undefined;
        if (original && !sameSourceAtKey(original, source, originalLocalKey!)) throw codedError("MEDIA_BINDING_CONFLICT");
        if (existing && original && (existing.uploadId !== original.uploadId
            || !equivalentBindingMediaIds(existing, original))) throw codedError("MEDIA_BINDING_CONFLICT");
        if (!existing && !original && !source.blob) throw codedError("MEDIA_BINDING_CONFLICT");
        const sharedTransfer = matchingMediaTransfer(current, plan.record, source);
        const uploadId = existing?.uploadId || original?.uploadId || sharedTransfer?.plan.uploadId;
        const next = reconcileCloudMediaBindings(
            current.mediaBindings,
            [source],
            uploadId ? () => uploadId : runtime.makeId,
        );
        let resolvedBinding = next[source.localKey];
        if (originalLocalKey) {
            const mediaId = preferredBindingMediaId(resolvedBinding, original);
            resolvedBinding = mediaId === resolvedBinding.mediaId ? resolvedBinding : { ...resolvedBinding, mediaId };
            next[source.localKey] = resolvedBinding;
            next[originalLocalKey] = {
                ...resolvedBinding,
                localKey: originalLocalKey,
                sourceIdentities: Array.from(new Set([...(original?.sourceIdentities || []), ...(resolvedBinding.sourceIdentities || [])])),
                sourceIdentityComplete: original?.sourceIdentityComplete === false || resolvedBinding.sourceIdentityComplete === false ? false : true,
            };
        }
        await runtime.ledger.put({ ...current, mediaBindings: next });
        return resolvedBinding;
    });
    let uploadSource = source;
    const uploadAlias = `upload:${binding.uploadId}`;
    if (binding.mediaId === uploadAlias) {
        const current = await requireLedger(input, runtime.ledger);
        const transfer = matchingMediaTransfer(current, plan.record, source);
        if (transfer?.physicalMediaId && !transfer.physicalMediaId.startsWith("upload:")) {
            runtime.uploadReceipts.set(uploadAlias, transfer.physicalMediaId);
            return uploadAlias;
        }
        if (!uploadSource.blob && await cloudMediaAvailable(input, uploadAlias, binding.mediaKind, runtime)) return uploadAlias;
    }
    if (binding.mediaId && binding.mediaId !== uploadAlias) {
        const staleMediaId = binding.mediaId;
        if (await cloudMediaAvailable(input, staleMediaId, binding.mediaKind, runtime)) return staleMediaId;
        // A deleted cloud row is only replaced when the original bytes are still
        // readable locally. Keep the old receipt untouched on transient failures
        // or when the local original is gone.
        if (!uploadSource.blob) {
            let local;
            try {
                local = await runtime.resolveMedia(mediaSnapshot(plan), undefined, { signal: input.signal });
            } catch (error) {
                // The server can safely rebind a deleted receipt to an active,
                // byte-identical media row owned by the same project. Only pass
                // the stale id through when the original route is explicitly
                // gone; transient/auth/project failures must still stop here.
                if (isMissingMediaError(error)) return staleMediaId;
                throw error;
            }
            if (local.sources.length !== 1) throw codedError("MEDIA_UNREADABLE");
            uploadSource = local.sources[0];
        }
        if (!uploadSource.blob || !sameSource(binding, uploadSource)) throw codedError("MEDIA_UNREADABLE");
        binding = await withLedgerLock(input, runtime.locks, async () => {
            const current = await requireLedger(input, runtime.ledger);
            const latest = current.mediaBindings[uploadSource.localKey];
            if (!latest || !sameSource(latest, uploadSource)) throw codedError("MEDIA_BINDING_CONFLICT");
            if (latest.mediaId !== staleMediaId) return latest;
            const replacement = { ...latest, mediaId: undefined, uploadId: runtime.makeId() };
            await runtime.ledger.put({
                ...current,
                mediaBindings: { ...current.mediaBindings, [uploadSource.localKey]: replacement },
            });
            return replacement;
        });
        if (binding.mediaId) {
            const concurrentMediaId = binding.mediaId;
            if (await cloudMediaAvailable(input, concurrentMediaId, binding.mediaKind, runtime)) return concurrentMediaId;
            throw codedError("CANVAS_MEDIA_GONE");
        }
    }
    if (!uploadSource.blob) throw codedError("MEDIA_UNREADABLE");
    if (runtime.stopped()) throw codedError("SYNC_STOPPED");
    const uploadBlob = uploadSource.blob;
    const uploaded = await timeCanvasSave(input.localProjectId, "upload-request", () => runtime.uploadMedia(input.cloudProjectId, uploadBlob, {
        accountId: input.accountId,
        fingerprint: uploadSource.fingerprint,
        uploadId: binding.uploadId,
        mediaKind: binding.mediaKind,
        contentType: binding.contentType,
        signal: input.signal,
    }));
    if (uploaded.projectId !== input.cloudProjectId || uploaded.mediaKind !== binding.mediaKind) throw codedError("REMOTE_RESPONSE_INVALID");
    runtime.uploadReceipts.set(uploadAlias, uploaded.id);
    let confirmedMediaId = uploaded.id;
    await withLedgerLock(input, runtime.locks, async () => {
        const current = await requireLedger(input, runtime.ledger);
        const latest = current.mediaBindings[uploadSource.localKey];
        if (!latest || latest.uploadId !== binding.uploadId || !sameSource(latest, uploadSource)) throw codedError("MEDIA_BINDING_CONFLICT");
        const originalLocalKey = historyOriginalSourceKey(plan.record, uploadSource);
        const original = originalLocalKey ? current.mediaBindings[originalLocalKey] : undefined;
        if (original && (original.uploadId !== latest.uploadId || !sameSourceAtKey(original, uploadSource, originalLocalKey!)
            || !equivalentBindingMediaIds(latest, original))) throw codedError("MEDIA_BINDING_CONFLICT");
        const latestUploadAlias = `upload:${latest.uploadId}`;
        if (latest.mediaId && latest.mediaId !== uploaded.id && latest.mediaId !== latestUploadAlias) throw codedError("MEDIA_BINDING_CONFLICT");
        confirmedMediaId = latest.mediaId || uploaded.id;
        let transfersChanged = false;
        const mediaTransfers = Object.fromEntries(Object.entries(current.mediaTransfers || {}).map(([identity, transfer]) => {
            if (transfer.plan.uploadId !== latest.uploadId || (transfer.fingerprint && transfer.fingerprint !== uploadSource.fingerprint)
                || (transfer.fingerprint === uploadSource.fingerprint && transfer.physicalMediaId === uploaded.id)) return [identity, transfer];
            transfersChanged = true;
            return [identity, { ...transfer, fingerprint: uploadSource.fingerprint, physicalMediaId: uploaded.id }];
        }));
        const mediaBindings = { ...current.mediaBindings };
        let bindingsChanged = false;
        for (const localKey of [uploadSource.localKey, originalLocalKey].filter((value): value is string => Boolean(value))) {
            const candidate = mediaBindings[localKey];
            if (!candidate) throw codedError("MEDIA_BINDING_CONFLICT");
            if (!candidate.mediaId) {
                mediaBindings[localKey] = { ...candidate, mediaId: uploaded.id };
                bindingsChanged = true;
            }
        }
        if (bindingsChanged || transfersChanged)
            await runtime.ledger.put({
                ...current,
                mediaTransfers,
                mediaBindings,
            });
    });
    return confirmedMediaId;
}

function matchingMediaTransfer(
    ledger: CanvasCloudSyncLedger,
    record: GenerationHistoryRecord,
    source: Awaited<ReturnType<typeof resolveCanvasCloudMedia>>["sources"][number],
): CanvasCloudMediaTransfer | undefined {
    const matches = Object.values(ledger.mediaTransfers || {}).filter((transfer) => {
        const descriptor = transfer.plan;
        if (descriptor.mediaKind !== record.kind || descriptor.mediaKind !== source.mediaKind) return false;
        if (!safeUploadId(descriptor.uploadId)) return false;
        if (transfer.fingerprint && transfer.fingerprint !== source.fingerprint) return false;
        return descriptorMatchesHistorySource(descriptor, record, source.localKey);
    });
    if (!matches.length) return;
    const uploadIds = new Set(matches.map((transfer) => transfer.plan.uploadId));
    return uploadIds.size === 1 ? matches[0] : undefined;
}

function transferConfirmsPhysicalMedia(ledger: CanvasCloudSyncLedger, record: GenerationHistoryRecord, mediaId: string) {
    return Object.values(ledger.mediaTransfers || {}).some((transfer) => transfer.physicalMediaId === mediaId
        && transfer.plan.mediaKind === record.kind
        && Boolean(transfer.fingerprint)
        && descriptorMatchesHistorySource(transfer.plan, record));
}

function descriptorMatchesHistorySource(
    descriptor: CanvasCloudMediaTransfer["plan"],
    record: GenerationHistoryRecord,
    resolvedLocalKey?: string,
) {
    if (record.storageKey && descriptor.storageKey && descriptor.storageKey !== record.storageKey) return false;
    if (record.fallbackUrl && descriptor.content && descriptor.content !== record.fallbackUrl) return false;
    return Boolean(
        (record.storageKey && (descriptor.storageKey === record.storageKey || descriptor.localKey === record.storageKey))
        || (record.fallbackUrl && descriptor.content === record.fallbackUrl)
        || (resolvedLocalKey && descriptor.localKey === resolvedLocalKey),
    );
}

function safeUploadId(value: string) {
    return Boolean(value && value.length <= 128 - "upload:".length && /^[A-Za-z0-9._~-]+$/u.test(value));
}

function validUploadAliasWriteReceipt(
    local: CloudGenerationHistoryWrite,
    remote: CloudCanvasGenerationRecord | undefined,
    expectedPhysicalMediaId?: string,
) {
    if (!remote || remote.id !== local.recordId || remote.kind !== local.kind
        || remote.resultIdentity !== local.resultIdentity || remote.migrationIdentity !== local.migrationIdentity
        || !remote.canvasMediaId || remote.canvasMediaId.startsWith("upload:")) return false;
    return !expectedPhysicalMediaId || remote.canvasMediaId === expectedPhysicalMediaId;
}

async function cloudMediaAvailable(
    input: CanvasGenerationHistoryCloudSyncInput,
    mediaId: string,
    mediaKind: CanvasCloudMediaKind,
    runtime: {
        readMediaMetadata: typeof getCanvasProjectMediaMetadata;
        mediaAvailability: Map<string, Promise<boolean>>;
    },
) {
    let check = runtime.mediaAvailability.get(mediaId);
    if (!check) {
        check = runtime.readMediaMetadata(input.cloudProjectId, mediaId, { signal: input.signal }).then((media) => {
            if (media.id !== mediaId || media.projectId !== input.cloudProjectId || media.mediaKind !== mediaKind) throw codedError("REMOTE_RESPONSE_INVALID");
            return true;
        }).catch((error) => {
            if (isMissingMediaError(error)) return false;
            throw error;
        });
        runtime.mediaAvailability.set(mediaId, check);
    }
    return check;
}

function isMissingMediaError(error: unknown) {
    const status = (error as { status?: unknown } | null)?.status;
    return status === 404 && errorCode(error) !== "CANVAS_MEDIA_PROJECT_GONE";
}

function mediaSnapshot(plan: PlannedRecord): CanvasCloudLocalSnapshot {
    const record = plan.record;
    return {
        title: "历史原件登记",
        backgroundMode: "blank",
        showImageInfo: false,
        viewport: { x: 0, y: 0, k: 1 },
        recentEditedNodeIds: [],
        nodes: [
            {
                id: plan.nodeId,
                type: record.kind,
                title: record.title,
                position: { x: 0, y: 0 },
                width: positiveNumber(record.width) || 1,
                height: positiveNumber(record.height) || 1,
                metadata: {
                    ...(record.storageKey ? { storageKey: record.storageKey } : {}),
                    ...(record.fallbackUrl ? { content: record.fallbackUrl } : {}),
                    ...(record.mimeType ? { mimeType: record.mimeType } : {}),
                    ...(positiveNumber(record.bytes) ? { bytes: record.bytes } : {}),
                    ...(positiveNumber(record.durationMs) ? { durationMs: record.durationMs } : {}),
                },
            },
        ],
        connections: [],
    };
}

async function requireLedger(input: CanvasGenerationHistoryCloudSyncInput, repository: CanvasCloudSyncLedgerRepository) {
    const ledger = await repository.get(input.accountId, input.localProjectId);
    if (!ledger || ledger.userId !== input.accountId || ledger.localProjectId !== input.localProjectId || ledger.cloudProjectId !== input.cloudProjectId) {
        throw codedError("CLOUD_SYNC_IDENTITY_MISMATCH");
    }
    return ledger;
}

function withLedgerLock<T>(input: CanvasGenerationHistoryCloudSyncInput, locks: CloudSyncLockManager | undefined, operation: () => Promise<T>) {
    const name = `infinite-canvas:canvas-cloud-sync:ledger:${canvasCloudSyncIdentityKey(input.accountId, input.localProjectId)}`;
    return locks ? locks.request(name, operation) : operation();
}

function sameSource(binding: CanvasCloudMediaLedgerBinding, source: Awaited<ReturnType<typeof resolveCanvasCloudMedia>>["sources"][number]) {
    return binding.localKey === source.localKey && binding.fingerprint === source.fingerprint && binding.mediaKind === source.mediaKind && binding.contentType === source.contentType;
}

function historyOriginalSourceKey(
    record: GenerationHistoryRecord,
    source: Awaited<ReturnType<typeof resolveCanvasCloudMedia>>["sources"][number],
) {
    return record.storageKey && record.storageKey !== source.localKey ? record.storageKey : undefined;
}

function sameSourceAtKey(
    binding: CanvasCloudMediaLedgerBinding,
    source: Awaited<ReturnType<typeof resolveCanvasCloudMedia>>["sources"][number],
    localKey: string,
) {
    return binding.localKey === localKey && binding.fingerprint === source.fingerprint
        && binding.mediaKind === source.mediaKind && binding.contentType === source.contentType;
}

function equivalentBindingMediaIds(left: CanvasCloudMediaLedgerBinding, right: CanvasCloudMediaLedgerBinding) {
    const alias = `upload:${left.uploadId}`;
    const leftPhysical = left.mediaId && left.mediaId !== alias ? left.mediaId : undefined;
    const rightPhysical = right.mediaId && right.mediaId !== alias ? right.mediaId : undefined;
    return !leftPhysical || !rightPhysical || leftPhysical === rightPhysical;
}

function preferredBindingMediaId(left: CanvasCloudMediaLedgerBinding, right?: CanvasCloudMediaLedgerBinding) {
    const alias = `upload:${left.uploadId}`;
    const physical = [left.mediaId, right?.mediaId].find((mediaId) => mediaId && mediaId !== alias);
    return physical || left.mediaId || right?.mediaId;
}

function decodeNodeId(encoded: string, localProjectId: string) {
    try {
        const value: unknown = JSON.parse(encoded);
        return Array.isArray(value) && value.length === 2 && value[0] === localProjectId && typeof value[1] === "string" ? [value[1]] : [];
    } catch {
        return [];
    }
}

function nodeUsesRecord(node: CanvasNodeData, recordId: string) {
    return canvasNodeUsesGenerationHistoryRecord(node, recordId);
}

function positiveMetadata(record: GenerationHistoryRecord) {
    return Object.fromEntries(
        ["width", "height", "bytes", "durationMs"].flatMap((key) => {
            const value = record[key as keyof GenerationHistoryRecord];
            return nonNegativeNumber(value) !== undefined ? [[key, value]] : [];
        }),
    );
}

function positiveNumber(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function nonNegativeNumber(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function requireIdentifier(value: string) {
    if (!value || Array.from(value).length > 128 || /[\s\u0000-\u001f\u007f]/u.test(value) || /^(?:data:|blob:|https?:)/iu.test(value)) {
        throw codedError("HISTORY_IDENTITY_INVALID");
    }
    return value;
}

function requireBoundedText(value: string, max: number, allowEmpty = false) {
    if (typeof value !== "string" || (!allowEmpty && !value) || Array.from(value).length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw codedError("HISTORY_IDENTITY_INVALID");
    return value;
}

function requireDate(value: string) {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) throw codedError("HISTORY_DATE_INVALID");
    return new Date(parsed).toISOString();
}

function requireDetachedDate(value: string, now: number) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) throw codedError("HISTORY_DATE_INVALID");
    const normalized = requireDate(value);
    if (normalized !== value || Date.parse(value) > now) throw codedError("HISTORY_DATE_INVALID");
    return value;
}

function writeBodyBytes(records: readonly CloudGenerationHistoryWrite[]) {
    return new TextEncoder().encode(JSON.stringify({ records })).byteLength;
}

function browserLocks() {
    return typeof navigator === "undefined" ? undefined : (navigator.locks as CloudSyncLockManager | undefined);
}

function stopError(error: unknown) {
    const code = errorCode(error);
    const status = error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : undefined;
    return code === "SYNC_STOPPED" || code === "CANVAS_EDITOR_LOST" || status === 401 || status === 403;
}

function isolateBatchError(error: unknown) {
    const status = error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : undefined;
    return status === 400 || status === 409 || status === 413;
}

function terminalFailure(code: string) {
    return code === "CANVAS_GENERATION_RESULT_DELETED" || code === "CANVAS_GENERATION_RESULT_DETACHED" || code === "CLOUD_HISTORY_IDENTITY_CONFLICT";
}

function codedError(code: string) {
    return Object.assign(new Error(code), { code });
}
