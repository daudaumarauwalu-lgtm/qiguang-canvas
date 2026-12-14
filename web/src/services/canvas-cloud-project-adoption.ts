import { canvasCloudSyncIdentityKey, createCanvasCloudSyncLedgerRepository, type CanvasCloudSyncLedgerRepository } from "@/services/canvas-cloud-sync-ledger";
import type { CanvasCloudDocument, CanvasCloudLocalSnapshot } from "@/types/canvas-cloud";
import type { CanvasCloudMediaLedgerBinding, CanvasCloudSyncLedger } from "@/types/canvas-cloud-sync";

type LockManager = { request<T>(name: string, callback: () => Promise<T>): Promise<T> };

export type CanvasCloudProjectAdoptionInput = {
    userId: string;
    localProjectId: string;
    cloudProjectId: string;
    revision: string;
    expectedRevision?: string;
    clientCreateId: string;
    mediaBindings: Record<string, CanvasCloudMediaLedgerBinding>;
    snapshot?: CanvasCloudLocalSnapshot;
    baseline?: { document: CanvasCloudDocument; projectedDocument: CanvasCloudDocument; snapshot: CanvasCloudLocalSnapshot };
    commitCanonical?: (finalizeLedger: () => Promise<void>) => Promise<void>;
};

export async function adoptCanvasCloudProject(input: CanvasCloudProjectAdoptionInput, dependencies: { ledger?: CanvasCloudSyncLedgerRepository; locks?: LockManager } = {}) {
    const ledger = dependencies.ledger || createCanvasCloudSyncLedgerRepository();
    const identity = canvasCloudSyncIdentityKey(input.userId, input.localProjectId);
    // Replace old draft receipts with the just-loaded cloud/local pair. The first
    // edit after opening must use property updates too, not the legacy full save.
    const baseline = input.baseline ? {
        confirmedDocument: structuredClone(input.baseline.document),
        projectedDocument: structuredClone(input.baseline.projectedDocument),
        confirmedName: input.baseline.snapshot.title,
        savedSnapshot: { queueId: `cloud-adoption:${input.revision}`, snapshot: structuredClone(input.baseline.snapshot) },
    } : {};
    const seedMissingBaseline = async (current: CanvasCloudSyncLedger) => {
        if (!input.baseline || (current.confirmedDocument && current.projectedDocument && current.savedSnapshot)) return current;
        const refreshed = { ...current, ...baseline };
        await ledger.put(refreshed);
        return refreshed;
    };
    const readAndWrite = async (operation: (current: CanvasCloudSyncLedger | null) => Promise<CanvasCloudSyncLedger>) => {
        const current = await ledger.get(input.userId, input.localProjectId);
        return operation(current);
    };
    const locks = dependencies.locks ?? (typeof navigator === "undefined" ? undefined : navigator.locks as unknown as LockManager | undefined);
    const withLedger = <T>(operation: () => Promise<T>) => locks ? locks.request(`infinite-canvas:canvas-cloud-sync:ledger:${identity}`, operation) : operation();
    const withRunner = <T>(operation: () => Promise<T>) => locks ? locks.request(`infinite-canvas:canvas-cloud-sync:runner:${identity}`, operation) : operation();

    if (input.commitCanonical) {
        const prepared = await withRunner(() => withLedger(() => readAndWrite(async (current) => {
            // A full canonical restore establishes a fresh local/cloud pair even
            // at the same revision. An older complete receipt can still describe
            // pre-restore edit clocks (for example delete followed by undo).
            // Use the existing replacement fence/finalization, never repair the
            // receipt before the canonical document has actually been adopted.
            if (current?.cloudProjectId === input.cloudProjectId && current.confirmedRevision === input.revision && current.state === "synced" && !input.baseline) return current;
            if (input.expectedRevision === undefined || !input.snapshot || current?.active
                || (current && (current.cloudProjectId !== input.cloudProjectId || current.confirmedRevision !== input.expectedRevision))) {
                throw adoptionConflict();
            }
            const base: CanvasCloudSyncLedger = current || {
                version: 1,
                userId: input.userId,
                localProjectId: input.localProjectId,
                clientCreateId: input.clientCreateId,
                state: "synced",
                cloudProjectId: input.cloudProjectId,
                confirmedRevision: input.expectedRevision,
                mediaBindings: {},
            };
            const workingSnapshot = base.latestQueuedSnapshot || base.workingSnapshot || {
                queueId: `cloud-adoption:${input.revision}`,
                snapshot: structuredClone(input.snapshot),
            };
            const fenced: CanvasCloudSyncLedger = {
                ...base,
                state: "conflict",
                active: undefined,
                workingSnapshot,
                latestQueuedSnapshot: undefined,
                blockedReason: undefined,
                remoteRevision: input.revision,
            };
            await ledger.put(fenced);
            return fenced;
        })));
        if (prepared.confirmedRevision === input.revision && prepared.state === "synced") {
            await input.commitCanonical(async () => undefined);
            return prepared;
        }

        let finalized: CanvasCloudSyncLedger | undefined;
        await input.commitCanonical(async () => {
            finalized = await withLedger(() => readAndWrite(async (current) => {
                if (!current || current.cloudProjectId !== input.cloudProjectId || current.confirmedRevision !== input.expectedRevision
                    || current.state !== "conflict" || current.remoteRevision !== input.revision || current.active) throw adoptionConflict();
                const refreshed: CanvasCloudSyncLedger = {
                    ...current,
                    state: "synced",
                    confirmedRevision: input.revision,
                    // Canonical replacement establishes a new local baseline.
                    // Previous receipts describe the draft before replacement;
                    // rebasing a fresh edit against them would resurrect it.
                    confirmedDocument: undefined,
                    projectedDocument: undefined,
                    savedSnapshot: undefined,
                    confirmedName: undefined,
                    archivedDraftRevision: undefined,
                    ...baseline,
                    mediaBindings: structuredClone(input.mediaBindings),
                    retiredMediaBindings: {
                        ...current.retiredMediaBindings,
                        ...Object.fromEntries(Object.values(current.mediaBindings).flatMap(binding =>
                            binding.mediaId && binding.fingerprint ? [[binding.mediaId, { ...binding, mediaId: binding.mediaId, reclaimable: false }]] : [])),
                    },
                    active: undefined,
                    workingSnapshot: undefined,
                    latestQueuedSnapshot: undefined,
                    blockedReason: undefined,
                    remoteRevision: undefined,
                };
                await ledger.put(refreshed);
                return refreshed;
            }));
        });
        if (!finalized) throw adoptionConflict();
        return finalized;
    }

    const operation = () => readAndWrite(async (current) => {
        if (current) {
            if (current.cloudProjectId === input.cloudProjectId && current.confirmedRevision === input.revision && current.state === "synced") return seedMissingBaseline(current);
            throw adoptionConflict();
        }
        const adopted: CanvasCloudSyncLedger = {
            version: 1,
            userId: input.userId,
            localProjectId: input.localProjectId,
            clientCreateId: input.clientCreateId,
            state: "synced",
            cloudProjectId: input.cloudProjectId,
            confirmedRevision: input.revision,
            mediaBindings: structuredClone(input.mediaBindings),
            ...baseline,
        };
        await ledger.put(adopted);
        return adopted;
    });
    return withRunner(() => withLedger(operation));
}

function adoptionConflict() {
    return Object.assign(new Error("本机画布已有不同的云同步身份，未覆盖现有内容"), { code: "CANVAS_CLOUD_ADOPTION_CONFLICT" });
}
