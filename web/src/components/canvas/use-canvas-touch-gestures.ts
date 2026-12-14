import { useEffect, useLayoutEffect, useRef } from "react";

import {
    CANVAS_TOUCH_LONG_PRESS_MS,
    createCanvasTouchGestureState,
    createCompatibleMouseSuppression,
    reduceCanvasTouchGesture,
    shouldSuppressCompatibleMouse,
    isCanvasDoubleTap,
    type CanvasTouchGestureEvent,
    type CanvasTouchIntent,
    type CanvasTouchPoint,
    type CanvasTouchTarget,
    type CanvasTouchTool,
    type CompatibleMouseSuppression,
} from "@/lib/canvas/canvas-touch-gesture";
import { CANVAS_TOUCH_SCALE_MIN, clampCanvasViewport } from "@/lib/canvas/canvas-viewport";
import type { Position, ViewportTransform } from "@/types/canvas";

// Leave single-finger native controls and resize handles to their existing owner.
const NATIVE_TOUCH_SELECTOR = '[data-canvas-no-zoom], [data-resize-corner], [data-node-history-panel], [role="dialog"], [role="menu"], [role="tooltip"], .ant-select-dropdown, .ant-popover, .ant-modal-root, button, input, textarea, select, [contenteditable="true"]';
const NATIVE_NAVIGATION_SELECTOR = "[data-canvas-native-navigation]";
const PINCH_NATIVE_SELECTOR = "video[data-canvas-video], [data-canvas-touch-video-controls], [data-resize-corner], [data-canvas-node-title]";

type CanvasTouchSelectionSnapshot = { nodeIds: string[]; panelNodeId: string | null };
export type CanvasTouchGestureHandlers = {
    onMultitouchChange?: (active: boolean) => void;
    enabled?: boolean;
    getSelectionSnapshot: () => CanvasTouchSelectionSnapshot;
    restoreSelection: (snapshot: CanvasTouchSelectionSnapshot) => void;
    isNodeSelected: (nodeId: string) => boolean;
    resolveConnectionAtPoint?: (point: Position) => string | null;
    selectNode: (nodeId: string) => void;
    tapNode: (nodeId: string) => void;
    deselectCanvas: () => void;
    selectConnection: (connectionId: string) => void;
    startSelection: (start: Position, point: Position) => void;
    updateSelection: (point: Position) => void;
    endSelection: (point: Position) => void;
    cancelSelection: () => void;
    startNodeDrag: (nodeId: string, start: Position, point: Position) => void;
    updateNodeDrag: (point: Position) => void;
    endNodeDrag: (point: Position) => void;
    cancelNodeDrag: () => void;
    startConnection: (nodeId: string, handleType: "source" | "target", point: Position) => void;
    updateConnection: (point: Position) => void;
    endConnection: (point: Position) => void;
    cancelConnection: () => void;
    openNodeMenu: (nodeId: string, point: Position) => void;
    openConnectionMenu: (connectionId: string, point: Position) => void;
};

type CanvasTouchGestureOptions = {
    containerRef: React.RefObject<HTMLDivElement | null>;
    tool: CanvasTouchTool;
    viewport: ViewportTransform;
    onViewportChange: (viewport: ViewportTransform) => void;
    handlers?: CanvasTouchGestureHandlers;
    onCanvasDoubleTap?: (point: Position) => void;
    isExternalGestureActive?: () => boolean;
    cancelExternalGesture?: () => void;
    minScale?: number;
    onZoomActivity?: () => void;
};

function eventPoint(event: PointerEvent): CanvasTouchPoint {
    return { id: event.pointerId, x: event.clientX, y: event.clientY };
}

function stopHandledEvent(event: Event) {
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
}

function resolveTouchTarget(event: Pick<PointerEvent, "target" | "clientX" | "clientY">, container: HTMLElement, handlers: CanvasTouchGestureHandlers): CanvasTouchTarget | null {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return null;
    if (target.closest(NATIVE_NAVIGATION_SELECTOR)) return null;
    const handle = target.closest<HTMLElement>("[data-canvas-connection-handle]");
    const nodeId = handle?.dataset.canvasConnectionNodeId;
    const handleType = handle?.dataset.canvasConnectionHandleType;
    if (nodeId && (handleType === "source" || handleType === "target")) return { kind: "handle", nodeId, handleType };
    if (!target.closest("[data-canvas-node-drag-handle]") && target.closest(NATIVE_TOUCH_SELECTOR)) return null;
    const node = target.closest<HTMLElement>("[data-node-id]");
    if (node?.dataset.nodeId) return { kind: "node", nodeId: node.dataset.nodeId, selected: handlers.isNodeSelected(node.dataset.nodeId) };
    const point = { x: event.clientX, y: event.clientY };
    const resolvedConnection = handlers.resolveConnectionAtPoint?.(point);
    const connection = target.closest<HTMLElement>("[data-connection-id]")?.dataset.connectionId;
    if (resolvedConnection || connection) return { kind: "connection", connectionId: resolvedConnection || connection! };
    return container.contains(target) ? { kind: "canvas" } : null;
}

export function useCanvasTouchGestures({ containerRef, tool, viewport, onViewportChange, handlers, onCanvasDoubleTap, isExternalGestureActive, cancelExternalGesture, minScale = CANVAS_TOUCH_SCALE_MIN, onZoomActivity }: CanvasTouchGestureOptions) {
    const optionsRef = useRef({ tool, viewport, onViewportChange, handlers, onCanvasDoubleTap, isExternalGestureActive, cancelExternalGesture, minScale, onZoomActivity });
    const viewportRef = useRef(viewport);
    const pointerDownRef = useRef<(event: PointerEvent) => void>(() => {});
    useLayoutEffect(() => {
        optionsRef.current = { tool, viewport, onViewportChange, handlers, onCanvasDoubleTap, isExternalGestureActive, cancelExternalGesture, minScale, onZoomActivity };
        viewportRef.current = viewport;
    }, [handlers, onViewportChange, tool, viewport, onCanvasDoubleTap, isExternalGestureActive, cancelExternalGesture, minScale, onZoomActivity]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const ownerWindow = container.ownerDocument.defaultView || window;
        let state = createCanvasTouchGestureState();
        let selectionSnapshot: CanvasTouchSelectionSnapshot | null = null;
        let longPressTimer: ReturnType<typeof setTimeout> | null = null;
        let suppression: CompatibleMouseSuppression | null = null;
        let frame: number | null = null;
        let pendingFrame: (() => void) | null = null;
        let panStart: { point: Position; viewport: ViewportTransform } | null = null;
        let lastCanvasTap: { x: number; y: number; time: number } | null = null;
        let dismissingInput = false;
        // Observe native media, resize and title controls without cancelling a tap.
        // Only a second canvas/video finger transfers it to the existing pinch owner.
        let nativeTouch: CanvasTouchPoint | null = null;
        const fallbackTouches = new Map<number, CanvasTouchPoint>();
        const capturedPointers = new Set<number>();
        const tracksPointer = (pointerId: number) => {
            if (state.phase === "single") return state.pointerId === pointerId;
            if (state.phase === "multitouch") return state.points.some((point) => point.id === pointerId);
            if (state.phase === "blocked") return state.pointerIds.includes(pointerId);
            return false;
        };

        const clearLongPress = () => {
            if (longPressTimer !== null) clearTimeout(longPressTimer);
            longPressTimer = null;
        };
        const flushFrame = (run = true) => {
            if (frame !== null) cancelAnimationFrame(frame);
            frame = null;
            const pending = pendingFrame;
            pendingFrame = null;
            if (run) pending?.();
        };
        const scheduleFrame = (callback: () => void) => {
            pendingFrame = callback;
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                const pending = pendingFrame;
                pendingFrame = null;
                pending?.();
            });
        };
        const changeViewport = (next: ViewportTransform) => {
            const clamped = clampCanvasViewport(next, optionsRef.current.minScale);
            viewportRef.current = clamped;
            optionsRef.current.onViewportChange(clamped);
        };
        const updatePan = (point: Position) => {
            if (!panStart) return;
            changeViewport({ x: panStart.viewport.x + point.x - panStart.point.x, y: panStart.viewport.y + point.y - panStart.point.y, k: panStart.viewport.k });
        };

        const applyIntent = (intent: CanvasTouchIntent) => {
            const current = optionsRef.current.handlers;
            if (!current) return;
            switch (intent.type) {
                case "select-node": current.selectNode(intent.nodeId); break;
                case "tap-canvas": current.deselectCanvas(); break;
                case "tap-node": current.tapNode(intent.nodeId); break;
                case "tap-connection": current.selectConnection(intent.connectionId); break;
                case "start-selection": current.startSelection(intent.start, intent.point); break;
                case "update-selection": current.updateSelection(intent.point); break;
                case "end-selection": current.endSelection(intent.point); break;
                case "cancel-selection": current.cancelSelection(); break;
                case "start-node-drag": current.startNodeDrag(intent.nodeId, intent.start, intent.point); break;
                case "update-node-drag": current.updateNodeDrag(intent.point); break;
                case "end-node-drag": current.endNodeDrag(intent.point); break;
                case "cancel-node-drag": current.cancelNodeDrag(); break;
                case "start-connection": current.startConnection(intent.nodeId, intent.handleType, intent.point); break;
                case "update-connection": current.updateConnection(intent.point); break;
                case "end-connection": current.endConnection(intent.point); break;
                case "cancel-connection": current.cancelConnection(); break;
                case "open-node-menu": current.openNodeMenu(intent.nodeId, intent.point); break;
                case "open-connection-menu": current.openConnectionMenu(intent.connectionId, intent.point); break;
                case "restore-selection": if (selectionSnapshot) current.restoreSelection(selectionSnapshot); break;
                case "start-pan":
                    panStart = { point: intent.start, viewport: viewportRef.current };
                    updatePan(intent.point);
                    break;
                case "update-pan": updatePan(intent.point); break;
                case "end-pan": updatePan(intent.point); panStart = null; break;
                case "cancel-pan": panStart = null; break;
                case "update-multitouch": optionsRef.current.onZoomActivity?.(); changeViewport(intent.viewport); break;
                case "start-multitouch": panStart = null; current.onMultitouchChange?.(true); break;
                case "end-multitouch": current.onMultitouchChange?.(false); break;
            }
        };
        const applyIntents = (intents: CanvasTouchIntent[]) => {
            for (const intent of intents) {
                if (intent.type.startsWith("update-")) scheduleFrame(() => applyIntent(intent));
                else {
                    if (intent.type.startsWith("end-") || intent.type.startsWith("cancel-")) flushFrame(intent.type.startsWith("end-"));
                    applyIntent(intent);
                }
            }
        };
        const dispatch = (event: CanvasTouchGestureEvent) => {
            const result = reduceCanvasTouchGesture(state, event);
            state = result.state;
            applyIntents(result.intents);
        };
        const gestureIsIdle = () => state.phase === "idle";

        const armLongPress = (pointerId: number) => {
            clearLongPress();
            longPressTimer = setTimeout(() => {
                longPressTimer = null;
                dispatch({ type: "long-press", pointerId });
            }, CANVAS_TOUCH_LONG_PRESS_MS);
        };
        const suppressMouse = (event: MouseEvent | PointerEvent) => {
            const sourceCapabilities = (event as MouseEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities;
            if (!shouldSuppressCompatibleMouse(suppression, { x: event.clientX, y: event.clientY, button: event.button, firesTouchEvents: sourceCapabilities?.firesTouchEvents }, performance.now())) return false;
            stopHandledEvent(event);
            return true;
        };
        const handlePointerDown = (event: PointerEvent) => {
            if (!(event.target instanceof Node) || !container.contains(event.target)) return;
            if (event.pointerType === "mouse") {
                suppressMouse(event);
                return;
            }
            if (event.pointerType !== "touch") return;
            // A new primary contact cannot continue an old resize. Its native
            // terminal event may have been consumed before the resize owner saw it.
            if (event.isPrimary && optionsRef.current.isExternalGestureActive?.()) optionsRef.current.cancelExternalGesture?.();
            // A fresh primary pointer cannot belong to an unfinished old touch.
            // Recover if a native player/OS consumed its terminal event.
            if (event.isPrimary && !tracksPointer(event.pointerId) && state.phase !== "idle") abortGesture();
            if (event.isPrimary && fallbackTouches.size) abortGesture();
            if (fallbackTouches.size) { stopHandledEvent(event); return; }
            if (event.isPrimary && nativeTouch?.id !== event.pointerId) nativeTouch = null;
            const currentHandlers = optionsRef.current.handlers;
            if (!currentHandlers || currentHandlers.enabled === false) return;
            let target = resolveTouchTarget(event, container, currentHandlers);
            const nativeTarget = event.target instanceof Element && !event.target.closest('input, textarea, [contenteditable="true"]') && event.target.closest(PINCH_NATIVE_SELECTOR);
            if (!target && nativeTarget) {
                if (state.phase === "idle" && !nativeTouch) {
                    nativeTouch = eventPoint(event);
                    selectionSnapshot = currentHandlers.getSelectionSnapshot();
                    suppression = null;
                    lastCanvasTap = null;
                    return;
                }
                target = { kind: "canvas" };
            }
            if (target?.kind !== "canvas" || state.phase !== "idle") lastCanvasTap = null;
            if (!target) {
                if (state.phase === "idle") suppression = null;
                return;
            }
            if (optionsRef.current.isExternalGestureActive?.()) {
                if (!nativeTouch || !optionsRef.current.cancelExternalGesture) { stopHandledEvent(event); return; }
                optionsRef.current.cancelExternalGesture();
            }
            stopHandledEvent(event);
            if (event.target instanceof Element && (event.target.closest("[data-canvas-node-drag-handle]") || target.kind === "canvas")) container.focus({ preventScroll: true });
            suppression = createCompatibleMouseSuppression({ x: event.clientX, y: event.clientY }, performance.now());
            if (state.phase === "idle" && !nativeTouch) selectionSnapshot = currentHandlers.getSelectionSnapshot();
            clearLongPress();
            try {
                container.setPointerCapture(event.pointerId);
                capturedPointers.add(event.pointerId);
            } catch {
                // The document-level listeners still finish the sequence if capture is unavailable.
            }
            const rect = container.getBoundingClientRect();
            if (nativeTouch && state.phase === "idle") {
                try { container.setPointerCapture(nativeTouch.id); capturedPointers.add(nativeTouch.id); } catch { /* window listeners finish the pinch */ }
                dispatch({ type: "down", point: nativeTouch, target: { kind: "canvas" }, tool: optionsRef.current.tool, viewport: viewportRef.current, origin: { x: rect.left, y: rect.top }, minScale: optionsRef.current.minScale });
                nativeTouch = null;
            }
            dispatch({ type: "down", point: eventPoint(event), target, tool: optionsRef.current.tool, viewport: viewportRef.current, origin: { x: rect.left, y: rect.top }, minScale: optionsRef.current.minScale });
            if (state.phase === "single" && (target.kind === "node" || target.kind === "connection")) armLongPress(event.pointerId);
        };
        const handlePointerMove = (event: PointerEvent) => {
            if (event.pointerType === "touch" && nativeTouch?.id === event.pointerId) nativeTouch = eventPoint(event);
            if (event.pointerType !== "touch" || !tracksPointer(event.pointerId)) return;
            stopHandledEvent(event);
            suppression = createCompatibleMouseSuppression({ x: event.clientX, y: event.clientY }, performance.now());
            const beforeAction = state.phase === "single" ? state.action : null;
            dispatch({ type: "move", point: eventPoint(event) });
            if (beforeAction === "pending" && state.phase === "single" && state.action !== "pending") clearLongPress();
        };
        const releasePointer = (pointerId: number) => {
            if (!capturedPointers.delete(pointerId)) return;
            try {
                if (container.hasPointerCapture(pointerId)) container.releasePointerCapture(pointerId);
            } catch {
                // Capture may already be released by the browser.
            }
        };
        const handlePointerUp = (event: PointerEvent) => {
            if (nativeTouch?.id === event.pointerId) nativeTouch = null;
            if (event.pointerType !== "touch" || !tracksPointer(event.pointerId)) return;
            stopHandledEvent(event);
            clearLongPress();
            suppression = createCompatibleMouseSuppression({ x: event.clientX, y: event.clientY }, performance.now());
            const canvasTap = state.phase === "single" && state.action === "pending" && state.target.kind === "canvas";
            dispatch({ type: "up", point: eventPoint(event) });
            if (canvasTap && !dismissingInput) {
                const point = { x: event.clientX, y: event.clientY, time: performance.now() };
                if (isCanvasDoubleTap(lastCanvasTap, point)) {
                    lastCanvasTap = null;
                    optionsRef.current.onCanvasDoubleTap?.(point);
                } else lastCanvasTap = point;
            } else lastCanvasTap = null;
            dismissingInput = false;
            releasePointer(event.pointerId);
            if (gestureIsIdle()) selectionSnapshot = null;
        };
        const handlePointerCancel = (event: PointerEvent) => {
            if (nativeTouch?.id === event.pointerId) nativeTouch = null;
            if (event.pointerType !== "touch" || !tracksPointer(event.pointerId)) return;
            stopHandledEvent(event);
            clearLongPress();
            flushFrame(false);
            dispatch({ type: "cancel", pointerId: event.pointerId });
            releasePointer(event.pointerId);
            if (gestureIsIdle()) selectionSnapshot = null;
        };
        const abortGesture = () => {
            nativeTouch = null;
            fallbackTouches.clear();
            lastCanvasTap = null;
            dismissingInput = false;
            clearLongPress();
            flushFrame(false);
            dispatch({ type: "abort" });
            for (const pointerId of [...capturedPointers]) releasePointer(pointerId);
            selectionSnapshot = null;
        };
        const clearSuppressionForExternalTouch = (event: PointerEvent) => {
            if (event.pointerType === "touch") {
                const focused = container.ownerDocument.activeElement;
                dismissingInput = focused instanceof Element && focused.matches('input, textarea, [contenteditable="true"]');
                if (dismissingInput || !container.contains(event.target as Node)) lastCanvasTap = null;
            }
            if (event.pointerType === "touch" && !container.contains(event.target as Node)) suppression = null;
        };
        const handleMouseCompatibility = (event: MouseEvent) => { suppressMouse(event); };
        const reconcileFallbackContacts = (event: TouchEvent) => {
            // Native UI may consume touchend too. Every TouchList is a complete
            // active-contact snapshot; do not keep a departed "second finger".
            if (!fallbackTouches.size) return;
            const remaining = new Set(Array.from(event.touches, touch => touch.identifier));
            for (const [id, point] of fallbackTouches) {
                if (remaining.has(id)) continue;
                suppression = createCompatibleMouseSuppression(point, performance.now());
                dispatch(event.type === "touchcancel" ? { type: "cancel", pointerId: point.id } : { type: "up", point });
                fallbackTouches.delete(id);
            }
        };

        const isFallbackPinchTouch = (touch: Touch, current: CanvasTouchGestureHandlers) => {
            const target = touch.target instanceof Element ? touch.target : null;
            if (!target) return false;
            const video = target.closest<HTMLVideoElement>("video[data-canvas-video]");
            // Native controls may replace their player before the second touch;
            // its old target still belongs to this canvas only if its node lives.
            if (video && (container.contains(video) || (!video.isConnected && Boolean(container.querySelector(`[data-node-id="${CSS.escape(video.dataset.canvasVideo!)}"]`))))) return true;
            return container.contains(target)
                && !target.closest('input, textarea, [contenteditable="true"]')
                && Boolean(target.closest(PINCH_NATIVE_SELECTOR) || resolveTouchTarget(touch, container, current));
        };

        // Native UI can consume/cancel the pointer stream while Touch Events
        // still describe both contacts. Adapt eligible canvas touches into the
        // SAME reducer; single-finger controls remain with their existing owner.
        const beginFallbackPinch = (event: TouchEvent) => {
            if (event.touches.length < 2 || state.phase === "multitouch" && !fallbackTouches.size) return;
            const current = optionsRef.current.handlers;
            if (!current || current.enabled === false) return;
            const touches = Array.from(event.touches);
            if (!fallbackTouches.size || state.phase === "blocked") {
                if (!touches.every(touch => isFallbackPinchTouch(touch, current))) return;
                if (optionsRef.current.isExternalGestureActive?.()) {
                    if (!optionsRef.current.cancelExternalGesture) return;
                    optionsRef.current.cancelExternalGesture();
                }
                const originalSelection = selectionSnapshot;
                // A native player's final release AND next primary down can
                // both be hidden, with touch identifiers reused. Two verified
                // live canvas contacts are sufficient to start a new pinch;
                // never require an unobservable all-up event to unlock it.
                // One remaining contact still cannot drag, tap or select.
                abortGesture();
                selectionSnapshot = originalSelection || current.getSelectionSnapshot();
            }
            stopHandledEvent(event);
            const rect = container.getBoundingClientRect();
            for (const touch of touches) {
                if (fallbackTouches.has(touch.identifier)) continue;
                // Negative ids keep this adapter distinct from live pointer ids.
                const point = { id: -touch.identifier - 1, x: touch.clientX, y: touch.clientY };
                fallbackTouches.set(touch.identifier, point);
                suppression = createCompatibleMouseSuppression(point, performance.now());
                dispatch({ type: "down", point, target: { kind: "canvas" }, tool: optionsRef.current.tool, viewport: viewportRef.current, origin: { x: rect.left, y: rect.top }, minScale: optionsRef.current.minScale });
            }
        };
        const handleFallbackTouchStart = (event: TouchEvent) => {
            reconcileFallbackContacts(event);
            beginFallbackPinch(event);
        };
        const handleFallbackTouchMove = (event: TouchEvent) => {
            // Some native buttons consume the SECOND touchstart too. The next
            // touchmove from the first finger still carries the complete pair.
            reconcileFallbackContacts(event);
            if (!fallbackTouches.size || state.phase === "blocked") beginFallbackPinch(event);
            if (!fallbackTouches.size) return;
            stopHandledEvent(event);
            for (const touch of Array.from(event.touches)) {
                const previous = fallbackTouches.get(touch.identifier);
                if (!previous) continue;
                const point = { id: previous.id, x: touch.clientX, y: touch.clientY };
                fallbackTouches.set(touch.identifier, point);
                suppression = createCompatibleMouseSuppression(point, performance.now());
                dispatch({ type: "move", point });
            }
        };
        const handleTouchEnd = (event: TouchEvent) => {
            if (fallbackTouches.size) stopHandledEvent(event);
            reconcileFallbackContacts(event);
            if (!event.touches.length) {
                // Touch Events are an independent terminal signal. A missing
                // pointerup must not leave a draft or external resize owner locked.
                if (!gestureIsIdle() || nativeTouch) abortGesture();
                if (optionsRef.current.isExternalGestureActive?.()) optionsRef.current.cancelExternalGesture?.();
                selectionSnapshot = null;
            }
        };

        // The canvas React capture calls this before node capture. Document
        // observers still see pointerdown; we do not create a second down path.
        pointerDownRef.current = handlePointerDown;
        ownerWindow.addEventListener("pointerdown", clearSuppressionForExternalTouch, true);
        ownerWindow.addEventListener("touchstart", handleFallbackTouchStart, { capture: true, passive: false });
        ownerWindow.addEventListener("touchmove", handleFallbackTouchMove, { capture: true, passive: false });
        ownerWindow.addEventListener("touchend", handleTouchEnd, true);
        ownerWindow.addEventListener("touchcancel", handleTouchEnd, true);
        // A touch can select a node and reveal a toolbar before its compatible click fires.
        // The click is then retargeted to that toolbar, which can sit outside the canvas container.
        // Capture it on the owner window so the existing short-lived, coordinate-bound suppression
        // also covers those canvas controls without affecting a later real mouse click.
        ownerWindow.addEventListener("mousedown", handleMouseCompatibility, true);
        ownerWindow.addEventListener("click", handleMouseCompatibility, true);
        ownerWindow.addEventListener("dblclick", handleMouseCompatibility, true);
        ownerWindow.addEventListener("pointermove", handlePointerMove, true);
        ownerWindow.addEventListener("pointerup", handlePointerUp, true);
        ownerWindow.addEventListener("pointercancel", handlePointerCancel, true);
        ownerWindow.addEventListener("blur", abortGesture);
        ownerWindow.addEventListener("orientationchange", abortGesture);
        return () => {
            abortGesture();
            pointerDownRef.current = () => {};
            ownerWindow.removeEventListener("touchstart", handleFallbackTouchStart, true);
            ownerWindow.removeEventListener("touchmove", handleFallbackTouchMove, true);
            ownerWindow.removeEventListener("touchend", handleTouchEnd, true);
            ownerWindow.removeEventListener("touchcancel", handleTouchEnd, true);
            ownerWindow.removeEventListener("pointerdown", clearSuppressionForExternalTouch, true);
            ownerWindow.removeEventListener("mousedown", handleMouseCompatibility, true);
            ownerWindow.removeEventListener("click", handleMouseCompatibility, true);
            ownerWindow.removeEventListener("dblclick", handleMouseCompatibility, true);
            ownerWindow.removeEventListener("pointermove", handlePointerMove, true);
            ownerWindow.removeEventListener("pointerup", handlePointerUp, true);
            ownerWindow.removeEventListener("pointercancel", handlePointerCancel, true);
            ownerWindow.removeEventListener("blur", abortGesture);
            ownerWindow.removeEventListener("orientationchange", abortGesture);
        };
    }, [containerRef]);
    return (event: React.PointerEvent<HTMLDivElement>) => {
        pointerDownRef.current(event.nativeEvent);
        if (event.nativeEvent.cancelBubble) event.stopPropagation();
    };
}
