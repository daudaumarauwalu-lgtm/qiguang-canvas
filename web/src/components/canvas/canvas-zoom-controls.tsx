import { canvasDesktopNavigationBottom } from "./canvas-touch-chrome";
import { CanvasShortcutsDialog } from "./canvas-shortcuts-dialog";
import { useCanvasSoftKeyboardOpen } from "./canvas-mobile-viewport";
import { APP_LAYERS } from "@/lib/app-layers";
import { ChevronLeft, ChevronRight, Compass, Focus, Settings, Magnet, GitBranch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Popover, Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { CANVAS_SCALE_MAX, clampCanvasScale } from "@/lib/canvas/canvas-viewport";
import { type CanvasSettingsAppearance } from "./canvas-settings-panel";
import sliderStyles from "./canvas-slider-panel.module.css";
import { CanvasSettingsDialog } from "./canvas-settings-dialog";
import { useSettingsDialogStore } from "@/stores/use-settings-dialog-store";
import { CanvasVolumeControl } from "./canvas-volume-control";
import { useCanvasCompactLayout } from "./use-canvas-compact-layout";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { useCanvasLayout } from "./canvas-layout-context";
import { useCanvasDismissablePopover } from "./use-canvas-dismissable-popover";

type CanvasZoomControlsProps = {
    viewportWidth: number;
    scale: number;
    minScale: number;
    onScaleChange: (scale: number) => void;
    onReset: () => void;
    isMiniMapOpen: boolean;
    onToggleMiniMap: () => void;
    onClear: () => void;
    appearance?: CanvasSettingsAppearance;
};

export function CanvasZoomControls({ viewportWidth, scale, minScale, onScaleChange, onReset, isMiniMapOpen, onToggleMiniMap, onClear, appearance }: CanvasZoomControlsProps) {
    const [zoomOpen, setZoomOpen] = useState(false);
    const zoomPanelRef = useRef<HTMLDivElement>(null);
    const zoomTriggerRef = useRef<HTMLSpanElement>(null);
    const snapEnabled = useCanvasPreferencesStore(state => state.nodeSnapEnabled);
    const hideConnections = useCanvasPreferencesStore(state => state.hideConnections);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const [touchExpanded, setTouchExpanded] = useState(false);
    const controlsRef = useRef<HTMLDivElement>(null);
    const compactLayout = useCanvasCompactLayout();
    const { touch } = useCanvasLayout();
    const controlsExpanded = touch ? touchExpanded : true;
    const { t } = useTranslation();
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const dockStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item, boxShadow: colorTheme === "dark" ? "0 18px 45px rgba(0,0,0,.32)" : "0 16px 40px rgba(28,25,23,.12)" };
    const activeStyle = { background: theme.toolbar.activeBg, color: theme.toolbar.activeText };
    const controlButtonClass = touch ? "!h-10 !w-10 !min-w-10 !p-0" : compactLayout ? "!h-11 !w-11 !min-w-11 !p-0" : "!h-8 !w-8 !min-w-8 !p-0";
    const keyboardOpen = useCanvasSoftKeyboardOpen(compactLayout);

    useEffect(() => { if (!controlsExpanded || keyboardOpen) setZoomOpen(false); }, [controlsExpanded, keyboardOpen]);
    useCanvasDismissablePopover({ open: zoomOpen, triggerRef: zoomTriggerRef, panelRef: zoomPanelRef, onClose: () => setZoomOpen(false) });
    const slider = <input type="range" aria-label={t("canvas.zoom")} min={minScale * 100} max={CANVAS_SCALE_MAX * 100} step="any" value={scale * 100}
        className={touch ? "h-16 w-4" : "h-28 w-5"} style={{ writingMode: "vertical-lr", direction: "rtl", accentColor: theme.node.activeStroke }}
        onChange={event => onScaleChange(clampCanvasScale(Number(event.target.value) / 100, minScale))} />;

    return (
        <div ref={controlsRef} style={{ zIndex: APP_LAYERS.chrome, bottom: touch ? undefined : canvasDesktopNavigationBottom(viewportWidth), display: keyboardOpen ? "none" : undefined }} data-canvas-zoom-controls data-canvas-no-zoom className={touch ? "absolute left-0 top-1/2 flex max-h-[calc(100%-176px)] -translate-y-1/2 items-center" : "absolute left-6 flex max-w-[calc(100%-48px)] items-center"} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
            <div data-canvas-zoom-panel className={`${controlsExpanded ? "flex" : "hidden"} items-center border ${touch ? "backdrop-blur max-h-[calc(100dvh-176px)] flex-col overflow-y-auto rounded-r-xl gap-0.5 px-0.5 py-1" : "min-w-0 overflow-x-auto rounded-xl gap-1 p-1"}`} style={dockStyle}>
                <Tooltip title={isMiniMapOpen ? t("canvas.miniMapClose") : t("canvas.miniMapOpen")}>
                    <Button
                        type="text"
                        className={controlButtonClass}
                        style={isMiniMapOpen ? activeStyle : { color: theme.toolbar.item }}
                        icon={<Compass className="size-4" />}
                        onClick={onToggleMiniMap}
                        aria-label={isMiniMapOpen ? t("canvas.miniMapClose") : t("canvas.miniMapOpen")}
                    />
                </Tooltip>
                <Tooltip title={snapEnabled ? "关闭吸附与辅助线" : "开启吸附与辅助线"}>
                    <Button type="text" className={controlButtonClass} aria-label="节点吸附" aria-pressed={snapEnabled} icon={<Magnet className="size-4" />} style={snapEnabled ? activeStyle : { color: theme.toolbar.item }} onClick={() => useCanvasPreferencesStore.getState().setNodeSnapEnabled(!snapEnabled)} />
                </Tooltip>
                <Tooltip title={hideConnections ? "显示全部连线" : "隐藏连线，选中节点查看上下游"}>
                    <Button type="text" className={controlButtonClass} aria-label="隐藏节点连线" aria-pressed={hideConnections} icon={<GitBranch className="size-4" />} style={hideConnections ? activeStyle : { color: theme.toolbar.item }} onClick={() => useCanvasPreferencesStore.getState().setHideConnections(!hideConnections)} />
                </Tooltip>
                <Tooltip title={t("canvas.resetView")}>
                    <Button type="text" className={controlButtonClass} style={{ color: theme.toolbar.item }} icon={<Focus className="size-4" />} onClick={onReset} aria-label={t("canvas.resetView")} />
                </Tooltip>
                {touch ? <><Tooltip title={t("canvas.zoom")}>{slider}</Tooltip><span className="w-10 text-center text-xs tabular-nums" style={{ color: theme.node.muted }}>{Math.round(scale * 100)}%</span></> :
                    <Popover trigger="click" placement="top" arrow={false} open={zoomOpen} onOpenChange={setZoomOpen} content={
                        <div ref={zoomPanelRef} data-canvas-no-zoom data-canvas-zoom-popover className={sliderStyles.panel} onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
                            <span className="text-xs">缩放</span>{slider}<span className="text-xs tabular-nums">{Math.round(scale * 100)}%</span>
                        </div>
                    }><span ref={zoomTriggerRef}><Button type="text" className="!h-8 !min-w-14 !px-2 tabular-nums" aria-label="画布缩放比例" aria-expanded={zoomOpen} style={{ color: theme.toolbar.item }}>{Math.round(scale * 100)}%</Button></span></Popover>}
                <Button type="text" className={controlButtonClass} style={{ color: theme.toolbar.item }} icon={<Settings className="size-4" />} aria-label={t("canvas.toolbar.settings")} onClick={() => useSettingsDialogStore.getState().open({ category: "playback" })} />
                <CanvasVolumeControl touch={touch} />
            </div>
            {touch && <Button type="text" data-canvas-zoom-toggle aria-expanded={controlsExpanded} aria-label={controlsExpanded ? "收起画布工具" : "展开画布工具"} className="!h-10 !w-5 !min-w-5 !rounded-l-none !rounded-r-lg !border !p-0" style={dockStyle} icon={controlsExpanded ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />} onClick={() => setTouchExpanded(value => !value)} />}
            <CanvasSettingsDialog appearance={appearance} onShortcuts={() => setShortcutsOpen(true)} onClear={onClear} />
            <CanvasShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </div>
    );
}
