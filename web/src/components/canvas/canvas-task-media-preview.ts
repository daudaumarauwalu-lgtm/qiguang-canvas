import type { CanvasNodeData } from "@/types/canvas";
import { selectedCanvasGenerationCardView } from "@/lib/canvas/canvas-generation-cards";

export type CanvasTransientTaskMedia = { scope: string; taskId: string; runId: string; url: string };
export type CanvasOpenedTaskMedia = CanvasTransientTaskMedia & { nodeId: string };

// Source addresses and transient revisions may change while one result stays
// on screen. Use the same durable identity for all three media kinds.
export function canvasMediaResultIdentity(taskId?: string, ordinal = 0, historyId?: string) {
    return taskId && Number.isSafeInteger(ordinal) && ordinal >= 0 ? `light:${taskId}:${ordinal}` : historyId;
}

export function canvasMediaResultTaskId(identity: string | undefined) {
    return /^light:(.+):\d+$/.exec(identity || "")?.[1];
}

// Readiness belongs to the displayed result, not the lifetime of its task card.
// All three media kinds use this guard; old pixels never acknowledge a new run.
export function canvasTaskResultOwnsDisplay(node: CanvasNodeData, taskId: string | undefined) {
    if (!taskId) return false;
    const metadata = node.metadata;
    const current = node.type === "image" || node.type === "panorama:viewer" ? metadata?.imageTaskId : node.type === "video" ? metadata?.videoTaskId : node.type === "audio" ? metadata?.audioTaskId : undefined;
    const card = selectedCanvasGenerationCardView(node)?.card;
    if (card) return card.taskId ? card.taskId === taskId : card.id === metadata?.generationRunId && current === taskId;
    // History can acknowledge an image slot before its existing delivery
    // boundary promotes the top-level fields. Preserve that explicit intent.
    if (node.type === "image" && current === taskId && metadata?.latestGeneratedPrimaryTaskId === taskId) return true;
    return metadata?.generationHistoryRecordId ? canvasMediaResultTaskId(metadata.generationHistoryRecordId) === taskId : current === taskId;
}

// Display-only sources never replace the durable node used by commands/actions.
export function resolveCanvasTaskMediaPreview(node: CanvasNodeData, preview: CanvasTransientTaskMedia | undefined, scope: string, readyTaskId?: string) {
    if ((node.type !== "video" && node.type !== "audio") || !preview || preview.scope !== scope
        || preview.taskId !== (node.type === "audio" ? node.metadata?.audioTaskId : node.metadata?.videoTaskId) || preview.runId !== node.metadata?.generationRunId) return;
    const card = selectedCanvasGenerationCardView(node)?.card;
    const selected = card ? card.taskId === preview.taskId || card.id === preview.runId : !node.metadata.content && !node.metadata.storageKey;
    return selected && (!card?.failureStage || readyTaskId === preview.taskId) ? preview : undefined;
}

export function canvasTaskMediaDisplayNode(node: CanvasNodeData, preview: CanvasTransientTaskMedia | undefined) {
    return preview ? { ...node, metadata: { ...node.metadata, content: preview.url, storageKey: undefined,
        generationHistoryRecordId: `light:${preview.taskId}:0` } } : node;
}

// Keep this opening's owned task endpoint through archival of the same result.
// A different selection, run, project or account retires it immediately.
export function resolveCanvasOpenedTaskMedia(node: CanvasNodeData | null, opening: CanvasOpenedTaskMedia | undefined, scope: string) {
    if (!node || !opening || (node.type !== "video" && node.type !== "audio") || node.id !== opening.nodeId || opening.scope !== scope) return node;
    const selected = selectedCanvasGenerationCardView(node);
    const savedSameResult = node.metadata?.generationHistoryRecordId === `light:${opening.taskId}:0` && !selected
        || selected?.historyRecoveryPending && selected.card.status === "success" && selected.card.taskId === opening.taskId
        && selected.card.id === opening.runId && node.metadata?.generationRunId === opening.runId;
    const selectedPreview = resolveCanvasTaskMediaPreview(node, opening, scope, opening.taskId);
    return canvasTaskMediaDisplayNode(node, savedSameResult ? opening : selectedPreview);
}
