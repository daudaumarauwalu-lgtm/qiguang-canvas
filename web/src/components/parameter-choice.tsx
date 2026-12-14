import type { ReactNode } from "react";
import type { CanvasTheme } from "@/lib/canvas-theme";

export function ParameterChoice({ selected, disabled = false, theme, onClick, children }: {
    selected: boolean; disabled?: boolean; theme: CanvasTheme; onClick: () => void; children: ReactNode;
}) {
    return <button type="button" aria-pressed={selected} disabled={disabled}
        className="inline-flex min-h-9 min-w-0 items-center justify-center gap-1 rounded-md px-1 text-sm transition-colors hover:opacity-80 focus-visible:outline-1 disabled:cursor-not-allowed disabled:opacity-35"
        style={{ background: selected ? theme.toolbar.activeBg : "transparent", color: selected ? theme.node.text : theme.node.muted }}
        onMouseDown={event => event.stopPropagation()} onClick={onClick}>{children}</button>;
}
