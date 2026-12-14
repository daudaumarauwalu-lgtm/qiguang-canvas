import { create } from "zustand";

import { buildCanvasNodeHistorySummaryIndex, type CanvasNodeHistorySummaryIndex } from "@/lib/canvas/canvas-node-history";
import { cleanupGenerationRetention, deleteGenerationRecord, hydrateGenerationHistory, recordSuccessfulOutput, refreshGenerationHistory, subscribeGenerationHistory, syncCanvasReferenceState } from "@/services/generation-history";
import type { GenerationDeletionRuntime, GenerationHistoryInput, GenerationHistoryRecord, GenerationRetentionRuntime } from "@/types/generation-history";

type GenerationHistoryStore = {
    hydrated: boolean;
    records: GenerationHistoryRecord[];
    historySummaryIndex: CanvasNodeHistorySummaryIndex;
    hydrate: () => Promise<void>;
    refresh: () => Promise<void>;
    recordSuccessfulOutput: (input: GenerationHistoryInput) => Promise<GenerationHistoryRecord>;
    deleteGenerationRecord: (id: string, runtime: GenerationDeletionRuntime) => Promise<boolean>;
    syncCanvasReferenceState: (projects: unknown[], liveNodes: unknown[], now?: number) => Promise<void>;
    cleanupGenerationRetention: (runtime: GenerationRetentionRuntime) => Promise<void>;
};

export const useGenerationHistoryStore = create<GenerationHistoryStore>((set) => ({
    hydrated: false,
    records: [],
    historySummaryIndex: buildCanvasNodeHistorySummaryIndex([]),
    hydrate: async () => {
        const records = await hydrateGenerationHistory();
        set(historyReadState(records, true));
    },
    refresh: async () => set(historyReadState(await refreshGenerationHistory())),
    recordSuccessfulOutput,
    deleteGenerationRecord,
    syncCanvasReferenceState: async (projects, liveNodes, now) => {
        await syncCanvasReferenceState(projects, liveNodes, now);
    },
    cleanupGenerationRetention: async (runtime) => {
        await cleanupGenerationRetention(runtime);
    },
}));

subscribeGenerationHistory((records) => useGenerationHistoryStore.setState(historyReadState(records, true)));

function historyReadState(records: GenerationHistoryRecord[], hydrated?: boolean) {
    return { records, historySummaryIndex: buildCanvasNodeHistorySummaryIndex(records), ...(hydrated === undefined ? {} : { hydrated }) };
}
