import { parseCanvasNodeHistoryKey } from "@/lib/canvas/canvas-node-history";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationHistoryOrigin, GenerationHistoryRecord } from "@/types/generation-history";

export type CanvasHistoryFilter = GenerationHistoryOrigin | "all";
export type CanvasHistoryProjectNode = Pick<CanvasNodeData, "id" | "type" | "metadata">;

export function canvasHistoryNodeIdForProject(record: GenerationHistoryRecord, projectId: string) {
    for (const value of record.canvasNodeIds || []) {
        const parsed = parseCanvasNodeHistoryKey(value);
        if (parsed?.projectId === projectId) return parsed.nodeId;
    }
    return undefined;
}

export function selectCanvasProjectLocalHistory(
    records: readonly GenerationHistoryRecord[],
    nodes: readonly CanvasHistoryProjectNode[],
    projectId: string,
) {
    const recordIds = new Set<string>();
    const storageKeys = new Set<string>();
    const fallbackUrls = new Set<string>();
    for (const node of nodes) {
        const metadata = node.metadata;
        if (!metadata) continue;
        if (metadata.generationHistoryRecordId) recordIds.add(metadata.generationHistoryRecordId);
        if (metadata.storageKey) storageKeys.add(metadata.storageKey);
        if (metadata.content) fallbackUrls.add(metadata.content);
        for (const image of metadata.images || []) {
            if (image.generationHistoryRecordId) recordIds.add(image.generationHistoryRecordId);
            if (image.storageKey) storageKeys.add(image.storageKey);
            if (image.content) fallbackUrls.add(image.content);
        }
        for (const text of metadata.texts || []) if (text.generationHistoryRecordId) recordIds.add(text.generationHistoryRecordId);
    }
    return records.filter(
        (record) =>
            Boolean(canvasHistoryNodeIdForProject(record, projectId)) ||
            recordIds.has(record.id) ||
            Boolean(record.storageKey && storageKeys.has(record.storageKey)) ||
            Boolean(record.fallbackUrl && fallbackUrls.has(record.fallbackUrl)),
    );
}

export function filterCanvasProjectHistory(records: readonly GenerationHistoryRecord[], filter: CanvasHistoryFilter) {
    return filter === "all" ? [...records] : records.filter((record) => record.origin === filter);
}
