export const CANVAS_MOUSE_DRAG_THRESHOLD = 6;

const CANVAS_NODE_MEDIA_CONTROL_SELECTOR = ["video[controls]", "audio[controls]", "[data-canvas-media-control]"].join(",");

const CANVAS_NODE_ISOLATED_CONTROL_SELECTOR = [
    "button",
    "input",
    "textarea",
    "select",
    "option",
    "label",
    "a[href]",
    "[contenteditable='true']",
    "[role='button']",
    "[role='slider']",
    "[data-canvas-node-control]",
    "[data-resize-corner]",
    "[data-canvas-node-prompt-panel]",
    "[data-node-history-trigger]",
    "[data-node-history-panel]",
    ".ant-modal-root",
].join(",");

type Point = { x: number; y: number };

export type CanvasNodePointerGesture = { phase: "idle" } | { phase: "pending" | "dragging"; start: Point };

export type CanvasNodePointerGestureEvent = { type: "move"; point: Point } | { type: "up" } | { type: "cancel" };

export type CanvasNodePointerIntent = "pending" | "activate-node" | "start-drag" | "update-drag" | "end-drag" | "cancel-pending" | "cancel-drag" | "ignore";

export type CanvasNodePointerTarget = "surface" | "media-control" | "isolated-control";

export function classifyCanvasNodePointerTarget(target: EventTarget | null): CanvasNodePointerTarget {
    const element = target instanceof Element ? target : null;
    if (element?.closest(CANVAS_NODE_MEDIA_CONTROL_SELECTOR)) return "media-control";
    if (element?.closest(CANVAS_NODE_ISOLATED_CONTROL_SELECTOR)) return "isolated-control";
    return "surface";
}

export function createCanvasNodePointerGesture(start: Point): CanvasNodePointerGesture {
    return { phase: "pending", start };
}

export function reduceCanvasNodePointerGesture(state: CanvasNodePointerGesture, event: CanvasNodePointerGestureEvent): { state: CanvasNodePointerGesture; intent: CanvasNodePointerIntent } {
    if (state.phase === "idle") return { state, intent: "ignore" };

    if (event.type === "cancel") {
        return {
            state: { phase: "idle" },
            intent: state.phase === "dragging" ? "cancel-drag" : "cancel-pending",
        };
    }

    if (event.type === "up") {
        return {
            state: { phase: "idle" },
            intent: state.phase === "dragging" ? "end-drag" : "activate-node",
        };
    }

    if (state.phase === "dragging") return { state, intent: "update-drag" };
    if (Math.hypot(event.point.x - state.start.x, event.point.y - state.start.y) < CANVAS_MOUSE_DRAG_THRESHOLD) {
        return { state, intent: "pending" };
    }
    return { state: { ...state, phase: "dragging" }, intent: "start-drag" };
}
