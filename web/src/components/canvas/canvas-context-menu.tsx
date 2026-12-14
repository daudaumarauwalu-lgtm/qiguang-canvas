import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Copy, Download, FolderPlus, Group, Info, Trash2, Ungroup } from "lucide-react";
import { useTranslation } from "react-i18next";

import { buildCanvasConnectionContextMenuActions, buildCanvasNodeContextMenuActions, type CanvasNodeContextMenuAction } from "@/lib/canvas/canvas-context-menu-actions";
import { canvasThemes } from "@/lib/canvas-theme";
import { APP_LAYERS } from "@/lib/app-layers";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ContextMenuState } from "@/types/canvas";
import { useCanvasCompactLayout } from "./use-canvas-compact-layout";
import { useCanvasDismissablePopover } from "./use-canvas-dismissable-popover";

type NodeMenuAction = () => void | Promise<void>;

export function CanvasNodeContextMenu({
    menu,
    nodeType,
    hasContent,
    canGroup,
    canUngroup,
    onClose,
    onDuplicate,
    onInfo,
    onCopyNode,
    onCopyImage,
    onCopyImageExternal,
    onSaveAsset,
    onDownload,
    downloading = false,
    onGroup,
    onUngroup,
    onDelete,
}: {
    menu: ContextMenuState;
    nodeType?: string;
    hasContent?: boolean;
    canGroup?: boolean;
    canUngroup?: boolean;
    onClose: () => void;
    onDuplicate: () => void;
    onInfo?: NodeMenuAction;
    onCopyNode?: NodeMenuAction;
    onCopyImage?: NodeMenuAction;
    onCopyImageExternal?: NodeMenuAction;
    onSaveAsset?: NodeMenuAction;
    onDownload?: NodeMenuAction;
    downloading?: boolean;
    onGroup?: () => void;
    onUngroup?: () => void;
    onDelete: () => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const menuRef = useRef<HTMLDivElement>(null);
    const compactLayout = useCanvasCompactLayout();
    useLayoutEffect(() => {
        const element = menuRef.current;
        if (!element) return;
        const updatePosition = () => {
            const visual = window.visualViewport;
            const visualLeft = visual?.offsetLeft || 0;
            const visualTop = visual?.offsetTop || 0;
            const visualWidth = visual?.width || window.innerWidth;
            const visualHeight = visual?.height || window.innerHeight;
            const margin = 8;
            element.style.maxHeight = `${Math.max(0, visualHeight - margin * 2)}px`;
            const rect = element.getBoundingClientRect();
            const left = Math.max(visualLeft + margin, Math.min(menu.x, visualLeft + visualWidth - rect.width - margin));
            const top = Math.max(visualTop + margin, Math.min(menu.y, visualTop + visualHeight - rect.height - margin));
            element.style.left = `${left}px`;
            element.style.top = `${top}px`;
        };
        updatePosition();
        const frame = requestAnimationFrame(updatePosition);
        const visual = window.visualViewport;
        visual?.addEventListener("resize", updatePosition);
        visual?.addEventListener("scroll", updatePosition);
        window.addEventListener("resize", updatePosition);
        return () => {
            cancelAnimationFrame(frame);
            visual?.removeEventListener("resize", updatePosition);
            visual?.removeEventListener("scroll", updatePosition);
            window.removeEventListener("resize", updatePosition);
        };
    }, [menu.x, menu.y, nodeType, hasContent, canGroup, canUngroup]);

    useCanvasDismissablePopover({ open: true, panelRef: menuRef, onClose });

    const actions = menu.type === "node" ? buildCanvasNodeContextMenuActions({ type: nodeType || "", hasContent, canGroup, canUngroup }) : buildCanvasConnectionContextMenuActions();
    const run = (action?: NodeMenuAction) => () => {
        if (action) void action();
        onClose();
    };
    const actionButtons: Record<Exclude<CanvasNodeContextMenuAction, "divider">, { icon: ReactNode; label: string; onClick?: NodeMenuAction; danger?: boolean }> = {
        info: { icon: <Info className="size-4" />, label: t("canvas.nodeToolbar.infoTitle"), onClick: onInfo },
        saveAsset: { icon: <FolderPlus className="size-4" />, label: t("canvas.nodeToolbar.saveAsset"), onClick: onSaveAsset },
        download: { icon: <Download className="size-4" />, label: downloading ? "准备下载中…" : t("common.download"), onClick: onDownload },
        createCopy: { icon: <Copy className="size-4" />, label: t("canvas.node.createCopy"), onClick: onDuplicate },
        copyNode: { icon: <Copy className="size-4" />, label: t("canvas.contextMenu.copyNode"), onClick: onCopyNode },
        copyImage: { icon: <Copy className="size-4" />, label: t("canvas.contextMenu.copyImage"), onClick: onCopyImage },
        copyImageExternal: { icon: <Copy className="size-4" />, label: "复制到剪贴板", onClick: onCopyImageExternal },
        group: { icon: <Group className="size-4" />, label: t("canvas.nodeToolbar.group"), onClick: onGroup },
        ungroup: { icon: <Ungroup className="size-4" />, label: t("canvas.nodeToolbar.ungroup"), onClick: onUngroup },
        delete: { icon: <Trash2 className="size-4" />, label: t("canvas.controls.delete"), onClick: onDelete, danger: true },
    };

    return (
        <div
            ref={menuRef}
            data-canvas-context-menu
            data-canvas-no-zoom
            className="fixed min-w-44 overflow-y-auto rounded-xl border py-1 shadow-2xl"
            style={{ left: menu.x, top: menu.y, zIndex: APP_LAYERS.contextMenu, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {actions.map((action, index) => {
                if (action === "divider") return <div key={`divider-${index}`} className="my-1 border-t" style={{ borderColor: theme.toolbar.border }} />;
                const button = actionButtons[action];
                return <MenuButton key={action} icon={button.icon} label={button.label} onClick={run(button.onClick)} disabled={action === "download" && downloading} danger={button.danger} compact={compactLayout} />;
            })}
        </div>
    );
}

function MenuButton({ icon, label, onClick, compact, danger = false, disabled }: { icon: ReactNode; label: string; onClick?: () => void; compact: boolean; danger?: boolean; disabled?: boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <button type="button" disabled={disabled} className={`flex w-full items-center gap-2 px-3 text-left text-xs transition-colors hover:opacity-80 disabled:opacity-50 ${compact ? "min-h-11" : "py-2"}`} style={{ color: danger ? "#f87171" : theme.node.text }} onClick={onClick}>
            {icon}
            <span>{label}</span>
        </button>
    );
}
