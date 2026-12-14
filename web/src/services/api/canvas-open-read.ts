import { boundedRequestSignal } from "./bounded-request-signal";

export type CanvasOpenReadOptions = { retryRead?: boolean; onReadRetry?: (error: unknown) => void };

// Opening only: reuse the restore reader's 1s/3s backoff, but keep ALL attempts
// within the existing 30s read deadline. Never retry decoding, local I/O or writes.
export async function fetchCanvasOpenRead(url: string, signal?: AbortSignal, onRetry?: (error: unknown) => void, onAttempt?: () => void) {
    const deadline = boundedRequestSignal(signal, 30_000);
    for (let attempt = 0; ; attempt++) {
        deadline.throwIfAborted();
        let response: Response | undefined;
        let failure: unknown;
        onAttempt?.();
        try {
            response = await fetch(url, { method: "GET", credentials: "include", cache: "no-store", signal: deadline });
        } catch (error) {
            deadline.throwIfAborted();
            // Only a fetch rejection is a transport failure. Programming errors
            // from the decoder/local store never pass through this catch.
            if (!(error instanceof TypeError)) throw error;
            failure = error;
        }
        const delay = [1_000, 3_000][attempt];
        const retryable = !response || [408, 425, 500, 502, 503, 504].includes(response.status);
        if (delay === undefined || !retryable) {
            if (response) return response;
            throw failure;
        }
        if (response) {
            failure = { status: response.status };
            await response.body?.cancel();
        }
        onRetry?.(failure);
        await waitForOpenRead(delay, deadline);
    }
}

function waitForOpenRead(delay: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, delay);
        signal.addEventListener("abort", abort, { once: true });
    });
}
