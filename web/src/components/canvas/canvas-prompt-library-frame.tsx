import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import { BookOpen, GripVertical, X } from "lucide-react";
import { canvasThemes } from "@/lib/canvas-theme";
import { APP_LAYERS } from "@/lib/app-layers";
import { useThemeStore } from "@/stores/use-theme-store";
import { usePromptLibraryPosition } from "./use-prompt-library-position";
import styles from "./canvas-prompt-library.module.css";

// Owns only the floating surface. Gesture updates never re-render library data
// or its children; drafts and the canvas remain outside this state boundary.
export function CanvasPromptLibraryFrame({ open, expanded, count, onClose, onUndoDelete, children }: { open: boolean; expanded: boolean; count: number; onClose: () => void; onUndoDelete: () => boolean; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { panelRef, style, sizeStyle, onPointerDown, onResizePointerDown } = usePromptLibraryPosition(expanded, open);
    return createPortal(
        <section
            ref={panelRef}
            tabIndex={-1}
            hidden={!open}
            data-canvas-prompt-library
            data-canvas-settings-popover
            aria-label="快捷提示词库"
            className={`${styles.surface} @container fixed flex max-h-[calc(100dvh-24px)] max-w-[calc(100vw-24px)] flex-col rounded-2xl border p-3`}
            style={{
                ...style,
                ...sizeStyle,
                display: open ? "flex" : "none",
                zIndex: APP_LAYERS.history,
                background: theme.node.panel,
                color: theme.node.text,
                borderColor: theme.toolbar.border,
                "--library-border": theme.node.stroke,
                "--library-field": theme.canvas.background,
                "--library-hover": theme.toolbar.itemHover,
                "--library-selected": theme.toolbar.activeBg,
                "--library-accent": theme.toolbar.accent,
                "--library-muted": theme.node.placeholder,
            } as CSSProperties}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
                const target = event.target as HTMLElement;
                if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z"
                    && !event.nativeEvent.isComposing && !target.closest("input, textarea, [contenteditable=true]") && onUndoDelete()) {
                    event.preventDefault();
                    event.stopPropagation();
                } else if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && !(event.target instanceof HTMLSelectElement)) {
                    event.preventDefault();
                    event.stopPropagation();
                    onClose();
                } else if ((event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase())) event.stopPropagation();
            }}
        >
            <header className="mb-2 flex touch-none select-none items-center gap-2 cursor-grab active:cursor-grabbing" onPointerDown={onPointerDown} aria-label="拖动提示词库">
                <BookOpen size={16} />
                <span className="flex-1 text-sm font-medium">快捷提示词</span>
                <GripVertical size={14} className="opacity-40" aria-hidden="true" />
                <span className="text-xs opacity-50">{count}</span>
                <button type="button" aria-label="关闭快捷提示词" className={styles.control} onPointerDown={(event) => event.stopPropagation()} onClick={onClose}>
                    <X size={16} />
                </button>
            </header>
            {children}
            {expanded ? <div role="separator" aria-label="调整提示词库宽度" aria-orientation="vertical" className="absolute -right-1 top-8 bottom-4 w-2 cursor-ew-resize touch-none" onPointerDown={(event) => onResizePointerDown("right", event)} /> : null}
            <div role="separator" aria-label="调整提示词库高度" aria-orientation="horizontal" className="absolute -bottom-1 left-4 right-4 h-2 cursor-ns-resize touch-none" onPointerDown={(event) => onResizePointerDown("bottom", event)} />
            {expanded ? (
                <div aria-label="调整提示词库大小" className="absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize touch-none rounded-br-xl border-b-2 border-r-2 opacity-30" onPointerDown={(event) => onResizePointerDown("corner", event)} />
            ) : null}
        </section>,
        document.body,
    );
}
