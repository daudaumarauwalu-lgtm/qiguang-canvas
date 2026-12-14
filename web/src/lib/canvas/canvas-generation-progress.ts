import type { GenerationProgressObservation } from "@/services/api/generation-progress";
const values = new Map<string, GenerationProgressObservation>();
const listeners = new Map<string, Set<() => void>>();
export function getCanvasGenerationProgress(id: string) {
    return values.get(id);
}
export function subscribeCanvasGenerationProgress(id: string, listener: () => void) {
    const entries = listeners.get(id) || new Set();
    entries.add(listener);
    listeners.set(id, entries);
    return () => {
        entries.delete(listener);
        if (!entries.size) listeners.delete(id);
    };
}
export function publishCanvasGenerationProgress(id: string, value: GenerationProgressObservation) {
    const previous = values.get(id);
    // The local ready stage follows the server response on the same card. Preserve
    // its facts while history is saved, rather than restarting the generation timer.
    if (value.stage === "ready" && !value.taskId && previous) value = { ...previous, ...value };
    if (previous?.stage === value.stage && previous.progress === value.progress && previous.createdAt === value.createdAt
        && previous.stoppedAt === value.stoppedAt && previous.taskId === value.taskId && previous.taskStatus === value.taskStatus
        && previous.referenceCompleted === value.referenceCompleted && previous.referenceTotal === value.referenceTotal && previous.retryingReference === value.retryingReference) return;
    values.set(id, value);
    listeners.get(id)?.forEach((listener) => listener());
}
export function clearCanvasGenerationProgress(id: string) {
    if (values.delete(id)) listeners.get(id)?.forEach((listener) => listener());
}
