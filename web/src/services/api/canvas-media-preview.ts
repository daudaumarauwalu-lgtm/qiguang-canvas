import { canvasImageTaskContentPath, canvasMediaPreviewPath, type CanvasPreviewVariant } from "@/services/canvas-media-preview-source";

export async function readCanvasTaskImageOriginal(content: string, signal: AbortSignal) {
    const path = canvasImageTaskContentPath(content);
    if (!path) throw new Error("素材原件地址无效");
    const response = await fetch(path, { credentials: "include", signal });
    if (!response.ok) throw Object.assign(new Error(`原件读取失败（${response.status}）`), { status: response.status });
    const blob = await response.blob();
    if (!blob.size || !blob.type.startsWith("image/")) throw new Error("素材原件暂时不可用");
    return blob;
}

export type CanvasTaskPreviewDescriptor = { archiveState: "pending" | "archived" | "exhausted" | null; previewReady: boolean; readable?: boolean; browserReadable?: boolean; contentRevision?: string; contentType?: string };

export async function readCanvasImageDimensions(_path: string, signal: AbortSignal) {
    signal.throwIfAborted();
    return null;
}

export async function readCanvasVideoDimensions(_storageKey: string | undefined, _content: string | undefined, signal: AbortSignal) {
    signal.throwIfAborted();
    return undefined;
}

export async function readCanvasTaskPreviewDescriptor(_path: string, signal: AbortSignal): Promise<CanvasTaskPreviewDescriptor> {
    signal.throwIfAborted();
    return { archiveState: null, previewReady: false };
}

export async function readCanvasMediaPreview(content: string, variant: CanvasPreviewVariant, signal: AbortSignal) {
    const url = canvasMediaPreviewPath(content, variant);
    if (!url) throw new Error("素材预览地址无效");
    const response = await fetch(url, { credentials: "include", signal });
    if (!response.ok) throw Object.assign(new Error(`预览读取失败（${response.status}）`), { status: response.status });
    const blob = await response.blob();
    if (!blob.size || !blob.type.startsWith("image/")) throw new Error("素材预览暂时不可用");
    return blob;
}
