/** Passive input occupancy for work deferred until a gesture ends. Pointer
 * streams can be cut off by native mobile UI; Touch Events and the next primary
 * contact also prove that old touch pointers have ended. Mouse/pen stay separate. */
export function createCanvasInputPointers() {
    const pointers = new Map<number, string>();
    const clearTouches = () => {
        for (const [id, type] of pointers) if (type === "touch") pointers.delete(id);
    };
    return {
        get size() { return pointers.size; },
        down(event: Pick<PointerEvent, "pointerId" | "pointerType" | "isPrimary">) {
            if (event.pointerType === "touch" && event.isPrimary) clearTouches();
            pointers.set(event.pointerId, event.pointerType);
        },
        up(event: Pick<PointerEvent, "pointerId">) { pointers.delete(event.pointerId); },
        touchEnd(event: Pick<TouchEvent, "touches">) { if (!event.touches.length) clearTouches(); },
        clear() { pointers.clear(); },
    };
}
