import { cloudWorkspaceOwner } from "#canvas-database-scope";
import { beginCanvasSaveTiming, timeCanvasSave } from "@/services/canvas-save-timing";
import { recordCanvasProjectEdits } from "@/services/canvas-edit-clock";
import type { CanvasEditStamp } from "@/lib/canvas/canvas-edit-order";
import { create } from "zustand";
import { persist, type PersistStorage, type StateStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { localForageBusinessStorage } from "@/lib/localforage-storage";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import { sanitizeCanvasProject, sanitizeCanvasProjects } from "@/lib/canvas/canvas-project-sanitizer";
import type { CanvasAssistantSession, CanvasConnection, CanvasNodeData, ViewportTransform } from "@/types/canvas";
import type { CanvasCloudSummary } from "@/types/canvas-cloud-sync";
import type { CanvasCloudDocument } from '@/types/canvas-cloud';
import { mirrorDesktopStateJson } from "@/services/desktop-state-mirror";
import { confirmLocalCanvasPersistenceSaved } from "@/services/canvas-page-persistence";

export type CanvasProject = {
    sharedText?: { version: 1; state: string };
    editOrder?: import("@/lib/canvas/canvas-edit-order").CanvasEditOrder;
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
    recentEditedNodeIds: string[];
    cloud?: CanvasCloudSummary;
};

export type CanvasDeletedProject = {
    id: string;
    deletedAt: string;
};

export type CanvasImportProjectOptions = {
    cloud?: CanvasCloudSummary;
};

type CanvasStore = {
    hydrated: boolean;
    projects: CanvasProject[];
    deletedProjects: CanvasDeletedProject[];
    createProject: (title?: string) => string;
    importProject: (project: Partial<CanvasProject>, options?: CanvasImportProjectOptions) => string;
    openProject: (id: string) => CanvasProject | null;
    renameProject: (id: string, title: string, inputStamp?: CanvasEditStamp) => void;
    renameProjectLocal: (id: string, title: string, updatedAt?: string) => void;
    deleteProjects: (ids: string[]) => void;
    replaceProjects: (projects: CanvasProject[], deletedProjects?: CanvasDeletedProject[]) => void;
    updateProject: (id: string, patch: CanvasProjectUpdatePatch, inputStamps?: Record<string, CanvasEditStamp>) => void;
    acceptProjectCloudFields: (id: string, patch: CanvasProjectUpdatePatch & { title?: string }, stamps: Record<string, CanvasEditStamp>) => void;
    updateProjectCloudSummary: (id: string, cloud: CanvasCloudSummary) => void;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = "infinite-canvas:canvas_store";
const CANVAS_STORE_LOCK_KEY = `infinite-canvas:storage:${CANVAS_STORE_KEY}`;
const CANVAS_PERSISTENCE_VERSION = 1;
const CANVAS_PER_PROJECT_LAYOUT = "per-project-v2" as const;

export function canvasProjectStorageKey(storageName: string, projectId: string) {
    return `${storageName}:project:${projectId}`;
}

export type CanvasProjectUpdatePatch = Partial<Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo" | "viewport" | "recentEditedNodeIds" | "sharedText">>;
export type CanvasRecoveryCopy = { id: string; savedAt: string; reason: string; project: CanvasProject;
    /** Immutable acknowledged baseline, retained only with this recovery copy. */
    acknowledgedBase?: { userId: string; projectId: string; revision: string; name: string; document: CanvasCloudDocument };
};
// Metadata exists only on the parsed snapshot. Writes restore these entries to
// their original collection, so older clients cannot silently discard them.
const protectedDrafts = Symbol("protected canvas drafts");
const perProjectLayout = Symbol("canvas per-project layout");
const perProjectOrder = Symbol("canvas per-project order");
type ProtectedDraft =
    | { key: "projects"; index: number; raw: CanvasProject | null }
    | { key: "deletedProjects"; index: number; raw: CanvasDeletedProject | null }
    | { key: "recoveryCopies"; index: number; raw: CanvasRecoveryCopy | null };
function protectedProject(entry: ProtectedDraft) {
    return entry.key === "recoveryCopies" ? entry.raw?.project : entry.key === "projects" ? entry.raw : undefined;
}
type SnapshotMetadata = {
    [protectedDrafts]?: ProtectedDraft[];
    [perProjectLayout]?: boolean;
    [perProjectOrder]?: string[];
};
function serializeCanvasSnapshot<T extends { state: { projects: CanvasProject[] } }>(value: T, source?: SnapshotMetadata | null) {
    const retained = source?.[protectedDrafts];
    if (!retained?.length) return JSON.stringify(value);
    const state: Record<string, unknown> = { ...value.state };
    for (const key of ["projects", "deletedProjects", "recoveryCopies"] as const) {
        const entries = retained.filter(entry => entry.key === key);
        if (!entries.length) continue;
        const restored = [...(state[key] as unknown[] || [])];
        for (const entry of entries) restored.splice(entry.index, 0, entry.raw);
        state[key] = restored;
    }
    return JSON.stringify({ ...value, state });
}

type PersistedCanvasState = Pick<CanvasStore, "projects" | "deletedProjects"> & {
    storageLayout?: typeof CANVAS_PER_PROJECT_LAYOUT;
    projectIds?: string[];
    projectVersions: Record<string, number>;
    recoveryCopies?: CanvasRecoveryCopy[];
};
type PersistedProjectPatch = Partial<Omit<CanvasProject, "id">>;
type ProjectMutation =
    | { kind: "patch"; patch: PersistedProjectPatch; project: CanvasProject; guarded: boolean; baseVersion: number | undefined }
    | { kind: "upsert"; project: CanvasProject; prepend: boolean; guarded: true; baseVersion: number | undefined };
type DeletedProjectMutation = { kind: "set"; deleted: CanvasDeletedProject; project: CanvasProject | null; baseVersion: number | undefined } | { kind: "remove"; expectedDeletedAt: string; baseVersion: number | undefined };
type StorageLockManager = { request<T>(name: string, callback: () => Promise<T>): Promise<T> };
type EnumerableStateStorage = StateStorage;

type CanvasStorageOperation = "store" | "lookup" | "open_check";
export type CanvasStorageObservation = { stage: `${CanvasStorageOperation}_${"read" | "parse" | "lock_wait" | "lock_hold"}`; durationMs: number };
const storageObservers = new Set<(sample: CanvasStorageObservation) => void>();
const noObservation = () => {};

/** Short-lived open diagnostics. No document data, React state or storage writes. */
export function observeCanvasStorage(listener: (sample: CanvasStorageObservation) => void) {
    storageObservers.add(listener);
    return () => { storageObservers.delete(listener); };
}

function beginStorageObservation(stage: CanvasStorageObservation["stage"]) {
    if (!storageObservers.size) return noObservation;
    const listeners = [...storageObservers], started = performance.now();
    return () => {
        const sample = { stage, durationMs: Math.max(0, performance.now() - started) };
        for (const listener of listeners) {
            if (storageObservers.has(listener)) try { listener(sample); } catch { /* Diagnostics never affect persistence. */ }
        }
    };
}

async function readCanvasStorageRaw(storage: StateStorage, name: string, operation: CanvasStorageOperation = "store") {
    const finish = beginStorageObservation(`${operation}_read`);
    try { return await storage.getItem(name); } finally { finish(); }
}

async function readCanvasStorage(
    storage: StateStorage,
    name: string,
    operation: CanvasStorageOperation = "store",
    options?: { onlyProjectIds?: Iterable<string>; onLegacy?: () => void },
): Promise<(StorageValue<CanvasStore> & SnapshotMetadata) | null> {
    const raw = await readCanvasStorageRaw(storage, name, operation);
    const finish = beginStorageObservation(`${operation}_parse`);
    try {
        if (raw === null) return null;
        const parsed = JSON.parse(raw) as StorageValue<CanvasStore> & { state: Partial<PersistedCanvasState> };
        if (!parsed || typeof parsed !== "object" || (parsed.version !== 0 && parsed.version !== CANVAS_PERSISTENCE_VERSION)) throw new Error("画布本机数据版本不受支持");
        if (!parsed.state || !Array.isArray(parsed.state.deletedProjects)) throw new Error("画布本机数据已损坏");
        const isV2 = parsed.state.storageLayout === CANVAS_PER_PROJECT_LAYOUT && Array.isArray(parsed.state.projectIds);
        if (!isV2) {
            return readCanvasStorageValue(raw, options?.onLegacy);
        }
        const allIds = parsed.state.projectIds!.filter((id): id is string => typeof id === "string" && id.length > 0);
        const filterSet = options?.onlyProjectIds ? new Set(options.onlyProjectIds) : null;
        const idsToLoad = filterSet ? allIds.filter((id) => filterSet.has(id)) : allIds;
        const rawProjectEntries = idsToLoad.length
            ? await Promise.all(idsToLoad.map((id) => storage.getItem(canvasProjectStorageKey(name, id))))
            : [];
        const projects: CanvasProject[] = [];
        const retained: ProtectedDraft[] = [];
        for (let i = 0; i < idsToLoad.length; i += 1) {
            const rawItem = rawProjectEntries[i];
            if (rawItem === null || rawItem === undefined) continue;
            try {
                const candidate = JSON.parse(rawItem) as CanvasProject;
                if (!candidate || typeof candidate.id !== "string" || !Array.isArray(candidate.nodes) || !Array.isArray(candidate.connections)) {
                    retained.push({ key: "projects", index: i, raw: candidate });
                    continue;
                }
                projects.push(sanitizeCanvasProject(candidate));
            } catch {
                retained.push({ key: "projects", index: i, raw: null });
            }
        }
        const deletedProjects = parsed.state.deletedProjects.filter((deleted, index) => {
            if (deleted && typeof deleted.id === "string" && typeof deleted.deletedAt === "string") return true;
            retained.push({ key: "deletedProjects", index, raw: deleted });
            return false;
        });
        if (parsed.state.recoveryCopies !== undefined && !Array.isArray(parsed.state.recoveryCopies)) throw new Error("本机待恢复内容暂时无法读取，请保留浏览器数据");
        const recoveryCopies = parsed.state.recoveryCopies?.filter((copy, index) => {
            if (copy && typeof copy.id === "string" && typeof copy.savedAt === "string" && copy.project && typeof copy.project.id === "string" && Array.isArray(copy.project.nodes) && Array.isArray(copy.project.connections) && Array.isArray(copy.project.chatSessions)) return true;
            retained.push({ key: "recoveryCopies", index, raw: copy });
            return false;
        });
        const projectVersions = normalizeProjectVersions(parsed.state.projectVersions, projects, deletedProjects, allIds);
        return {
            ...parsed,
            [perProjectLayout]: true,
            [perProjectOrder]: allIds,
            ...(retained.length ? { [protectedDrafts]: retained } : {}),
            version: CANVAS_PERSISTENCE_VERSION,
            state: { ...parsed.state, projects, deletedProjects, recoveryCopies, projectVersions } as CanvasStore,
        };
    } finally {
        finish();
    }
}

async function writeCanvasPerProjectStorage(
    storage: StateStorage,
    storageName: string,
    indexState: {
        order: string[];
        deletedProjects: CanvasDeletedProject[];
        projectVersions: Record<string, number>;
        recoveryCopies?: CanvasRecoveryCopy[];
    },
    touchedUpserts: Map<string, CanvasProject>,
    touchedDeletions: Iterable<string>,
    source?: SnapshotMetadata | null,
): Promise<number> {
    const writeTasks: Promise<unknown>[] = [];
    let writtenBytes = 0;
    for (const [id, project] of touchedUpserts) {
        const payload = JSON.stringify(project);
        writtenBytes += payload.length * 2;
        writeTasks.push(Promise.resolve(storage.setItem(canvasProjectStorageKey(storageName, id), payload)));
    }
    for (const id of touchedDeletions) {
        if (!touchedUpserts.has(id)) {
            writeTasks.push(Promise.resolve(storage.removeItem(canvasProjectStorageKey(storageName, id))));
        }
    }
    if (writeTasks.length) await Promise.all(writeTasks);
    const serializedIndex = serializeCanvasSnapshot(
        {
            version: CANVAS_PERSISTENCE_VERSION,
            state: {
                storageLayout: CANVAS_PER_PROJECT_LAYOUT,
                projectIds: indexState.order,
                projects: [],
                deletedProjects: indexState.deletedProjects,
                projectVersions: indexState.projectVersions,
                ...(indexState.recoveryCopies ? { recoveryCopies: indexState.recoveryCopies } : {}),
            },
        },
        source,
    );
    writtenBytes += serializedIndex.length * 2;
    await storage.setItem(storageName, serializedIndex);
    return writtenBytes;
}

export type CanvasLocalSaveConflictReason = "stale-version" | "deleted-remotely" | "protection-unavailable";

export type CanvasLocalProjectConflict = {
    projectId: string;
    reason: CanvasLocalSaveConflictReason;
    expectedVersion: number;
    actualVersion: number | null;
};

type CanvasMutationConflict = CanvasLocalProjectConflict & { project: CanvasProject };

type CanvasLocalSaveStatus = {
    error: boolean;
    conflicts: Record<string, CanvasLocalProjectConflict>;
    pendingProjects: Record<string, boolean>;
    savingProjects: Record<string, boolean>;
    lastSavedAt: Record<string, number>;
};

type CanvasFlushResult = { conflictedProjectIds: string[] };

export class CanvasLocalSaveConflictError extends Error {
    readonly projectIds: string[];

    constructor(projectIds: Iterable<string>) {
        const uniqueProjectIds = [...new Set(projectIds)];
        super("画布在其他页面有更新，本页修改未覆盖已保存版本");
        this.name = "CanvasLocalSaveConflictError";
        this.projectIds = uniqueProjectIds;
    }
}

export function isCanvasLocalSaveConflictError(error: unknown): error is CanvasLocalSaveConflictError {
    return error instanceof CanvasLocalSaveConflictError || (error instanceof Error && error.name === "CanvasLocalSaveConflictError" && Array.isArray((error as CanvasLocalSaveConflictError).projectIds));
}

export const useCanvasLocalSaveStatus = create<CanvasLocalSaveStatus>()(() => ({
    error: false,
    conflicts: {},
    pendingProjects: {},
    savingProjects: {},
    lastSavedAt: {},
}));
export const useCanvasLocalReadStatus = create<{ status: "pending" | "ready" | "error"; protectedCount?: number; protectedKinds?: string; failure?: string }>()(() => ({ status: "pending" }));
let updateCanvasHydrated: (hydrated: boolean) => void = () => undefined;
let restoreCanvasConflictProject: (project: CanvasProject) => void = () => undefined;
let replaceCanvasCloudProjectInMemory: (project: CanvasProject) => void = () => undefined;
let readCanvasProjectsInMemory: () => CanvasProject[] = () => [];

export function createCanvasStorePersistenceOwner(storage: EnumerableStateStorage, locks?: StorageLockManager) {
    const recoveryOwnerId = nanoid();
    const projectMutations = new Map<string, ProjectMutation>();
    const deletedProjectMutations = new Map<string, DeletedProjectMutation>();
    const expectedVersions = new Map<string, number>();
    const activeConflicts = new Map<string, CanvasLocalProjectConflict>();

    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    let maximumSaveTimer: ReturnType<typeof setTimeout> | null = null;
    let queuedName = CANVAS_STORE_KEY;
    let queuedValue: StorageValue<CanvasStore> | null = null;
    let writes: Promise<void> = Promise.resolve();

    const hasPendingMutations = () => projectMutations.size > 0 || deletedProjectMutations.size > 0;
    const hasPendingDocumentWrite = (projectId: string) => {
        const mutation = projectMutations.get(projectId);
        return deletedProjectMutations.has(projectId) || Boolean(mutation &&
            (mutation.kind !== "patch" || Object.keys(mutation.patch).some(key => key !== "cloud")));
    };
    const setProjectPendingFlag = (id: string, pending: boolean) => {
        if (Boolean(useCanvasLocalSaveStatus.getState().pendingProjects[id]) === pending) return;
        useCanvasLocalSaveStatus.setState((prev) => {
            if (Boolean(prev.pendingProjects[id]) === pending) return prev;
            const pendingProjects = { ...prev.pendingProjects };
            if (pending) pendingProjects[id] = true;
            else delete pendingProjects[id];
            return { pendingProjects };
        });
    };
    const setProjectsSavingFlags = (ids: readonly string[], saving: boolean) => {
        if (!ids.length) return;
        useCanvasLocalSaveStatus.setState((prev) => {
            let changed = false;
            const savingProjects = { ...prev.savingProjects };
            for (const id of ids) {
                if (Boolean(savingProjects[id]) !== saving) {
                    changed = true;
                    if (saving) savingProjects[id] = true;
                    else delete savingProjects[id];
                }
            }
            return changed ? { savingProjects } : prev;
        });
    };

    const flush = (projectId?: string, visit?: (state: PersistedCanvasState | undefined, conflicts: CanvasMutationConflict[]) => Promise<void>): Promise<CanvasFlushResult> => {
        if (saveTimer !== null) clearTimeout(saveTimer);
        if (maximumSaveTimer !== null) clearTimeout(maximumSaveTimer);
        saveTimer = null;
        maximumSaveTimer = null;
        let pendingProjects = selectMutations(projectMutations, projectId);
        let pendingDeletions = selectMutations(deletedProjectMutations, projectId);
        if (!visit && (!queuedValue || (pendingProjects.size === 0 && pendingDeletions.size === 0))) {
            return writes.then(() => ({ conflictedProjectIds: [] }));
        }
        const storageName = queuedName;
        const queued = beginCanvasSaveTiming(projectId, "local-queue");
        let settled = false;
        let batchIds: string[] = [];
        const settleCommit = (result: { committedVersions: Map<string, { previous: number | undefined; next: number }>; conflicts: CanvasMutationConflict[] }) => {
            if (settled) return;
            settled = true;
            clearCommittedMutations(projectMutations, pendingProjects);
            clearCommittedMutations(deletedProjectMutations, pendingDeletions);
            result.committedVersions.forEach(({ previous, next }, id) => {
                expectedVersions.set(id, next);
                advancePendingMutationBase(projectMutations, id, previous, next);
                advancePendingMutationBase(deletedProjectMutations, id, previous, next);
            });
            result.conflicts.forEach((conflict) => {
                const descriptor = withoutConflictProject(conflict);
                activeConflicts.set(conflict.projectId, descriptor);
                recordCanvasConflict(descriptor);
                if (pendingDeletions.get(conflict.projectId)?.kind === "set") restoreCanvasConflictProject(conflict.project);
            });
            const conflictIds = new Set(result.conflicts.map((conflict) => conflict.projectId));
            const savedAt = Date.now();
            useCanvasLocalSaveStatus.setState((prev) => {
                const nextPending = { ...prev.pendingProjects };
                const nextSaving = { ...prev.savingProjects };
                const nextLastSavedAt = { ...prev.lastSavedAt };
                for (const id of batchIds) {
                    delete nextSaving[id];
                    if (hasPendingDocumentWrite(id)) nextPending[id] = true;
                    else delete nextPending[id];
                    if (!conflictIds.has(id)) nextLastSavedAt[id] = savedAt;
                }
                return {
                    error: false,
                    pendingProjects: nextPending,
                    savingProjects: nextSaving,
                    lastSavedAt: nextLastSavedAt,
                };
            });
        };
        let visitFailure: { error: unknown } | undefined;
        const write = writes.then(() => {
            queued();
            // Multiple callers can wait on the same local writer (autosave,
            // Ctrl+S and task identity). Select what is still pending when our
            // turn starts: replaying the earlier captured batch writes the whole
            // library again and can postpone newer task cards behind old edits.
            pendingProjects = selectMutations(projectMutations, projectId);
            pendingDeletions = selectMutations(deletedProjectMutations, projectId);
            if (!visit && (!queuedValue || (!pendingProjects.size && !pendingDeletions.size))) {
                return { committedVersions: new Map<string, { previous: number | undefined; next: number }>(), conflicts: [] as CanvasMutationConflict[], state: undefined };
            }
            batchIds = [...new Set([...pendingProjects.keys(), ...pendingDeletions.keys()])];
            if (batchIds.length) setProjectsSavingFlags(batchIds, true);
            const nextValue = queuedValue;
            rebaseMutationBatch(pendingProjects, expectedVersions);
            rebaseMutationBatch(pendingDeletions, expectedVersions);
            const locked = beginCanvasSaveTiming(projectId, "local-lock");
            return withStorageLock(locks, async () => {
                locked();
                // The canonical snapshot belongs to this lock only. No cache or second writer.
                const result = nextValue && (pendingProjects.size || pendingDeletions.size) ? await commitCanvasMutationBatch({
                    timingProjectId: projectId,
                    storage,
                    storageName,
                    nextValue,
                    pendingProjects,
                    pendingDeletions,
                    locksAvailable: Boolean(locks),
                    activeConflicts,
                    recoveryOwnerId,
                }) : {
                    committedVersions: new Map<string, { previous: number | undefined; next: number }>(),
                    conflicts: [] as CanvasMutationConflict[],
                    state: (await timeCanvasSave(projectId, "canonical-read", () => readCanvasStorage(storage, storageName, "store", projectId ? { onlyProjectIds: [projectId] } : undefined)))?.state as PersistedCanvasState | undefined,
                };
                if (visit) {
                    settleCommit(result);
                    try { await visit(result.state, result.conflicts); }
                    catch (error) { visitFailure = { error }; }
                }
                return result;
            });
        });
        const committed = write.then(
            (result) => {
                settleCommit(result);
                return { conflictedProjectIds: result.conflicts.map((conflict) => conflict.projectId) };
            },
            (error) => {
                useCanvasLocalSaveStatus.setState((prev) => {
                    const nextSaving = { ...prev.savingProjects };
                    for (const id of batchIds) delete nextSaving[id];
                    return { error: true, savingProjects: nextSaving };
                });
                throw error;
            },
        );
        writes = committed.then(
            () => undefined,
            () => undefined,
        );
        return committed.then(result => {
            // Queue/network failures do not undo a completed local commit.
            if (visitFailure) throw visitFailure.error;
            return result;
        });
    };

    const schedule = (delay: number) => {
        if (saveTimer !== null) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => void flush().catch(() => undefined), delay);
        // Keep the existing writer and immediate retry path. Continuous edits
        // may reset the quiet-period timer, but cannot postpone a batch forever.
        if (maximumSaveTimer === null) {
            maximumSaveTimer = setTimeout(() => void flush().catch(() => undefined), 2000);
        }
    };

    const owner = {
        hasPendingDocumentWrite,
        patchProject(id: string, patch: PersistedProjectPatch, project: CanvasProject, guarded: boolean) {
            const current = projectMutations.get(id);
            if (current?.kind === "upsert") projectMutations.set(id, { ...current, project });
            else
                projectMutations.set(id, {
                    kind: "patch",
                    patch: { ...(current?.kind === "patch" ? current.patch : {}), ...patch },
                    project,
                    guarded: guarded || current?.guarded === true,
                    baseVersion: current?.baseVersion ?? expectedVersions.get(id),
                });
            setProjectPendingFlag(id, hasPendingDocumentWrite(id));
        },
        upsertProject(project: CanvasProject, prepend: boolean) {
            const current = projectMutations.get(project.id);
            projectMutations.set(project.id, {
                kind: "upsert",
                project,
                prepend: current?.kind === "upsert" ? current.prepend : prepend,
                guarded: true,
                baseVersion: current?.baseVersion ?? expectedVersions.get(project.id),
            });
            setProjectPendingFlag(project.id, hasPendingDocumentWrite(project.id));
        },
        deleteProject(deleted: CanvasDeletedProject, project: CanvasProject | null) {
            projectMutations.delete(deleted.id);
            deletedProjectMutations.set(deleted.id, { kind: "set", deleted, project, baseVersion: expectedVersions.get(deleted.id) });
            setProjectPendingFlag(deleted.id, hasPendingDocumentWrite(deleted.id));
        },
        removeDeletion(deleted: CanvasDeletedProject) {
            deletedProjectMutations.set(deleted.id, {
                kind: "remove",
                expectedDeletedAt: deleted.deletedAt,
                baseVersion: expectedVersions.get(deleted.id),
            });
            setProjectPendingFlag(deleted.id, hasPendingDocumentWrite(deleted.id));
        },
        storage: {
            async getItem(name: string) {
                let legacy = false;
                let value = await readCanvasStorage(storage, name, "store", { onLegacy: () => { legacy = true; } });
                if (legacy && locks) {
                    value = await withStorageLock(locks, async () => {
                        let needsMigration = false;
                        const parsed = await readCanvasStorage(storage, name, "store", { onLegacy: () => { needsMigration = true; } });
                        if (needsMigration && parsed) {
                            const state = parsed.state as unknown as PersistedCanvasState;
                            await writeCanvasPerProjectStorage(
                                storage,
                                name,
                                {
                                    order: state.projects.map((p) => p.id),
                                    deletedProjects: state.deletedProjects,
                                    projectVersions: state.projectVersions,
                                    recoveryCopies: state.recoveryCopies,
                                },
                                new Map(state.projects.map((p) => [p.id, p])),
                                [],
                                parsed,
                            );
                        }
                        return parsed;
                    });
                }
                const retained = value?.[protectedDrafts] || [];
                const kinds = new Set(retained.map(entry => entry.key));
                const protectedKinds = (["projects", "deletedProjects", "recoveryCopies"] as const)
                    .filter(key => kinds.has(key)).join("+");
                useCanvasLocalReadStatus.setState({ protectedCount: retained.length, protectedKinds });
                if (!value) return value;
                syncExpectedVersions(expectedVersions, value.state as unknown as PersistedCanvasState, projectMutations, deletedProjectMutations, activeConflicts);
                return preserveConflictedProjectsOnHydration(value, activeConflicts, readCanvasProjectsInMemory());
            },
            setItem(name: string, value: StorageValue<CanvasStore>) {
                queuedName = name;
                queuedValue = value;
                if (hasPendingMutations()) schedule(400);
            },
            removeItem: (name: string) => storage.removeItem(name),
        } satisfies PersistStorage<CanvasStore>,
        retry() {
            if (hasPendingMutations()) schedule(0);
        },
        async flushNow(projectId?: string) {
            // Pending mutations stay in these maps until their write settles.
            // A project with none must not wait for, or rush, another project's
            // writer. Canonical reads still acquire the shared storage lock.
            if (projectId && !projectMutations.has(projectId) && !deletedProjectMutations.has(projectId)) {
                return { conflictedProjectIds: [] };
            }
            try {
                return await flush(projectId);
            } finally {
                if (hasPendingMutations()) schedule(0);
            }
        },
        async withSnapshot<T>(projectId: string, submit: (snapshot: { project: CanvasProject; version: number }) => Promise<T>) {
            if (!locks) throw new CanvasLocalSaveConflictError([projectId]);
            let submitted!: T;
            try {
                await timeCanvasSave(projectId, "local-save", () => flush(projectId, async (state, conflicts) => {
                    const project = state?.projects.find(item => item.id === projectId);
                    if (!project || activeConflicts.has(projectId) || conflicts.some(item => item.projectId === projectId))
                        throw new CanvasLocalSaveConflictError([projectId]);
                    submitted = await timeCanvasSave(projectId, "canonical-submit", () => submit({ project, version: state?.projectVersions[projectId] ?? 0 }));
                }));
                return submitted;
            } finally {
                if (hasPendingMutations()) schedule(0);
            }
        },
        expectedVersion: (projectId: string) => expectedVersions.get(projectId),
        async acceptCloudProject(input: {
            localProjectId: string;
            expectedUserId: string;
            expectedCloudProjectId: string;
            expectedRevision?: string;
            expectedContent?: Pick<CanvasProject, "title" | "nodes" | "connections" | "backgroundMode" | "showImageInfo">;
            /** Exact source covered by this save receipt (current or archived). */
            confirmedContent?: Pick<CanvasProject, "title" | "nodes" | "connections" | "backgroundMode" | "showImageInfo">;
            source: Pick<CanvasProject, "title" | "nodes" | "connections" | "backgroundMode" | "showImageInfo" | "viewport" | "recentEditedNodeIds" | "editOrder">;
            cloud: CanvasCloudSummary;
            isIdentityCurrent: () => boolean;
            onCanonicalPersisted?: () => void;
            finalizeCloudAdoption?: () => Promise<void>;
        }) {
            if (!locks) throw Object.assign(new Error("当前浏览器无法安全接纳云端新版本"), { code: "CANVAS_CLOUD_REFRESH_PROTECTION_UNAVAILABLE" });
            return withStorageLock(locks, async () => {
                const latestValue = await readCanvasStorage(storage, CANVAS_STORE_KEY);
                const state = latestValue?.state as PersistedCanvasState | undefined;
                const current = state?.projects.find((project) => project.id === input.localProjectId);
                if (!latestValue || !state || !current || current.cloud?.userId !== input.expectedUserId || current.cloud.cloudProjectId !== input.expectedCloudProjectId
                    || (input.expectedRevision !== undefined && current.cloud.revision !== input.expectedRevision)
                    || (input.expectedContent && !(["title", "nodes", "connections", "backgroundMode", "showImageInfo"] as const)
                        .every(key => samePersistedValue(current[key], input.expectedContent![key])))) {
                    throw Object.assign(new Error("本机画布在接纳云端版本前已变化，原内容未覆盖"), { code: "CANVAS_CLOUD_REFRESH_LOCAL_CHANGED" });
                }
                if (!input.isIdentityCurrent()) throw Object.assign(new Error("登录账号已变化，原内容未覆盖"), { code: "CANVAS_CLOUD_RESTORE_SESSION_CHANGED" });

                const actualVersion = state.projectVersions[input.localProjectId] ?? 0;
                if (!input.isIdentityCurrent()) throw Object.assign(new Error("登录账号已变化，原内容未覆盖"), { code: "CANVAS_CLOUD_RESTORE_SESSION_CHANGED" });
                const replacement = sanitizeCanvasProject<CanvasProject>({
                    ...current,
                    ...structuredClone(input.source),
                    id: current.id,
                    createdAt: current.createdAt,
                    updatedAt: new Date().toISOString(),
                    cloud: structuredClone(input.cloud),
                });
                const nextState: PersistedCanvasState = {
                    ...state,
                    projects: state.projects.map((project) => project.id === current.id ? replacement : project),
                    deletedProjects: state.deletedProjects,
                    projectVersions: { ...state.projectVersions, [current.id]: actualVersion + 1 },
                };
                // Explicitly loading the cloud must not destroy a conflicted or
                // unconfirmed local body. Recovery is not an upload candidate.
                const local = readCanvasProjectsInMemory().find(project => project.id === current.id) || current;
                const sourceConfirmed = input.confirmedContent && (["title", "nodes", "connections", "backgroundMode", "showImageInfo"] as const)
                    .every(key => samePersistedValue(local[key], input.confirmedContent![key]));
                const localAlreadyAccepted = (["title", "nodes", "connections", "backgroundMode", "showImageInfo", "editOrder",
                    "chatSessions", "activeChatId", "viewport", "recentEditedNodeIds"] as const)
                    .every(key => samePersistedValue(local[key], replacement[key]));
                if (!sourceConfirmed && !localAlreadyAccepted && (activeConflicts.has(current.id) || projectMutations.has(current.id) || local.cloud?.state === "conflict"
                    || (["pending", "syncing", "blocked"].includes(local.cloud?.state || "")
                        && (!samePersistedValue(local.nodes, replacement.nodes) || !samePersistedValue(local.connections, replacement.connections) || local.title !== replacement.title)))) {
                    nextState.recoveryCopies = await retainRecoveryCopy(state.recoveryCopies, {
                        id: `${recoveryOwnerId}:${current.id}:cloud`, savedAt: new Date().toISOString(), reason: "cloud-conflict", project: local,
                    });
                }
                if (actualVersion !== (expectedVersions.get(current.id) ?? 0)
                    && (current.title !== replacement.title || !samePersistedValue(current.nodes, replacement.nodes) || !samePersistedValue(current.connections, replacement.connections))) {
                    nextState.recoveryCopies = await retainRecoveryCopy(nextState.recoveryCopies, {
                        id: `${recoveryOwnerId}:${current.id}:canonical`, savedAt: new Date().toISOString(), reason: "cloud-conflict", project: current,
                    });
                }
                // Retirement hashing yields; recheck session before committing adoption.
                if (!input.isIdentityCurrent()) throw Object.assign(new Error("登录账号已变化，原内容未覆盖"), { code: "CANVAS_CLOUD_RESTORE_SESSION_CHANGED" });
                const nextOrder = latestValue[perProjectOrder] || nextState.projects.map((p) => p.id);
                const upserts = latestValue[perProjectLayout]
                    ? new Map([[replacement.id, replacement]])
                    : new Map(nextState.projects.map((p) => [p.id, p]));
                await writeCanvasPerProjectStorage(
                    storage,
                    CANVAS_STORE_KEY,
                    { order: nextOrder, deletedProjects: nextState.deletedProjects, projectVersions: nextState.projectVersions, recoveryCopies: nextState.recoveryCopies },
                    upserts,
                    [],
                    latestValue,
                );
                if (nextState.recoveryCopies !== state.recoveryCopies) notifyCanvasRecoveryCopiesChanged();
                input.onCanonicalPersisted?.();
                let finalizationError: unknown;
                try {
                    await input.finalizeCloudAdoption?.();
                } catch (error) {
                    finalizationError = error;
                }
                projectMutations.delete(current.id);
                deletedProjectMutations.delete(current.id);
                expectedVersions.set(current.id, actualVersion + 1);
                activeConflicts.delete(current.id);
                clearCanvasConflict(current.id);
                replaceCanvasCloudProjectInMemory(replacement);
                if (finalizationError) throw finalizationError;
                return replacement;
            });
        },
    };
    return owner;
}

function readCanvasStorageValue(value: string | null, onLegacy?: () => void): (StorageValue<CanvasStore> & SnapshotMetadata) | null {
    if (value === null) return null;
    const parsed = JSON.parse(value) as StorageValue<CanvasStore> & { state: Partial<PersistedCanvasState> };
    if (!parsed || typeof parsed !== "object" || (parsed.version !== 0 && parsed.version !== CANVAS_PERSISTENCE_VERSION)) throw new Error("画布本机数据版本不受支持");
    if (!parsed.state || !Array.isArray(parsed.state.projects) || !Array.isArray(parsed.state.deletedProjects)) throw new Error("画布本机数据已损坏");
    if (parsed.version === 0) onLegacy?.();
    const projects: CanvasProject[] = [];
    const retained: ProtectedDraft[] = [];
    for (const [index, project] of parsed.state.projects.entries()) {
        if (!project || typeof project.id !== "string" || !Array.isArray(project.nodes) || !Array.isArray(project.connections)) {
            retained.push({ key: "projects", index, raw: project });
            continue;
        }
        try { projects.push(sanitizeCanvasProject(project)); }
        catch { retained.push({ key: "projects", index, raw: project }); }
    }
    const deletedProjects = parsed.state.deletedProjects.filter((deleted, index) => {
        if (deleted && typeof deleted.id === "string" && typeof deleted.deletedAt === "string") return true;
        retained.push({ key: "deletedProjects", index, raw: deleted });
        return false;
    });
    if (parsed.state.recoveryCopies !== undefined && !Array.isArray(parsed.state.recoveryCopies)) throw new Error("本机待恢复内容暂时无法读取，请保留浏览器数据");
    const recoveryCopies = parsed.state.recoveryCopies?.filter((copy, index) => {
        if (copy && typeof copy.id === "string" && typeof copy.savedAt === "string" && copy.project && typeof copy.project.id === "string" && Array.isArray(copy.project.nodes) && Array.isArray(copy.project.connections) && Array.isArray(copy.project.chatSessions)) return true;
        retained.push({ key: "recoveryCopies", index, raw: copy });
        return false;
    });
    const projectVersions = normalizeProjectVersions(parsed.state.projectVersions, projects, deletedProjects);
    return {
        ...parsed,
        [perProjectLayout]: false,
        [perProjectOrder]: projects.map((project) => project.id),
        ...(retained.length ? { [protectedDrafts]: retained } : {}),
        version: CANVAS_PERSISTENCE_VERSION,
        state: { ...parsed.state, projects, deletedProjects, recoveryCopies, projectVersions } as CanvasStore,
    };
}

function normalizeProjectVersions(value: unknown, projects: CanvasProject[], deletedProjects: CanvasDeletedProject[], extraProjectIds?: readonly string[]) {
    const versions: Record<string, number> = {};
    if (value && typeof value === "object") {
        Object.entries(value).forEach(([id, version]) => {
            if (Number.isSafeInteger(version) && (version as number) >= 0) versions[id] = version as number;
        });
    }
    projects.forEach((project) => {
        if (versions[project.id] === undefined) versions[project.id] = 0;
    });
    extraProjectIds?.forEach((id) => {
        if (versions[id] === undefined) versions[id] = 0;
    });
    deletedProjects.forEach((deleted) => {
        if (versions[deleted.id] === undefined) versions[deleted.id] = 0;
    });
    return versions;
}

async function commitCanvasMutationBatch(input: {
    timingProjectId?: string;
    storage: EnumerableStateStorage;
    storageName: string;
    nextValue: StorageValue<CanvasStore>;
    pendingProjects: Map<string, ProjectMutation>;
    pendingDeletions: Map<string, DeletedProjectMutation>;
    locksAvailable: boolean;
    activeConflicts: Map<string, CanvasLocalProjectConflict>;
    recoveryOwnerId: string;
}) {
    const touchedIds = new Set([...input.pendingProjects.keys(), ...input.pendingDeletions.keys()]);
    const latestValue = await timeCanvasSave(input.timingProjectId, "local-read", () =>
        readCanvasStorage(input.storage, input.storageName, "store", { onlyProjectIds: touchedIds }),
    );
    const mergedTiming = beginCanvasSaveTiming(input.timingProjectId, "local-merge");
    const latest = latestValue?.state as PersistedCanvasState | undefined;
    const isAlreadyV2 = latestValue?.[perProjectLayout] === true;
    const projects = new Map((latest?.projects || []).map((project) => [project.id, project]));
    const order = [...(latestValue?.[perProjectOrder] || (latest?.projects || []).map((project) => project.id))];
    const deletedProjects = new Map((latest?.deletedProjects || []).map((deleted) => [deleted.id, deleted]));
    const projectVersions = { ...(latest?.projectVersions || {}) };
    const committedVersions = new Map<string, { previous: number | undefined; next: number }>();
    const conflicts: CanvasMutationConflict[] = [];
    const touchedUpserts = new Map<string, CanvasProject>();
    const touchedDeletionIds = new Set<string>();
    let canonicalChanged = false;

    for (const entry of latestValue?.[protectedDrafts] || []) {
        const raw = entry.key === "deletedProjects" ? entry.raw : protectedProject(entry);
        if (raw?.id && (input.pendingProjects.has(raw.id) || input.pendingDeletions.has(raw.id))) throw new CanvasLocalSaveConflictError([raw.id]);
    }
    for (const [id, mutation] of input.pendingDeletions) {
        const actualVersion = projectVersions[id] ?? 0;
        if (mutation.kind === "remove") {
            const currentDeletion = deletedProjects.get(id);
            if (!currentDeletion || currentDeletion.deletedAt !== mutation.expectedDeletedAt) continue;
            if (!input.locksAvailable || mutation.baseVersion !== actualVersion) continue;
            deletedProjects.delete(id);
            canonicalChanged = true;
            if (!input.pendingProjects.has(id)) {
                projectVersions[id] = actualVersion + 1;
                committedVersions.set(id, { previous: mutation.baseVersion, next: actualVersion + 1 });
            }
            continue;
        }

        const current = projects.get(id);
        if (mutation.project && input.activeConflicts.has(id)) {
            conflicts.push(createCanvasConflict(mutation.project, input.activeConflicts.get(id)!.reason, mutation.baseVersion, current ? actualVersion : null));
            continue;
        }
        if (!input.locksAvailable && mutation.project) {
            conflicts.push(createCanvasConflict(mutation.project, "protection-unavailable", mutation.baseVersion, current ? actualVersion : null));
            continue;
        }
        if (mutation.baseVersion !== undefined && (!current || mutation.baseVersion !== actualVersion)) {
            if (mutation.project) {
                conflicts.push(createCanvasConflict(mutation.project, current ? "stale-version" : "deleted-remotely", mutation.baseVersion, current ? actualVersion : null));
            }
            continue;
        }
        if (!current && deletedProjects.has(id)) continue;
        if (!current && mutation.baseVersion === undefined) {
            deletedProjects.set(id, mutation.deleted);
            projectVersions[id] = actualVersion + 1;
            committedVersions.set(id, { previous: mutation.baseVersion, next: actualVersion + 1 });
            canonicalChanged = true;
            continue;
        }
        deletedProjects.set(id, mutation.deleted);
        projects.delete(id);
        touchedUpserts.delete(id);
        touchedDeletionIds.add(id);
        removeFromOrder(order, id);
        projectVersions[id] = actualVersion + 1;
        committedVersions.set(id, { previous: mutation.baseVersion, next: actualVersion + 1 });
        canonicalChanged = true;
    }

    for (const [id, mutation] of input.pendingProjects) {
        const current = projects.get(id);
        const actualVersion = projectVersions[id] ?? 0;
        if (mutation.guarded && (input.activeConflicts.has(id) || !input.locksAvailable)) {
            conflicts.push(createCanvasConflict(mutation.project, input.activeConflicts.get(id)?.reason || "protection-unavailable", mutation.baseVersion, current ? actualVersion : null));
            continue;
        }
        if (mutation.guarded) {
            const reason = deletedProjects.has(id) || (!current && mutation.kind === "patch") || (!current && mutation.baseVersion !== undefined) ? "deleted-remotely" : current && mutation.baseVersion !== actualVersion ? "stale-version" : null;
            if (reason) {
                conflicts.push(createCanvasConflict(mutation.project, reason, mutation.baseVersion, current ? actualVersion : null));
                continue;
            }
        }
        if (deletedProjects.has(id)) continue;
        if (mutation.kind === "patch") {
            if (!current) continue;
            const nextProject = sanitizeCanvasProject({ ...current, ...mutation.patch });
            projects.set(id, nextProject);
            touchedUpserts.set(id, nextProject);
            touchedDeletionIds.delete(id);
        } else {
            const exists = order.includes(id);
            const nextProject = sanitizeCanvasProject(mutation.project);
            projects.set(id, nextProject);
            touchedUpserts.set(id, nextProject);
            touchedDeletionIds.delete(id);
            if (!exists) mutation.prepend ? order.unshift(id) : order.push(id);
        }
        canonicalChanged = true;
        if (mutation.guarded) {
            projectVersions[id] = actualVersion + 1;
            committedVersions.set(id, { previous: mutation.baseVersion, next: actualVersion + 1 });
        }
    }

    // Save rejected content under the same lock and write as the canonical
    // state. Each page owns its copy; concurrent tabs cannot overwrite it.
    let recoveryCopies = latest?.recoveryCopies;
    if (input.locksAvailable) for (const conflict of conflicts) {
        recoveryCopies = await retainRecoveryCopy(recoveryCopies, {
            id: `${input.recoveryOwnerId}:${conflict.projectId}:${conflict.expectedVersion}`,
            savedAt: new Date().toISOString(), reason: conflict.reason, project: conflict.project,
        });
    }
    mergedTiming("completed", { sources: input.pendingProjects.size + input.pendingDeletions.size });
    let state = latest;
    if (canonicalChanged || recoveryCopies !== latest?.recoveryCopies) {
        state = {
            projects: order.flatMap((id) => (projects.has(id) ? [projects.get(id)!] : [])),
            deletedProjects: [...deletedProjects.values()],
            projectVersions,
            ...(recoveryCopies ? { recoveryCopies } : {}),
        };
        const projectsToPersist = isAlreadyV2 ? touchedUpserts : new Map(state.projects.map((project) => [project.id, project]));
        const serializedTiming = beginCanvasSaveTiming(input.timingProjectId, "local-serialize");
        try {
            const bytes = await timeCanvasSave(input.timingProjectId, "local-write", () =>
                writeCanvasPerProjectStorage(
                    input.storage,
                    input.storageName,
                    { order, deletedProjects: state!.deletedProjects, projectVersions, recoveryCopies },
                    projectsToPersist,
                    touchedDeletionIds,
                    latestValue,
                ),
            );
            serializedTiming("completed", { bytes });
            confirmLocalCanvasPersistenceSaved([...input.pendingProjects.keys(), ...input.pendingDeletions.keys()]);
            if (recoveryCopies !== latest?.recoveryCopies) notifyCanvasRecoveryCopiesChanged();
            if (typeof window !== "undefined" && window.desktopApi?.isDesktop) {
                const conflictIds = new Set(conflicts.map((conflict) => conflict.projectId));
                let deletedListChanged = false;
                const desktopMirrorTasks: Promise<unknown>[] = [];
                for (const [id] of input.pendingDeletions) {
                    if (!conflictIds.has(id) && deletedProjects.has(id) && !projects.has(id)) {
                        deletedListChanged = true;
                        desktopMirrorTasks.push(window.desktopApi.deleteProjectBackupJson(id).catch(() => undefined));
                    }
                }
                for (const [id] of input.pendingProjects) {
                    const savedProject = projects.get(id);
                    if (!conflictIds.has(id) && savedProject) {
                        if (latest?.deletedProjects.some((item) => item.id === id)) deletedListChanged = true;
                        desktopMirrorTasks.push(window.desktopApi.saveProjectBackupJson(savedProject).catch(() => undefined));
                    }
                }
                if (deletedListChanged) {
                    desktopMirrorTasks.push(mirrorDesktopStateJson("deleted-projects", [...deletedProjects.values()]));
                }
                if (desktopMirrorTasks.length) {
                    await Promise.allSettled(desktopMirrorTasks);
                }
            }
        }
        catch (cause) {
            // Only a failed write AFTER successful read/version/lock checks may
            // supply a same-page cloud candidate. Conflicts and deletions cannot.
            const candidates = input.locksAvailable && !conflicts.length && !input.pendingDeletions.size
                ? state.projects.filter(project => input.pendingProjects.has(project.id)
                    && latest?.projects.some(old => old.id === project.id && old.cloud?.cloudProjectId === project.cloud?.cloudProjectId)
                    && project.cloud?.cloudProjectId && project.cloud.revision) : [];
            if (candidates.length) throw new CanvasLocalWriteError(candidates, cause);
            throw cause;
        }
    }
    return { conflicts, committedVersions, state };
}

async function retainRecoveryCopy(copies: CanvasRecoveryCopy[] | undefined, copy: CanvasRecoveryCopy) {
    const project = sanitizeCanvasProject(copy.project);
    return [...(copies || []).filter((item) => item.id !== copy.id), { ...copy, project }];
}

export class CanvasLocalWriteError extends Error {
    constructor(readonly candidates: CanvasProject[], cause: unknown) {
        super("本机写入失败，当前页仍保留编辑", { cause });
        this.name = "CanvasLocalWriteError";
    }
}

function createCanvasConflict(
    project: CanvasProject,
    reason: CanvasLocalSaveConflictReason,
    expectedVersion: number | undefined,
    actualVersion: number | null,
): CanvasMutationConflict {
    return {
        projectId: project.id,
        reason,
        expectedVersion: expectedVersion ?? 0,
        actualVersion,
        project: sanitizeCanvasProject(project),
    };
}

function recordCanvasConflict(conflict: CanvasLocalProjectConflict) {
    useCanvasLocalSaveStatus.setState((state) => {
        return {
            conflicts: {
                ...state.conflicts,
                [conflict.projectId]: conflict,
            },
        };
    });
}

function clearCanvasConflict(projectId: string) {
    useCanvasLocalSaveStatus.setState((state) => {
        if (!state.conflicts[projectId]) return state;
        const conflicts = { ...state.conflicts };
        delete conflicts[projectId];
        return { conflicts };
    });
}

function withoutConflictProject(conflict: CanvasMutationConflict): CanvasLocalProjectConflict {
    const { project: _project, ...descriptor } = conflict;
    return descriptor;
}

function syncExpectedVersions(expectedVersions: Map<string, number>, state: PersistedCanvasState, projectMutations: Map<string, ProjectMutation>, deletedMutations: Map<string, DeletedProjectMutation>, activeConflicts: Map<string, CanvasLocalProjectConflict>) {
    Object.entries(state.projectVersions).forEach(([id, version]) => {
        if (!projectMutations.has(id) && !deletedMutations.has(id) && !activeConflicts.has(id)) expectedVersions.set(id, version);
    });
}

function preserveConflictedProjectsOnHydration(value: StorageValue<CanvasStore>, activeConflicts: Map<string, CanvasLocalProjectConflict>, inMemoryProjects: CanvasProject[]): StorageValue<CanvasStore> {
    if (!activeConflicts.size || !inMemoryProjects.length) return value;
    const state = value.state as unknown as PersistedCanvasState;
    const inMemory = new Map(inMemoryProjects.map((project) => [project.id, project]));
    const projects = state.projects.map((project) => activeConflicts.has(project.id) ? inMemory.get(project.id) || project : project);
    inMemoryProjects.forEach((project) => {
        if (activeConflicts.has(project.id) && !projects.some((item) => item.id === project.id)) projects.unshift(project);
    });
    return {
        ...value,
        state: {
            ...value.state,
            projects,
            deletedProjects: state.deletedProjects.filter((deleted) => !activeConflicts.has(deleted.id)),
        },
    };
}

function selectMutations<T>(mutations: Map<string, T>, projectId?: string) {
    if (projectId === undefined) return new Map(mutations);
    const selected = new Map<string, T>();
    const mutation = mutations.get(projectId);
    if (mutation) selected.set(projectId, mutation);
    return selected;
}

function advancePendingMutationBase<T extends { baseVersion?: number }>(mutations: Map<string, T>, id: string, previous: number | undefined, next: number) {
    const mutation = mutations.get(id);
    if (mutation && mutation.baseVersion === previous) mutations.set(id, { ...mutation, baseVersion: next });
}

function rebaseMutationBatch<T extends { baseVersion?: number }>(mutations: Map<string, T>, expectedVersions: Map<string, number>) {
    mutations.forEach((mutation, id) => {
        const expected = expectedVersions.get(id);
        if (expected !== undefined && mutation.baseVersion !== expected) mutation.baseVersion = expected;
    });
}

function removeFromOrder(order: string[], id: string) {
    const index = order.indexOf(id);
    if (index >= 0) order.splice(index, 1);
}

function withStorageLock<T>(locks: StorageLockManager | undefined, operation: () => Promise<T>, kind: CanvasStorageOperation = "store") {
    if (!locks) return operation();
    const waited = beginStorageObservation(`${kind}_lock_wait`);
    return locks.request(CANVAS_STORE_LOCK_KEY, async () => {
        waited();
        const held = beginStorageObservation(`${kind}_lock_hold`);
        try { return await operation(); } finally { held(); }
    });
}

function clearCommittedMutations<T>(current: Map<string, T>, committed: Map<string, T>) {
    for (const [id, mutation] of committed) {
        if (current.get(id) === mutation) current.delete(id);
    }
}

const canvasLocks = typeof navigator === "undefined" ? undefined : (navigator.locks as StorageLockManager | undefined);
const canvasPersistence = createCanvasStorePersistenceOwner(localForageBusinessStorage, canvasLocks);

export function retryCanvasLocalSave() {
    canvasPersistence.retry();
}

export async function flushCanvasLocalSave(projectId?: string) {
    const endTiming = beginCanvasSaveTiming(projectId, "local-save");
    try {
        const result = await canvasPersistence.flushNow(projectId);
        const conflicts = useCanvasLocalSaveStatus.getState().conflicts;
        const activeProjectIds = projectId
            ? conflicts[projectId]
                ? [projectId]
                : []
            : Object.values(conflicts).map((conflict) => conflict.projectId);
        const conflictProjectIds = [...new Set([...result.conflictedProjectIds, ...activeProjectIds])];
        if (conflictProjectIds.length > 0) throw new CanvasLocalSaveConflictError(conflictProjectIds);
        endTiming();
    } catch (error) { endTiming("failed"); throw error; }
}

export function hasPendingCanvasDocumentSave(projectId: string) {
    return canvasPersistence.hasPendingDocumentWrite(projectId);
}

// Admission only, not another document queue/cache. Keep at most one background
// canonical step waiting on the shared lock, so explicit saves do not sit behind
// every unopened project. Network/runner work happens after this step releases.
let backgroundSnapshotTurn: Promise<void> = Promise.resolve();
export async function withCanvasLocalProjectSnapshot<T>(projectId: string, submit: (snapshot: { project: CanvasProject; version: number }) => Promise<T>, background = false): Promise<T> {
    if (background) {
        const result = backgroundSnapshotTurn.then(() => withCanvasLocalProjectSnapshot(projectId, submit));
        backgroundSnapshotTurn = result.then(() => undefined, () => undefined);
        return result;
    }
    return canvasPersistence.withSnapshot(projectId, submit);
}

export async function readCanvasCanonicalState(mode: "after-writers" | "last-committed" = "after-writers", target?: { userId: string; cloudProjectId: string } | "delete"): Promise<Pick<PersistedCanvasState, "projects" | "deletedProjects">> {
    const read = async () => {
        if (target === "delete" && cloudWorkspaceOwner()) throw new Error("请在原草稿库恢复后再删除云端项目");
        const latest = await readCanvasStorage(localForageBusinessStorage, CANVAS_STORE_KEY, "lookup");
        const state = latest?.state as PersistedCanvasState | undefined;
        const retained = latest?.[protectedDrafts];
        if (retained?.length && (target === "delete" || (target && retained.some(entry => { const cloud = protectedProject(entry)?.cloud; return cloud?.userId === target.userId && cloud.cloudProjectId === target.cloudProjectId; })))) {
            throw new Error("本机保留着暂时无法读取的草稿，此操作已暂停");
        }
        return { projects: state?.projects || [], deletedProjects: state?.deletedProjects || [] };
    };
    return mode === "last-committed" ? read() : withStorageLock(canvasLocks, read, "lookup");
}

/** One startup inspection pass, never a writable snapshot or a long-lived cache.
 * The caller rechecks versions after receipt inspection; real writes still use
 * withCanvasLocalProjectSnapshot and the existing flush/conflict boundary. */
export async function readCanvasProjectStartupState() {
    if (!canvasLocks) throw new CanvasLocalSaveConflictError([]);
    return withStorageLock(canvasLocks, async () => {
        const value = await readCanvasStorage(localForageBusinessStorage, CANVAS_STORE_KEY);
        const state = value?.state as PersistedCanvasState | undefined;
        return { projects: state?.projects || [], projectVersions: state?.projectVersions || {}, recoveryCopies: state?.recoveryCopies || [] };
    });
}

/** One committed value for both open checks; never cache or adopt its contents. */
export async function readCanvasProjectOpenState(projectId: string, userId: string, cloudProjectId: string) {
    const value = await readCanvasStorage(localForageBusinessStorage, CANVAS_STORE_KEY, "open_check");
    const state = value?.state as PersistedCanvasState | undefined;
    return {
        project: state?.projects.find(project => project.id === projectId),
        hasRecoveryCopy: Boolean(state?.recoveryCopies?.some(copy => copy.project.cloud?.userId === userId
            && copy.project.cloud.cloudProjectId === cloudProjectId)),
    };
}

export async function getCanvasLocalProjectReferenceRoots(): Promise<CanvasProject[]> {
    return withStorageLock(canvasLocks, async () => {
        const latest = await readCanvasStorage(localForageBusinessStorage, CANVAS_STORE_KEY);
        const state = latest?.state as PersistedCanvasState | undefined;
        if (latest?.[protectedDrafts]?.length) throw new Error("暂时无法检查受保护草稿的素材引用");
        return [...(state?.projects || []), ...(state?.recoveryCopies || []).map(copy => copy.project)];
    });
}

/** Explicit recovery only: never hydrate these copies into the autosave list. */
export async function readCanvasRecoveryCopies(userId?: string): Promise<CanvasRecoveryCopy[]> {
    const value = await readCanvasStorage(localForageBusinessStorage, CANVAS_STORE_KEY);
    return ((value?.state as PersistedCanvasState | undefined)?.recoveryCopies || [])
        .filter(copy => copy.project.cloud?.userId === userId).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Deletion may discard the active mirror only after its exact draft is durably recoverable. */
export async function preserveCanvasDeletionDraft(project: CanvasProject, userId: string) {
    return preserveCanvasRecoveryDraft(project, userId, "deleted-project-draft");
}

/** Preserve the exact canonical draft before a narrowly evidenced repair. */
export async function preserveCanvasRecoveryDraft(project: CanvasProject, userId: string, reason: "deleted-project-draft" | "image-primary-repair") {
    if (!canvasLocks || project.cloud?.userId !== userId) throw new Error("无法确认本机恢复副本，项目仍保留");
    await withStorageLock(canvasLocks, async () => {
        const value = await readCanvasStorage(localForageBusinessStorage, CANVAS_STORE_KEY);
        const state = value?.state as PersistedCanvasState | undefined;
        const current = state?.projects.find(item => item.id === project.id);
        const body = JSON.stringify(project);
        if (!value || !state || !current || JSON.stringify(current) !== body) throw new Error("本机内容已变化，原稿已保留，请重新打开画布后继续");
        if (state.recoveryCopies?.some(copy => copy.reason === reason && JSON.stringify(copy.project) === body)) return;
        const copy: CanvasRecoveryCopy = { id: `${reason === "deleted-project-draft" ? "deleted-project" : reason}:${project.id}:${nanoid()}`, savedAt: new Date().toISOString(), reason, project };
        const recoveryCopies = [...(state.recoveryCopies || []), copy];
        await writeCanvasPerProjectStorage(
            localForageBusinessStorage,
            CANVAS_STORE_KEY,
            { order: value[perProjectOrder] || state.projects.map((p) => p.id), deletedProjects: state.deletedProjects, projectVersions: state.projectVersions, recoveryCopies },
            value[perProjectLayout] ? new Map() : new Map(state.projects.map((p) => [p.id, p])),
            [],
            value,
        );
    });
    notifyCanvasRecoveryCopiesChanged();
}

/** Diagnostic snapshot of one committed storage value. This never participates
 * in cleanup or writes, so it must not wait for a queued editor write lock. */
export async function readCanvasRecoveryDiagnosticState(userId: string) {
    const value = await readCanvasStorage(localForageBusinessStorage, CANVAS_STORE_KEY);
    const state = value?.state as PersistedCanvasState | undefined;
    const copies = (state?.recoveryCopies || []).filter(copy => copy.project.cloud?.userId === userId)
        .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    const ids = new Set(copies.map(copy => copy.project.id));
    return { copies, projects: (state?.projects || []).filter(project => ids.has(project.id) && project.cloud?.userId === userId) };
}

export async function removeCanvasRecoveryCopy(id: string, userId?: string) {
    if (!canvasLocks) throw new Error("当前浏览器无法安全清理待恢复内容");
    await withStorageLock(canvasLocks, async () => {
        const value = await readCanvasStorage(localForageBusinessStorage, CANVAS_STORE_KEY);
        if (!value) return;
        const state = value.state as unknown as PersistedCanvasState;
        const recoveryCopies = (state.recoveryCopies || []).filter(copy => copy.id !== id || copy.project.cloud?.userId !== userId);
        await writeCanvasPerProjectStorage(
            localForageBusinessStorage,
            CANVAS_STORE_KEY,
            { order: value[perProjectOrder] || state.projects.map((p) => p.id), deletedProjects: state.deletedProjects, projectVersions: state.projectVersions, recoveryCopies },
            value[perProjectLayout] ? new Map() : new Map(state.projects.map((p) => [p.id, p])),
            [],
            value,
        );
    });
    notifyCanvasRecoveryCopiesChanged();
}

/** Explicitly abandoned legacy copies, not cloud-confirmed copies. Compare and
 * remove under the existing storage lock; preserve current projects and drafts. */
export async function retireAuthorizedCanvasRecoveryCopies(_userId: string, _isCurrent: () => boolean) {
    return;
}

/** The caller proves cloud coverage or explicit project deletion outside the storage lock. Compare the
 * complete copy again under lock so a newly replaced draft cannot be erased. */
export async function removeConfirmedCanvasRecoveryCopies(copies: readonly CanvasRecoveryCopy[], userId: string, cloudProjectId: string, isCurrent: () => boolean = () => true, disposition: 'covered' | 'cloud-project-deleted' = 'covered') {
    if (!canvasLocks || !copies.length) return;
    const confirmed = new Map(copies.filter(copy => copy.project.cloud?.userId === userId && copy.project.cloud.cloudProjectId === cloudProjectId)
        .map(copy => [copy.id, JSON.stringify(copy)]));
    await withStorageLock(canvasLocks, async () => {
        const value = await readCanvasStorage(localForageBusinessStorage, CANVAS_STORE_KEY);
        if (!value) return;
        const state = value.state as unknown as PersistedCanvasState;
        if (!isCurrent()) return;
        const recoveryCopies = (state.recoveryCopies || []).filter(copy => {
            // This copy is the deletion's recovery guarantee, not obsolete conflict evidence.
            if (copy.reason === 'deleted-project-draft') return true;
            if (confirmed.get(copy.id) !== JSON.stringify(copy)) return true;
            // Explicit cloud-project deletion applies to the whole recovery copy,
            // including its local conversation. Ordinary coverage keeps that guard.
            if (disposition === 'cloud-project-deleted') return false;
            if (!copy.project.chatSessions.length && !copy.project.activeChatId) return false;
            const local = state.projects.find(project => project.id === copy.project.id && project.cloud?.userId === userId && project.cloud.cloudProjectId === cloudProjectId);
            return !local || JSON.stringify(local.chatSessions) !== JSON.stringify(copy.project.chatSessions) || local.activeChatId !== copy.project.activeChatId;
        });
        if (recoveryCopies.length === (state.recoveryCopies || []).length) return;
        await writeCanvasPerProjectStorage(
            localForageBusinessStorage,
            CANVAS_STORE_KEY,
            { order: value[perProjectOrder] || state.projects.map((p) => p.id), deletedProjects: state.deletedProjects, projectVersions: state.projectVersions, recoveryCopies },
            value[perProjectLayout] ? new Map() : new Map(state.projects.map((p) => [p.id, p])),
            [],
            value,
        );
    });
    notifyCanvasRecoveryCopiesChanged();
}

function notifyCanvasRecoveryCopiesChanged() {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new Event("canvas-recovery-copies-changed"));
    if (typeof BroadcastChannel !== "undefined") {
        try {
            const channel = new BroadcastChannel("canvas-recovery-check-v1");
            channel.postMessage({ copiesChanged: true });
            channel.close();
        } catch { /* A wakeup failure must not turn a durable write into a failure. */ }
    }
}

const canvasStoreStateCreator = persist<CanvasStore>(
    (set, get) => ({
        hydrated: false,
        projects: [],
        deletedProjects: [],
        createProject: (title = i18n.t("canvas.project.untitled")) => {
            const now = new Date().toISOString();
            const id = nanoid();
            const project: CanvasProject = {
                id,
                title,
                createdAt: now,
                updatedAt: now,
                nodes: [],
                connections: [],
                chatSessions: [],
                activeChatId: null,
                backgroundMode: "dots",
                showImageInfo: false,
                viewport: initialViewport,
                recentEditedNodeIds: [],
            };
            canvasPersistence.upsertProject(project, true);
            set((state) => ({ projects: [project, ...state.projects] }));
            return id;
        },
        importProject: (source, options = {}) => {
            const now = new Date().toISOString();
            const project = sanitizeCanvasProject<CanvasProject>({
                ...(source.editOrder ? { editOrder: structuredClone(source.editOrder) } : {}),
                ...(source.sharedText ? { sharedText: { ...source.sharedText } } : {}),
                id: nanoid(),
                title: source.title || i18n.t("canvas.project.imported"),
                createdAt: source.createdAt || now,
                updatedAt: now,
                nodes: source.nodes || [],
                connections: source.connections || [],
                chatSessions: source.chatSessions || [],
                activeChatId: source.activeChatId || null,
                backgroundMode: source.backgroundMode || "lines",
                showImageInfo: source.showImageInfo || false,
                viewport: source.viewport || initialViewport,
                recentEditedNodeIds: source.recentEditedNodeIds || [],
                ...(options.cloud ? { cloud: { ...options.cloud } } : {}),
            });
            canvasPersistence.upsertProject(project, true);
            set((state) => ({ projects: [project, ...state.projects] }));
            return project.id;
        },
        openProject: (id) => {
            return get().projects.find((item) => item.id === id) || null;
        },
        renameProject: (id, title, inputStamp) =>
            set((state) => {
                const project = state.projects.find((item) => item.id === id);
                if (!project) return state;
                const nextTitle = title.trim() || project.title;
                if (nextTitle === project.title) return state;
                const updatedAt = new Date().toISOString();
                const candidate = { ...project, title: nextTitle, updatedAt };
                const editOrder = recordCanvasProjectEdits(project, candidate, inputStamp ? { name: inputStamp } : undefined);
                const nextProject = { ...candidate, editOrder };
                canvasPersistence.patchProject(id, { title: candidate.title, updatedAt, editOrder }, nextProject, true);
                return { projects: state.projects.map((item) => (item.id === id ? nextProject : item)) };
            }),
        renameProjectLocal: (id, title, updatedAt = new Date().toISOString()) =>
            set((state) => {
                const project = state.projects.find((item) => item.id === id);
                if (!project) return state;
                const nextTitle = title.trim() || project.title;
                if (nextTitle === project.title && updatedAt === project.updatedAt) return state;
                const nextProject = { ...project, title: nextTitle, updatedAt };
                canvasPersistence.patchProject(id, { title: nextTitle, updatedAt }, nextProject, false);
                return { projects: state.projects.map((item) => (item.id === id ? nextProject : item)) };
            }),
        deleteProjects: (ids) =>
            set((state) => {
                const now = new Date().toISOString();
                const removing = new Set(ids);
                const projects = state.projects.filter((project) => !removing.has(project.id));
                const deletedProjects = [...state.deletedProjects.filter((item) => !removing.has(item.id)), ...ids.map((id) => ({ id, deletedAt: now }))];
                ids.forEach((id) => canvasPersistence.deleteProject({ id, deletedAt: now }, state.projects.find((project) => project.id === id) || null));
                return { projects, deletedProjects };
            }),
        replaceProjects: (projects, deletedProjects = []) =>
            set((state) => {
                const nextProjects = sanitizeCanvasProjects(projects.map(withoutCloudSummary));
                const previousProjects = new Map(state.projects.map((project) => [project.id, project]));
                const previousDeletions = new Map(state.deletedProjects.map((deleted) => [deleted.id, deleted.deletedAt]));
                const nextDeletedIds = new Set(deletedProjects.map((item) => item.id));
                nextProjects.forEach((project) => {
                    const previous = previousProjects.get(project.id);
                    if (!previous || !sameLocalProject(previous, project)) canvasPersistence.upsertProject(project, false);
                    else if (previous.cloud) canvasPersistence.patchProject(project.id, { cloud: undefined }, project, false);
                });
                deletedProjects.forEach((deleted) => {
                    if (previousDeletions.get(deleted.id) !== deleted.deletedAt) canvasPersistence.deleteProject(deleted, previousProjects.get(deleted.id) || null);
                });
                state.deletedProjects.filter((deleted) => !nextDeletedIds.has(deleted.id)).forEach((deleted) => canvasPersistence.removeDeletion(deleted));
                return { projects: nextProjects, deletedProjects };
            }),
        updateProject: (id, patch, inputStamps) =>
            set((state) => {
                const project = state.projects.find((item) => item.id === id);
                if (!project) return state;
                const candidate = sanitizeCanvasProject({ ...project, ...patch });
                const keys = Object.keys(patch) as Array<keyof CanvasProjectUpdatePatch>;
                const changedKeys = keys.filter((key) => !samePersistedValue(candidate[key], project[key]));
                if (changedKeys.length === 0) return state;
                const updatedAt = new Date().toISOString();
                const persistedPatch = { updatedAt } as PersistedProjectPatch;
                changedKeys.forEach((key) => Object.assign(persistedPatch, { [key]: candidate[key] }));
                const editOrder = recordCanvasProjectEdits(project, candidate, inputStamps);
                persistedPatch.editOrder = editOrder;
                const nextProject = { ...candidate, updatedAt, editOrder };
                canvasPersistence.patchProject(
                    id,
                    persistedPatch,
                    nextProject,
                    changedKeys.some((key) => key !== "viewport"),
                );
                return { projects: state.projects.map((item) => (item.id === id ? nextProject : item)) };
            }),
        acceptProjectCloudFields: (id, patch, stamps) => set(state => {
            const project = state.projects.find(item => item.id === id);
            if (!project) return state;
            const editOrder = { version: 1 as const, fields: { ...project.editOrder?.fields, ...stamps } };
            const next = sanitizeCanvasProject({ ...project, ...patch, editOrder });
            // A receipt may reconstruct equal arrays; it is not a fresh edit.
            if (samePersistedValue(project, next)) return state;
            // The server has already accepted these fields. Persist through the
            // existing owner without inventing an edit or a second upload queue.
            canvasPersistence.patchProject(id, { ...patch, editOrder }, next, false);
            return { projects: state.projects.map(item => item.id === id ? next : item) };
        }),
        updateProjectCloudSummary: (id, cloud) =>
            set((state) => {
                const project = state.projects.find((item) => item.id === id);
                if (!project || project.cloud === cloud) return state;
                const keys = Object.keys({ ...project.cloud, ...cloud }) as (keyof CanvasCloudSummary)[];
                if (project.cloud && keys.every(key => project.cloud?.[key] === cloud[key])) return state;
                const nextProject = { ...project, cloud };
                // Progress labels are a view of the durable sync ledger. Rewriting
                // the whole canvas library for pending -> syncing -> synced can
                // block real edits behind unrelated background recovery. Binding,
                // revision, media counts and error transitions still persist here;
                // startup proves the exact body against the ledger, never a label.
                const progressOnly = project.cloud
                    && ["synced", "pending", "syncing"].includes(project.cloud.state)
                    && ["synced", "pending", "syncing"].includes(cloud.state)
                    && keys.every(key => key === "state" || project.cloud?.[key] === cloud[key]);
                if (!progressOnly) canvasPersistence.patchProject(id, { cloud }, nextProject, false);
                return { projects: state.projects.map((item) => (item.id === id ? nextProject : item)) };
            }),
    }),
    {
        name: CANVAS_STORE_KEY,
        storage: canvasPersistence.storage,
        partialize: (state) =>
            ({
                projects: state.projects,
                deletedProjects: state.deletedProjects,
            }) as StorageValue<CanvasStore>["state"],
        onRehydrateStorage: () => {
            const started = performance.now();
            useCanvasLocalReadStatus.setState({ status: "pending", failure: undefined });
            updateCanvasHydrated(false);
            return (_state, error) => {
                const failure = !error ? undefined : error instanceof SyntaxError ? "INVALID_JSON"
                    : error instanceof DOMException ? (["QuotaExceededError", "SecurityError", "VersionError", "AbortError", "NotFoundError", "UnknownError", "NotReadableError", "InvalidStateError", "TransactionInactiveError", "DataCloneError"].includes(error.name) ? error.name : "STORAGE_ERROR")
                    : error instanceof Error && error.message === "画布本机数据版本不受支持" ? "UNSUPPORTED_VERSION"
                    : error instanceof Error && error.message === "画布本机数据已损坏" ? "INVALID_STRUCTURE"
                    : error instanceof Error && error.message.startsWith("本机待恢复内容") ? "INVALID_RECOVERY_COLLECTION" : "READ_ERROR";
                useCanvasLocalReadStatus.setState({ status: error ? "error" : "ready", failure });
                updateCanvasHydrated(!error);
                if (error) console.warn("canvas_local_read_failed", {
                    stage: "restore",
                    elapsedMs: Math.round(performance.now() - started),
                    errorType: error instanceof SyntaxError ? "invalid_json" : error instanceof DOMException ? error.name : error instanceof Error && ["画布本机数据版本不受支持", "画布本机数据已损坏", "本机待恢复内容暂时无法读取，请保留浏览器数据"].includes(error.message) ? error.message : "read_error",
                });
            };
        },
        version: CANVAS_PERSISTENCE_VERSION,
        migrate: (persistedState) => persistedState as CanvasStore,
    },
);

const canvasStoreWithHydrationState: typeof canvasStoreStateCreator = (set, get, api) => {
    const setStateWithoutPersistence = api.setState;
    const initialState = canvasStoreStateCreator(set, get, api);
    updateCanvasHydrated = (hydrated) => setStateWithoutPersistence({ hydrated });
    restoreCanvasConflictProject = (project) =>
        setStateWithoutPersistence((state) => ({
            projects: state.projects.some((item) => item.id === project.id) ? state.projects : [project, ...state.projects],
            deletedProjects: state.deletedProjects.filter((deleted) => deleted.id !== project.id),
        }));
    replaceCanvasCloudProjectInMemory = (project) => setStateWithoutPersistence((state) => ({ projects: state.projects.map((current) => current.id === project.id ? project : current) }));
    readCanvasProjectsInMemory = () => get().projects;
    return initialState;
};
canvasStoreWithHydrationState.$$storeMutators = canvasStoreStateCreator.$$storeMutators;

export const useCanvasStore = create<CanvasStore>()(canvasStoreWithHydrationState);

export async function persistCanvasProjectPatch(id: string, patch: CanvasProjectUpdatePatch) {
    useCanvasStore.getState().updateProject(id, patch);
    await flushCanvasLocalSave(id);
}

export async function acceptCanvasCloudProject(input: Parameters<typeof canvasPersistence.acceptCloudProject>[0]) {
    try {
        await flushCanvasLocalSave(input.localProjectId);
    } catch (error) {
        if (!isCanvasLocalSaveConflictError(error)) throw error;
    }
    return canvasPersistence.acceptCloudProject(input);
}

function withoutCloudSummary(project: CanvasProject): CanvasProject {
    const { cloud: _cloud, ...localProject } = project;
    return localProject;
}

function sameLocalProject(left: CanvasProject, right: CanvasProject) {
    return (
        left.id === right.id &&
        left.title === right.title &&
        left.createdAt === right.createdAt &&
        left.updatedAt === right.updatedAt &&
        samePersistedValue(left.nodes, right.nodes) &&
        samePersistedValue(left.connections, right.connections) &&
        samePersistedValue(left.chatSessions, right.chatSessions) &&
        left.activeChatId === right.activeChatId &&
        left.backgroundMode === right.backgroundMode &&
        left.showImageInfo === right.showImageInfo &&
        samePersistedValue(left.viewport, right.viewport)
        && samePersistedValue(left.recentEditedNodeIds, right.recentEditedNodeIds)
    );
}

function samePersistedValue(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    if (Array.isArray(left) || Array.isArray(right)) {
        return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => samePersistedValue(value, right[index]));
    }
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    return leftKeys.length === rightKeys.length && leftKeys.every((key) => Object.prototype.hasOwnProperty.call(rightRecord, key) && samePersistedValue(leftRecord[key], rightRecord[key]));
}
