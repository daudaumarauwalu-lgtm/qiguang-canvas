import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

export type CanvasBatchConnectionSkipReason =
    | "target-missing"
    | "target-selected"
    | "target-group"
    | "source-missing"
    | "source-ineligible"
    | "duplicate";

export type CanvasBatchConnectionPlan = {
    edges: Array<Pick<CanvasConnection, "fromNodeId" | "toNodeId">>;
    skipped: {
        total: number;
        reasons: Partial<Record<CanvasBatchConnectionSkipReason, number>>;
    };
};

export function planCanvasBatchConnections({
    nodes,
    connections,
    sourceIds,
    targetId,
    isSourceEligible,
}: {
    nodes: readonly CanvasNodeData[];
    connections: readonly CanvasConnection[];
    sourceIds: readonly string[];
    targetId: string;
    isSourceEligible: (source: CanvasNodeData) => boolean;
}): CanvasBatchConnectionPlan {
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const target = nodeById.get(targetId);
    const rejectedTarget = !target ? "target-missing" : sourceIds.includes(targetId) ? "target-selected" : target.type === "group" ? "target-group" : null;
    if (rejectedTarget) return skippedPlan(sourceIds.length, rejectedTarget);

    const existing = new Set(connections.map((connection) => `${connection.fromNodeId}\u0000${connection.toNodeId}`));
    const edges: CanvasBatchConnectionPlan["edges"] = [];
    const reasons: CanvasBatchConnectionPlan["skipped"]["reasons"] = {};

    for (const sourceId of sourceIds) {
        const source = nodeById.get(sourceId);
        const reason = !source ? "source-missing" : !isSourceEligible(source) ? "source-ineligible" : existing.has(`${sourceId}\u0000${targetId}`) ? "duplicate" : null;
        if (reason) {
            reasons[reason] = (reasons[reason] || 0) + 1;
            continue;
        }
        edges.push({ fromNodeId: sourceId, toNodeId: targetId });
    }

    return { edges, skipped: { total: sourceIds.length - edges.length, reasons } };
}

function skippedPlan(total: number, reason: CanvasBatchConnectionSkipReason): CanvasBatchConnectionPlan {
    return { edges: [], skipped: { total, reasons: total ? { [reason]: total } : {} } };
}
