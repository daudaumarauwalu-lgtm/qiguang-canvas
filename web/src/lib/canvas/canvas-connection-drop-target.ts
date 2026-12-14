import { buildConnectionHandleLayout, CONNECTION_HANDLE_DROP_RADIUS } from "@/components/canvas/canvas-connection-handles-geometry";
import type { CanvasNodeData, Position, ViewportTransform } from "@/types/canvas";

// Geometry intentionally knows nothing about existing edges or target eligibility.
// An invalid/duplicate target is occupied canvas, never a blank-space create action.
export function findCanvasConnectionDropTarget({ nodes, viewport, pointer, viewportSize, handleType, hasSourceHandle }: {
    nodes: CanvasNodeData[];
    viewport: ViewportTransform;
    pointer: Position;
    viewportSize: { width: number; height: number };
    handleType: "source" | "target";
    hasSourceHandle: (nodeType: string) => boolean;
}) {
    const layout = buildConnectionHandleLayout(nodes, viewport, hasSourceHandle, viewportSize);
    let nearestId: string | null = null;
    let nearestDistance = CONNECTION_HANDLE_DROP_RADIUS ** 2;
    for (const handle of layout.handles) {
        if (handle.handleType !== handleType) continue;
        const distance = (pointer.x - handle.anchorX) ** 2 + (pointer.y - handle.anchorY) ** 2;
        if (distance > nearestDistance) continue;
        nearestId = handle.nodeId;
        nearestDistance = distance;
    }
    if (nearestId) return { nodeId: nearestId, isNearNode: true };

    const scale = Math.max(viewport.k, 0.05);
    const world = { x: (pointer.x - viewport.x) / scale, y: (pointer.y - viewport.y) / scale };
    const padding = 32 / scale;
    let expandedId: string | null = null;
    let groupBodyId: string | null = null;
    for (let index = nodes.length - 1; index >= 0; index--) {
        const node = nodes[index];
        const { x, y } = node.position;
        if (world.x >= x && world.x <= x + node.width && world.y >= y && world.y <= y + node.height) {
            // Groups render below ordinary nodes regardless of creation order.
            // Retain the group only as a fallback for its unoccupied body area.
            if (node.type !== "group") return { nodeId: node.id, isNearNode: true };
            groupBodyId ||= node.id;
        }
        if (!expandedId && world.x >= x - padding && world.x <= x + node.width + padding && world.y >= y - padding && world.y <= y + node.height + padding) expandedId = node.id;
    }
    const nodeId = groupBodyId || expandedId;
    return { nodeId, isNearNode: nodeId !== null };
}
