/** Optional UI observations from the existing request loop; not task ownership. */
export type GenerationProgressObservation = {
    stage: "preparing" | "confirming" | "submitting" | "platform-processing" | "accepted" | "processing" | "delivering" | "ready";
    progress?: number;
    taskId?: string;
    taskStatus?: string;
    createdAt?: string;
    stoppedAt?: string;
    referenceCompleted?: number;
    referenceTotal?: number;
    retryingReference?: number;
};
