import { getImageBlob } from "@/services/image-storage";
import { getMediaBlob } from "@/services/file-storage";
import { isDesktopMediaAvailable } from "@/services/desktop-media-storage";
import { canvasCloudMediaContentPathForStorageKey, canvasMediaImportSource } from "@/services/canvas-cloud-media-identity";
import { resolveCanvasPreviewContent } from "@/services/canvas-media-preview-source";
import { canvasOriginalPersistence, ORIGINAL_FILE_BYTES } from "@/services/canvas-original-persistence";
import { withLocalProxy } from "@/stores/use-config-store";

/** Milestones belong to the underlying read, including time before a shared consumer joins. */
export type CanvasOriginalReadState = {
    phase: "resolving" | "connecting" | "reading" | "ready";
    source: "unknown" | "local" | "cache" | "cloud" | "url";
    elapsedMs: number;
    totalBytes?: number;
    shared?: boolean;
};
type OriginalOptions = {
    kind?: "image" | "video" | "audio";
    content?: string;
    scope?: string;
    signal?: AbortSignal;
    onBytes?: (bytes: number) => void;
    onCacheHit?: () => void;
    onReadState?: (state: CanvasOriginalReadState) => void;
};
type OriginalRead = { scope: string; controller: AbortController; users: number; bytes: number; progress: Set<(bytes: number) => void>; states: Set<(state: CanvasOriginalReadState) => void>; state?: CanvasOriginalReadState; promise: Promise<Blob | null> };
function notifyReadState(listener: OriginalOptions["onReadState"], state: CanvasOriginalReadState) {
    try { listener?.({ ...state }); } catch { /* Observation cannot fail or cancel the original. */ }
}
const reads = new Map<string, OriginalRead>();
// Page-scoped compressed originals, not decoded frames. LRU bounds both bytes and
// entries; previews and disposable disk originals keep separate budgets.
const MAX_ORIGINAL_BYTES = 48 * 1024 * 1024;
const MAX_ORIGINAL_ENTRIES = 6;
const ORIGINAL_IDLE_MS = 60_000;
const cached = new Map<string, { scope: string; blob: Blob; expiry?: ReturnType<typeof setTimeout> }>();
const owners = new Map<string, Set<symbol>>();
const metadata = new Map<string, { scope: string; mimeType: string; bytes?: number }>();
const pendingWrites = new Set<{ scope: string; cancel: () => void }>();
let originalAccount: string | undefined;
function clearAccountMemory(account: string) {
    const scopes = new Set([...reads.values(), ...cached.values(), ...metadata.values(), ...pendingWrites].map(entry => entry.scope));
    for (const entry of prefetches.values()) if (entry.options.scope) scopes.add(entry.options.scope);
    for (const scope of scopes) if (scope.startsWith(`${account}:`)) clearCanvasOriginalCache(scope);
}
const accountChannel = typeof window !== "undefined" && typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("canvas-original-account") : undefined;
accountChannel?.addEventListener("message", event => {
    if (typeof event.data === "string") clearAccountMemory(event.data);
});
export function setCanvasOriginalAccount(account: string) {
    if (originalAccount === account) return;
    const previous = originalAccount;
    originalAccount = account;
    if (previous && previous !== "local") {
        clearAccountMemory(previous);
        accountChannel?.postMessage(previous);
        void canvasOriginalPersistence.clearAccount(previous);
    }
}
function diskKey(storageKey: string | undefined) {
    // Only stable private cloud identities; never cache expiring URLs or local inputs twice.
    return canvasCloudMediaContentPathForStorageKey(storageKey)
        || (canvasMediaImportSource(storageKey)?.kind === "asset" ? storageKey : undefined);
}
export async function readCachedCanvasOriginal(storageKey: string | undefined, options: OriginalOptions) {
    const key = diskKey(storageKey);
    if (!key || !options.scope) return null;
    return canvasOriginalPersistence.read(options.scope, key, options.signal);
}
function originalReadError(message: string, code: string, readStage: string, sourceKind: string, status?: number) {
    return Object.assign(new Error(message), { code, readStage, sourceKind, ...(status === undefined ? {} : { status }) });
}
function originalKey(storageKey: string | undefined, options: OriginalOptions) {
    return JSON.stringify([options.scope, canvasCloudMediaContentPathForStorageKey(storageKey) || [storageKey, options.content]]);
}
function scheduleExpiry(key: string) {
    const entry = cached.get(key);
    if (!entry) return;
    clearTimeout(entry.expiry);
    entry.expiry = owners.has(key) ? undefined : setTimeout(() => discardOriginal(key), ORIGINAL_IDLE_MS);
}
/** The display owns this lease until unmount; idle time starts after release. */
export function retainCanvasOriginalDisplay(storageKey: string | undefined, options: OriginalOptions) {
    const key = originalKey(storageKey, options), token = Symbol();
    const leases = owners.get(key) || new Set<symbol>();
    leases.add(token); owners.set(key, leases); scheduleExpiry(key);
    return () => {
        if (!leases.delete(token)) return;
        if (!leases.size) { owners.delete(key); scheduleExpiry(key); }
    };
}
function rememberMetadata(key: string, value: { scope: string; mimeType: string; bytes?: number }) {
    metadata.delete(key); metadata.set(key, value);
    while (metadata.size > MAX_ORIGINAL_ENTRIES) metadata.delete(metadata.keys().next().value!);
}
let cachedBytes = 0;
function discardOriginal(key: string) {
    const entry = cached.get(key);
    if (!entry) return;
    cachedBytes -= entry.blob.size; clearTimeout(entry.expiry); cached.delete(key);
}
function retainOriginal(key: string, scope: string, blob: Blob) {
    discardOriginal(key);
    if (blob.size > MAX_ORIGINAL_BYTES) return;
    while (cached.size && (cached.size >= MAX_ORIGINAL_ENTRIES || cachedBytes + blob.size > MAX_ORIGINAL_BYTES)) {
        const idle = [...cached.keys()].find(candidate => !owners.has(candidate));
        if (!idle) return; // Active displays must not turn the bounded cache into unlimited storage.
        discardOriginal(idle);
    }
    cached.set(key, { scope, blob });
    cachedBytes += blob.size;
    scheduleExpiry(key);
}
export function clearCanvasOriginalCache(scope: string) {
    for (const [key, entry] of prefetches) if (entry.options.scope === scope) prefetches.delete(key);
    for (const write of pendingWrites) if (write.scope === scope) write.cancel();
    for (const [key, entry] of metadata) if (entry.scope === scope) metadata.delete(key);
    for (const [key, entry] of cached) if (entry.scope === scope) discardOriginal(key);
    for (const [key, read] of reads) if (read.scope === scope) { reads.delete(key); read.controller.abort(); }
}
export function readCanvasOriginal(storageKey?: string, options: OriginalOptions = {}): Promise<Blob | null> {
    const { scope, signal } = options;
    if (!scope) return readOriginal(storageKey, options);
    signal?.throwIfAborted();
    const key = originalKey(storageKey, options);
    const hit = cached.get(key);
    if (hit) {
        retainOriginal(key, hit.scope, hit.blob);
        notifyReadState(options.onReadState, { phase: "ready", source: "cache", elapsedMs: 0, totalBytes: hit.blob.size });
        options.onCacheHit?.(); options.onBytes?.(hit.blob.size); return Promise.resolve(hit.blob);
    }
    let entry = reads.get(key);
    const shared = Boolean(entry);
    if (!entry) {
        const controller = new AbortController();
        entry = { scope, controller, users: 0, bytes: 0, progress: new Set(), states: new Set(), promise: Promise.resolve(null) };
        const current = entry;
        reads.set(key, current);
        let resolvedSource: CanvasOriginalReadState["source"] = "unknown";
        current.promise = readOriginal(storageKey, { ...options, signal: controller.signal,
            onReadState: state => { resolvedSource = state.source; current.state = state; for (const listener of current.states) notifyReadState(listener, state); },
            onBytes: bytes => { current.bytes += bytes; for (const listener of current.progress) listener(bytes); } }).then(blob => {
            controller.signal.throwIfAborted();
            if (blob) {
                if (!(isDesktopMediaAvailable() && resolvedSource === "local")) {
                    retainOriginal(key, scope, blob);
                }
                if (blob.type.startsWith("image/")) rememberMetadata(key, { scope, mimeType: blob.type, bytes: blob.size });
            }
            return blob;
        }).finally(() => { if (reads.get(key) === current) reads.delete(key); });
    }
    const current = entry;
    current.users++;
    const stateListener = (state: CanvasOriginalReadState) => notifyReadState(options.onReadState, { ...state, shared });
    if (options.onReadState) { current.states.add(stateListener); if (current.state) stateListener(current.state); }
    if (options.onBytes) { current.progress.add(options.onBytes); if (current.bytes) options.onBytes(current.bytes); }
    return new Promise((resolve, reject) => {
        let done = false;
        const finish = () => {
            if (done) return false;
            done = true; signal?.removeEventListener("abort", abort);
            if (options.onBytes) current.progress.delete(options.onBytes);
            current.states.delete(stateListener);
            if (--current.users === 0 && reads.get(key) === current) { reads.delete(key); current.controller.abort(); }
            return true;
        };
        const abort = () => { if (finish()) reject(signal?.reason); };
        signal?.addEventListener("abort", abort, { once: true });
        current.promise.then(blob => { if (finish()) resolve(blob); }, error => { if (finish()) reject(error); });
        if (signal?.aborted) abort();
    });
}

/** Explicit original-consuming actions only (copy/download/export): viewing a thumbnail must not fetch originals. */
async function readOriginal(storageKey: string | undefined, options: OriginalOptions): Promise<Blob | null> {
    const { signal, onBytes } = options;
    signal?.throwIfAborted();
    const start = Date.now();
    const mark = (phase: CanvasOriginalReadState["phase"], source: CanvasOriginalReadState["source"], totalBytes?: number) =>
        notifyReadState(options.onReadState, { phase, source, elapsedMs: Math.max(0, Date.now() - start), ...(totalBytes === undefined ? {} : { totalBytes }) });
    mark("resolving", "unknown");
    const kind = options.kind || (storageKey?.startsWith("image:") ? "image" : storageKey?.startsWith("audio:") ? "audio" : "video");
    const local = storageKey ? await (kind === "image" ? getImageBlob(storageKey) : getMediaBlob(storageKey)) : null;
    signal?.throwIfAborted();
    if (local?.size) { onBytes?.(local.size); mark("ready", "local", local.size); return local; }
    const persistentKey = diskKey(storageKey);
    const ticket = persistentKey && options.scope ? await canvasOriginalPersistence.begin(options.scope) : null;
    const persistent = ticket && persistentKey ? await canvasOriginalPersistence.read(ticket.scope, persistentKey, signal) : null;
    signal?.throwIfAborted();
    if (persistent) { onBytes?.(persistent.size); options.onCacheHit?.(); mark("ready", "cache", persistent.size); return persistent; }
    const cloudPath = canvasCloudMediaContentPathForStorageKey(storageKey)
        || (options.scope ? await resolveCanvasPreviewContent({ scope: options.scope, storageKey, fallback: options.content, kind }, signal) : undefined);
    const source = cloudPath || options.content;
    if (!source) return null;
    signal?.throwIfAborted();
    let response: Response;
    const sourceKind = cloudPath ? "cloud" : "url";
    const fetchTarget = !cloudPath && /^https?:\/\//i.test(source) ? withLocalProxy(source) : source;
    mark("connecting", sourceKind);
    try { response = await fetch(fetchTarget, { credentials: "same-origin", signal }); }
    catch { signal?.throwIfAborted(); throw originalReadError("网络读取失败，请检查网络后重试", "CANVAS_ORIGINAL_NETWORK", "headers", sourceKind); }
    signal?.throwIfAborted();
    if (!response.ok) {
        const message = response.status === 401 ? "登录已失效，请重新登录后重试"
            : response.status === 403 ? "没有访问此素材的权限"
            : response.status === 404 || response.status === 410 ? "云端原件不存在，素材引用已保留"
            : "原件服务暂时无法读取，请稍后重试";
        throw originalReadError(message, "CANVAS_ORIGINAL_HTTP", "headers", sourceKind, response.status);
    }
    const mimeType = (response.headers.get("content-type") || "application/octet-stream").split(";")[0].trim().toLowerCase();
    if (mimeType === "text/html" || mimeType.includes("json")) throw originalReadError("未能取得素材原件，请确认登录状态后重试", "CANVAS_ORIGINAL_INVALID", "headers", sourceKind);
    const expectedBytes = Number(response.headers.get("content-length"));
    const totalBytes = !response.headers.get("content-encoding") && Number.isSafeInteger(expectedBytes) && expectedBytes > 0 ? expectedBytes : undefined;
    mark("reading", sourceKind, totalBytes);
    let blob: Blob;
    try {
        if (!response.body) { blob = await response.blob(); onBytes?.(blob.size); }
        else {
            const reader = response.body.getReader(), chunks: BlobPart[] = [];
            try {
                while (true) {
                    signal?.throwIfAborted();
                    const { done, value } = await reader.read();
                    signal?.throwIfAborted();
                    if (done) break;
                    chunks.push(value); onBytes?.(value.byteLength);
                }
            } finally { reader.releaseLock(); }
            blob = new Blob(chunks, { type: mimeType });
        }
    } catch { signal?.throwIfAborted(); throw originalReadError("网络读取失败，请检查网络后重试", "CANVAS_ORIGINAL_NETWORK", "body", sourceKind); }
    signal?.throwIfAborted();
    if (!blob.size) throw originalReadError("素材原件为空，无法下载，请稍后重试", "CANVAS_ORIGINAL_INVALID", "body", sourceKind);
    // Fetch exposes decoded bytes. Compare only identity transfers, whose length
    // describes those bytes; compressed HTTP lengths cannot be compared to Blob.size.
    if (!response.headers.get("content-encoding") && Number.isSafeInteger(expectedBytes) && expectedBytes > 0 && blob.size !== expectedBytes) {
        throw originalReadError("素材原件传输不完整，请检查网络后重试", "CANVAS_ORIGINAL_NETWORK", "body", sourceKind);
    }
    mark("ready", sourceKind, blob.size);
    // Do not delay clipboard/player delivery for a disk write. The ticket and
    // signal fence writes that finish after cancellation or account invalidation.
    if (ticket && persistentKey) {
        const controller = new AbortController();
        const pending = { scope: ticket.scope, cancel: () => controller.abort() };
        pendingWrites.add(pending);
        signal?.addEventListener("abort", pending.cancel, { once: true });
        if (signal?.aborted) pending.cancel();
        void canvasOriginalPersistence.write(ticket, persistentKey, blob, controller.signal).finally(() => {
            signal?.removeEventListener("abort", pending.cancel);
            pendingWrites.delete(pending);
        });
    }
    return blob;
}

// One background transfer at a time prevents a batch of generated videos from
// competing with every preview. No canvas subscription or document mutation.
const prefetches = new Map<string, { storageKey: string; options: OriginalOptions }>();
let prefetching = false;
export function prefetchCanvasOriginal(storageKey: string, options: OriginalOptions & { bytes?: number }) {
    if (!options.scope || options.signal?.aborted || !diskKey(storageKey) || !options.bytes || options.bytes > ORIGINAL_FILE_BYTES) return;
    const key = originalKey(storageKey, options);
    if (prefetches.has(key)) return;
    prefetches.set(key, { storageKey, options });
    if (prefetching) return;
    prefetching = true;
    // Let delivery/history/paint complete before starting background IO.
    setTimeout(() => { void (async () => {
        try {
            while (prefetches.size) {
                const [id, item] = prefetches.entries().next().value!;
                try {
                    if (!item.options.signal?.aborted) await readCanvasOriginal(item.storageKey, item.options);
                } catch { /* Optional warmup cannot fail a completed generation. */ }
                finally { prefetches.delete(id); }
            }
        } finally { prefetching = false; }
    })(); }, 0);
}

/** Missing history metadata is recovered from this original, never from the outgoing node. */
export async function readCanvasOriginalMetadata(storageKey: string | undefined, options: OriginalOptions) {
    options.signal?.throwIfAborted();
    const key = originalKey(storageKey, options);
    const known = options.scope ? metadata.get(key) : undefined;
    if (known) { rememberMetadata(key, known); return { mimeType: known.mimeType, bytes: known.bytes }; }
    const local = storageKey ? await getImageBlob(storageKey) : null;
    if (local?.size) return { mimeType: local.type, bytes: local.size };
    const persisted = await readCachedCanvasOriginal(storageKey, options);
    if (persisted?.size) return { mimeType: persisted.type, bytes: persisted.size };
    const source = canvasCloudMediaContentPathForStorageKey(storageKey)
        || (options.scope ? await resolveCanvasPreviewContent({ scope: options.scope, storageKey, fallback: options.content, kind: "image" }, options.signal) : undefined) || options.content;
    if (!source) throw new Error("素材原件信息暂时不可用");
    const headTarget = /^https?:\/\//i.test(source) ? withLocalProxy(source) : source;
    const response = await fetch(headTarget, { method: "HEAD", credentials: "same-origin", signal: options.signal });
    if (!response.ok) throw Object.assign(new Error("素材原件信息读取失败"), { status: response.status });
    const mimeType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!mimeType.startsWith("image/")) throw new Error("素材原件格式暂时无法确认");
    const bytes = Number(response.headers.get("content-length"));
    const result = { mimeType, ...(Number.isSafeInteger(bytes) && bytes > 0 ? { bytes } : {}) };
    options.signal?.throwIfAborted();
    if (options.scope) rememberMetadata(key, { scope: options.scope, ...result });
    return result;
}

export function canvasOriginalExtension(mimeType: string) {
    const extensions: Record<string, string> = {
        "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
        "image/avif": "avif", "image/svg+xml": "svg", "image/bmp": "bmp", "image/tiff": "tif",
        "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/ogg": "ogv",
        "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav",
        "audio/ogg": "ogg", "audio/webm": "webm", "audio/mp4": "m4a", "audio/aac": "aac", "audio/flac": "flac",
        "audio/opus": "opus", "audio/pcm": "pcm",
    };
    return extensions[mimeType.split(";")[0].trim().toLowerCase()] || "bin";
}
