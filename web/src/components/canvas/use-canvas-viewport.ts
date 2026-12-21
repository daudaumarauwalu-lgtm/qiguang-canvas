import { useCallback, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { canvasContentMinScale, clampCanvasViewport } from "@/lib/canvas/canvas-viewport";
import { observeCanvasViewport, type CanvasViewportSession, type CanvasViewportReason } from "@/lib/canvas/canvas-viewport-session";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";

// Owns the rendered view, not persistence. Layout changes never issue view commands.
export function useCanvasViewport(nodes: readonly CanvasNodeData[], size: { width: number; height: number }, session: CanvasViewportSession, _projectId: string, interactionActive: boolean) {
    const [viewport, setState] = useState<ViewportTransform>(() => session.current || { x: 0, y: 0, k: 1 });
    const restored = useRef(false);
    const interaction = useRef(interactionActive);
    useLayoutEffect(() => {
        if (interactionActive || interaction.current) session.lastInputAt = Date.now();
        interaction.current = interactionActive;
    }, [interactionActive, session]);
    const contentMin = useMemo(() => canvasContentMinScale(nodes, size), [nodes, size]);
    // Existing zoom remains valid even when the content bounds become smaller.
    const minScale = Math.min(viewport.k, contentMin);
    const setViewport = useCallback((next: SetStateAction<ViewportTransform>, reason: CanvasViewportReason = "unknown") => {
        const previous = session.current || { x: 0, y: 0, k: 1 };
        const requested = typeof next === "function" ? next(previous) : next;
        // Gesture controls own their dynamic floor; this setter only enforces fixed safety limits.
        const value = clampCanvasViewport(requested);
        if (![value.x, value.y, value.k].every(Number.isFinite)) return;
        if (previous.x === value.x && previous.y === value.y && previous.k === value.k) return;
        observeCanvasViewport(session, value, reason, Date.now(), interaction.current || reason === "gesture" || reason === "connection_pan");
        setState(current => current.x === value.x && current.y === value.y && current.k === value.k ? current : value);
    }, [session]);
    const restoreViewport = useCallback((saved: ViewportTransform) => {
        if (restored.current) return session.current!;
        restored.current = true;
        const stage = session.current ? "editor_remount" : "open";
        const next = session.current || clampCanvasViewport(saved);
        observeCanvasViewport(session, next, stage);
        setState(next);
        return next;
    }, [session]);
    return { viewport, setViewport, restoreViewport, minScale };
}
