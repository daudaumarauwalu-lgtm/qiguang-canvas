import { planCanvasOrderedGrid } from "@/lib/canvas/canvas-node-arrangement";
import { normalizeCanvasNodeSpacing } from "@/lib/canvas/canvas-node-spacing";
import type { CanvasNodeData, Position } from "@/types/canvas";

export type CanvasImportPlacementBounds = { left: number; top: number; right: number; bottom: number };
export type CanvasImportPlacementState = { bounds: CanvasImportPlacementBounds; nodeIds: string[] };

type PlacementOptions = {
    origin: Position;
    gap: number;
    sourceId?: string;
    sourcePlaceholder?: CanvasNodeData;
    previousBounds?: CanvasImportPlacementBounds;
};

function nodeBounds(node: CanvasNodeData): CanvasImportPlacementBounds {
    return { left: node.position.x, top: node.position.y, right: node.position.x + node.width, bottom: node.position.y + node.height };
}

function mergeBounds(bounds: CanvasImportPlacementBounds[]): CanvasImportPlacementBounds | undefined {
    if (!bounds.length) return undefined;
    return {
        left: Math.min(...bounds.map((item) => item.left)),
        top: Math.min(...bounds.map((item) => item.top)),
        right: Math.max(...bounds.map((item) => item.right)),
        bottom: Math.max(...bounds.map((item) => item.bottom)),
    };
}

export function resolveCanvasImportPlacementState(nodes: CanvasNodeData[], state?: CanvasImportPlacementState) {
    if (!state) return undefined;
    const trackedIds = new Set(state.nodeIds);
    const liveNodes = nodes.filter((node) => trackedIds.has(node.id));
    const bounds = mergeBounds(liveNodes.map(nodeBounds));
    return bounds ? { bounds, nodeIds: liveNodes.map((node) => node.id) } : undefined;
}

function placeGrid(nodes: CanvasNodeData[], left: number, top: number, gap: number) {
    const grid = planCanvasOrderedGrid(nodes, gap);
    const positions = new Map(grid.positions.map(({ id, position }) => [id, position]));
    return nodes.map((node) => {
        const position = positions.get(node.id);
        return position ? { ...node, position: { x: left + position.x, y: top + position.y } } : node;
    });
}

/** Pure batch policy: initial imports form one grid; retries append without moving earlier successes. */
export function placeCanvasImportedNodes(nodes: CanvasNodeData[], options: PlacementOptions) {
    if (!nodes.length) return { nodes, bounds: options.previousBounds };
    const gap = normalizeCanvasNodeSpacing(options.gap);

    const sourceNode = options.sourceId ? nodes.find((node) => node.id === options.sourceId) : undefined;
    const additionalNodes = sourceNode ? nodes.filter((node) => node !== sourceNode) : nodes;
    let placed: CanvasNodeData[];

    if (options.previousBounds) {
        const appended = additionalNodes.length
            ? placeGrid(additionalNodes, options.previousBounds.left, options.previousBounds.bottom + gap, gap)
            : [];
        placed = sourceNode ? [sourceNode, ...appended] : appended;
    } else if (sourceNode || options.sourcePlaceholder) {
        const anchor = sourceNode || options.sourcePlaceholder!;
        const gridNodes = [anchor, ...additionalNodes];
        const grid = placeGrid(gridNodes, anchor.position.x, anchor.position.y, gap);
        // Grid cells may centre smaller nodes. Offset the entire new batch so
        // the replaced frame remains exactly where the user left it.
        const gridAnchor = grid.find(node => node.id === anchor.id)!;
        const dx = anchor.position.x - gridAnchor.position.x, dy = anchor.position.y - gridAnchor.position.y;
        const positions = new Map(grid.map((node) => [node.id, { x: node.position.x + dx, y: node.position.y + dy }]));
        placed = nodes.map((node) => node === sourceNode ? node : ({ ...node, position: positions.get(node.id) || node.position }));
    } else if (nodes.length === 1) {
        placed = nodes;
    } else {
        const grid = planCanvasOrderedGrid(nodes, gap);
        placed = placeGrid(nodes, options.origin.x - grid.width / 2, options.origin.y - grid.height / 2, gap);
    }

    const currentBounds = mergeBounds([
        ...(options.previousBounds ? [options.previousBounds] : []),
        ...placed.map(nodeBounds),
        ...(!sourceNode && options.sourcePlaceholder && !options.previousBounds ? [nodeBounds(options.sourcePlaceholder)] : []),
    ]);
    return { nodes: placed, bounds: currentBounds };
}
