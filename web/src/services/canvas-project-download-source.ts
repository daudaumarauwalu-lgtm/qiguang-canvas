import type { CanvasLibraryProject } from "@/pages/canvas/hooks/use-canvas-project-library";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

export async function prepareCanvasProjectDownloadSource(
    entry: Pick<CanvasLibraryProject, "local" | "cloud">,
    _dependencies?: unknown,
    signal?: AbortSignal,
): Promise<CanvasProject> {
    signal?.throwIfAborted();
    if (entry.local) return entry.local;
    throw new Error("项目不存在或已被移除");
}
