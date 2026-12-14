export type LocalDataInvalidation = {
    domain: "generation-history" | "assets" | "account-media-storage";
    userId?: string;
};

const listeners = new Set<(event: LocalDataInvalidation) => void>();
let channel: BroadcastChannel | undefined;
let initialized = false;

function deliver(event: LocalDataInvalidation) {
    for (const listener of listeners) {
        try { listener(event); } catch (error) { console.error("Local data refresh failed", error); }
    }
}

function ensureChannel() {
    if (initialized || typeof window === "undefined") return;
    initialized = true;
    if (typeof BroadcastChannel === "undefined") return;
    try {
        channel = new BroadcastChannel("infinite-canvas:local-data-changed:v1");
        channel.onmessage = ({ data }: MessageEvent<unknown>) => {
            if (!data || typeof data !== "object") return;
            const value = data as Partial<LocalDataInvalidation>;
            if (!["generation-history", "assets", "account-media-storage"].includes(value.domain || "")) return;
            if (value.userId !== undefined && typeof value.userId !== "string") return;
            if (value.domain === "account-media-storage" && !value.userId) return;
            const event = { domain: value.domain!, userId: value.userId };
            deliver(event);
        };
    } catch {
        // Notification is optional: owners reconcile on focus; writes use transactions.
        channel = undefined;
    }
}

export function subscribeLocalDataInvalidation(listener: (event: LocalDataInvalidation) => void) {
    listeners.add(listener);
    ensureChannel();
    return () => { listeners.delete(listener); };
}

export function publishLocalDataInvalidation(event: LocalDataInvalidation) {
    if (event.domain === "account-media-storage" && !event.userId) return;
    ensureChannel();
    const invalidation = { domain: event.domain, userId: event.userId };
    deliver(invalidation);
    // A transport failure must not turn an already committed write into a failure.
    try { channel?.postMessage(invalidation); } catch { /* Reconcile on next focus. */ }
}
