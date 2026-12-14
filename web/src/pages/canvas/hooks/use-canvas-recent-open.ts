import { useEffect, useRef } from "react";
import { App } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { markCanvasProjectOpened } from "@/services/api/canvas-projects";
import { useUserStore } from "@/stores/use-user-store";

/** One visit after editor admission, including direct URLs. No document subscriptions or saves. */
export function useCanvasRecentOpen(ownerId: string | undefined, projectId: string | undefined, ready: boolean) {
    const recorded = useRef<string | undefined>(undefined);
    const queryClient = useQueryClient();
    const { message } = App.useApp();
    useEffect(() => {
        if (!ready || !ownerId || !projectId) return;
        const key = `${ownerId}:${projectId}`;
        const current = () => useUserStore.getState().sessionStatus === "authenticated" && useUserStore.getState().user?.id === ownerId;
        if (!current() || recorded.current === key) return;
        recorded.current = key;
        void markCanvasProjectOpened(projectId).then(() => {
            if (current()) void queryClient.invalidateQueries({ queryKey: ["canvas-library", ownerId] });
        }).catch(() => {
            if (current()) message.warning("最近打开顺序暂未同步，画布仍可正常使用");
        });
    }, [ownerId, projectId, ready, queryClient, message]);
}
