import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { APP_LAYERS } from "@/lib/app-layers";
import { CanvasEditorLayerContext, CanvasPromptLayerContext } from "./canvas-editor-layer";
import { CanvasPanningContext } from "./canvas-viewport-context";

import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { CANVAS_SCALE_MIN, canvasGridScreenSpacing, clampCanvasScale, clampCanvasViewport } from "@/lib/canvas/canvas-viewport";
import { isCanvasSettingsPopoverTarget } from "@/lib/canvas/canvas-interaction-target";
import { ignoresCanvasShortcutTarget } from "@/lib/canvas/canvas-shortcut-target";
import { useThemeStore } from "@/stores/use-theme-store";
import type { ViewportTransform } from "@/types/canvas";
import { useCanvasTouchGestures, type CanvasTouchGestureHandlers } from "./use-canvas-touch-gestures";
import { useCanvasWheelZoom } from "./use-canvas-wheel-zoom";
import { CanvasZoomRuler, type CanvasZoomRulerHandle } from "./canvas-zoom-ruler";
import { useCanvasLayout } from "./canvas-layout-context";

type InfiniteCanvasProps = {
    containerRef: React.RefObject<HTMLDivElement | null>;
    workspaceRef?: React.RefObject<HTMLElement | null>;
    viewport: ViewportTransform;
    minScale?: number;
    tool: "select" | "pan";
    backgroundMode?: CanvasBackgroundMode;
    onViewportChange: (viewport: ViewportTransform) => void;
    onCanvasMouseDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
    onCanvasDeselect?: () => void;
    onCanvasDoubleClick?: (event: { clientX: number; clientY: number }) => void;
    onContextMenu?: (event: React.MouseEvent) => void;
    onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
    touchGestures?: CanvasTouchGestureHandlers;
    isExternalTouchGestureActive?: () => boolean;
    cancelExternalTouchGesture?: () => void;
    backgroundOverlay?: React.ReactNode;
    foregroundOverlay?: React.ReactNode;
    children: React.ReactNode;
};

export function shouldStartCanvasPan({
    button,
    buttons,
    tool,
    isSpacePressed,
    ctrlKey,
    isBackgroundClick,
    isEditableTarget,
    isConnectionHandle,
}: {
    button: number;
    buttons: number;
    tool: "select" | "pan";
    isSpacePressed: boolean;
    ctrlKey: boolean;
    isBackgroundClick: boolean;
    isEditableTarget: boolean;
    isConnectionHandle: boolean;
}) {
    const isMiddlePan = button === 1 && buttons === 4;
    if (isMiddlePan) return true;
    const isExplicitPan = (tool === "pan" && !ctrlKey && !isSpacePressed) || (tool === "select" && isSpacePressed);
    if (isConnectionHandle && !isExplicitPan) return false;
    if (button !== 0 || isEditableTarget) return false;
    if (isExplicitPan) return true;
    const temporaryTool = ctrlKey || isSpacePressed;
    const activeTool = temporaryTool ? (tool === "select" ? "pan" : "select") : tool;
    return activeTool === "pan" && isBackgroundClick;
}

export function InfiniteCanvas({
    containerRef,
    workspaceRef,
    viewport,
    minScale = CANVAS_SCALE_MIN,
    tool,
    backgroundMode = "dots",
    onViewportChange,
    onCanvasMouseDown,
    onCanvasDeselect,
    onCanvasDoubleClick,
    onContextMenu,
    onDrop,
    touchGestures,
    isExternalTouchGestureActive,
    cancelExternalTouchGesture,
    backgroundOverlay,
    foregroundOverlay,
    children,
}: InfiniteCanvasProps) {
    const [editorHost, setEditorHost] = useState<HTMLDivElement | null>(null);
    const [promptHost, setPromptHost] = useState<HTMLDivElement | null>(null);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { touch, compact } = useCanvasLayout();
    const promptLayer = useMemo(() => ({ host: promptHost }), [promptHost]);
    const rulerRef = useRef<CanvasZoomRulerHandle>(null);
    const showZoomRuler = useCallback(() => rulerRef.current?.show(), []);
    const panState = useRef({
        isPanning: false,
        pointerId: -1,
        startX: 0,
        startY: 0,
        initialX: 0,
        initialY: 0,
        hasMoved: false,
        startedOnBackground: false,
    });
    const nativeMediaPanOrigin = useRef<{ pointerId: number; x: number; y: number; media: Element } | null>(null);
    const scaleRef = useRef(viewport.k);
    const frameRef = useRef<number | null>(null);
    const nextViewportRef = useRef<ViewportTransform | null>(null);
    const [isSpacePressed, setIsSpacePressed] = useState(false);
    const [isControlPressed, setIsControlPressed] = useState(false);
    const [isPanning, setIsPanning] = useState(false);
    const [nativeNavigationEdgesEnabled, setNativeNavigationEdgesEnabled] = useState(false);
    useCanvasWheelZoom(containerRef, workspaceRef, viewport, onViewportChange, minScale, showZoomRuler);
    const handleTouchPointerDown = useCanvasTouchGestures({ containerRef, tool, viewport, onViewportChange, handlers: touchGestures, onCanvasDoubleTap: (point) => onCanvasDoubleClick?.({ clientX: point.x, clientY: point.y }), isExternalGestureActive: isExternalTouchGestureActive, cancelExternalGesture: cancelExternalTouchGesture, minScale, onZoomActivity: showZoomRuler });

    useEffect(() => {
        const mediaQuery = window.matchMedia("(hover: none) and (pointer: coarse)");
        const rootStyle = containerRef.current?.ownerDocument.documentElement.style;
        let restoreOverscroll: (() => void) | undefined;
        const update = () => {
            setNativeNavigationEdgesEnabled(mediaQuery.matches);
            if (touch || mediaQuery.matches) {
                restoreOverscroll?.();
                restoreOverscroll = undefined;
                return;
            }
            if (!rootStyle || restoreOverscroll) return;
            // The viewport owns history swipes, including over body-portalled panels.
            // Keep the canvas overflow-clip and native panel scrolling unchanged.
            const value = rootStyle.getPropertyValue("overscroll-behavior-x");
            const priority = rootStyle.getPropertyPriority("overscroll-behavior-x");
            rootStyle.setProperty("overscroll-behavior-x", "none");
            restoreOverscroll = () => {
                if (value) rootStyle.setProperty("overscroll-behavior-x", value, priority);
                else rootStyle.removeProperty("overscroll-behavior-x");
            };
        };
        update();
        mediaQuery.addEventListener("change", update);
        return () => {
            mediaQuery.removeEventListener("change", update);
            restoreOverscroll?.();
        };
    }, [containerRef, touch]);

    useEffect(() => {
        scaleRef.current = clampCanvasScale(viewport.k, minScale);
    }, [minScale, viewport.k]);

    useEffect(
        () => () => {
            if (frameRef.current) cancelAnimationFrame(frameRef.current);
        },
        [],
    );

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Control") setIsControlPressed(true);
            if (event.key === "Control" || event.key === "Meta") setIsSpacePressed(false);
            if (event.code !== "Space") return;
            if (event.ctrlKey || event.metaKey || event.isComposing) return;
            if (ignoresCanvasShortcutTarget(event.target)) return;
            event.preventDefault();
            setIsSpacePressed(true);
        };

        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code === "Space") {
                if (!ignoresCanvasShortcutTarget(event.target)) event.preventDefault();
                setIsSpacePressed(false);
            }
            if (event.key === "Control") setIsControlPressed(false);
        };

        const handleBlur = () => {
            setIsSpacePressed(false);
            setIsControlPressed(false);
        };

        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", handleBlur);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", handleBlur);
        };
    }, []);

    const beginPan = (event: React.PointerEvent<HTMLDivElement>, origin: { x: number; y: number }, startedOnBackground: boolean) => {
        event.preventDefault();
        event.stopPropagation();
        // Native controls may retain capture despite forwarding later moves.
        // Window move/up listeners still finish the same pan if capture is denied.
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            /* pointer capture is optional */
        }
        nativeMediaPanOrigin.current = null;
        panState.current = {
            isPanning: true,
            pointerId: event.pointerId,
            startX: origin.x,
            startY: origin.y,
            initialX: viewport.x,
            initialY: viewport.y,
            hasMoved: false,
            startedOnBackground,
        };
        setIsPanning(true);
        document.body.style.cursor = "grabbing";
    };

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        // Route touch before child capture (including resize), without starting
        // a second mouse selection/pan for the same pointer.
        handleTouchPointerDown(event);
        if (event.pointerType === "touch" || event.isPropagationStopped()) return;
        nativeMediaPanOrigin.current = null;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-native-navigation]")) return;
        const isMiddlePan = event.button === 1 && event.buttons === 4;
        const isConnectionHandle = Boolean(target?.closest("[data-canvas-connection-handle]"));
        const isExplicitPan = (tool === "pan" && !event.ctrlKey && !isSpacePressed) || (tool === "select" && isSpacePressed);
        // Handles own connection gestures; cancelling pointerdown here would
        // suppress their desktop mousedown before a connection can begin.
        if (!isMiddlePan && !isExplicitPan && isConnectionHandle) return;
        // Middle-button panning is intentionally available over every canvas
        // child, including native media controls. Only the external navigation
        // edge remains outside the canvas interaction area.
        if (!isMiddlePan && (target?.closest("[data-canvas-no-zoom]") || isCanvasSettingsPopoverTarget(target))) return;
        if (!isMiddlePan && target?.closest("[data-connection-create-menu]")) return;
        const isBackgroundClick = !target?.closest("[data-node-id],[data-connection-id]");
        const isEditableTarget = ignoresCanvasShortcutTarget(event.target);
        // Selection/pan prevent pointerdown's default focus change. Explicitly
        // return keyboard ownership from the side panel to the blank canvas.
        if (event.button === 0 && isBackgroundClick && !isEditableTarget) event.currentTarget.focus({ preventScroll: true });
        const shouldPan = shouldStartCanvasPan({
            button: event.button,
            buttons: event.buttons,
            tool,
            isSpacePressed,
            ctrlKey: event.ctrlKey,
            isBackgroundClick,
            isEditableTarget,
            isConnectionHandle,
        });

        if (shouldPan) {
            beginPan(event, { x: event.clientX, y: event.clientY }, isBackgroundClick);
            return;
        }

        if (event.button === 0 && isBackgroundClick) {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            onCanvasMouseDown?.(event);
        }
    };

    const handleNativeMediaPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.pointerType !== "mouse" || panState.current.isPanning) return;
        if (event.buttons === 0) {
            const target = event.target instanceof Element ? event.target : null;
            const media = target?.closest("video[controls],audio[controls]");
            nativeMediaPanOrigin.current = media && event.currentTarget.contains(media) ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY, media } : null;
        } else {
            const origin = nativeMediaPanOrigin.current;
            // Chromium's native media controls can consume pointerdown even
            // before document capture. Recover that middle drag at its original
            // hover point, then use the same canvas pan owner and update path.
            if (event.buttons === 4 && origin?.pointerId === event.pointerId && event.currentTarget.contains(origin.media)) beginPan(event, origin, false);
            else nativeMediaPanOrigin.current = null;
        }
    };

    const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom],[data-node-id],[data-connection-id]") || isCanvasSettingsPopoverTarget(target)) return;
        onCanvasDoubleClick?.(event);
    };

    useEffect(() => {
        const handlePointerMove = (event: PointerEvent) => {
            if (!panState.current.isPanning || event.pointerId !== panState.current.pointerId) return;

            const dx = event.clientX - panState.current.startX;
            const dy = event.clientY - panState.current.startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                panState.current.hasMoved = true;
            }

            nextViewportRef.current = clampCanvasViewport({
                x: panState.current.initialX + dx,
                y: panState.current.initialY + dy,
                k: scaleRef.current,
            }, minScale);
            if (frameRef.current) return;
            frameRef.current = requestAnimationFrame(() => {
                frameRef.current = null;
                if (nextViewportRef.current) onViewportChange(nextViewportRef.current);
            });
        };

        const handlePointerUp = (event?: PointerEvent) => {
            nativeMediaPanOrigin.current = null;
            if (!panState.current.isPanning) return;
            if (event && event.pointerId !== panState.current.pointerId) return;
            if (event?.type === "pointerup") handlePointerMove(event);
            if (frameRef.current) cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
            if (nextViewportRef.current) onViewportChange(nextViewportRef.current);
            nextViewportRef.current = null;

            if (event?.type === "pointerup" && !panState.current.hasMoved && panState.current.startedOnBackground) {
                onCanvasDeselect?.();
            }
            panState.current.isPanning = false;
            setIsPanning(false);
            document.body.style.cursor = "";
        };
        const handleBlur = () => handlePointerUp();

        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", handlePointerUp);
        window.addEventListener("blur", handleBlur);
        return () => {
            window.removeEventListener("pointermove", handlePointerMove);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", handlePointerUp);
            window.removeEventListener("blur", handleBlur);
            document.body.style.cursor = "";
        };
    }, [minScale, onCanvasDeselect, onViewportChange]);

    const temporaryTool = isControlPressed || isSpacePressed;
    const activeTool = temporaryTool ? (tool === "select" ? "pan" : "select") : tool;
    const cursor = isPanning ? "grabbing" : activeTool === "pan" ? "grab" : undefined;

    // Only the viewport transform moves the canvas. `hidden` also allows native
    // focus/scrollIntoView to scroll this root, making hit tests disagree with it.
    return (
        <div
            ref={containerRef}
            data-infinite-canvas-root
            tabIndex={-1}
            className="relative h-full w-full select-none overflow-clip outline-none"
            style={{ background: theme.canvas.background, cursor }}
            onPointerDownCapture={handlePointerDown}
            onMouseDownCapture={(event) => {
                if (panState.current.isPanning) {
                    event.preventDefault();
                    event.stopPropagation();
                }
            }}
            onPointerMoveCapture={handleNativeMediaPointerMove}
            onPointerLeave={() => {
                nativeMediaPanOrigin.current = null;
            }}
            onDoubleClick={handleDoubleClick}
            onContextMenu={onContextMenu}
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
        >
            <CanvasZoomRuler ref={rulerRef} scale={viewport.k} minScale={minScale} compact={compact || touch} />
            <CanvasGrid viewport={viewport} mode={backgroundMode} touch={touch} />
            <div data-canvas-touch-surface className="absolute inset-0 z-0" style={{ touchAction: "none" }} />
            <div
                aria-hidden="true"
                data-canvas-native-navigation="left"
                data-canvas-no-zoom
                className="absolute inset-y-0 left-0 w-3"
                style={{ zIndex: APP_LAYERS.navigation, pointerEvents: nativeNavigationEdgesEnabled ? "auto" : "none", touchAction: "auto" }}
            />
            <div
                aria-hidden="true"
                data-canvas-native-navigation="right"
                data-canvas-no-zoom
                className="absolute inset-y-0 right-0 w-3"
                style={{ zIndex: APP_LAYERS.navigation, pointerEvents: nativeNavigationEdgesEnabled ? "auto" : "none", touchAction: "auto" }}
            />
            {backgroundOverlay}
            <div
                data-canvas-world-layer
                className="absolute origin-top-left"
                style={{
                    zIndex: APP_LAYERS.canvas,
                    transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`,
                }}
            >
                <CanvasEditorLayerContext.Provider value={editorHost}>
                    <CanvasPromptLayerContext.Provider value={promptLayer}>{children}</CanvasPromptLayerContext.Provider>
                </CanvasEditorLayerContext.Provider>
            </div>
            <CanvasPanningContext.Provider value={isPanning}>{foregroundOverlay}</CanvasPanningContext.Provider>
            <div data-canvas-editor-layer className="pointer-events-none absolute inset-0 z-[var(--editor-layer)] has-[[data-canvas-touch-prompt=expanded]]:z-[var(--focused-editor-layer)]" style={{ "--editor-layer": APP_LAYERS.editor, "--focused-editor-layer": APP_LAYERS.focusedEditor } as React.CSSProperties}>
                <div data-canvas-editor-transform ref={setEditorHost} className="absolute origin-top-left" style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})` }} />
                <div ref={setPromptHost} data-canvas-prompt-layer className="pointer-events-none absolute inset-0" />
            </div>
        </div>
    );
}

function CanvasGrid({ viewport, mode, touch }: { viewport: ViewportTransform; mode: CanvasBackgroundMode; touch: boolean }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    if (mode === "blank") return null;

    const gridSize = canvasGridScreenSpacing(viewport.k, touch);
    const x = viewport.x % gridSize;
    const y = viewport.y % gridSize;
    const dotSize = viewport.k < 0.12 ? 0.8 : 1.15;
    const backgroundImage =
        mode === "dots" ? `radial-gradient(circle, ${theme.canvas.dot} ${dotSize}px, transparent ${dotSize + 0.2}px)` : `linear-gradient(${theme.canvas.line} 1px, transparent 1px), linear-gradient(90deg, ${theme.canvas.line} 1px, transparent 1px)`;

    return (
        <div
            data-canvas-grid
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
                backgroundImage,
                backgroundSize: `${gridSize}px ${gridSize}px`,
                backgroundPosition: `${x}px ${y}px`,
            }}
        />
    );
}
