import { CANVAS_TOUCH_SCALE_MIN, clampCanvasScale, clampCanvasViewport } from "@/lib/canvas/canvas-viewport";
import type { ViewportTransform } from "@/types/canvas";

export const CANVAS_TOUCH_DRAG_THRESHOLD = 8;
export const CANVAS_TOUCH_LONG_PRESS_MS = 500;
export type CanvasTap = { x: number; y: number; time: number };
export function isCanvasDoubleTap(previous: CanvasTap | null, next: CanvasTap) {
    return Boolean(previous && next.time - previous.time <= 350 && Math.hypot(next.x - previous.x, next.y - previous.y) <= 24);
}

export type CanvasTouchPoint = { id: number; x: number; y: number };
export type CanvasTouchTarget =
    | { kind: "canvas" }
    | { kind: "node"; nodeId: string; selected: boolean }
    | { kind: "connection"; connectionId: string }
    | { kind: "handle"; nodeId: string; handleType: "source" | "target" };
export type CanvasTouchTool = "select" | "pan";

type SingleAction = "pending" | "blocked" | "selection" | "pan" | "node-drag" | "connection" | "long-press";

export type CanvasTouchGestureState =
    | { phase: "idle" }
    | { phase: "single"; pointerId: number; start: CanvasTouchPoint; current: CanvasTouchPoint; target: CanvasTouchTarget; tool: CanvasTouchTool; action: SingleAction; minScale: number }
    | { phase: "multitouch"; points: CanvasTouchPoint[]; pair: [number, number]; startPair: [CanvasTouchPoint, CanvasTouchPoint]; viewport: ViewportTransform; origin: { x: number; y: number }; minScale: number }
    | { phase: "blocked"; pointerIds: number[] };

export type CanvasTouchIntent =
    | { type: "select-node"; nodeId: string }
    | { type: "tap-canvas" }
    | { type: "tap-node"; nodeId: string }
    | { type: "tap-connection"; connectionId: string }
    | { type: "start-selection" | "start-pan"; start: { x: number; y: number }; point: { x: number; y: number } }
    | { type: "update-selection" | "update-pan"; point: { x: number; y: number } }
    | { type: "end-selection" | "end-pan"; point: { x: number; y: number } }
    | { type: "cancel-selection" | "cancel-pan" | "cancel-node-drag" | "cancel-connection" | "restore-selection" | "end-multitouch" }
    | { type: "start-node-drag"; nodeId: string; start: { x: number; y: number }; point: { x: number; y: number } }
    | { type: "update-node-drag" | "end-node-drag" | "update-connection" | "end-connection"; point: { x: number; y: number } }
    | { type: "start-connection"; nodeId: string; handleType: "source" | "target"; point: { x: number; y: number } }
    | { type: "open-node-menu"; nodeId: string; point: { x: number; y: number } }
    | { type: "open-connection-menu"; connectionId: string; point: { x: number; y: number } }
    | { type: "start-multitouch" }
    | { type: "update-multitouch"; viewport: ViewportTransform };

export type CanvasTouchGestureEvent =
    | { type: "down"; point: CanvasTouchPoint; target: CanvasTouchTarget; tool: CanvasTouchTool; viewport: ViewportTransform; origin?: { x: number; y: number }; minScale?: number }
    | { type: "move" | "up"; point: CanvasTouchPoint }
    | { type: "long-press"; pointerId: number }
    | { type: "cancel"; pointerId: number }
    | { type: "abort" };

const xy = (point: CanvasTouchPoint) => ({ x: point.x, y: point.y });
const movedPastThreshold = (start: CanvasTouchPoint, current: CanvasTouchPoint) => Math.hypot(current.x - start.x, current.y - start.y) >= CANVAS_TOUCH_DRAG_THRESHOLD;

export function createCanvasTouchGestureState(): CanvasTouchGestureState {
    return { phase: "idle" };
}

function cancelSingle(state: Extract<CanvasTouchGestureState, { phase: "single" }>): CanvasTouchIntent[] {
    const intents: CanvasTouchIntent[] = [];
    if (state.action === "selection") intents.push({ type: "cancel-selection" });
    if (state.action === "pan") intents.push({ type: "cancel-pan" });
    if (state.action === "node-drag") intents.push({ type: "cancel-node-drag" });
    if (state.action === "connection") intents.push({ type: "cancel-connection" });
    if (state.action !== "connection") intents.push({ type: "restore-selection" });
    return intents;
}

function updatePoint(points: CanvasTouchPoint[], next: CanvasTouchPoint) {
    return points.map((point) => point.id === next.id ? next : point);
}

function pointFor(points: CanvasTouchPoint[], pointerId: number) {
    return points.find((point) => point.id === pointerId);
}

function center([a, b]: readonly [{ x: number; y: number }, { x: number; y: number }]) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distance([a, b]: readonly [{ x: number; y: number }, { x: number; y: number }]) {
    return Math.hypot(b.x - a.x, b.y - a.y);
}

export function calculateCanvasPinchViewport(viewport: ViewportTransform, startPair: readonly [{ x: number; y: number }, { x: number; y: number }], currentPair: readonly [{ x: number; y: number }, { x: number; y: number }], origin = { x: 0, y: 0 }, minScale = CANVAS_TOUCH_SCALE_MIN) {
    const startCenter = center(startPair);
    const currentCenter = center(currentPair);
    const startDistance = Math.max(distance(startPair), 1);
    const currentScale = clampCanvasScale(viewport.k, minScale);
    const scale = clampCanvasScale(currentScale * distance(currentPair) / startDistance, minScale);
    const worldX = (startCenter.x - origin.x - viewport.x) / currentScale;
    const worldY = (startCenter.y - origin.y - viewport.y) / currentScale;
    return clampCanvasViewport({ x: currentCenter.x - origin.x - worldX * scale, y: currentCenter.y - origin.y - worldY * scale, k: scale }, minScale);
}

export function reduceCanvasTouchGesture(state: CanvasTouchGestureState, event: CanvasTouchGestureEvent): { state: CanvasTouchGestureState; intents: CanvasTouchIntent[] } {
    if (event.type === "abort") {
        if (state.phase === "single") return { state: { phase: "idle" }, intents: cancelSingle(state) };
        if (state.phase === "multitouch") return { state: { phase: "idle" }, intents: [{ type: "end-multitouch" }] };
        return { state: { phase: "idle" }, intents: [] };
    }

    if (event.type === "down") {
        if (state.phase === "blocked") return { state: { ...state, pointerIds: [...state.pointerIds, event.point.id] }, intents: [] };
        if (state.phase === "multitouch") return { state: { ...state, points: [...state.points, event.point] }, intents: [] };
        if (state.phase === "single") {
            const startPair: [CanvasTouchPoint, CanvasTouchPoint] = [state.current, event.point];
            return {
                state: { phase: "multitouch", points: startPair, pair: [state.pointerId, event.point.id], startPair, viewport: event.viewport, origin: event.origin ?? { x: 0, y: 0 }, minScale: state.minScale },
                intents: [...cancelSingle(state), { type: "start-multitouch" }],
            };
        }
        const intents: CanvasTouchIntent[] = [];
        let action: SingleAction = "pending";
        if (event.target.kind === "node" && (event.target.selected || event.tool === "select")) intents.push({ type: "select-node", nodeId: event.target.nodeId });
        if (event.target.kind === "handle") {
            action = "connection";
            intents.push({ type: "start-connection", nodeId: event.target.nodeId, handleType: event.target.handleType, point: xy(event.point) });
        }
        return { state: { phase: "single", pointerId: event.point.id, start: event.point, current: event.point, target: event.target, tool: event.tool, action, minScale: event.minScale ?? CANVAS_TOUCH_SCALE_MIN }, intents };
    }

    if (event.type === "cancel") {
        if (state.phase === "single" && state.pointerId === event.pointerId) return { state: { phase: "idle" }, intents: cancelSingle(state) };
        if (state.phase === "multitouch") {
            const remainingPoints = state.points.filter((point) => point.id !== event.pointerId);
            if (!state.pair.includes(event.pointerId)) return { state: { ...state, points: remainingPoints }, intents: [] };
            const remaining = remainingPoints.map((point) => point.id);
            return { state: remaining.length ? { phase: "blocked", pointerIds: remaining } : { phase: "idle" }, intents: [{ type: "end-multitouch" }] };
        }
        if (state.phase === "blocked") {
            const pointerIds = state.pointerIds.filter((id) => id !== event.pointerId);
            return { state: pointerIds.length ? { phase: "blocked", pointerIds } : { phase: "idle" }, intents: [] };
        }
        return { state, intents: [] };
    }

    if (event.type === "long-press") {
        if (state.phase !== "single" || state.pointerId !== event.pointerId || state.action !== "pending") return { state, intents: [] };
        if (state.target.kind === "node") return { state: { ...state, action: "long-press" }, intents: [{ type: "open-node-menu", nodeId: state.target.nodeId, point: xy(state.current) }] };
        if (state.target.kind === "connection") return { state: { ...state, action: "long-press" }, intents: [{ type: "open-connection-menu", connectionId: state.target.connectionId, point: xy(state.current) }] };
        return { state, intents: [] };
    }

    if (state.phase === "blocked") {
        if (event.type !== "up") return { state, intents: [] };
        const pointerIds = state.pointerIds.filter((id) => id !== event.point.id);
        return { state: pointerIds.length ? { phase: "blocked", pointerIds } : { phase: "idle" }, intents: [] };
    }

    if (state.phase === "multitouch") {
        if (event.type === "up") {
            const remaining = state.points.filter((point) => point.id !== event.point.id);
            if (!state.pair.includes(event.point.id)) return { state: { ...state, points: remaining }, intents: [] };
            return { state: remaining.length ? { phase: "blocked", pointerIds: remaining.map((point) => point.id) } : { phase: "idle" }, intents: [{ type: "end-multitouch" }] };
        }
        const points = updatePoint(state.points, event.point);
        if (!state.pair.includes(event.point.id)) return { state: { ...state, points }, intents: [] };
        const a = pointFor(points, state.pair[0]);
        const b = pointFor(points, state.pair[1]);
        if (!a || !b) return { state: { phase: "blocked", pointerIds: points.map((point) => point.id) }, intents: [{ type: "end-multitouch" }] };
        return { state: { ...state, points }, intents: [{ type: "update-multitouch", viewport: calculateCanvasPinchViewport(state.viewport, state.startPair, [a, b], state.origin, state.minScale) }] };
    }

    if (state.phase !== "single" || event.point.id !== state.pointerId) return { state, intents: [] };
    if (event.type === "up") {
        const point = xy(event.point);
        if (state.action === "selection") return { state: { phase: "idle" }, intents: [{ type: "end-selection", point }] };
        if (state.action === "pan") return { state: { phase: "idle" }, intents: [{ type: "end-pan", point }] };
        if (state.action === "node-drag") return { state: { phase: "idle" }, intents: [{ type: "end-node-drag", point }] };
        if (state.action === "connection") return { state: { phase: "idle" }, intents: [{ type: "end-connection", point }] };
        if (state.action === "long-press" || state.action === "blocked") return { state: { phase: "idle" }, intents: [] };
        if (state.target.kind === "canvas") return { state: { phase: "idle" }, intents: [{ type: "tap-canvas" }] };
        if (state.target.kind === "node") {
            const intents: CanvasTouchIntent[] = [];
            if (state.tool === "pan" && !state.target.selected) intents.push({ type: "select-node", nodeId: state.target.nodeId });
            intents.push({ type: "tap-node", nodeId: state.target.nodeId });
            return { state: { phase: "idle" }, intents };
        }
        if (state.target.kind === "connection") return { state: { phase: "idle" }, intents: [{ type: "tap-connection", connectionId: state.target.connectionId }] };
        return { state: { phase: "idle" }, intents: [] };
    }

    const nextState = { ...state, current: event.point };
    if (state.action === "selection") return { state: nextState, intents: [{ type: "update-selection", point: xy(event.point) }] };
    if (state.action === "pan") return { state: nextState, intents: [{ type: "update-pan", point: xy(event.point) }] };
    if (state.action === "node-drag") return { state: nextState, intents: [{ type: "update-node-drag", point: xy(event.point) }] };
    if (state.action === "connection") return { state: nextState, intents: [{ type: "update-connection", point: xy(event.point) }] };
    if (state.action !== "pending" || !movedPastThreshold(state.start, event.point)) return { state: nextState, intents: [] };

    const start = xy(state.start);
    const point = xy(event.point);
    if (state.target.kind === "node") {
        if (state.target.selected) return { state: { ...nextState, action: "node-drag" }, intents: [{ type: "start-node-drag", nodeId: state.target.nodeId, start, point }] };
        if (state.tool === "pan") return { state: { ...nextState, action: "pan" }, intents: [{ type: "start-pan", start, point }] };
        return { state: { ...nextState, action: "blocked" }, intents: [] };
    }
    if (state.tool === "pan") return { state: { ...nextState, action: "pan" }, intents: [{ type: "start-pan", start, point }] };
    return { state: { ...nextState, action: "selection" }, intents: [{ type: "start-selection", start, point }] };
}

export type CompatibleMouseSuppression = { x: number; y: number; until: number };

export function createCompatibleMouseSuppression(point: { x: number; y: number }, now: number): CompatibleMouseSuppression {
    return { ...point, until: now + 750 };
}

export function shouldSuppressCompatibleMouse(suppression: CompatibleMouseSuppression | null, event: { x: number; y: number; button: number; firesTouchEvents?: boolean }, now: number) {
    if (!suppression || event.button !== 0 || now > suppression.until) return false;
    if (event.firesTouchEvents !== undefined) return event.firesTouchEvents;
    return Math.hypot(event.x - suppression.x, event.y - suppression.y) <= 32;
}
