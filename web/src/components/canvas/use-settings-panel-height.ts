import { useLayoutEffect, useState, type RefObject } from "react";
import { useCanvasLayout } from "./canvas-layout-context";

/** Only mounted for an open settings portal. Observe its unconstrained content. */
export function useSettingsPanelHeight(panelRef: RefObject<HTMLDivElement | null>) {
    const { touch } = useCanvasLayout();
    const [height, setHeight] = useState<number>();
    useLayoutEffect(() => {
        const panel = panelRef.current;
        const content = panel?.firstElementChild;
        if (touch || !content || !panel) return;
        const measure = () => {
            const css = getComputedStyle(panel);
            setHeight(Math.ceil(content.getBoundingClientRect().height + parseFloat(css.paddingTop) + parseFloat(css.paddingBottom)));
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(content);
        return () => observer.disconnect();
    }, [panelRef, touch]);
    return touch ? undefined : height;
}
