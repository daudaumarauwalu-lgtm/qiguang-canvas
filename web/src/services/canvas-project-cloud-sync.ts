import { canvasGenerationKind } from "@/lib/canvas/canvas-generation-target-kind";
import { canvasSaveDiagnostic, type CanvasSaveDiagnostic } from "@/lib/canvas/canvas-save-diagnostic";
import { projectCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-document";
import { collectSourceRequests, resolveCanvasCloudMedia, resolvePlannedCanvasCloudMediaSource } from "@/lib/canvas/canvas-cloud-media-resolver";
import { planCanvasCloudMedia, recoverCanvasCloudMediaAliases } from "@/lib/canvas/canvas-cloud-media-plan";
import { canvasMediaBindingEvidence } from "@/lib/canvas/canvas-media-binding-evidence";
import { createCanvasPropertyUpdate, type CanvasPropertyUpdate } from "@/lib/canvas/canvas-cloud-property-update";
import { rebaseCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-rebase";
import { randomId } from "@/lib/utils";
import { canvasSaveContent, canvasSaveContentFingerprint } from "./canvas-save-content";
import { confirmedMediaAliases, normalizeMediaAliases } from "./canvas-cloud-media-aliases";
import { canvasDiagnosticErrorDetails } from "@/services/canvas-change-diagnostics";
import { beginCanvasSaveTiming, timeCanvasSave } from "./canvas-save-timing";
import {
    canvasProjectMediaContentPath,
    isCanvasProjectMediaAvailable,
    getCanvasProjectMediaMetadata,
    uploadCanvasProjectMedia,
    importCanvasProjectMedia,
} from "@/services/api/canvas-project-media";
import { createCanvasProject, getCanvasProject, saveCanvasProject } from "@/services/api/canvas-projects";
import { canvasCloudProjectOpenLockName, canvasCloudSyncIdentityKey, createCanvasCloudSyncLedgerRepository, type CanvasCloudSyncLedgerRepository } from "@/services/canvas-cloud-sync-ledger";
import { canvasCloudMediaRetentionIdentity } from "@/services/canvas-cloud-media-retention";
import { canvasCloudMediaStorageKey, parseCanvasCloudMediaStorageKey, canvasSharedFileContentPath, isCanvasCloudMediaContentPath } from "@/services/canvas-cloud-media-identity";
import {
    cloudBlockedReason,
    cloudErrorCode,
    cloudErrorRevision,
    cloudErrorStatus,
    cloudSyncSummary,
    confirmedCloudMediaBindings,
    documentMediaIds,
    isUnknownCloudMutationOutcome,
    mergeCanvasChangeContexts,
    mediaTransferNeedsUserRetry,
    normalizeCanvasCloudProjectName,
    unauthenticatedCloudSyncResult,
} from "@/services/canvas-project-cloud-sync-state";
import type { CanvasCloudDocument, CanvasCloudDocumentProjection, CanvasCloudLocalSnapshot, CanvasCloudMedia, CanvasCloudMediaBindings } from "@/types/canvas-cloud";
import type { CanvasChangeContext, CanvasDiagnostic } from "@/types/canvas-change-records";
import type {
    CanvasCloudMediaLedgerBinding,
    CanvasCloudMediaTransfer,
    CanvasCloudSummary,
    CanvasCloudSyncAttemptResult,
    CanvasCloudSyncBlockedReason,
    CanvasCloudSyncLedger,
    CanvasCloudSyncSession,
    CanvasGenerationSaveTarget,
} from "@/types/canvas-cloud-sync";

type CloudProject = { id: string; name: string; revision: string; document: CanvasCloudDocument; archivedDraftRevision?: string };
type CloudMedia = { id: string; fileReference?: string; projectId: string; mediaKind: "image" | "video" | "audio"; contentType: string; sha256?: string };
type SyncApi = {
    importMedia?: typeof importCanvasProjectMedia;
    createProject(input: { clientCreateId: string; name: string; document: CanvasCloudDocument }): Promise<CloudProject>;
    getProject(projectId: string): Promise<CloudProject>;
    saveProject(projectId: string, input: { baseRevision: string; name: string; document: CanvasCloudDocument; changeContext?: CanvasChangeContext; merge?: true }, timingProjectId?: string): Promise<CloudProject>;
    uploadMedia(projectId: string, blob: Blob, input: { accountId?: string; fingerprint?: string; uploadId: string; mediaKind: "image" | "video" | "audio"; contentType: string; onProgress?: (percent: number) => void }): Promise<CloudMedia>;
    isMediaAvailable?(projectId: string, mediaId: string): Promise<boolean>;
    getMediaMetadata?(projectId: string, mediaId: string): Promise<CanvasCloudMedia>;
};

type SyncDependencies = {
    onMediaState?: (ledger: CanvasCloudSyncLedger) => void;
    onMediaProgress?: (identity: { userId: string; localProjectId: string }, localKey: string, percent: number) => void;
    ledger?: CanvasCloudSyncLedgerRepository;
    api?: SyncApi;
    locks?: CloudSyncLockManager;
    resolveMedia?: typeof resolveCanvasCloudMedia;
    planMedia?: typeof planCanvasCloudMedia;
    resolvePlannedMedia?: typeof resolvePlannedCanvasCloudMediaSource;
    projectDocument?: (snapshot: CanvasCloudLocalSnapshot, bindings?: CanvasCloudMediaBindings) => CanvasCloudDocumentProjection;
    makeId?: () => string;
    isIdentityCurrent?: (identity: { userId: string; localProjectId: string }) => boolean;
    onSummary?: (localProjectId: string, summary: CanvasCloudSummary) => void;
    onDiagnostic?: (localProjectId: string, userId: string, diagnostic?: CanvasSaveDiagnostic) => void;
    onEvent?: (localProjectId: string, userId: string, event: CanvasDiagnostic & { context?: CanvasChangeContext; outcome: "started" | "completed" | "failed" }) => void;
    onConfirmedSnapshot?: (localProjectId: string, userId: string, snapshot: CanvasCloudLocalSnapshot, sourceContentFingerprint?: string) => void | Promise<void>;
    onSavedProject?: (localProjectId: string, userId: string, project: CloudProject, snapshot: CanvasCloudLocalSnapshot, ledger: CanvasCloudSyncLedger, sourceContentFingerprint?: string) => void | Promise<void>;
};

type SyncInput = { session: CanvasCloudSyncSession; localProjectId: string; retryBlockedMedia?: boolean; requiredGeneration?: CanvasGenerationSaveTarget; signal?: AbortSignal };
type ConfirmedSnapshotInput = SyncInput & { snapshot: CanvasCloudLocalSnapshot; cloudProjectId: string; revision: string;
    requireCompleteMedia?: boolean; onRejected?: (code: string, field?: string) => void };
type EnqueueInput = SyncInput & { snapshot: CanvasCloudLocalSnapshot; expectedCloudProjectId?: string; changeContext?: CanvasChangeContext };
type RegisterMediaInput = SyncInput & {
    cloudProjectId: string;
    localKey: string;
    media: CanvasCloudMedia;
    uploadId: string;
};
type ResolvedMediaSource = Awaited<ReturnType<typeof resolveCanvasCloudMedia>>["sources"][number];
type Executor = { runner?: Promise<void>; mediaRunner?: Promise<void>; mediaWakeRequested?: boolean; conflictPublication?: Promise<void>; write: Promise<void> };
type CloudSyncLockManager = { request<T>(name: string, callback: () => Promise<T>): Promise<T> };
type MediaResolutionRound = {
    queueId?: string;
    sources: Map<string, ResolvedMediaSource>;
    bindingRecoveryQueueId?: string;
};
const defaultApi: SyncApi = {
    importMedia: importCanvasProjectMedia,
    createProject: createCanvasProject,
    getProject: getCanvasProject,
    saveProject: saveCanvasProject,
    uploadMedia: uploadCanvasProjectMedia,
    isMediaAvailable: isCanvasProjectMediaAvailable,
    getMediaMetadata: getCanvasProjectMediaMetadata,
};
export function createCanvasProjectCloudSyncCoordinator(dependencies: SyncDependencies = {}) {
    const ledgerRepository = dependencies.ledger || createCanvasCloudSyncLedgerRepository();
    const api = dependencies.api || defaultApi;
    const resolveMedia = dependencies.resolveMedia || resolveCanvasCloudMedia;
    const planMedia = dependencies.planMedia || planCanvasCloudMedia;
    const resolvePlannedMedia = dependencies.resolvePlannedMedia || resolvePlannedCanvasCloudMediaSource;
    const projectDocument = dependencies.projectDocument || projectCanvasCloudDocument;
    const makeId = dependencies.makeId || randomId;
    // The fallback preserves non-browser tests and legacy callers. Cross-tab ledger atomicity exists only when Web Locks are available.
    const locks = dependencies.locks ?? (typeof navigator === "undefined" ? undefined : (navigator.locks as CloudSyncLockManager | undefined));
    const executors = new Map<string, Executor>();
    const reportedLedgerFailures = new WeakSet<object>();
    // Transient listeners on the existing durable save path, not another queue.
    const receiptListeners = new Map<string, Set<(ledger: CanvasCloudSyncLedger) => void>>();
    const mediaWaiters = new Map<string, Set<(transfer: CanvasCloudMediaTransfer) => boolean>>();

    async function queue(input: EnqueueInput): Promise<void> {
        const identity = authenticatedIdentity(input);
        if (!identity) return;
        const { userId, localProjectId } = identity;
        const endQueue = beginCanvasSaveTiming(localProjectId, "queue-write");
        try {
            // Reload recovery and an immediate Save can submit the same body.
            // Only unattributed observations may reuse pending work: a real edit
            // must retain its new provenance even when it returns to old text.
            const observationOnly = !input.changeContext || (input.changeContext.sources.every(source => source === "unknown") && !input.changeContext.operations?.length);
            const snapshot = observationOnly ? structuredClone(input.snapshot) : input.snapshot;
            const content = observationOnly ? canvasSaveContent(snapshot) : undefined;
            let reusedPending = false;
            await mutate(identity, async (current) => {
                if (input.expectedCloudProjectId && current?.cloudProjectId !== input.expectedCloudProjectId) throw cloudAdoptionRequired();
                // Register this mutation before yielding to hashing. Otherwise
                // a smaller newer snapshot could enter the queue first and then
                // be replaced by the older request when its digest finishes.
                const fingerprint = content === undefined ? undefined : await canvasSaveContentFingerprint(content);
                const ledger = current || newLedger(userId, localProjectId, makeId());
                // Prefer the newest queued body. Reusing an older working body
                // while a different newer edit waits would lose an undo/revert.
                const pending = ledger.latestQueuedSnapshot || ledger.workingSnapshot;
                if (content !== undefined && (ledger.state === "pending" || ledger.state === "syncing") && pending
                    && (pending.sourceContentFingerprint ? pending.sourceContentFingerprint === fingerprint : canvasSaveContent(pending.snapshot) === content)) {
                    reusedPending = true;
                    return ledger;
                }
                const paused = ledger.state === "conflict";
                const replaceRejectedWorking = !paused && !ledger.active && (ledger.state === "blocked" || waitingForImport(ledger));
                // 被替换的队列条目（以及被放弃的 rejected working）承载的来源仍在这份更新的
                // 快照里；只能在这一处持久账本上合并，跨刷新后内存里已经没有这些来源。
                const droppedSnapshots = [ledger.latestQueuedSnapshot, replaceRejectedWorking ? ledger.workingSnapshot : undefined]
                    .filter((snapshot): snapshot is NonNullable<typeof snapshot> => Boolean(snapshot));
                let changeContext = input.changeContext;
                for (const snapshot of droppedSnapshots) {
                    const dropped = snapshot.changeContext;
                    if (!dropped) continue;
                    changeContext = changeContext ? mergeCanvasChangeContexts(dropped, changeContext, makeId) : dropped;
                }
                // 旧快照（或这份新快照）没有可核对的来源时，不声称完整：内容仍在，但来源未知。
                const sourcesUnspecified = droppedSnapshots.some((snapshot) => !snapshot.changeContext) || (droppedSnapshots.length > 0 && !input.changeContext);
                if (sourcesUnspecified) {
                    const sources = [...(changeContext?.sources || [])];
                    if (!sources.includes("unknown")) sources.push("unknown");
                    changeContext = { ...changeContext, batchId: makeId(), sources, complete: false };
                }
                return {
                    ...ledger,
                    state: paused ? "conflict" : ledger.active || (ledger.workingSnapshot && !replaceRejectedWorking) ? "syncing" : "pending",
                    blockedReason: paused ? ledger.blockedReason : undefined,
                    remoteRevision: paused ? ledger.remoteRevision : undefined,
                    workingSnapshot: replaceRejectedWorking ? undefined : ledger.workingSnapshot,
                    latestQueuedSnapshot: { queueId: makeId(), snapshot: structuredClone(snapshot), ...(fingerprint ? { sourceContentFingerprint: fingerprint } : {}), ...(changeContext ? { changeContext: structuredClone(changeContext) } : {}) },
                };
            });
            if (reusedPending) { endQueue(); return; }
            const queued = await read(identity);
            emit(queued);
            observe(identity, { category: "sync", event: "queued", outcome: "completed", queueId: queued?.latestQueuedSnapshot?.queueId });
            if (input.changeContext?.sources.length) observe(identity, { category: "operation", event: "document_change", outcome: "completed", context: input.changeContext, queueId: queued?.latestQueuedSnapshot?.queueId });
            endQueue();
        } catch (error) { endQueue("failed"); reportDiagnostic(identity, error, "local", "LOCAL_QUEUE_FAILED"); throw error; }
    }

    async function enqueue(input: EnqueueInput): Promise<CanvasCloudSyncAttemptResult> {
        await queue(input);
        return drainPending(input);
    }

    async function drainPending(input: SyncInput): Promise<CanvasCloudSyncAttemptResult> {
        const identity = authenticatedIdentity(input);
        if (!identity) return unauthenticatedCloudSyncResult(input.session.status);
        let current = await readSettled(identity);
        // A cloud adoption can install its fence while the first read returns.
        // Keep the existing second settled observation before a no-work return.
        if (!input.requiredGeneration && current?.state === "synced") current = await readSettled(identity);
        if (!current) return { userId: identity.userId, state: "local" };
        if (input.retryBlockedMedia && current.state !== "conflict" && current.state !== "blocked"
            && retryableTransfers(current).length) {
            await mutate(identity, latest => {
                if (!latest || latest.state === "conflict" || latest.state === "blocked" || !latest.mediaTransfers) return latest;
                const retryable = retryableTransfers(latest);
                if (!retryable.length) return latest;
                const mediaTransfers = { ...latest.mediaTransfers };
                for (const [key, transfer] of retryable) mediaTransfers[key] = { ...transfer, error: undefined };
                return { ...latest, mediaTransfers };
            });
            current = await readSettled(identity);
        }
        if (!current) return { userId: identity.userId, state: "local" };
        if (current.state === "blocked" || current.state === "conflict") return cloudSyncSummary(current);
        // The strict ledger decoder guarantees synced has no active/working/
        // queued document. No-op Save must not rewrite and repeatedly decode it.
        // A live runner and generation-specific confirmation retain their waits.
        if (!input.requiredGeneration && current.state === "synced" && !executorFor(identity).runner) {
            if (hasPendingMediaTransfers(current)) startMediaTransfers(identity);
            return cloudSyncSummary(current);
        }
        return input.requiredGeneration ? settleGeneration(identity, input) : settle(identity);
    }

    async function settleGeneration(identity: Identity, input: SyncInput): Promise<CanvasCloudSyncAttemptResult> {
        input.signal?.throwIfAborted();
        const target = input.requiredGeneration!;
        const key = identityKey(identity);
        let observe!: (ledger: CanvasCloudSyncLedger) => void;
        let abort!: () => void;
        const receipt = new Promise<CanvasCloudSyncAttemptResult>((resolve, reject) => {
            observe = ledger => {
                if (!isIdentityCurrent(identity)) return;
                if (ledger.state === "blocked" || ledger.state === "conflict") {
                    resolve(cloudSyncSummary(ledger));
                    return;
                }
                const node = ledger.confirmedDocument?.nodes.find(node => node.id === target.nodeId && canvasGenerationKind(node.type) === target.kind);
                const data = node?.data as { generationCards?: Array<{ id: string; taskId?: string; kind: string }>; deletedGenerationCardIds?: string[] } | undefined;
                if (ledger.cloudProjectId && ledger.confirmedRevision && data?.generationCards?.some(card =>
                    card.taskId === target.taskId && card.kind === target.kind && !data.deletedGenerationCardIds?.includes(card.id))) {
                    resolve({ ...cloudSyncSummary(ledger), confirmedGeneration: { ...target } });
                }
            };
            abort = () => reject(input.signal?.reason || new Error("生成已取消"));
        });
        const listeners = receiptListeners.get(key) || new Set();
        listeners.add(observe);
        receiptListeners.set(key, listeners);
        input.signal?.addEventListener("abort", abort, { once: true });
        try {
            // The original runner keeps saving newer edits after this receipt is
            // delivered. Cancellation only releases this waiter, never the queue.
            return await Promise.race([receipt, (async () => {
                const current = await readSettled(identity);
                if (current) observe(current);
                return settle(identity);
            })()]);
        } finally {
            input.signal?.removeEventListener("abort", abort);
            listeners.delete(observe);
            if (!listeners.size) receiptListeners.delete(key);
        }
    }

    /** Observe only the requested original's durable receipt. The existing runner owns uploads. */
    async function waitForMedia(input: SyncInput & { localKey?: string; content?: string; wake?: () => Promise<unknown>; signal: AbortSignal }): Promise<{ projectId: string; mediaId: string }> {
        input.signal.throwIfAborted();
        const identity = authenticatedIdentity(input);
        if (!identity || !isIdentityCurrent(identity)) throw new Error("登录状态已变化，请重新选择参考视频");
        const key = identityKey(identity);
        const matches = (transfer: CanvasCloudMediaTransfer) => input.localKey ? transfer.plan.localKey === input.localKey
            : Boolean(input.content && transfer.plan.mediaKind === "video" && transfer.plan.content === input.content);
        let observe!: (ledger: CanvasCloudSyncLedger) => void;
        let abort!: () => void;
        let fail!: (error: unknown) => void;
        let wakeComplete = !input.wake;
        let finished = false;
        const receipt = new Promise<{ projectId: string; mediaId: string }>((resolve, reject) => {
            fail = error => { finished = true; reject(error); };
            observe = ledger => {
                if (finished) return;
                if (!isIdentityCurrent(identity)) return fail(new Error("登录状态已变化，请重新选择参考视频"));
                const binding = input.localKey ? ledger.mediaBindings[input.localKey] : undefined;
                const candidates = Object.values(ledger.mediaTransfers || {}).filter(matches);
                if (candidates.length > 1) return fail(new Error("参考视频来源不明确，请重新选择素材；尚未提交生成"));
                const transfer = candidates[0];
                const mediaId = transfer?.physicalMediaId || (binding?.mediaId?.startsWith("file:") ? binding.mediaId : undefined);
                if (ledger.cloudProjectId && mediaId && !transfer?.error) { finished = true; return resolve({ projectId: ledger.cloudProjectId, mediaId }); }
                if (transfer?.error || ledger.state === "blocked" || ledger.state === "conflict") {
                    return fail(new Error(transfer?.error === "MEDIA_UPLOAD_TOO_LARGE"
                        ? "参考视频超过单文件上传限制，请压缩或裁剪后重新上传；尚未提交生成"
                        : "参考视频尚未上传成功，请在上传列表处理失败项后重试；尚未提交生成"));
                }
                if (!transfer && wakeComplete) fail(new Error("找不到参考视频的上传记录，请重新选择素材；尚未提交生成"));
            };
            abort = () => fail(input.signal.reason);
        });
        const listeners = receiptListeners.get(key) || new Set();
        listeners.add(observe);
        receiptListeners.set(key, listeners);
        const waiters = mediaWaiters.get(key) || new Set();
        waiters.add(matches);
        mediaWaiters.set(key, waiters);
        input.signal.addEventListener("abort", abort, { once: true });
        try {
            const readReceipt = () => finished ? Promise.resolve() : readSettled(identity).then(ledger => {
                if (finished) return;
                if (ledger) observe(ledger);
                else if (wakeComplete) fail(new Error("参考视频尚未保存，请稍后重试"));
            }, fail);
            void readReceipt().then(async () => {
                if (finished || !input.wake) return;
                await input.wake();
                wakeComplete = true;
                await readReceipt();
            }).catch(fail);
            if (input.signal.aborted) abort();
            return await receipt;
        } finally {
            finished = true;
            input.signal.removeEventListener("abort", abort);
            listeners.delete(observe);
            if (!listeners.size) receiptListeners.delete(key);
            waiters.delete(matches);
            if (!waiters.size) mediaWaiters.delete(key);
        }
    }

    async function recover(input: SyncInput): Promise<CanvasCloudSyncAttemptResult> {
        const identity = authenticatedIdentity(input);
        if (!identity) return unauthenticatedCloudSyncResult(input.session.status);
        let current = await readSettled(identity);
        if (current?.state === "synced") current = await readSettled(identity);
        if (!current) return { userId: identity.userId, state: "local" };
        if (current.state === "conflict") return cloudSyncSummary(current);
        const republishSavedReceipt = Boolean(current.savedSnapshot && !current.active && !current.workingSnapshot && !current.latestQueuedSnapshot);
        let settled: CanvasCloudSyncLedger | null = current;
        let result: CanvasCloudSyncAttemptResult;
        if (current.state === "synced" && !executorFor(identity).runner) {
            // Restore the existing receipt without manufacturing a new ledger
            // write or empty document runner. Pending originals remain owned by
            // the media runner, including originals outside the visible document.
            if (hasPendingMediaTransfers(current)) startMediaTransfers(identity);
            result = cloudSyncSummary(current);
        } else {
            await mutate(identity, (latest) => {
                // Adoption may have fenced the ledger after the first read. Only
                // its owner may remove that fence; a retry must not resume old work.
                if (!latest || latest.state === "conflict") return latest;
                const state = latest.active || latest.workingSnapshot ? "syncing" : latest.latestQueuedSnapshot ? "pending" : latest.cloudProjectId ? "synced" : "local";
                return { ...latest, state, blockedReason: undefined, remoteRevision: undefined };
            });
            result = await settle(identity);
            settled = await read(identity);
        }
        if (republishSavedReceipt && settled?.state === "synced" && settled.savedSnapshot && isIdentityCurrent(identity)) {
            const saved = settled.savedSnapshot;
            if (settled.confirmedDocument && settled.cloudProjectId && settled.confirmedRevision) await dependencies.onSavedProject?.(identity.localProjectId, identity.userId,
                { id: settled.cloudProjectId, name: settled.confirmedName || saved.snapshot.title, revision: settled.confirmedRevision, document: settled.confirmedDocument, archivedDraftRevision: settled.archivedDraftRevision }, saved.snapshot, settled, saved.sourceContentFingerprint);
            await timeCanvasSave(identity.localProjectId, "cloud-confirm", async () => {
                await dependencies.onConfirmedSnapshot?.(
                    identity.localProjectId,
                    identity.userId,
                    saved.snapshot,
                    saved.sourceContentFingerprint,
                );
            });
        }
        return result;
    }

    function transferScope(ledger: CanvasCloudSyncLedger) {
        const drafts = [ledger.workingSnapshot, ledger.latestQueuedSnapshot].filter(draft => draft !== undefined);
        const submitting = ledger.active && ledger.active.kind !== "upload" ? ledger.active.document : undefined;
        // Old ledgers without any document evidence keep their existing recovery path.
        if (!drafts.length && !submitting && !ledger.projectedDocument) return (_transfer: CanvasCloudMediaTransfer) => true;
        const ids = drafts.length ? new Set<string>() : documentMediaIds(ledger.projectedDocument);
        if (submitting) {
            for (const id of documentMediaIds(submitting)) ids.add(id);
        }
        const identities = new Set<string>();
        if (drafts.length) {
            const plans = Object.fromEntries(Object.entries(ledger.mediaTransfers || {}).map(([key, value]) => [key, value.plan]));
            for (const draft of drafts) {
                try {
                    const planned = planMedia(draft.snapshot, { cloudProjectId: ledger.cloudProjectId, plans, bindings: ledger.mediaBindings });
                    for (const upload of planned.uploads) identities.add(upload.identity);
                    for (const id of Object.values(planned.mediaIdsByLocalKey)) ids.add(id);
                } catch {
                    // Preparation reports the invalid draft. Only retry proven references in the meantime.
                    for (const id of documentMediaIds(ledger.projectedDocument)) ids.add(id);
                }
            }
        }
        const key = identityKey(ledger);
        return (transfer: CanvasCloudMediaTransfer) => identities.has(transfer.plan.identity)
            || ids.has(`upload:${transfer.plan.uploadId}`) || Boolean(transfer.cloudMediaId && ids.has(transfer.cloudMediaId))
            || Boolean(ledger.active?.kind === "upload" && ledger.active.uploadId === transfer.plan.uploadId)
            || [...(mediaWaiters.get(key) ?? [])].some(matches => matches(transfer));
    }

    function retryableTransfers(ledger: CanvasCloudSyncLedger) {
        const blocked = Object.entries(ledger.mediaTransfers || {}).filter(([, transfer]) => mediaTransferNeedsUserRetry(transfer.error));
        if (!blocked.length) return blocked;
        const needed = transferScope(ledger);
        return blocked.filter(([, transfer]) => needed(transfer));
    }

    function incompleteTransfers(ledger: CanvasCloudSyncLedger) {
        return Object.entries(ledger.mediaTransfers || {}).filter(([, transfer]) =>
            !transfer.physicalMediaId || transfer.checkedQueueId !== transfer.requestedQueueId);
    }

    function hasPendingMediaTransfers(ledger: CanvasCloudSyncLedger) {
        const pending = incompleteTransfers(ledger);
        if (!pending.length) return false;
        const needed = transferScope(ledger);
        return pending.some(([, transfer]) => needed(transfer));
    }

    /** Adds an immutable media binding, not a document revision. A long edit may
     * finish after unrelated node moves have saved newer revisions. */
    async function registerMedia(input: RegisterMediaInput) {
        const identity = authenticatedIdentity(input);
        if (!identity) throw cloudAdoptionRequired();
        const updated = await mutate(identity, (current) => {
            if (!current || current.cloudProjectId !== input.cloudProjectId
                || !current.confirmedRevision
                || current.state === "conflict") throw cloudAdoptionRequired();
            if (input.media.projectId !== input.cloudProjectId || !input.media.id
                || !/^[a-f0-9]{64}$/u.test(input.media.sha256)
                || input.localKey !== canvasCloudMediaStorageKey(input.media.mediaKind, input.cloudProjectId, input.media.id)) {
                throw new Error("视频剪辑结果身份无效");
            }
            return {
                ...current,
                mediaBindings: {
                    ...current.mediaBindings,
                    [input.localKey]: {
                        localKey: input.localKey,
                        fingerprint: input.media.sha256,
                        mediaKind: input.media.mediaKind,
                        contentType: input.media.contentType,
                        uploadId: input.uploadId,
                        mediaId: input.media.id,
                        sourceIdentities: [`cloudContentPath:${canvasProjectMediaContentPath(input.cloudProjectId, input.media.id)}`],
                        sourceIdentityComplete: true,
                    },
                },
            };
        });
        emit(updated);
    }

    async function settle(identity: Identity): Promise<CanvasCloudSyncAttemptResult> {
        const executor = executorFor(identity);
        while (true) {
            const hadRunner = Boolean(executor.runner);
            if (!executor.runner) {
                const mediaRound: MediaResolutionRound = { sources: new Map() };
                // Lock order is runner -> ledger; uploads never block durable queue writes.
                const lockEnd = beginCanvasSaveTiming(identity.localProjectId, "runner-lock");
                const runner = withLock(runnerLockName(identity), () => {
                    lockEnd();
                    return timeCanvasSave(identity.localProjectId, "drain", () => drain(identity, mediaRound));
                }).finally(() => {
                    lockEnd("failed");
                    mediaRound.sources.clear();
                    if (executor.runner === runner) executor.runner = undefined;
                });
                executor.runner = runner;
            }
            if (hadRunner) await timeCanvasSave(identity.localProjectId, "existing-runner", () => executor.runner!);
            else await executor.runner;
            const current = await readSettled(identity);
            if (!current) return { userId: identity.userId, state: "local" };
            if (current.state !== "blocked" && current.state !== "conflict" && waitingForImport(current)) {
                return { ...cloudSyncSummary(current), waitingForMediaImport: true };
            }
            if (current.latestQueuedSnapshot && current.state !== "blocked" && current.state !== "conflict") continue;
            startMediaTransfers(identity);
            return cloudSyncSummary(current);
        }
    }

    async function drain(identity: Identity, mediaRound: MediaResolutionRound) {
        while (true) {
            let current = await read(identity);
            if (!current) return;
            if (current.active) {
                if (!(await replayActive(identity, current, undefined, mediaRound))) return;
                continue;
            }
            if (current.state === "blocked" || current.state === "conflict") return;
            if (!current.workingSnapshot) {
                if (!current.latestQueuedSnapshot) {
                    return;
                }
                let prepared;
                try {
                    prepared = await prepareSnapshot(identity, current.latestQueuedSnapshot.queueId, current.latestQueuedSnapshot.snapshot);
                } catch (error) {
                    // Preserve the original pre-request failure; the caller must not erase it as a network error.
                    reportDiagnostic(identity, error, "document", "SAVE_PREPARATION_FAILED");
                    const diagnostic = canvasSaveDiagnostic(error, "document", "SAVE_PREPARATION_FAILED");
                    throw Object.assign(new Error("画布保存准备失败"), { cause: error, code: diagnostic.code, saveDiagnostic: diagnostic });
                }
                if (!prepared) continue;
                current = prepared;
            }
            if (current.active) continue;
            const stopped = await processWorkingSnapshot(identity, current, mediaRound);
            if (stopped) return;
        }
    }

    async function prepareSnapshot(identity: Identity, queueId: string, sourceSnapshot: CanvasCloudLocalSnapshot) {
        const sourceContentFingerprint = await canvasSaveContentFingerprint(canvasSaveContent(sourceSnapshot));
        const current = await read(identity);
        if (!current || current.latestQueuedSnapshot?.queueId !== queueId || !(await requestAllowed(identity))) return null;
        observe(identity, { category: "sync", event: "prepare", outcome: "started", queueId });
        const plan = planMedia(sourceSnapshot, {
            cloudProjectId: current.cloudProjectId,
            plans: Object.fromEntries(Object.entries(current.mediaTransfers || {}).map(([key, transfer]) => [key, transfer.plan])),
            bindings: current.mediaBindings,
            makeId,
        });
        const normalizedName = normalizeCanvasCloudProjectName(plan.snapshot.title);
        if (!normalizedName) { await blockQueued(identity, queueId, "CANVAS_INCOMPATIBLE"); return null; }
        plan.snapshot.title = normalizedName;
        const preflight = projectDocument(plan.snapshot, { mediaIdsByLocalKey: plan.mediaIdsByLocalKey, preservedCloudProjectId: current.cloudProjectId });
        if (!preflight.document) {
            reportDiagnostic(identity, preflight.diagnostics[0], "document", "CANVAS_INCOMPATIBLE", () => ({
                queueId, scope: "prepare_projection",
                bindingEvidence: canvasMediaBindingEvidence(plan.snapshot, preflight.diagnostics[0], plan.uploads, plan.mediaIdsByLocalKey),
            }));
            await blockQueued(identity, queueId, "CANVAS_INCOMPATIBLE");
            return null;
        }
        const prepared = await mutate(identity, latest => {
            if (!latest || latest.latestQueuedSnapshot?.queueId !== queueId) return latest;
            const mediaTransfers = { ...latest.mediaTransfers };
            let savedSourceDescriptors: Set<string> | undefined;
            const sourceDescriptor = (source: { mediaKind: string; storageKey?: string; content?: string; contentType?: string }) =>
                JSON.stringify([source.mediaKind, source.storageKey, source.content, source.contentType]);
            const wasSaved = (source: typeof plan.uploads[number]) => {
                if (!latest.savedSnapshot) return false;
                savedSourceDescriptors ??= new Set(collectSourceRequests(latest.savedSnapshot.snapshot).map(sourceDescriptor));
                return savedSourceDescriptors.has(sourceDescriptor(source));
            };
            for (const source of plan.uploads) {
                const binding = latest.mediaBindings[source.localKey];
                const previous = mediaTransfers[source.identity]
                    || (binding?.uploadId === source.uploadId ? {
                        plan: source, requestedQueueId: queueId, fingerprint: binding.fingerprint,
                        physicalMediaId: binding.mediaId,
                        checkedQueueId: wasSaved(source) ? latest.savedSnapshot?.queueId : undefined,
                    } : undefined);
                mediaTransfers[source.identity] = {
                    ...previous, plan: source,
                    requestedQueueId: source.requiresVerification || !previous?.physicalMediaId ? queueId : previous.requestedQueueId,
                };
            }
            const workingSnapshot = { ...latest.latestQueuedSnapshot, snapshot: plan.snapshot, sourceContentFingerprint };
            return { ...latest, state: "syncing", mediaTransfers, workingSnapshot, latestQueuedSnapshot: undefined,
                ...(!latest.cloudProjectId ? { active: { kind: "create", clientCreateId: latest.clientCreateId, name: plan.snapshot.title, document: { ...preflight.document!, nodes: [], edges: [] } } } : {}) };
        });
        emit(prepared);
        observe(identity, { category: "sync", event: "prepare", outcome: "completed", queueId });
        return prepared;
    }

    function waitingForImport(current: CanvasCloudSyncLedger) {
        if (!current.workingSnapshot) return false;
        // Imports attach an existing immutable file; unlike a new upload, their
        // random request ID is not a readable media alias. Keep this document
        // local until the durable attachment receipt supplies its stable ID.
        // The existing media runner owns retry and wakes this runner on success.
        const queueId = current.workingSnapshot.queueId;
        // Preparation stamps every unresolved source required by this exact snapshot.
        return Object.values(current.mediaTransfers || {}).some(transfer => transfer.requestedQueueId === queueId
            && transfer.plan.importSource && !transfer.cloudMediaId);
    }

    async function processWorkingSnapshot(identity: Identity, current: CanvasCloudSyncLedger, mediaRound: MediaResolutionRound) {
        if (!current.workingSnapshot || !current.cloudProjectId || !current.confirmedRevision) return true;
        if (waitingForImport(current)) {
            startMediaTransfers(identity);
            return true;
        }
        const mediaIdsByLocalKey = {
            ...confirmedCloudMediaBindings(current.mediaBindings).mediaIdsByLocalKey,
            ...Object.fromEntries(Object.values(current.mediaTransfers || {}).flatMap(transfer => {
                const plan = transfer.plan, mediaId = transfer.cloudMediaId || `upload:${plan.uploadId}`;
                const entries = [[plan.localKey, mediaId]];
                const source = parseCanvasCloudMediaStorageKey(plan.storageKey);
                // A previous reload may have preserved the failed upload alias
                // as a cloud key. Once its exact original is confirmed, replace
                // that alias in the existing document projection as well.
                if (source && source.projectId === current.cloudProjectId && source.mediaKind === plan.mediaKind
                    && canvasSharedFileContentPath(source.mediaId) && transfer.cloudMediaId === source.mediaId
                    && transfer.physicalMediaId === source.mediaId
                    && plan.content === canvasProjectMediaContentPath(source.projectId, source.mediaId)) {
                    entries.push([canvasCloudMediaStorageKey(plan.mediaKind, current.cloudProjectId!, `upload:${plan.uploadId}`), source.mediaId]);
                }
                return entries;
            })),
        };
        const projection = projectDocument(current.workingSnapshot.snapshot, { mediaIdsByLocalKey, preservedCloudProjectId: current.cloudProjectId });
        if (!projection.document) {
            reportDiagnostic(identity, projection.diagnostics[0], "document", "CANVAS_INCOMPATIBLE", () => ({
                queueId: current.workingSnapshot!.queueId, scope: "durable_projection",
                bindingEvidence: canvasMediaBindingEvidence(current.workingSnapshot!.snapshot, projection.diagnostics[0],
                    Object.values(current.mediaTransfers || {}).map(transfer => transfer.plan), mediaIdsByLocalKey),
            }));
            // No request is in flight here. Preserve queue/fingerprint/context;
            // retrying an unknown server mutation must always go through replayActive.
            const missing = projection.diagnostics.every(item => item.code === "MEDIA_BINDING_REQUIRED" && item.localKey)
                ? new Set(projection.diagnostics.map(item => item.localKey!)) : new Set<string>();
            const repaired = recoverCanvasCloudMediaAliases(current.workingSnapshot.snapshot,
                Object.values(current.mediaTransfers || {}).map(transfer => transfer.plan), missing);
            if (repaired && projectDocument(repaired, { mediaIdsByLocalKey, preservedCloudProjectId: current.cloudProjectId }).document) {
                let applied = false;
                await mutate(identity, latest => {
                    if (!latest || latest.active || latest.state === "conflict" || latest.state === "blocked"
                        || latest.workingSnapshot?.queueId !== current.workingSnapshot!.queueId) return latest;
                    applied = true;
                    return { ...latest, workingSnapshot: { ...latest.workingSnapshot, snapshot: repaired } };
                });
                if (applied) observe(identity, { category: "sync", event: "binding_recovered", outcome: "completed", queueId: current.workingSnapshot.queueId });
                return false;
            }
            await block(identity, "CANVAS_INCOMPATIBLE"); return true;
        }
        const localDocument = projection.document;
        let document = localDocument;
        let update: CanvasPropertyUpdate | undefined;
        try {
            if (current.projectedDocument && current.confirmedDocument && localDocument.editOrder) update = createCanvasPropertyUpdate(
                { name: current.savedSnapshot?.snapshot.title || current.workingSnapshot.snapshot.title, document: current.projectedDocument },
                { name: current.workingSnapshot.snapshot.title, document: localDocument },
                { name: current.confirmedName || current.workingSnapshot.snapshot.title, document: current.confirmedDocument },
            );
            // Pre-upgrade durable drafts and historical imports have no edit
            // evidence. Preserve their recovery path without inventing dates;
            // the server's legacy guard prevents replacing stamped newer fields.
            else if (current.projectedDocument && current.confirmedDocument) document = rebaseCanvasCloudDocument(current.projectedDocument, localDocument, current.confirmedDocument);
            if (update && !current.confirmedDocument?.sharedText && !localDocument.sharedText) update.sharedText = { initialize: true };
        } catch (error) {
            if (cloudErrorCode(error) !== "CANVAS_MERGE_CONFLICT") throw error;
            await storeConflict(identity, current.confirmedRevision);
            return true;
        }
        if (!(await requestAllowed(identity))) return true;
        const working = current.workingSnapshot;
        if (!current.active && current.state !== "conflict" && current.state !== "blocked"
            && current.savedSnapshot?.snapshot.title === working.snapshot.title
            && current.confirmedDocument && (update ? !update.edits.length && !update.observations.length && !update.sharedText : sameCloudDocument(current.confirmedDocument, document))) {
            let accepted = false;
            const updated = await mutate(identity, latest => {
                if (!latest || latest.active || latest.state === "conflict" || latest.state === "blocked"
                    || latest.confirmedRevision !== current.confirmedRevision
                    || latest.workingSnapshot?.queueId !== working.queueId
                    || latest.savedSnapshot?.snapshot.title !== working.snapshot.title
                    || !sameCloudDocument(latest.confirmedDocument, current.confirmedDocument)
                    || !sameCloudDocument(latest.projectedDocument, current.projectedDocument)) return latest;
                accepted = true;
                return {
                    ...latest,
                    projectedDocument: localDocument,
                    savedSnapshot: latest.workingSnapshot,
                    workingSnapshot: undefined,
                    state: latest.latestQueuedSnapshot ? "pending" : "synced",
                    blockedReason: undefined,
                    remoteRevision: undefined,
                };
            });
            if (!accepted) return true;
            emit(updated);
            try { if (isIdentityCurrent(identity)) dependencies.onDiagnostic?.(identity.localProjectId, identity.userId); } catch { /* Logging cannot change a confirmed save. */ }
            if (updated?.confirmedDocument && updated.cloudProjectId && updated.confirmedRevision && isIdentityCurrent(identity)) await dependencies.onSavedProject?.(identity.localProjectId, identity.userId,
                { id: updated.cloudProjectId, name: updated.confirmedName || working.snapshot.title, revision: updated.confirmedRevision, document: updated.confirmedDocument, archivedDraftRevision: updated.archivedDraftRevision }, working.snapshot, updated, working.sourceContentFingerprint);
            if (isIdentityCurrent(identity)) await timeCanvasSave(identity.localProjectId, "cloud-confirm", async () => {
                await dependencies.onConfirmedSnapshot?.(identity.localProjectId, identity.userId, working.snapshot, working.sourceContentFingerprint);
            });
            return false;
        }
        const active = { kind: "save" as const, baseRevision: current.confirmedRevision,
            name: current.savedSnapshot?.snapshot.title === current.workingSnapshot.snapshot.title ? current.confirmedName || current.workingSnapshot.snapshot.title : current.workingSnapshot.snapshot.title,
            document, localDocument: projection.document,
            ...(update ? { update } : {}),
            merge: true as const, changeContext: current.workingSnapshot.changeContext };
        const next = await mutate(identity, latest => latest && { ...latest, state: "syncing", active });
        return !next || !(await replayActive(identity, next, undefined, mediaRound));
    }

    function startMediaTransfers(identity: Identity) {
        const executor = executorFor(identity);
        if (executor.mediaRunner) { executor.mediaWakeRequested = true; return; }
        const runner = withLock(`${runnerLockName(identity)}:media`, async () => {
            const initial = await read(identity);
            if (!initial?.cloudProjectId || !isIdentityCurrent(identity)) return;
            // Completed immutable originals have nothing to do on this pass.
            // Do not read/decode the entire durable ledger again for every old
            // file: those reads share the lock needed by document/task saves.
            const pending = incompleteTransfers(initial);
            if (!pending.length) return;
            const initialScope = transferScope(initial);
            const scopedIdentities = pending.filter(([, transfer]) => initialScope(transfer)).map(([key]) => key);
            if (!scopedIdentities.length) return;
            const referenceSnapshot = initial.latestQueuedSnapshot || initial.workingSnapshot || initial.savedSnapshot;
            const referencePlan = referenceSnapshot && planMedia(referenceSnapshot.snapshot, {
                cloudProjectId: initial.cloudProjectId,
                plans: Object.fromEntries(Object.entries(initial.mediaTransfers || {}).map(([key, value]) => [key, value.plan])),
                bindings: initial.mediaBindings,
            });
            // A restored cloud reference owns its source. An old upload plan is
            // no longer evidence that the current document needs those local bytes.
            // Keep local uploads on their existing verification path, even when
            // another slot also references the same cloud alias.
            const cloudReferences = new Map(Object.entries(referencePlan?.mediaIdsByLocalKey || {}).flatMap(([key, id]) => {
                const parsed = parseCanvasCloudMediaStorageKey(key);
                return parsed && parsed.projectId === initial.cloudProjectId && parsed.mediaId === id
                    && !referencePlan?.uploads.some(upload => `upload:${upload.uploadId}` === id
                        || initial.mediaTransfers?.[upload.identity]?.cloudMediaId === id)
                    ? [[id, parsed.mediaKind] as const] : [];
            }));
            // One bounded pass per existing autosave retry. A failed source does
            // not prevent another source, or the separate document runner, progressing.
            for (const identityKey of scopedIdentities) {
                let current = await read(identity);
                const transfer = current?.mediaTransfers?.[identityKey];
                if (!current?.cloudProjectId || !transfer || !isIdentityCurrent(identity)) return;
                if (transfer.physicalMediaId && transfer.checkedQueueId === transfer.requestedQueueId) continue;
                const scopeChanged = current.latestQueuedSnapshot?.queueId !== initial.latestQueuedSnapshot?.queueId
                    || current.workingSnapshot?.queueId !== initial.workingSnapshot?.queueId
                    || current.savedSnapshot?.queueId !== initial.savedSnapshot?.queueId
                    || current.active?.kind !== initial.active?.kind || current.confirmedRevision !== initial.confirmedRevision;
                if (!(scopeChanged ? transferScope(current) : initialScope)(transfer)) continue;
                // Rechecking an unchanged missing original on every document edit
                // cannot repair it. Explicit retry clears this persisted error.
                let replacementSource: ResolvedMediaSource | undefined;
                let plan = transfer.plan;
                // Older clients queued an upload for an existing immutable file
                // because its project-scoped URL differed from the shared URL.
                // Repair that exact descriptor through the existing authorized,
                // idempotent import path, retaining its original upload identity.
                const retainedFile = parseCanvasCloudMediaStorageKey(plan.storageKey);
                const legacyFile = retainedFile && retainedFile.projectId === current.cloudProjectId
                    && retainedFile.mediaKind === plan.mediaKind && canvasSharedFileContentPath(retainedFile.mediaId)
                    && plan.content === canvasProjectMediaContentPath(retainedFile.projectId, retainedFile.mediaId)
                    && isCanvasCloudMediaContentPath(plan.storageKey, plan.content);
                if (legacyFile) plan = { ...plan, importSource: { kind: "canvas", projectId: retainedFile.projectId, mediaId: retainedFile.mediaId } };
                if (transfer.error === "MEDIA_UNREADABLE" && !legacyFile) continue;
                try {
                    const mediaId = transfer.cloudMediaId || `upload:${plan.uploadId}`;
                    const snapshot = current.latestQueuedSnapshot || current.workingSnapshot || current.savedSnapshot;
                    if (api.getMediaMetadata && current.cloudProjectId === initial.cloudProjectId
                        && snapshot?.queueId === referenceSnapshot?.queueId && cloudReferences.get(mediaId) === plan.mediaKind) {
                        let media: CanvasCloudMedia | undefined;
                        try { media = await api.getMediaMetadata(current.cloudProjectId, mediaId); }
                        catch (error) { if (cloudErrorStatus(error) !== 404) throw error; }
                        if (!isIdentityCurrent(identity)) return;
                        const afterLookup = await read(identity);
                        const afterSnapshot = afterLookup?.latestQueuedSnapshot || afterLookup?.workingSnapshot || afterLookup?.savedSnapshot;
                        if (afterLookup?.cloudProjectId !== current.cloudProjectId || afterSnapshot?.queueId !== referenceSnapshot?.queueId
                            || JSON.stringify(afterLookup?.mediaTransfers?.[identityKey]) !== JSON.stringify(transfer)) continue;
                        if (media) {
                            if (media.id !== mediaId || media.projectId !== current.cloudProjectId || media.mediaKind !== plan.mediaKind
                                || (transfer.fingerprint && transfer.fingerprint !== media.sha256)) {
                                throw Object.assign(new Error("云端素材身份与待确认记录不一致"), { code: "CANVAS_MEDIA_INVALID" });
                            }
                            await mutate(identity, latest => {
                                const live = latest?.mediaTransfers?.[identityKey];
                                const latestSnapshot = latest?.latestQueuedSnapshot || latest?.workingSnapshot || latest?.savedSnapshot;
                                if (!latest || !live || !isIdentityCurrent(identity) || latest.cloudProjectId !== media.projectId
                                    || latestSnapshot?.queueId !== referenceSnapshot?.queueId
                                    || JSON.stringify(live) !== JSON.stringify(transfer)) return latest;
                                return { ...latest, mediaTransfers: { ...latest.mediaTransfers, [identityKey]: {
                                    ...live, physicalMediaId: media.id, fingerprint: media.sha256,
                                    checkedQueueId: transfer.requestedQueueId, error: undefined,
                                } } };
                            });
                            emit(await read(identity));
                            continue;
                        }
                    }
                    if (mediaTransferNeedsUserRetry(transfer.error) && !(legacyFile && transfer.error === "MEDIA_UNREADABLE")) {
                        // An ordinary edit cannot repeat rejected bytes. A replaced
                        // local original has a new fingerprint and may use a fresh
                        // upload identity without waiting for an explicit retry.
                        if (!transfer.fingerprint || !["MEDIA_UPLOAD_TOO_LARGE", "MEDIA_PROJECT_QUOTA_EXCEEDED", "ACCOUNT_STORAGE_QUOTA_EXCEEDED", "REQUEST_TOO_LARGE"].includes(transfer.error!)) continue;
                        try { replacementSource = await resolvePlannedMedia(transfer.plan, undefined, { timingProjectId: identity.localProjectId }); }
                        catch { continue; }
                        if (replacementSource.fingerprint === transfer.fingerprint) continue;
                    }
                    if (plan.importSource) {
                        if (!api.importMedia) throw Object.assign(new Error("服务端素材导入暂不可用"), { code: "MEDIA_UNREADABLE" });
                        const imported = await api.importMedia(current.cloudProjectId, {
                            source: plan.importSource, uploadId: plan.uploadId, mediaKind: plan.mediaKind,
                        });
                        if (!isIdentityCurrent(identity)) return;
                        if (imported.projectId !== current.cloudProjectId || imported.mediaKind !== plan.mediaKind) {
                            throw Object.assign(new Error("素材导入回执不匹配"), { code: "REMOTE_INVALID" });
                        }
                        await mutate(identity, latest => {
                            const live = latest?.mediaTransfers?.[identityKey];
                            if (!latest || !live || live.plan.uploadId !== plan.uploadId || latest.cloudProjectId !== imported.projectId) return latest;
                            const snapshot = latest.latestQueuedSnapshot || latest.workingSnapshot || latest.savedSnapshot;
                            return { ...latest, mediaTransfers: { ...latest.mediaTransfers, [identityKey]: {
                                ...live, cloudMediaId: imported.id, physicalMediaId: imported.id,
                                fingerprint: imported.sha256, checkedQueueId: transfer.requestedQueueId, error: undefined,
                            } }, mediaBindings: { ...latest.mediaBindings, [plan.localKey]: {
                                localKey: plan.localKey, fingerprint: imported.sha256, mediaKind: plan.mediaKind,
                                contentType: imported.contentType, uploadId: plan.uploadId, mediaId: imported.id,
                                sourceIdentityComplete: true,
                                sourceIdentities: [plan.storageKey, plan.content].flatMap(value => {
                                    const retained = canvasCloudMediaRetentionIdentity(value);
                                    return retained ? [retained] : [];
                                }),
                            } }, ...(snapshot && !latest.latestQueuedSnapshot ? {
                                latestQueuedSnapshot: { ...snapshot, queueId: makeId() },
                                state: latest.state === "synced" ? "pending" : latest.state,
                            } : {}) };
                        });
                        emit(await read(identity));
                        continue;
                    }
                    const task = plan.generationTask;
                    const taskReference = task && `task:${task.taskId}:${task.ordinal}`;
                    let source: ResolvedMediaSource | undefined = replacementSource;
                    let taskMedia: CanvasCloudMedia | undefined;
                    if (taskReference && api.getMediaMetadata) {
                        try { taskMedia = await api.getMediaMetadata(current.cloudProjectId, taskReference); }
                        catch (error) { if (cloudErrorStatus(error) !== 404) throw error; }
                    }
                    if (taskMedia && (taskMedia.id !== taskReference || taskMedia.projectId !== current.cloudProjectId || taskMedia.mediaKind !== plan.mediaKind)) taskMedia = undefined;
                    // Uploads and generated results share one source read and one
                    // missing-cache recovery path. Direct task URLs need no local copy.
                    if (!source && (!taskMedia || plan.storageKey || !matchesTaskContent(plan.content, task!.taskId, task!.ordinal))) {
                        try { source = await resolvePlannedMedia(plan, undefined, { timingProjectId: identity.localProjectId }); }
                        catch (error) {
                            // Legacy receipts predate immutable local writes. A missing cache
                            // cannot revoke a proven cloud original, but a changed descriptor
                            // must not borrow that old receipt.
                            const binding = current.mediaBindings[plan.localKey];
                            // Early blob-derived receipts lack durable source lineage. An
                            // exact content-addressed key can still identify the old bytes,
                            // but only the server metadata below may confirm their survival.
                            const contentAddressedReceipt = plan.storageKey === plan.localKey
                                && plan.storageKey === `${plan.mediaKind}:cloud:${transfer.fingerprint}`
                                && /^[a-f0-9]{64}$/.test(transfer.fingerprint || "")
                                && (!plan.content || plan.content.startsWith("blob:"));
                            if (cloudErrorCode(error) !== "MEDIA_UNREADABLE" || !(error as { localSourceMissing?: boolean } | null)?.localSourceMissing
                                || !transfer.checkedQueueId || !plan.storageKey
                                || !transfer.physicalMediaId || !transfer.fingerprint || binding?.fingerprint !== transfer.fingerprint
                                || binding.localKey !== plan.localKey || binding.mediaKind !== plan.mediaKind || binding.uploadId !== plan.uploadId
                                || ![transfer.physicalMediaId, transfer.cloudMediaId || `upload:${plan.uploadId}`].includes(binding.mediaId || "")
                                || (!binding.sourceIdentityComplete && !contentAddressedReceipt)
                                || !api.getMediaMetadata) throw error;
                            if (!isIdentityCurrent(identity)) return;
                            const media = await api.getMediaMetadata(current.cloudProjectId, transfer.physicalMediaId);
                            if (!isIdentityCurrent(identity)) return;
                            if (media.id !== transfer.physicalMediaId || media.projectId !== current.cloudProjectId
                                || media.mediaKind !== plan.mediaKind || media.sha256 !== transfer.fingerprint) throw error;
                            await mutate(identity, latest => {
                                const live = latest?.mediaTransfers?.[identityKey];
                                const liveBinding = latest?.mediaBindings[plan.localKey];
                                if (!latest || !live || latest.cloudProjectId !== media.projectId
                                    || live.plan.uploadId !== plan.uploadId || live.plan.storageKey !== plan.storageKey
                                    || live.plan.content !== plan.content || live.fingerprint !== transfer.fingerprint
                                    || live.physicalMediaId !== transfer.physicalMediaId
                                    || liveBinding?.fingerprint !== binding.fingerprint || liveBinding?.uploadId !== binding.uploadId
                                    || liveBinding?.mediaId !== binding.mediaId || liveBinding?.mediaKind !== binding.mediaKind) return latest;
                                return { ...latest, mediaTransfers: { ...latest.mediaTransfers, [identityKey]: {
                                    ...live, plan: { ...live.plan, requiresVerification: false }, checkedQueueId: transfer.requestedQueueId, error: undefined,
                                } } };
                            });
                            emit(await read(identity));
                            continue;
                        }
                    }
                    if (source && taskMedia && source.fingerprint !== taskMedia.sha256) taskMedia = undefined;
                    if (taskReference && taskMedia) {
                        await mutate(identity, latest => {
                            const live = latest?.mediaTransfers?.[identityKey];
                            if (!latest || !live || live.plan.uploadId !== plan.uploadId) return latest;
                            const snapshot = latest.latestQueuedSnapshot || latest.workingSnapshot || latest.savedSnapshot;
                            const changed = live.cloudMediaId !== taskReference;
                            return { ...latest, mediaTransfers: { ...latest.mediaTransfers, [identityKey]: {
                                ...live, cloudMediaId: taskReference, physicalMediaId: taskReference,
                                plan: { ...live.plan, requiresVerification: !(source?.sourceIdentityComplete && source.localKey === plan.storageKey) },
                                fingerprint: source?.fingerprint || taskMedia?.sha256 || live.fingerprint,
                                checkedQueueId: transfer.requestedQueueId, error: undefined,
                            } }, ...(changed && snapshot && !latest.latestQueuedSnapshot ? {
                                latestQueuedSnapshot: { ...snapshot, queueId: makeId() },
                                state: latest.state === "synced" ? "pending" : latest.state,
                            } : {}) };
                        });
                        emit(await read(identity));
                        continue;
                    }
                    if (!source?.blob) throw Object.assign(new Error("素材原件暂时无法读取"), { code: "MEDIA_UNREADABLE" });
                    if (!isIdentityCurrent(identity)) return;
                    if (transfer.fingerprint && source.fingerprint !== transfer.fingerprint) {
                        // Mutable legacy storage keys are verified outside the
                        // document path. Changed bytes get a fresh upload identity.
                        plan = { ...plan, uploadId: makeId() };
                        const replacementPlan = plan;
                        await mutate(identity, latest => {
                            const live = latest?.mediaTransfers?.[identityKey];
                            if (!latest || !live || live.plan.uploadId !== transfer.plan.uploadId) return latest;
                            const mediaTransfers = { ...latest.mediaTransfers, [identityKey]: { plan: replacementPlan, requestedQueueId: transfer.requestedQueueId, fingerprint: source.fingerprint } };
                            const snapshot = latest.latestQueuedSnapshot || latest.workingSnapshot || latest.savedSnapshot;
                            return { ...latest, mediaTransfers, ...(snapshot && !latest.latestQueuedSnapshot ? {
                                latestQueuedSnapshot: { ...snapshot, queueId: makeId() },
                                state: latest.state === "synced" ? "pending" : latest.state,
                            } : {}) };
                        });
                    } else {
                        await mutate(identity, latest => {
                            const live = latest?.mediaTransfers?.[identityKey];
                            if (!latest || !live || live.plan.uploadId !== plan.uploadId) return latest;
                            return { ...latest, mediaTransfers: { ...latest.mediaTransfers, [identityKey]: { ...live, fingerprint: source.fingerprint } } };
                        });
                    }
                    current = await read(identity);
                    if (!current || current.mediaTransfers?.[identityKey]?.plan.uploadId !== plan.uploadId || !isIdentityCurrent(identity)) continue;
                    current = await read(identity);
                    if (!current || current.mediaTransfers?.[identityKey]?.plan.uploadId !== plan.uploadId || !isIdentityCurrent(identity)) continue;
                    observe(identity, { category: "media", event: "media_upload", outcome: "started", nodeId: plan.nodeId, mediaId: `upload:${plan.uploadId}`, queueId: transfer.requestedQueueId, taskId: plan.generationTask?.taskId });
                    const uploadBlob = source.blob;
                    const uploadProjectId = current.cloudProjectId!;
                    const uploaded = transfer.physicalMediaId && transfer.fingerprint === source.fingerprint
                        ? { id: transfer.physicalMediaId, fileReference: transfer.cloudMediaId?.startsWith("file:") ? transfer.cloudMediaId : undefined, projectId: current.cloudProjectId!, mediaKind: plan.mediaKind, contentType: source.contentType, sha256: source.fingerprint }
                        : await timeCanvasSave(identity.localProjectId, "upload-request", () => api.uploadMedia(uploadProjectId, uploadBlob, { accountId: identity.userId, fingerprint: source.fingerprint, uploadId: plan.uploadId, mediaKind: plan.mediaKind, contentType: source.contentType, onProgress: dependencies.onMediaProgress ? percent => { if (isIdentityCurrent(identity)) dependencies.onMediaProgress?.(identity, plan.localKey, percent); } : undefined }));
                    if (uploaded.projectId !== current.cloudProjectId || uploaded.mediaKind !== plan.mediaKind
                        || (uploaded.sha256 && uploaded.sha256 !== source.fingerprint)) throw Object.assign(new Error("素材上传回执不匹配"), { code: "REMOTE_INVALID" });
                    await mutate(identity, latest => {
                        const live = latest?.mediaTransfers?.[identityKey];
                        if (!latest || !live || live.plan.uploadId !== plan.uploadId) return latest;
                        const snapshot = latest.latestQueuedSnapshot || latest.workingSnapshot || latest.savedSnapshot;
                        const changed = uploaded.fileReference && live.cloudMediaId !== uploaded.fileReference;
                        return { ...latest,
                            mediaTransfers: { ...latest.mediaTransfers, [identityKey]: { ...live,
                                plan: { ...live.plan, requiresVerification: !(plan.storageKey && source.localKey === plan.storageKey && source.sourceIdentityComplete) },
                                fingerprint: source.fingerprint, physicalMediaId: uploaded.fileReference || uploaded.id,
                                ...(uploaded.fileReference ? { cloudMediaId: uploaded.fileReference } : {}),
                                checkedQueueId: transfer.requestedQueueId, error: undefined } },
                            mediaBindings: { ...latest.mediaBindings, [plan.localKey]: {
                                localKey: plan.localKey, fingerprint: source.fingerprint, mediaKind: plan.mediaKind, contentType: source.contentType,
                                uploadId: plan.uploadId, mediaId: uploaded.fileReference || `upload:${plan.uploadId}`,
                                sourceIdentities: source.sourceIdentities, sourceIdentityComplete: source.sourceIdentityComplete,
                            } },
                            // Deduplicated uploads may return a shared-file identity
                            // instead of the upload alias already saved in the document.
                            // Persist that receipt through the existing document queue.
                            ...(changed && snapshot && !latest.latestQueuedSnapshot ? {
                                latestQueuedSnapshot: { ...snapshot, queueId: makeId() },
                                state: latest.state === "synced" ? "pending" : latest.state,
                            } : {}),
                        };
                    });
                    observe(identity, { category: "media", event: "media_upload", outcome: "completed", nodeId: plan.nodeId, mediaId: uploaded.id, queueId: transfer.requestedQueueId, taskId: plan.generationTask?.taskId });
                } catch (error) {
                    await mutate(identity, latest => {
                        const live = latest?.mediaTransfers?.[identityKey];
                        if (!latest || !live || live.plan.uploadId !== plan.uploadId) return latest;
                        return { ...latest, mediaTransfers: { ...latest.mediaTransfers, [identityKey]: { ...live, error: mediaResolutionBlockedReason(error) } } };
                    });
                    reportDiagnostic(identity, error, "media", "MEDIA_UNREADABLE", () => ({ queueId: transfer.requestedQueueId, nodeId: plan.nodeId }), "media_upload");
                }
                emit(await read(identity));
            }
        }).catch(error => reportDiagnostic(identity, error, "media", "MEDIA_UNREADABLE", undefined, "media_upload"))
            .finally(async () => {
                const wakeRequested = executor.mediaWakeRequested;
                executor.mediaWakeRequested = false;
                if (executor.mediaRunner === runner) executor.mediaRunner = undefined;
                const current = await read(identity);
                emit(current);
                if (current?.latestQueuedSnapshot && current.state !== "blocked" && current.state !== "conflict" && !waitingForImport(current) && isIdentityCurrent(identity)) {
                    void settle(identity).catch(error => {
                        if (!error?.saveDiagnostic) reportDiagnostic(identity, error, "request", "REMOTE_REQUEST_FAILED");
                    });
                } else if (wakeRequested && current && current.state !== "blocked" && current.state !== "conflict"
                    && isIdentityCurrent(identity) && !executor.mediaRunner && hasPendingMediaTransfers(current)) {
                    startMediaTransfers(identity);
                }
            });
        executor.mediaRunner = runner;
    }

    async function replayActive(identity: Identity, current: CanvasCloudSyncLedger, _preparedSource: ResolvedMediaSource | undefined, mediaRound: MediaResolutionRound) {
        const active = current.active;
        if (!active || !(await requestAllowed(identity))) return false;
        try {
            if (active.kind === "create") {
                const created = await timeCanvasSave(identity.localProjectId, "create-request", () => api.createProject(active));
                await mutate(identity, (latest) => latest && { ...latest, cloudProjectId: created.id, confirmedRevision: created.revision, active: undefined });
                return true;
            }
            if (!current.cloudProjectId) {
                await block(identity, "OUTCOME_UNKNOWN");
                return false;
            }
            if (active.kind === "upload") {
                await mutate(identity, latest => latest && {
                    ...latest, active: undefined, workingSnapshot: undefined,
                    latestQueuedSnapshot: latest.latestQueuedSnapshot || latest.workingSnapshot,
                    state: "pending", blockedReason: undefined,
                });
                return true;
            }
            observe(identity, { category: "sync", event: "save_request", outcome: "started", queueId: current.workingSnapshot?.queueId });
            const saved = await timeCanvasSave(identity.localProjectId, "save-call", () => api.saveProject(current.cloudProjectId!, active, identity.localProjectId));
            if (saved.id !== current.cloudProjectId) {
                await block(identity, "OUTCOME_UNKNOWN");
                return false;
            }
            await completeSave(identity, saved);
            observe(identity, { category: "sync", event: "save_confirmed", outcome: "completed", queueId: current.workingSnapshot?.queueId });
            return true;
        } catch (error) {
            reportDiagnostic(identity, error, active.kind === "upload" ? "media" : "request", cloudErrorCode(error) || "REMOTE_REQUEST_FAILED");
            if (active.kind === "save" && cloudErrorStatus(error) === 409 && cloudErrorCode(error) !== "CANVAS_EDITOR_LOST") await recordConflict(identity, error);
            else if (active.kind === "save" && cloudErrorCode(error) === "CANVAS_MEDIA_INVALID") {
                const recovery = await recoverInvalidMediaBindings(identity, current, mediaRound, error);
                if (recovery === "recovered") return true;
                if (recovery === "handled") return false;
                await handleMutationFailure(identity, error);
            }
            else await handleMutationFailure(identity, error);
            return false;
        }
    }

    async function resolveMediaForSnapshot(identity: Identity, queueId: string, snapshot: CanvasCloudLocalSnapshot, mediaRound: MediaResolutionRound) {
        if (mediaRound.queueId !== queueId) {
            mediaRound.sources.clear();
            mediaRound.queueId = queueId;
            mediaRound.bindingRecoveryQueueId = undefined;
        }
        const confirmed = await read(identity);
        const end = beginCanvasSaveTiming(identity.localProjectId, "media-prepare");
        try {
            const result = await resolveMedia(snapshot, undefined, { timingProjectId: identity.localProjectId, roundSources: mediaRound.sources, confirmedCloudProjectId: confirmed?.cloudProjectId, confirmedBindings: confirmed?.mediaBindings });
            end("completed", { sources: result.sources.length });
            return result;
        } catch (error) { end("failed"); throw error; }
    }

    async function recoverInvalidMediaBindings(
        identity: Identity,
        failed: CanvasCloudSyncLedger,
        mediaRound: MediaResolutionRound,
        saveError: unknown,
    ): Promise<"recovered" | "handled" | "not_applicable"> {
        const working = failed.workingSnapshot;
        if (!working || !failed.cloudProjectId || !failed.confirmedRevision || !api.isMediaAvailable) return "not_applicable";
        if (mediaRound.bindingRecoveryQueueId === working.queueId) return "not_applicable";
        mediaRound.bindingRecoveryQueueId = working.queueId;

        let remote: CloudProject;
        try {
            if (!(await requestAllowed(identity))) return "handled";
            remote = await api.getProject(failed.cloudProjectId);
        } catch (error) {
            if (cloudErrorStatus(error) === 404) {
                await storeConflict(identity);
                return "handled";
            }
            await block(identity, cloudBlockedReason(error));
            return "handled";
        }
        if (remote.id !== failed.cloudProjectId || remote.revision !== failed.confirmedRevision) {
            await storeConflict(identity, remote.id === failed.cloudProjectId ? remote.revision : undefined);
            return "handled";
        }

        let resolved: Awaited<ReturnType<typeof resolveCanvasCloudMedia>>;
        try {
            resolved = await resolveMediaForSnapshot(identity, working.queueId, working.snapshot, mediaRound);
        } catch {
            await block(identity, "MEDIA_UNREADABLE");
            return "handled";
        }

        const missing = new Map<string, string>();
        for (const source of resolved.sources) {
            const latest = await read(identity);
            const mediaId = latest?.mediaBindings[source.localKey]?.mediaId;
            if (!mediaId || missing.has(source.localKey)) continue;
            try {
                if (!(await requestAllowed(identity))) return "handled";
                if (!(await api.isMediaAvailable(failed.cloudProjectId, mediaId))) missing.set(source.localKey, mediaId);
            } catch (error) {
                await block(identity, cloudBlockedReason(error));
                return "handled";
            }
        }
        if (missing.size === 0) return "not_applicable";
        if (!(await requestAllowed(identity))) return "handled";

        const updated = await mutate(identity, (latest) => {
            if (!latest || latest.cloudProjectId !== failed.cloudProjectId || latest.confirmedRevision !== failed.confirmedRevision
                || latest.workingSnapshot?.queueId !== working.queueId || latest.active?.kind !== "save") return latest;
            const mediaBindings = { ...latest.mediaBindings };
            for (const [localKey, mediaId] of missing) {
                const binding = mediaBindings[localKey];
                if (binding?.mediaId === mediaId) mediaBindings[localKey] = { ...binding, mediaId: undefined, uploadId: makeId() };
            }
            const mediaTransfers = Object.fromEntries(Object.entries(latest.mediaTransfers || {})
                .filter(([, transfer]) => !missing.has(transfer.plan.localKey)));
            const planned = planMedia(working.snapshot, {
                cloudProjectId: latest.cloudProjectId,
                bindings: mediaBindings,
                plans: Object.fromEntries(Object.entries(mediaTransfers).map(([key, transfer]) => [key, transfer.plan])),
                makeId,
            });
            for (const plan of planned.uploads) {
                if (!mediaTransfers[plan.identity]) mediaTransfers[plan.identity] = { plan, requestedQueueId: working.queueId };
            }
            return { ...latest, state: "syncing", blockedReason: undefined, active: undefined, mediaBindings, mediaTransfers,
                workingSnapshot: { ...working, snapshot: planned.snapshot } };
        });
        if (!updated || updated.active?.kind === "save") {
            await handleMutationFailure(identity, saveError);
            return "handled";
        }
        return "recovered";
    }

    async function recordConflict(identity: Identity, error: unknown) {
        const current = await read(identity);
        let remoteRevision = cloudErrorRevision(error);
        if (current?.cloudProjectId && isIdentityCurrent(identity)) {
            try {
                const remote = await api.getProject(current.cloudProjectId);
                if (remote.id === current.cloudProjectId) remoteRevision = remote.revision;
            } catch {
                // The 409 revision is still useful when the follow-up read is unavailable.
            }
        }
        await storeConflict(identity, remoteRevision);
    }

    async function storeConflict(identity: Identity, remoteRevision?: string) {
        await mutate(identity, (latest) => latest && { ...latest, state: "conflict", remoteRevision, active: undefined, blockedReason: undefined });
        emit(await read(identity));
    }

    async function completeSave(identity: Identity, saved: CloudProject) {
        const submittedLedger = await read(identity);
        const savedWorking = submittedLedger?.workingSnapshot;
        const savedSnapshot = savedWorking?.snapshot;
        const updated = await mutate(
            identity,
            (latest) =>
                latest && {
                    ...latest,
                    confirmedRevision: saved.revision,
                    confirmedName: saved.name,
                    archivedDraftRevision: saved.archivedDraftRevision,
                    confirmedDocument: saved.document,
                    projectedDocument: latest.active?.kind === "save" ? latest.active.localDocument || latest.active.document : latest.projectedDocument,
                    savedSnapshot: latest.workingSnapshot,
                    active: undefined,
                    workingSnapshot: undefined,
                    state: latest.latestQueuedSnapshot ? "pending" : "synced",
                    blockedReason: undefined,
                    remoteRevision: undefined,
                },
        );
        emit(updated);
        try { if (isIdentityCurrent(identity)) dependencies.onDiagnostic?.(identity.localProjectId, identity.userId); } catch { /* Logging cannot change a confirmed save. */ }
        if (savedSnapshot && submittedLedger && isIdentityCurrent(identity)) await dependencies.onSavedProject?.(identity.localProjectId, identity.userId, saved, savedSnapshot, submittedLedger, savedWorking?.sourceContentFingerprint);
        if (savedSnapshot && isIdentityCurrent(identity)) await timeCanvasSave(identity.localProjectId, "cloud-confirm", async () => { await dependencies.onConfirmedSnapshot?.(identity.localProjectId, identity.userId, savedSnapshot, savedWorking?.sourceContentFingerprint); });
        return updated;
    }

    async function handleMutationFailure(identity: Identity, error: unknown) {
        if (isUnknownCloudMutationOutcome(error)) return block(identity, "OUTCOME_UNKNOWN");
        const reason = cloudBlockedReason(error);
        const updated = await mutate(identity, (current) => current && { ...current, state: "blocked", blockedReason: reason, active: undefined });
        emit(updated);
        return updated;
    }

    async function blockQueued(identity: Identity, queueId: string, reason: CanvasCloudSyncBlockedReason) {
        const updated = await mutate(identity, (current) => (current?.latestQueuedSnapshot?.queueId === queueId ? { ...current, state: "blocked", blockedReason: reason } : current));
        emit(updated);
    }

    async function block(identity: Identity, reason: CanvasCloudSyncBlockedReason) {
        const updated = await mutate(identity, (current) => current && { ...current, state: "blocked", blockedReason: reason });
        emit(updated);
        return updated;
    }

    async function requestAllowed(identity: Identity) {
        if (isIdentityCurrent(identity)) return true;
        await mutate(identity, (current) => {
            if (!current) return current;
            if (current.active || !current.workingSnapshot) return { ...current, state: "blocked", blockedReason: "AUTH_REQUIRED" };
            return {
                ...current,
                state: "blocked",
                blockedReason: "AUTH_REQUIRED",
                latestQueuedSnapshot: current.latestQueuedSnapshot || current.workingSnapshot,
                workingSnapshot: undefined,
            };
        });
        return false;
    }

    const isIdentityCurrent = (identity: Identity) => dependencies.isIdentityCurrent?.(identity) !== false;

    function reportDiagnostic(identity: Identity, error: unknown, stage: CanvasSaveDiagnostic["stage"], fallback: string,
        evidence?: () => Pick<CanvasDiagnostic, "queueId" | "scope" | "bindingEvidence" | "nodeId">, event = "save_failed") {
        if (!isIdentityCurrent(identity)) return;
        const diagnostic = canvasSaveDiagnostic(error, stage, fallback);
        if (diagnostic.code === "LEDGER_INVALID" && error && typeof error === "object") {
            if (reportedLedgerFailures.has(error)) return;
            reportedLedgerFailures.add(error);
        }
        try {
            if (event === "save_failed") dependencies.onDiagnostic?.(identity.localProjectId, identity.userId, diagnostic);
        } catch { /* Observability must not interrupt persistence. */ }
        let details: ReturnType<NonNullable<typeof evidence>> = {};
        try { details = evidence?.() || {}; } catch { /* A diagnostic cannot block recovery. */ }
        observe(identity, { ...canvasDiagnosticErrorDetails(error), ...details, category: diagnostic.stage === "media" ? "media" : "sync", event, outcome: "failed", stage: diagnostic.stage, code: diagnostic.code, nodeId: diagnostic.nodeId || details.nodeId, field: diagnostic.field, reason: diagnostic.reason, actual: diagnostic.actual, limit: diagnostic.limit, unit: diagnostic.unit });
    }

    function observe(identity: Identity, event: CanvasDiagnostic & { context?: CanvasChangeContext; outcome: "started" | "completed" | "failed" }) {
        try { if (isIdentityCurrent(identity)) dependencies.onEvent?.(identity.localProjectId, identity.userId, event); } catch { /* Logging never owns the save outcome. */ }
    }

    function executorFor(identity: Identity) {
        const key = identityKey(identity);
        let executor = executors.get(key);
        if (!executor) {
            executor = { write: Promise.resolve() };
            executors.set(key, executor);
        }
        return executor;
    }

    async function mutate(identity: Identity, change: (current: CanvasCloudSyncLedger | null) => CanvasCloudSyncLedger | null | Promise<CanvasCloudSyncLedger | null>): Promise<CanvasCloudSyncLedger | null> {
        const executor = executorFor(identity);
        let result: CanvasCloudSyncLedger | null = null;
        executor.write = executor.write
            .catch(() => undefined)
            .then(() =>
                withLock(ledgerLockName(identity), async () => {
                    const current = await readLedger(identity);
                    result = await change(current);
                    // Every mutation callback returns a new object for a change.
                    // A rejected stale callback or reused pending body is a read,
                    // not a reason to validate/write the same ledger again.
                    if (result && result !== current) {
                        try { await ledgerRepository.put(result); }
                        catch (error) { reportLedgerFailure(identity, error, "ledger_write"); throw error; }
                    }
                }),
            );
        await executor.write;
        return result;
    }

    async function readLedger(identity: Identity) {
        try { return await timeCanvasSave(identity.localProjectId, "ledger-read", () => ledgerRepository.get(identity.userId, identity.localProjectId)); }
        catch (error) { reportLedgerFailure(identity, error, "ledger_read"); throw error; }
    }
    function reportLedgerFailure(identity: Identity, error: unknown, scope: "ledger_read" | "ledger_write") {
        if (error && typeof error === "object" && "code" in error && (error.code === "LEDGER_INVALID" || error.code === "CANVAS_FIELD_UNSUPPORTED")) {
            Object.assign(error, { scope });
            reportDiagnostic(identity, error, "local", "LEDGER_INVALID");
        }
    }
    const read = (identity: Identity) => withLock(ledgerLockName(identity), () => readLedger(identity));
    // Only callers outside the local storage/runner locks may await this. A
    // live adoption owns the existing open lock; a failed/closed adoption has
    // released it, so its durable conflict remains visible after this read.
    async function inspectSettled<T>(identity: Identity, accept: (ledger: CanvasCloudSyncLedger | null) => T | Promise<T>): Promise<T> {
        const current = await read(identity);
        if (current?.state !== "conflict" || !current.cloudProjectId) return accept(current);
        return withLock(canvasCloudProjectOpenLockName(identity.userId, current.cloudProjectId), async () => accept(await read(identity)));
    }
    const readSettled = (identity: Identity) => inspectSettled(identity, ledger => ledger);
    const publish = (ledger: CanvasCloudSyncLedger | null) => {
        if (!ledger || !isIdentityCurrent(ledger)) return;
        dependencies.onMediaState?.(ledger);
        dependencies.onSummary?.(ledger.localProjectId, cloudSyncSummary(ledger) as CanvasCloudSummary);
        receiptListeners.get(identityKey(ledger))?.forEach(listener => listener(ledger));
    };
    const emit = (ledger: CanvasCloudSyncLedger | null) => {
        if (!ledger || ledger.state !== "conflict") return publish(ledger);
        // queue() runs under the canonical storage lock. Never await adoption
        // here: adoption itself needs that lock to commit. Coalesce observations
        // on the existing executor; keep all documents in the original ledger.
        const executor = executorFor(ledger);
        if (executor.conflictPublication) return;
        executor.conflictPublication = inspectSettled(ledger, publish)
            .catch(error => reportDiagnostic(ledger, error, "local", "LOCAL_QUEUE_FAILED"))
            .finally(() => { executor.conflictPublication = undefined; });
    };

    const withLock = <T>(name: string, operation: () => Promise<T>) => (locks ? locks.request(name, operation) : operation());

    /** Opening may skip adoption only when the local projection is current. */
    async function canReuseConfirmedSnapshot(input: ConfirmedSnapshotInput) {
        return checkConfirmedSnapshot(input, "reuse");
    }

    /** Deletion needs proof that this local content was accepted, not that it
     * adopted every remote merge. The HTTP DELETE separately fences the current
     * remote revision. Never use this weaker proof to skip opening/recovery. */
    async function canDiscardConfirmedSnapshot(input: ConfirmedSnapshotInput) {
        return checkConfirmedSnapshot({ ...input, requireCompleteMedia: true }, "discard");
    }

    async function checkConfirmedSnapshot(input: ConfirmedSnapshotInput, purpose: "reuse" | "discard") {
        // Interactive open or explicitly enabled local timing can observe a
        // rejection. Ordinary background startup performs no diagnostic work.
        const reject = (code: string, field?: string) => { input.onRejected?.(code, field); return false; };
        const identity = authenticatedIdentity(input);
        if (!identity) return reject("ACCOUNT_CHANGED");
        const current = await read(identity);
        if (!current) return reject("LEDGER_MISSING");
        if (current.cloudProjectId !== input.cloudProjectId) return reject("LEDGER_PROJECT_MISMATCH");
        if (current.confirmedRevision !== input.revision) return reject("LEDGER_REVISION_MISMATCH");
        if (current.state !== "synced") return reject(purpose === "discard"
            ? current.state === "conflict" ? "LEDGER_CONFLICT" : current.blockedReason || "LEDGER_NOT_SYNCED"
            : "LEDGER_NOT_SYNCED");
        if (current.active || current.workingSnapshot || current.latestQueuedSnapshot) return reject("LEDGER_PENDING_WORK");
        if (!current.savedSnapshot || !current.confirmedDocument || !current.projectedDocument) return reject("LEDGER_RECEIPT_MISSING");
        if (purpose === "reuse") {
            const aliases = confirmedMediaAliases(current, true);
            const projected = confirmedReuseBody(current.projectedDocument, aliases), confirmed = confirmedReuseBody(current.confirmedDocument, aliases);
            if (!sameCloudDocument(projected, confirmed)) {
                // An interactive rejection needs a bounded location to distinguish a
                // stale edit clock from unadopted content. Never report node IDs,
                // property values or the document, or do extra work on startup scans.
                const field = input.onRejected && (["schemaVersion", "editOrder", "sharedText", "canvas", "nodes", "edges"] as const)
                    .find(key => !sameCloudDocument(projected[key], confirmed[key]));
                return reject("LEDGER_DOCUMENT_MISMATCH", field ? `document.${field}` : "document");
            }
        }
        // Opening can use a confirmed document while an original still uploads.
        // Skipping background recovery must also prove there is no media work.
        if (input.requireCompleteMedia && cloudSyncSummary(current).pendingMediaCount) return reject("LEDGER_PENDING_MEDIA");
        const content = canvasSaveContent(input.snapshot);
        const receipt = current.savedSnapshot.sourceContentFingerprint;
        const matched = receipt ? await canvasSaveContentFingerprint(content) === receipt
            : content === canvasSaveContent(current.savedSnapshot.snapshot);
        return matched || reject("LEDGER_SNAPSHOT_MISMATCH");
    }

    return { queue, drainPending, enqueue, recover, retry: recover, registerMedia, canReuseConfirmedSnapshot, canDiscardConfirmedSnapshot, waitForMedia };
}

type Identity = { userId: string; localProjectId: string };

function authenticatedIdentity(input: SyncInput): Identity | null {
    const userId = input.session.status === "authenticated" ? input.session.user?.id : undefined;
    return userId ? { userId, localProjectId: input.localProjectId } : null;
}

function newLedger(userId: string, localProjectId: string, clientCreateId: string): CanvasCloudSyncLedger {
    return { version: 1, userId, localProjectId, clientCreateId, state: "local", mediaBindings: {} };
}

function cloudAdoptionRequired() {
    return Object.assign(new Error("云端画布身份尚未恢复，请重新打开该云端项目"), { code: "CANVAS_CLOUD_ADOPTION_REQUIRED" });
}

function identityKey(identity: Identity) {
    return canvasCloudSyncIdentityKey(identity.userId, identity.localProjectId);
}

function matchesTaskContent(content: string | undefined, taskId: string, ordinal: number) {
    if (!content) return false;
    try {
        const origin = typeof location === "undefined" ? "http://canvas.invalid" : location.origin;
        const url = new URL(content, origin);
        if (url.origin !== origin || url.username || url.password || url.hash) return false;
        if (url.pathname === `/api/v1/images/${taskId}/content`) return url.search === `?index=${ordinal}`;
        return ordinal === 0 && url.pathname === `/api/v1/videos/${taskId}/content` && !url.search;
    } catch { return false; }
}


function ledgerLockName(identity: Identity) {
    return `infinite-canvas:canvas-cloud-sync:ledger:${identityKey(identity)}`;
}

function runnerLockName(identity: Identity) {
    return `infinite-canvas:canvas-cloud-sync:runner:${identityKey(identity)}`;
}

function mediaResolutionBlockedReason(error: unknown): CanvasCloudSyncBlockedReason {
    if (cloudErrorCode(error) === "MEDIA_UNREADABLE") return "MEDIA_UNREADABLE";
    if (cloudErrorCode(error) === "REMOTE_INVALID") return "REMOTE_INVALID";
    const reason = cloudBlockedReason(error);
    if (reason !== "REMOTE_REQUEST_FAILED") return reason;
    const status = cloudErrorStatus(error);
    if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) return "REMOTE_REQUEST_FAILED";
    // An unclassified transfer error can be a lost upload/import receipt. Keep
    // its durable request identity retryable; only an explicit source rejection
    // above proves that reading the original needs user intervention.
    return "REMOTE_TEMPORARY";
}

function sameCloudDocument(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (Array.isArray(left) || Array.isArray(right)) {
        return Array.isArray(left) && Array.isArray(right) && left.length === right.length
            && left.every((item, index) => sameCloudDocument(item, right[index]));
    }
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const keys = Object.keys(leftRecord);
    return keys.length === Object.keys(rightRecord).length
        && keys.every(key => Object.hasOwn(rightRecord, key) && sameCloudDocument(leftRecord[key], rightRecord[key]));
}

/** Only normalize representations already produced by cloud restoration.
 * Keep edit clocks, text, task state and every shared property in the proof.
 * This runs during open/startup, never on pointer movement or normal saves. */
function confirmedReuseBody(document: CanvasCloudDocument, aliases: Map<string, string>) {
    const normalized = normalizeMediaAliases(document, aliases);
    const { viewport: _viewport, recentEditedNodeIds: _recent, ...canvas } = normalized.canvas;
    return { ...normalized, canvas, nodes: normalized.nodes.map(node => {
        if (!('referenceMediaIds' in node.data) || node.data.referenceMediaIds?.length !== 0) return node;
        const { referenceMediaIds: _empty, ...data } = node.data;
        return { ...node, data };
    }) };
}
