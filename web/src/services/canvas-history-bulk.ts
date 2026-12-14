import { historyResultKey } from "@/lib/canvas/canvas-history-bulk-selection";
import type { CloudCanvasGenerationRecord } from "@/lib/canvas/canvas-cloud-continuity";
import { canvasHistoryNodeIdForProject } from "@/lib/canvas/canvas-project-generation-history";
import { getCanvasGenerationResults, deleteCanvasGenerationResults } from "@/services/api/canvas-generation-results";
import { removeGenerationRecords } from "@/services/generation-history";
import type { GenerationHistoryRecord } from "@/types/generation-history";

export async function readAllCanvasNodeHistory(projectId: string, nodeId: string, signal?: AbortSignal) {
    return readAllCanvasHistoryPages(projectId, nodeId, signal);
}

export async function readAllCanvasProjectHistory(projectId: string, signal?: AbortSignal) {
    return readAllCanvasHistoryPages(projectId, undefined, signal);
}

async function readAllCanvasHistoryPages(projectId: string, nodeId?: string, signal?: AbortSignal) {
    const records: CloudCanvasGenerationRecord[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    do {
        if (signal?.aborted) throw new DOMException("读取已取消", "AbortError");
        const page = await getCanvasGenerationResults(projectId, { ...(nodeId ? { nodeId } : {}), limit: 50, cursor, signal });
        records.push(...page.records);
        cursor = page.nextCursor;
        if (cursor) {
            if (seenCursors.has(cursor)) throw new Error("历史列表分页异常，请重试");
            seenCursors.add(cursor);
        }
    } while (cursor);
    return records;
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
            cloudProjectId: nodeId ? input.cloudProjectId : undefined,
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
    const aliases = (record: GenerationHistoryRecord) => [`id:${record.id}`, ...(record.resultIdentity ? [`result:${record.resultIdentity}`] : []), ...(record.migrationIdentity ? [`migration:${record.migrationIdentity}`] : [])];
    const localIndex = new Map<string, Set<string>>();
    for (const record of input.localRecords) for (const alias of aliases(record)) {
        const ids = localIndex.get(alias) ?? new Set<string>();
        ids.add(record.id);
        localIndex.set(alias, ids);
    }
    let done = 0;
    for (let offset = 0; offset < selected.length; offset += 50) {
        if (input.signal?.aborted) break;
        const batch = selected.slice(offset, offset + 50);
        let accepted: GenerationHistoryRecord[] = [];
        let stop = false;
        try {
            const outcomes = input.cloudProjectId ? await deleteCanvasGenerationResults(input.cloudProjectId, input.nodeId,
                batch.map(({ id, resultIdentity, migrationIdentity }) => ({ id, resultIdentity, migrationIdentity })), input.signal) : batch.map(record => ({ id: record.id, status: "absent" }));
            const confirmed = new Set(outcomes.filter(item => item.status === "deleted" || item.status === "absent").map(item => item.id));
            accepted = batch.filter(record => confirmed.has(record.id));
            const localIds = new Set(accepted.flatMap(record => aliases(record).flatMap(alias => [...(localIndex.get(alias) ?? [])])));
            // Flush confirmed work per batch, including before cancellation of subsequent batches.
            if (localIds.size) await removeGenerationRecords([...localIds]);
        } catch {
            // Unknown remote outcome or local persistence failure remains selected for an idempotent retry.
            accepted = [];
            stop = true;
        }
        const acceptedKeys = new Set(accepted.map(historyResultKey));
        for (const record of batch) {
            const key = historyResultKey(record);
            if (acceptedKeys.has(key)) deletedKeys.add(key);
            else failedKeys.add(key);
        }
        input.onProgress?.(done += batch.length, selected.length);
        if (stop) {
            for (const record of selected.slice(offset + 50)) {
                failedKeys.add(historyResultKey(record));
            }
            break;
        }
    }
    return { deletedKeys, failedKeys };
}
