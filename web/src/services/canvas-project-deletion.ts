import type { CanvasLibraryProject } from "@/pages/canvas/hooks/use-canvas-project-library";
import { flushCanvasLocalSave, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { rehydrateAssetStore, useAssetStore } from "@/stores/use-asset-store";
import { useGenerationHistoryStore } from "@/stores/use-generation-history-store";
import { cleanupUnusedImages } from "@/services/image-storage";
import { cleanupUnusedMedia } from "@/services/file-storage";
import { scheduleGenerationRetention } from "@/services/generation-history-runtime";

export type CanvasProjectDeleteResult = { key: string; title: string; deleted: boolean; reason?: string };

async function reclaimOrphanedLocalMediaAfterProjectDelete(): Promise<void> {
    try {
        if (!useCanvasStore.getState().hydrated) return;
        if (!useAssetStore.getState().hydrated) {
            await rehydrateAssetStore();
        }
        if (!useAssetStore.getState().hydrated) return;
        const historyState = useGenerationHistoryStore.getState();
        if (!historyState.hydrated) return;

        const retainedRoots = [
            useCanvasStore.getState().projects,
            useAssetStore.getState().assets,
            historyState.records,
        ];
        await Promise.allSettled([
            cleanupUnusedImages(retainedRoots),
            cleanupUnusedMedia(retainedRoots),
        ]);
    } catch {
        // Never fail project deletion if background orphan reclamation hits a transient storage error
    }
}

export async function deleteCanvasLibraryProjects(
    entries: CanvasLibraryProject[],
    _ownerId: string,
    current: () => boolean,
    progress: (completed: number, total: number) => void = () => {},
): Promise<CanvasProjectDeleteResult[]> {
    const targets = [...new Map(entries.map((entry) => [entry.key, entry])).values()];
    const results: CanvasProjectDeleteResult[] = [];
    const idsToDelete: string[] = [];

    for (let i = 0; i < targets.length; i += 1) {
        const entry = targets[i];
        const localId = entry.local?.id;
        if (localId) {
            idsToDelete.push(localId);
            results.push({ key: entry.key, title: entry.title, deleted: true });
        } else {
            results.push({ key: entry.key, title: entry.title, deleted: false, reason: "找不到本地项目记录" });
        }
        if (current()) progress(i + 1, targets.length);
    }

    if (idsToDelete.length) {
        useCanvasStore.getState().deleteProjects(idsToDelete);
        await flushCanvasLocalSave();
        for (const id of idsToDelete) {
            await window.desktopApi?.deleteProjectBackupJson(id).catch(() => {});
        }
        scheduleGenerationRetention();
        void reclaimOrphanedLocalMediaAfterProjectDelete();
    }

    return results;
}
