import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { boundedRequestSignal } from "@/services/api/bounded-request-signal";
import { listCanvasTrashProjects, purgeCanvasProject, restoreCanvasProject } from "@/services/api/canvas-projects";
import { useUserStore } from "@/stores/use-user-store";
import { publishLocalDataInvalidation } from "@/lib/local-data-invalidation";
import { runCleanupBatch } from "@/services/cleanup-batch";

export function useCanvasProjectTrash(open: boolean) {
    const userId = useUserStore((state) => state.user?.id);
    const authenticated = useUserStore((state) => state.sessionStatus === "authenticated");
    const enabled = Boolean(open && authenticated && userId);
    const queryClient = useQueryClient();
    const [restoringId, setRestoringId] = useState<string>();
    const [purgingId, setPurgingId] = useState<string>();
    const operation = useRef(false);
    const session = useRef(0);
    const visible = useRef(enabled);
    visible.current = enabled;
    const pending = useRef<{ userId?: string; ids: Set<string> }>({ ids: new Set() });
    const currentUserId = useRef(userId);
    currentUserId.current = userId;
    useEffect(() => {
        session.current++;
        return () => { session.current++; };
    }, [enabled, userId]);
    const query = useQuery({
        queryKey: ["canvas-trash", userId],
        queryFn: ({ signal }) => listCanvasTrashProjects(boundedRequestSignal(signal, 10_000)),
        enabled,
        staleTime: 0,
        // Only the visible trash panel follows accepted background work. This
        // does not subscribe to editor state or poll from the canvas itself.
        refetchInterval: (state) => enabled && state.state.data?.some((item) => item.purgeState === "cleanup_pending") ? 2_000 : false,
        refetchIntervalInBackground: false,
    });
    useEffect(() => {
        if (pending.current.userId !== userId) {
            pending.current = { userId, ids: new Set() };
            setRestoringId(undefined);
            setPurgingId(undefined);
        }
        if (!enabled || !query.data || !userId) return;
        const active = new Set(query.data.filter((item) => item.purgeState === "cleanup_pending").map((item) => item.id));
        if ([...pending.current.ids].some((id) => !active.has(id))) {
            publishLocalDataInvalidation({ domain: "account-media-storage", userId });
        }
        pending.current = { userId, ids: active };
    }, [enabled, userId, query.data]);
    const refreshLibrary = () => queryClient.invalidateQueries({ queryKey: ["canvas-library", userId] });
    const restore = async (id: string) => {
        const version = session.current;
        const current = () => visible.current && session.current === version && currentUserId.current === userId
            && useUserStore.getState().user?.id === userId && useUserStore.getState().sessionStatus === "authenticated";
        if (operation.current || !current()) return;
        operation.current = true;
        setRestoringId(id);
        try {
            await restoreCanvasProject(id);
            if (current()) await Promise.all([query.refetch(), refreshLibrary()]);
        } finally {
            operation.current = false;
            if (current()) setRestoringId(undefined);
        }
    };
    const purgeMany = async (ids: string[]) => {
        const operationUserId = userId;
        const version = session.current;
        const current = () => Boolean(visible.current && session.current === version && operationUserId && currentUserId.current === operationUserId
            && useUserStore.getState().user?.id === operationUserId && useUserStore.getState().sessionStatus === "authenticated");
        if (operation.current || !current()) return [];
        operation.current = true;
        setPurgingId(ids[0]);
        try {
            const results = await runCleanupBatch(ids, { current, remove: async id => {
                setPurgingId(id);
                await purgeCanvasProject(id);
                if (!current()) return;
                // Remember acceptance before refetch, including fast completion.
                if (pending.current.userId !== operationUserId) pending.current = { userId: operationUserId, ids: new Set() };
                pending.current.ids.add(id);
            } });
            if (current()) await Promise.all([query.refetch(), refreshLibrary()]);
            return results;
        } finally {
            operation.current = false;
            if (current()) setPurgingId(undefined);
        }
    };
    const purge = async (id: string) => {
        const result = (await purgeMany([id]))[0];
        if (!result || result.status !== "completed") throw new Error(result?.reason || "账号或操作状态已变化，请刷新后重试");
    };
    return {
        projects: enabled ? query.data || [] : [],
        loading: enabled && query.isPending && query.fetchStatus !== "paused",
        error: enabled && query.isError ? "暂时无法读取回收站，请稍后重试。" : undefined,
        restoringId,
        purgingId,
        refresh: () => query.refetch(),
        restore,
        purge,
        purgeMany,
    };
}
