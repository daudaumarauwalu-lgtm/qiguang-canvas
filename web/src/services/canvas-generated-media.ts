import type { UploadedFile } from "@/services/file-storage";
import type { CanvasCloudMediaKind } from "@/types/canvas-cloud";

export async function readCanvasGeneratedMedia(
    _projectId: string,
    _taskId: string,
    _ordinal: number,
    _kind: CanvasCloudMediaKind,
    signal?: AbortSignal,
    _scope?: string,
): Promise<UploadedFile> {
    signal?.throwIfAborted();
    throw new Error("当前为纯本地桌面版，不支持读取远端平台云媒资");
}
