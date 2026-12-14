import type { KeyboardEvent, ReactNode } from "react";
import { Popconfirm } from "antd";
import { Plus, Trash2 } from "lucide-react";

import type { CanvasTheme } from "@/lib/canvas-theme";

export function CanvasLibraryGrid({ children }: { children: ReactNode }) {
    return <div className="grid grid-cols-2 gap-2 px-1 pb-2 pt-1">{children}</div>;
}

export function CanvasLibraryCard({ children, theme, onInsert, onRemove, onOpen, openLabel, insertLabel, removeLabel, removeTitle, removeText, cancelText }: { children: ReactNode; theme: CanvasTheme; onInsert: () => void; onRemove: () => void; onOpen?: () => void; openLabel?: string; insertLabel: string; removeLabel: string; removeTitle: string; removeText: string; cancelText: string }) {
    return (
        <div
            className="group relative aspect-square overflow-hidden rounded-xl border transition duration-200 hover:-translate-y-0.5 hover:shadow-lg"
            style={{ borderColor: theme.node.stroke, background: theme.node.panel }}
            {...(onOpen ? { role: "button", tabIndex: 0, "aria-label": openLabel, onClick: onOpen, onKeyDown: (event: KeyboardEvent) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(); } } } : {})}
        >
            {children}
            <div className="absolute inset-0 flex items-center justify-center gap-2.5 opacity-0 transition duration-200 group-hover:opacity-100">
                <button type="button" onClick={(event) => { event.stopPropagation(); onInsert(); }} className="grid size-8 place-items-center rounded-full bg-white/90 text-stone-700 shadow-sm backdrop-blur transition hover:bg-white hover:text-stone-900 dark:bg-black/60 dark:text-stone-100 dark:hover:bg-black/80" aria-label={insertLabel}>
                    <Plus className="size-4" />
                </button>
                <Popconfirm title={removeTitle} okText={removeText} cancelText={cancelText} okButtonProps={{ danger: true }} onConfirm={onRemove}>
                    <button type="button" onClick={(event) => event.stopPropagation()} className="grid size-8 place-items-center rounded-full bg-white/90 text-stone-700 shadow-sm backdrop-blur transition hover:bg-white hover:text-red-500 dark:bg-black/60 dark:text-stone-100 dark:hover:bg-black/80 dark:hover:text-red-400" aria-label={removeLabel}>
                        <Trash2 className="size-4" />
                    </button>
                </Popconfirm>
            </div>
        </div>
    );
}
