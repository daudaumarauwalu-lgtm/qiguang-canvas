import { useState } from "react";

// Interaction mode is stable for the lifetime of the canvas. Rotating a tablet,
// opening a keyboard or attaching a mouse must not replace its active editor.
export function useCanvasTouchMode() {
    return useState(() => {
        if (typeof window === "undefined") return false;
        const mobilePlatform = /Android|iPhone|iPad|iPod/.test(navigator.userAgent)
            || navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
        return mobilePlatform || window.matchMedia("(pointer: coarse)").matches;
    })[0];
}
