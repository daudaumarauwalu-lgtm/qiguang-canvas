import { getAccountMediaStorageUsage } from "@/services/api/account-media-storage";
import type { PlatformHttpError } from "@/services/api/platform-http-error";
import type { AccountMediaStorageUsage } from "@/types/account-media-storage";

export const ACCOUNT_MEDIA_STORAGE_CHANGED_EVENT = "account-media-storage-changed";

export type AccountMediaStorageSnapshot = {
    userId?: string;
    status: "idle" | "loading" | "ready" | "unavailable";
    usage?: AccountMediaStorageUsage;
};

let snapshot: AccountMediaStorageSnapshot = { status: "idle" };
let request: Promise<void> | null = null;
let generation = 0;
let dirty = false;
const listeners = new Set<() => void>();

export class AccountMediaStorageRecheckOfflineError extends Error {
    code = "ACCOUNT_MEDIA_STORAGE_RECHECK_OFFLINE" as const;

    constructor() {
        super("当前网络不可用，无法确认云空间状态");
        this.name = "AccountMediaStorageRecheckOfflineError";
    }
}

export function readAccountMediaStorageSnapshot() {
    return snapshot;
}

export function subscribeAccountMediaStorage(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function resetAccountMediaStorage(userId?: string) {
    generation += 1;
    request = null;
    dirty = false;
    setSnapshot(userId ? { userId, status: "idle" } : { status: "idle" });
}

export function refreshAccountMediaStorage(userId: string, options: { fresh?: boolean } = {}) {
    if (!userId) return;
    if (snapshot.userId !== userId) resetAccountMediaStorage(userId);
    if (request) {
        // A response already in flight might describe the state before an upload or cleanup.
        // Finish it, then make exactly one follow-up read before callers can rely on it again.
        if (options.fresh) dirty = true;
        return request;
    }
    if (!options.fresh && !dirty && snapshot.status === "ready") return;

    const activeGeneration = generation;
    const pending = refreshUntilCurrent(userId, activeGeneration);
    request = pending;
    void pending.finally(() => {
        if (request === pending) request = null;
    });
    return pending;
}

export async function recheckAccountMediaRequest(userId: string) {
    const shouldConfirm = snapshot.userId === userId && (dirty || Boolean(snapshot.usage?.full));
    if (!shouldConfirm) return false;
    if (typeof navigator !== "undefined" && navigator.onLine === false) throw new AccountMediaStorageRecheckOfflineError();
    // An ongoing fresh read already is the needed confirmation. If it was dirtied, its work loop includes the follow-up read.
    await (request || refreshAccountMediaStorage(userId, { fresh: true }));
    return snapshot.userId === userId && snapshot.status === "ready" && Boolean(snapshot.usage?.full);
}

export function applyAccountMediaStorageQuotaError(userId: string, error: unknown) {
    if (!isAccountMediaStorageQuotaError(error) || error.usedBytes === undefined || error.limitBytes === undefined) return false;
    if (snapshot.userId !== userId) return false;
    generation += 1;
    request = null;
    dirty = false;
    const remainingBytes = Math.max(0, error.limitBytes - error.usedBytes);
    setSnapshot({ userId, status: "ready", usage: { usedBytes: error.usedBytes, limitBytes: error.limitBytes, remainingBytes, full: remainingBytes === 0 } });
    return true;
}

export function isAccountMediaStorageQuotaError(error: unknown): error is PlatformHttpError & { code: "ACCOUNT_MEDIA_STORAGE_QUOTA_EXCEEDED"; usedBytes?: number; limitBytes?: number } {
    return Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "ACCOUNT_MEDIA_STORAGE_QUOTA_EXCEEDED");
}

export function announceAccountMediaStorageChanged() {
    // Compatibility for existing local writers. Account-space cleanup publishes its scoped cross-tab invalidation directly.
    if (typeof window !== "undefined") window.dispatchEvent(new Event(ACCOUNT_MEDIA_STORAGE_CHANGED_EVENT));
}

export function formatAccountMediaStorageBytes(bytes: number) {
    if (bytes >= 1024 ** 3) return `${Number((bytes / 1024 ** 3).toFixed(1))} GB`;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function setSnapshot(next: AccountMediaStorageSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
}

async function refreshUntilCurrent(userId: string, activeGeneration: number) {
    do {
        dirty = false;
        if (activeGeneration !== generation || snapshot.userId !== userId) return;
        setSnapshot({ userId, status: "loading", usage: snapshot.usage });
        try {
            const usage = await getAccountMediaStorageUsage();
            if (activeGeneration !== generation || snapshot.userId !== userId) return;
            // Never publish a response known to be stale while a newer read is still required.
            if (dirty) continue;
            setSnapshot({ userId, status: "ready", usage });
        } catch {
            if (activeGeneration !== generation || snapshot.userId !== userId) return;
            if (dirty) continue;
            setSnapshot({ userId, status: "unavailable" });
        }
    } while (dirty);
}
