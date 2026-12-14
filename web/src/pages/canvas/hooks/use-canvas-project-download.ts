import { useEffect, useRef, useState } from "react";

import { exportCanvasProjects, type CanvasExportProgress } from "@/lib/canvas/canvas-export";
import { prepareCanvasProjectDownloadSource } from "@/services/canvas-project-download-source";
import type { CanvasLibraryProject } from "@/pages/canvas/hooks/use-canvas-project-library";

export function useCanvasProjectDownload() {
    const active = useRef<AbortController | undefined>(undefined);
    const [state, setState] = useState<{ projectId: string; title: string; progress?: CanvasExportProgress }>();
    useEffect(() => () => active.current?.abort(new Error("已取消下载，项目没有改变")), []);

    const cancel = () => active.current?.abort(new Error("已取消下载，项目没有改变"));
    const download = async (entry: CanvasLibraryProject) => {
        if (active.current) return;
        const controller = new AbortController();
        active.current = controller;
        setState({ projectId: entry.key, title: entry.title });
        try {
            const project = await prepareCanvasProjectDownloadSource(entry, undefined, controller.signal);
            await exportCanvasProjects([project], entry.title || "无限画布", {
                signal: controller.signal,
                onProgress: (progress) => setState({ projectId: entry.key, title: entry.title, progress }),
            });
        } finally {
            if (active.current === controller) active.current = undefined;
            setState(undefined);
        }
    };
    return { state, download, cancel };
}
