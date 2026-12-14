import { useCallback, useEffect, useRef, useState } from "react";

import type { CanvasExportProgress } from "@/lib/canvas/canvas-export";

export function useCanvasBackupOperation() {
    const running = useRef(false);
    const controller = useRef<AbortController | null>(null);
    const [active, setActive] = useState(false);
    const [progress, setProgress] = useState<CanvasExportProgress>();
    const cancel = useCallback(() => controller.current?.abort(new Error("已取消下载，画布内容仍保留")), []);
    useEffect(() => cancel, [cancel]);
    const run = useCallback(async (task: (options: { signal: AbortSignal; onProgress: (value: CanvasExportProgress) => void }) => Promise<void>) => {
        if (running.current) return false;
        running.current = true;
        setActive(true);
        setProgress(undefined);
        const nextController = new AbortController();
        controller.current = nextController;
        try {
            await task({ signal: nextController.signal, onProgress: setProgress });
            return true;
        } finally {
            if (controller.current === nextController) controller.current = null;
            running.current = false;
            setActive(false);
        }
    }, []);
    return { active, progress, run, cancel };
}
