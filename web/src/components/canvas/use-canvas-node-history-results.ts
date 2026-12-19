import { useMemo } from "react";
import { selectNodeGenerationHistory } from "@/lib/canvas/canvas-node-history";
import { useGenerationHistoryStore } from "@/stores/use-generation-history-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";

// Local-only generation history lookup for both node history popover and media detail view.
export function useCanvasNodeHistoryResults(projectId: string, node: CanvasNodeData, _cloudProjectId?: string, _refreshKey?: string) {
    const records = useGenerationHistoryStore((state) => state.records);
    const localResults = useMemo(() => selectNodeGenerationHistory(node, records, projectId), [node, records, projectId]);

    return {
        accountId: undefined as string | undefined,
        localResults,
        cloudHistory: undefined as {
            status?: string;
            records: GenerationHistoryRecord[];
            nextCursor?: string;
            hasLoaded?: boolean;
            complete?: boolean;
            refreshKey?: string;
            historyRepairPending?: boolean;
            hasMore?: boolean;
            loading?: boolean;
            error?: string;
        } | undefined,
        loadNodeHistory: async (..._args: unknown[]) => undefined,
        results: localResults,
        continuity: undefined as { tasks: Array<{ id: string; status: string }>; historyRepairPending?: boolean; generation?: number } | undefined,
        cloudResultCount: 0,
    };
}
