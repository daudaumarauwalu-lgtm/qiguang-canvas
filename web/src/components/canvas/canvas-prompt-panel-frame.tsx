import { useContext, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes } from "react";
import type { CanvasNodeData } from "@/types/canvas";
import { CanvasViewportContext } from "./canvas-viewport-context";
import { ceilPromptContentHeight, fitPromptPanel, fitTouchPromptPanel, resolvePromptPanelHeight } from "./canvas-prompt-panel-position";
import { observePromptDiagnostics, recordPromptMeasurement } from "./canvas-prompt-diagnostics";

type Props = HTMLAttributes<HTMLDivElement> & {
    host: HTMLDivElement;
    node: CanvasNodeData;
    expanded: boolean;
    advancedOpen: boolean;
    compact: boolean;
    touch: boolean;
    collapsed: boolean;
    editing: boolean;
    onLayout: (value: { width: number; canCollapse: boolean }) => void;
    onShrink: () => void;
};
type Metrics = { width: number; height: number; left: number; top: number; availableWidth: number; chrome: number; natural: number };

// This is the only prompt layer that consumes viewport movement. Children are
// supplied by the editor and retain their identity during pan/zoom updates.
export function CanvasPromptPanelFrame({ host, node, expanded, advancedOpen, compact, touch, collapsed, editing, onLayout, onShrink, style, children, ...attributes }: Props) {
    const viewport = useContext(CanvasViewportContext);
    const [panel, setPanel] = useState<HTMLDivElement | null>(null);
    const [metrics, setMetrics] = useState<Metrics | null>(null);
    useLayoutEffect(() => panel ? observePromptDiagnostics(panel) : undefined, [panel, node.id]);
    useLayoutEffect(() => {
        let frame: number | undefined;
        const measure = () => {
            const bounds = host.getBoundingClientRect();
            const visual = window.visualViewport;
            const top = Math.max(bounds.top, visual?.offsetTop ?? 0);
            const bottom = Math.min(bounds.bottom, (visual?.offsetTop ?? 0) + (visual?.height ?? window.innerHeight));
            const left = Math.max(bounds.left, visual?.offsetLeft ?? 0);
            const right = Math.min(bounds.right, (visual?.offsetLeft ?? 0) + (visual?.width ?? window.innerWidth));
            const content = panel?.querySelector<HTMLElement>("[data-canvas-prompt-content]");
            const footer = panel?.querySelector<HTMLElement>("[data-canvas-prompt-footer]");
            const header = panel?.querySelector<HTMLElement>("[data-canvas-prompt-header]");
            const advanced = panel?.querySelector<HTMLElement>("[data-canvas-prompt-advanced]");
            const border = panel ? getComputedStyle(panel) : null;
            const chrome = content && footer ? padding(content) + outerHeight(header) + outerHeight(advanced) + footer.getBoundingClientRect().height
                + Number.parseFloat(border?.borderTopWidth || "0") + Number.parseFloat(border?.borderBottomWidth || "0") : 0;
            const editor = panel?.querySelector<HTMLElement>("[contenteditable='true']");
            const range = document.createRange();
            if (editor) range.selectNodeContents(editor);
            const natural = editor ? ceilPromptContentHeight(range.getBoundingClientRect().height + padding(editor)) : 0;
            recordPromptMeasurement(panel, natural, chrome, Math.max(0, bottom - top));
            const next = { natural, width: Math.max(0, bounds.width), height: Math.max(0, bottom - top), left: left - bounds.left, top: top - bounds.top, availableWidth: Math.max(0, right - left), chrome };
            setMetrics(previous => previous && (Object.keys(next) as Array<keyof Metrics>).every(key => previous[key] === next[key]) ? previous : next);
        };
        const schedule = () => {
            if (frame !== undefined) return;
            frame = requestAnimationFrame(() => { frame = undefined; measure(); });
        };
        measure();
        const observer = new ResizeObserver(schedule);
        const mutations = new MutationObserver(schedule);
        observer.observe(host);
        if (panel) {
            observer.observe(panel);
            const editor = panel.querySelector("[contenteditable='true']");
            if (editor) { observer.observe(editor); mutations.observe(editor, { childList: true, subtree: true, characterData: true }); }
            for (const selector of ["[data-canvas-prompt-header]", "[data-canvas-prompt-advanced]", "[data-canvas-prompt-footer]"]) {
                const row = panel.querySelector(selector);
                if (row) observer.observe(row);
            }
        }
        const visual = window.visualViewport;
        visual?.addEventListener("resize", schedule);
        visual?.addEventListener("scroll", schedule);
        window.addEventListener("resize", schedule);
        return () => {
            observer.disconnect();
            mutations.disconnect();
            visual?.removeEventListener("resize", schedule);
            visual?.removeEventListener("scroll", schedule);
            window.removeEventListener("resize", schedule);
            if (frame !== undefined) cancelAnimationFrame(frame);
        };
    }, [host, panel, advancedOpen, compact, touch]);

    const anchorX = viewport.x + (node.position.x + node.width / 2) * viewport.k;
    const anchorY = viewport.y + (node.position.y + node.height) * viewport.k;
    const narrow = compact || (metrics?.width ?? 0) < 640;
    const sizing = resolvePromptPanelHeight({ viewportHeight: metrics?.height ?? 0, collapsed, chromeHeight: metrics?.chrome ?? 0, naturalContentHeight: metrics?.natural ?? 0, minimumHeight: narrow ? 156 : 180 });
    const touchEditorHeight = Math.max(64, Math.min(metrics?.natural ?? 0, expanded ? 280 : 144));
    const layout = !metrics ? null : touch
        ? fitTouchPromptPanel({ left: metrics.left, top: metrics.top, width: metrics.availableWidth, height: metrics.height, anchorX, anchorY, expanded, editing, contentHeight: metrics.chrome + touchEditorHeight })
        : fitPromptPanel({ anchorX, anchorY, width: narrow ? Math.max(0, metrics.width - 24) : metrics.width * 0.5,
            ...sizing });
    useLayoutEffect(() => {
        onLayout({ width: layout?.width ?? 0, canCollapse: sizing.canCollapse });
    }, [layout?.width, sizing.canCollapse, onLayout]);
    const previousHeight = useRef<number | undefined>(undefined);
    useLayoutEffect(() => {
        if (layout && previousHeight.current !== undefined && layout.height < previousHeight.current) onShrink();
        previousHeight.current = layout?.height;
    }, [layout?.height, onShrink]);
    const pixel = (value: number) => Math.round(value * 2) / 2;
    return <div {...attributes} ref={setPanel} style={{ ...style,
        ...(touch ? { "--canvas-touch-editor-height": `${touchEditorHeight}px` } : {}),
        ...(layout ? { left: pixel(layout.left), top: pixel(layout.top), width: pixel(layout.width), height: pixel(layout.height), maxHeight: pixel(layout.maxHeight) } : { visibility: "hidden" }),
    } as CSSProperties}>{children}</div>;
}

function outerHeight(element: HTMLElement | null | undefined) {
    if (!element) return 0;
    const styles = getComputedStyle(element);
    return element.getBoundingClientRect().height + Number.parseFloat(styles.marginTop || "0") + Number.parseFloat(styles.marginBottom || "0");
}
function padding(element: HTMLElement) {
    const styles = getComputedStyle(element);
    return Number.parseFloat(styles.paddingTop || "0") + Number.parseFloat(styles.paddingBottom || "0");
}
