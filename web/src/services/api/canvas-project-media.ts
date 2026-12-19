import { isDesktopMediaAvailable } from "@/services/desktop-media-storage";

const CANVAS_PROJECTS_PATH = "/api/v1/canvas-projects";
const DEFAULT_LOCAL_MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

export async function assertCanvasMediaUploadSize(file: Pick<Blob, "size">, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (isDesktopMediaAvailable()) return;
    if (file.size > DEFAULT_LOCAL_MAX_UPLOAD_BYTES) {
        const mib = (bytes: number) => Math.ceil((bytes / 1024 / 1024) * 100) / 100;
        throw Object.assign(new Error(`文件过大（${mib(file.size)} MiB），单文件最多 500 MiB，请压缩或裁剪后重新选择`), {
            code: "CANVAS_MEDIA_UPLOAD_TOO_LARGE",
            status: 413,
            actualBytes: file.size,
            maxBytes: DEFAULT_LOCAL_MAX_UPLOAD_BYTES,
        });
    }
}

export function canvasProjectMediaContentPath(projectId: string, mediaId: string) {
    return `${CANVAS_PROJECTS_PATH}/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}`;
}

export function normalizeCanvasProjectMediaContentPath(value: string) {
    try {
        const path = new URL(value.trim(), "https://canvas.local").pathname;
        const match = /^\/api\/v1\/canvas-projects\/([^/]+)\/media\/([^/]+)$/i.exec(path);
        return match ? canvasProjectMediaContentPath(decodeURIComponent(match[1]), decodeURIComponent(match[2])) : null;
    } catch {
        return null;
    }
}
