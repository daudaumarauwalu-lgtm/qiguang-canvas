import type { CanvasConnection, CanvasNodeData, Position, ViewportTransform } from "@/types/canvas";

// Check the visible DOM surface before applying the wider geometric magnet zone.
// A handle may already overlap a panel, so look through our own handle elements.
export function isCanvasConnectionSurface(elements: Element[], container: Element) {
    const surface = elements.find((element) => !element.closest("[data-canvas-connection-handle]"));
    if (!surface || !container.contains(surface)) return false;
    return !surface.closest('[data-canvas-no-zoom], [data-node-history-panel], [role="dialog"], [role="menu"], [role="tooltip"], .ant-select-dropdown, .ant-popover, .ant-modal-root, button, input, textarea, [contenteditable="true"]');
}

function pointToSegmentDistance(point: Position, start: Position, end: Position) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);
    const ratio = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
    return Math.hypot(point.x - (start.x + dx * ratio), point.y - (start.y + dy * ratio));
}

function cubicPoint(start: Position, controlA: Position, controlB: Position, end: Position, ratio: number) {
    const inverse = 1 - ratio;
    return {
        x: inverse ** 3 * start.x + 3 * inverse ** 2 * ratio * controlA.x + 3 * inverse * ratio ** 2 * controlB.x + ratio ** 3 * end.x,
        y: inverse ** 3 * start.y + 3 * inverse ** 2 * ratio * controlA.y + 3 * inverse * ratio ** 2 * controlB.y + ratio ** 3 * end.y,
    };
}

function connectionDistance(connection: CanvasConnection, nodes: ReadonlyMap<string, CanvasNodeData>, viewport: ViewportTransform, point: Position) {
    const from = nodes.get(connection.fromNodeId);
    const to = nodes.get(connection.toNodeId);
    if (!from || !to) return Number.POSITIVE_INFINITY;
    const worldStart = { x: from.position.x + from.width, y: from.position.y + from.height / 2 };
    const worldEnd = { x: to.position.x, y: to.position.y + to.height / 2 };
    const curvature = Math.max(Math.abs(worldEnd.x - worldStart.x) * 0.5, 50);
    const toScreen = (value: Position) => ({ x: viewport.x + value.x * viewport.k, y: viewport.y + value.y * viewport.k });
    const start = toScreen(worldStart);
    const end = toScreen(worldEnd);
    const controlA = toScreen({ x: worldStart.x + curvature, y: worldStart.y });
    const controlB = toScreen({ x: worldEnd.x - curvature, y: worldEnd.y });
    let nearest = Number.POSITIVE_INFINITY;
    let previous = start;
    // This runs once per touch start over already-visible connections. Twenty-four
    // short segments are accurate within a fraction of the 24px touch radius.
    for (let index = 1; index <= 24; index += 1) {
        const current = cubicPoint(start, controlA, controlB, end, index / 24);
        nearest = Math.min(nearest, pointToSegmentDistance(point, previous, current));
        previous = current;
    }
    return nearest;
}

export function findNearestCanvasConnection(
    connections: readonly CanvasConnection[],
    nodes: ReadonlyMap<string, CanvasNodeData>,
    viewport: ViewportTransform,
    point: Position,
    maximumDistance = 24,
) {
    let nearestId: string | null = null;
    let nearestDistance = maximumDistance;
    for (const connection of connections) {
        const distance = connectionDistance(connection, nodes, viewport, point);
        if (distance >= nearestDistance) continue;
        nearestDistance = distance;
        nearestId = connection.id;
    }
    return nearestId;
}
