import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasCloudLocalSnapshot } from "@/types/canvas-cloud";
import { canvasSaveContent as snapshotContent, canvasSaveContentFingerprint } from "./canvas-save-content";

type Page = { userId: string; projectId: string; signal: AbortSignal; canEdit: () => boolean; readProject: () => CanvasProject | undefined; localWriteFailed: () => boolean; localWritePending?: () => boolean; beforeUnload?: () => void };
const pages = new Map<string, Page>();
const confirmed = new Map<string, string>();
const receiptListeners = new Map<string, Set<() => void>>();
const unmounted = new Map<string, string>();
const unmountedUnsafe = new Set<string>();
const unmountedVolatile = new Set<string>();
let unloadGuardInstalled = false;
const identity = (userId: string, projectId: string) => JSON.stringify([userId, projectId]);

export async function confirmCanvasPagePersistence(projectId: string, userId: string, snapshot: CanvasCloudLocalSnapshot, sourceContentFingerprint?: string) {
    const key = identity(userId, projectId);
    let content = snapshotContent(snapshot);
    if (sourceContentFingerprint) {
        const page = pages.get(projectId);
        const current = page?.userId === userId ? page.readProject() : undefined;
        const candidate = current ? snapshotContent(current) : unmounted.get(key);
        if (!candidate) return false;
        // Hash the current source, never infer equality by stripping media fields.
        // Edits during this await remain unconfirmed through the exact content check.
        try { if (await canvasSaveContentFingerprint(candidate) !== sourceContentFingerprint) return false; }
        catch { return false; }
        content = candidate;
    }
    if (confirmed.get(key) !== content) {
        confirmed.set(key, content);
        receiptListeners.get(projectId)?.forEach(notify => notify());
    }
    const unmountedMatched = unmounted.get(key) === content;
    if (unmountedMatched) {
        unmounted.delete(key);
        if (!unmountedVolatile.has(key)) unmountedUnsafe.delete(key);
    }
    return isCanvasPageDocumentConfirmed(projectId) || unmountedMatched;
}

/** Exact document receipt plus completion of every original-file transfer. */
export function isCanvasPageFullySynced(projectId: string, candidate?: CanvasProject) {
    const project = pages.get(projectId)?.readProject();
    return isCanvasPageDocumentConfirmed(projectId, candidate) && !(project?.cloud?.pendingMediaCount);
}

export function isCanvasPageDocumentConfirmed(projectId: string, candidate?: CanvasProject) {
    const page = pages.get(projectId),
        project = page?.readProject();
    const content = project && snapshotContent(project);
    return Boolean(page && project && (!candidate || (candidate.cloud?.userId === page.userId && candidate.cloud?.cloudProjectId === project.cloud?.cloudProjectId
        && candidate.cloud?.revision === project.cloud?.revision && snapshotContent(candidate) === content))
        && confirmed.get(identity(page.userId, projectId)) === content);
}

/** Read on explicit diagnostics only; never grants or modifies a receipt. */
export function readCanvasPageReceiptStatus(projectId: string) {
    const page = pages.get(projectId);
    return { registered: Boolean(page), documentConfirmed: isCanvasPageDocumentConfirmed(projectId),
        hasReceipt: Boolean(page && confirmed.has(identity(page.userId, projectId))) };
}

export function subscribeCanvasPageReceipt(projectId: string, notify: () => void) {
    const group = receiptListeners.get(projectId) || new Set();
    group.add(notify);
    receiptListeners.set(projectId, group);
    return () => {
        group.delete(notify);
        if (!group.size) receiptListeners.delete(projectId);
    };
}

/** Registers an already opened editor, never a project discovered by a background scan. */
export function registerCanvasPagePersistence(page: Page) {
    pages.set(page.projectId, page);
    receiptListeners.get(page.projectId)?.forEach(notify => notify());
    const key = identity(page.userId, page.projectId);
    unmounted.delete(key);
    unmountedUnsafe.delete(key);
    unmountedVolatile.delete(key);
    // A persisted `synced` summary proves only that an earlier request finished.
    // The durable ledger receipt confirms the exact page content after registration;
    // never bless the current canonical document from its summary label alone.
    if (!unloadGuardInstalled) {
        const commitPages = () => {
            for (const current of pages.values()) if (!current.signal.aborted && current.canEdit()) current.beforeUnload?.();
        };
        window.addEventListener("pagehide", commitPages);
        document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") commitPages(); });
        window.addEventListener("beforeunload", (event: BeforeUnloadEvent) => {
            commitPages();
            if (typeof window !== "undefined" && window.__qiguangClosingFlushed) return;
            const unsafe = unmountedUnsafe.size > 0 || [...pages.values()].some((current) => unsafePageContent(current) !== undefined);
            if (unsafe) {
                event.preventDefault();
                event.returnValue = "";
            }
        });
        unloadGuardInstalled = true;
    }
    return () => {
        if (pages.get(page.projectId) !== page) return;
        const volatileUnsafe = hasCanvasPageMedia(page.projectId) && !isCanvasPageFullySynced(page.projectId);
        const unsafeContent = unsafePageContent(page);
        if (unsafeContent !== undefined) { unmounted.set(key, unsafeContent); unmountedUnsafe.add(key); }
        else { unmounted.delete(key); unmountedUnsafe.delete(key); }
        if (volatileUnsafe) unmountedVolatile.add(key); else unmountedVolatile.delete(key);
        pages.delete(page.projectId);
        receiptListeners.get(page.projectId)?.forEach(notify => notify());
    };
}

function unsafePageContent(page: Page) {
    const current = page.readProject();
    if (!current) return;
    const volatileMediaUnsafe = hasCanvasPageMedia(page.projectId) && !isCanvasPageFullySynced(page.projectId);
    const localWriteUnsafe = (page.localWriteFailed() || page.localWritePending?.()) && !isCanvasPageDocumentConfirmed(page.projectId);
    if (!localWriteUnsafe && !volatileMediaUnsafe) return;
    return snapshotContent(current);
}

export function mayUseCanvasPagePersistence(projectId: string, userId: string, cloudProjectId?: string) {
    const page = pages.get(projectId);
    const project = page?.readProject();
    return Boolean(
        page && !page.signal.aborted && page.userId === userId && page.canEdit() && project?.cloud?.userId === userId && project.cloud.cloudProjectId && project.cloud.revision && (!cloudProjectId || project.cloud.cloudProjectId === cloudProjectId),
    );
}

type PageMedia = { blob: Blob; projectId: string; userId: string; url?: string };
const media = new Map<string, PageMedia>();

/** Original bytes survive same-tab navigation; no upload or document state is owned here. */
export function retainCanvasPageMedia(projectId: string, userId: string, storageKey: string, blob: Blob) {
    if (!mayUseCanvasPagePersistence(projectId, userId)) throw new Error("当前画布不能使用本页暂存");
    media.set(storageKey, { projectId, userId, blob });
}

export function getCanvasPageMedia(storageKey: string) {
    const item = media.get(storageKey);
    if (!item || !mayUseCanvasPagePersistence(item.projectId, item.userId)) return null;
    return item.blob;
}

export function getCanvasPageMediaUrl(storageKey: string) {
    if (!getCanvasPageMedia(storageKey)) return "";
    const item = media.get(storageKey)!;
    return (item.url ||= URL.createObjectURL(item.blob));
}

export function releaseCanvasPageMedia(storageKey: string) {
    const item = media.get(storageKey);
    if (item?.url) URL.revokeObjectURL(item.url);
    media.delete(storageKey);
}

export function hasCanvasPageMedia(projectId: string) {
    return [...media.values()].some((item) => item.projectId === projectId);
}

/** Clear retained unmounted-unsafe state once a pure-local IndexedDB/disk flush finishes. */
export function confirmLocalCanvasPersistenceSaved(projectIds: Iterable<string>) {
    for (const projectId of projectIds) {
        const key = identity("local", projectId);
        unmounted.delete(key);
        if (!unmountedVolatile.has(key)) unmountedUnsafe.delete(key);
    }
}

/** Refresh must preserve volatile originals and drafts from unmounted editors. */
export function hasUnsafeCanvasPagePersistence() {
    return unmountedUnsafe.size > 0 || unmountedVolatile.size > 0
        || [...pages.values()].some(page => unsafePageContent(page) !== undefined);
}
