export interface SegmentedDownloadProgress {
    loadedBytes: number;
    totalBytes: number;
    percent: number | null;
    segmented: boolean;
}

export interface SegmentedDownloadOptions {
    signal?: AbortSignal;
    onProgress?: (progress: SegmentedDownloadProgress) => void;
    concurrency?: number;
    chunkBytes?: number;
    minSegmentedBytes?: number;
    probeBytes?: number;
    chunkTimeoutMs?: number;
    maxChunkRetries?: number;
    fallbackStreamTimeoutMs?: number;
    fetchImpl?: typeof fetch;
}

export class SegmentedDownloadHttpError extends Error {
    readonly status: number;

    constructor(status: number, message = `媒体下载失败（HTTP ${status}）`) {
        super(message);
        this.name = "SegmentedDownloadHttpError";
        this.status = status;
    }
}

export class SegmentedDownloadTimeoutError extends Error {
    constructor(message = "媒体下载超时") {
        super(message);
        this.name = "SegmentedDownloadTimeoutError";
    }
}

const DEFAULT_CONCURRENCY = 4;
const DEFAULT_CHUNK_BYTES = 2 * 1024 * 1024;
const DEFAULT_MIN_SEGMENTED_BYTES = 1.5 * 1024 * 1024;
const DEFAULT_PROBE_BYTES = 64 * 1024;
const DEFAULT_CHUNK_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_CHUNK_RETRIES = 3;
const DEFAULT_FALLBACK_TIMEOUT_MS = 300_000;
const RETRY_BACKOFF_MS = [400, 1000, 2200];
const RANGE_PROBE_FALLBACK_STATUSES = new Set([400, 403, 405, 416, 501]);

type InFlightEntry = {
    promise: Promise<Blob>;
    subscribers: Set<{
        onProgress?: (progress: SegmentedDownloadProgress) => void;
        aborted: boolean;
        onAbort?: () => void;
    }>;
    sharedController: AbortController;
    lastProgress?: SegmentedDownloadProgress;
};

const inFlightDownloads = new Map<string, InFlightEntry>();

function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
    }
}

function createAttemptSignal(
    outerSignal: AbortSignal | undefined,
    timeoutMs: number,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
    const controller = new AbortController();
    let timedOut = false;
    const onOuterAbort = () => controller.abort(outerSignal?.reason);
    if (outerSignal?.aborted) {
        onOuterAbort();
    } else {
        outerSignal?.addEventListener("abort", onOuterAbort, { once: true });
    }
    const timer = timeoutMs > 0
        ? globalThis.setTimeout(() => {
            timedOut = true;
            controller.abort(new SegmentedDownloadTimeoutError());
        }, timeoutMs)
        : undefined;

    return {
        signal: controller.signal,
        didTimeout: () => timedOut,
        cleanup: () => {
            if (timer !== undefined) globalThis.clearTimeout(timer);
            outerSignal?.removeEventListener("abort", onOuterAbort);
        },
    };
}

function normalizeMimeType(rawContentType: string | null | undefined): string {
    const clean = String(rawContentType || "").split(";")[0].trim().toLowerCase();
    if (!clean || clean === "application/octet-stream" || clean === "binary/octet-stream") {
        return "";
    }
    return clean;
}

function parseContentRange(header: string | null): { start: number; end: number; total: number | null } | null {
    if (!header) return null;
    const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(header.trim());
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    const total = match[3] === "*" ? null : Number(match[3]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
    if (total !== null && (!Number.isFinite(total) || total <= 0 || end >= total)) return null;
    return { start, end, total };
}

function parsePositiveIntHeader(header: string | null): number {
    if (!header) return 0;
    const parsed = Number(header.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function isRetryableStatus(status: number): boolean {
    return status === 408 || status === 425 || status === 429 || status >= 500;
}

function concatUint8Arrays(chunks: Uint8Array[], totalBytes: number): Uint8Array<ArrayBuffer> {
    const result = new Uint8Array(new ArrayBuffer(totalBytes));
    let offset = 0;
    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return result;
}

async function readStreamedUint8Array(
    response: Response,
    onChunk: (chunkLength: number) => void,
    signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
    if (!response.body) {
        const buf = new Uint8Array(await response.arrayBuffer());
        if (buf.byteLength > 0) onChunk(buf.byteLength);
        return buf;
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    const onAbort = () => {
        void reader.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
        while (true) {
            throwIfAborted(signal);
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
                parts.push(value);
                total += value.byteLength;
                onChunk(value.byteLength);
            }
        }
    } catch (error) {
        try {
            await reader.cancel();
        } catch {
            // Ignore stream cancellation error
        }
        throwIfAborted(signal);
        throw error;
    } finally {
        signal?.removeEventListener("abort", onAbort);
    }
    return concatUint8Arrays(parts, total);
}

async function fetchSingleStreamBlob(
    url: string,
    fetchImpl: typeof fetch,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    onProgress?: (progress: SegmentedDownloadProgress) => void,
    fallbackMimeType = "",
): Promise<Blob> {
    const attempt = createAttemptSignal(signal, timeoutMs);
    try {
        const res = await fetchImpl(url, { signal: attempt.signal });
        if (!res.ok) {
            throw new SegmentedDownloadHttpError(res.status);
        }
        const mimeType = normalizeMimeType(res.headers.get("content-type")) || fallbackMimeType;
        const totalBytes = parsePositiveIntHeader(res.headers.get("content-length"));
        let loadedBytes = 0;
        let lastProgressAt = 0;
        const bytes = await readStreamedUint8Array(
            res,
            (delta) => {
                loadedBytes += delta;
                const now = Date.now();
                if (now - lastProgressAt < 100) return;
                lastProgressAt = now;
                onProgress?.({
                    loadedBytes,
                    totalBytes,
                    percent: totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : null,
                    segmented: false,
                });
            },
            attempt.signal,
        );
        onProgress?.({
            loadedBytes: bytes.byteLength,
            totalBytes: totalBytes || bytes.byteLength,
            percent: 100,
            segmented: false,
        });
        return new Blob([bytes], mimeType ? { type: mimeType } : undefined);
    } catch (error) {
        if (attempt.didTimeout() && !signal?.aborted) {
            throw new SegmentedDownloadTimeoutError();
        }
        throwIfAborted(signal);
        throw error;
    } finally {
        attempt.cleanup();
    }
}

async function delayWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
            globalThis.clearTimeout(timer);
            reject(signal?.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
        };
        const timer = globalThis.setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

async function runSegmentedDownload(
    url: string,
    options: SegmentedDownloadOptions,
): Promise<Blob> {
    const signal = options.signal;
    throwIfAborted(signal);

    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (/^(data:|blob:|qiguang:)/i.test(url)) {
        const res = await fetchImpl(url, { signal });
        if (!res.ok) throw new SegmentedDownloadHttpError(res.status);
        const blob = await res.blob();
        options.onProgress?.({ loadedBytes: blob.size, totalBytes: blob.size, percent: 100, segmented: false });
        return blob;
    }

    const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, 8));
    const chunkBytes = Math.max(256 * 1024, options.chunkBytes ?? DEFAULT_CHUNK_BYTES);
    const minSegmentedBytes = Math.max(256 * 1024, options.minSegmentedBytes ?? DEFAULT_MIN_SEGMENTED_BYTES);
    const probeBytes = Math.max(16 * 1024, options.probeBytes ?? DEFAULT_PROBE_BYTES);
    const chunkTimeoutMs = Math.max(5000, options.chunkTimeoutMs ?? DEFAULT_CHUNK_TIMEOUT_MS);
    const maxChunkRetries = Math.max(0, options.maxChunkRetries ?? DEFAULT_MAX_CHUNK_RETRIES);
    const fallbackStreamTimeoutMs = Math.max(15000, options.fallbackStreamTimeoutMs ?? DEFAULT_FALLBACK_TIMEOUT_MS);

    let probeRes: Response;
    const probeAttempt = createAttemptSignal(signal, chunkTimeoutMs);
    try {
        probeRes = await fetchImpl(url, {
            method: "GET",
            headers: { Range: `bytes=0-${probeBytes - 1}` },
            signal: probeAttempt.signal,
        });
    } catch (error) {
        probeAttempt.cleanup();
        if (probeAttempt.didTimeout() && !signal?.aborted) {
            throw new SegmentedDownloadTimeoutError();
        }
        throwIfAborted(signal);
        // Range header triggers CORS preflight on non-proxied origins or can be dropped by strict relays;
        // fall back to a plain GET before surfacing a network/CORS failure.
        return await fetchSingleStreamBlob(url, fetchImpl, fallbackStreamTimeoutMs, signal, options.onProgress);
    }

    if (RANGE_PROBE_FALLBACK_STATUSES.has(probeRes.status)) {
        void probeRes.body?.cancel().catch(() => {});
        probeAttempt.cleanup();
        return await fetchSingleStreamBlob(url, fetchImpl, fallbackStreamTimeoutMs, signal, options.onProgress);
    }

    if (!probeRes.ok && probeRes.status !== 206) {
        void probeRes.body?.cancel().catch(() => {});
        probeAttempt.cleanup();
        throw new SegmentedDownloadHttpError(probeRes.status);
    }

    const mimeType = normalizeMimeType(probeRes.headers.get("content-type"));

    if (probeRes.status !== 206) {
        const totalBytes = parsePositiveIntHeader(probeRes.headers.get("content-length"));
        let loadedBytes = 0;
        let lastProgressAt = 0;
        const streamAttempt = createAttemptSignal(signal, fallbackStreamTimeoutMs);
        probeAttempt.cleanup();
        try {
            const fullBytes = await readStreamedUint8Array(
                probeRes,
                (delta) => {
                    loadedBytes += delta;
                    const now = Date.now();
                    if (now - lastProgressAt < 100) return;
                    lastProgressAt = now;
                    options.onProgress?.({
                        loadedBytes,
                        totalBytes,
                        percent: totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : null,
                        segmented: false,
                    });
                },
                streamAttempt.signal,
            );
            options.onProgress?.({
                loadedBytes: fullBytes.byteLength,
                totalBytes: totalBytes || fullBytes.byteLength,
                percent: 100,
                segmented: false,
            });
            return new Blob([fullBytes], mimeType ? { type: mimeType } : undefined);
        } catch (error) {
            if (streamAttempt.didTimeout() && !signal?.aborted) {
                throw new SegmentedDownloadTimeoutError();
            }
            throwIfAborted(signal);
            throw error;
        } finally {
            streamAttempt.cleanup();
        }
    }

    const contentRange = parseContentRange(probeRes.headers.get("content-range"));
    let firstBytes: Uint8Array<ArrayBuffer>;
    try {
        firstBytes = await readStreamedUint8Array(
            probeRes,
            () => {},
            probeAttempt.signal,
        );
    } catch (error) {
        probeAttempt.cleanup();
        if (probeAttempt.didTimeout() && !signal?.aborted) {
            throw new SegmentedDownloadTimeoutError();
        }
        throwIfAborted(signal);
        throw error;
    }
    probeAttempt.cleanup();

    const expectedProbeBytes = contentRange ? contentRange.end - contentRange.start + 1 : 0;
    if (
        !contentRange
        || contentRange.start !== 0
        || contentRange.total === null
        || contentRange.total <= 0
        || firstBytes.byteLength !== expectedProbeBytes
    ) {
        return await fetchSingleStreamBlob(url, fetchImpl, fallbackStreamTimeoutMs, signal, options.onProgress, mimeType);
    }

    const totalBytes = contentRange.total;
    if (firstBytes.byteLength >= totalBytes) {
        const trimmed = firstBytes.subarray(0, totalBytes);
        options.onProgress?.({ loadedBytes: totalBytes, totalBytes, percent: 100, segmented: false });
        return new Blob([trimmed], mimeType ? { type: mimeType } : undefined);
    }

    const ranges: Array<{ index: number; start: number; end: number }> = [];
    const effectiveChunkBytes = totalBytes < minSegmentedBytes ? Math.max(totalBytes - firstBytes.byteLength, chunkBytes) : chunkBytes;
    let cursor = firstBytes.byteLength;
    while (cursor < totalBytes) {
        const end = Math.min(totalBytes - 1, cursor + effectiveChunkBytes - 1);
        ranges.push({ index: ranges.length, start: cursor, end });
        cursor = end + 1;
    }

    const results: Uint8Array[] = new Array(ranges.length + 1);
    results[0] = firstBytes;
    const chunkLoaded = new Int32Array(ranges.length + 1);
    chunkLoaded[0] = firstBytes.byteLength;

    let lastProgressAt = 0;
    const emitSegmentedProgress = (force = false) => {
        if (!options.onProgress) return;
        const now = Date.now();
        if (!force && now - lastProgressAt < 100) return;
        lastProgressAt = now;
        let loaded = 0;
        for (let i = 0; i < chunkLoaded.length; i += 1) {
            loaded += chunkLoaded[i];
        }
        const boundedLoaded = Math.min(totalBytes, loaded);
        options.onProgress({
            loadedBytes: boundedLoaded,
            totalBytes,
            percent: Math.min(100, Math.round((boundedLoaded / totalBytes) * 100)),
            segmented: ranges.length > 1,
        });
    };

    emitSegmentedProgress(true);

    const workerCount = totalBytes < minSegmentedBytes ? 1 : Math.min(concurrency, ranges.length);
    const workersAbort = new AbortController();
    const onCallerAbort = () => workersAbort.abort(signal?.reason);
    if (signal?.aborted) {
        onCallerAbort();
    } else {
        signal?.addEventListener("abort", onCallerAbort, { once: true });
    }

    let rangeDowngradedToFullGet = false;
    let nextQueueIndex = 0;

    const downloadChunkWithRetries = async (range: { index: number; start: number; end: number }): Promise<Uint8Array> => {
        const expectedLen = range.end - range.start + 1;
        let lastError: unknown;

        for (let attemptIdx = 0; attemptIdx <= maxChunkRetries; attemptIdx += 1) {
            throwIfAborted(workersAbort.signal);
            const attempt = createAttemptSignal(workersAbort.signal, chunkTimeoutMs);
            chunkLoaded[range.index + 1] = 0;
            try {
                const res = await fetchImpl(url, {
                    method: "GET",
                    headers: { Range: `bytes=${range.start}-${range.end}` },
                    signal: attempt.signal,
                });

                if (res.status === 200 || res.status === 416) {
                    void res.body?.cancel().catch(() => {});
                    rangeDowngradedToFullGet = true;
                    workersAbort.abort(new Error("RANGE_DOWNGRADED_TO_FULL_GET"));
                    throw new Error("RANGE_DOWNGRADED_TO_FULL_GET");
                }

                if (res.status !== 206) {
                    void res.body?.cancel().catch(() => {});
                    const httpErr = new SegmentedDownloadHttpError(res.status);
                    if (isRetryableStatus(res.status) && attemptIdx < maxChunkRetries) {
                        lastError = httpErr;
                        await delayWithSignal(RETRY_BACKOFF_MS[attemptIdx] ?? 2200, workersAbort.signal);
                        continue;
                    }
                    throw httpErr;
                }

                const partRange = parseContentRange(res.headers.get("content-range"));
                if (partRange && partRange.start !== range.start) {
                    if (attemptIdx >= maxChunkRetries) {
                        rangeDowngradedToFullGet = true;
                        workersAbort.abort(new Error("RANGE_DOWNGRADED_TO_FULL_GET"));
                    }
                    throw new Error(`分片偏移不匹配（期望 ${range.start}，实际 ${partRange.start}）`);
                }

                const partBytes = await readStreamedUint8Array(
                    res,
                    (delta) => {
                        chunkLoaded[range.index + 1] += delta;
                        emitSegmentedProgress();
                    },
                    attempt.signal,
                );

                if (partBytes.byteLength !== expectedLen) {
                    if (attemptIdx >= maxChunkRetries) {
                        rangeDowngradedToFullGet = true;
                        workersAbort.abort(new Error("RANGE_DOWNGRADED_TO_FULL_GET"));
                    }
                    throw new Error(`分片大小不完整（期望 ${expectedLen}，实际 ${partBytes.byteLength}）`);
                }

                chunkLoaded[range.index + 1] = partBytes.byteLength;
                emitSegmentedProgress();
                return partBytes;
            } catch (error) {
                if (signal?.aborted) throw error;
                if (rangeDowngradedToFullGet) throw error;
                const mappedError = attempt.didTimeout() ? new SegmentedDownloadTimeoutError() : error;
                lastError = mappedError;
                if (mappedError instanceof SegmentedDownloadHttpError && !isRetryableStatus(mappedError.status)) {
                    throw mappedError;
                }
                if (attemptIdx < maxChunkRetries) {
                    chunkLoaded[range.index + 1] = 0;
                    emitSegmentedProgress();
                    await delayWithSignal(RETRY_BACKOFF_MS[attemptIdx] ?? 2200, workersAbort.signal);
                    continue;
                }
                throw mappedError;
            } finally {
                attempt.cleanup();
            }
        }

        throw lastError instanceof Error ? lastError : new Error("分片下载失败");
    };

    try {
        await Promise.all(
            Array.from({ length: workerCount }, async () => {
                while (!workersAbort.signal.aborted) {
                    const idx = nextQueueIndex;
                    nextQueueIndex += 1;
                    if (idx >= ranges.length) break;
                    const range = ranges[idx];
                    results[range.index + 1] = await downloadChunkWithRetries(range);
                }
            }),
        );
    } catch (error) {
        if (!workersAbort.signal.aborted) {
            workersAbort.abort(error);
        }
        signal?.removeEventListener("abort", onCallerAbort);
        if (rangeDowngradedToFullGet && !signal?.aborted) {
            return await fetchSingleStreamBlob(url, fetchImpl, fallbackStreamTimeoutMs, signal, options.onProgress, mimeType);
        }
        throwIfAborted(signal);
        throw error;
    }

    signal?.removeEventListener("abort", onCallerAbort);

    let assembledLength = 0;
    for (const part of results) {
        if (!part) {
            return await fetchSingleStreamBlob(url, fetchImpl, fallbackStreamTimeoutMs, signal, options.onProgress, mimeType);
        }
        assembledLength += part.byteLength;
    }

    if (assembledLength !== totalBytes) {
        return await fetchSingleStreamBlob(url, fetchImpl, fallbackStreamTimeoutMs, signal, options.onProgress, mimeType);
    }

    options.onProgress?.({ loadedBytes: totalBytes, totalBytes, percent: 100, segmented: ranges.length > 1 });
    return new Blob(results as BlobPart[], mimeType ? { type: mimeType } : undefined);
}

export async function downloadMediaBlobSegmented(
    url: string,
    options: SegmentedDownloadOptions = {},
): Promise<Blob> {
    throwIfAborted(options.signal);

    // Custom fetch implementations (e.g. unit tests) bypass shared URL deduplication so each test run is isolated.
    if (options.fetchImpl || /^(data:|blob:|qiguang:)/i.test(url)) {
        return await runSegmentedDownload(url, options);
    }

    let entry = inFlightDownloads.get(url);
    if (!entry) {
        const sharedController = new AbortController();
        const subscribers: InFlightEntry["subscribers"] = new Set();
        const promise = runSegmentedDownload(url, {
            ...options,
            signal: sharedController.signal,
            onProgress: (progress) => {
                entry!.lastProgress = progress;
                for (const sub of subscribers) {
                    if (!sub.aborted) sub.onProgress?.(progress);
                }
            },
        }).finally(() => {
            inFlightDownloads.delete(url);
        });
        entry = { promise, subscribers, sharedController };
        inFlightDownloads.set(url, entry);
    }

    const subscriber: {
        onProgress?: (progress: SegmentedDownloadProgress) => void;
        aborted: boolean;
        onAbort?: () => void;
    } = {
        onProgress: options.onProgress,
        aborted: false,
    };
    entry.subscribers.add(subscriber);
    if (entry.lastProgress && options.onProgress) {
        options.onProgress(entry.lastProgress);
    }

    return await new Promise<Blob>((resolve, reject) => {
        const cleanup = () => {
            subscriber.aborted = true;
            if (subscriber.onAbort) {
                options.signal?.removeEventListener("abort", subscriber.onAbort);
            }
            entry.subscribers.delete(subscriber);
        };

        const onCallerAbort = () => {
            cleanup();
            const anyActive = Array.from(entry.subscribers).some((item) => !item.aborted);
            if (!anyActive) {
                entry.sharedController.abort(options.signal?.reason);
            }
            reject(options.signal?.reason instanceof Error ? options.signal.reason : new DOMException("Aborted", "AbortError"));
        };
        subscriber.onAbort = onCallerAbort;

        if (options.signal?.aborted) {
            onCallerAbort();
            return;
        }
        options.signal?.addEventListener("abort", onCallerAbort, { once: true });

        entry.promise.then(
            (blob) => {
                if (subscriber.aborted) return;
                cleanup();
                resolve(blob);
            },
            (error) => {
                if (subscriber.aborted) return;
                cleanup();
                reject(error);
            },
        );
    });
}
