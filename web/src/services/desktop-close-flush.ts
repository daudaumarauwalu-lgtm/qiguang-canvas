import { flushCanvasLocalSave, useCanvasLocalSaveStatus, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { flushDesktopStateMirrors } from "@/services/desktop-state-mirror";

const commitHandlers = new Set<() => void>();

export function registerDesktopCloseCommit(commit: () => void): () => void {
    commitHandlers.add(commit);
    return () => {
        commitHandlers.delete(commit);
    };
}

export async function flushBeforeDesktopClose(): Promise<void> {
    for (const commit of [...commitHandlers]) {
        try {
            commit();
        } catch {
            // Keep flushing other handlers and local persistence
        }
    }

    await flushCanvasLocalSave();

    if (typeof window !== "undefined" && window.desktopApi?.isDesktop) {
        const projects = useCanvasStore.getState().projects;
        const lastSavedAt = useCanvasLocalSaveStatus.getState().lastSavedAt;
        const recentThreshold = Date.now() - 30_000;
        const recentProjects = projects.filter((project) => (lastSavedAt[project.id] || 0) >= recentThreshold);
        const targets = recentProjects.length > 0 ? recentProjects : projects.slice(0, 1);

        for (const project of targets) {
            const res = await window.desktopApi.saveProjectBackupJson(project);
            if (!res?.ok) {
                throw new Error("本地工程备份文件写入失败");
            }
        }

        await flushDesktopStateMirrors();

        window.__qiguangClosingFlushed = true;
        window.setTimeout(() => {
            window.__qiguangClosingFlushed = false;
        }, 1500);
    }
}
