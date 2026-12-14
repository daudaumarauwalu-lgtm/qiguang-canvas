import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Image, Music2, Plus, Type, Video } from "lucide-react";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { canvasPopoverLayout } from "./canvas-popover-layout";
import { useCanvasDismissablePopover } from "./use-canvas-dismissable-popover";
import { useCanvasCompactLayout } from "./use-canvas-compact-layout";
import { useCanvasLayout } from "./canvas-layout-context";

/** Owns only the dock picker UI; the canvas owns node creation and placement. */
export function CanvasAddNodeMenu({ onAddText, onAddImage, onAddVideo, onAddAudio, onAddScenePlan, hidden }: {
    onAddText: () => void;
    onAddImage: () => void;
    onAddVideo: () => void;
    onAddAudio: () => void;
    onAddScenePlan?: () => void;
    hidden: boolean;
}) {
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const compact = useCanvasCompactLayout();
    const { touch } = useCanvasLayout();
    const [open, setOpen] = useState(false);
    const [rect, setRect] = useState<DOMRect | null>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const id = useId();
    const items = [
        { label: "文本", icon: Type, create: onAddText },
        { label: "图片", icon: Image, create: onAddImage },
        { label: "视频", icon: Video, create: onAddVideo },
        { label: "音频", icon: Music2, create: onAddAudio },
        ...(onAddScenePlan ? [{label:"二维调度图",icon:Image,create:onAddScenePlan}] : []),
    ];
    useCanvasDismissablePopover({ open, triggerRef, panelRef, onClose: () => {
        if (panelRef.current?.contains(document.activeElement)) triggerRef.current?.focus({ preventScroll: true });
        setOpen(false);
    } });
    useEffect(() => { if (hidden) setOpen(false); }, [hidden]);
    useEffect(() => {
        if (!open) return;
        const frame = requestAnimationFrame(() => panelRef.current?.querySelector("button")?.focus({ preventScroll: true }));
        return () => cancelAnimationFrame(frame);
    }, [open]);
    useEffect(() => {
        if (!open) return;
        const update = () => setRect(triggerRef.current?.getBoundingClientRect() || null);
        update();
        const observer = new ResizeObserver(update);
        if (triggerRef.current?.parentElement) observer.observe(triggerRef.current.parentElement);
        window.addEventListener("resize", update);
        window.addEventListener("scroll", update, true);
        window.visualViewport?.addEventListener("resize", update);
        window.visualViewport?.addEventListener("scroll", update);
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", update);
            window.removeEventListener("scroll", update, true);
            window.visualViewport?.removeEventListener("resize", update);
            window.visualViewport?.removeEventListener("scroll", update);
        };
    }, [open]);
    return <>
        <button ref={triggerRef} type="button" aria-label="添加节点" aria-expanded={open} aria-controls={open ? id : undefined} aria-haspopup="dialog"
            data-canvas-toolbar-action="tool-add" className={`flex ${compact || touch ? "size-11" : "size-9"} shrink-0 items-center justify-center rounded-lg transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2`}
            style={{ background: theme.toolbar.accent, color: theme.node.panel }}
            onPointerDown={event => event.stopPropagation()}
            onClick={() => { setRect(triggerRef.current?.getBoundingClientRect() || null); setOpen(value => !value); }}>
            <Plus className="size-6 transition-transform duration-200 motion-reduce:transition-none" style={{ transform: open ? "rotate(45deg)" : "rotate(0deg)" }} />
        </button>
        {open && rect ? createPortal(
            <div ref={panelRef} id={id} role="dialog" aria-label="添加节点" data-canvas-add-node-menu data-canvas-no-zoom
                className="pointer-events-auto overflow-y-auto rounded-2xl border p-3 shadow-xl"
                style={{ ...canvasPopoverLayout(rect, "topLeft", 248, triggerRef.current), background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                onPointerDown={event => event.stopPropagation()}>
                <div className="px-3 pb-2 pt-1 text-xs" style={{ color: theme.node.muted }}>添加节点</div>
                {items.map(({ label, icon: Icon, create }) => <button key={label} type="button"
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10 focus-visible:outline-2"
                    onClick={() => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }); create(); }}>
                    <Icon className="size-5" />{label}
                </button>)}
            </div>, document.body,
        ) : null}
    </>;
}
