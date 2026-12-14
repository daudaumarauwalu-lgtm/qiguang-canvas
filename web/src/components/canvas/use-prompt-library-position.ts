import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { browserPreferenceStorage } from "@/lib/browser-preference-storage";

type Position = { x: number; y: number };
type PanelRect = { width: number; height: number };
type ViewportSize = { width: number; height: number };

const STORAGE_KEY = "infinite-canvas:prompt-library-position";
const SIZE_KEY = "infinite-canvas:prompt-library-size";
const SCREEN_MARGIN = 12;
const DEFAULT_TOP = 80;
const COLLAPSED_WIDTH = 216;
const EXPANDED_WIDTH = 800;
type ResizeEdge = "right" | "bottom" | "corner";

function loadSize(): PanelRect {
    try {
        const value = JSON.parse(browserPreferenceStorage.getItem(SIZE_KEY) || "null");
        if (Number.isFinite(value?.width) && Number.isFinite(value?.height) && value.width > 0 && value.height > 0) return value;
    } catch {
        /* Invalid optional preference uses the default size. */
    }
    return { width: EXPANDED_WIDTH, height: 460 };
}

function viewportSize(): ViewportSize {
    return { width: window.innerWidth, height: window.innerHeight };
}

export function defaultPromptLibraryPosition(expanded: boolean, viewport: ViewportSize): Position {
    const width = expanded ? EXPANDED_WIDTH : COLLAPSED_WIDTH;
    return { x: Math.max(SCREEN_MARGIN, viewport.width - width - 16), y: DEFAULT_TOP };
}

export function clampPromptLibraryPosition(position: Position, rect: PanelRect, viewport: ViewportSize): Position {
    if (rect.width <= 0 || rect.height <= 0) return position;
    return {
        x: clamp(position.x, SCREEN_MARGIN, Math.max(SCREEN_MARGIN, viewport.width - rect.width - SCREEN_MARGIN)),
        y: clamp(position.y, SCREEN_MARGIN, Math.max(SCREEN_MARGIN, viewport.height - rect.height - SCREEN_MARGIN)),
    };
}

function loadPosition(expanded: boolean) {
    const fallback = defaultPromptLibraryPosition(expanded, viewportSize());
    const stored = browserPreferenceStorage.getItem(STORAGE_KEY);
    if (!stored) return fallback;
    try {
        const value = JSON.parse(stored) as Partial<Position>;
        return Number.isFinite(value.x) && Number.isFinite(value.y) ? { x: value.x!, y: value.y! } : fallback;
    } catch {
        return fallback;
    }
}

export function usePromptLibraryPosition(
    expanded: boolean,
    open = true,
): {
    panelRef: RefObject<HTMLElement | null>;
    style: CSSProperties;
    sizeStyle: CSSProperties;
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onResizePointerDown: (edge: ResizeEdge, event: ReactPointerEvent<HTMLElement>) => void;
} {
    const panelRef = useRef<HTMLElement>(null);
    const [position, setPosition] = useState<Position>(() => loadPosition(expanded));
    const [size, setSize] = useState(loadSize);
    const activeDrag = useRef<(() => void) | null>(null);

    const clampMeasuredPosition = useCallback(() => {
        if (!open) return;
        const rect = panelRef.current?.getBoundingClientRect();
        if (!rect?.width || !rect.height) return;
        setPosition((current) => clampPromptLibraryPosition(current, rect, viewportSize()));
    }, [open]);

    useLayoutEffect(clampMeasuredPosition, [clampMeasuredPosition, expanded]);
    useEffect(() => {
        if (!open) return;
        window.addEventListener("resize", clampMeasuredPosition);
        return () => window.removeEventListener("resize", clampMeasuredPosition);
    }, [clampMeasuredPosition, open]);
    useEffect(() => {
        if (!open) activeDrag.current?.();
        return () => activeDrag.current?.();
    }, [open]);

    const beginGesture = useCallback(
        (event: ReactPointerEvent<HTMLElement>, edge?: ResizeEdge) => {
            if (event.button !== 0) return;
            const origin = event.target as HTMLElement;
            if (!edge && origin.closest?.("button, a, input, textarea, select, [data-prompt-library-no-drag]")) return;
            if (edge && !expanded && edge !== "bottom") return;
            const panel = panelRef.current;
            if (!panel) return;
            const rect = panel.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            event.preventDefault();
            activeDrag.current?.();
            const target = event.currentTarget;
            const pointerId = event.pointerId;
            const start = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
            let latest = clampPromptLibraryPosition({ x: rect.left, y: rect.top }, rect, viewportSize());
            let latestSize = size;
            const move = (next: PointerEvent) => {
                if (next.pointerId !== pointerId) return;
                if (edge) {
                    const viewport = viewportSize();
                    const maxWidth = Math.max(1, viewport.width - rect.left - SCREEN_MARGIN);
                    const maxHeight = Math.max(1, viewport.height - rect.top - SCREEN_MARGIN);
                    latestSize = {
                        width: edge === "bottom" ? size.width : clamp(rect.width + next.clientX - start.x, Math.min(420, maxWidth), maxWidth),
                        height: edge === "right" ? rect.height : clamp(rect.height + next.clientY - start.y, Math.min(220, maxHeight), maxHeight),
                    };
                    setSize(latestSize);
                    return;
                }
                latest = clampPromptLibraryPosition({ x: start.left + next.clientX - start.x, y: start.top + next.clientY - start.y }, rect, viewportSize());
                setPosition(latest);
            };
            const cleanup = () => {
                target.removeEventListener("pointermove", move);
                target.removeEventListener("pointerup", finish);
                target.removeEventListener("pointercancel", cancel);
                target.removeEventListener("lostpointercapture", cleanup);
                if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
                if (activeDrag.current === cleanup) activeDrag.current = null;
            };
            const finish = (next: PointerEvent) => {
                if (next.pointerId !== pointerId) return;
                move(next);
                cleanup();
                if (edge) browserPreferenceStorage.setItem(SIZE_KEY, JSON.stringify(latestSize));
                else browserPreferenceStorage.setItem(STORAGE_KEY, JSON.stringify(latest));
            };
            const cancel = (next: PointerEvent) => {
                if (next.pointerId === pointerId) cleanup();
            };
            activeDrag.current = cleanup;
            target.setPointerCapture(pointerId);
            target.addEventListener("pointermove", move);
            target.addEventListener("pointerup", finish);
            target.addEventListener("pointercancel", cancel);
            target.addEventListener("lostpointercapture", cleanup);
        },
        [expanded, size],
    );

    const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => beginGesture(event), [beginGesture]);
    const onResizePointerDown = useCallback((edge: ResizeEdge, event: ReactPointerEvent<HTMLElement>) => beginGesture(event, edge), [beginGesture]);

    return { panelRef, style: { left: position.x, top: position.y }, sizeStyle: { width: expanded ? size.width : COLLAPSED_WIDTH, height: size.height }, onPointerDown, onResizePointerDown };
}

function clamp(value: number, minimum: number, maximum: number) {
    return Math.max(minimum, Math.min(value, maximum));
}
