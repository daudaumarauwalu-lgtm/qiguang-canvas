import { slimOutboundReferenceImageBlob } from "@/lib/outbound-image-slim";
import { buildApiUrl, buildChannelRequestHeaders, withLocalProxy, type AiConfig, type ModelChannel } from "@/stores/use-config-store";

const UPSTREAM_CHANNEL_KEY_MISSING_RE = /尚未配置上游渠道\s*Key|未配置上游渠道/i;
const UPSTREAM_CHANNEL_HINT = "（您的软件密钥已生效；这是中转站后台暂未给该模型配置供货渠道密钥，请先切换其他模型或联系站长在后台补齐）";
const CONNECTION_CLOSED_ERROR_RE = /(?:net::)?(ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_CONNECTION_ABORTED|ERR_SOCKET_NOT_CONNECTED|ERR_HTTP2_PROTOCOL_ERROR|ERR_EMPTY_RESPONSE|ECONNRESET|UND_ERR_SOCKET)/i;

const UPLOAD_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_UPLOAD_CACHE_ENTRIES = 200;
const MAX_CONTENT_HASH_BYTES = 64 * 1024 * 1024;
const DIRECT_UPLOAD_MAX_BYTES = 64 * 1024 * 1024;
const DIRECT_UNAVAILABLE_TTL_MS = 5 * 60 * 1000;
const IMAGE_FILENAME_RE = /\.(png|jpe?g|webp|bmp)$/i;
const MAX_CONCURRENT_UPLOADS = 2;
const MAX_UPLOAD_429_RETRIES = 2;

const DIRECT_MIME_TO_KIND: Record<string, "images" | "videos" | "audios"> = {
    "image/jpeg": "images",
    "image/png": "images",
    "image/webp": "images",
    "image/gif": "images",
    "video/mp4": "videos",
    "video/quicktime": "videos",
    "video/webm": "videos",
    "audio/mpeg": "audios",
    "audio/mp4": "audios",
    "audio/wav": "audios",
    "audio/x-wav": "audios",
    "audio/x-m4a": "audios",
    "audio/aac": "audios",
};

const EXT_TO_DIRECT_MIME: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    wav: "audio/wav",
    aac: "audio/aac",
};

const directUnavailableCache = new Map<string, number>();

let activeUploadSlots = 0;
const uploadSlotWaiters: Array<() => void> = [];

function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
        return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }
    return new Promise<void>((resolve, reject) => {
        const timer = globalThis.setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            globalThis.clearTimeout(timer);
            reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

async function acquireUploadSlot(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (activeUploadSlots < MAX_CONCURRENT_UPLOADS) {
        activeUploadSlots += 1;
    } else {
        await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
                const idx = uploadSlotWaiters.indexOf(grant);
                if (idx >= 0) uploadSlotWaiters.splice(idx, 1);
                reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
            };
            const grant = () => {
                signal?.removeEventListener("abort", onAbort);
                activeUploadSlots += 1;
                resolve();
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            uploadSlotWaiters.push(grant);
        });
    }
    let released = false;
    return () => {
        if (released) return;
        released = true;
        activeUploadSlots = Math.max(0, activeUploadSlots - 1);
        const next = uploadSlotWaiters.shift();
        if (next) next();
    };
}

export type QiguangMediaUploadOptions = {
    signal?: AbortSignal;
    channel?: Partial<ModelChannel>;
    cacheKey?: string;
    skipImageSlim?: boolean;
};

type CachedUploadEntry = {
    url: string;
    expiresAt: number;
    identity: string;
};

type InFlightUploadEntry = {
    promise: Promise<string>;
    controller: AbortController;
    activeWaiters: number;
};

const uploadUrlCache = new Map<string, CachedUploadEntry>();
const inFlightUploads = new Map<string, InFlightUploadEntry>();

/** Append a plain-language explanation when the relay reports a missing supplier channel key or mid-flight socket drop. */
export function humanizeUpstreamRelayError(message: string): string {
    const trimmed = String(message || "").trim();
    if (!trimmed) return "";
    if (UPSTREAM_CHANNEL_KEY_MISSING_RE.test(trimmed) && !trimmed.includes("您的软件密钥已生效")) {
        return `${trimmed}${UPSTREAM_CHANNEL_HINT}`;
    }
    const connMatch = trimmed.match(CONNECTION_CLOSED_ERROR_RE);
    if (connMatch && !trimmed.includes("网络连接中途断开")) {
        return `网络连接中途断开（${connMatch[0]}）：如开着梯子/代理，建议关闭代理直连或切换稳定节点后重试；若已等待较长时间，请先查看后台任务记录避免重复提交`;
    }
    return trimmed;
}

/** Check whether a value is a non-localhost HTTP(S) URL suitable as a remote reference source. */
export function isPublicHttpUrl(value?: string): boolean {
    const raw = String(value || "").trim();
    if (!/^https?:\/\//i.test(raw)) return false;
    try {
        const host = new URL(raw).hostname.toLowerCase();
        return host !== "localhost" && host !== "127.0.0.1" && host !== "::1" && !host.endsWith(".local");
    } catch {
        return false;
    }
}

function normalizeUploadBaseUrl(baseUrl: string): string {
    return String(baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
}

function shortApiKeyFingerprint(apiKey: string): string {
    const trimmed = String(apiKey || "").trim();
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < trimmed.length; i += 1) {
        const code = trimmed.charCodeAt(i);
        h1 ^= code;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= code;
        h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function buildScopedUploadKey(config: Pick<AiConfig, "baseUrl" | "apiKey">, identity: string): string {
    return `${normalizeUploadBaseUrl(config.baseUrl)}|${shortApiKeyFingerprint(config.apiKey)}|${identity}`;
}

function readUploadCacheEntry(scopedKey: string): string | undefined {
    const entry = uploadUrlCache.get(scopedKey);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
        uploadUrlCache.delete(scopedKey);
        return undefined;
    }
    uploadUrlCache.delete(scopedKey);
    uploadUrlCache.set(scopedKey, entry);
    return entry.url;
}

function writeUploadCacheEntry(scopedKey: string, identity: string, url: string): void {
    if (uploadUrlCache.has(scopedKey)) {
        uploadUrlCache.delete(scopedKey);
    }
    while (uploadUrlCache.size >= MAX_UPLOAD_CACHE_ENTRIES) {
        const oldestKey = uploadUrlCache.keys().next().value;
        if (oldestKey === undefined) break;
        uploadUrlCache.delete(oldestKey);
    }
    uploadUrlCache.set(scopedKey, {
        url,
        identity,
        expiresAt: Date.now() + UPLOAD_CACHE_TTL_MS,
    });
}

async function computeBlobSha256(file: Blob, signal?: AbortSignal): Promise<string | undefined> {
    if (!file.size || file.size > MAX_CONTENT_HASH_BYTES || !globalThis.crypto?.subtle) {
        return undefined;
    }
    signal?.throwIfAborted();
    const buffer = await file.arrayBuffer();
    signal?.throwIfAborted();
    const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
    const bytes = new Uint8Array(digest);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined, onAbort: () => void): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) {
        onAbort();
        return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }
    return new Promise<T>((resolve, reject) => {
        const handleAbort = () => {
            onAbort();
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", handleAbort, { once: true });
        promise.then(
            (value) => {
                signal.removeEventListener("abort", handleAbort);
                resolve(value);
            },
            (error) => {
                signal.removeEventListener("abort", handleAbort);
                reject(error);
            },
        );
    });
}

/** Look up a previously uploaded public URL by storageKey/cacheKey without reading local disk. */
export function getCachedQiguangMediaUrl(
    config: Pick<AiConfig, "baseUrl" | "apiKey">,
    cacheKey?: string,
): string | undefined {
    const cleanIdentity = String(cacheKey || "").trim();
    if (!cleanIdentity || !config.baseUrl.trim() || !config.apiKey.trim()) return undefined;
    return readUploadCacheEntry(buildScopedUploadKey(config, cleanIdentity));
}

/** Clear all cached uploaded media URLs and active dedup tracking. */
export function clearQiguangMediaUploadCache(): void {
    uploadUrlCache.clear();
    inFlightUploads.clear();
    directUnavailableCache.clear();
}

function normalizeDirectOrigin(baseUrl: string): string {
    return String(baseUrl || "").trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
}

function resolveDirectUploadMeta(blob: Blob, filename: string): { kind: "images" | "videos" | "audios"; contentType: string } | null {
    let mime = String(blob.type || "").split(";")[0].trim().toLowerCase();
    if (mime === "image/jpg") mime = "image/jpeg";
    if (mime === "audio/mp3") mime = "audio/mpeg";
    if (!DIRECT_MIME_TO_KIND[mime]) {
        const extMatch = String(filename || "").trim().toLowerCase().match(/\.([a-z0-9]+)$/);
        if (extMatch && EXT_TO_DIRECT_MIME[extMatch[1]]) {
            mime = EXT_TO_DIRECT_MIME[extMatch[1]];
        }
    }
    const kind = DIRECT_MIME_TO_KIND[mime];
    if (!kind) return null;
    return { kind, contentType: mime };
}

function isAllowedDirectPutUrl(rawUrl: string): boolean {
    try {
        const u = new URL(rawUrl);
        if (u.username || u.password || u.hash) return false;
        if (u.protocol === "https:") {
            if (u.port && u.port !== "443") return false;
            return /^[a-z0-9.-]+\.r2\.cloudflarestorage\.com$/i.test(u.hostname) && Boolean(u.search);
        }
        // Loopback allowed strictly for local automated unit tests
        if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) {
            return true;
        }
        return false;
    } catch {
        return false;
    }
}

class DirectUploadFatalError extends Error {}

/**
 * Attempt Qiguang direct object-storage upload (`/qiguang/api/media/direct/init` -> uncredentialed R2 PUT -> `/complete`)
 * to bypass cross-border proxy timeouts and 32 MB intermediary truncation.
 * Returns `null` when unavailable so caller can fall back to legacy `POST /v1/media/upload`.
 */
async function tryDirectQiguangMediaUpload(
    config: Pick<AiConfig, "baseUrl" | "apiKey">,
    blob: Blob,
    filename: string,
    signal: AbortSignal,
): Promise<string | null> {
    if (!blob.size || blob.size >= DIRECT_UPLOAD_MAX_BYTES) return null;
    const meta = resolveDirectUploadMeta(blob, filename);
    if (!meta) return null;
    const originBase = normalizeDirectOrigin(config.baseUrl);
    if (!originBase) return null;
    const unavailableUntil = directUnavailableCache.get(originBase);
    if (unavailableUntil && Date.now() < unavailableUntil) return null;
    const sha256 = await computeBlobSha256(blob, signal);
    if (!sha256) return null;

    const authHeaders = {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
    };

    try {
        signal.throwIfAborted();
        const initResp = await fetch(withLocalProxy(`${originBase}/qiguang/api/media/direct/init`), {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
                kind: meta.kind,
                size: blob.size,
                content_type: meta.contentType,
                sha256,
            }),
            signal,
        });
        const initJson = (await initResp.json().catch(() => ({}))) as Record<string, unknown>;
        const initErrObj = initJson.error && typeof initJson.error === "object" ? (initJson.error as Record<string, unknown>) : null;
        const initMsg = String(initErrObj?.message || initJson.message || "").trim();

        if (initResp.status === 401) {
            throw new DirectUploadFatalError(initMsg || "请使用有效的栖光 API Key。");
        }
        if (initResp.status === 403 && /额度不足|余额不足/.test(initMsg)) {
            throw new DirectUploadFatalError(initMsg);
        }
        if (initResp.status === 404 || initResp.status === 405) {
            directUnavailableCache.set(originBase, Date.now() + DIRECT_UNAVAILABLE_TTL_MS);
            return null;
        }
        if (!initResp.ok || initJson.ok !== true) {
            return null;
        }
        if (initJson.reused === true && typeof initJson.url === "string" && isPublicHttpUrl(initJson.url)) {
            return initJson.url.trim();
        }
        const uploadUrl = typeof initJson.upload_url === "string" ? initJson.upload_url.trim() : "";
        const uploadId = typeof initJson.upload_id === "string" ? initJson.upload_id : "";
        const rawPutHeaders =
            initJson.headers && typeof initJson.headers === "object" && !Array.isArray(initJson.headers)
                ? (initJson.headers as Record<string, unknown>)
                : null;
        if (initJson.method !== "PUT" || !uploadId || !rawPutHeaders || !isAllowedDirectPutUrl(uploadUrl)) {
            return null;
        }
        const putHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawPutHeaders)) {
            if (!/^(content-type|x-amz-meta-[a-z0-9-]+)$/i.test(k) || typeof v !== "string" || /[\r\n]/.test(v)) {
                return null;
            }
            putHeaders[k] = v;
        }
        // Uncredentialed PUT straight to object storage: never forward gateway Authorization or custom headers.
        const proxiedPutUrl = withLocalProxy(uploadUrl);
        if (proxiedPutUrl !== uploadUrl) {
            putHeaders["x-qiguang-timeout-ms"] = "540000";
        }
        signal.throwIfAborted();
        const putResp = await fetch(proxiedPutUrl, {
            method: "PUT",
            headers: putHeaders,
            body: blob,
            signal,
        });
        if (!putResp.ok) {
            return null;
        }

        signal.throwIfAborted();
        const completeResp = await fetch(withLocalProxy(`${originBase}/qiguang/api/media/direct/complete`), {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ upload_id: uploadId }),
            signal,
        });
        const completeJson = (await completeResp.json().catch(() => ({}))) as Record<string, unknown>;
        if (!completeResp.ok || completeJson.ok !== true) {
            return null;
        }
        const readyUrl = typeof completeJson.url === "string" ? completeJson.url.trim() : "";
        return isPublicHttpUrl(readyUrl) ? readyUrl : null;
    } catch (error) {
        if (signal.aborted || error instanceof DirectUploadFatalError) {
            throw error;
        }
        return null;
    }
}

/** Invalidate cached uploaded media URLs matching a storageKey/cacheKey across all channels. */
export function invalidateQiguangMediaUploadCacheKey(cacheKey: string): void {
    const cleanIdentity = String(cacheKey || "").trim();
    if (!cleanIdentity) return;
    for (const [key, entry] of uploadUrlCache.entries()) {
        if (entry.identity === cleanIdentity) {
            uploadUrlCache.delete(key);
        }
    }
}

async function performQiguangMediaUpload(
    config: Pick<AiConfig, "baseUrl" | "apiKey">,
    file: Blob | File,
    filename: string,
    options: QiguangMediaUploadOptions | undefined,
    signal: AbortSignal,
): Promise<string> {
    signal.throwIfAborted();
    const rawName = filename || (file instanceof File ? file.name : "") || "reference.bin";
    const isImage = file.type.startsWith("image/") || IMAGE_FILENAME_RE.test(rawName);

    let outboundBlob: Blob = file;
    let outboundName = rawName;
    if (!options?.skipImageSlim && isImage) {
        const slimmed = await slimOutboundReferenceImageBlob(file, rawName, {
            storageKey: options?.cacheKey,
            signal,
        });
        outboundBlob = slimmed.blob;
        outboundName = slimmed.fileName;
    }

    const formData = new FormData();
    const uploadFile =
        outboundBlob instanceof File && outboundBlob.name === outboundName
            ? outboundBlob
            : new File([outboundBlob], outboundName || "reference.bin", {
                  type: outboundBlob.type || file.type || "application/octet-stream",
              });
    formData.append("file", uploadFile, uploadFile.name || outboundName || "reference.bin");

    const headers = buildChannelRequestHeaders(options?.channel);
    const targetUrl = buildApiUrl(config.baseUrl, "/media/upload");
    const releaseSlot = await acquireUploadSlot(signal);
    try {
        // Explicit fallback policy: try direct object-storage upload first for <64 MiB files to avoid
        // cross-border proxy timeouts and 32 MB truncation; fall back to /v1/media/upload if unsupported.
        const directUrl = await tryDirectQiguangMediaUpload(config, uploadFile, uploadFile.name || outboundName, signal);
        if (directUrl) {
            return directUrl;
        }
        for (let attempt = 0; attempt <= MAX_UPLOAD_429_RETRIES; attempt += 1) {
            signal.throwIfAborted();
            const response = await fetch(targetUrl, {
                method: "POST",
                headers: {
                    ...headers,
                    Authorization: `Bearer ${config.apiKey}`,
                },
                body: formData,
                signal,
            });

            if (response.status === 429 && attempt < MAX_UPLOAD_429_RETRIES) {
                const retryAfterRaw = Number(response.headers.get("retry-after") || "");
                const delayMs =
                    Number.isFinite(retryAfterRaw) && retryAfterRaw > 0
                        ? Math.min(15000, Math.round(retryAfterRaw * 1000))
                        : 2500 * (attempt + 1);
                await waitAbortable(delayMs, signal);
                continue;
            }

            const text = await response.text().catch(() => "");
            let payload: Record<string, unknown> = {};
            try {
                payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
            } catch {
                payload = {};
            }

            if (!response.ok) {
                const errObj = payload.error && typeof payload.error === "object" ? (payload.error as Record<string, unknown>) : null;
                const msg =
                    (typeof payload.msg === "string" && payload.msg) ||
                    (typeof payload.message === "string" && payload.message) ||
                    (typeof errObj?.message === "string" && errObj.message) ||
                    (typeof payload.error === "string" && payload.error) ||
                    text.slice(0, 200) ||
                    `参考素材上传失败（HTTP ${response.status}）`;
                throw new Error(humanizeUpstreamRelayError(msg));
            }

            const nestedData = payload.data && typeof payload.data === "object" ? (payload.data as Record<string, unknown>) : null;
            const url = String(payload.url || nestedData?.url || payload.file_url || "").trim();
            if (!url) {
                throw new Error("参考素材上传成功，但接口未返回可用的文件链接");
            }
            return url;
        }
        throw new Error("参考素材上传触发限流，请稍后重试");
    } finally {
        releaseSlot();
    }
}

export type ResolveQiguangReferenceUrlOptions = {
    config: Pick<AiConfig, "baseUrl" | "apiKey">;
    publicUrl?: string;
    cacheKey?: string;
    channel?: Partial<ModelChannel>;
    signal?: AbortSignal;
    defaultFileName: string;
    skipImageSlim?: boolean;
    prepareFile: () => Promise<Blob | File>;
};

/** Resolve a Qiguang reference image/video/audio asset to a public URL (passthrough -> cache -> prepare & upload). */
export async function resolveQiguangReferenceUrl(options: ResolveQiguangReferenceUrlOptions): Promise<string> {
    options.signal?.throwIfAborted();
    if (isPublicHttpUrl(options.publicUrl)) {
        return String(options.publicUrl).trim();
    }
    const cachedUrl = getCachedQiguangMediaUrl(options.config, options.cacheKey);
    if (cachedUrl) {
        return cachedUrl;
    }
    const file = await options.prepareFile();
    options.signal?.throwIfAborted();
    const filename = (file instanceof File && file.name) || options.defaultFileName;
    return uploadQiguangMediaFile(options.config, file, filename, {
        signal: options.signal,
        channel: options.channel,
        cacheKey: options.cacheKey,
        skipImageSlim: options.skipImageSlim,
    });
}

/** Upload a local image, video, or audio asset to Qiguang `/v1/media/upload` to obtain a public URL. */
export async function uploadQiguangMediaFile(
    config: Pick<AiConfig, "baseUrl" | "apiKey">,
    file: Blob | File,
    filename: string,
    options?: QiguangMediaUploadOptions,
): Promise<string> {
    options?.signal?.throwIfAborted();
    if (!config.baseUrl.trim()) throw new Error("请先填写中转站接口地址（Base URL）");
    if (!config.apiKey.trim()) throw new Error("请先填写中转站 API Key");

    const explicitIdentity = options?.cacheKey?.trim();
    const identity = explicitIdentity || (await computeBlobSha256(file, options?.signal));
    options?.signal?.throwIfAborted();

    if (!identity) {
        const directController = new AbortController();
        const signal = options?.signal;
        const onAbort = () => directController.abort(signal?.reason);
        signal?.addEventListener("abort", onAbort, { once: true });
        try {
            return await performQiguangMediaUpload(config, file, filename, options, directController.signal);
        } finally {
            signal?.removeEventListener("abort", onAbort);
        }
    }

    const scopedKey = buildScopedUploadKey(config, identity);
    const cachedUrl = readUploadCacheEntry(scopedKey);
    if (cachedUrl) {
        return cachedUrl;
    }

    let entry = inFlightUploads.get(scopedKey);
    if (!entry) {
        const controller = new AbortController();
        const entryRef: InFlightUploadEntry = {
            controller,
            activeWaiters: 0,
            promise: Promise.resolve(""),
        };
        entryRef.promise = performQiguangMediaUpload(config, file, filename, options, controller.signal)
            .then((url) => {
                writeUploadCacheEntry(scopedKey, identity, url);
                return url;
            })
            .finally(() => {
                if (inFlightUploads.get(scopedKey) === entryRef) {
                    inFlightUploads.delete(scopedKey);
                }
            });
        // Prevent unhandled rejection if every caller aborts before the upload settles
        entryRef.promise.catch(() => {});
        inFlightUploads.set(scopedKey, entryRef);
        entry = entryRef;
    }

    entry.activeWaiters += 1;
    let released = false;
    const releaseWaiter = (abortIfEmpty: boolean) => {
        if (released) return;
        released = true;
        entry!.activeWaiters = Math.max(0, entry!.activeWaiters - 1);
        if (abortIfEmpty && entry!.activeWaiters === 0) {
            entry!.controller.abort(options?.signal?.reason);
        }
    };

    try {
        return await raceWithAbort(entry.promise, options?.signal, () => releaseWaiter(true));
    } finally {
        releaseWaiter(false);
    }
}
