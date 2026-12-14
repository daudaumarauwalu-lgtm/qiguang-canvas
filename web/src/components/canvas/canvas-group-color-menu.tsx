import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { canvasThemes } from "@/lib/canvas-theme";
import { APP_LAYERS } from "@/lib/app-layers";
import { CANVAS_GROUP_COLOR_IDS, resolveCanvasGroupStyle } from "@/lib/canvas/canvas-group-style";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasGroupColor } from "@/types/canvas";

const PANEL_WIDTH = 224;
const PANEL_HEIGHT = 104;
const VIEWPORT_GAP = 8;
const labels: Record<CanvasGroupColor, string> = {
    default: "默认",
    red: "红色",
    orange: "橙色",
    yellow: "黄色",
    green: "绿色",
    cyan: "青色",
    blue: "蓝色",
    purple: "紫色",
    pink: "粉色",
    light: "浅色",
};

type CanvasGroupColorMenuProps = {
    nodeId: string;
    value?: CanvasGroupColor;
    onSessionStart: () => void;
    onPreview: (color: CanvasGroupColor) => void;
    onSessionEnd: () => void;
    onOpenChange?: (open: boolean) => void;
};

export function CanvasGroupColorMenu({ nodeId, value, onSessionStart, onPreview, onSessionEnd, onOpenChange }: CanvasGroupColorMenuProps) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const [open, setOpen] = useState(false);
    const [position, setPosition] = useState({ left: VIEWPORT_GAP, top: VIEWPORT_GAP });
    const triggerRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const activeSessionRef = useRef(false);
    const activeEndRef = useRef<(() => void) | null>(null);
    const openChangeRef = useRef(onOpenChange);
    const previousNodeIdRef = useRef(nodeId);
    openChangeRef.current = onOpenChange;

    const endSession = useCallback(() => {
        if (!activeSessionRef.current) return;
        activeSessionRef.current = false;
        const finish = activeEndRef.current;
        activeEndRef.current = null;
        finish?.();
    }, []);

    const close = useCallback(() => {
        setOpen(false);
        openChangeRef.current?.(false);
        endSession();
    }, [endSession]);

    useEffect(() => {
        if (previousNodeIdRef.current === nodeId) return;
        previousNodeIdRef.current = nodeId;
        close();
    }, [close, nodeId]);

    useEffect(() => () => {
        openChangeRef.current?.(false);
        endSession();
    }, [endSession]);

    useEffect(() => {
        if (!open) return;
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target as Node | null;
            if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
        };
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        window.addEventListener("keydown", closeOnEscape, true);
        return () => {
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
            window.removeEventListener("keydown", closeOnEscape, true);
        };
    }, [close, open]);

    const toggle = () => {
        if (open) {
            close();
            return;
        }
        const rect = triggerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const effectiveWidth = Math.min(PANEL_WIDTH, Math.max(0, window.innerWidth - VIEWPORT_GAP * 2));
        const left = Math.min(Math.max(rect.left + rect.width / 2 - effectiveWidth / 2, VIEWPORT_GAP), Math.max(VIEWPORT_GAP, window.innerWidth - effectiveWidth - VIEWPORT_GAP));
        const below = rect.top < PANEL_HEIGHT + VIEWPORT_GAP;
        setPosition({ left, top: below ? rect.bottom + VIEWPORT_GAP : rect.top - PANEL_HEIGHT - VIEWPORT_GAP });
        activeSessionRef.current = true;
        activeEndRef.current = onSessionEnd;
        onSessionStart();
        setOpen(true);
        openChangeRef.current?.(true);
    };

    const current = value || "default";
    const currentStyle = resolveCanvasGroupStyle(current, colorTheme, theme);
    return (
        <>
            <button ref={triggerRef} type="button" className="group relative flex h-full shrink-0 items-center whitespace-nowrap px-1.5" onClick={toggle} aria-label="组颜色" aria-haspopup="menu" aria-expanded={open}>
                <span className="flex h-9 items-center justify-center rounded-lg px-2.5 transition group-hover:bg-black/5 dark:group-hover:bg-white/10">
                    <span className="size-4 rounded-full border" style={{ background: currentStyle.swatch, borderColor: theme.toolbar.border }} />
                </span>
            </button>
            {open && typeof document !== "undefined" ? createPortal(
                <div
                    ref={panelRef}
                    role="menu"
                    aria-label="组颜色"
                    data-canvas-group-color-palette
                    className="fixed grid grid-cols-5 gap-2 rounded-xl border p-2 shadow-[0_8px_28px_rgba(15,23,42,.16)] backdrop-blur"
                    style={{ left: position.left, top: position.top, width: `min(${PANEL_WIDTH}px, calc(100vw - ${VIEWPORT_GAP * 2}px))`, zIndex: APP_LAYERS.popup, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                >
                    {CANVAS_GROUP_COLOR_IDS.map((color) => {
                        const swatch = resolveCanvasGroupStyle(color, colorTheme, theme).swatch;
                        const active = color === current;
                        return (
                            <button
                                key={color}
                                type="button"
                                role="menuitemradio"
                                aria-checked={active}
                                aria-label={labels[color]}
                                data-active-group-color={active || undefined}
                                className="grid size-9 place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10"
                                onClick={() => onPreview(color)}
                            >
                                <span className="size-5 rounded-full border" style={{ background: swatch, borderColor: theme.toolbar.border, boxShadow: active ? `0 0 0 2px ${theme.toolbar.panel}, 0 0 0 4px ${swatch}` : undefined }} />
                            </button>
                        );
                    })}
                </div>,
                document.body,
            ) : null}
        </>
    );
}
