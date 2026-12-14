import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import { normalizeCanvasRecentEditedNodeIds } from "@/lib/canvas/canvas-recent-edits";

type CanvasProjectGraph = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    recentEditedNodeIds?: unknown;
};

export function sanitizeCanvasProject<T extends CanvasProjectGraph>(project: T): T {
    const removedNodeIds = new Set(project.nodes.filter((node) => node.type === "config").map((node) => node.id));
    const recentEditedNodeIds = normalizeCanvasRecentEditedNodeIds(project.recentEditedNodeIds);
    if (!removedNodeIds.size && project.recentEditedNodeIds === recentEditedNodeIds) return project;
    return {
        ...project,
        nodes: project.nodes.filter((node) => !removedNodeIds.has(node.id)),
        connections: project.connections.filter((connection) => !removedNodeIds.has(connection.fromNodeId) && !removedNodeIds.has(connection.toNodeId)),
        recentEditedNodeIds,
    } as T;
}

export function sanitizeCanvasProjects<T extends CanvasProjectGraph>(projects: T[]) {
    return projects.map(sanitizeCanvasProject);
}
