import { flushCanvasLocalSave, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { sameCanvasProjectSaveContent } from "@/services/canvas-save-content";
import type { CanvasCloudSyncAttemptResult, CanvasGenerationSaveTarget } from "@/types/canvas-cloud-sync";
import type { ReferenceVideo } from "@/types/media";

/** Ensure the current local canvas project is flushed cleanly before navigating away. */
export async function prepareCanvasProjectLeave(projectId: string, _saveCloud?: () => Promise<unknown>) {
    for (;;) {
        const before = useCanvasStore.getState().openProject(projectId);
        if (!before) throw new Error("画布已不可用");
        await flushCanvasLocalSave(projectId);
        if (sameCanvasProjectSaveContent(before, useCanvasStore.getState().openProject(projectId))) return;
    }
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
