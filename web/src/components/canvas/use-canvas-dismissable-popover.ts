import { useEffect } from "react";
import type { RefObject } from "react";

type DismissableCanvasPopoverOptions = {
    open: boolean;
    triggerRef?: RefObject<HTMLElement | null>;
    panelRef: RefObject<HTMLElement | null>;
    onClose: () => void;
};

export function useCanvasDismissablePopover({ open, triggerRef, panelRef, onClose }: DismissableCanvasPopoverOptions) {
    useEffect(() => {
        if (!open) return;
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const path = event.composedPath();
            const trigger = triggerRef?.current;
            const panel = panelRef.current;
            if ((trigger && path.includes(trigger)) || (panel && path.includes(panel))) return;
            onClose();
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.isComposing) return;
            event.stopPropagation();
            onClose();
        };
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        window.addEventListener("keydown", closeOnEscape, true);
        return () => {
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
            window.removeEventListener("keydown", closeOnEscape, true);
        };
    }, [onClose, open, panelRef, triggerRef]);
}
