import { useEffect, useMemo, useRef } from "react";
import { selectNodeGenerationHistory } from "@/lib/canvas/canvas-node-history";
import { mergeCanvasCloudHistory, shouldRefreshCanvasNodeHistory } from "@/lib/canvas/canvas-cloud-continuity";
import { useGenerationHistoryStore } from "@/stores/use-generation-history-store";
import { canvasCloudHistoryCount, canvasCloudNodeHistoryKey, canvasContinuityKey, useCanvasContinuityStore } from "@/stores/use-canvas-continuity-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";

// Both history surfaces read the same stores, merge and pagination owner.
export function useCanvasNodeHistoryResults(projectId: string, node: CanvasNodeData, cloudProjectId?: string, refreshKey?: string) {
    const accountId = useUserStore((state) => (state.sessionStatus === "authenticated" ? state.user?.id : undefined));
    const records = useGenerationHistoryStore((state) => state.records);
    const localResults = useMemo(() => selectNodeGenerationHistory(node, records, projectId), [node, records, projectId]);
    const cloudHistoryKey = accountId && cloudProjectId ? canvasCloudNodeHistoryKey(accountId, cloudProjectId, node.id) : "";
    const cloudHistory = useCanvasContinuityStore((state) => (cloudHistoryKey ? state.nodeHistory[cloudHistoryKey] : undefined));
    const loadNodeHistory = useCanvasContinuityStore((state) => state.loadNodeHistory);
    const results = useMemo(() => (cloudProjectId ? mergeCanvasCloudHistory(localResults, cloudHistory?.records || [], projectId, node.id) : localResults), [cloudHistory?.records, cloudProjectId, localResults, node.id, projectId]);
    const continuityKey = accountId && cloudProjectId ? canvasContinuityKey(accountId, cloudProjectId) : "";
    const continuity = useCanvasContinuityStore((state) => (continuityKey ? state.continuity[continuityKey] : undefined));
    const cloudResultCount = cloudProjectId ? canvasCloudHistoryCount(continuity, node.id, node.type as GenerationHistoryRecord["kind"]) : 0;
    const historyRefreshKey = refreshKey || `${projectId}:${node.id}:${localResults.length}:${cloudResultCount ?? "unknown"}:${continuity?.generation || 0}:${continuity?.historyRepairPending || false}`;
    const historyRefreshKeyRef = useRef<string | undefined>(undefined);
    useEffect(() => {
        if (!accountId || !cloudProjectId) return;
        const state = useCanvasContinuityStore.getState().nodeHistory[canvasCloudNodeHistoryKey(accountId, cloudProjectId, node.id)];
        if (!shouldRefreshCanvasNodeHistory(state, historyRefreshKeyRef.current, historyRefreshKey)) return;
        historyRefreshKeyRef.current = historyRefreshKey;
        const controller = new AbortController();
        void loadNodeHistory(accountId, cloudProjectId, node.id, { refresh: state?.hasLoaded === true, refreshKey: historyRefreshKey, signal: controller.signal }).catch(() => undefined);
        return () => controller.abort();
    }, [accountId, cloudProjectId, historyRefreshKey, loadNodeHistory, node.id]);

    return { accountId, localResults, cloudHistory, loadNodeHistory, results, continuity, cloudResultCount };
}
