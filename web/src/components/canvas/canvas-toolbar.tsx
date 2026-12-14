import { CanvasAddNodeMenu } from "./canvas-add-node-menu";
import { CanvasShortcutsDialog } from "./canvas-shortcuts-dialog";
import { createPortal } from "react-dom";
import { APP_LAYERS } from "@/lib/app-layers";
import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { Button, Dropdown } from "antd";
import { BookOpen, Ellipsis, Group, Hand, Keyboard, MousePointer2, Palette, Redo2, Undo2, Upload } from "lucide-react";
import { useCanvasPromptLibrary } from "./canvas-prompt-library-context";

import { canvasThemes, type CanvasBackgroundMode, type CanvasTheme } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasAppearancePanel } from "@/components/canvas/canvas-appearance-panel";
import { useTranslation } from "react-i18next";
import { useCanvasCompactLayout } from "./use-canvas-compact-layout";
import { canvasPopoverLayout } from "./canvas-popover-layout";
import { useCanvasSoftKeyboardOpen } from "./canvas-mobile-viewport";
import { useCanvasDismissablePopover } from "./use-canvas-dismissable-popover";
import { useCanvasLayout } from "./canvas-layout-context";
import { CANVAS_CHAT_ENTRY_RESERVE, CANVAS_DOCK_INSET } from "@/lib/canvas/canvas-overlay-geometry";

export function CanvasToolbar({
    canvasTool,
    above,
    canUndo,
    canRedo,
    backgroundMode,
    onAddImage,
    onAddVideo,
    onAddAudio,
    onAddScenePlan,
    onAddText,
    onAddGroup,
    onUndo,
    onRedo,
    onUpload,
    onCanvasToolChange,
    onBackgroundModeChange,
}: {
    above?: ReactNode;
    canvasTool: "select" | "pan";
    canUndo: boolean;
    canRedo: boolean;
    backgroundMode: CanvasBackgroundMode;
    onAddImage: () => void;
    onAddVideo: () => void;
    onAddAudio: () => void;
    onAddScenePlan?: () => void;
    onAddText: () => void;
    onAddGroup: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onUpload: () => void;
    onCanvasToolChange: (tool: "select" | "pan") => void;
    onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
}) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const promptLibrary = useCanvasPromptLibrary();
    const { t } = useTranslation();
    const colorTheme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const theme = canvasThemes[colorTheme];
    const [hovered, setHovered] = useState<string | null>(null);
    const [tipX, setTipX] = useState(0);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const [appearanceOpen, setAppearanceOpen] = useState(false);
    const appearancePanelRef = useRef<HTMLDivElement>(null);
    const appearanceTriggerRef = useRef<HTMLElement | null>(null);
    const [appearanceRect, setAppearanceRect] = useState<DOMRect | null>(null);
    const compactLayout = useCanvasCompactLayout();
    const { touch, portrait } = useCanvasLayout();
    const keyboardOpen = useCanvasSoftKeyboardOpen(compactLayout);
    const dockStyle = { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item, boxShadow: colorTheme === "dark" ? "0 18px 45px rgba(0,0,0,.32)" : "0 16px 40px rgba(28,25,23,.12)" };
    // On portrait phones the dock stops before the collapsed chat entry instead of
    // centring between both edges, so the two bottom-right controls never overlap.
    const chatReserved = touch && portrait;
    const dockInsetStyle = chatReserved
        ? { right: `calc(${CANVAS_DOCK_INSET + CANVAS_CHAT_ENTRY_RESERVE}px + env(safe-area-inset-right))` }
        : undefined;
    const hoverStyle = { background: theme.toolbar.itemHover, color: theme.toolbar.activeText };
    const activeStyle = { background: theme.toolbar.activeBg, color: theme.toolbar.activeText };
    const tip = hovered ? toolLabel(hovered, t) : "";
    const touchMoreTriggerRef = useRef<HTMLElement | null>(null);
    const touchMoreItems = [
        { key: "group", label: t("canvas.toolbar.group"), icon: <Group className="size-4" /> },
        ...(promptLibrary ? [{ key: "prompt-library", label: "快捷提示词", icon: <BookOpen className="size-4" /> }] : []),
        { key: "style", label: t("canvas.toolbar.appearance"), icon: <Palette className="size-4" /> },
        { key: "shortcuts", label: t("canvas.shortcuts"), icon: <Keyboard className="size-4" /> },
    ];

    useCanvasDismissablePopover({
        open: appearanceOpen,
        triggerRef: appearanceTriggerRef,
        panelRef: appearancePanelRef,
        onClose: () => setAppearanceOpen(false),
    });

    useEffect(() => {
        if (!appearanceOpen) return;
        const update = () => setAppearanceRect(appearanceTriggerRef.current?.getBoundingClientRect() || null);
        const visual = window.visualViewport;
        update();
        window.addEventListener("resize", update);
        window.addEventListener("scroll", update, true);
        visual?.addEventListener("resize", update);
        visual?.addEventListener("scroll", update);
        return () => {
            window.removeEventListener("resize", update);
            window.removeEventListener("scroll", update, true);
            visual?.removeEventListener("resize", update);
            visual?.removeEventListener("scroll", update);
        };
    }, [appearanceOpen]);

    useEffect(() => {
        if (keyboardOpen) setAppearanceOpen(false);
    }, [keyboardOpen]);

    return (
        <div style={{ zIndex: APP_LAYERS.chrome, ...dockInsetStyle }} data-canvas-toolbar data-canvas-toolbar-keyboard-hidden={keyboardOpen || undefined} className={`pointer-events-none absolute flex ${compactLayout && keyboardOpen ? "hidden" : ""} ${chatReserved ? "justify-start" : "justify-center"} ${compactLayout || touch ? "bottom-[calc(12px+env(safe-area-inset-bottom))] left-[calc(12px+env(safe-area-inset-left))] right-[calc(12px+env(safe-area-inset-right))]" : "bottom-5 left-4 right-4"}`}>
            <div className="pointer-events-none absolute inset-x-0 bottom-full mb-2 flex flex-col items-center gap-2">
                {above}
                {tip ? <DockTip label={tip} x={tipX} theme={theme} /> : null}
            </div>
            <div ref={wrapRef} className={`pointer-events-auto flex max-w-full min-w-0 items-center gap-1 overflow-hidden rounded-xl border shadow-lg backdrop-blur ${chatReserved ? "h-12 w-full px-1" : "h-14 px-2"}`} style={dockStyle}>
                <CanvasAddNodeMenu onAddText={onAddText} onAddImage={onAddImage} onAddVideo={onAddVideo} onAddAudio={onAddAudio} onAddScenePlan={onAddScenePlan} hidden={keyboardOpen} />
                <div data-canvas-tool-toggle className={`flex shrink-0 items-center border-r ${compactLayout ? "pr-0" : "pr-1"}`} style={{ borderColor: theme.toolbar.border }}>
                    <ToolbarButton id={`tool-${canvasTool}`} label={t(`canvas.toolbar.${canvasTool}`)} active hovered={hovered} activeStyle={activeStyle} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipX={setTipX} onHover={setHovered} onClick={() => onCanvasToolChange(canvasTool === "select" ? "pan" : "select")}>
                        {canvasTool === "select" ? <MousePointer2 className="size-4.5" /> : <Hand className="size-4.5" />}
                    </ToolbarButton>
                </div>
                <div data-canvas-toolbar-scroll className={`${compactLayout ? "hide-scrollbar" : "thin-scrollbar"} flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden [&>*]:shrink-0`} onPointerDown={(event) => event.stopPropagation()}>
                <ToolbarButton id="tool-undo" label={t("canvas.undo")} disabled={!canUndo} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipX={setTipX} onHover={setHovered} onClick={onUndo}>
                    <Undo2 className="size-4.5" />
                </ToolbarButton>
                <ToolbarButton id="tool-redo" label={t("canvas.redo")} disabled={!canRedo} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipX={setTipX} onHover={setHovered} onClick={onRedo}>
                    <Redo2 className="size-4.5" />
                </ToolbarButton>
                <Divider theme={theme} />
                {!touch ? <ToolbarButton id="tool-group" label={t("canvas.toolbar.group")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipX={setTipX} onHover={setHovered} onClick={onAddGroup}>
                    <Group className="size-4.5" />
                </ToolbarButton> : null}
                <ToolbarButton id="tool-upload" label={t("canvas.toolbar.upload")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipX={setTipX} onHover={setHovered} onClick={onUpload}>
                    <Upload className="size-4.5" />
                </ToolbarButton>
                {!touch && promptLibrary ? <ToolbarButton id="tool-prompt-library" label="快捷提示词（Ctrl+空格）" active={promptLibrary.open} activeStyle={activeStyle} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipX={setTipX} onHover={setHovered} onClick={promptLibrary.toggle}>
                    <BookOpen className="size-4.5" />
                </ToolbarButton> : null}
                {!touch ? <Divider theme={theme} /> : null}
                {!touch ? <ToolbarButton
                    id="tool-style"
                    label={t("canvas.toolbar.appearance")}
                    active={appearanceOpen}
                    hovered={hovered}
                    activeStyle={activeStyle}
                    hoverStyle={hoverStyle}
                    wrapRef={wrapRef}
                    onTipX={setTipX}
                    onHover={setHovered}
                    onClick={(event) => {
                        appearanceTriggerRef.current = event.currentTarget;
                        setAppearanceRect(event.currentTarget.getBoundingClientRect());
                        setAppearanceOpen((value) => !value);
                    }}
                >
                    <Palette className="size-4.5" />
                </ToolbarButton> : null}
                {!touch ? <ToolbarButton id="tool-shortcuts" label={t("canvas.shortcuts")} hovered={hovered} hoverStyle={hoverStyle} wrapRef={wrapRef} onTipX={setTipX} onHover={setHovered} onClick={() => setShortcutsOpen(true)}>
                    <Keyboard className="size-4.5" />
                </ToolbarButton> : null}
                </div>
                {touch ? (
                    <Dropdown
                        trigger={["click"]}
                        placement="topRight"
                        menu={{
                            items: touchMoreItems,
                            onClick: ({ key }) => {
                                if (key === "group") onAddGroup();
                                else if (key === "prompt-library") promptLibrary?.toggle();
                                else if (key === "style") {
                                    appearanceTriggerRef.current = touchMoreTriggerRef.current;
                                    setAppearanceRect(touchMoreTriggerRef.current?.getBoundingClientRect() || null);
                                    setAppearanceOpen(true);
                                } else if (key === "shortcuts") setShortcutsOpen(true);
                            },
                        }}
                    >
                        <Button
                            ref={(element) => { touchMoreTriggerRef.current = element; }}
                            type="text"
                            aria-label="更多画布工具"
                            data-canvas-toolbar-action="tool-more"
                            className="!h-11 !w-11 !min-w-11 !p-0"
                            style={{ color: theme.toolbar.item }}
                            icon={<Ellipsis className="size-4.5" />}
                            onPointerDown={(event) => event.stopPropagation()}
                        />
                    </Dropdown>
                ) : null}
            </div>

            <CanvasShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
            {appearanceOpen && appearanceRect ? createPortal(
                <div ref={appearancePanelRef} data-canvas-no-zoom className="pointer-events-auto overflow-y-auto thin-scrollbar" style={canvasPopoverLayout(appearanceRect, "top", 272, appearanceTriggerRef.current)}>
                    <CanvasAppearancePanel colorTheme={colorTheme} backgroundMode={backgroundMode} onThemeChange={setTheme} onBackgroundModeChange={onBackgroundModeChange} />
                </div>, document.body
            ) : null}
        </div>
    );
}

function ToolbarButton({
    id,
    label,
    active,
    hovered,
    activeStyle,
    hoverStyle,
    wrapRef,
    onTipX,
    onHover,
    onClick,
    disabled = false,
    danger = false,
    children,
}: {
    id: string;
    label: string;
    active?: boolean;
    hovered: string | null;
    activeStyle?: CSSProperties;
    hoverStyle: CSSProperties;
    wrapRef: RefObject<HTMLDivElement | null>;
    onTipX: (x: number) => void;
    onHover: (id: string | null) => void;
    onClick?: (event: ReactMouseEvent<HTMLElement>) => void;
    disabled?: boolean;
    danger?: boolean;
    children: ReactNode;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const compactLayout = useCanvasCompactLayout();
    const { touch } = useCanvasLayout();

    return (
        <Button
            type="text"
            aria-label={label}
            data-canvas-toolbar-action={id}
            className={`!p-0 ${compactLayout || touch ? "!h-11 !w-11 !min-w-11" : "!h-8 !w-8 !min-w-8"}`}
            disabled={disabled}
            style={active ? activeStyle : hovered === id && !disabled ? hoverStyle : { color: danger ? "#f87171" : theme.toolbar.item, opacity: disabled ? 0.35 : 1 }}
            icon={children}
            onMouseEnter={(event) => {
                onHover(id);
                onTipX(getTipX(wrapRef.current, event.currentTarget));
            }}
            onMouseLeave={() => onHover(null)}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onClick}
        />
    );
}

function Divider({ theme }: { theme: CanvasTheme }) {
    return <div className="mx-1 h-6 w-px" style={{ background: theme.toolbar.border }} />;
}

function DockTip({ label, x, theme }: { label: string; x: number; theme: CanvasTheme }) {
    return (
        <span className="relative self-start -translate-x-1/2 whitespace-nowrap rounded-md px-2 py-1 text-xs shadow-lg" style={{ left: x, background: theme.node.text, color: theme.node.panel }}>
            {label}
        </span>
    );
}

function toolLabel(id: string, t: (key: string) => string) {
    if (id === "tool-prompt-library") return "快捷提示词（Ctrl+空格）";
    if (id === "tool-select") return t("canvas.toolbar.select");
    if (id === "tool-pan") return t("canvas.toolbar.pan");
    if (id === "tool-undo") return t("canvas.undo");
    if (id === "tool-redo") return t("canvas.redo");
    if (id === "tool-group") return t("canvas.toolbar.group");
    if (id === "tool-upload") return t("canvas.toolbar.upload");
    if (id === "tool-shortcuts") return t("canvas.shortcuts");
    if (id === "tool-style") return t("canvas.toolbar.appearance");
    return "";
}

function getTipX(wrap: HTMLDivElement | null, target: HTMLElement) {
    if (!wrap) return 0;
    const wrapBox = wrap.parentElement?.getBoundingClientRect() || wrap.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    return box.left - wrapBox.left + box.width / 2;
}
