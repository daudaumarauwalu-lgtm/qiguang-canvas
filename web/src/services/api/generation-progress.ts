/** Optional UI observations from the existing request loop; not task ownership. */
export type GenerationProgressObservation = { stage: "preparing" | "confirming" | "submitting" | "platform-processing" | "accepted" | "processing" | "delivering" | "ready"; progress?: number; taskId?: string; taskStatus?: string; createdAt?: string; stoppedAt?: string; referenceCompleted?: number; referenceTotal?: number; retryingReference?: number };
export function platformGenerationProgress(payload: { id?: string; status?: string; delivery?: "saving" | "review" | "ready"; progress?: number; createdAt?: string; stoppedAt?: string; data?: Array<{ url?: string; b64_json?: string }> }): GenerationProgressObservation {
    const status = payload.status?.toLowerCase();
    const ready = payload.data?.some((item) => Boolean(item.url || item.b64_json));
    const measured = typeof payload.progress === "number" && Number.isFinite(payload.progress) && payload.progress >= 0 && payload.progress <= 100;
    return {
        stage: payload.delivery === "saving" || payload.delivery === "review" || status === "completed" && ready ? "delivering" : status === "queued" || status === "pending" ? "accepted" : status === "processing" && !measured ? "platform-processing" : "processing",
        ...(!ready && !payload.delivery && measured ? { progress: payload.progress } : {}),
        ...(payload.createdAt ? { createdAt: payload.createdAt } : {}),
        ...(payload.stoppedAt ? { stoppedAt: payload.stoppedAt } : {}),
        ...(payload.id ? { taskId: payload.id } : {}),
        ...(status ? { taskStatus: status } : {}),
    };
}
