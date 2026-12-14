import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

// Pointer movement changes only the drop indicator; list state changes on drop.
export function usePromptLibraryOrderDrag(enabled: boolean, onMove: (id: string, targetId: string) => void) {
    const stop = useRef<(() => void) | null>(null);
    const move = useRef(onMove); move.current = onMove;
    useEffect(() => { if (!enabled) stop.current?.(); return () => stop.current?.(); }, [enabled]);
    return (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
        if (!enabled || event.button !== 0) return;
        const handle = event.currentTarget;
        const scroll = handle.closest<HTMLElement>("[data-prompt-library-scroll]");
        if (!scroll) return;
        event.preventDefault(); event.stopPropagation(); stop.current?.();
        const pointerId = event.pointerId, startY = event.clientY;
        let y = startY, x = event.clientX, frame = 0, target: HTMLElement | null = null;
        const clearTarget = () => { target?.removeAttribute("data-sort-target"); target = null; };
        const hitTarget = (dropX: number, dropY: number) => {
            const bounds = scroll.getBoundingClientRect();
            if (Math.abs(dropY - startY) < 5 || dropX < bounds.left || dropX > bounds.right || dropY < bounds.top || dropY > bounds.bottom) return null;
            return [...scroll.querySelectorAll<HTMLElement>("[data-prompt-library-entry]")].find(row => {
                if (row.hidden || row.dataset.sortable !== "true" || row.dataset.promptLibraryEntry === id) return false;
                const rect = row.getBoundingClientRect();
                return dropY >= rect.top && dropY <= rect.bottom;
            }) ?? null;
        };
        const track = () => {
            const bounds = scroll.getBoundingClientRect();
            clearTarget();
            if (Math.abs(y - startY) >= 5 && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
                if (y < bounds.top + 24) scroll.scrollTop -= 6;
                if (y > bounds.bottom - 24) scroll.scrollTop += 6;
                target = hitTarget(x, y);
                target?.setAttribute("data-sort-target", "true");
            }
            frame = requestAnimationFrame(track);
        };
        const cleanup = () => {
            stop.current = null; cancelAnimationFrame(frame); clearTarget();
            window.removeEventListener("pointermove", pointerMove);
            window.removeEventListener("pointerup", pointerUp);
            window.removeEventListener("pointercancel", cancel);
            window.removeEventListener("blur", cleanup);
            handle.removeEventListener("lostpointercapture", cancel);
            if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
        };
        const pointerMove = (next: PointerEvent) => { if (next.pointerId === pointerId) { next.preventDefault(); x = next.clientX; y = next.clientY; } };
        const pointerUp = (next: PointerEvent) => {
            if (next.pointerId !== pointerId) return;
            const targetId = hitTarget(next.clientX, next.clientY)?.dataset.promptLibraryEntry;
            cleanup();
            if (targetId) move.current(id, targetId);
        };
        const cancel = (next: PointerEvent) => { if (next.pointerId === pointerId) cleanup(); };
        stop.current = cleanup;
        window.addEventListener("pointermove", pointerMove, { passive: false });
        window.addEventListener("pointerup", pointerUp);
        window.addEventListener("pointercancel", cancel);
        window.addEventListener("blur", cleanup);
        handle.addEventListener("lostpointercapture", cancel);
        handle.setPointerCapture(pointerId);
        frame = requestAnimationFrame(track);
    };
}
