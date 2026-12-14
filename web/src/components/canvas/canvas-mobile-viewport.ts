import { useEffect, useRef, useState } from "react";

const KEYBOARD_VIEWPORT_DELTA = 120;

export function isCanvasSoftKeyboardOpen(layoutHeight: number, visualHeight: number, baselineHeight = Math.max(layoutHeight, visualHeight), editing = true) {
    if (!editing) return false;
    return baselineHeight - Math.min(layoutHeight, visualHeight) > KEYBOARD_VIEWPORT_DELTA;
}

export function nextCanvasViewportBaseline(previousHeight: number, layoutHeight: number, visualHeight: number, orientationReset = false) {
    const observedHeight = Math.max(layoutHeight, visualHeight);
    return orientationReset || previousHeight === 0 ? observedHeight : Math.max(previousHeight, observedHeight);
}

export function useCanvasSoftKeyboardOpen(enabled: boolean) {
    const [keyboardOpen, setKeyboardOpen] = useState(false);
    const baselineHeightRef = useRef(0);

    useEffect(() => {
        if (!enabled) {
            setKeyboardOpen(false);
            return;
        }

        const update = (resetBaseline = false) => {
            const visualHeight = window.visualViewport?.height ?? window.innerHeight;
            const editable = document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable;
            baselineHeightRef.current = nextCanvasViewportBaseline(baselineHeightRef.current, window.innerHeight, visualHeight, resetBaseline);
            setKeyboardOpen(isCanvasSoftKeyboardOpen(window.innerHeight, visualHeight, baselineHeightRef.current, editable));
        };
        const visual = window.visualViewport;
        update();
        const handleViewportChange = () => update();
        visual?.addEventListener("resize", handleViewportChange);
        visual?.addEventListener("scroll", handleViewportChange);
        window.addEventListener("resize", handleViewportChange);
        window.addEventListener("focusin", handleViewportChange);
        window.addEventListener("focusout", handleViewportChange);
        const handleOrientationChange = () => {
            baselineHeightRef.current = 0;
            requestAnimationFrame(() => update(true));
        };
        window.addEventListener("orientationchange", handleOrientationChange);
        return () => {
            visual?.removeEventListener("resize", handleViewportChange);
            visual?.removeEventListener("scroll", handleViewportChange);
            window.removeEventListener("resize", handleViewportChange);
            window.removeEventListener("focusin", handleViewportChange);
            window.removeEventListener("focusout", handleViewportChange);
            window.removeEventListener("orientationchange", handleOrientationChange);
        };
    }, [enabled]);

    return keyboardOpen;
}
