import { useEffect, useRef, type RefObject } from "react";

import { CANVAS_SCALE_MIN, zoomCanvasAtPoint } from "@/lib/canvas/canvas-viewport";
import type { ViewportTransform } from "@/types/canvas";

const SCROLLABLE_UI = "[data-canvas-wheel-capture],[data-canvas-no-zoom],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown";
const CONTROL_WHEEL_IGNORE_SELECTOR = '[data-canvas-wheel-capture], [data-canvas-side-panel], .ant-modal-root, .ant-modal, [aria-modal="true"]';

export function shouldIgnoreCanvasControlWheel(
    target: EventTarget | null,
    containerRect: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
    clientX: number,
    clientY: number,
) {
    if (target instanceof Element && target.closest(CONTROL_WHEEL_IGNORE_SELECTOR)) return true;
    return clientX < containerRect.left || clientX >= containerRect.right || clientY < containerRect.top || clientY >= containerRect.bottom;
}

export function useCanvasWheelZoom(
    containerRef: RefObject<HTMLDivElement | null>,
    workspaceRef: RefObject<HTMLElement | null> | undefined,
    viewport: ViewportTransform,
    onViewportChange: (viewport: ViewportTransform) => void,
    minScale = CANVAS_SCALE_MIN,
    onZoomActivity?: () => void,
) {
    const latest = useRef({ viewport, onViewportChange, minScale, onZoomActivity });
    latest.current = { viewport, onViewportChange, minScale, onZoomActivity };

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        let rafId: number | null = null;
        let pendingViewport: ViewportTransform | null = null;
        const scheduleViewportCommit = (next: ViewportTransform) => {
            latest.current.viewport = next;
            pendingViewport = next;
            if (rafId !== null) return;
            rafId = requestAnimationFrame(() => {
                rafId = null;
                const target = pendingViewport;
                pendingViewport = null;
                if (target) latest.current.onViewportChange(target);
            });
        };

        const zoom = (event: WheelEvent) => {
            event.preventDefault();
            latest.current.onZoomActivity?.();
            const rect = container.getBoundingClientRect();
            // Wheel deltas can use pixels, lines, or pages. Keep the same zoom speed across devices.
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
            const next = zoomCanvasAtPoint(latest.current.viewport, { x: event.clientX - rect.left, y: event.clientY - rect.top }, event.deltaY * unit, latest.current.minScale);
            scheduleViewportCommit(next);
        };

        const handleControlWheel = (event: WheelEvent) => {
            if (!event.ctrlKey) return;
            if (shouldIgnoreCanvasControlWheel(event.target, container.getBoundingClientRect(), event.clientX, event.clientY)) return;
            // Capture before editors and portalled controls can stop bubbling or trigger browser zoom.
            zoom(event);
            event.stopPropagation();
        };
        const handleCanvasWheel = (event: WheelEvent) => {
            if (event.ctrlKey || event.defaultPrevented) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest(SCROLLABLE_UI)) return;
            event.preventDefault();
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.getBoundingClientRect().height : 1;
            const next = { ...latest.current.viewport, x: latest.current.viewport.x - event.deltaX * unit, y: latest.current.viewport.y - event.deltaY * unit };
            scheduleViewportCommit(next);
        };

        document.addEventListener("wheel", handleControlWheel, { capture: true, passive: false });
        container.addEventListener("wheel", handleCanvasWheel, { passive: false });
        return () => {
            if (rafId !== null) cancelAnimationFrame(rafId);
            document.removeEventListener("wheel", handleControlWheel, true);
            container.removeEventListener("wheel", handleCanvasWheel);
        };
    }, [containerRef, workspaceRef]);
}
