import type { CanvasCloudLocalDocument } from "@/types/canvas-cloud";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

export type CanvasSnapshotRestorePlan = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    addedNodes: CanvasNodeData[];
    addedConnections: CanvasConnection[];
    skippedExistingNodeIds: string[];
    skippedUnknownNodeIds: string[];
    skippedExistingEdgeIds: string[];
    skippedDanglingEdgeIds: string[];
    clearedGroupNodeIds: string[];
};

export function planCanvasSnapshotSelectionRestore(input: {
    snapshot: Pick<CanvasCloudLocalDocument, "nodes" | "connections">;
    selectedNodeIds: Iterable<string>;
    currentNodes: readonly CanvasNodeData[];
    currentConnections: readonly CanvasConnection[];
}): CanvasSnapshotRestorePlan {
    const selected = new Set(input.selectedNodeIds);
    const snapshotNodesById = new Map(input.snapshot.nodes.map((node) => [node.id, node]));
    const currentNodeIds = new Set(input.currentNodes.map((node) => node.id));
    const skippedExistingNodeIds = [...selected].filter((id) => currentNodeIds.has(id)).sort();
    const skippedUnknownNodeIds = [...selected].filter((id) => !currentNodeIds.has(id) && !snapshotNodesById.has(id)).sort();
    const addedNodes = input.snapshot.nodes
        .filter((node) => selected.has(node.id) && !currentNodeIds.has(node.id))
        .map(cloneNode);

    const validGroups = new Set([
        ...input.currentNodes.filter((node) => node.type === "group").map((node) => node.id),
        ...addedNodes.filter((node) => node.type === "group").map((node) => node.id),
    ]);
    const clearedGroupNodeIds: string[] = [];
    for (let index = 0; index < addedNodes.length; index += 1) {
        const node = addedNodes[index];
        const groupId = node.metadata?.groupId;
        if (!groupId || validGroups.has(groupId)) continue;
        clearedGroupNodeIds.push(node.id);
        addedNodes[index] = { ...node, metadata: { ...node.metadata, groupId: undefined } };
    }

    const finalNodeIds = new Set([...currentNodeIds, ...addedNodes.map((node) => node.id)]);
    const addedNodeIds = new Set(addedNodes.map((node) => node.id));
    const currentEdgeIds = new Set(input.currentConnections.map((edge) => edge.id));
    const skippedExistingEdgeIds: string[] = [];
    const skippedDanglingEdgeIds: string[] = [];
    const addedConnections: CanvasConnection[] = [];
    for (const edge of input.snapshot.connections) {
        if (!addedNodeIds.has(edge.fromNodeId) && !addedNodeIds.has(edge.toNodeId)) continue;
        if (!finalNodeIds.has(edge.fromNodeId) || !finalNodeIds.has(edge.toNodeId)) {
            skippedDanglingEdgeIds.push(edge.id);
            continue;
        }
        if (currentEdgeIds.has(edge.id)) {
            skippedExistingEdgeIds.push(edge.id);
            continue;
        }
        currentEdgeIds.add(edge.id);
        addedConnections.push({ ...edge });
    }

    return {
        nodes: [...input.currentNodes, ...addedNodes],
        connections: [...input.currentConnections, ...addedConnections],
        addedNodes,
        addedConnections,
        skippedExistingNodeIds,
        skippedUnknownNodeIds,
        skippedExistingEdgeIds: skippedExistingEdgeIds.sort(),
        skippedDanglingEdgeIds: skippedDanglingEdgeIds.sort(),
        clearedGroupNodeIds: clearedGroupNodeIds.sort(),
    };
}

function cloneNode(node: CanvasNodeData): CanvasNodeData {
    return {
        ...node,
        position: { ...node.position },
        ...(node.metadata ? { metadata: structuredClone(node.metadata) } : {}),
    };
}
