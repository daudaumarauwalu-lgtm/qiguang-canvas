import { CONNECTION_HANDLE_GEOMETRY, isPrimaryConnectionButton } from "./canvas-connection-handles-geometry";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { Download, Group, Plus, Ungroup } from "lucide-react";
import { Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { APP_LAYERS } from "@/lib/app-layers";
import { nodeBounds } from "@/lib/canvas/canvas-node-geometry";
import type { CanvasNodeArrangement } from "@/lib/canvas/canvas-node-arrangement";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";
import { CanvasArrangementMenu } from "./canvas-arrangement-menu";

const SELECTION_PAD = 14;
const TOOLBAR_HEIGHT = 48;
const TOOLBAR_EDGE = 8;
const ACTION_WIDTH = 88;

export function getCanvasSelectionToolbarPosition({ left, top, width, actionCount, viewportSize }: { left: number; top: number; width: number; actionCount: number; viewportSize: { width: number; height: number } }) {
    const toolbarWidth = actionCount * ACTION_WIDTH;
    const minimumCenter = Math.min(viewportSize.width / 2, toolbarWidth / 2 + TOOLBAR_EDGE);
    const maximumCenter = Math.max(minimumCenter, viewportSize.width - toolbarWidth / 2 - TOOLBAR_EDGE);
    return {
        left: Math.max(minimumCenter, Math.min(left + width / 2, maximumCenter)),
        // The toolbar is translated upward by its own height, so this keeps its
        // visible top edge within the canvas when a selection reaches the top.
        top: Math.max(TOOLBAR_HEIGHT + TOOLBAR_EDGE, Math.min(top - TOOLBAR_EDGE, viewportSize.height - TOOLBAR_EDGE)),
        maxWidth: Math.max(0, viewportSize.width - TOOLBAR_EDGE * 2),
    };
}

export function getCanvasSelectionConnectionHandlePosition({ left, top, width, height, zoom = 1 }: { left: number; top: number; width: number; height: number; zoom?: number }) {
    return {
        left: left + width + (CONNECTION_HANDLE_GEOMETRY.anchorRadius + CONNECTION_HANDLE_GEOMETRY.visibleGap) * zoom,
        top: top + height / 2,
    };
}

export function getCanvasSelectionConnectionHandleHitSize(zoom = 1) {
    const visualSize = CONNECTION_HANDLE_GEOMETRY.hitWidth * zoom;
    const distanceFromNodes = SELECTION_PAD + (CONNECTION_HANDLE_GEOMETRY.anchorRadius + CONNECTION_HANDLE_GEOMETRY.visibleGap) * zoom;
    const maxNonOverlapping = Math.max(visualSize, (distanceFromNodes - 2) * 2);
    return Math.min(maxNonOverlapping, Math.max(44, visualSize + 16));
}

export function CanvasSelectionToolbar({
    nodes,
    viewport,
    viewportSize,
    showToolbar,
    canDownload,
    downloading,
    canArrange,
    canGroup,
    canUngroup,
    batchSourceIds = [],
    onDownload,
    onArrange,
    onGroup,
    onUngroup,
    onBatchConnectStart,
}: {
    nodes: CanvasNodeData[];
    viewport: ViewportTransform;
    viewportSize: { width: number; height: number };
    showToolbar: boolean;
    canDownload: boolean;
    downloading: boolean;
    canArrange: boolean;
    canGroup: boolean;
    canUngroup: boolean;
    batchSourceIds?: string[];
    onDownload: () => void;
    onArrange: (arrangement: CanvasNodeArrangement) => void;
    onGroup: () => void;
    onUngroup: () => void;
    onBatchConnectStart?: (event: ReactMouseEvent<HTMLButtonElement> | ReactPointerEvent<HTMLButtonElement>, sourceIds: string[], anchor: { x: number; y: number }) => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    if (nodes.length < 2) return null;

    const bounds = nodeBounds(nodes);
    const left = viewport.x + bounds.left * viewport.k - SELECTION_PAD;
    const top = viewport.y + bounds.top * viewport.k - SELECTION_PAD;
    const width = (bounds.right - bounds.left) * viewport.k + SELECTION_PAD * 2;
    const height = (bounds.bottom - bounds.top) * viewport.k + SELECTION_PAD * 2;
    const showActions = showToolbar && (canArrange || canDownload || canGroup || canUngroup);
    const showBatchHandle = showToolbar && batchSourceIds.length > 0 && Boolean(onBatchConnectStart);
    const batchHandlePosition = getCanvasSelectionConnectionHandlePosition({ left, top, width, height, zoom: viewport.k });
    const batchHandleHitSize = getCanvasSelectionConnectionHandleHitSize(viewport.k);
    const toolbarPosition = getCanvasSelectionToolbarPosition({ left, top, width, actionCount: Number(canArrange) + Number(canDownload) + Number(canGroup) + Number(canUngroup), viewportSize });

    return (
        <>
            <svg className="pointer-events-none absolute overflow-visible" style={{ left, top, width, height, zIndex: APP_LAYERS.selection }}>
                <rect
                    data-canvas-selection-outline
                    x={1}
                    y={1}
                    width={Math.max(width - 2, 0)}
                    height={Math.max(height - 2, 0)}
                    rx={16}
                    ry={16}
                    fill={theme.canvas.selectionFill}
                    stroke={theme.canvas.selectionStroke}
                    strokeOpacity={0.55}
                    strokeWidth={1.5}
                    strokeDasharray="7 5"
                    strokeLinecap="round"
                />
            </svg>
            {showBatchHandle ? (
                <button
                    type="button"
                    data-canvas-selection-connection-handle
                    className="group/batch-handle absolute grid cursor-crosshair place-items-center border-0 bg-transparent p-0 focus-visible:outline-none"
                    style={{ ...batchHandlePosition, width: batchHandleHitSize, height: batchHandleHitSize, borderRadius: "50%", transform: "translate(-50%, -50%)", zIndex: APP_LAYERS.selection, touchAction: "none" }}
                    aria-label={`从选中的 ${batchSourceIds.length} 个节点创建连线`}
                    onPointerDown={(event) => {
                        event.stopPropagation();
                        // Touch does not synthesize the mouse events that start the desktop path.
                        if (event.pointerType !== "touch" || !isPrimaryConnectionButton(event.button)) return;
                        event.preventDefault();
                        onBatchConnectStart?.(event, batchSourceIds, { x: bounds.right, y: (bounds.top + bounds.bottom) / 2 });
                    }}
                    onMouseDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!isPrimaryConnectionButton(event.button)) return;
                        onBatchConnectStart?.(event, batchSourceIds, { x: bounds.right, y: (bounds.top + bounds.bottom) / 2 });
                    }}
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); }}
                >
                    <span
                        className="pointer-events-none grid place-items-center"
                        style={{ transform: `scale(${viewport.k})` }}
                    >
                        <span
                            className="grid place-items-center rounded-full border-2 shadow-[0_4px_14px_rgba(0,0,0,.16)] backdrop-blur-sm transition-transform duration-150 group-hover/batch-handle:scale-110"
                            style={{ width: CONNECTION_HANDLE_GEOMETRY.visualDiameter, height: CONNECTION_HANDLE_GEOMETRY.visualDiameter, background: theme.toolbar.panel, borderColor: theme.canvas.selectionStroke, color: theme.canvas.selectionStroke }}
                        >
                            <Plus aria-hidden size={CONNECTION_HANDLE_GEOMETRY.plusSize} strokeWidth={2.4} />
                        </span>
                    </span>
                </button>
            ) : null}
            {showActions ? (
                <div
                    className="absolute flex h-12 -translate-x-1/2 -translate-y-full items-center overflow-x-auto overflow-y-hidden rounded-[18px] border border-black/10 bg-white text-[15px] text-[#242529] shadow-[0_8px_28px_rgba(15,23,42,.12)] [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
                    style={{ ...toolbarPosition, zIndex: APP_LAYERS.selection }}
                    onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                    {canArrange ? <CanvasArrangementMenu onArrange={onArrange} /> : null}
                    {canDownload ? <SelectionAction title={t("canvas.nodeToolbar.batchDownloadTitle")} label={downloading ? "准备下载中…" : t("canvas.nodeToolbar.batchDownload")} icon={<Download className="size-4" />} onClick={onDownload} disabled={downloading} /> : null}
                    {canGroup ? <SelectionAction title={t("canvas.nodeToolbar.groupTitle")} label={t("canvas.nodeToolbar.group")} icon={<Group className="size-4" />} onClick={onGroup} /> : null}
                    {canUngroup ? <SelectionAction title={t("canvas.nodeToolbar.ungroupTitle")} label={t("canvas.nodeToolbar.ungroup")} icon={<Ungroup className="size-4" />} onClick={onUngroup} /> : null}
                </div>
            ) : null}
        </>
    );
}

function SelectionAction({ title, label, icon, onClick, disabled = false }: { title: string; label: string; icon: ReactNode; onClick: () => void; disabled?: boolean }) {
    return (
        <Tooltip title={title} placement="top" mouseEnterDelay={0.2} color="#ffffff" styles={{ root: { color: "#242529", boxShadow: "0 8px 24px rgba(15,23,42,.16)", fontSize: 13, fontWeight: 500 } }}>
            <button type="button" className="group relative flex h-[46px] shrink-0 items-center whitespace-nowrap px-1.5 disabled:opacity-50" onClick={onClick} aria-label={title} disabled={disabled}>
                <span className="flex h-9 items-center gap-2 rounded-lg px-2.5 transition group-hover:bg-[#f0f0f1]">
                    {icon}
                    <span>{label}</span>
                </span>
            </button>
        </Tooltip>
    );
}
