import { mediaPreviewPersistence } from "./media-preview-persistence";

// These are display-only derived pixels. Originals and canvas state stay with
// their existing owners. 128 entries / 12 MiB bounds a busy page, while the
// persistent layer applies the same byte limit and a seven-day idle limit.
const MAX_ENTRIES = 128;
const MAX_BYTES = 12 * 1024 * 1024;
export const PREVIEW_SIDE = 640;
type DisplayFrame = { url: string; controller: AbortController; decoded?: Promise<void>; native?: boolean; image?: HTMLImageElement };
type Entry = {
    scope: string;
    key: string;
    blob?: Blob;
    promise?: Promise<Blob | string | null>;
    nativeUrl?: string;
    controller: AbortController;
    users: number;
    frame?: DisplayFrame;
    invalidated: boolean;
    evictWhenUnused: boolean;
    originalFallback: boolean;
    transientOriginal: boolean;
};
const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<(reason: "ready" | "original") => void>>();
let accountScope = "local";
let activeDecodes = 0;
const waiters = new Set<() => void>();
let activeOriginalReads = 0;
const originalReadWaiters = new Set<() => void>();

function mayPersistPreview(key: string) {
    // Fallback-only identities can be signed URLs. Keep them memory-only so a
    // query credential never becomes an IndexedDB key or record field.
    return !key.includes("?");
}

async function readPersistentPreview(scope: string, key: string) {
    if (!mayPersistPreview(key)) return null;
    try { return await mediaPreviewPersistence.read(scope, key); }
    catch { return null; }
}

function savePersistentPreview(scope: string, key: string, blob: Blob) {
    if (mayPersistPreview(key)) void mediaPreviewPersistence.save(scope, key, blob).catch(() => undefined);
}

function invalidatePersistentPreview(scope: string, key: string) {
    void mediaPreviewPersistence.invalidate(scope, key).catch(() => undefined);
}

function invalidatePersistentPreviewFamily(scope: string, key: string) {
    void mediaPreviewPersistence.invalidateFamily(scope, key).catch(() => undefined);
}

function isFamilyMember(key: string, baseKey: string) {
    return key === baseKey || key.startsWith(`${baseKey}\n`);
}

function notify(key: string, reason: "ready" | "original" = "ready") {
    for (const subscriber of listeners.get(key) || []) subscriber(reason);
}

function releaseDisplayFrame(entry: Entry) {
    if (!entry.frame) return;
    entry.frame.controller.abort();
    if (entry.frame.image) entry.frame.image.src = "";
    if (!entry.frame.native) URL.revokeObjectURL(entry.frame.url);
    entry.frame = undefined;
}

function disposeEntry(entry: Entry, abort = true) {
    entry.invalidated = true;
    if (abort) entry.controller.abort();
    releaseDisplayFrame(entry);
}

// The decoded frame belongs to the same live cache lease as its URL. One
// consumer leaving must not cancel another node/history/reference's decode.
function decodeDisplayFrame(frame: DisplayFrame, consumerSignal: AbortSignal) {
    consumerSignal.throwIfAborted();
    frame.controller.signal.throwIfAborted();
    frame.decoded ||= (async () => {
        const signal = frame.controller.signal;
        // Native originals can wait on the network; they must not occupy the
        // decoder slots for already downloaded small previews.
        const release = await (frame.native ? acquireOriginalReader(signal) : acquireMediaPreviewDecoder(signal));
        let image: HTMLImageElement | undefined;
        let abort: () => void = () => undefined;
        try {
            image = new Image();
            if (frame.native) { frame.image = image; image.referrerPolicy = "no-referrer"; }
            const aborted = new Promise<never>((_, reject) => {
                abort = () => reject(signal.reason || new DOMException("Aborted", "AbortError"));
                signal.addEventListener("abort", abort, { once: true });
            });
            signal.throwIfAborted();
            image.src = frame.url;
            await Promise.race([image.decode(), aborted]);
            signal.throwIfAborted();
        } finally {
            signal.removeEventListener("abort", abort);
            if (image && !frame.native) image.src = "";
            release();
        }
    })();
    return new Promise<void>((resolve, reject) => {
        const abort = () => { cleanup(); reject(consumerSignal.reason || new DOMException("Aborted", "AbortError")); };
        const cleanup = () => consumerSignal.removeEventListener("abort", abort);
        consumerSignal.addEventListener("abort", abort, { once: true });
        frame.decoded!.then(() => { cleanup(); consumerSignal.aborted ? abort() : resolve(); }, error => { cleanup(); reject(error); });
        if (consumerSignal.aborted) abort();
    });
}

export function setMediaPreviewAccount(scope: string) {
    if (accountScope === scope) return;
    const previousScope = accountScope;
    accountScope = scope;
    for (const entry of entries.values()) disposeEntry(entry);
    entries.clear();
    for (const subscribers of listeners.values()) for (const subscriber of subscribers) subscriber("ready");
    // Account-to-account transitions stay safely partitioned. A confirmed
    // logout enters the local scope and removes the signed-in account's bytes.
    if (scope === "local" && previousScope !== "local") void mediaPreviewPersistence.clearScope(previousScope).catch(() => undefined);
}

export function invalidateMediaPreviewFamily(baseKey: string) {
    const removed = [...entries.entries()].filter(([, entry]) => entry.scope === accountScope && isFamilyMember(entry.key, baseKey));
    for (const [key, entry] of removed) {
        // A shared visible node may still need this same derived frame. Keep it
        // joinable until its final release, then evict it instead of retaining
        // bytes that no remaining node can reference.
        if (entry.users) {
            entry.evictWhenUnused = true;
            continue;
        }
        disposeEntry(entry);
        entries.delete(key);
        notify(key);
    }
    invalidatePersistentPreviewFamily(accountScope, baseKey);
}

// Storage writes/deletes replace the source pixels. Unlike node removal, an
// active display must stop immediately and retry from the new original.
export function invalidateMediaPreview(key: string) {
    const removed = [...entries.entries()].filter(([, entry]) => entry.scope === accountScope && isFamilyMember(entry.key, key));
    for (const [entryKey, entry] of removed) {
        disposeEntry(entry);
        entries.delete(entryKey);
        notify(entryKey);
    }
    invalidatePersistentPreviewFamily(accountScope, key);
}

export function subscribeMediaPreview(key: string, notifyChange: (reason: "ready" | "original") => void) {
    const subscribers = listeners.get(key) || new Set<(reason: "ready" | "original") => void>();
    subscribers.add(notifyChange);
    listeners.set(key, subscribers);
    return () => {
        subscribers.delete(notifyChange);
        if (!subscribers.size) listeners.delete(key);
    };
}

export function mediaPreviewOriginalFallback(key: string) {
    const entry = entries.get(key);
    return Boolean(entry && entry.scope === accountScope && !entry.invalidated && entry.originalFallback);
}

export function mediaPreviewFrameReady(key: string) {
    const entry = entries.get(key);
    return Boolean(entry && entry.scope === accountScope && !entry.invalidated && entry.blob);
}

export async function acquireMediaPreviewDecoder(signal: AbortSignal) {
    while (activeDecodes >= 2) {
        await new Promise<void>((resolve, reject) => {
            const ready = () => { cleanup(); resolve(); };
            const abort = () => { cleanup(); reject(signal.reason); };
            const cleanup = () => { waiters.delete(ready); signal.removeEventListener("abort", abort); };
            if (signal.aborted) return reject(signal.reason);
            waiters.add(ready);
            signal.addEventListener("abort", abort, { once: true });
        });
    }
    signal.throwIfAborted();
    activeDecodes += 1;
    return () => { activeDecodes -= 1; for (const ready of [...waiters]) ready(); };
}

// Network waits have their own budget. A stalled original must not hold the
// pixel decoder needed by an already downloaded thumbnail on another node.
async function acquireOriginalReader(signal: AbortSignal) {
    while (activeOriginalReads >= 2) {
        await new Promise<void>((resolve, reject) => {
            const ready = () => { cleanup(); resolve(); };
            const abort = () => { cleanup(); reject(signal.reason); };
            const cleanup = () => { originalReadWaiters.delete(ready); signal.removeEventListener("abort", abort); };
            if (signal.aborted) return reject(signal.reason);
            originalReadWaiters.add(ready);
            signal.addEventListener("abort", abort, { once: true });
        });
    }
    signal.throwIfAborted();
    activeOriginalReads += 1;
    return () => { activeOriginalReads -= 1; for (const ready of [...originalReadWaiters]) ready(); };
}

async function imagePreview(blob: Blob, signal: AbortSignal, side: number) {
    const bitmap = await createImageBitmap(blob);
    try {
        signal.throwIfAborted();
        const ratio = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * ratio)), Math.max(1, Math.round(bitmap.height * ratio)));
        canvas.getContext("2d", { willReadFrequently: true })!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return await canvas.convertToBlob({ type: "image/webp", quality: 0.8 });
    } finally { bitmap.close(); }
}

async function extractVideoFrameFromSrc(src: string, signal: AbortSignal, side: number): Promise<Blob | null> {
    const video = document.createElement("video");
    try {
        if (/^https?:\/\//i.test(src)) {
            video.crossOrigin = "anonymous";
        }
        video.muted = true;
        video.playsInline = true;
        video.preload = "metadata";
        await new Promise<void>((resolve, reject) => {
            let settled = false;
            const cleanup = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", abort);
                video.onloadedmetadata = null;
                video.onloadeddata = null;
                video.onseeked = null;
                video.onerror = null;
            };
            const finish = (error?: unknown) => {
                if (settled) return;
                settled = true;
                cleanup();
                error ? reject(error) : resolve();
            };
            const abort = () => finish(signal.reason || new DOMException("Aborted", "AbortError"));
            const timer = setTimeout(() => finish(new Error("封面读取超时")), 25_000);
            const seekOrFinish = () => {
                if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2) {
                    finish();
                    return;
                }
                video.preload = "auto";
                try {
                    video.currentTime = 0.001;
                } catch {
                    // Wait for loadeddata
                }
            };
            video.onloadedmetadata = seekOrFinish;
            video.onloadeddata = () => {
                if (video.videoWidth > 0 && video.videoHeight > 0) finish();
                else {
                    try {
                        video.currentTime = 0.001;
                    } catch {}
                }
            };
            video.onseeked = () => {
                if (video.videoWidth > 0 && video.videoHeight > 0) finish();
            };
            video.onerror = () => finish(new Error("封面暂时无法读取"));
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) return abort();
            video.src = src;
        });
        signal.throwIfAborted();
        if (!video.videoWidth || !video.videoHeight) return null;
        const ratio = Math.min(1, side / Math.max(video.videoWidth, video.videoHeight));
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(video.videoWidth * ratio)), Math.max(1, Math.round(video.videoHeight * ratio)));
        canvas.getContext("2d", { willReadFrequently: true })!.drawImage(video, 0, 0, canvas.width, canvas.height);
        return await canvas.convertToBlob({ type: "image/webp", quality: 0.8 });
    } finally {
        video.pause(); video.removeAttribute("src"); video.load();
    }
}

async function videoPreview(blob: Blob, signal: AbortSignal, side: number): Promise<Blob | null> {
    const url = URL.createObjectURL(blob);
    try {
        return await extractVideoFrameFromSrc(url, signal, side);
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** Stream frame 0 directly from a Range-capable desktop or proxied URL without loading the full video into RAM. */
export async function createLocalVideoPreviewFromUrl(url: string, signal: AbortSignal, side = PREVIEW_SIDE): Promise<Blob | null> {
    const release = await acquireMediaPreviewDecoder(signal);
    try {
        return await extractVideoFrameFromSrc(url, signal, side);
    } finally {
        release();
    }
}

/** Decode and downscale a remote/proxied image URL directly into a bounded preview Blob for immediate display. */
export async function createLocalImagePreviewFromUrl(url: string, signal: AbortSignal, side = PREVIEW_SIDE): Promise<Blob | null> {
    if (typeof Image === "undefined" || typeof OffscreenCanvas === "undefined") {
        const res = await fetch(url, { signal });
        if (!res.ok) return null;
        return await res.blob();
    }

    const releaseRead = await acquireOriginalReader(signal);
    let img: HTMLImageElement | undefined;
    let onAbort: (() => void) | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
        img = new Image();
        if (/^https?:\/\//i.test(url)) {
            img.crossOrigin = "anonymous";
        }
        const abortOrTimeout = new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason || new DOMException("Aborted", "AbortError"));
            signal.addEventListener("abort", onAbort, { once: true });
            timeoutId = globalThis.setTimeout(() => reject(new Error("图片预览读取超时")), 60_000);
        });
        signal.throwIfAborted();
        img.src = url;
        await Promise.race([img.decode(), abortOrTimeout]);
        signal.throwIfAborted();
    } catch (error) {
        if (img) {
            img.removeAttribute("src");
            img.src = "";
        }
        throw error;
    } finally {
        if (timeoutId !== undefined) globalThis.clearTimeout(timeoutId);
        if (onAbort) signal.removeEventListener("abort", onAbort);
        releaseRead();
    }

    if (!img || !img.naturalWidth || !img.naturalHeight) {
        if (img) img.src = "";
        return null;
    }

    const releaseDecode = await acquireMediaPreviewDecoder(signal);
    try {
        signal.throwIfAborted();
        const ratio = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
        const width = Math.max(1, Math.round(img.naturalWidth * ratio));
        const height = Math.max(1, Math.round(img.naturalHeight * ratio));
        const canvas = new OffscreenCanvas(width, height);
        canvas.getContext("2d", { willReadFrequently: true })!.drawImage(img, 0, 0, width, height);
        return await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
    } finally {
        img.src = "";
        releaseDecode();
    }
}

function trimCache() {
    let bytes = [...entries.values()].reduce((sum, entry) => sum + (entry.blob?.size || 0), 0);
    for (const [key, entry] of entries) {
        if (entries.size <= MAX_ENTRIES && bytes <= MAX_BYTES) break;
        if (entry.users || entry.promise) continue;
        bytes -= entry.blob?.size || 0;
        entries.delete(key);
    }
}

type PreviewFactory = (signal: AbortSignal, allowOriginal: () => void) => Promise<Blob | string | null>;

function startEntry(entry: Entry, create: PreviewFactory) {
    const signal = entry.controller.signal;
    const pending = (async () => {
        const persisted = entry.transientOriginal ? null : await readPersistentPreview(entry.scope, entry.key);
        signal.throwIfAborted();
        if (persisted && entries.get(entry.key) === entry && entry.scope === accountScope && !entry.invalidated) {
            entry.blob = persisted;
            return persisted;
        }
        const blob = await create(signal, () => {
            if (entry.originalFallback || entries.get(entry.key) !== entry || entry.invalidated || entry.scope !== accountScope) return;
            entry.originalFallback = true;
            notify(entry.key, "original");
        });
        signal.throwIfAborted();
        if (entries.get(entry.key) !== entry || entry.scope !== accountScope || entry.invalidated) return null;
        if (typeof blob === "string") {
            if (!entry.transientOriginal) throw new Error("临时显示地址不能进入预览缓存");
            entry.nativeUrl = blob;
            return blob;
        }
        entry.blob = blob || undefined;
        if (blob) entry.originalFallback = false;
        // Soft family deletion can keep a shared visible frame until release,
        // but must never let that late factory result repopulate persistence.
        if (blob?.type.startsWith("image/") && !entry.evictWhenUnused && !entry.transientOriginal) savePersistentPreview(entry.scope, entry.key, blob);
        return blob;
    })();
    entry.promise = pending;
    void pending.then((blob) => { if (blob && entries.get(entry.key) === entry && !entry.invalidated) notify(entry.key); }).catch(() => undefined).finally(() => {
        if (entry.promise === pending) entry.promise = undefined;
        if (!entry.blob && !entry.users && entries.get(entry.key) === entry) entries.delete(entry.key);
        trimCache();
    });
    return pending;
}

function freshEntry(key: string, transientOriginal = false): Entry {
    const entry: Entry = { scope: accountScope, key, controller: new AbortController(), users: 0, invalidated: false, evictWhenUnused: transientOriginal, originalFallback: false, transientOriginal };
    entries.set(key, entry);
    return entry;
}

// Optional work never queues a batch of original Blobs or delays its write receipt.
export function primeMediaPreview(key: string, kind: "image" | "video", blob: Blob) {
    if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") return;
    if (activeDecodes >= 2 || entries.get(key)?.promise || entries.get(key)?.blob) return;
    const entry = entries.get(key) || freshEntry(key);
    const create = async (signal: AbortSignal) => {
        const release = await acquireMediaPreviewDecoder(signal);
        try { return kind === "image" ? await imagePreview(blob, signal, PREVIEW_SIDE) : await videoPreview(blob, signal, PREVIEW_SIDE); }
        finally { release(); }
    };
    void startEntry(entry, create).catch(() => undefined);
}

async function acquireCachedPreview(key: string, create: PreviewFactory | undefined, signal: AbortSignal, transientOriginal = false) {
    signal.throwIfAborted();
    let entry = entries.get(key);
    if (!entry && !create) {
        // Do not install a null-producing entry while restoring. A real reader
        // that mounts during this await must be able to start the factory.
        const scope = accountScope;
        const persisted = await readPersistentPreview(scope, key);
        signal.throwIfAborted();
        if (scope !== accountScope) return null;
        entry = entries.get(key);
        if (!entry) {
            if (!persisted) return null;
            entry = freshEntry(key);
            entry.blob = persisted;
        }
    }
    entry ||= freshEntry(key, transientOriginal);
    entries.delete(key); entries.set(key, entry);
    entry.users += 1;
    const current = entry;
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        signal.removeEventListener("abort", release);
        current.users = Math.max(0, current.users - 1);
        if (!current.users) releaseDisplayFrame(current);
        if (!current.users && current.evictWhenUnused) {
            disposeEntry(current, false);
            if (entries.get(key) === current) entries.delete(key);
            if (!current.transientOriginal) invalidatePersistentPreview(current.scope, key);
        }
        if (!current.users && current.promise && !current.blob) {
            disposeEntry(current);
            if (entries.get(key) === current) entries.delete(key);
        }
        trimCache();
    };
    signal.addEventListener("abort", release, { once: true });
    try {
        const blob = current.blob || current.nativeUrl || await (current.promise || (create ? startEntry(current, create) : Promise.resolve(null)));
        signal.throwIfAborted();
        if (released || current.invalidated || entries.get(key) !== current || current.scope !== accountScope || !blob) { release(); return null; }
        const frame = current.frame ||= { url: typeof blob === "string" ? blob : URL.createObjectURL(blob), native: typeof blob === "string", controller: new AbortController() };
        return { url: frame.url, release, decode: async () => {
            if (released) throw new DOMException("Released", "AbortError");
            return decodeDisplayFrame(frame, signal);
        } };
    } catch (error) { release(); throw error; }
}

export function acquireMediaPreview(key: string, kind: "image" | "video", load: ((signal: AbortSignal) => Promise<Blob | null>) | undefined, signal: AbortSignal, side = PREVIEW_SIDE) {
    return acquireCachedPreview(key, load ? readSignal => createLocalMediaPreview(kind, load, readSignal, side) : undefined, signal);
}

export async function createLocalMediaPreview(kind: "image" | "video", load: (signal: AbortSignal) => Promise<Blob | null>, signal: AbortSignal, side = PREVIEW_SIDE) {
    const release = await acquireMediaPreviewDecoder(signal);
    try {
        const original = await load(signal);
        signal.throwIfAborted();
        if (!original) return null;
        return kind === "image" ? await imagePreview(original, signal, side) : await videoPreview(original, signal, side);
    } finally { release(); }
}

// A server poster is already a derived image. It shares the cache used by
// ordinary image previews and is persisted only when it is an image Blob.
export function acquireMediaPreviewFrame(key: string, load: PreviewFactory, signal: AbortSignal) {
    return acquireCachedPreview(key, load, signal);
}

// Only live displays own these original bytes. Share fetch/decode by scoped
// task/index, then revoke every handle and drop bytes on the final release.
// They never enter persistence or the idle preview cache. Network reads and
// pixel decodes each have a separate two-slot budget.
export function acquireMediaOriginalFrame(key: string, load: (signal: AbortSignal) => Promise<Blob>, signal: AbortSignal) {
    return acquireCachedPreview(`${key}\noriginal-display`, async readSignal => {
        const release = await acquireOriginalReader(readSignal);
        try { return await load(readSignal); }
        finally { release(); }
    }, signal, true);
}

// One native resource per live result, no Blob export (public CDNs may omit
// CORS), no IndexedDB entry, and final release drops its decoded pixels.
export function acquireMediaNativeOriginalFrame(key: string, url: string, signal: AbortSignal) {
    return acquireCachedPreview(`${key}\nnative-display`, async () => url, signal, true);
}

export function mediaPreviewCacheSnapshot() {
    return { entries: entries.size, bytes: [...entries.values()].reduce((sum, entry) => sum + (entry.blob?.size || 0), 0), activeDecodes, waiting: waiters.size };
}
