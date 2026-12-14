import type { CanvasGenerationCard } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";

type HistoryIdentity = Pick<GenerationHistoryRecord, "id" | "resultIdentity" | "migrationIdentity">;

export function canSelectHistoryCard(card: Pick<CanvasGenerationCard, "status">) {
    return card.status === "error";
}

export function canSelectHistoryResult(record: Pick<GenerationHistoryRecord, "id" | "kind" | "text"> & { nodeTextStatus?: string }) {
    return record.kind !== "text" || (Boolean(record.text) && (!record.nodeTextStatus || record.nodeTextStatus === "success") && !record.id.startsWith("canvas-text-slot:"));
}

export function historyResultKey(record: HistoryIdentity) {
    return record.resultIdentity ? `result:${record.resultIdentity}` : record.migrationIdentity ? `migration:${record.migrationIdentity}` : `record:${record.id}`;
}

export function sameHistoryResult(left: HistoryIdentity, right: HistoryIdentity) {
    return Boolean(left.resultIdentity && left.resultIdentity === right.resultIdentity)
        || Boolean(left.migrationIdentity && left.migrationIdentity === right.migrationIdentity)
        || left.id === right.id;
}
