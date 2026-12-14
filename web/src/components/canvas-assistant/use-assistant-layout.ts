import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";

const PANEL_MIN = 500;
const clampPanel = (value: number) => Math.min(Math.max(PANEL_MIN, value), 900, Math.max(0, window.innerWidth - 48));

// Only small layout preferences live in localStorage; conversations stay in IndexedDB.
export function useAssistantLayout(open: boolean) {
    const shellRef = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(readAssistantPanelWidth);
    const [sidebarWidth, setSidebarWidth] = useState(() => readWidth("history", 180, 120, 700));
    const [historyOpen, setHistoryOpen] = useState(false);
    // Geometry belongs to CSS. Resizing the assistant must not re-render every canvas node.
    useLayoutEffect(() => {
        const shell = shellRef.current;
        const canvas = shell?.closest<HTMLElement>(".hanako-canvas-host");
        if (!shell || !canvas) return;
        const update = () => canvas.style.setProperty("--canvas-assistant-width", `${open ? shell.getBoundingClientRect().width : 0}px`);
        update();
        const observer = new ResizeObserver(update);
        observer.observe(shell);
        return () => { observer.disconnect(); canvas.style.removeProperty("--canvas-assistant-width"); };
    }, [open]);
    const drag = useRef<{ x: number; width: number; target: "panel" | "history" } | null>(null);
    const resize = (target: "panel" | "history") => ({
        onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
            event.preventDefault();
            event.stopPropagation();
            drag.current = { x: event.clientX, width: target === "panel" ? width : sidebarWidth, target };
            event.currentTarget.setPointerCapture(event.pointerId);
        },
        onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
            const start = drag.current;
            if (!start || start.target !== target) return;
            const delta = event.clientX - start.x;
            const value = target === "panel" ? clampPanel(start.width - delta) : Math.max(120, Math.min(Math.min(width, window.innerWidth) - 200, start.width - delta));
            if (target === "panel") setWidth(value);
            else setSidebarWidth(value);
        },
        onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
            drag.current = null;
            event.currentTarget.releasePointerCapture(event.pointerId);
            try {
                localStorage.setItem("canvas-assistant-layout-" + target, String(target === "panel" ? width : sidebarWidth));
            } catch {
                /* Preferences can remain session-only. */
            }
        },
        onLostPointerCapture: () => {
            drag.current = null;
        },
        onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const delta = event.key === "ArrowRight" ? 20 : -20;
            if (target === "panel") setWidth((value) => clampPanel(value - delta));
            else setSidebarWidth((value) => Math.max(120, Math.min(width - 200, value - delta)));
        },
    });
    return { width, sidebarWidth, historyOpen, setHistoryOpen, resize, shellRef };
}

export function readAssistantPanelWidth() {
    return Math.max(PANEL_MIN, readWidth("panel", 520, 340, 900));
}

function readWidth(key: string, fallback: number, min: number, max: number) {
    try {
        const value = Number(localStorage.getItem("canvas-assistant-layout-" + key));
        return value >= min && value <= max ? value : fallback;
    } catch {
        return fallback;
    }
}
