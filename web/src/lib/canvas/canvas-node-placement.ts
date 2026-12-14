import type { Position } from "@/types/canvas";

/** Use the same diagonal spacing for imports and captures. */
export function staggerCanvasPosition(origin: Position, index: number): Position {
    return { x: origin.x + index * 40, y: origin.y + index * 40 };
}

export function nextStaggeredCanvasPosition(origin: Position, nodes: { position: Position }[]): Position {
    let index = 0;
    while (true) {
        const position = staggerCanvasPosition(origin, index++);
        if (!nodes.some((node) => Math.abs(node.position.x - position.x) < 8 && Math.abs(node.position.y - position.y) < 8)) return position;
    }
}
