import { projectCanvasCloudDocument, restoreCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-document";
import { canvasProjectMediaContentPath, getCanvasProjectMediaMetadata } from "@/services/api/canvas-project-media";
import { canReuseConfirmedCanvasProject } from "@/services/canvas-project-persistence";
import { getCanvasProject, getCanvasProjectSummary } from "@/services/api/canvas-projects";
import type { CanvasOpenReadOptions } from "@/services/api/canvas-open-read";
import { adoptCanvasCloudProject } from "@/services/canvas-cloud-project-adoption";
import { canvasCloudProjectOpenLockName } from "@/services/canvas-cloud-sync-ledger";
import { reportCanvasCloudAdoption, type CanvasChangeAdoptionInput } from "@/services/canvas-change-diagnostics";
import { canvasCloudMediaStorageKey, canvasUnresolvedCloudMediaReference } from "@/services/canvas-cloud-media-identity";
import { acceptCanvasCloudProject, flushCanvasLocalSave, readCanvasCanonicalState, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasImportProjectOptions, CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasCloudLocalSnapshot, CanvasCloudLocalMediaBinding, CanvasCloudMediaKind, CanvasCloudMedia, CanvasCloudProject } from "@/types/canvas-cloud";
import type { CanvasCloudMediaLedgerBinding } from "@/types/canvas-cloud-sync";
import type { CanvasNodeData, CanvasNodeImage, CanvasNodeMetadata } from "@/types/canvas";

type ImportProject = (project: Partial<CanvasProject>, options?: CanvasImportProjectOptions) => string;
type RetryableReadError = { status?: number; retryAfterMs?: number };
/** 接纳诊断的注入点：默认写本机诊断缓存，测试与未来调用者都能替换或关闭。 */
type ReportChangeDiagnostic = (input: CanvasChangeAdoptionInput) => void;

export type CanvasCloudRestoreDependencies = {
    getCanvasProject: typeof getCanvasProject;
    getCanvasProjectSummary?: typeof getCanvasProjectSummary;
    canReuseLocalProject?: typeof canReuseConfirmedCanvasProject;
    getCanvasProjectMediaMetadata: typeof getCanvasProjectMediaMetadata;
    getCurrentUserId: () => string | undefined;
    confirmProject: (projectId: string) => Promise<void>;
    sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    random: () => number;
    scheduleTimeout?: (callback: () => void, milliseconds: number) => unknown;
    cancelTimeout?: (handle: unknown) => void;
    makeId?: () => string;
    findCanonicalLocalProject?: (userId: string, cloudProjectId: string) => Promise<CanvasProject | undefined>;
    adoptProject?: typeof adoptCanvasCloudProject;
    bindLocalProject?: (localProjectId: string, cloud: NonNullable<CanvasProject["cloud"]>) => void;
    replaceCanonicalProject?: typeof acceptCanvasCloudProject;
    withProjectOpenLock?: (userId: string, cloudProjectId: string, operation: () => Promise<string>) => Promise<string>;
    /** 云端接纳本机文档的前后自报；默认写本机诊断缓存，测试可替换。 */
    reportChangeDiagnostic?: ReportChangeDiagnostic;
};

export type CanvasCloudRestoreOptions = CanvasOpenReadOptions & { signal?: AbortSignal; onCommitStarted?: (nodes: CanvasNodeData[]) => void; confirmedContent?: CanvasCloudLocalSnapshot; reuseLocal?: boolean };

const DOWNLOAD_RETRY_DELAYS_MS = [1_000, 3_000] as const;
const DOWNLOAD_RETRY_JITTER_MS = 200;

const defaultDependencies: CanvasCloudRestoreDependencies = {
    getCanvasProjectSummary,
    canReuseLocalProject: canReuseConfirmedCanvasProject,
    getCanvasProject: (id, signal, options) => getCanvasProject(id, signal, { ...options, includeMedia: true }),
    getCanvasProjectMediaMetadata,
    getCurrentUserId: () => {
        const { sessionStatus, user } = useUserStore.getState();
        return sessionStatus === "authenticated" ? user?.id : undefined;
    },
    confirmProject: async (projectId) => {
        await flushCanvasLocalSave(projectId);
    },
    sleep: abortableSleep,
    random: Math.random,
    scheduleTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
    cancelTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    makeId: () => crypto.randomUUID(),
    findCanonicalLocalProject: async (userId, cloudProjectId) => (await readCanvasCanonicalState("last-committed", { userId, cloudProjectId })).projects.find((project) => project.cloud?.userId === userId && project.cloud.cloudProjectId === cloudProjectId),
    adoptProject: adoptCanvasCloudProject,
    bindLocalProject: (localProjectId, cloud) => useCanvasStore.getState().updateProjectCloudSummary(localProjectId, cloud),
    replaceCanonicalProject: acceptCanvasCloudProject,
    reportChangeDiagnostic: reportCanvasCloudAdoption,
    withProjectOpenLock: (userId, cloudProjectId, operation) => {
        const locks = typeof navigator === "undefined" ? undefined : (navigator.locks as unknown as { request<T>(name: string, callback: () => Promise<T>): Promise<T> });
        return locks ? locks.request(canvasCloudProjectOpenLockName(userId, cloudProjectId), operation) : operation();
    },
};

type DownloadRequest = { mediaId: string; expectedKinds: Set<CanvasCloudMediaKind> };
export type StoredMedia = CanvasCloudMedia & { storageKey: string };
export type UnresolvedMedia = { mediaId: string; mediaKind?: CanvasCloudMediaKind };

const PARTIAL_MEDIA_WARNING = "部分云端素材暂时无法读取，原引用已保留";
const MISSING_MEDIA_WARNING = "云端素材暂时无法读取，原引用已保留";

/** Saving may accept a few newer fields. Resolve only their media descriptors;
 * this does not import a project, fetch original bytes, or replace local state. */
export async function prepareCanvasCloudReceiptDocument(project: Pick<CanvasCloudProject, "id" | "document">, mediaNodeIds: ReadonlySet<string>, signal?: AbortSignal) {
    const restored = restoreCanvasCloudDocument(project.document);
    const nodes = restored.nodes.filter(node => mediaNodeIds.has(node.id));
    const bindings = restored.mediaBindings.filter(binding => mediaNodeIds.has(binding.nodeId));
    const stored = new Map<string, StoredMedia>();
    const requests = collectDownloadRequests(nodes, bindings);
    for (let cursor = 0; cursor < requests.length; cursor += 3) {
        await Promise.all(requests.slice(cursor, cursor + 3).map(async ({ mediaId, expectedKinds }) => {
            const media = await getCanvasProjectMediaMetadata(project.id, mediaId, { signal });
            if (media.id !== mediaId || media.projectId !== project.id || expectedKinds.size > 1 || (expectedKinds.size && !expectedKinds.has(media.mediaKind))) {
                throw restoreError("云端备份中的媒体类型或身份无效", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
            }
            stored.set(mediaId, { ...media, storageKey: canvasCloudMediaStorageKey(media.mediaKind, project.id, media.fileReference || mediaId) });
        }));
    }
    applyMediaBindings(nodes, bindings, stored, new Map(), project.id);
    return restored;
}

/** Recheck failed local descriptors on open, without loading a remote canvas.
 * The caller applies these facts only to the exact metadata inspected here. */
export async function prepareCanvasMediaRecovery(snapshot: CanvasCloudLocalSnapshot, projectId: string, signal?: AbortSignal,
    readMetadata = getCanvasProjectMediaMetadata) {
    const recovered = new Map<CanvasNodeMetadata, CanvasNodeMetadata>();
    for (const node of snapshot.nodes) {
        if (!node.metadata?.cloudRestoreWarning || node.metadata.status === "loading") continue;
        if (signal?.aborted) break;
        const projection = projectCanvasCloudDocument({ ...snapshot, nodes: [node], connections: [] }, { preservedCloudProjectId: projectId });
        if (!projection.document) continue;
        const restored = restoreCanvasCloudDocument(projection.document);
        const requests = collectDownloadRequests(restored.nodes, restored.mediaBindings);
        if (!requests.length) continue;
        const stored = new Map<string, StoredMedia>();
        try {
            for (let cursor = 0; cursor < requests.length; cursor += 3) {
                await Promise.all(requests.slice(cursor, cursor + 3).map(async ({ mediaId, expectedKinds }) => {
                    const media = await readMetadata(projectId, mediaId, { signal });
                    if (media.id !== mediaId || media.projectId !== projectId || expectedKinds.size > 1 || (expectedKinds.size && !expectedKinds.has(media.mediaKind))) {
                        throw restoreError("云端备份中的媒体类型或身份无效", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                    }
                    stored.set(mediaId, { ...media, storageKey: canvasCloudMediaStorageKey(media.mediaKind, projectId, media.fileReference || mediaId) });
                }));
            }
            const copy = { ...node, metadata: { ...node.metadata } };
            applyMediaBindings([copy], restored.mediaBindings, stored, new Map(), projectId);
            recovered.set(node.metadata, copy.metadata!);
        } catch {
            // Retain this node's warning and references; another node may recover.
        }
    }
    return recovered;
}

export async function openCanvasCloudProject(projectId: string, importProject: ImportProject, dependencies: CanvasCloudRestoreDependencies = defaultDependencies, options: CanvasCloudRestoreOptions = {}): Promise<string> {
    const startingUserId = dependencies.getCurrentUserId();
    if (!startingUserId) throw restoreError("请先登录后再恢复云端备份", "CANVAS_CLOUD_RESTORE_AUTH_REQUIRED");
    const open = () => restoreCanvasCloudProject(projectId, importProject, dependencies, options, startingUserId);
    return await (dependencies.withProjectOpenLock ? dependencies.withProjectOpenLock(startingUserId, projectId, open) : open());
}

async function restoreCanvasCloudProject(projectId: string, importProject: ImportProject, dependencies: CanvasCloudRestoreDependencies, options: CanvasCloudRestoreOptions, startingUserId: string) {
    const stored = new Map<string, StoredMedia>();
    const unresolved = new Map<string, UnresolvedMedia>();
    try {
        throwIfInactive(options.signal, dependencies, startingUserId);
        const existingProject = await dependencies.findCanonicalLocalProject?.(startingUserId, projectId);
        throwIfInactive(options.signal, dependencies, startingUserId);
        if (options.reuseLocal !== false && existingProject && dependencies.getCanvasProjectSummary && dependencies.canReuseLocalProject) {
            const summary = await dependencies.getCanvasProjectSummary(projectId, options.signal, options);
            throwIfInactive(options.signal, dependencies, startingUserId);
            if (await dependencies.canReuseLocalProject(existingProject, summary.revision)) {
                throwIfInactive(options.signal, dependencies, startingUserId);
                return existingProject.id;
            }
        }
        const cloudProject = await dependencies.getCanvasProject(projectId, options.signal, options);
        throwIfInactive(options.signal, dependencies, startingUserId);
        const restored = restoreCanvasCloudDocument(cloudProject.document);
        const requests = collectDownloadRequests(restored.nodes, restored.mediaBindings);
        const manifest = cloudProject.media && new Map(cloudProject.media.map(media => [media.id, media]));
        const descriptorPhase = createDescriptorPhase(dependencies, options.signal);

        // Small descriptors establish durable references. Opening never waits for
        // original bytes, browser decoding, or copying media into IndexedDB.
        try {
            for (let cursor = 0; cursor < requests.length; cursor += 3) {
                const results = await Promise.allSettled(
                    requests.slice(cursor, cursor + 3).map(async ({ mediaId, expectedKinds }) => {
                        if (expectedKinds.size > 1) throw restoreError("云端备份中的媒体类型或身份无效", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                        throwIfInactive(options.signal, dependencies, startingUserId);
                        if (descriptorPhase.didTimeout()) {
                            unresolved.set(mediaId, { mediaId, mediaKind: expectedKinds.values().next().value });
                            return;
                        }
                        let media: CanvasCloudMedia;
                        try {
                            // Older deployed backends omit the manifest. Only that version uses
                            // individual reads; missing entries in a manifest retain their identity.
                            const descriptor = manifest ? manifest.get(mediaId) : await waitForDescriptor(readMetadataWithRetry(cloudProject.id, mediaId, dependencies, startingUserId, descriptorPhase.signal), descriptorPhase.signal);
                            if (!descriptor) {
                                unresolved.set(mediaId, { mediaId, mediaKind: expectedKinds.values().next().value });
                                return;
                            }
                            media = descriptor;
                        } catch (error) {
                            // User cancellation and account changes always remain fatal.
                            throwIfInactive(options.signal, dependencies, startingUserId);
                            if (!(descriptorPhase.didTimeout() && error === descriptorPhase.signal.reason) && !isRecoverableDescriptorFailure(error)) throw error;
                            unresolved.set(mediaId, { mediaId, mediaKind: expectedKinds.values().next().value });
                            return;
                        }
                        throwIfInactive(options.signal, dependencies, startingUserId);
                        if (media.id !== mediaId || media.projectId !== cloudProject.id || (expectedKinds.size && !expectedKinds.has(media.mediaKind))) {
                            throw restoreError("云端备份中的媒体类型或身份无效", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                        }
                        stored.set(mediaId, { ...media, storageKey: canvasCloudMediaStorageKey(media.mediaKind, cloudProject.id, media.fileReference || mediaId) });
                    }),
                );
                const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
                if (failure) throw failure.reason;
            }
        } finally {
            descriptorPhase.dispose();
        }

        // A same-revision local mirror may still own the durable original for an
        // `upload:` placeholder whose background transfer has not finished. Keep
        // that exact local alias instead of replacing it with an unreadable cloud
        // URL during open reconciliation.
        const sameRevisionLocalNodes = existingProject?.cloud?.revision === cloudProject.revision ? existingProject.nodes : undefined;
        applyMediaBindings(restored.nodes, restored.mediaBindings, stored, unresolved, cloudProject.id, sameRevisionLocalNodes);
        const mediaBindings = await restoredLedgerBindings(cloudProject, stored, dependencies);
        throwIfInactive(options.signal, dependencies, startingUserId);
        options.onCommitStarted?.(restored.nodes);
        throwIfInactive(options.signal, dependencies, startingUserId);
        const restoredNodeIds = new Set(restored.nodes.map((node) => node.id));
        const localSource = {
            editOrder: restored.editOrder,
            sharedText: restored.sharedText,
            title: cloudProject.name,
            backgroundMode: restored.backgroundMode,
            showImageInfo: restored.showImageInfo,
            // Existing local projects own their browsing state. A first import
            // can still start at the view saved in an older cloud document.
            viewport: existingProject?.viewport || restored.viewport,
            recentEditedNodeIds: existingProject
                ? (existingProject.recentEditedNodeIds || []).filter((id) => restoredNodeIds.has(id))
                : restored.recentEditedNodeIds,
            nodes: restored.nodes,
            connections: restored.connections,
        };
        const projected = projectCanvasCloudDocument(localSource, {
            preservedCloudProjectId: cloudProject.id,
            mediaIdsByLocalKey: {
                // applyMediaBindings retained these exact same-revision local
                // aliases. Projection must retain their upload placeholders too;
                // this is a document identity, never a completed-file receipt.
                ...pendingLocalMediaAliases(restored.nodes, restored.mediaBindings),
                ...Object.fromEntries(Object.entries(mediaBindings).flatMap(([key, binding]) => binding.mediaId ? [[key, binding.mediaId]] : [])),
            },
        });
        if (!projected.document) throw restoreError("云端画布保存基准无法读取", "CANVAS_CLOUD_RESTORE_INVALID");
        const baseline = { document: cloudProject.document, projectedDocument: projected.document, snapshot: localSource };
        // 接纳诊断只在真正的替换/接纳处自报一次，身份用开始时捕获的 userId 与云项目编号。
        const beforeNodeIds = (existingProject?.nodes || []).map((node) => node.id);
        const adoptionBase = {
            projectId: cloudProject.id,
            ownerId: startingUserId,
            beforeNodeIds,
        };
        let terminalReported = false;
        const reportAdoption = (outcome: CanvasChangeAdoptionInput["outcome"], extra: Partial<CanvasChangeAdoptionInput> = {}) => {
            // started 不是终态：只有 completed/failed 才阻止后续终态报告。
            if (outcome !== "started") terminalReported = true;
            // 诊断自报失败不能改变接纳结果，回调同步抛错也在这里隔离。
            try {
                dependencies.reportChangeDiagnostic?.({
                    ...adoptionBase,
                    localProjectId: existingProject?.id,
                    baseRevision: existingProject?.cloud?.revision,
                    revision: cloudProject.revision,
                    ...extra,
                    outcome,
                });
            } catch {
                // 只丢失本机诊断事实，接纳流程照常继续。
            }
        };
        if (existingProject?.cloud) {
            throwIfInactive(options.signal, dependencies, startingUserId);
            reportAdoption("started");
            const replacement = dependencies.replaceCanonicalProject || acceptCanvasCloudProject;
            const expectedLedgerRevision = existingProject.cloud.state === "pending" && existingProject.cloud.remoteRevision ? existingProject.cloud.remoteRevision : existingProject.cloud.revision;
            try {
                await (dependencies.adoptProject || adoptCanvasCloudProject)({
                    userId: startingUserId,
                    localProjectId: existingProject.id,
                    cloudProjectId: cloudProject.id,
                    revision: cloudProject.revision,
                    expectedRevision: expectedLedgerRevision,
                    clientCreateId: dependencies.makeId?.() || crypto.randomUUID(),
                    mediaBindings,
                    baseline,
                    snapshot: {
                        ...(existingProject.editOrder ? { editOrder: existingProject.editOrder } : {}),
                        title: existingProject.title,
                        backgroundMode: existingProject.backgroundMode,
                        showImageInfo: existingProject.showImageInfo,
                        viewport: existingProject.viewport,
                        recentEditedNodeIds: existingProject.recentEditedNodeIds,
                        nodes: existingProject.nodes,
                        connections: existingProject.connections,
                    },
                    commitCanonical: async (finalizeLedger) => {
                        await replacement({
                            localProjectId: existingProject.id,
                            expectedUserId: startingUserId,
                            expectedCloudProjectId: cloudProject.id,
                            expectedRevision: existingProject.cloud!.revision,
                            expectedContent: existingProject,
                            confirmedContent: options.confirmedContent,
                            source: localSource,
                            cloud: {
                                userId: startingUserId,
                                state: "pending",
                                cloudProjectId: cloudProject.id,
                                revision: cloudProject.revision,
                                remoteRevision: existingProject.cloud!.remoteRevision || existingProject.cloud!.revision,
                            },
                            isIdentityCurrent: () => dependencies.getCurrentUserId() === startingUserId,
                            onCanonicalPersisted: () => undefined,
                            finalizeCloudAdoption: finalizeLedger,
                        });
                        // 正式替换已经落盘：成功差异在这一刻报告，之后的本机确认失败不改变这个事实。
                        reportAdoption("completed", { localProjectId: existingProject.id, afterNodeIds: restored.nodes.map((node) => node.id) });
                        throwIfInactive(options.signal, dependencies, startingUserId);
                    },
                });
                // 已是同一版本时接纳回调不会真正替换内容：完成事实仍然成立，只是没有差异。
                if (!terminalReported) reportAdoption("completed");
            } catch (error) {
                if (!terminalReported) reportAdoption("failed");
                throw error;
            }
            throwIfInactive(options.signal, dependencies, startingUserId);
            dependencies.bindLocalProject?.(existingProject.id, { userId: startingUserId, state: "synced", cloudProjectId: cloudProject.id, revision: cloudProject.revision });
            // 本机确认失败不改变“已经接纳”这个事实，因此不在这里产生失败诊断。
            await dependencies.confirmProject(existingProject.id);
            throwIfInactive(options.signal, dependencies, startingUserId);
            return existingProject.id;
        }
        const localProjectId = importProject(localSource, {
            cloud: {
                userId: startingUserId,
                state: "pending",
                cloudProjectId: cloudProject.id,
                revision: cloudProject.revision,
            },
        });
        // 首次打开没有可比较的本机文档，但接纳本身仍前后各报一次，保持同一种事实形状。
        reportAdoption("started", { localProjectId });
        try {
            await (dependencies.adoptProject || adoptCanvasCloudProject)({
                userId: startingUserId,
                localProjectId,
                cloudProjectId: cloudProject.id,
                revision: cloudProject.revision,
                clientCreateId: dependencies.makeId?.() || crypto.randomUUID(),
                mediaBindings,
                baseline,
            });
        } catch (error) {
            if (!terminalReported) reportAdoption("failed", { localProjectId });
            throw error;
        }
        // 首次打开没有可比较的本机文档，完成报告不带增删编号。
        if (!terminalReported) reportAdoption("completed", { localProjectId });
        throwIfInactive(options.signal, dependencies, startingUserId);
        dependencies.bindLocalProject?.(localProjectId, { userId: startingUserId, state: "synced", cloudProjectId: cloudProject.id, revision: cloudProject.revision });
        await dependencies.confirmProject(localProjectId);
        throwIfInactive(options.signal, dependencies, startingUserId);
        return localProjectId;
    } catch (error) {
        throw error;
    }
}

async function restoredLedgerBindings(cloudProject: CanvasCloudProject, stored: Map<string, StoredMedia>, dependencies: CanvasCloudRestoreDependencies) {
    const bindings: Record<string, CanvasCloudMediaLedgerBinding> = {};
    for (const [mediaId, media] of stored) {
        const localKey = media.storageKey;
        const sourceIdentity = `cloudContentPath:${canvasProjectMediaContentPath(cloudProject.id, mediaId)}`;
        if (bindings[localKey]) {
            if (bindings[localKey].fingerprint !== media.sha256 || bindings[localKey].mediaKind !== media.mediaKind) {
                throw restoreError("云端备份中的媒体身份冲突", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
            }
            // Several authorized aliases can resolve to this same immutable
            // file. Retain every receipt instead of only the first occurrence.
            bindings[localKey].sourceIdentities = [...new Set([...(bindings[localKey].sourceIdentities || []), sourceIdentity])];
            continue;
        }
        bindings[localKey] = {
            localKey,
            fingerprint: media.sha256,
            mediaKind: media.mediaKind,
            contentType: media.contentType,
            uploadId: dependencies.makeId?.() || crypto.randomUUID(),
            mediaId: media.fileReference || mediaId,
            sourceIdentities: [sourceIdentity],
            sourceIdentityComplete: true,
        };
    }
    return bindings;
}

async function readMetadataWithRetry(projectId: string, mediaId: string, dependencies: CanvasCloudRestoreDependencies, startingUserId: string, signal?: AbortSignal) {
    for (let attempt = 0; ; attempt += 1) {
        throwIfInactive(signal, dependencies, startingUserId);
        try {
            return await dependencies.getCanvasProjectMediaMetadata(projectId, mediaId, { signal });
        } catch (error) {
            throwIfAborted(signal);
            const delay = retryDelay(error, attempt, dependencies.random);
            if (delay === undefined) {
                if (attempt >= DOWNLOAD_RETRY_DELAYS_MS.length && isTransientReadError(error)) {
                    throw Object.assign(new Error("云端媒体暂时无法读取，已停止恢复，请稍后重试"), {
                        code: "CANVAS_CLOUD_RESTORE_MEDIA_TEMPORARY_UNAVAILABLE",
                        cause: error,
                    });
                }
                throw error;
            }
            await dependencies.sleep(delay, signal);
            throwIfInactive(signal, dependencies, startingUserId);
        }
    }
}

function retryDelay(error: unknown, attempt: number, random: () => number) {
    const baseDelay = DOWNLOAD_RETRY_DELAYS_MS[attempt];
    if (baseDelay === undefined || isAbortError(error)) return undefined;
    const { status, retryAfterMs } = (error && typeof error === "object" ? error : {}) as RetryableReadError;
    if (status === 401 || status === 403) return undefined;
    if (status === 429) {
        if (!Number.isFinite(retryAfterMs) || retryAfterMs === undefined || retryAfterMs < 0) return undefined;
        return Math.max(baseDelay, retryAfterMs) + retryJitter(random);
    }
    if (status !== undefined && ![408, 425, 500, 502, 503, 504].includes(status)) return undefined;
    return baseDelay + retryJitter(random);
}

function isTransientReadError(error: unknown) {
    if (!error || typeof error !== "object" || isAbortError(error)) return false;
    const { status, retryAfterMs } = error as RetryableReadError;
    if (status === 429) return Number.isFinite(retryAfterMs) && retryAfterMs !== undefined && retryAfterMs >= 0;
    return status === undefined || [408, 425, 500, 502, 503, 504].includes(status);
}

function createDescriptorPhase(dependencies: CanvasCloudRestoreDependencies, outerSignal?: AbortSignal) {
    const controller = new AbortController();
    let timedOut = false;
    const schedule = dependencies.scheduleTimeout || ((callback: () => void, milliseconds: number) => setTimeout(callback, milliseconds));
    const cancel = dependencies.cancelTimeout || ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    const handle = schedule(() => {
        timedOut = true;
        controller.abort(restoreError("云端素材说明读取超时，原引用已保留", "CANVAS_CLOUD_RESTORE_MEDIA_PHASE_TIMEOUT"));
    }, 30_000);
    const abortFromOuter = () => controller.abort(outerSignal?.reason);
    if (outerSignal?.aborted) abortFromOuter();
    else outerSignal?.addEventListener("abort", abortFromOuter, { once: true });
    return {
        signal: controller.signal,
        didTimeout: () => timedOut,
        dispose: () => {
            cancel(handle);
            outerSignal?.removeEventListener("abort", abortFromOuter);
        },
    };
}

function waitForDescriptor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const aborted = () => reject(signal.reason);
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", aborted, { once: true });
        promise.then(
            (value) => {
                signal.removeEventListener("abort", aborted);
                resolve(value);
            },
            (error) => {
                signal.removeEventListener("abort", aborted);
                reject(error);
            },
        );
    });
}

function hasCloudRestoreWarning(project: CanvasProject) {
    return project.nodes.some((node) => Boolean(node.metadata?.cloudRestoreWarning));
}

function isRecoverableDescriptorFailure(error: unknown) {
    if (!error || typeof error !== "object") return false;
    const failure = error as RetryableReadError & { code?: string };
    return failure.status === 404 || failure.code === "CANVAS_CLOUD_RESTORE_MEDIA_TEMPORARY_UNAVAILABLE";
}

function retryJitter(random: () => number) {
    return Math.floor(Math.max(0, Math.min(1, random())) * DOWNLOAD_RETRY_JITTER_MS);
}

function collectDownloadRequests(nodes: CanvasNodeData[], bindings: CanvasCloudLocalMediaBinding[]) {
    const requests = new Map<string, DownloadRequest>();
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    const add = (mediaId: string, expectedKind?: CanvasCloudMediaKind) => {
        const request = requests.get(mediaId) || { mediaId, expectedKinds: new Set<CanvasCloudMediaKind>() };
        if (expectedKind) request.expectedKinds.add(expectedKind);
        requests.set(mediaId, request);
    };
    for (const binding of bindings) {
        const node = nodesById.get(binding.nodeId);
        const primaryKind = expectedPrimaryMediaKind(node?.type);
        if (binding.mediaId && primaryKind) add(binding.mediaId, primaryKind);
        if (binding.sourceMediaId) add(binding.sourceMediaId, "video");
        for (const slot of binding.imageMediaIds || []) add(slot.mediaId, "image");
        for (const slot of binding.retainedMediaIds || []) add(slot.mediaId, primaryKind);
        for (const mediaId of binding.referenceMediaIds || []) add(mediaId);
    }
    return Array.from(requests.values());
}

export function applyMediaBindings(nodes: CanvasNodeData[], bindings: CanvasCloudLocalMediaBinding[], stored: Map<string, StoredMedia>, unresolved: Map<string, UnresolvedMedia>, projectId: string, sameRevisionLocalNodes: CanvasNodeData[] = []) {
    const bindingsByNode = new Map(bindings.map((binding) => [binding.nodeId, binding]));
    const localNodesById = new Map(sameRevisionLocalNodes.map((node) => [node.id, node]));
    for (const node of nodes) {
        const binding = bindingsByNode.get(node.id);
        if (!binding) continue;
        const metadata: CanvasNodeMetadata = { ...node.metadata };
        const localMetadata = localNodesById.get(node.id)?.metadata;
        let hasUnresolved = false;
        if (binding.mediaId) {
            const media = stored.get(binding.mediaId);
            if (media) Object.assign(metadata, primaryMediaMetadata(media));
            else {
                const missing = requireUnresolved(unresolved, binding.mediaId);
                if (!missing.mediaKind) throw restoreError("云端备份中的媒体类型或身份无效", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                if (isPendingUpload(missing.mediaId) && isLocalMediaKey(localMetadata?.storageKey)) Object.assign(metadata, localPrimaryMediaMetadata(localMetadata!));
                else { Object.assign(metadata, unresolvedPrimaryMetadata(projectId, missing)); hasUnresolved = true; }
            }
        }
        if (binding.sourceMediaId) {
            const source = stored.get(binding.sourceMediaId);
            if (source) {
                if (source.mediaKind !== "video") throw restoreError("云端备份中的视频原件类型无效", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                metadata.sourceVideoStorageKey = source.storageKey;
            } else {
                const missing = requireUnresolved(unresolved, binding.sourceMediaId);
                if (missing.mediaKind !== "video") throw restoreError("云端备份中的视频原件类型无效", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                if (isPendingUpload(missing.mediaId) && isLocalMediaKey(localMetadata?.sourceVideoStorageKey)) metadata.sourceVideoStorageKey = localMetadata!.sourceVideoStorageKey;
                else { metadata.sourceVideoStorageKey = canvasCloudMediaStorageKey("video", projectId, binding.sourceMediaId); hasUnresolved = true; }
            }
        }
        if (binding.imageMediaIds) {
            metadata.images = binding.imageMediaIds.map(({ id, mediaId, generationHistoryRecordId }): CanvasNodeImage => {
                const media = stored.get(mediaId);
                if (!media) {
                    const missing = requireUnresolved(unresolved, mediaId);
                    if (missing.mediaKind !== "image") throw restoreError("云端备份中的图片类型无效", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                    const local = localMetadata?.images?.find((image) => image.id === id && isLocalMediaKey(image.storageKey));
                    if (isPendingUpload(missing.mediaId) && local) return { ...local, ...(generationHistoryRecordId ? { generationHistoryRecordId } : {}) };
                    hasUnresolved = true;
                    return unresolvedImageSlot(id, projectId, mediaId, generationHistoryRecordId);
                }
                if (media.mediaKind !== "image") throw restoreError("云端备份中的图片类型无效", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                return {
                    id,
                    status: "success",
                    storageKey: media.storageKey,
                    content: media.contentPath || canvasProjectMediaContentPath(media.projectId, media.id),
                    ...(generationHistoryRecordId ? { generationHistoryRecordId } : {}),
                    ...(media.width && media.height ? { naturalWidth: media.width, naturalHeight: media.height } : {}),
                    bytes: media.byteSize,
                    mimeType: media.contentType,
                };
            });
            // Old clients uploaded a second copy of a generated primary while its
            // selected slot already referenced the task. Migrate only when both
            // owner-scoped server receipts prove identical originals; never infer
            // identity from a preview URL or overwrite a different edited primary.
            const primary = binding.mediaId?.startsWith("upload:") ? stored.get(binding.mediaId) : undefined;
            const selected = binding.imageMediaIds.find(slot => slot.id === metadata.primaryImageId);
            const original = selected?.mediaId.startsWith("task:") ? stored.get(selected.mediaId) : undefined;
            if (primary && original && primary.mediaKind === "image" && original.mediaKind === "image"
                && primary.projectId === projectId && original.projectId === projectId
                && /^[a-f0-9]{64}$/.test(primary.sha256) && primary.sha256 === original.sha256 && primary.byteSize === original.byteSize
                && selected?.generationHistoryRecordId === original.id.replace(/^task:/, "light:")
                && (!metadata.generationHistoryRecordId || metadata.generationHistoryRecordId === selected.generationHistoryRecordId)) {
                Object.assign(metadata, primaryMediaMetadata(original), { generationHistoryRecordId: selected.generationHistoryRecordId });
            }
        }
        if (binding.retainedMediaIds) {
            const kind = expectedPrimaryMediaKind(node.type)!;
            metadata.retainedMedia = binding.retainedMediaIds.map(({ id, mediaId, generationHistoryRecordId }) => {
                const media = stored.get(mediaId);
                if (media && media.mediaKind !== kind) throw restoreError("云端保留素材类型不一致", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                if (!media) {
                    const missing = requireUnresolved(unresolved, mediaId);
                    if (missing.mediaKind !== kind) throw restoreError("云端保留素材类型不一致", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
                    const local = localMetadata?.retainedMedia?.find(output => output.id === id && isLocalMediaKey(output.storageKey));
                    if (isPendingUpload(mediaId) && local) return { ...local, generationHistoryRecordId };
                    hasUnresolved = true;
                }
                return { ...(media ? primaryMediaMetadata(media) : { storageKey: canvasCloudMediaStorageKey(kind, projectId, mediaId), content: canvasProjectMediaContentPath(projectId, mediaId) }), id, status: "success" as const, generationHistoryRecordId };
            });
        }
        if (binding.referenceMediaIds) {
            metadata.references = binding.referenceMediaIds.map((mediaId, index) => {
                const media = stored.get(mediaId);
                if (media) return media.storageKey;
                const missing = requireUnresolved(unresolved, mediaId);
                const local = localMetadata?.references?.[index];
                if (isPendingUpload(missing.mediaId) && isLocalMediaKey(local)) return local!;
                hasUnresolved = true;
                return missing.mediaKind ? canvasCloudMediaStorageKey(missing.mediaKind, projectId, mediaId) : canvasUnresolvedCloudMediaReference(projectId, mediaId);
            });
        }
        if (hasUnresolved) metadata.cloudRestoreWarning = PARTIAL_MEDIA_WARNING;
        else delete metadata.cloudRestoreWarning;
        node.metadata = metadata;
    }
}

function isPendingUpload(mediaId: string) {
    return mediaId.startsWith("upload:");
}

export function pendingLocalMediaAliases(nodes: CanvasNodeData[], bindings: CanvasCloudLocalMediaBinding[]) {
    const byId = new Map(nodes.map(node => [node.id, node.metadata]));
    const aliases: Record<string, string> = {};
    const add = (key?: string, mediaId?: string) => {
        if (key && mediaId && isLocalMediaKey(key) && isPendingUpload(mediaId)) aliases[key] = mediaId;
    };
    for (const binding of bindings) {
        const metadata = byId.get(binding.nodeId);
        add(metadata?.storageKey, binding.mediaId);
        add(metadata?.sourceVideoStorageKey, binding.sourceMediaId);
        for (const slot of binding.imageMediaIds || []) add(metadata?.images?.find(image => image.id === slot.id)?.storageKey, slot.mediaId);
        for (const slot of binding.retainedMediaIds || []) add(metadata?.retainedMedia?.find(output => output.id === slot.id)?.storageKey, slot.mediaId);
        binding.referenceMediaIds?.forEach((mediaId, index) => add(metadata?.references?.[index], mediaId));
    }
    return aliases;
}

function isLocalMediaKey(storageKey: unknown): storageKey is string {
    return typeof storageKey === "string" && /^(image|video|audio):/.test(storageKey) && !storageKey.includes(":cloud-media:");
}

function localPrimaryMediaMetadata(metadata: CanvasNodeMetadata): CanvasNodeMetadata {
    const preserved: CanvasNodeMetadata = { storageKey: metadata.storageKey, status: metadata.status || "success" };
    for (const key of ["content", "naturalWidth", "naturalHeight", "bytes", "mimeType", "durationMs"] as const) {
        if (metadata[key] !== undefined) (preserved as Record<string, unknown>)[key] = metadata[key];
    }
    return preserved;
}

function primaryMediaMetadata(media: StoredMedia): CanvasNodeMetadata {
    return {
        storageKey: media.storageKey,
        content: media.contentPath || canvasProjectMediaContentPath(media.projectId, media.id),
        bytes: media.byteSize,
        mimeType: media.contentType,
        status: "success",
        ...(media.width && media.height ? { naturalWidth: media.width, naturalHeight: media.height } : {}),
        ...(media.durationSeconds !== undefined ? { durationMs: Math.round(media.durationSeconds * 1000) } : {}),
    };
}

function unresolvedPrimaryMetadata(projectId: string, media: UnresolvedMedia): CanvasNodeMetadata {
    return {
        storageKey: canvasCloudMediaStorageKey(media.mediaKind!, projectId, media.mediaId),
        content: canvasProjectMediaContentPath(projectId, media.mediaId),
        status: "error",
    };
}

function unresolvedImageSlot(id: string, projectId: string, mediaId: string, generationHistoryRecordId?: string): CanvasNodeImage {
    return {
        id,
        status: "error",
        errorDetails: mediaId.startsWith("upload:") ? "素材正在同步" : MISSING_MEDIA_WARNING,
        storageKey: canvasCloudMediaStorageKey("image", projectId, mediaId),
        content: canvasProjectMediaContentPath(projectId, mediaId),
        bytes: 0,
        mimeType: "application/octet-stream",
        ...(generationHistoryRecordId ? { generationHistoryRecordId } : {}),
    };
}

function requireUnresolved(unresolved: Map<string, UnresolvedMedia>, mediaId: string) {
    const media = unresolved.get(mediaId);
    if (!media) throw restoreError("云端备份中的媒体缺失", "CANVAS_CLOUD_RESTORE_MEDIA_INVALID");
    return media;
}

function expectedPrimaryMediaKind(value: CanvasNodeData["type"] | undefined): CanvasCloudMediaKind | undefined {
    if (value === "panorama:viewer" || value === "scene-plan" || value === "image") return "image";
    if (value === "video") return "video";
    if (value === "audio") return "audio";
    return undefined;
}

function throwIfInactive(signal: AbortSignal | undefined, dependencies: CanvasCloudRestoreDependencies, startingUserId: string) {
    throwIfAborted(signal);
    if (dependencies.getCurrentUserId() !== startingUserId) {
        throw restoreError("登录账号已变化，请重新打开云端备份后再恢复", "CANVAS_CLOUD_RESTORE_SESSION_CHANGED");
    }
}

function throwIfAborted(signal?: AbortSignal) {
    if (!signal?.aborted) return;
    if (signal.reason instanceof Error) throw signal.reason;
    throw restoreError("已停止恢复云端备份", "CANVAS_CLOUD_RESTORE_CANCELLED");
}

function isAbortError(error: unknown) {
    return error instanceof Error && error.name === "AbortError";
}

function abortableSleep(milliseconds: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason instanceof Error ? signal.reason : restoreError("已停止恢复云端备份", "CANVAS_CLOUD_RESTORE_CANCELLED"));
            return;
        }
        const timer = setTimeout(finish, milliseconds);
        const abort = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            reject(signal?.reason instanceof Error ? signal.reason : restoreError("已停止恢复云端备份", "CANVAS_CLOUD_RESTORE_CANCELLED"));
        };
        function finish() {
            signal?.removeEventListener("abort", abort);
            resolve();
        }
        signal?.addEventListener("abort", abort, { once: true });
    });
}

function restoreError(message: string, code: string) {
    return Object.assign(new Error(message), { code });
}
