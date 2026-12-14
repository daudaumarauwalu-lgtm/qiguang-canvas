import type { CanvasCloudSyncState } from "@/types/canvas-cloud-sync";

export type OwnedCanvasOpenDecision = "ready" | "reload_latest" | "needs_latest";

export function hasQueuedCanvasDocumentReceipt(input: { queued: boolean; state?: CanvasCloudSyncState; revision?: string }) {
    return input.queued && Boolean(input.revision) && (input.state === "synced" || input.state === "syncing");
}

/** Only an already mounted editor may resume before its pending uploads finish. */
export function canResumeMountedCanvas(input: { mounted: boolean; mustRefresh: boolean; remoteRevision: string; localRevision?: string; localState?: CanvasCloudSyncState; localConflict: boolean }) {
    return input.mounted && !input.mustRefresh && !input.localConflict && input.localState !== "conflict"
        && Boolean(input.localRevision) && input.remoteRevision === input.localRevision;
}

/**
 * A missing page receipt after a cold start is not a conflict. The durable
 * queue keeps retryable local work safe; only a proven conflict needs the
 * recovery dialog.
 */
export function decideOwnedCanvasOpen(input: { mustRefresh: boolean; remoteRevision: string; localRevision?: string; localState?: CanvasCloudSyncState; localConflict: boolean }): OwnedCanvasOpenDecision {
    if (input.localConflict || input.localState === "conflict") return "needs_latest";
    if ((input.mustRefresh || input.remoteRevision !== input.localRevision) && input.localState === "synced") return "reload_latest";
    // A missing/legacy summary is not proof that the local document conflicts
    // with the server. Keep the durable local canvas mounted and let the normal
    // save queue establish or repair its receipt. A real 409 is persisted as
    // `conflict` and comes back through the explicit branch above.
    return "ready";
}

export async function loadLatestCanvasForEditor(input: { loadLatest: () => Promise<unknown>; hasInput: () => boolean; acceptContent: () => void }): Promise<"ready" | "interrupted"> {
    await input.loadLatest();
    if (!input.hasInput()) return "interrupted";
    input.acceptContent();
    return "ready";
}
