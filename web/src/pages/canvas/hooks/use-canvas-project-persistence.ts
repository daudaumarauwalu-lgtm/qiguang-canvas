import { useCallback, useEffect, useMemo, type RefObject } from "react";
import { registerCanvasPagePersistence } from "@/services/canvas-page-persistence";
import { registerDesktopCloseCommit } from "@/services/desktop-close-flush";
import { flushCanvasLocalSave, hasPendingCanvasDocumentSave, useCanvasLocalSaveStatus, useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasCloudSyncBlockedReason, CanvasCloudSyncState } from "@/types/canvas-cloud-sync";

export function useCanvasProjectPersistence({ loadedProjectId, signal, canEdit, commitBeforeUnload }: { project?: CanvasProject; loadedProjectId: string | null; signal?: AbortSignal; canEdit?: () => boolean; commitBeforeUnload?: RefObject<() => boolean> }) {
    useEffect(() => {
        if (!loadedProjectId || !signal || !canEdit) return;
        const unregisterPage = registerCanvasPagePersistence({
            projectId: loadedProjectId,
            userId: "local",
            signal,
            canEdit,
            localWriteFailed: () => useCanvasLocalSaveStatus.getState().error,
            localWritePending: () => hasPendingCanvasDocumentSave(loadedProjectId),
            beforeUnload: () => {
                commitBeforeUnload?.current();
                void flushCanvasLocalSave(loadedProjectId).catch(() => undefined);
            },
            readProject: () => useCanvasStore.getState().projects.find((item) => item.id === loadedProjectId),
        });
        const unregisterDesktopClose = registerDesktopCloseCommit(() => {
            if (!signal.aborted && canEdit()) {
                commitBeforeUnload?.current();
            }
        });
        return () => {
            unregisterDesktopClose();
            unregisterPage();
        };
    }, [loadedProjectId, signal, canEdit, commitBeforeUnload]);

    const cloudState: CanvasCloudSyncState = "local";
    const cloudBlockedReason: CanvasCloudSyncBlockedReason | undefined = undefined;

    const saveCloudProjectNow = useCallback(
        async (localProjectId: string, flushLocalSave: (projectId?: string) => Promise<void>) => {
            if (!localProjectId || localProjectId !== loadedProjectId) return;
            await flushLocalSave(localProjectId);
            return { state: "local" as const, documentContentConfirmed: true, newerEdits: false };
        },
        [loadedProjectId],
    );

    return useMemo(() => ({ cloudState, cloudBlockedReason, saveCloudProjectNow }), [cloudBlockedReason, cloudState, saveCloudProjectNow]);
}
