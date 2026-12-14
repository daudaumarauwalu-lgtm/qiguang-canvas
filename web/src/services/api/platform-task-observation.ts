// Frontend observation is separate from server task ownership. Stopping one
// browser wait never means that the server task failed, was refunded, or was
// cancelled; a later action can query the same task identity again.
export const PLATFORM_TASK_READ_TIMEOUT_MS = 60_000;
export const PLATFORM_IMAGE_OBSERVATION_TIMEOUT_MS = 10 * 60 * 1000;
export const PLATFORM_VIDEO_OBSERVATION_TIMEOUT_MS = 30 * 60 * 1000;

export type PlatformTaskObservationOptions = {
    onProgress?: (value: import("./generation-progress").GenerationProgressObservation) => void;
    onQueryRecovery?: (recovering: boolean) => void;
    observationTimeoutMs?: number;
    now?: () => number;
};

export function isTransientPlatformTaskQueryError(error: unknown) {
    if (!error || typeof error !== "object") return false;
    const value = error as { name?: string; status?: number; code?: string; taskStatus?: string };
    if (value.name !== "PlatformHttpError" || (value.code && value.code !== "LIGHT_TASK_QUERY_FAILED" && value.code !== "PLATFORM_TASK_READ_TIMEOUT")) return false;
    if (value.taskStatus && ["completed", "succeeded", "success", "failed", "cancelled", "error"].includes(value.taskStatus.toLowerCase())) return false;
    return value.status === undefined || [408, 425, 500, 502, 503, 504].includes(value.status);
}

export function createPlatformTaskObservation(defaultTimeoutMs: number, options?: PlatformTaskObservationOptions) {
    const now = options?.now ?? Date.now;
    const configured = Number(options?.observationTimeoutMs);
    const timeoutMs = Number.isFinite(configured) && configured > 0 ? configured : defaultTimeoutMs;
    const deadlineAt = now() + timeoutMs;
    const remainingMs = () => Math.max(0, deadlineAt - now());
    return {
        remainingMs,
        throwIfExpired(taskId: string) {
            if (remainingMs() <= 0) throw platformTaskObservationPaused(taskId);
        },
    };
}

export function platformTaskObservationPaused(taskId: string) {
    return Object.assign(new Error("本轮查询已暂停，可继续查询原任务。"), {
        name: "PlatformTaskObservationPausedError",
        code: "PLATFORM_TASK_OBSERVATION_PAUSED",
        taskId,
    });
}

export function createPlatformRequestSignal(parent: AbortSignal | undefined, timeoutMs = PLATFORM_TASK_READ_TIMEOUT_MS) {
    const controller = new AbortController();
    const duration = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : PLATFORM_TASK_READ_TIMEOUT_MS;
    let timedOut = false;
    const abortFromParent = () => controller.abort(parent?.reason);
    if (parent?.aborted) abortFromParent();
    else parent?.addEventListener("abort", abortFromParent, { once: true });
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, duration);
    return {
        signal: controller.signal,
        didTimeout: () => timedOut,
        dispose() {
            clearTimeout(timer);
            parent?.removeEventListener("abort", abortFromParent);
        },
    };
}
