import type { CanvasNodeData } from "@/types/canvas";
import { canvasGenerationCardOwnsImageTask, selectedCanvasGenerationCardView } from "./canvas-generation-cards";

export type CanvasTransientTaskImage = { scope: string; taskId: string; runId: string; slotId: string; resultOrdinal: number; url: string };

/** Only the selected original task/slot can lend pixels or a pending download. */
export function resolveCanvasTaskImagePreview(node: CanvasNodeData | null, previews: readonly CanvasTransientTaskImage[] | undefined, scope: string, slotId?: string) {
    if (!node || (node.type !== "image" && node.type !== "panorama:viewer") || !previews?.length) return;
    const metadata = node.metadata;
    const card = selectedCanvasGenerationCardView(node)?.card;
    if (!card) return;
    const slot = metadata?.images?.find(item => item.id === (slotId || metadata.primaryImageId))
        || (!slotId ? metadata?.images?.find(item => canvasGenerationCardOwnsImageTask(card, metadata, item.generationTaskId)) : undefined);
    if (!slot && !metadata?.images?.length && canvasGenerationCardOwnsImageTask(card, metadata, metadata?.imageTaskId)) {
        return previews.find(item => item.scope === scope && item.taskId === metadata?.imageTaskId && item.runId === metadata.generationRunId
            && (node.type !== "panorama:viewer" || item.resultOrdinal === 0) && (!slotId || item.slotId === slotId) && !metadata.deletedImageResults?.some(deleted => deleted.taskId === item.taskId && deleted.resultOrdinal === item.resultOrdinal));
    }
    if (!slot || !canvasGenerationCardOwnsImageTask(card, metadata, slot.generationTaskId)
        || slot.status === "success" && (slot.storageKey || slot.content)) return;
    return previews.find(item => item.scope === scope && item.taskId === metadata?.imageTaskId
        && item.taskId === slot.generationTaskId && item.runId === metadata?.generationRunId
        && item.slotId === slot.id && item.resultOrdinal === slot.generationResultOrdinal);
}

/** Display projection only. Commands continue receiving the original document node. */
export function canvasTaskImageDisplayNode(node: CanvasNodeData | null, preview: CanvasTransientTaskImage | undefined) {
    return node && preview ? { ...node, metadata: { ...node.metadata, content: preview.url, storageKey: undefined,
        generationHistoryRecordId: `light:${preview.taskId}:${preview.resultOrdinal}` } } : node;
}
