import { flushCanvasLocalSave, useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { sameCanvasProjectSaveContent } from "@/services/canvas-save-content";
import type { CanvasChangeContext, CanvasChangeOperation, CanvasChangeSource } from "@/types/canvas-change-records";
import type { CanvasCloudSyncAttemptResult, CanvasCloudSyncBlockedReason, CanvasCloudSyncSession, CanvasCloudSyncState, CanvasGenerationSaveTarget } from "@/types/canvas-cloud-sync";
import type { ReferenceVideo } from "@/types/media";

export const AUTO_SYNC_EDIT_DEBOUNCE_MS = 400;

export function recordCanvasChangeSources(_projectId: string, _sources: readonly CanvasChangeSource[], _operations?: readonly CanvasChangeOperation[]) {
    // Pure-local desktop edition does not ship remote change batches.
}

export function peekCanvasChangeContext(_projectId: string): CanvasChangeContext | undefined {
    return undefined;
}

export function clearCanvasChangeContext(_projectId: string) {
    // No-op in pure-local desktop edition.
}

/** Ensure the current local canvas project is flushed cleanly before navigating away. */
export async function prepareCanvasProjectLeave(projectId: string, _saveCloud?: () => Promise<unknown>) {
    for (;;) {
        const before = useCanvasStore.getState().openProject(projectId);
        if (!before) throw new Error("画布已不可用");
        await flushCanvasLocalSave(projectId);
        if (sameCanvasProjectSaveContent(before, useCanvasStore.getState().openProject(projectId))) return;
    }
}

export function canvasProjectCloudState(_session: CanvasCloudSyncSession, _project?: CanvasProject): CanvasCloudSyncState {
    return "local";
}

export function canvasProjectCloudBlockedReason(_session: CanvasCloudSyncSession, _project?: CanvasProject): CanvasCloudSyncBlockedReason | undefined {
    return undefined;
}

export async function saveCanvasGenerationTarget(_localProjectId: string, _target: CanvasGenerationSaveTarget, signal: AbortSignal): Promise<CanvasCloudSyncAttemptResult | undefined> {
    signal.throwIfAborted();
    return undefined;
}

export function createCanvasVideoReferenceResolver(_localProjectId: string) {
    return async (_video: ReferenceVideo, signal: AbortSignal): Promise<string> => {
        signal.throwIfAborted();
        throw new Error("当前为纯本地桌面模式，无需云端参考视频句柄");
    };
}

export async function registerCanvasProjectCloudMedia(_input: Record<string, unknown>) {
    return undefined;
}

export async function retryCanvasMediaUpload(_localProjectId: string) {
    return undefined;
}
