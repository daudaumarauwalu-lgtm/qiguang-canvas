import { Loader2, AlertCircle } from "lucide-react";
import { useNodeVideoEditJob } from "@/stores/canvas/use-video-edit-jobs";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasTheme } from "@/lib/canvas-theme";

export function CanvasVideoEditStatus({ scope, node, theme }: { scope?: string; node: CanvasNodeData; theme: CanvasTheme }) {
    const job = useNodeVideoEditJob(scope, node.id, node.metadata?.storageKey, node.metadata?.content);
    if (!job) return null;
    return (
        <div role="status" title={job.error} className="pointer-events-none absolute left-3 top-3 z-[65] flex items-center gap-2 rounded-full px-3 py-1.5 text-xs" style={{ background: theme.toolbar.panel, color: theme.node.text }}>
            {job.state === "running" ? <Loader2 className="size-3.5 animate-spin" /> : <AlertCircle className="size-3.5" />}
            {job.state === "running" ? "剪辑中" : "剪辑失败，原视频已保留"}
        </div>
    );
}
