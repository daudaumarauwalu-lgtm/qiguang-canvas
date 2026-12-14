import type { CanvasGenerationCard, CanvasNodeData } from "@/types/canvas";

export type CanvasGenerationHistoryLinkSource = {
    projectId: string;
    nodeId: string;
    card: Pick<CanvasGenerationCard, "id" | "kind" | "taskId" | "startedAt">;
    /** Absent for cloud task recovery, which only links the task's card. */
    media?: { imageId?: string; content?: string; storageKey?: string; runId?: string };
};
type Pending = { source: CanvasGenerationHistoryLinkSource; active: boolean };
type Fact = { source: CanvasGenerationHistoryLinkSource; recordId: string };

/** Durable card associations are facts, not user edits or a new generation run. */
export function createCanvasGenerationHistoryLinkLedger(projectId?: string) {
    const pending = new Set<Pending>();
    const facts = new Map<string, Fact>();
    const invalidatePending = () => { for (const operation of pending) operation.active = false; pending.clear(); };
    return {
        prepare(nodes: CanvasNodeData[], source: CanvasGenerationHistoryLinkSource) {
            if (!source.projectId || (projectId !== undefined && source.projectId !== projectId) || !matches(nodes, source)) return null;
            const operation = { source, active: true };
            pending.add(operation);
            return operation;
        },
        complete(nodes: CanvasNodeData[], operation: Pending, recordId: string) {
            if (!operation.active || !recordId || !matches(nodes, operation.source)) return { nodes, accepted: false };
            const fact = { source: operation.source, recordId };
            facts.set(JSON.stringify([fact.source.nodeId, fact.source.card.id, recordId]), fact);
            return { nodes: apply(nodes, fact), accepted: true };
        },
        dispose(operation: Pending) { operation.active = false; pending.delete(operation); },
        invalidatePending,
        recordDocumentEdit(nodes: CanvasNodeData[]) {
            for (const operation of pending) {
                if (matches(nodes, operation.source)) continue;
                operation.active = false;
                pending.delete(operation);
            }
        },
        project(nodes: CanvasNodeData[]) {
            let next = nodes;
            for (const fact of facts.values()) next = apply(next, fact);
            return next;
        },
        reset() { invalidatePending(); facts.clear(); },
        prune(nodes: readonly CanvasNodeData[]) {
            const cards = new Set(nodes.flatMap(node => (node.metadata?.generationCards || []).map(card => `${node.id}\0${card.id}`)));
            for (const [key, fact] of facts) if (!cards.has(`${fact.source.nodeId}\0${fact.source.card.id}`)) facts.delete(key);
        },
    };
}

function matchingCard(node: CanvasNodeData, source: CanvasGenerationHistoryLinkSource) {
    return node.metadata?.generationCards?.find(card => card.id === source.card.id && card.kind === source.card.kind
        && card.taskId === source.card.taskId && card.startedAt === source.card.startedAt);
}

function sameMedia(value: { content?: string; storageKey?: string }, source: NonNullable<CanvasGenerationHistoryLinkSource["media"]>) {
    return value.content === source.content && value.storageKey === source.storageKey;
}

function matches(nodes: CanvasNodeData[], source: CanvasGenerationHistoryLinkSource) {
    const node = nodes.find(item => item.id === source.nodeId);
    if (!node || !matchingCard(node, source)) return false;
    if (!source.media) return true;
    const metadata = node.metadata || {};
    if (source.media.imageId) {
        const image = metadata.images?.find(item => item.id === source.media!.imageId);
        return Boolean(image && sameMedia(image, source.media));
    }
    return metadata.selectedGenerationCardId === source.card.id && metadata.generationRunId === source.media.runId && sameMedia(metadata, source.media);
}

function apply(nodes: CanvasNodeData[], { source, recordId }: Fact) {
    const index = nodes.findIndex(item => item.id === source.nodeId);
    if (index < 0) return nodes;
    const node = nodes[index];
    const card = matchingCard(node, source);
    if (!card) return nodes;
    const metadata = node.metadata!;
    let next = metadata;
    if (!card.resultIds?.includes(recordId)) {
        next = { ...next, generationCards: metadata.generationCards!.map(item => item === card ? { ...card, resultIds: [...(card.resultIds || []), recordId] } : item) };
    }
    if (source.media) {
        const image = source.media.imageId ? metadata.images?.find(item => item.id === source.media!.imageId && sameMedia(item, source.media!)) : undefined;
        if (image && !image.generationHistoryRecordId) {
            next = { ...next, images: metadata.images!.map(item => item === image ? { ...image, generationHistoryRecordId: recordId } : item) };
        }
        const ownsTop = source.media.imageId
            ? image && (metadata.primaryImageId === image.id || image.storageKey && image.storageKey === metadata.storageKey || image.content && image.content === metadata.content)
            : metadata.generationRunId === source.media.runId && sameMedia(metadata, source.media);
        if (ownsTop && !metadata.generationHistoryRecordId) next = { ...next, generationHistoryRecordId: recordId };
    }
    if (next === metadata) return nodes;
    const result = nodes.slice();
    result[index] = { ...node, metadata: next };
    return result;
}
