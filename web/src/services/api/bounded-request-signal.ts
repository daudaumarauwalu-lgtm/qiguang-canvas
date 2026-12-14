export function boundedRequestSignal(signal: AbortSignal | undefined, timeoutMs: number) {
    const nativeTimeout = typeof AbortSignal.timeout === "function";
    const timeoutController = nativeTimeout ? undefined : new AbortController();
    const timer = timeoutController ? setTimeout(() => timeoutController.abort(new DOMException("请求超时", "TimeoutError")), timeoutMs) : undefined;
    const timeout = nativeTimeout ? AbortSignal.timeout(timeoutMs) : timeoutController!.signal;
    if (!signal) return timeout;
    if (nativeTimeout && typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);

    const controller = new AbortController();
    const abortFromCaller = () => abort(signal);
    const abortFromTimeout = () => abort(timeout);
    const abort = (source: AbortSignal) => {
        signal.removeEventListener("abort", abortFromCaller);
        timeout.removeEventListener("abort", abortFromTimeout);
        if (timer !== undefined) clearTimeout(timer);
        controller.abort(source.reason);
    };
    if (signal.aborted) abort(signal);
    else if (timeout.aborted) abort(timeout);
    else {
        signal.addEventListener("abort", abortFromCaller, { once: true });
        timeout.addEventListener("abort", abortFromTimeout, { once: true });
    }
    return controller.signal;
}
