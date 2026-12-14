import type { Position } from "@/types/canvas";

export const CONNECTION_AUTO_PAN_EDGE_SIZE = 56;
export const CONNECTION_AUTO_PAN_MAX_SPEED = 720;
export const CONNECTION_AUTO_PAN_MAX_FRAME_MS = 32;

type Bounds = { left: number; top: number; right: number; bottom: number };

export function resolveConnectionAutoPanVelocity(
    pointer: Position,
    bounds: Bounds,
    edgeSize = CONNECTION_AUTO_PAN_EDGE_SIZE,
    maxSpeed = CONNECTION_AUTO_PAN_MAX_SPEED,
): Position {
    if (pointer.x < bounds.left || pointer.x > bounds.right || pointer.y < bounds.top || pointer.y > bounds.bottom) return { x: 0, y: 0 };
    const x = axisVelocity(pointer.x - bounds.left, bounds.right - pointer.x, edgeSize, maxSpeed);
    const y = axisVelocity(pointer.y - bounds.top, bounds.bottom - pointer.y, edgeSize, maxSpeed);
    const magnitude = Math.hypot(x, y);
    if (!magnitude || magnitude <= maxSpeed) return { x, y };
    const scale = maxSpeed / magnitude;
    return { x: x * scale, y: y * scale };
}

export function connectionAutoPanDelta(velocity: Position, elapsedMs: number): Position {
    if (elapsedMs <= 0) return { x: 0, y: 0 };
    const seconds = Math.min(Math.max(elapsedMs, 0), CONNECTION_AUTO_PAN_MAX_FRAME_MS) / 1000;
    return { x: velocity.x * seconds, y: velocity.y * seconds };
}

function axisVelocity(distanceFromStart: number, distanceFromEnd: number, edgeSize: number, maxSpeed: number) {
    if (distanceFromStart < edgeSize) return maxSpeed * edgeRatio(distanceFromStart, edgeSize);
    if (distanceFromEnd < edgeSize) return -maxSpeed * edgeRatio(distanceFromEnd, edgeSize);
    return 0;
}

function edgeRatio(distance: number, edgeSize: number) {
    if (edgeSize <= 0) return 0;
    return Math.min(1, Math.max(0, (edgeSize - Math.max(0, distance)) / edgeSize));
}
