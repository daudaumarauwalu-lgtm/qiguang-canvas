import { APP_LAYERS } from "@/lib/app-layers";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ImageIcon, List, Music2, Upload, Video, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { listNodeDefinitions, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { CanvasNodeType, type ConnectionHandle, type Position, type ViewportTransform } from "@/types/canvas";
import { useCanvasCompactLayout } from "./use-canvas-compact-layout";
import { useCanvasDismissablePopover } from "./use-canvas-dismissable-popover";

export type PendingConnectionCreate =
    | { kind: "single"; connection: ConnectionHandle; position: Position }
    | { kind: "batch"; sourceIds: string[]; position: Position };

export function ConnectionCreateMenu({
    pending,
    viewport,
    containerRef,
    onCreate,
    onClose,
}: {
    pending: PendingConnectionCreate;
    viewport: ViewportTransform;
    containerRef?: RefObject<HTMLDivElement | null>;
    onCreate: (type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Video | CanvasNodeType.Audio) => void;
    onClose: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const compactLayout = useCanvasCompactLayout();
    const menuRef = useRef<HTMLDivElement>(null);
    const floating = useScreenBoundedCreateMenu(menuRef, pending.position, viewport, containerRef);
    useCanvasDismissablePopover({ open: true, panelRef: menuRef, onClose });
    const menu = (
        <div
            ref={menuRef}
            className="fixed overflow-y-auto rounded-[18px] border p-3 shadow-2xl backdrop-blur thin-scrollbar"
            data-connection-create-menu
            data-canvas-no-zoom
            style={{ zIndex: APP_LAYERS.contextMenu, left: floating.left, top: floating.top, width: floating.width, maxHeight: floating.maxHeight, background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-sm font-medium" style={{ color: theme.node.muted }}>
                    {t("canvas.createMenu.fromNode")}
                </span>
                <button type="button" className={`grid place-items-center rounded-lg text-base opacity-55 transition hover:bg-white/10 hover:opacity-100 ${compactLayout ? "size-11" : "size-7"}`} onClick={onClose} aria-label={t("canvas.createMenu.close")}>
                    ×
                </button>
            </div>
            <div className="grid gap-1">
                <ConnectionCreateOption theme={theme} icon={<List className="size-5" />} title={t("canvas.createMenu.text")} description={t("canvas.createMenu.textDescription")} onClick={() => onCreate(CanvasNodeType.Text)} />
                <ConnectionCreateOption theme={theme} icon={<ImageIcon className="size-5" />} title={t("canvas.createMenu.image")} onClick={() => onCreate(CanvasNodeType.Image)} />
                <ConnectionCreateOption theme={theme} icon={<Video className="size-5" />} title={t("canvas.createMenu.video")} onClick={() => onCreate(CanvasNodeType.Video)} />
                <ConnectionCreateOption theme={theme} icon={<Music2 className="size-5" />} title={t("canvas.createMenu.audio")} onClick={() => onCreate(CanvasNodeType.Audio)} />
            </div>
        </div>
    );
    return createPortal(menu, document.body);
}

function useScreenBoundedCreateMenu(menuRef: RefObject<HTMLDivElement | null>, position: Position, viewport: { x: number; y: number; k: number }, containerRef?: RefObject<HTMLDivElement | null>, preferredWidth = 300) {
    const [floating, setFloating] = useState({ left: 12, top: 12, width: preferredWidth, maxHeight: 600 });

    useLayoutEffect(() => {
        const update = () => {
            const visual = window.visualViewport;
            const visualLeft = visual?.offsetLeft || 0;
            const visualTop = visual?.offsetTop || 0;
            const visualWidth = visual?.width || window.innerWidth;
            const visualHeight = visual?.height || window.innerHeight;
            const margin = 12;
            const width = Math.min(preferredWidth, Math.max(0, visualWidth - margin * 2));
            const maxHeight = Math.max(0, visualHeight - margin * 2);
            const container = containerRef?.current?.getBoundingClientRect();
            const requestedLeft = (container?.left || 0) + viewport.x + position.x * viewport.k;
            const requestedTop = (container?.top || 0) + viewport.y + position.y * viewport.k;
            const renderedHeight = Math.min(menuRef.current?.offsetHeight || maxHeight, maxHeight);
            const left = Math.max(visualLeft + margin, Math.min(requestedLeft, visualLeft + visualWidth - margin - width));
            const top = Math.max(visualTop + margin, Math.min(requestedTop, visualTop + visualHeight - margin - renderedHeight));
            setFloating((current) => current.left === left && current.top === top && current.width === width && current.maxHeight === maxHeight ? current : { left, top, width, maxHeight });
        };
        update();
        const frame = requestAnimationFrame(update);
        const visual = window.visualViewport;
        visual?.addEventListener("resize", update);
        visual?.addEventListener("scroll", update);
        window.addEventListener("resize", update);
        return () => {
            cancelAnimationFrame(frame);
            visual?.removeEventListener("resize", update);
            visual?.removeEventListener("scroll", update);
            window.removeEventListener("resize", update);
        };
    }, [containerRef, menuRef, position.x, position.y, preferredWidth, viewport.k, viewport.x, viewport.y]);

    return floating;
}

export function ConnectionCreateOption({ theme, icon, title, description, compact = false, onClick }: { theme: (typeof canvasThemes)[keyof typeof canvasThemes]; icon: React.ReactNode; title: string; description?: string; compact?: boolean; onClick?: () => void }) {
    return (
        <button
            type="button"
            className={`flex w-full cursor-pointer items-center text-left transition ${compact ? "h-12 gap-2.5 rounded-xl px-2" : "h-16 gap-3 rounded-2xl px-3"}`}
            style={{ color: theme.node.text }}
            onClick={onClick}
            onMouseEnter={(event) => (event.currentTarget.style.background = theme.node.fill)}
            onMouseLeave={(event) => (event.currentTarget.style.background = "transparent")}
        >
            <span className={`grid shrink-0 place-items-center ${compact ? "size-8 [&>svg]:size-[18px]" : "size-11 rounded-xl"}`} style={{ background: compact ? "transparent" : theme.node.fill, color: theme.node.muted }}>
                {icon}
            </span>
            <span className="min-w-0 flex-1 overflow-hidden">
                <span className={`flex items-center gap-2 truncate leading-5 ${compact ? "text-[15px] font-medium" : "text-base font-semibold"}`}>{title}</span>
                {description ? (
                    <span className={`block truncate ${compact ? "mt-0.5 text-xs" : "mt-1 text-sm"}`} style={{ color: theme.node.muted }}>
                        {description}
                    </span>
                ) : null}
            </span>
        </button>
    );
}

export function NodeCreateMenu({ position, viewport, containerRef, onCreate, onUpload, onClose }: { position: Position; viewport: ViewportTransform; containerRef?: RefObject<HTMLDivElement | null>; onCreate: (type: string) => void; onUpload: () => void; onClose: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    useNodeRegistryVersion();
    const menuRef = useRef<HTMLDivElement>(null);
    const floating = useScreenBoundedCreateMenu(menuRef, position, viewport, containerRef, 252);
    const definitions = listNodeDefinitions().filter((def) => def.showInCreateMenu !== false);
    useCanvasDismissablePopover({ open: true, panelRef: menuRef, onClose });
    return createPortal(
        <div
            ref={menuRef}
            className="fixed flex flex-col overflow-hidden rounded-2xl border p-2.5 shadow-2xl backdrop-blur"
            data-canvas-node-create-menu
            data-canvas-no-zoom
            style={{ zIndex: APP_LAYERS.contextMenu, left: floating.left, top: floating.top, width: floating.width, maxHeight: floating.maxHeight, background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <div className="mb-1 flex items-center justify-between px-1">
                <span className="text-xs font-medium" style={{ color: theme.node.muted }}>
                    {t("canvas.createMenu.select")}
                </span>
                <button type="button" className="grid size-6 place-items-center rounded-md opacity-55 transition hover:opacity-100" onClick={onClose} aria-label={t("canvas.createMenu.close")}>
                    <X className="size-3.5" />
                </button>
            </div>
            <div className="grid min-h-0 gap-0.5 overflow-x-hidden overflow-y-auto thin-scrollbar">
                {definitions.map((def) => (
                    <ConnectionCreateOption key={def.type} theme={theme} icon={def.icon} title={def.title} description={def.description} compact onClick={() => onCreate(def.type)} />
                ))}
            </div>
            <div role="separator" className="mx-1.5 my-1.5 shrink-0 border-t" style={{ borderColor: theme.node.stroke }} />
            <div className="shrink-0">
                <ConnectionCreateOption theme={theme} icon={<Upload className="size-5" />} title={t("canvas.createMenu.upload")} compact onClick={onUpload} />
            </div>
        </div>, document.body,
    );
}
