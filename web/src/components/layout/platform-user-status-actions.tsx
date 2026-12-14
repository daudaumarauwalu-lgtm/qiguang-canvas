import { memo } from "react";
import { UserStatusActions } from "@/components/layout/user-status-actions";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export const PlatformUserStatusActions = memo(function PlatformUserStatusActions({
    compact = false,
    scrollable = false,
    showLanguage = false,
}: {
    compact?: boolean;
    scrollable?: boolean;
    showLanguage?: boolean;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <div
            className={
                scrollable
                    ? "hide-scrollbar flex h-11 max-w-full min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden rounded-xl border px-1.5 shadow-lg backdrop-blur [&>*]:shrink-0"
                    : "inline-flex shrink-0 items-center gap-1"
            }
            style={scrollable ? { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item, touchAction: "pan-x" } : undefined}
            data-canvas-operation-actions
            data-canvas-operation-scroll={scrollable || undefined}
            onPointerDown={scrollable ? (event) => event.stopPropagation() : undefined}
        >
            <UserStatusActions variant="canvas" compact={compact} showLanguage={showLanguage} />
        </div>
    );
});
