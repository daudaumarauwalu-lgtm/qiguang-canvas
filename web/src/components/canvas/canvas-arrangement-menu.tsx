import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Columns3, Grid2X2, Rows3, SlidersHorizontal } from "lucide-react";

import type { CanvasNodeArrangement } from "@/lib/canvas/canvas-node-arrangement";
import { APP_LAYERS } from "@/lib/app-layers";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

const actions: { value: CanvasNodeArrangement; label: string; Icon: typeof Rows3 }[] = [
    { value: "horizontal", label: "横向排列", Icon: Rows3 },
    { value: "vertical", label: "竖向排列", Icon: Columns3 },
    { value: "grid", label: "网格排列", Icon: Grid2X2 },
];

export function CanvasArrangementMenu({ onArrange }: { onArrange: (arrangement: CanvasNodeArrangement) => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [open, setOpen] = useState(false);
    const [position, setPosition] = useState({ left: 0, top: 0 });
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        if (!open) return;
        const place = () => {
            const trigger = triggerRef.current?.getBoundingClientRect();
            const menu = menuRef.current?.getBoundingClientRect();
            if (!trigger || !menu) return;
            const gap = 8;
            const left = Math.max(gap, Math.min(trigger.left + trigger.width / 2 - menu.width / 2, window.innerWidth - menu.width - gap));
            const preferredTop = trigger.top >= menu.height + gap * 2 ? trigger.top - menu.height - gap : trigger.bottom + gap;
            const top = Math.max(gap, Math.min(preferredTop, window.innerHeight - menu.height - gap));
            setPosition({ left, top });
        };
        place();
        window.addEventListener("resize", place);
        window.addEventListener("scroll", place, true);
        return () => {
            window.removeEventListener("resize", place);
            window.removeEventListener("scroll", place, true);
        };
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target as Node | null;
            if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
        };
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        window.addEventListener("keydown", closeOnEscape, true);
        return () => {
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
            window.removeEventListener("keydown", closeOnEscape, true);
        };
    }, [open]);

    const toggle = () => {
        if (!open && triggerRef.current) {
            const rect = triggerRef.current.getBoundingClientRect();
            setPosition({ left: rect.left + rect.width / 2, top: rect.top - 8 });
        }
        setOpen((current) => !current);
    };

    const menu =
        open && typeof document !== "undefined"
            ? createPortal(
                  <div
                      ref={menuRef}
                      role="menu"
                      aria-label="排序方式"
                      data-canvas-arrangement-menu
                      className="fixed min-w-32 overflow-auto rounded-xl border p-1 shadow-[0_8px_28px_rgba(15,23,42,.16)]"
                      style={{ ...position, maxWidth: "calc(100vw - 16px)", maxHeight: "calc(100vh - 16px)", zIndex: APP_LAYERS.popup, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                  >
                      {actions.map(({ value, label, Icon }) => (
                          <button
                              key={value}
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10"
                              onClick={() => {
                                  onArrange(value);
                                  setOpen(false);
                              }}
                          >
                              <Icon className="size-4" />
                              {label}
                          </button>
                      ))}
                  </div>,
                  document.body,
              )
            : null;

    return (
        <>
            <button ref={triggerRef} type="button" className="group relative flex h-[46px] shrink-0 items-center whitespace-nowrap px-1.5" onClick={toggle} aria-label="排序" aria-haspopup="menu" aria-expanded={open}>
                <span className="flex h-9 items-center gap-2 rounded-lg px-2.5 transition group-hover:bg-black/5 dark:group-hover:bg-white/10">
                    <SlidersHorizontal className="size-4" />
                    <span>排序</span>
                </span>
            </button>
            {menu}
        </>
    );
}
