import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationBillingUpdate } from "@/services/api/platform-generation-billing";

export function applyCanvasBilling(nodes: CanvasNodeData[], projectId: string, update: GenerationBillingUpdate) {
    if (update.clientContext?.canvasId && update.clientContext.canvasId !== projectId) return nodes;
    let changed = false;
    const next = nodes.map(node => {
        const metadata = node.metadata;
        const ownsTask = metadata?.imageTaskId === update.taskId || metadata?.videoTaskId === update.taskId || metadata?.audioTaskId === update.taskId || metadata?.generationBilling?.[update.taskId]
            || (update.clientContext?.canvasId === projectId && update.clientContext.nodeId === node.id);
        if (!ownsTask) return node;
        const old = metadata?.generationBilling?.[update.taskId];
        if (old?.status === "settled" && update.billing.status === "reserved") return node;
        if (old && old.status === update.billing.status && old.reservedCredits === update.billing.reservedCredits && old.refundedCredits === update.billing.refundedCredits) return node;
        changed = true;
        return { ...node, metadata: { ...metadata, generationBilling: { ...metadata?.generationBilling, [update.taskId]: update.billing } } };
    });
    return changed ? next : nodes;
}

export function canvasBillingNodeIds(nodes: CanvasNodeData[], projectId: string, update: GenerationBillingUpdate) {
    if (update.clientContext?.canvasId && update.clientContext.canvasId !== projectId) return [];
    return nodes.flatMap((node) => {
        const metadata = node.metadata;
        const ownsTask = metadata?.imageTaskId === update.taskId || metadata?.videoTaskId === update.taskId || metadata?.audioTaskId === update.taskId || metadata?.generationBilling?.[update.taskId]
            || (update.clientContext?.canvasId === projectId && update.clientContext.nodeId === node.id);
        return ownsTask ? [node.id] : [];
    });
}

export function canvasBillingLabel(node: CanvasNodeData) {
    const records = Object.values(node.metadata?.generationBilling ?? {});
    if (!records.length) return null;
    const consumed = records.filter(record => record.status === "settled").reduce((sum, record) => sum + record.consumedCredits, 0);
    const reserved = records.filter(record => record.status === "reserved").reduce((sum, record) => sum + record.consumedCredits, 0);
    const refunded = records.reduce((sum, record) => sum + record.refundedCredits, 0);
    return [records.length > 1 ? `累计消耗 ${consumed} 积分` : `消耗 ${consumed} 积分`, reserved > 0 ? `预扣 ${reserved}` : "", refunded > 0 ? `已退 ${refunded}` : ""].filter(Boolean).join(" · ");
}
