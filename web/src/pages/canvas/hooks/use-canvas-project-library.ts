import { useCallback, useRef } from "react";

import { deleteCanvasLibraryProjects } from "@/services/canvas-project-deletion";
import { type CanvasProject, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { CanvasCloudProjectSummary } from "@/types/canvas-cloud";

export type CanvasLibraryProject = {
    key: string;
    local?: CanvasProject;
    cloud?: CanvasCloudProjectSummary;
    title: string;
    nodeCount: number;
    edgeCount: number;
    updatedAt: string;
    lastOpenedAt?: string | null;
    localTitle?: string;
};

export function mergeCanvasLibrary(local: CanvasProject[], _remote: CanvasCloudProjectSummary[] | undefined, _userId?: string): CanvasLibraryProject[] {
    return local
        .map((project) => ({
            key: `local:${project.id}`,
            local: project,
            title: project.title,
            nodeCount: project.nodes.length,
            edgeCount: project.connections.length,
            updatedAt: project.updatedAt,
            lastOpenedAt: project.updatedAt,
        }))
        .sort((a, b) => (b.lastOpenedAt || b.updatedAt).localeCompare(a.lastOpenedAt || a.updatedAt) || a.key.localeCompare(b.key));
}

export function searchCanvasLibrary(entries: CanvasLibraryProject[], query: string) {
    const needle = query.trim().toLocaleLowerCase();
    return needle ? entries.filter((entry) => [entry.title, entry.localTitle].some((name) => name?.toLocaleLowerCase().includes(needle))) : entries;
}

export function useCanvasProjectLibrary(local: CanvasProject[], _importProject: (project: Partial<CanvasProject>) => string) {
    const renameProjectLocal = useCanvasStore((state) => state.renameProjectLocal);
    const deletionRef = useRef(false);

    const openCloud = useCallback(async (_cloudId: string) => undefined, []);
    const cancelOpen = useCallback(() => undefined, []);

    return {
        projects: mergeCanvasLibrary(local, undefined, "local"),
        loading: false,
        listError: undefined as string | undefined,
        refresh: async () => undefined,
        renameProject: async (entry: CanvasLibraryProject, name: string) => {
            if (!entry.local) throw new Error("项目不存在或已被移除");
            renameProjectLocal(entry.local.id, name);
        },
        deleteProjects: async (entries: CanvasLibraryProject[], progress?: (completed: number, total: number) => void) => {
            if (deletionRef.current) throw new Error("当前正在删除其他项目，请稍候");
            deletionRef.current = true;
            try {
                return await deleteCanvasLibraryProjects(entries, "local", () => true, progress);
            } finally {
                deletionRef.current = false;
            }
        },
        canOpenCloud: false,
        openingId: undefined as string | undefined,
        finalizing: false,
        previewNodes: undefined as CanvasProject["nodes"] | undefined,
        openError: undefined as string | undefined,
        openCloud,
        cancelOpen,
    };
}
