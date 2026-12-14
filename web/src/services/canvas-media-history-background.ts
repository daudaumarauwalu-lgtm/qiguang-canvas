import { canvasMediaResultIdentity, canvasNodeHistoryMediaOutputs, isCanvasMediaKind, reconcileCanvasImagePrimary, sameCanvasMediaOutput, type CanvasMediaKind } from "@/lib/canvas/canvas-generation-history-association";
import { recordDurableOutput, type DurableGenerationOutput } from "@/services/generation-history-producers";
import { nanoid } from "nanoid";
import { canvasNodeHistoryKey } from "@/lib/canvas/canvas-node-history";
import { adoptExistingCanvasOutput, getLoadedGenerationRecords } from "@/services/generation-history";
import { runCanvasHistoryDelivery, type CanvasHistorySyncRunOptions, type CanvasHistorySyncResult } from "@/services/canvas-history-sync-runner";
import { canvasHistoryFailureCode } from "@/services/canvas-history-recovery-budget";
import { getCanvasProjectMediaMetadata } from "@/services/api/canvas-project-media";
import { canvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import type { CanvasGenerationHistoryCloudSyncInput } from "@/services/canvas-generation-history-cloud-sync";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";

/** Derived work only: originals stay in the existing document. The existing
 * history delivery budget owns retries/reload recovery; this never submits AI. */
export function recordCanvasMediaOutput(output: DurableGenerationOutput): { id: string } {
    const id = output.id || nanoid();
    void recordDurableOutput({ ...output, id });
    return { id };
}

export async function preserveCanvasMediaHistory(input: CanvasGenerationHistoryCloudSyncInput, options: CanvasHistorySyncRunOptions = {}): Promise<CanvasHistorySyncResult> {
    const result: CanvasHistorySyncResult = { status: "synced", attempted: 0, registered: 0, skippedLight: 0, retryable: false, failed: [] };
    for (const source of input.nodes) {
        if (!isCanvasMediaKind(source.type)) continue;
        const kind = source.type;
        const node = reconcileCanvasImagePrimary(source);
        const seen = new Set<string>();
        for (const output of canvasNodeHistoryMediaOutputs(node)) {
            if (output !== node.metadata && output.status !== "success") continue;
            const identity = output.storageKey || output.content;
            if (!identity || seen.has(identity) || input.signal?.aborted || input.isIdentityCurrent?.() === false) continue;
            seen.add(identity);
            const nodeKey = canvasNodeHistoryKey(input.localProjectId, node.id);
            const known = matchingRecord(kind, output, getLoadedGenerationRecords());
            if (known?.canvasNodeIds?.includes(nodeKey)) continue;
            const key = JSON.stringify([input.accountId, input.localProjectId, "media-history-adoption", kind, node.id, identity]);
            try {
                const retryAt = await runCanvasHistoryDelivery(key, input.signal, async signal => {
                    signal.throwIfAborted();
                    let storageKey = output.storageKey;
                    const taskResult = canvasMediaResultIdentity(kind, output);
                    if (!storageKey && taskResult) {
                        const [, taskId, ordinal] = taskResult.split(":");
                        const media = await getCanvasProjectMediaMetadata(input.cloudProjectId, `task:${taskId}:${ordinal}`, { signal });
                        if (media.mediaKind !== kind) throw Object.assign(new Error("素材结果类型不一致"), { code: "HISTORY_OUTPUT_INVALID" });
                        storageKey = canvasCloudMediaStorageKey(kind, input.cloudProjectId, media.fileReference || `task:${taskId}:${ordinal}`);
                    }
                    if (input.isIdentityCurrent?.() === false) return;
                    // A restored upload has no task receipt. Its retained document
                    // entry is already durable and supplies the same ID on every retry.
                    const entry = { id: taskResult || output.generationHistoryRecordId || ("id" in output ? output.id : undefined), status: "success" as const, kind,
                        origin: node.metadata?.model ? "ai" as const : "upload" as const, source: `canvas-${kind}`,
                        ...(taskResult ? { resultIdentity: kind === "video" ? `canvas-video-task:platform:${taskResult.split(":")[1]}` : `canvas-${kind}-task:${taskResult.slice(6)}` } : {}),
                        canvasNodeId: nodeKey, title: node.title, storageKey, fallbackUrl: output.content,
                        prompt: "prompt" in output ? output.prompt : node.metadata?.generationPrompt ?? node.metadata?.prompt,
                        model: "model" in output ? output.model : node.metadata?.model,
                        durationMs: "durationMs" in output ? output.durationMs : undefined,
                        width: output.naturalWidth, height: output.naturalHeight, bytes: output.bytes, mimeType: output.mimeType };
                    try { await adoptExistingCanvasOutput(entry); }
                    catch (error) {
                        const code = (error as { code?: string })?.code;
                        if (code !== "HISTORY_IDENTITY_CONFLICT" || !entry.id) {
                            if (code === "HISTORY_OUTPUT_INVALID") throw error;
                            throw Object.assign(new Error("素材已保留，历史索引稍后重试", { cause: error }), { code: "HISTORY_LOCAL_WRITE_FAILED" });
                        }
                        // Preserve the actual bytes separately; never overwrite an old receipt.
                        await adoptExistingCanvasOutput({ ...entry, id: undefined });
                    }
                }, { ...options, isIdentityCurrent: input.isIdentityCurrent });
                result.attempted++;
                if (retryAt !== undefined) {
                    result.nextRetryAt = Math.min(result.nextRetryAt ?? Infinity, retryAt);
                    result.failed.push({ recordId: output.generationHistoryRecordId || node.id, code: "HISTORY_LOCAL_WRITE_FAILED", stage: "registration" });
                }
            } catch (error) {
                result.failed.push({ recordId: output.generationHistoryRecordId || node.id, code: canvasHistoryFailureCode(error), stage: "registration" });
            }
        }
    }
    result.status = result.failed.length ? "partial" : "synced";
    result.retryable = result.nextRetryAt !== undefined;
    return result;
}

function matchingRecord(kind: CanvasMediaKind, output: { storageKey?: string; content?: string; generationHistoryRecordId?: string }, records: readonly GenerationHistoryRecord[]) {
    return records.find(record => record.kind === kind && sameCanvasMediaOutput(kind, output, {
        storageKey: record.storageKey, content: record.fallbackUrl, generationHistoryRecordId: record.id,
    }));
}

/** Apply confirmed history facts to current/undo documents, never an old node
 * snapshot. Unregistered outputs and active task slots stay in the document. */
export function compactConfirmedCanvasMediaHistory(node: CanvasNodeData, records: readonly GenerationHistoryRecord[]): CanvasNodeData {
    if (!isCanvasMediaKind(node.type) || !node.metadata) return node;
    const reconciled = reconcileCanvasImagePrimary(node);
    const metadata = reconciled.metadata!;
    const record = matchingRecord(node.type, metadata, records);
    const retainedMedia = metadata.retainedMedia?.filter(output => !matchingRecord(node.type as CanvasMediaKind, output, records));
    const images = metadata.images?.filter(image => image.status !== "success"
        || Boolean(metadata.imageTaskId && image.generationTaskId === metadata.imageTaskId)
        || !matchingRecord(node.type as CanvasMediaKind, image, records));
    const recordId = record?.id || metadata.generationHistoryRecordId;
    if (reconciled === node && images?.length === metadata.images?.length && retainedMedia?.length === metadata.retainedMedia?.length && recordId === metadata.generationHistoryRecordId) return node;
    return { ...reconciled, metadata: { ...metadata, generationHistoryRecordId: recordId, retainedMedia: retainedMedia?.length ? retainedMedia : undefined, images: images?.length ? images : undefined,
        primaryImageId: images?.some(image => image.id === metadata.primaryImageId) ? metadata.primaryImageId : undefined } };
}
