import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { ViewportTransform } from "@/types/canvas";

type Transition = { from: ViewportTransform; to: ViewportTransform; grid?: { backgroundPosition: string; backgroundSize: string } };
const transform = (view: ViewportTransform) => `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
const sameView = (a: ViewportTransform, b: ViewportTransform) => a.x === b.x && a.y === b.y && a.k === b.k;

// Camera motion belongs to the browser compositor. React commits only its destination
// and, when interrupted, the displayed position from which the gesture takes over.
export function useCanvasFocusTransition(container: RefObject<HTMLDivElement | null>, viewport: ViewportTransform, commit: (view: ViewportTransform) => void) {
    const [transition, setTransition] = useState<Transition | null>(null);
    const latest = useRef({ viewport, commit });
    latest.current = { viewport, commit };
    const animations = useRef<Animation[]>([]);
    const displayed = useCallback(() => {
        const layer = container.current?.querySelector<HTMLElement>("[data-canvas-world-layer]");
        if (!animations.current.length || !layer) return latest.current.viewport;
        const matrix = new DOMMatrixReadOnly(getComputedStyle(layer).transform);
        return { x: matrix.e, y: matrix.f, k: matrix.a };
    }, [container]);
    const stopAnimations = useCallback(() => {
        for (const animation of animations.current) { animation.onfinish = null; animation.cancel(); }
        animations.current = [];
    }, []);
    const start = useCallback((to: ViewportTransform) => {
        const from = displayed();
        const grid = container.current?.querySelector<HTMLElement>("[data-canvas-grid]");
        const style = grid && getComputedStyle(grid);
        setTransition(matchMedia("(prefers-reduced-motion: reduce)").matches || sameView(from, to) ? null : {
            from, to, grid: style ? { backgroundPosition: style.backgroundPosition, backgroundSize: style.backgroundSize } : undefined,
        });
        latest.current.commit(to);
    }, [container, displayed]);
    const cancel = useCallback(() => {
        if (!animations.current.length) return;
        const current = displayed();
        stopAnimations();
        // Run before the existing pointer/wheel handlers read their viewport.
        flushSync(() => { setTransition(null); latest.current.commit(current); });
    }, [displayed, stopAnimations]);

    useLayoutEffect(() => {
        if (!transition) return;
        const root = container.current;
        const layers = root?.querySelectorAll<HTMLElement>("[data-canvas-world-layer], [data-canvas-editor-transform]");
        if (!layers?.length) { setTransition(null); return; }
        const options = { duration: 450, easing: "ease-in-out" };
        const moving = Array.from(layers, layer => layer.animate([{ transform: transform(transition.from) }, { transform: transform(transition.to) }], options));
        const grid = root?.querySelector<HTMLElement>("[data-canvas-grid]");
        if (grid && transition.grid) {
            const style = getComputedStyle(grid);
            moving.push(grid.animate([transition.grid, { backgroundPosition: style.backgroundPosition, backgroundSize: style.backgroundSize }], options));
        }
        animations.current = moving;
        moving[0].onfinish = () => { if (animations.current === moving) setTransition(null); };
        const interrupt = (event: Event) => {
            if (event.type === "blur" && event.target !== window) return;
            if (event instanceof KeyboardEvent && event.key !== "Escape") return;
            if ((event.type === "pointerdown" || event.type === "wheel") && (!(event.target instanceof Node) || !root?.closest("main")?.contains(event.target))) return;
            cancel();
        };
        const events = ["pointerdown", "wheel", "keydown", "resize", "blur"];
        events.forEach(type => window.addEventListener(type, interrupt, { capture: true, passive: true }));
        return () => { stopAnimations(); events.forEach(type => window.removeEventListener(type, interrupt, true)); };
    }, [container, transition, cancel, stopAnimations]);

    useLayoutEffect(() => {
        if (transition && !sameView(viewport, transition.to)) setTransition(null);
    }, [viewport, transition]);
    return { start, cancel, origin: transition?.from ?? null };
}
