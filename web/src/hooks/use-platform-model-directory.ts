import { useEffect, useState } from "react";

import { fetchPlatformModels, invalidatePlatformModelsCache, setPlatformModelsCacheScope } from "@/services/api/platform";
import { createRemoteModelDirectory, setActiveRemoteModelDirectoryAccount, type RemoteModelDirectorySnapshot } from "@/services/platform-model-directory";
import { useUserStore } from "@/stores/use-user-store";

const remoteDirectory = createRemoteModelDirectory({ readModels: fetchPlatformModels, invalidateModels: invalidatePlatformModelsCache });
const idle: RemoteModelDirectorySnapshot = { status: "idle", models: [], error: "" };

export function usePlatformModelDirectory(enabled: boolean) {
    const accountId = useUserStore((state) => state.user?.id || null);
    const [, setSnapshot] = useState<RemoteModelDirectorySnapshot>(() => (enabled ? remoteDirectory.getSnapshot() : idle));
    // Effects update the shared directory after commit. This synchronous owner fence
    // keeps the current render from exposing a prior account's cached catalog.
    setActiveRemoteModelDirectoryAccount(accountId);

    useEffect(() => {
        setPlatformModelsCacheScope(accountId);
        remoteDirectory.setAccount(accountId);
        if (!enabled) return;
        setSnapshot(remoteDirectory.getSnapshot());
        void remoteDirectory.load();
    }, [accountId, enabled]);

    useEffect(() => {
        if (!enabled) {
            setSnapshot(idle);
            return;
        }
        const publishSnapshot = () => {
            const next = remoteDirectory.getSnapshot();
            setSnapshot(next);
        };
        publishSnapshot();
        const unsubscribe = remoteDirectory.subscribe(publishSnapshot);
        void remoteDirectory.load();
        return () => {
            unsubscribe();
        };
    }, [enabled]);

    return { ...(enabled ? remoteDirectory.getSnapshotForAccount(accountId) : idle), retry: remoteDirectory.retry, refreshIfStale: remoteDirectory.refreshIfStale };
}
