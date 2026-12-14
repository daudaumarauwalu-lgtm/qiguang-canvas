export type ZipFile = { name: string; data: BlobPart };
export type ZipOperation = { kind: "create"; files: ZipFile[] } | { kind: "read"; file: Blob };

// One short-lived worker owns the buffers of a single archive. The canvas thread
// does not perform compression, CRC calculation, or the final large byte copy.
function runZipOperation<T>(operation: ZipOperation, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(signal.reason); return; }
        const worker = new Worker(new URL("./zip-worker.ts", import.meta.url), { type: "module" });
        const abort = () => { finish(); reject(signal?.reason); };
        const finish = () => { signal?.removeEventListener("abort", abort); worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null; worker.terminate(); };
        signal?.addEventListener("abort", abort, { once: true });
        worker.onmessage = (event: MessageEvent<{ ok: boolean; result?: T; error?: string }>) => {
            finish();
            if (event.data.ok) resolve(event.data.result as T);
            else reject(new Error(event.data.error || "备份文件处理失败"));
        };
        worker.onerror = worker.onmessageerror = () => { finish(); reject(new Error("备份文件处理失败，请检查文件后重试")); };
        try { worker.postMessage(operation); }
        catch (error) { finish(); reject(error); }
    });
}

export function createZip(files: ZipFile[], signal?: AbortSignal) {
    return runZipOperation<Blob>({ kind: "create", files }, signal);
}

export function readZip(file: Blob) {
    return runZipOperation<Map<string, Blob>>({ kind: "read", file });
}
