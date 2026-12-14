import type { CanvasExportProgress } from "@/lib/canvas/canvas-export";

export function canvasBackupProgressText(progress?: CanvasExportProgress) {
    if (!progress) return "正在读取画布内容…";
    if (progress.phase === "packing") return "素材已准备完成，正在打包…";
    return `正在准备素材 ${progress.completed}/${progress.total}，已读取 ${(progress.bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function CanvasBackupProgress({ progress, onCancel }: { progress?: CanvasExportProgress; onCancel: () => void }) {
    return (
        <div role="status" className="mt-2 leading-5">
            {canvasBackupProgressText(progress)}
            <button type="button" className="ml-2 underline" onClick={onCancel}>
                取消
            </button>
        </div>
    );
}
