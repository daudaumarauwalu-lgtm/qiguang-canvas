import { historyResultKey } from "@/lib/canvas/canvas-history-bulk-selection";
import type { CloudCanvasGenerationRecord } from "@/lib/canvas/canvas-cloud-continuity";
import { canvasHistoryNodeIdForProject } from "@/lib/canvas/canvas-project-generation-history";
import { removeGenerationRecords } from "@/services/generation-history";
import type { GenerationHistoryRecord } from "@/types/generation-history";

export async function readAllCanvasNodeHistory(_projectId: string, _nodeId: string, signal?: AbortSignal): Promise<CloudCanvasGenerationRecord[]> {
    signal?.throwIfAborted();
    return [];
}

export async function readAllCanvasProjectHistory(_projectId: string, signal?: AbortSignal): Promise<CloudCanvasGenerationRecord[]> {
    signal?.throwIfAborted();
    return [];
}

export async function deleteSelectedCanvasProjectHistoryResults(input: {
    cloudProjectId?: string;
    localProjectId: string;
    selected: readonly GenerationHistoryRecord[];
    localRecords: readonly GenerationHistoryRecord[];
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
}) {
    const groups = new Map<string, GenerationHistoryRecord[]>();
    for (const record of input.selected) {
        const nodeId = canvasHistoryNodeIdForProject(record, input.localProjectId) || "";
        groups.set(nodeId, [...(groups.get(nodeId) || []), record]);
    }
    const deletedKeys = new Set<string>();
    const failedKeys = new Set<string>();
    let done = 0;
    for (const [nodeId, selected] of groups) {
        if (input.signal?.aborted) {
            selected.forEach((record) => failedKeys.add(historyResultKey(record)));
            continue;
        }
        const result = await deleteSelectedCanvasHistoryResults({
            nodeId,
            selected,
            localRecords: input.localRecords,
            signal: input.signal,
            onProgress: (groupDone) => input.onProgress?.(done + groupDone, input.selected.length),
        });
        result.deletedKeys.forEach((key) => deletedKeys.add(key));
        result.failedKeys.forEach((key) => failedKeys.add(key));
        done += selected.length;
    }
    return { deletedKeys, failedKeys };
}

export async function deleteSelectedCanvasHistoryResults(input: {
    cloudProjectId?: string;
    nodeId: string;
    selected: readonly GenerationHistoryRecord[];
    localRecords: readonly GenerationHistoryRecord[];
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
}) {
    const deletedKeys = new Set<string>();
    const failedKeys = new Set<string>();
    const selected = [...new Map(input.selected.map((record) => [historyResultKey(record), record])).values()];
    const aliases = (record: GenerationHistoryRecord) => [
        `id:${record.id}`,
        ...(record.resultIdentity ? [`result:${record.resultIdentity}`] : []),
        ...(record.migrationIdentity ? [`migration:${record.migrationIdentity}`] : []),
    ];
    const localIndex = new Map<string, Set<string>>();
    for (const record of input.localRecords) {
        for (const alias of aliases(record)) {
            const ids = localIndex.get(alias) ?? new Set<string>();
            ids.add(record.id);
            localIndex.set(alias, ids);
        }
    }
    let done = 0;
    for (let offset = 0; offset < selected.length; offset += 50) {
        if (input.signal?.aborted) break;
        const batch = selected.slice(offset, offset + 50);
        let accepted: GenerationHistoryRecord[] = [];
        let stop = false;
        try {
            const localIds = new Set(batch.flatMap((record) => aliases(record).flatMap((alias) => [...(localIndex.get(alias) ?? [])])));
            if (localIds.size) await removeGenerationRecords([...localIds]);
            accepted = batch;
        } catch {
            accepted = [];
            stop = true;
        }
        const acceptedKeys = new Set(accepted.map(historyResultKey));
        for (const record of batch) {
            const key = historyResultKey(record);
            if (acceptedKeys.has(key)) deletedKeys.add(key);
            else failedKeys.add(key);
        }
        input.onProgress?.((done += batch.length), selected.length);
        if (stop) {
            for (const record of selected.slice(offset + 50)) failedKeys.add(historyResultKey(record));
            break;
        }
    }
    return { deletedKeys, failedKeys };
}
