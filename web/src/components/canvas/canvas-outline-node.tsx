import { memo, useState } from "react";
import type { CanvasNodeProps } from "./canvas-node";
import { canvasThemes } from "@/lib/canvas-theme";
import { resolveCanvasGroupStyle } from "@/lib/canvas/canvas-group-style";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType } from "@/types/canvas";

type CanvasOutlineNodeProps = Pick<CanvasNodeProps,
    "data" | "scale" | "isSelected" | "isRelated" | "isFocusRelated" | "isConnectionTarget" | "isDuplicateConnectionTarget" |
    "referenceSelectionState" | "isGroupDropTarget" | "onMouseDown" | "onSelectCapture" | "onHoverStart" |
    "onHoverEnd" | "onSelectReference" | "onContextMenu"
>;

export const CanvasOutlineNode = memo(function CanvasOutlineNode({
    data,
    scale,
    isSelected,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    isDuplicateConnectionTarget = false,
    referenceSelectionState,
    isGroupDropTarget = false,
    onMouseDown,
    onSelectCapture,
    onHoverStart,
    onHoverEnd,
    onSelectReference,
    onContextMenu,
}: CanvasOutlineNodeProps) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const [hovered, setHovered] = useState(false);
    const isGroup = data.type === CanvasNodeType.Group;
    const groupStyle = isGroup ? resolveCanvasGroupStyle(data.metadata?.groupColor, colorTheme, theme) : undefined;
    const active = isSelected || isFocusRelated || isConnectionTarget || isGroupDropTarget;
    const borderColor = groupStyle?.frame || (active ? theme.node.selectionStroke : isRelated ? theme.node.muted : theme.node.stroke);
    const screenPixel = 1 / Math.max(0.05, scale);

    return <div
        data-node-id={data.id}
        data-node-outline
        className={`node-element absolute select-none rounded-lg ${isGroup ? "z-[5]" : isSelected ? "z-50" : "z-10"}`}
        style={{
            translate: `${data.position.x}px ${data.position.y}px`,
            width: data.width,
            height: data.height,
            contain: "layout style paint",
            border: `${screenPixel}px ${isGroup ? "dashed" : "solid"} ${borderColor}`,
            background: `color-mix(in srgb, ${isGroup ? borderColor : theme.node.fill} ${isGroup ? 4 : 12}%, transparent)`,
            boxShadow: active ? `0 0 0 ${screenPixel * 2}px color-mix(in srgb, ${theme.node.selectionStroke} 27%, transparent)` : undefined,
            cursor: isDuplicateConnectionTarget || referenceSelectionState === "disabled" ? "not-allowed" : undefined,
            touchAction: "none",
        }}
        onMouseDownCapture={(event) => {
            if (!referenceSelectionState) onSelectCapture?.(event, data.id);
        }}
        onMouseDown={(event) => {
            if (event.button !== 0) return;
            if (referenceSelectionState === "available") {
                event.stopPropagation();
                onSelectReference?.(data.id);
                return;
            }
            if (!referenceSelectionState) onMouseDown(event, data.id);
        }}
        onMouseEnter={() => {
            setHovered(true);
            onHoverStart(data.id);
        }}
        onMouseLeave={() => {
            setHovered(false);
            onHoverEnd(data.id);
        }}
        onContextMenu={(event) => {
            if (referenceSelectionState) event.preventDefault();
            else onContextMenu(event, data.id);
        }}
    >
        {referenceSelectionState && (referenceSelectionState !== "available" || hovered) ? <div
            className="pointer-events-none absolute inset-0 rounded-[inherit]"
            style={{ background: `color-mix(in srgb, ${theme.canvas.background} 60%, transparent)`, boxShadow: referenceSelectionState === "available" ? `inset 0 0 0 ${screenPixel * 2}px ${theme.node.selectionStroke}` : undefined }}
        /> : null}
    </div>;
});
