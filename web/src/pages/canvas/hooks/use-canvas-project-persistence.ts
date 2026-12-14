import { useCallback, useEffect, useMemo, type RefObject } from "react";
import { isCanvasPageDocumentConfirmed, registerCanvasPagePersistence } from "@/services/canvas-page-persistence";
import { canvasSaveContent } from "@/services/canvas-save-content";

import { canvasProjectCloudBlockedReason, canvasProjectCloudState, submitCanvasProjectPersistence, submitLatestCanvasProjectAfterLocalSave } from "@/services/canvas-project-persistence";
import { flushCanvasLocalSave, hasPendingCanvasDocumentSave, useCanvasLocalSaveStatus, useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";

export function useCanvasProjectPersistence({ project, loadedProjectId, signal, canEdit, commitBeforeUnload }: { project?: CanvasProject; loadedProjectId: string | null; signal?: AbortSignal; canEdit?: () => boolean; commitBeforeUnload?: RefObject<() => boolean> }) {
    const hydrated = useCanvasStore((state) => state.hydrated);
    const user = useUserStore((state) => state.user);
    const sessionStatus = useUserStore((state) => state.sessionStatus);
    useEffect(() => {
        if (!loadedProjectId || !user?.id || !signal || !canEdit) return;
        return registerCanvasPagePersistence({ projectId: loadedProjectId, userId: user.id, signal, canEdit,
            localWriteFailed: () => useCanvasLocalSaveStatus.getState().error,
            localWritePending: () => hasPendingCanvasDocumentSave(loadedProjectId),
            beforeUnload: () => { commitBeforeUnload?.current(); void flushCanvasLocalSave(loadedProjectId).catch(() => undefined); },
            readProject: () => useCanvasStore.getState().projects.find(item => item.id === loadedProjectId) });
    }, [loadedProjectId, user?.id, signal, canEdit, commitBeforeUnload]);
    const session = { status: sessionStatus, user };
    const cloudState = canvasProjectCloudState(session, project);
    const cloudBlockedReason = canvasProjectCloudBlockedReason(session, project);

    const saveCloudProjectNow = useCallback(
        async (localProjectId: string, flushLocalSave: (projectId?: string) => Promise<void>, options?: { retryBlockedMedia?: boolean }) => {
            if (!localProjectId || localProjectId !== loadedProjectId) return;
            let retryBlockedMedia = options?.retryBlockedMedia;
            let submitted: CanvasProject | undefined;
            const result = await submitLatestCanvasProjectAfterLocalSave({
                localProjectId,
                // The authenticated runner flushes and reads the canonical
                // project under its existing lock. Do not repeat that full
                // library read as a separate preflight before every Ctrl+S.
                flushLocalSave: sessionStatus === "authenticated" ? undefined : () => flushLocalSave(localProjectId),
                readProject: (id) => useCanvasStore.getState().openProject(id),
                observe: (project) => { submitted = project; },
                submit: (projectToSave) => {
                    const retryThisPass = retryBlockedMedia;
                    retryBlockedMedia = false;
                    return submitCanvasProjectPersistence({ hydrated, projectLoaded: true, change: "edited", session: { status: sessionStatus, user }, project: projectToSave, retryBlockedMedia: retryThisPass });
                },
            });
            const documentContentConfirmed = isCanvasPageDocumentConfirmed(localProjectId);
            let newerEdits = false;
            if (!documentContentConfirmed && submitted) {
                const current = useCanvasStore.getState().openProject(localProjectId);
                newerEdits = Boolean(current && current !== submitted && canvasSaveContent(current) !== canvasSaveContent(submitted));
            }
            return { ...result, documentContentConfirmed, newerEdits };
        },
        [hydrated, loadedProjectId, sessionStatus, user?.id],
    );

    return useMemo(() => ({ cloudState, cloudBlockedReason, saveCloudProjectNow }), [cloudBlockedReason, cloudState, saveCloudProjectNow]);
}
