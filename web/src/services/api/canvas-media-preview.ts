import { canvasImageTaskContentPath, canvasMediaPreviewPath, canvasTaskPreviewDescriptorPath, type CanvasPreviewVariant } from "@/services/canvas-media-preview-source";
import { parseCanvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { getCanvasProjectMediaMetadata } from "./canvas-project-media";
import { boundedRequestSignal } from "./bounded-request-signal";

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

export async function readCanvasImageDimensions(path: string, signal: AbortSignal) {
    return readCanvasTaskDimensions(path, signal);
}

async function readCanvasTaskDimensions(path: string, signal: AbortSignal) {
    const response = await fetch(`${path}${path.includes("?") ? "&" : "?"}dimensions=1`, { credentials: "include", signal });
    if (!response.ok) throw Object.assign(new Error("素材尺寸读取失败"), { status: response.status });
    const value = await response.json();
    return Number.isSafeInteger(value.width) && value.width > 0 && Number.isSafeInteger(value.height) && value.height > 0
        ? { width: value.width as number, height: value.height as number } : null;
}

/** undefined means local/external media; null means a private original lacks facts. */
export async function readCanvasVideoDimensions(storageKey: string | undefined, content: string | undefined, signal: AbortSignal) {
    const cloud = parseCanvasCloudMediaStorageKey(storageKey);
    if (cloud?.mediaKind === "video") {
        const media = await getCanvasProjectMediaMetadata(cloud.projectId, cloud.mediaId, { signal });
        if (media.mediaKind !== "video") throw new Error("历史素材类型不一致");
        return media.width && media.height ? { width: media.width, height: media.height } : null;
    }
    const descriptor = content ? canvasTaskPreviewDescriptorPath(content) : undefined;
    return descriptor ? readCanvasTaskDimensions(descriptor, boundedRequestSignal(signal, 30_000)) : undefined;
}

export async function readCanvasTaskPreviewDescriptor(path: string, signal: AbortSignal): Promise<CanvasTaskPreviewDescriptor> {
    let response: Response;
    try { response = await fetch(path, { credentials: "include", signal }); }
    catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") throw error;
        throw Object.assign(new Error("素材状态读取失败（网络异常）"), { transient: true });
    }
    if (!response.ok) throw Object.assign(new Error(`素材状态读取失败（${response.status}）`), { status: response.status });
    const descriptor: CanvasTaskPreviewDescriptor = await response.json();
    if (!descriptor || typeof descriptor !== "object" || !["pending", "archived", "exhausted", null].includes(descriptor.archiveState) || typeof descriptor.previewReady !== "boolean") throw new Error("素材状态暂时不可用");
    return descriptor;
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
