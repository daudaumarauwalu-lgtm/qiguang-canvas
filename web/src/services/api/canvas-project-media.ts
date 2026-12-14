import { decodeCanvasCloudMedia } from "@/lib/canvas/canvas-cloud-codec";
import type { CanvasCloudMedia, CanvasCloudMediaKind } from "@/types/canvas-cloud";
import type { CanvasMediaImportSource } from "@/services/canvas-cloud-media-identity";
import { boundedRequestSignal } from "./bounded-request-signal";
import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";

const CANVAS_PROJECTS_PATH = "/api/v1/canvas-projects";

// One successful policy read per loaded application; failed reads are never cached.
// This is the server's transport capacity, not a duplicated model capability.
let uploadPolicy: Promise<number> | undefined;
export async function assertCanvasMediaUploadSize(file: Pick<Blob, "size">, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!uploadPolicy) {
        uploadPolicy = (async () => {
            const response = await fetch("/api/v1/media-upload-policy", { cache: "no-store", signal: boundedRequestSignal(undefined, 60_000) });
            const policy = await readPlatformJson<{ maxUploadBytes?: unknown }>(response);
            if (response.status !== 200 || typeof policy?.maxUploadBytes !== "number" || !Number.isSafeInteger(policy.maxUploadBytes) || policy.maxUploadBytes <= 0) {
                throw new Error("暂时无法确认上传限制，请稍后重试");
            }
            return policy.maxUploadBytes;
        })().catch(error => { uploadPolicy = undefined; throw error; });
    }
    const maxBytes = await uploadPolicy;
    signal?.throwIfAborted();
    if (file.size > maxBytes) {
        const mib = (bytes: number) => Math.ceil(bytes / 1024 / 1024 * 100) / 100;
        throw Object.assign(new Error(`文件过大（${mib(file.size)} MiB），单文件最多 ${mib(maxBytes)} MiB，请压缩或裁剪后重新选择`), {
            code: "CANVAS_MEDIA_UPLOAD_TOO_LARGE", status: 413, actualBytes: file.size, maxBytes,
        });
    }
}

export async function importCanvasProjectMedia(projectId: string, input: {
    source: CanvasMediaImportSource; uploadId: string; mediaKind: CanvasCloudMediaKind;
}) {
    const response = await fetch(`${projectPath(projectId)}/media/import`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input), signal: boundedRequestSignal(undefined, 11 * 60_000),
    });
    const raw = await readPlatformJson<unknown>(response);
    if (response.status !== 200 && response.status !== 201) throw platformResponseInvalid(response.status);
    const media = decodeCanvasCloudMedia(raw, projectId);
    announceAccountMediaStorageChanged();
    return media;
}

/** The source account authorizes only the originals present in this copy packet. */
export async function issueCanvasMediaTransferTokens(projectId: string, mediaIds: string[]) {
    const response = await fetch(`${projectPath(projectId)}/media/transfers`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mediaIds }), signal: boundedRequestSignal(undefined, 30_000),
    });
    const raw = await readPlatformJson<unknown>(response);
    if (response.status !== 200 || !raw || typeof raw !== "object" || Array.isArray(raw)) throw platformResponseInvalid(response.status);
    const tokens = (raw as { tokens?: unknown }).tokens;
    if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) throw platformResponseInvalid(response.status);
    for (const mediaId of mediaIds) if (typeof (tokens as Record<string, unknown>)[mediaId] !== "string"
        || !/^[A-Za-z0-9_-]{43}$/.test((tokens as Record<string, string>)[mediaId])) throw platformResponseInvalid(response.status);
    return tokens as Record<string, string>;
}

export type UploadCanvasProjectMediaInput = {
    accountId?: string;
    fingerprint?: string;
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
    uploadId: string;
    mediaKind: CanvasCloudMediaKind;
    contentType?: string;
};

type UploadWaiter = { progress?: (percent: number) => void };
type UploadRequest = { controller: AbortController; waiters: Set<UploadWaiter>; progress: number; promise: Promise<CanvasCloudMedia> };
const uploads = new Map<string, UploadRequest>();

/** Only the live HTTP request is shared. Each coordinator still owns its durable receipt. */
export function uploadCanvasProjectMedia(projectId: string, blob: Blob, input: UploadCanvasProjectMediaInput): Promise<CanvasCloudMedia> {
    input.signal?.throwIfAborted();
    if (!input.accountId || !input.fingerprint) return uploadOriginal(projectId, blob, input);
    const key = JSON.stringify([input.accountId, projectId, input.uploadId, input.fingerprint, blob.size, input.mediaKind, input.contentType || blob.type]);
    let request = uploads.get(key);
    if (!request) {
        const controller = new AbortController();
        const current: UploadRequest = { controller, waiters: new Set(), progress: 0, promise: Promise.resolve(null!) };
        uploads.set(key, current);
        current.promise = uploadOriginal(projectId, blob, { ...input, signal: controller.signal, onProgress: percent => {
            current.progress = percent;
            for (const waiter of current.waiters) waiter.progress?.(percent);
        } }).finally(() => { if (uploads.get(key) === current) uploads.delete(key); });
        request = current;
    }
    const current = request;
    const waiter: UploadWaiter = { progress: input.onProgress };
    current.waiters.add(waiter);
    input.onProgress?.(current.progress);
    return new Promise((resolve, reject) => {
        let done = false;
        const finish = () => {
            if (done) return false;
            done = true; input.signal?.removeEventListener("abort", abort); current.waiters.delete(waiter);
            if (!current.waiters.size && uploads.get(key) === current) { uploads.delete(key); current.controller.abort(); }
            return true;
        };
        const abort = () => { if (finish()) reject(input.signal?.reason); };
        input.signal?.addEventListener("abort", abort, { once: true });
        current.promise.then(media => { if (finish()) resolve(media); }, error => { if (finish()) reject(error); });
        if (input.signal?.aborted) abort();
    });
}

async function uploadOriginal(projectId: string, blob: Blob, input: UploadCanvasProjectMediaInput) {
    await assertCanvasMediaUploadSize(blob, input.signal);
    const contentType = input.contentType || blob.type;
    if (!contentType) throw new Error("上传媒体缺少类型");
    const response = await (input.onProgress ? uploadWithProgress : fetch)(`${projectPath(projectId)}/media`, {
        method: "POST",
        credentials: "include",
        headers: {
            "Content-Type": contentType,
            "X-Canvas-Upload-Id": input.uploadId,
            "X-Canvas-Media-Kind": input.mediaKind,
        },
        body: blob,
        signal: boundedRequestSignal(input.signal, 11 * 60_000),
    }, input.onProgress);
    const media = await readPlatformJson<unknown>(response);
    if (response.status !== 200 && response.status !== 201) throw platformResponseInvalid(response.status);
    try {
        const decoded = decodeCanvasCloudMedia(media, projectId);
        announceAccountMediaStorageChanged();
        return decoded;
    } catch {
        throw platformResponseInvalid(response.status);
    }
}

export type DownloadCanvasProjectMediaOptions = { signal?: AbortSignal };

export async function getCanvasProjectMediaMetadata(projectId: string, mediaId: string, options: DownloadCanvasProjectMediaOptions = {}) {
    const response = await fetch(`${canvasProjectMediaContentPath(projectId, mediaId)}?metadata=1`, { credentials: "include", signal: boundedMetadataSignal(options.signal) });
    const raw = await readPlatformJson<unknown>(response);
    try {
        const media = decodeCanvasCloudMedia(raw, projectId);
        if (media.id !== mediaId) throw new Error("媒体身份不匹配");
        return media;
    } catch { throw platformResponseInvalid(response.status); }
}

export async function downloadCanvasProjectMedia(projectId: string, mediaId: string, options: DownloadCanvasProjectMediaOptions = {}) {
    const response = await fetch(canvasProjectMediaContentPath(projectId, mediaId), {
        method: "GET",
        credentials: "include",
        signal: options.signal,
    });
    if (response.status !== 200) {
        let error: unknown;
        try {
            await readPlatformJson<unknown>(response);
            error = platformResponseInvalid(response.status);
        } catch (readError) {
            error = readError;
        }
        const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get("Retry-After")) : undefined;
        if (retryAfterMs !== undefined && error && typeof error === "object") Object.assign(error, { retryAfterMs });
        throw error;
    }
    return response.blob();
}

export function canvasProjectMediaContentPath(projectId: string, mediaId: string) {
    return `${projectPath(projectId)}/media/${encodeURIComponent(mediaId)}`;
}

export type CanvasVideoEditorSegment = { start: number; end: number };

export type CanvasProjectVideoEditorInfo = {
    mediaId: string;
    durationSeconds: number;
    hasAudio: boolean;
    width: number;
    height: number;
    previewPath: string;
    storyboard: {
        path: string;
        frameCount: number;
        columns: number;
        rows: number;
        cellWidth: number;
        cellHeight: number;
    };
};

export async function getCanvasProjectVideoEditorInfo(projectId: string, mediaId: string, signal?: AbortSignal) {
    const response = await fetch(canvasProjectVideoEditorPath(projectId, mediaId), {
        credentials: "include",
        signal: boundedMetadataSignal(signal),
    });
    const raw = await readPlatformJson<unknown>(response);
    if (response.status !== 200) throw platformResponseInvalid(response.status);
    return decodeVideoEditorInfo(raw, mediaId);
}

export async function exportCanvasProjectVideoEdit(
    projectId: string,
    mediaId: string,
    input: { clientOperationId: string; includeAudio: boolean; segments: CanvasVideoEditorSegment[]; audioSegments?: Array<CanvasVideoEditorSegment & { offset: number }>; signal?: AbortSignal },
): Promise<{ media: CanvasCloudMedia; sourceMediaId: string; durationSeconds: number; includeAudio: boolean }> {
    const response = await fetch(canvasProjectVideoEditorPath(projectId, mediaId), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            clientOperationId: input.clientOperationId,
            includeAudio: input.includeAudio,
            segments: input.segments,
            ...(input.audioSegments ? { audioSegments: input.audioSegments } : {}),
        }),
        signal: boundedRequestSignal(input.signal, 11 * 60_000),
    });
    const raw = await readPlatformJson<unknown>(response);
    if (response.status !== 200 && response.status !== 201) throw platformResponseInvalid(response.status);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw platformResponseInvalid(response.status);
    const value = raw as Record<string, unknown>;
    try {
        const media = decodeCanvasCloudMedia(value.media, projectId);
        if (value.sourceMediaId !== mediaId || typeof value.durationSeconds !== "number"
            || !Number.isFinite(value.durationSeconds) || value.durationSeconds <= 0
            || typeof value.includeAudio !== "boolean") throw new Error("invalid editor response");
        announceAccountMediaStorageChanged();
        return { media, sourceMediaId: mediaId, durationSeconds: value.durationSeconds, includeAudio: value.includeAudio };
    } catch {
        throw platformResponseInvalid(response.status);
    }
}

export function canvasProjectVideoEditorPath(projectId: string, mediaId: string) {
    return `${canvasProjectMediaContentPath(projectId, mediaId)}/editor`;
}

function announceAccountMediaStorageChanged() {
    if (typeof window !== "undefined") window.dispatchEvent(new Event("account-media-storage-changed"));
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

export async function isCanvasProjectMediaAvailable(projectId: string, mediaId: string) {
    const response = await fetch(canvasProjectMediaContentPath(projectId, mediaId), { method: "HEAD", credentials: "include", signal: boundedRequestSignal(undefined, 10_000) });
    if (response.status === 200) return true;
    if (response.status === 404) return false;
    await readPlatformJson(response);
    throw platformResponseInvalid(response.status);
}

export async function deleteCanvasProjectMedia(projectId: string, mediaId: string, input: { baseRevision: string }) {
    const response = await fetch(canvasProjectMediaContentPath(projectId, mediaId), {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision: input.baseRevision }),
    });
    const result = await readPlatformJson<unknown>(response);
    if (response.status !== 200 || !result || typeof result !== "object") throw platformResponseInvalid(response.status);
    const released = result as { id?: unknown; projectId?: unknown; deleted?: unknown };
    if (released.id !== mediaId || released.projectId !== projectId || released.deleted !== true) throw platformResponseInvalid(response.status);
    announceAccountMediaStorageChanged();
    return { id: mediaId, projectId, deleted: true as const };
}

function projectPath(projectId: string) {
    return `${CANVAS_PROJECTS_PATH}/${encodeURIComponent(projectId)}`;
}

function boundedMetadataSignal(signal?: AbortSignal) {
    return boundedRequestSignal(signal, 30_000);
}

function parseRetryAfterMs(value: string | null) {
    if (!value) return undefined;
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000);
    const date = Date.parse(value);
    if (!Number.isFinite(date)) return undefined;
    return Math.max(0, date - Date.now());
}

function decodeVideoEditorInfo(raw: unknown, expectedMediaId: string): CanvasProjectVideoEditorInfo {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid editor info");
    const value = raw as Record<string, unknown>;
    const storyboard = value.storyboard;
    if (value.mediaId !== expectedMediaId || typeof value.durationSeconds !== "number" || !Number.isFinite(value.durationSeconds) || value.durationSeconds <= 0
        || typeof value.hasAudio !== "boolean" || !isPositiveInteger(value.width) || !isPositiveInteger(value.height)
        || typeof value.previewPath !== "string" || !value.previewPath.startsWith("/api/v1/canvas-projects/")
        || !storyboard || typeof storyboard !== "object" || Array.isArray(storyboard)) throw new Error("invalid editor info");
    const sheet = storyboard as Record<string, unknown>;
    if (typeof sheet.path !== "string" || !sheet.path.startsWith("/api/v1/canvas-projects/")
        || !isPositiveInteger(sheet.frameCount) || !isPositiveInteger(sheet.columns) || !isPositiveInteger(sheet.rows)
        || !isPositiveInteger(sheet.cellWidth) || !isPositiveInteger(sheet.cellHeight)
        || sheet.columns * sheet.rows < sheet.frameCount) throw new Error("invalid editor storyboard");
    return {
        mediaId: expectedMediaId,
        durationSeconds: value.durationSeconds,
        hasAudio: value.hasAudio,
        width: value.width,
        height: value.height,
        previewPath: value.previewPath,
        storyboard: {
            path: sheet.path,
            frameCount: sheet.frameCount,
            columns: sheet.columns,
            rows: sheet.rows,
            cellWidth: sheet.cellWidth,
            cellHeight: sheet.cellHeight,
        },
    } as CanvasProjectVideoEditorInfo;
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Byte progress stops at 100 while the server verifies/persists the original.
 * Only the decoded response, never this event, is a success receipt. */
function uploadWithProgress(url: string, init: RequestInit, progress?: (percent: number) => void): Promise<Response> {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const abort = () => xhr.abort();
        const finish = () => init.signal?.removeEventListener("abort", abort);
        xhr.open("POST", url);
        xhr.withCredentials = true;
        new Headers(init.headers).forEach((value, key) => xhr.setRequestHeader(key, value));
        xhr.upload.onprogress = event => { if (event.lengthComputable) progress?.(Math.floor(event.loaded / event.total * 100)); };
        xhr.onload = () => { finish(); resolve(new Response(xhr.responseText, { status: xhr.status, headers: { "Content-Type": "application/json" } })); };
        xhr.onerror = () => { finish(); reject(new TypeError("网络连接失败，素材已保留")); };
        xhr.onabort = () => { finish(); reject(new DOMException("上传中断，素材已保留", "AbortError")); };
        if (init.signal?.aborted) { reject(new DOMException("上传中断", "AbortError")); return; }
        init.signal?.addEventListener("abort", abort, { once: true });
        progress?.(0);
        xhr.send(init.body as Blob);
    });
}
