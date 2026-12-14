import type { CanvasConnection } from "@/types/canvas";

/** Only topology owns this index: moving nodes must retain it. */
export function indexCanvasConnections(connections: readonly CanvasConnection[]) {
    const incoming = new Map<string, CanvasConnection[]>(), outgoing = new Map<string, CanvasConnection[]>();
    for (const edge of connections) {
        const from = outgoing.get(edge.fromNodeId) || [], to = incoming.get(edge.toNodeId) || [];
        from.push(edge); to.push(edge);
        outgoing.set(edge.fromNodeId, from); incoming.set(edge.toNodeId, to);
    }
    return { incoming, outgoing };
}

export function canvasSelectedRoutes(index: ReturnType<typeof indexCanvasConnections>, selected: ReadonlySet<string>) {
    const edgeIds = new Set<string>();
    // Two directed walks. Never reverse direction at a junction into sibling branches.
    for (const direction of ["incoming", "outgoing"] as const) {
        const visited = new Set(selected), queue = [...selected];
        for (let cursor = 0; cursor < queue.length; cursor++) {
            for (const edge of index[direction].get(queue[cursor]) || []) {
                edgeIds.add(edge.id);
                const next = direction === "incoming" ? edge.fromNodeId : edge.toNodeId;
                if (!visited.has(next)) { visited.add(next); queue.push(next); }
            }
        }
    }
    return edgeIds;
}
