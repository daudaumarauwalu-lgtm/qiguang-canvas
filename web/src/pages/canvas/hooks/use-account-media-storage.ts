import { useEffect, useSyncExternalStore } from "react";

import {
    ACCOUNT_MEDIA_STORAGE_CHANGED_EVENT,
    readAccountMediaStorageSnapshot,
    refreshAccountMediaStorage,
    resetAccountMediaStorage,
    subscribeAccountMediaStorage,
} from "@/services/account-media-storage";
import { subscribeLocalDataInvalidation } from "@/lib/local-data-invalidation";
import { useUserStore } from "@/stores/use-user-store";

const MAX_TIMER_DELAY_MS = 2_147_483_647;

export function useAccountMediaStorage() {
    const userId = useUserStore((state) => state.sessionStatus === "authenticated" ? state.user?.id : undefined);
    const current = useSyncExternalStore(subscribeAccountMediaStorage, readAccountMediaStorageSnapshot, readAccountMediaStorageSnapshot);

    useEffect(() => {
        if (!userId) {
            resetAccountMediaStorage();
            return;
        }
        void refreshAccountMediaStorage(userId);
        const refresh = () => void refreshAccountMediaStorage(userId, { fresh: true });
        const refreshLegacyEvent = (event: Event) => {
            const eventUserId = (event as CustomEvent<{ userId?: string }>).detail?.userId;
            if (!eventUserId || eventUserId === userId) refresh();
        };
        const refreshWhenVisible = () => {
            if (document.visibilityState === "visible") refresh();
        };
        const unsubscribe = subscribeLocalDataInvalidation((event) => {
            if (event.domain === "account-media-storage" && event.userId === userId) refresh();
        });
        window.addEventListener(ACCOUNT_MEDIA_STORAGE_CHANGED_EVENT, refreshLegacyEvent);
        window.addEventListener("focus", refresh);
        window.addEventListener("online", refresh);
        document.addEventListener("visibilitychange", refreshWhenVisible);
        return () => {
            unsubscribe();
            window.removeEventListener(ACCOUNT_MEDIA_STORAGE_CHANGED_EVENT, refreshLegacyEvent);
            window.removeEventListener("focus", refresh);
            window.removeEventListener("online", refresh);
            document.removeEventListener("visibilitychange", refreshWhenVisible);
        };
    }, [userId]);

    const deadline = current.userId === userId && current.status === "ready" ? current.usage?.nextChangeAt : undefined;
    useEffect(() => {
        if (!userId || !deadline) return;
        const target = Date.parse(deadline);
        // A stale server timestamp must not start a refresh loop. Focus/visibility
        // already provide an independent recovery read when the page returns.
        if (!Number.isFinite(target) || target <= Date.now()) return;
        let cancelled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const schedule = () => {
            if (cancelled) return;
            const remaining = target - Date.now();
            if (remaining > 0) {
                timer = setTimeout(schedule, Math.min(remaining, MAX_TIMER_DELAY_MS));
                return;
            }
            const session = useUserStore.getState();
            const snapshot = readAccountMediaStorageSnapshot();
            if (session.sessionStatus === "authenticated" && session.user?.id === userId && snapshot.userId === userId && snapshot.status === "ready" && snapshot.usage?.nextChangeAt === deadline) {
                void refreshAccountMediaStorage(userId, { fresh: true });
            }
        };
        schedule();
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
        };
    }, [userId, deadline]);

    const visible = current.userId === userId ? current : { userId, status: userId ? "loading" as const : "idle" as const };
    return visible;
}
