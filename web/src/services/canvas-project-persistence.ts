import { publishCanvasUploadLedger, publishCanvasUploadProgress } from "./canvas-upload-status";
import { recordCanvasSaveDiagnostic, resetCanvasSaveDiagnostics } from "./canvas-save-diagnostics";
import { reportCanvasDiagnostic } from "./canvas-change-diagnostics";
import { acceptCanvasCloudSaveReceipt } from "./canvas-cloud-save-receipt";
import { canvasCloudRetryBudgetKey, createCanvasCloudAutoSync, type CanvasCloudRetryBudget } from "@/services/canvas-cloud-auto-sync";
import { canvasHistoryRecoveryStorage } from "@/services/canvas-cloud-recovery-storage";
import { maySyncCanvasInThisPage, subscribeCanvasEditorChanges } from "@/services/canvas-editor-session";
import { createCanvasProjectCloudSyncCoordinator } from "@/services/canvas-project-cloud-sync";
import { CanvasLocalWriteError, flushCanvasLocalSave, hasPendingCanvasDocumentSave, readCanvasProjectOpenState, readCanvasProjectStartupState, useCanvasLocalSaveStatus, useCanvasStore, withCanvasLocalProjectSnapshot, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { confirmCanvasPagePersistence, hasCanvasPageMedia, isCanvasPageDocumentConfirmed, isCanvasPageFullySynced, mayUseCanvasPagePersistence } from "./canvas-page-persistence";
import { beginCanvasSaveTiming, isCanvasSaveTimingEnabled, resetCanvasSaveTiming, setCanvasSaveTimingEnabled } from "./canvas-save-timing";
import { useUserStore } from "@/stores/use-user-store";
import { createCanvasInputPointers } from "@/lib/canvas/canvas-input-pointers";
import { canvasNodeHistoryMediaOutputs } from "@/lib/canvas/canvas-generation-history-association";
import { canvasSaveContent } from "./canvas-save-content";
import type { CanvasCloudLocalSnapshot, CanvasCloudMedia } from "@/types/canvas-cloud";
import { mergeCanvasChangeOperations, type CanvasChangeOperation, type CanvasChangeContext, type CanvasChangeSource } from "@/types/canvas-change-records";
import type { CanvasCloudSummary, CanvasCloudSyncAttemptResult, CanvasCloudSyncSession, CanvasGenerationSaveTarget } from "@/types/canvas-cloud-sync";
import { parseCanvasCloudMediaStorageKey } from "./canvas-cloud-media-identity";
import { getCanvasProjectMediaMetadata } from "./api/canvas-project-media";
import type { ReferenceVideo } from "@/types/media";

type PersistenceCoordinator = {
    canReuseConfirmedSnapshot?: ReturnType<typeof createCanvasProjectCloudSyncCoordinator>["canReuseConfirmedSnapshot"];
    queue: (input: { session: CanvasCloudSyncSession; localProjectId: string; snapshot: CanvasCloudLocalSnapshot; expectedCloudProjectId?: string; changeContext?: CanvasChangeContext }) => Promise<void>;
    drainPending: (input: { session: CanvasCloudSyncSession; localProjectId: string; retryBlockedMedia?: boolean; requiredGeneration?: CanvasGenerationSaveTarget; signal?: AbortSignal }) => Promise<CanvasCloudSyncAttemptResult>;
    retry: (input: { session: CanvasCloudSyncSession; localProjectId: string }) => Promise<CanvasCloudSyncAttemptResult>;
    registerMedia?: (input: {
        session: CanvasCloudSyncSession;
        localProjectId: string;
        cloudProjectId: string;
        localKey: string;
        media: CanvasCloudMedia;
        uploadId: string;
    }) => Promise<void>;
};

type SavedProjectBoundary = (requested: Pick<CanvasProject, "id">, accept: (canonical: CanvasProject) => Promise<void>, background?: boolean) => Promise<unknown>;
const withSavedProject: SavedProjectBoundary = async (requested, accept, background) => {
    // A callback error must not rerun the operation as a local fallback.
    let accepted = false;
    let candidate: CanvasProject | undefined;
    try { return await withCanvasLocalProjectSnapshot(requested.id, async ({ project }) => { accepted = true; return accept(project); }, background); }
    catch (error) {
        if (accepted || !(error instanceof CanvasLocalWriteError)) throw error;
        const project = error.candidates.find(item => item.id === requested.id);
        const { user, sessionStatus } = useUserStore.getState();
        const userId = sessionStatus === "authenticated" ? user?.id : undefined;
        if (!project || !userId || project.cloud?.userId !== userId || !project.cloud.cloudProjectId || !project.cloud.revision
            || !mayUseCanvasPagePersistence(project.id, userId, project.cloud.cloudProjectId)
            || useCanvasLocalSaveStatus.getState().conflicts[project.id]) throw error;
        candidate = project;
    }
    if (candidate) return accept(candidate);
};

// Ordinary editing is batched inside `startCanvasCloudAutoSync` before a snapshot
// reaches the persistence runner, because that runner forces a local flush and would
// otherwise bypass the store's own 400ms local debounce on every store update.
// Explicit save, leave, handover and generation task identity persistence keep using
// their own submit entry points and never pass through this delay.
export const AUTO_SYNC_EDIT_DEBOUNCE_MS = 400;
const AUTO_SYNC_MAX_BATCH_WAIT_MS = 2_000;

/**
 * Local change origins between the editor's command/step/observe boundaries and the cloud
 * request that finally carries them. The batch keeps one identity while its content is
 * still unsaved, so replacing a queued snapshot never drops the sources of the entry it
 * replaces. It is not a save queue: it never starts a save and never holds documents.
 */
type PendingChangeBatch = { batchId: string; ownerId?: string; sources: CanvasChangeSource[]; operations?: CanvasChangeOperation[]; complete: boolean; dirty: boolean };
const pendingChangeBatches = new Map<string, PendingChangeBatch>();

function pendingChangeBatch(projectId: string) {
    const account = useUserStore.getState();
    const ownerId = account.sessionStatus === "authenticated" ? account.user?.id : undefined;
    let batch = pendingChangeBatches.get(projectId);
    if (!batch || batch.ownerId !== ownerId) {
        batch = { batchId: canvasChangeBatchId(), ownerId, sources: [], complete: true, dirty: false };
        pendingChangeBatches.set(projectId, batch);
    }
    return batch;
}

/**
 * 批次身份只是关联用的不透明编号，不需要密钥强度。这里不引入新依赖：
 * 除安全上下文外的环境没有 crypto.randomUUID，退回本机随机编号即可。
 */
function canvasChangeBatchId() {
    const random = typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : undefined;
    return random || `change-batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Recorded at an existing discrete edit boundary; several operations accumulate into one batch. */
export function recordCanvasChangeSources(projectId: string, sources: readonly CanvasChangeSource[], operations?: readonly CanvasChangeOperation[]) {
    if (!projectId || !sources.length) return;
    const batch = pendingChangeBatch(projectId);
    for (const source of sources) if (!batch.sources.includes(source)) batch.sources.push(source);
    if (operations?.length) {
        const merged = mergeCanvasChangeOperations(batch.operations, operations);
        batch.operations = merged.operations;
        batch.complete = batch.complete && merged.complete;
    }
    batch.dirty = true;
}

/**
 * The context handed to one cloud save. `complete` is false whenever the content being
 * saved may contain changes no boundary attributed (a first observation after reload).
 */
export function claimCanvasChangeContext(projectId: string, options: { complete: boolean }): CanvasChangeContext {
    const batch = pendingChangeBatch(projectId);
    batch.dirty = false;
    if (!options.complete || !batch.sources.length) batch.complete = false;
    const attributed = batch.sources.length > 0;
    return { batchId: batch.batchId, sources: attributed ? [...batch.sources] : ["unknown"], complete: attributed && batch.complete, ...(batch.operations ? { operations: structuredClone(batch.operations) } : {}) };
}

/** A queue write failed before the claim became durable; keep the same batch pending. */
export function restoreCanvasChangeContextClaim(projectId: string, batchId: string) {
    const batch = pendingChangeBatches.get(projectId);
    if (batch?.batchId === batchId) batch.dirty = true;
}

/** A confirmed cloud save closes the batch, unless newer unclaimed edits still belong to it. */
export function settleCanvasChangeContext(projectId: string) {
    const batch = pendingChangeBatches.get(projectId);
    if (batch && !batch.dirty) pendingChangeBatches.delete(projectId);
}

export function peekCanvasChangeContext(projectId: string): CanvasChangeContext | undefined {
    const batch = pendingChangeBatches.get(projectId);
    if (!batch || !batch.sources.length) return undefined;
    return { batchId: batch.batchId, sources: [...batch.sources], complete: batch.complete, ...(batch.operations ? { operations: structuredClone(batch.operations) } : {}) };
}

export function clearCanvasChangeContext(projectId: string) {
    pendingChangeBatches.delete(projectId);
}

/** Keep the mounted editor's fallback available until its current content is durable. */
export async function prepareCanvasProjectLeave(projectId: string, saveCloud: () => Promise<unknown>) {
    for (;;) {
        const before = useCanvasStore.getState().openProject(projectId);
        if (!before) throw new Error("画布已不可用");
        let localDurable = true;
        try { await flushCanvasLocalSave(projectId); }
        catch (error) {
            if (!(error instanceof CanvasLocalWriteError)) throw error;
            localDurable = false;
        }

        let cloudAttempted = false;
        let cloudFailure: unknown;
        const tryCloudOnce = async () => {
            if (cloudAttempted) return;
            cloudAttempted = true;
            try { await saveCloud(); }
            catch (error) { cloudFailure = error; }
        };

        // Cloud remains the preferred receipt, but a durable local document is
        // enough for navigation. The existing global retry/reopen path will
        // continue a normal cloud save without trapping the user on this page.
        if (!isCanvasPageDocumentConfirmed(projectId)) await tryCloudOnce();
        if (!localDurable && !isCanvasPageDocumentConfirmed(projectId)) {
            throw cloudFailure || new Error("画布尚未安全保存");
        }

        // Page-only bytes exist only in memory. Unlike ordinary IndexedDB media,
        // they must finish cloud transfer before this editor can disappear.
        if (hasCanvasPageMedia(projectId) && !isCanvasPageFullySynced(projectId)) {
            await tryCloudOnce();
            if (!isCanvasPageFullySynced(projectId)) throw cloudFailure || new Error("临时原文件尚未同步");
        }
        // Editing can continue while IndexedDB or the network is pending.
        if (sameCanvasProjectSaveContent(before, useCanvasStore.getState().openProject(projectId))) return;
    }
}

type PersistenceInput = {
    hydrated: boolean;
    projectLoaded: boolean;
    change?: "restored" | "edited";
    session: CanvasCloudSyncSession;
    project: CanvasProject;
    retryBlockedMedia?: boolean;
    requiredGeneration?: CanvasGenerationSaveTarget;
    signal?: AbortSignal;
};

function publishCloudSummary(localProjectId: string, summary: CanvasCloudSummary) {
    if (summary.blockedReason === "EDITOR_REQUIRED" && !summary.pendingMediaCount) summary = { ...summary, state: "pending", blockedReason: undefined };
    const { sessionStatus, user } = useUserStore.getState();
    if (sessionStatus === "authenticated" && user?.id === summary.userId) {
        useCanvasStore.getState().updateProjectCloudSummary(localProjectId, summary);
    }
}

function persistenceFailureReason(error: unknown) {
    return error && typeof error === "object" && "code" in error && error.code === "CANVAS_FIELD_UNSUPPORTED"
        ? "CANVAS_INCOMPATIBLE" : "REMOTE_REQUEST_FAILED";
}

function blockedCloudSummary(userId: string, reason: NonNullable<CanvasCloudSummary["blockedReason"]>, cloud?: NonNullable<CanvasProject["cloud"]>): CanvasCloudSummary {
    const { mediaOnlyFailure: _priorMediaFailure, ...previous } = cloud || {};
    return { ...previous, userId, state: "blocked", blockedReason: reason };
}

const cloudCoordinator = createCanvasProjectCloudSyncCoordinator({
    onMediaState: publishCanvasUploadLedger,
    onMediaProgress: publishCanvasUploadProgress,
    onSavedProject: acceptCanvasCloudSaveReceipt,
    isIdentityCurrent: ({ userId }) => {
        const { sessionStatus, user } = useUserStore.getState();
        return sessionStatus === "authenticated" && user?.id === userId;
    },
    onSummary: publishCloudSummary,
    onConfirmedSnapshot: async (...args) => {
        // Settle document change sources only when this exact mounted content was
        // accepted. Media transfer state is deliberately not part of this receipt.
        if (await confirmCanvasPagePersistence(...args)) settleCanvasChangeContext(args[0]);
    },
    onDiagnostic: (projectId, userId, diagnostic) => recordCanvasSaveDiagnostic(userId, projectId, diagnostic),
    onEvent: (localProjectId, ownerId, event) => reportCanvasDiagnostic({ localProjectId, ownerId, ...event }),
});

const cloudPersistenceRunner = createCanvasProjectPersistenceRunner(cloudCoordinator, publishCloudSummary);

/** Prove the local copy against its own receipt; the caller fences the remote
 * DELETE separately. Summary labels can lag durable receipts. No sync is started. */
export async function isCanvasProjectSafeToDelete(project: CanvasProject, ownerId: string, cloudProjectId: string, onRejected?: (code: string) => void) {
    const reject = (code: string) => { onRejected?.(code); return false; };
    if (project.cloud?.userId !== ownerId || project.cloud.cloudProjectId !== cloudProjectId) return reject("LEDGER_PROJECT_MISMATCH");
    if (hasPendingCanvasDocumentSave(project.id)) return reject("LOCAL_PENDING_WRITE");
    if (useCanvasLocalSaveStatus.getState().conflicts[project.id]) return reject("LOCAL_CONFLICT");
    if (!project.cloud.revision) return reject("LEDGER_RECEIPT_MISSING");
    return cloudCoordinator.canDiscardConfirmedSnapshot({ session: { status: "authenticated", user: { id: ownerId } },
        localProjectId: project.id, snapshot: project, cloudProjectId, revision: project.cloud.revision, onRejected });
}

export async function submitCanvasProjectPersistence(input: PersistenceInput) {
    return cloudPersistenceRunner.submit(input);
}

/** Save only as far as the task reference required by this generation. */
export async function saveCanvasGenerationTarget(localProjectId: string, target: CanvasGenerationSaveTarget, signal: AbortSignal) {
    signal.throwIfAborted();
    const state = useCanvasStore.getState();
    const project = state.openProject(localProjectId);
    if (!project) return;
    const account = useUserStore.getState();
    return cloudPersistenceRunner.submit({
        hydrated: state.hydrated, projectLoaded: true, change: "edited", project,
        session: { status: account.sessionStatus, user: account.user },
        requiredGeneration: target, signal,
    });
}

/** One generation shares one queue wake-up. Cancellation releases only its receipt waiters. */
export function createCanvasVideoReferenceResolver(localProjectId: string) {
    const ownerId = useUserStore.getState().user?.id;
    let start: Promise<unknown> | undefined;
    return async (video: ReferenceVideo, signal: AbortSignal): Promise<string> => {
        const current = () => useUserStore.getState().sessionStatus === "authenticated" && useUserStore.getState().user?.id === ownerId;
        signal.throwIfAborted();
        if (!ownerId || !current()) throw new Error("请登录后重新选择参考视频");
        let reference = parseCanvasCloudMediaStorageKey(video.storageKey);
        if (!reference) {
            const wake = () => start ??= (async () => {
                await flushCanvasLocalSave(localProjectId);
                signal.throwIfAborted();
                return resumeCanvasCloudSave(localProjectId, () => current() && !signal.aborted);
            })();
            const receipt = await cloudCoordinator.waitForMedia({ session: { status: "authenticated", user: { id: ownerId } },
                localProjectId, localKey: video.storageKey, content: video.url, wake, signal });
            reference = { ...receipt, mediaKind: "video" };
        }
        signal.throwIfAborted();
        if (!current()) throw new Error("登录状态已变化，请重新选择参考视频");
        if (reference.mediaKind !== "video") throw new Error("请选择视频原件");
        if (reference.mediaId.startsWith("file:")) return reference.mediaId;
        const media = await getCanvasProjectMediaMetadata(reference.projectId, reference.mediaId, { signal });
        if (!current()) throw new Error("登录状态已变化，请重新选择参考视频");
        if (media.mediaKind !== "video" || !media.fileReference?.startsWith("file:")) throw new Error("参考视频原件暂不可用，请重新上传后重试；尚未提交生成");
        return media.fileReference;
    };
}

export async function retryCanvasProjectPersistence(input: { session: CanvasCloudSyncSession; localProjectId: string; background?: boolean }) {
    const summary = await cloudPersistenceRunner.retry(input);
    // A recovered ledger may already be synced, so its coordinator does not emit a
    // transition. Publish that confirmed revision before callers persist and compare it.
    // A missing ledger does not revoke an existing canonical cloud identity.
    // The guarded queue attempt below fails closed when it cannot prove a merge
    // baseline; it must not invent a receipt or clear the existing binding.
    if (summary?.userId && summary.state !== "local") publishCloudSummary(input.localProjectId, summary as CanvasCloudSummary);
    return summary;
}

/** Read the existing receipt under its ledger lock; do not queue a save or rewrite the store. */
export async function canReuseConfirmedCanvasProject(project: CanvasProject, remoteRevision: string) {
    const account = useUserStore.getState();
    const cloud = project.cloud;
    const reject = (code: string, field?: string) => {
        reportCanvasDiagnostic({ localProjectId: project.id, ownerId: cloud?.userId,
            category: "display", event: "canvas_open_reuse", stage: "check", code, readStage: field, outcome: "completed" });
        return false;
    };
    if (account.sessionStatus !== "authenticated" || !cloud || account.user?.id !== cloud.userId) return reject("ACCOUNT_CHANGED");
    if (cloud.revision !== remoteRevision) return reject("LOCAL_REVISION_MISMATCH");
    if (useCanvasLocalSaveStatus.getState().conflicts[project.id]) return reject("LOCAL_CONFLICT");
    // A confirmed cloud document may already own an uploaded preview while the
    // local editor still displays its inline URL. Reopening that local snapshot
    // would skip the cloud media binding needed to preserve the old result before
    // recovering a pending generation task.
    if (project.nodes.some(node => ["image", "video", "audio"].includes(node.type)
        && canvasNodeHistoryMediaOutputs(node).some(output => {
            if (!output.content || output.storageKey) return false;
            return !/^https?:\/\//i.test(output.content);
        }))) return reject("INLINE_MEDIA_UNBOUND");
    // Recovery copies are separate rejected drafts, not the canonical document.
    // Opening an exactly confirmed canonical body neither adopts nor deletes
    // them. Only the existing recovery checker may prove and remove a copy.
    const { project: durable, hasRecoveryCopy } = await readCanvasProjectOpenState(project.id, cloud.userId, cloud.cloudProjectId!);
    // The in-memory cloud label can lead the durable store during first open.
    // Reusing it before the owner/revision and exact body are on disk loses the
    // adoption boundary that protects later offline edits and recovery copies.
    if (durable?.cloud?.userId !== cloud.userId || durable.cloud.cloudProjectId !== cloud.cloudProjectId) return reject("DURABLE_OWNER_MISMATCH");
    if (durable.cloud.revision !== remoteRevision) return reject("DURABLE_REVISION_MISMATCH");
    if (canvasSaveContent(durable) !== canvasSaveContent(project)) return reject("DURABLE_BODY_MISMATCH");
    const matched = await cloudCoordinator.canReuseConfirmedSnapshot({ session: { status: "authenticated", user: { id: cloud.userId } },
        localProjectId: project.id, snapshot: project, cloudProjectId: cloud.cloudProjectId!, revision: remoteRevision, onRejected: reject });
    if (!matched) return false;
    const live = useCanvasStore.getState().openProject(project.id);
    const currentAccount = useUserStore.getState();
    const unchanged = currentAccount.sessionStatus === "authenticated" && currentAccount.user?.id === cloud.userId
        && live?.cloud?.userId === cloud.userId && live.cloud.cloudProjectId === cloud.cloudProjectId
        && live.cloud.revision === remoteRevision && sameCanvasProjectSaveContent(project, live)
        && !useCanvasLocalSaveStatus.getState().conflicts[project.id];
    if (!unchanged) return reject("OPEN_STATE_CHANGED");
    // The editor mounts only after this exact durable proof. Publish that same
    // source receipt to the existing page registry before input is enabled;
    // otherwise an immediate Ctrl+S sees an unconfirmed page and requeues it.
    // Registration never blesses a summary, and later edits still fail the
    // registry's exact content comparison. No extra reads or recovery runner.
    await confirmCanvasPagePersistence(project.id, cloud.userId, project);
    reportCanvasDiagnostic({ localProjectId: project.id, ownerId: cloud.userId,
        category: "display", event: "canvas_open_reuse", stage: "check", code: hasRecoveryCopy ? "CONFIRMED_WITH_RECOVERY_COPY" : "CONFIRMED", outcome: "completed" });
    return true;
}

export async function resumeCanvasCloudSave(localProjectId: string, shouldSubmit: () => boolean = () => true) {
    const { sessionStatus, user } = useUserStore.getState();
    const session = { status: sessionStatus, user };
    const recovered = await retryCanvasProjectPersistence({ session, localProjectId, background: true });
    if (!shouldSubmit() || recovered?.state === "blocked" || recovered?.state === "conflict" || isCanvasPageDocumentConfirmed(localProjectId)) {
        return { summary: recovered, queued: false };
    }
    const state = useCanvasStore.getState();
    const project = state.openProject(localProjectId);
    if (!project || sessionStatus !== "authenticated" || !user?.id) return { summary: recovered, queued: false };
    const summary = await submitCanvasProjectPersistence({
        hydrated: state.hydrated,
        projectLoaded: true,
        change: "restored",
        session: { status: "authenticated", user: { id: user.id } },
        project,
    });
    return { summary, queued: true };
}

export async function registerCanvasProjectCloudMedia(input: {
    localProjectId: string;
    cloudProjectId: string;
    localKey: string;
    media: CanvasCloudMedia;
    uploadId: string;
}) {
    const { sessionStatus, user } = useUserStore.getState();
    if (sessionStatus !== "authenticated" || !user?.id || !cloudCoordinator.registerMedia) {
        throw new Error("请先登录并完成云端保存，再使用视频剪辑");
    }
    await cloudCoordinator.registerMedia({
        session: { status: "authenticated", user: { id: user.id } },
        ...input,
    });
}

export function startCanvasCloudAutoSync() {
    const now = () => Date.now();
    const observed = new Map<string, CanvasProject>();
    /** Last content already reported as unsaved, so a synced label cannot hide a pending edit. */
    const dirtySnapshots = new Map<string, CanvasProject>();
    let identity: string | undefined;
    // Explicit diagnostic URL, consumed once per scheduler lifetime. Account
    // changes still clear/disable recording and never re-arm it.
    let recordStartup = new URLSearchParams(window.location.search).get("canvasSaveTiming") === "record";
    let batchTimer: number | undefined;
    let batchStartedAt: number | undefined;
    // IDs awaiting their first inspection only. Documents and retry identities
    // remain owned by the existing store/ledger, not another persistence queue.
    const startupProjects = new Set<string>();
    let startupRunning = false, startupEpoch = 0;
    let cancelStartupTurn: (() => void) | undefined;
    // Only startup inspection waits for input. The existing edit/save timers
    // keep running, including explicit saves and the maximum batching bound.
    const startupPointers = createCanvasInputPointers();
    let startupComposing = false, startupInputUntil = 0;
    const inputKey = () => { startupInputUntil = now() + 750; };
    const inputDown = (event: PointerEvent) => { startupPointers.down(event); };
    const inputUp = (event: PointerEvent) => { startupPointers.up(event); };
    const touchEnd = (event: TouchEvent) => { startupPointers.touchEnd(event); };
    const inputReset = () => { startupPointers.clear(); startupComposing = false; startupInputUntil = 0; };
    const inputStart = () => { startupComposing = true; };
    const inputEnd = () => { startupComposing = false; };
    const inputWheel = () => { startupInputUntil = now() + 120; };
    window.addEventListener('pointerdown', inputDown, true);
    window.addEventListener('pointerup', inputUp, true);
    window.addEventListener('pointercancel', inputUp, true);
    window.addEventListener('touchend', touchEnd, true);
    window.addEventListener('touchcancel', touchEnd, true);
    window.addEventListener('blur', inputReset);
    window.addEventListener('keydown', inputKey, true);
    window.addEventListener('compositionstart', inputStart, true);
    window.addEventListener('compositionend', inputEnd, true);
    window.addEventListener('wheel', inputWheel, { capture: true, passive: true });
    const maySubmit = (project: CanvasProject, userId: string) => {
        const local = useCanvasLocalSaveStatus.getState();
        if (local.error && !mayUseCanvasPagePersistence(project.id, userId, project.cloud?.cloudProjectId)) return false;
        if ((project.cloud && project.cloud.userId !== userId) || local.conflicts[project.id] || !maySyncCanvasInThisPage(project.cloud?.cloudProjectId, userId)) return false;
        return true;
    };
    const startupTurn = () => new Promise<void>(resolve => {
        const complete = () => {
            if (startupPointers.size || startupComposing || now() < startupInputUntil) {
                const timer = window.setTimeout(complete, 120);
                cancelStartupTurn = () => { window.clearTimeout(timer); cancelStartupTurn = undefined; resolve(); };
            } else { cancelStartupTurn = undefined; resolve(); }
        };
        // One project per idle turn gives input/rendering a turn between checks.
        // The timeout uses the existing maximum batching bound to avoid starving
        // durable recovery on a busy page. Explicit saves never use this lane.
        if (typeof window.requestIdleCallback === "function") {
            const timer = window.requestIdleCallback(complete, { timeout: AUTO_SYNC_MAX_BATCH_WAIT_MS });
            cancelStartupTurn = () => { window.cancelIdleCallback(timer); cancelStartupTurn = undefined; resolve(); };
        } else {
            const timer = window.setTimeout(complete, 0);
            cancelStartupTurn = () => { window.clearTimeout(timer); cancelStartupTurn = undefined; resolve(); };
        }
    });
    const startStartupInspection = () => {
        if (startupRunning || stopped || !startupProjects.size) return;
        startupRunning = true;
        void (async () => {
            const epoch = startupEpoch, userId = identity;
            const active = () => !stopped && epoch === startupEpoch && Boolean(userId)
                && useUserStore.getState().sessionStatus === "authenticated" && useUserStore.getState().user?.id === userId;
            const stillObserved = (project: CanvasProject) => active() && startupProjects.has(project.id) && observed.get(project.id) === project;
            await startupTurn();
            if (!active() || !userId) return;
            const candidates = [...startupProjects].map(id => observed.get(id)).filter((p): p is CanvasProject => Boolean(p));
            type StartupState = Awaited<ReturnType<typeof readCanvasProjectStartupState>>;
            let initial: StartupState | undefined;
            try { initial = await readCanvasProjectStartupState(); } catch { /* The ordinary recovery path below reports storage failures. */ }
            const durable = new Map(initial?.projects.map(p => [p.id, p]));
            const confirmed = new Map<string, number>();
            // The persisted summary can lag a completed durable receipt after
            // closing/reloading. It is only a hint; the ledger proves equality.
            const mayCheckReceipt = (cloud?: CanvasCloudSummary) => Boolean(cloud
                && ["synced", "pending", "syncing"].includes(cloud.state)
                && !cloud.pendingMediaCount && !cloud.failedMediaCount);
            const matchesLive = (project: CanvasProject) => {
                const live = useCanvasStore.getState().openProject(project.id);
                return Boolean(stillObserved(project) && live?.cloud && maySubmit(live, userId) && !hasPendingCanvasDocumentSave(project.id)
                    && sameCanvasProjectSaveContent(project, live) && live.cloud?.userId === userId && live.cloud.cloudProjectId === project.cloud?.cloudProjectId
                    && live.cloud.revision === project.cloud?.revision && mayCheckReceipt(live.cloud));
            };
            for (const project of candidates) {
                await startupTurn();
                if (!active()) return;
                const cloud = project.cloud, saved = durable.get(project.id);
                const checked = beginCanvasSaveTiming(project.id, "startup-check");
                if (!initial || !cloud?.cloudProjectId || !cloud.revision || !matchesLive(project)
                    || !saved?.cloud || saved.cloud.userId !== userId || saved.cloud.cloudProjectId !== cloud.cloudProjectId || saved.cloud.revision !== cloud.revision) {
                    checked("unconfirmed", { reason: !initial ? "CHECK_FAILED" : !cloud?.cloudProjectId || !cloud.revision ? "LOCAL_IDENTITY_MISSING"
                        : cloud.pendingMediaCount ? "LOCAL_PENDING_MEDIA" : cloud.failedMediaCount ? "LOCAL_FAILED_MEDIA"
                        : hasPendingCanvasDocumentSave(project.id) ? "LOCAL_PENDING_WRITE" : "STARTUP_INELIGIBLE" }); continue;
                }
                try {
                    if (canvasSaveContent(saved) !== canvasSaveContent(project)) {
                        checked("unconfirmed", { reason: "LOCAL_SNAPSHOT_MISMATCH" }); continue;
                    }
                    const reusable = await cloudCoordinator.canReuseConfirmedSnapshot({
                        session: { status: "authenticated", user: { id: userId } }, localProjectId: project.id,
                        snapshot: saved, cloudProjectId: cloud.cloudProjectId, revision: cloud.revision, requireCompleteMedia: true,
                        onRejected: isCanvasSaveTimingEnabled() ? (reason, field) => checked("unconfirmed", { reason, field }) : undefined,
                    });
                    if (reusable && matchesLive(project)) { confirmed.set(project.id, initial.projectVersions[project.id] ?? 0); checked(); }
                    else checked("unconfirmed", { reason: "LOCAL_STATE_CHANGED" });
                } catch { checked("failed", { reason: "CHECK_FAILED" }); /* Ordinary recovery retains ownership. */ }
            }
            // Receipt checks release the store lock. Re-read once for the whole
            // pass so cross-tab edits/deletions made during those awaits cannot
            // turn an old inspection into permission to skip their recovery.
            durable.clear();
            initial = undefined;
            let latest: StartupState | undefined;
            if (confirmed.size && active()) {
                await startupTurn();
                try { latest = await readCanvasProjectStartupState(); } catch { /* Fall back without trusting stale versions. */ }
            }
            const latestProjects = new Map(latest?.projects.map(p => [p.id, p]));
            for (const project of candidates) {
                if (!active()) return;
                if (!stillObserved(project)) continue; // An edit uses the normal debounce/explicit-save path.
                const finalCloud = latestProjects.get(project.id)?.cloud;
                if (latest && confirmed.has(project.id) && finalCloud && finalCloud.userId === userId
                    && finalCloud?.cloudProjectId === project.cloud?.cloudProjectId && finalCloud?.revision === project.cloud?.revision
                    && mayCheckReceipt(finalCloud)
                    && (latest.projectVersions[project.id] ?? 0) === confirmed.get(project.id)
                    && matchesLive(project)) {
                    startupProjects.delete(project.id);
                    if (project.cloud?.state !== "synced") publishCloudSummary(project.id, { ...project.cloud!, state: "synced", blockedReason: undefined });
                    continue;
                }
                await startupTurn();
                if (!stillObserved(project)) continue;
                const live = useCanvasStore.getState().openProject(project.id);
                startupProjects.delete(project.id);
                // Hand genuine recovery back to its existing runner. A slow
                // network request must not hold up inspection of other projects.
                const unchanged = () => active() && observed.get(project.id) === project
                    && sameCanvasProjectSaveContent(project, useCanvasStore.getState().openProject(project.id));
                if (live && maySubmit(live, userId)) void resumeCanvasCloudSave(project.id, unchanged).catch(() => {
                    if (unchanged()) observed.delete(project.id);
                });
            }
        })().finally(() => { startupRunning = false; startStartupInspection(); });
    };
    // While a snapshot waits for its batch the local project still carries the last
    // confirmed cloud summary, which would display "synced" over unsaved edits. Mark
    // only a content change (not a summary write) and only while the cloud said synced.
    const markPendingContent = (project: CanvasProject, userId: string) => {
        const changed = !sameCanvasProjectSaveContent(dirtySnapshots.get(project.id), project);
        dirtySnapshots.set(project.id, project);
        // A previous in-flight save can confirm while newer content is waiting.
        if (project.cloud?.state === "synced") useCanvasStore.getState().updateProjectCloudSummary(project.id, { ...project.cloud, userId, state: "pending", blockedReason: undefined });
        return changed;
    };
    /**
     * Scans the store. Without `flush` it only records what changed and reports the
     * change, so a debounced edit is not submitted before its batch is due; with
     * `flush` (the batch timer) it hands the newest snapshots to the runner.
     */
    const submitChanges = (flush = false) => {
        const { sessionStatus, user } = useUserStore.getState();
        const userId = sessionStatus === "authenticated" ? user?.id : undefined;
        if (identity !== userId) {
            if (userId && recordStartup) { recordStartup = false; setCanvasSaveTimingEnabled(true); }
            startupEpoch++;
            startupProjects.clear();
            cancelStartupTurn?.();
            observed.clear();
            dirtySnapshots.clear();
            // A local project id is not an account identity. Never carry source
            // labels from the previous signed-in account into the next account.
            pendingChangeBatches.clear();
            identity = userId;
        }
        const { hydrated, projects } = useCanvasStore.getState();
        if (!userId || !hydrated) return false;
        let changed = false;
        for (const id of new Set([...observed.keys(), ...dirtySnapshots.keys()])) {
            if (!projects.some((project) => project.id === id)) { observed.delete(id); dirtySnapshots.delete(id); startupProjects.delete(id); }
        }
        for (const project of projects) {
            if (!maySubmit(project, userId)) continue;
            const previous = observed.get(project.id);
            if (sameCanvasProjectSaveContent(previous, project)) continue;
            startupProjects.delete(project.id);
            // Observe a newly hydrated project immediately. Otherwise an edit in
            // its first debounce window could be mistaken for a restored snapshot.
            if (!flush && previous) { changed = markPendingContent(project, userId) || batchTimer === undefined || changed; continue; }
            observed.set(project.id, project);
            if (!previous && project.cloud?.cloudProjectId) {
                startupProjects.add(project.id);
                continue;
            }
            const submission = previous
                ? submitCanvasProjectPersistence({ hydrated: true, projectLoaded: true, change: "edited", session: { status: "authenticated", user: { id: userId } }, project })
                : resumeCanvasCloudSave(project.id);
            void submission.catch(() => {
                if (identity === userId && observed.get(project.id) === project) observed.delete(project.id);
            });
        }
        startStartupInspection();
        return changed;
    };
    const flushBatch = () => {
        if (batchTimer !== undefined) window.clearTimeout(batchTimer);
        batchTimer = undefined;
        batchStartedAt = undefined;
        submitChanges(true);
    };
    // A content change waits one debounce so a drag or resize submits once, but never
    // longer than the maximum wait, so continuous editing cannot starve cloud saving.
    const scheduleSubmitChanges = () => {
        batchStartedAt ??= now();
        const deadline = Math.min(batchStartedAt + AUTO_SYNC_MAX_BATCH_WAIT_MS, now() + AUTO_SYNC_EDIT_DEBOUNCE_MS);
        if (batchTimer !== undefined) window.clearTimeout(batchTimer);
        batchTimer = window.setTimeout(flushBatch, deadline - now());
    };
    const scheduler = createCanvasCloudAutoSync({
        readBudget: candidate => canvasHistoryRecoveryStorage.getItem(JSON.stringify(["save", canvasCloudRetryBudgetKey(candidate)])),
        writeBudget: async (candidate, budget) => {
            let accepted = false;
            await canvasHistoryRecoveryStorage.updateItem<CanvasCloudRetryBudget>(JSON.stringify(["save", canvasCloudRetryBudgetKey(candidate)]), current => {
                if (current && current.attempts >= budget.attempts) return current;
                accepted = true;
                return budget;
            });
            return accepted;
        },
        readCandidates: () => {
            const { sessionStatus, user } = useUserStore.getState();
            const { hydrated, projects } = useCanvasStore.getState();
            const local = useCanvasLocalSaveStatus.getState();
            if (!hydrated || sessionStatus !== "authenticated" || !user?.id) return [];
            return projects.flatMap((project) =>
                !startupProjects.has(project.id) && project.cloud?.userId === user.id && (!local.error || mayUseCanvasPagePersistence(project.id, user.id, project.cloud?.cloudProjectId)) && !local.conflicts[project.id] && maySyncCanvasInThisPage(project.cloud?.cloudProjectId, user.id) ? [{ ...project.cloud, localProjectId: project.id, snapshotVersion: project.updatedAt }] : [],
            );
        },
        retry: async ({ userId, localProjectId }) => {
            const current = useUserStore.getState();
            if (current.sessionStatus !== "authenticated" || current.user?.id !== userId) return;
            await retryCanvasProjectPersistence({ session: { status: "authenticated", user: { id: userId } }, localProjectId, background: true });
        },
        isOnline: () => navigator.onLine,
        now: Date.now,
        random: Math.random,
        setTimer: (run, delay) => window.setTimeout(run, delay),
        clearTimer: (timer) => window.clearTimeout(timer),
    });
    let stopped = false;
    let scanQueued = false;
    let scanImmediately = false;
    const refresh = (immediate = false) => {
        // Escalate an already queued scan: a control wake must not be absorbed by an
        // ordinary store microtask queued in the same tick.
        scanImmediately ||= immediate;
        if (stopped || scanQueued) return;
        scanQueued = true;
        queueMicrotask(() => {
            scanQueued = false;
            if (stopped) return;
            const runNow = scanImmediately;
            scanImmediately = false;
            // A summary write (pending marker, cloud confirmation) is not an edit, so it
            // must not start or move a batch. Ordinary edits only arm the batch; a control
            // event submits at once, because a hidden page may never reach the timer.
            if (runNow) flushBatch();
            else if (submitChanges()) scheduleSubmitChanges();
            if (runNow) scheduler.wake();
            else scheduler.refresh();
        });
    };
    const wake = () => refresh(true);
    const unsubscribers = [
        subscribeCanvasEditorChanges(wake),
        useCanvasStore.subscribe(() => refresh()),
        useCanvasLocalSaveStatus.subscribe(() => refresh()),
        useUserStore.subscribe((current, previous) => {
            if (current.user?.id !== previous.user?.id) resetCanvasSaveTiming();
            if (current.user?.id !== previous.user?.id) resetCanvasSaveDiagnostics();
            if (current.user?.id !== previous.user?.id || current.sessionStatus !== previous.sessionStatus) wake();
        }),
    ];
    const visible = () => {
        // Hidden-page timers may be suspended. Flush the last editing batch
        // while this event still runs; the durable queue owns any later retry.
        wake();
    };
    window.addEventListener("online", wake);
    window.addEventListener("offline", scheduler.refresh);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", visible);
    refresh();
    return () => {
        stopped = true;
        startupEpoch++;
        startupProjects.clear();
        cancelStartupTurn?.();
        window.removeEventListener('pointerdown', inputDown, true);
        window.removeEventListener('pointerup', inputUp, true);
        window.removeEventListener('pointercancel', inputUp, true);
        window.removeEventListener('touchend', touchEnd, true);
        window.removeEventListener('touchcancel', touchEnd, true);
        window.removeEventListener('blur', inputReset);
        window.removeEventListener('keydown', inputKey, true);
        window.removeEventListener('compositionstart', inputStart, true);
        window.removeEventListener('compositionend', inputEnd, true);
        window.removeEventListener('wheel', inputWheel, true);
        inputReset();
        if (batchTimer !== undefined) window.clearTimeout(batchTimer);
        batchTimer = undefined;
        scheduler.stop();
        unsubscribers.forEach((unsubscribe) => unsubscribe());
        window.removeEventListener("online", wake);
        window.removeEventListener("offline", scheduler.refresh);
        window.removeEventListener("focus", wake);
        document.removeEventListener("visibilitychange", visible);
    };
}

export function canvasProjectCloudSnapshot(project: CanvasProject): CanvasCloudLocalSnapshot {
    return structuredClone({
        title: project.title,
        ...(project.sharedText ? { sharedText: project.sharedText } : {}),
        ...(project.editOrder ? { editOrder: project.editOrder } : {}),
        backgroundMode: project.backgroundMode,
        showImageInfo: project.showImageInfo,
        viewport: project.viewport,
        recentEditedNodeIds: project.recentEditedNodeIds,
        nodes: project.nodes,
        connections: project.connections,
    });
}

export function canvasProjectCloudState(session: CanvasCloudSyncSession, project?: CanvasProject) {
    if (session.status === "loading" || session.status === "unavailable") return "pending" as const;
    if (session.status === "blocked") return "blocked" as const;
    return session.status === "authenticated" && session.user?.id && project?.cloud?.userId === session.user.id ? project.cloud.state : ("local" as const);
}

export function canvasProjectCloudBlockedReason(session: CanvasCloudSyncSession, project?: CanvasProject) {
    if (session.status === "blocked") return "AUTH_BLOCKED" as const;
    return session.status === "authenticated" && session.user?.id && project?.cloud?.userId === session.user.id && project.cloud.state === "blocked" ? project.cloud.blockedReason : undefined;
}

function sameCanvasProjectSaveContent(left: CanvasProject | null | undefined, right: CanvasProject | null | undefined) {
    return Boolean(
        left &&
        right &&
        left.id === right.id &&
        left.title === right.title &&
        left.nodes === right.nodes &&
        left.connections === right.connections &&
        // These are part of the cloud receipt even when visible content is unchanged.
        left.editOrder === right.editOrder &&
        left.sharedText?.version === right.sharedText?.version &&
        left.sharedText?.state === right.sharedText?.state &&
        left.backgroundMode === right.backgroundMode &&
        left.showImageInfo === right.showImageInfo,
    );
}

export async function submitLatestCanvasProjectAfterLocalSave({
    localProjectId,
    flushLocalSave,
    readProject,
    submit,
    observe,
}: {
    localProjectId: string;
    flushLocalSave?: () => Promise<void>;
    readProject: (localProjectId: string) => CanvasProject | null | undefined;
    submit: (project: CanvasProject) => Promise<CanvasCloudSyncAttemptResult | undefined>;
    observe: (project: CanvasProject) => void;
}) {
    while (true) {
        const projectBeforeLocalSave = readProject(localProjectId);
        await flushLocalSave?.();
        const project = readProject(localProjectId);
        if (!project || project.id !== localProjectId) return;
        if (projectBeforeLocalSave && !sameCanvasProjectSaveContent(project, projectBeforeLocalSave)) continue;
        observe(project);
        const result = await submit(project);
        const current = readProject(localProjectId);
        // Server reconciliation can replace equal arrays/Yjs encodings. The existing
        // exact receipt covers that document; reference inequality alone is no edit.
        if (sameCanvasProjectSaveContent(current, project) || (current && isCanvasPageDocumentConfirmed(localProjectId, current))) return result;
    }
}

export function createCanvasProjectPersistenceRunner(coordinator: PersistenceCoordinator, onSummary: (localProjectId: string, summary: CanvasCloudSummary) => void, acceptSavedProject: SavedProjectBoundary = withSavedProject) {
    // Share only concurrent canonical admission. Each caller retains its own
    // drain/retry/cancellation contract; no receipt or replacement queue is cached.
    const admissions = new Map<string, { input: PersistenceInput; promise: ReturnType<typeof admit> }>();
    function acceptAdmission(input: PersistenceInput, userId: string) {
        if (input.signal || input.requiredGeneration) return admit(input, userId);
        const key = JSON.stringify([userId, input.project.id]);
        const current = admissions.get(key), previous = current?.input;
        if (previous && previous.change === input.change
            && previous.project.cloud?.userId === input.project.cloud?.userId
            && previous.project.cloud?.cloudProjectId === input.project.cloud?.cloudProjectId
            && previous.project.cloud?.revision === input.project.cloud?.revision
            && (sameCanvasProjectSaveContent(previous.project, input.project)
                || canvasSaveContent(previous.project) === canvasSaveContent(input.project))) return current!.promise;
        const release = () => { if (admissions.get(key) === entry) admissions.delete(key); };
        const entry = { input, promise: Promise.resolve().then(() => admit(input, userId)).finally(release) };
        admissions.set(key, entry);
        return entry.promise;
    }
    async function admit(input: PersistenceInput, userId: string) {
        input.signal?.throwIfAborted();
        const session = { status: "authenticated" as const, user: { id: userId } };
        let queued = false;
        let restoreReceipt = false;
        let result: CanvasCloudSyncAttemptResult | undefined;
        let ownedCloud: NonNullable<CanvasProject["cloud"]> | undefined;
        await acceptSavedProject(input.project, async (project) => {
            // A generation may have stopped while waiting for the shared local
            // writer. Do not queue its obsolete snapshot after that wait ends.
            input.signal?.throwIfAborted();
            ownedCloud = project.cloud?.userId === userId && project.cloud.cloudProjectId ? project.cloud : undefined;
            if (project.cloud?.cloudProjectId && !ownedCloud) return;
            const pendingChange = peekCanvasChangeContext(project.id);
            const pageConfirmed = !pendingChange && isCanvasPageDocumentConfirmed(project.id, project);
            if (!pendingChange && (pageConfirmed
                || (input.change === "restored" && ownedCloud?.cloudProjectId && ownedCloud.revision && await coordinator.canReuseConfirmedSnapshot?.({
                    session, localProjectId: project.id, snapshot: project,
                    cloudProjectId: ownedCloud.cloudProjectId, revision: ownedCloud.revision,
                })))) {
                // Still drain the durable ledger: a pending mutation cannot be hidden
                // by an older page summary. An unopened project uses the same exact
                // durable receipt; page registration is not a persistence requirement.
                // Ordinary edits never add a ledger comparison to the save cadence.
                restoreReceipt = !pageConfirmed;
                queued = true;
                return;
            }
            let snapshot: CanvasCloudLocalSnapshot;
            try {
                snapshot = canvasProjectCloudSnapshot(project);
            } catch {
                const blocked = blockedCloudSummary(userId, "CANVAS_INCOMPATIBLE", ownedCloud);
                result = blocked;
                onSummary(input.project.id, blocked);
                return;
            }
            const changeContext = claimCanvasChangeContext(project.id, { complete: input.change !== "restored" });
            try {
                await coordinator.queue({
                    session,
                    localProjectId: project.id,
                    snapshot,
                    expectedCloudProjectId: ownedCloud?.cloudProjectId,
                    changeContext,
                });
                queued = true;
            } catch (error) {
                // queue() is the durable boundary. If it throws before recording the
                // context, a later synced recovery summary must not settle this batch.
                restoreCanvasChangeContextClaim(project.id, changeContext.batchId);
                const blocked = blockedCloudSummary(userId, persistenceFailureReason(error), ownedCloud);
                result = blocked;
                onSummary(input.project.id, blocked);
            }
        }, input.change === "restored");
        return { queued, restoreReceipt, result, ownedCloud };
    }
    async function submit(input: PersistenceInput): Promise<CanvasCloudSyncAttemptResult | undefined> {
        input.signal?.throwIfAborted();
        const userId = input.session.status === "authenticated" ? input.session.user?.id : undefined;
        if (!input.hydrated || !input.projectLoaded || !input.project.id || !userId) return;
        const session = { status: "authenticated" as const, user: { id: userId } };
        const admitted = await acceptAdmission(input, userId);
        const { queued, restoreReceipt, ownedCloud } = admitted;
        let { result } = admitted;
        try {
            input.signal?.throwIfAborted();
            // Re-publish the real saved receipt outside the canonical lock. An
            // empty drain alone cannot confirm a freshly mounted page. Recovery
            // rechecks identity and the durable fence; it never creates a save.
            if (restoreReceipt) await coordinator.retry({ session, localProjectId: input.project.id });
            input.signal?.throwIfAborted();
            if (queued) result = await coordinator.drainPending({ session, localProjectId: input.project.id, retryBlockedMedia: input.retryBlockedMedia, requiredGeneration: input.requiredGeneration, signal: input.signal });
        } catch (error) {
            if (input.signal?.aborted) throw error;
            const blocked = blockedCloudSummary(userId, persistenceFailureReason(error), ownedCloud);
            result = blocked;
            onSummary(input.project.id, blocked);
        }
        return result;
    }

    async function retry(input: { session: CanvasCloudSyncSession; localProjectId: string; background?: boolean }): Promise<CanvasCloudSyncAttemptResult | undefined> {
        const userId = input.session.status === "authenticated" ? input.session.user?.id : undefined;
        if (!userId) return;
        let accepted = false;
        let ownedCloud: NonNullable<CanvasProject["cloud"]> | undefined;
        await acceptSavedProject({ id: input.localProjectId }, async (project) => {
            accepted = true;
            if (project.cloud?.userId === userId && project.cloud.cloudProjectId) ownedCloud = project.cloud;
        }, input.background);
        if (!accepted) return;
        try {
            const result = await coordinator.retry({ session: { status: "authenticated", user: { id: userId } }, localProjectId: input.localProjectId });
            if (result.state === "local" && ownedCloud) {
                const blocked = blockedCloudSummary(userId, "REMOTE_REQUEST_FAILED", ownedCloud);
                onSummary(input.localProjectId, blocked);
                return blocked;
            }
            return result;
        } catch (error) {
            const blocked = blockedCloudSummary(userId, persistenceFailureReason(error), ownedCloud);
            onSummary(input.localProjectId, blocked);
            if (blocked.blockedReason === "CANVAS_INCOMPATIBLE") return blocked;
        }
    }

    return { submit, retry };
}

/** Node retry reuses the durable media queue and the current account boundary. */
export async function retryCanvasMediaUpload(localProjectId: string) {
    const { sessionStatus, user } = useUserStore.getState();
    return cloudCoordinator.drainPending({ session: { status: sessionStatus, user }, localProjectId, retryBlockedMedia: true });
}
