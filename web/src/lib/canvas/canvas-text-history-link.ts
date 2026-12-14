import type { CanvasNodeData } from "@/types/canvas";

export type CanvasTextHistoryAssociation = {
    generationHistoryRecordId?: string;
    generationHistoryText?: string;
};

export type CanvasTextHistoryLinkSource = {
    identity: { projectId: string; nodeId: string };
    content: string;
    before: CanvasTextHistoryAssociation;
    slot?: {
        id: string;
        content: string;
        before: CanvasTextHistoryAssociation;
    };
};

export type CanvasTextHistoryLinkRequest = Omit<CanvasTextHistoryLinkSource, "identity"> & {
    identity: Omit<CanvasTextHistoryLinkSource["identity"], "projectId">;
};

export type CanvasTextHistoryLinkOperation = {
    complete: (factId: string, generationHistoryText: string) => boolean;
    dispose: () => void;
};

type CanvasTextHistoryLinkFact = CanvasTextHistoryLinkSource & {
    identity: CanvasTextHistoryLinkSource["identity"] & { factId: string };
    after: CanvasTextHistoryAssociation;
    slot?: NonNullable<CanvasTextHistoryLinkSource["slot"]> & { after: CanvasTextHistoryAssociation };
};

type PendingLink = { source: CanvasTextHistoryLinkSource; active: boolean };

/** Durable text-to-History links are projected over undo entries without becoming edits. */
export function createCanvasTextHistoryLinkLedger(projectId?: string) {
    const facts = new Map<string, CanvasTextHistoryLinkFact>();
    const pending = new Set<PendingLink>();

    return {
        prepare(nodes: CanvasNodeData[], source: CanvasTextHistoryLinkSource) {
            if (!validSource(source) || (projectId !== undefined && source.identity.projectId !== projectId) || !sourceMatches(nodes, source)) return null;
            const operation = { source, active: true };
            pending.add(operation);
            return operation;
        },
        complete(nodes: CanvasNodeData[], operation: PendingLink, factId: string, generationHistoryText: string) {
            pending.delete(operation);
            if (!operation.active || generationHistoryText !== operation.source.content || !factId) return { nodes, accepted: false };
            operation.active = false;
            const after = { generationHistoryRecordId: factId, generationHistoryText };
            const fact: CanvasTextHistoryLinkFact = {
                identity: { ...operation.source.identity, factId },
                content: operation.source.content,
                before: operation.source.before,
                after,
                ...(operation.source.slot ? { slot: { ...operation.source.slot, after } } : {}),
            };
            const key = factKey(fact);
            const existing = facts.get(key);
            if (existing && !sameFact(existing, fact)) return { nodes, accepted: false };
            const applied = applyFact(nodes, fact);
            if (!applied.accepted) return applied;
            facts.set(key, fact);
            return applied;
        },
        dispose(operation: PendingLink) {
            operation.active = false;
            pending.delete(operation);
        },
        invalidatePending() {
            for (const operation of pending) operation.active = false;
            pending.clear();
        },
        recordDocumentEdit(nodes: CanvasNodeData[]) {
            for (const operation of pending) {
                if (sourceMatches(nodes, operation.source)) continue;
                operation.active = false;
                pending.delete(operation);
            }
        },
        reconcileDocumentEdit(nodes: CanvasNodeData[]) {
            let reconciled = nodes;
            const indexById = new Map(nodes.map((node, index) => [node.id, index]));
            for (const fact of facts.values()) {
                const index = indexById.get(fact.identity.nodeId);
                if (index !== undefined) reconciled = clearStaleFact(reconciled, fact, index);
            }
            return reconciled;
        },
        project(nodes: CanvasNodeData[]) {
            let projected = nodes;
            const indexById = new Map(nodes.map((node, index) => [node.id, index]));
            for (const fact of facts.values()) {
                const index = indexById.get(fact.identity.nodeId);
                if (index !== undefined) projected = projectFact(projected, fact, index);
            }
            return projected;
        },
        reset() {
            facts.clear();
            for (const operation of pending) operation.active = false;
            pending.clear();
        },
        prune(retainedNodes: readonly CanvasNodeData[]) {
            const mainContent = new Set<string>();
            const slotContent = new Set<string>();
            for (const node of retainedNodes) {
                if (node.type !== "text") continue;
                mainContent.add(contentKey(node.id, node.metadata?.content?.trim() || ""));
                for (const slot of node.metadata?.texts || []) slotContent.add(slotKey(node.id, slot.id, slot.content.trim()));
            }
            for (const [key, fact] of facts) {
                const hasMain = mainContent.has(contentKey(fact.identity.nodeId, fact.content));
                const hasSlot = fact.slot && slotContent.has(slotKey(fact.identity.nodeId, fact.slot.id, fact.slot.content));
                if (!hasMain && !hasSlot) facts.delete(key);
            }
        },
    };
}

function sourceMatches(nodes: CanvasNodeData[], source: CanvasTextHistoryLinkSource) {
    const node = nodes.find((candidate) => candidate.id === source.identity.nodeId);
    if (!node || node.type !== "text") return false;
    const metadata = node.metadata || {};
    if (metadata.content?.trim() !== source.content || !sameAssociation(metadata, source.before)) return false;
    if (!source.slot) return true;
    const slot = metadata.texts?.find((candidate) => candidate.id === source.slot!.id);
    return Boolean(slot && slot.content.trim() === source.slot.content && sameAssociation(slot, source.slot.before));
}

function projectFact(nodes: CanvasNodeData[], fact: CanvasTextHistoryLinkFact, index: number) {
    const node = nodes[index];
    if (node.type !== "text") return nodes;
    const metadata = node.metadata || {};
    let nextMetadata = metadata;
    if (metadata.content?.trim() === fact.content) {
        if (associationMatches(metadata, fact.before, fact.after)) nextMetadata = applyAssociation(nextMetadata, fact.after);
    } else if (sameAssociation(metadata, fact.after)) {
        nextMetadata = applyAssociation(nextMetadata, {});
    }

    if (fact.slot) {
        const texts = nextMetadata.texts;
        const slotIndex = texts?.findIndex((slot) => slot.id === fact.slot!.id) ?? -1;
        const slot = slotIndex >= 0 ? texts![slotIndex] : undefined;
        if (slot) {
            let nextSlot = slot;
            if (slot.content.trim() === fact.slot.content) {
                if (associationMatches(slot, fact.slot.before, fact.slot.after)) nextSlot = applyAssociation(slot, fact.slot.after);
            } else if (sameAssociation(slot, fact.slot.after)) {
                nextSlot = applyAssociation(slot, {});
            }
            if (nextSlot !== slot) {
                const nextTexts = [...texts!];
                nextTexts[slotIndex] = nextSlot;
                nextMetadata = { ...nextMetadata, texts: nextTexts };
            }
        }
    }
    if (nextMetadata === metadata) return nodes;
    const next = nodes.slice();
    next[index] = { ...node, metadata: nextMetadata };
    return next;
}

function clearStaleFact(nodes: CanvasNodeData[], fact: CanvasTextHistoryLinkFact, index: number) {
    const node = nodes[index];
    if (node.type !== "text") return nodes;
    const metadata = node.metadata || {};
    let nextMetadata = metadata;
    if (metadata.content?.trim() !== fact.content && sameAssociation(metadata, fact.after)) {
        nextMetadata = applyAssociation(nextMetadata, {});
    }
    if (fact.slot) {
        const texts = nextMetadata.texts;
        const slotIndex = texts?.findIndex((slot) => slot.id === fact.slot!.id) ?? -1;
        const slot = slotIndex >= 0 ? texts![slotIndex] : undefined;
        if (slot && slot.content.trim() !== fact.slot.content && sameAssociation(slot, fact.slot.after)) {
            const nextTexts = [...texts!];
            nextTexts[slotIndex] = applyAssociation(slot, {});
            nextMetadata = { ...nextMetadata, texts: nextTexts };
        }
    }
    if (nextMetadata === metadata) return nodes;
    const next = nodes.slice();
    next[index] = { ...node, metadata: nextMetadata };
    return next;
}

function applyFact(nodes: CanvasNodeData[], fact: CanvasTextHistoryLinkFact) {
    const index = nodes.findIndex((node) => node.id === fact.identity.nodeId);
    if (index < 0) return { nodes, accepted: false };
    const node = nodes[index];
    const metadata = node.metadata || {};
    if (node.type !== "text" || metadata.content?.trim() !== fact.content || !associationMatches(metadata, fact.before, fact.after)) {
        return { nodes, accepted: false };
    }

    let texts = metadata.texts;
    if (fact.slot) {
        const slotIndex = texts?.findIndex((slot) => slot.id === fact.slot!.id) ?? -1;
        const slot = slotIndex >= 0 ? texts![slotIndex] : undefined;
        if (!slot || slot.content.trim() !== fact.slot.content || !associationMatches(slot, fact.slot.before, fact.slot.after)) {
            return { nodes, accepted: false };
        }
        const nextSlot = applyAssociation(slot, fact.slot.after);
        if (nextSlot !== slot) {
            texts = [...texts!];
            texts[slotIndex] = nextSlot;
        }
    }

    const linkedMetadata = applyAssociation(metadata, fact.after);
    const nextMetadata = texts === metadata.texts ? linkedMetadata : { ...linkedMetadata, texts };
    if (nextMetadata === metadata) return { nodes, accepted: true };
    const next = nodes.slice();
    next[index] = { ...node, metadata: nextMetadata };
    return { nodes: next, accepted: true };
}

function associationMatches(value: CanvasTextHistoryAssociation, before: CanvasTextHistoryAssociation, after: CanvasTextHistoryAssociation) {
    return sameAssociation(value, before) || sameAssociation(value, after);
}

function sameAssociation(value: CanvasTextHistoryAssociation, expected: CanvasTextHistoryAssociation) {
    return value.generationHistoryRecordId === expected.generationHistoryRecordId
        && value.generationHistoryText === expected.generationHistoryText;
}

function applyAssociation<T extends CanvasTextHistoryAssociation>(value: T, association: CanvasTextHistoryAssociation): T {
    if (sameAssociation(value, association)) return value;
    const next = { ...value };
    assign(next, "generationHistoryRecordId", association.generationHistoryRecordId);
    assign(next, "generationHistoryText", association.generationHistoryText);
    return next;
}

function assign(value: CanvasTextHistoryAssociation, key: keyof CanvasTextHistoryAssociation, next: string | undefined) {
    if (next === undefined) delete value[key];
    else value[key] = next;
}

function validSource(source: CanvasTextHistoryLinkSource) {
    return Boolean(source.identity.projectId && source.identity.nodeId && source.content && (!source.slot || (source.slot.id && source.slot.content)));
}

function factKey(fact: CanvasTextHistoryLinkFact) {
    return `${fact.identity.projectId}\u0000${fact.identity.nodeId}\u0000${fact.identity.factId}`;
}

function contentKey(nodeId: string, content: string) {
    return `${nodeId}\u0000${content}`;
}

function slotKey(nodeId: string, slotId: string, content: string) {
    return `${nodeId}\u0000${slotId}\u0000${content}`;
}

function sameFact(left: CanvasTextHistoryLinkFact, right: CanvasTextHistoryLinkFact) {
    return JSON.stringify(left) === JSON.stringify(right);
}
