import { APP_LAYERS } from "@/lib/app-layers";
import React, { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { CanvasPanningContext } from "./canvas-viewport-context";

import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasColorTheme, CanvasTheme } from "@/lib/canvas-theme";
import { resolveCanvasGroupStyle } from "@/lib/canvas/canvas-group-style";
import { isCanvasConnectionSurface } from "@/lib/canvas/canvas-connection-hit-layer";
import { getNodeDefinition, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData, type ConnectionHandle, type Position, type ViewportTransform } from "@/types/canvas";
import {
    advanceConnectionHandleVisual,
    buildConnectionHandleLayout,
    CONNECTION_HANDLE_GEOMETRY,
    isPrimaryConnectionButton,
    resolveConnectionHandleTargets,
    translateConnectionHandleVisualWithAnchor,
    type ConnectionHandleDescriptor,
    type ConnectionHandleVisual,
} from "./canvas-connection-handles-geometry";

const HIDDEN_SCALE = 1;
type PointerSample = Pick<PointerEvent, "clientX" | "clientY" | "pointerType">;

export function getCanvasConnectionHandleColor(node: CanvasNodeData | undefined, colorTheme: CanvasColorTheme, theme: CanvasTheme) {
    return node?.type === CanvasNodeType.Group ? resolveCanvasGroupStyle(node.metadata?.groupColor, colorTheme, theme).handle : theme.node.activeStroke;
}

export type CanvasConnectionHandlesProps = {
    nodes: CanvasNodeData[];
    viewport: ViewportTransform;
    containerRef: React.RefObject<HTMLDivElement | null>;
    connectingHandle?: ConnectionHandle | null;
    referenceSelectionActive?: boolean;
    interactionActive?: boolean;
    selectedNodeIds?: ReadonlySet<string>;
    onConnectStart: (event: React.MouseEvent, nodeId: string, handleType: "source" | "target") => void;
};

function visualTarget(x: number, y: number, visible: boolean): ConnectionHandleVisual {
    return { x, y, opacity: visible ? 1 : 0, scale: visible ? 1 : HIDDEN_SCALE };
}

export const CanvasConnectionHandles = memo(function CanvasConnectionHandles({ nodes, viewport, containerRef, connectingHandle, referenceSelectionActive = false, interactionActive = false, selectedNodeIds, onConnectStart }: CanvasConnectionHandlesProps) {
    const suspended = useContext(CanvasPanningContext) || interactionActive;
    const suspendedRef = useRef(suspended);
    suspendedRef.current = suspended;
    const wasSuspendedRef = useRef(false);
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const registryVersion = useNodeRegistryVersion((state) => state.version);
    const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>();
    const pointerRef = useRef<Position | null>(null);
    const layoutRef = useRef<ReturnType<typeof buildConnectionHandleLayout>>({ handles: [], nodeRects: [] });
    const elementByKeyRef = useRef(new Map<string, HTMLButtonElement>());
    const anchorByKeyRef = useRef(new Map<string, ConnectionHandleDescriptor>());
    const visualByKeyRef = useRef(new Map<string, ConnectionHandleVisual>());
    const targetByKeyRef = useRef(new Map<string, ConnectionHandleVisual>());
    const activeKeysRef = useRef(new Set<string>());
    const reducedMotionRef = useRef(false);
    const frameRef = useRef<number | null>(null);
    const lastFrameTimeRef = useRef(0);
    const touchPointerRef = useRef(false);
    const lastPointerRef = useRef<PointerSample | null>(null);
    const pendingPointerRef = useRef<PointerSample | null>(null);

    const handleNodes = useMemo(() => selectedNodeIds && selectedNodeIds.size > 1 ? nodes.filter((node) => !selectedNodeIds.has(node.id)) : nodes, [nodes, selectedNodeIds]);
    const layout = useMemo(
        () => (suspended ? layoutRef.current : buildConnectionHandleLayout(handleNodes, viewport, (nodeType) => getNodeDefinition(nodeType)?.hasSourceHandle ?? true, viewportSize)),
        [handleNodes, registryVersion, suspended, viewport, viewportSize],
    );
    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    layoutRef.current = layout;

    const paintVisual = useCallback((key: string, visual: ConnectionHandleVisual) => {
        const element = elementByKeyRef.current.get(key);
        if (!element) return;
        element.style.opacity = String(visual.opacity);
        const zoom = Number(element.dataset.canvasConnectionZoom);
        element.style.transform = `translate3d(${visual.x - CONNECTION_HANDLE_GEOMETRY.hitWidth * zoom / 2}px, ${visual.y - CONNECTION_HANDLE_GEOMETRY.hitHeight * zoom / 2}px, 0) scale(${zoom})`;
        element.style.setProperty("--canvas-connection-handle-scale", String(visual.scale));
    }, []);

    const updateTargets = useCallback(
        (pointer: Position | null) => {
            const resolved = resolveConnectionHandleTargets(layoutRef.current, pointer, connectingHandle, referenceSelectionActive, touchPointerRef.current ? [...(selectedNodeIds || [])] : []);
            const liveKeys = new Set(resolved.targets.map((target) => target.key));

            for (const target of resolved.targets) {
                const next = visualTarget(target.x, target.y, target.visible);
                targetByKeyRef.current.set(target.key, next);
                const element = elementByKeyRef.current.get(target.key);
                if (element) element.style.pointerEvents = target.visible ? "auto" : "none";
                const current = visualByKeyRef.current.get(target.key);
                if (reducedMotionRef.current) {
                    visualByKeyRef.current.set(target.key, next);
                    activeKeysRef.current.delete(target.key);
                    paintVisual(target.key, next);
                } else if (!current || current.x !== next.x || current.y !== next.y || current.opacity !== next.opacity || current.scale !== next.scale) {
                    activeKeysRef.current.add(target.key);
                }
            }
            for (const key of targetByKeyRef.current.keys()) {
                if (!liveKeys.has(key)) {
                    targetByKeyRef.current.delete(key);
                    visualByKeyRef.current.delete(key);
                    activeKeysRef.current.delete(key);
                }
            }
        },
        [connectingHandle, paintVisual, referenceSelectionActive, selectedNodeIds],
    );

    const readPointer = useCallback((sample: PointerSample) => {
        const container = containerRef.current;
        if (!container || suspendedRef.current) return;
        touchPointerRef.current = sample.pointerType === "touch";
        const surface = isCanvasConnectionSurface(container.ownerDocument.elementsFromPoint(sample.clientX, sample.clientY), container);
        if (!surface && pointerRef.current === null) return;
        const rect = container.getBoundingClientRect();
        pointerRef.current = surface ? { x: sample.clientX - rect.left, y: sample.clientY - rect.top } : null;
        updateTargets(pointerRef.current);
    }, [containerRef, updateTargets]);
    const readPointerRef = useRef(readPointer);
    readPointerRef.current = readPointer;

    const requestAnimation = useCallback(() => {
        if (suspendedRef.current || frameRef.current !== null || (!pendingPointerRef.current && activeKeysRef.current.size === 0)) return;
        lastFrameTimeRef.current = performance.now();
        const animate = (now: number) => {
            frameRef.current = null;
            if (suspendedRef.current) return;
            const sample = pendingPointerRef.current;
            pendingPointerRef.current = null;
            if (sample) readPointerRef.current(sample);
            const elapsed = Math.min(Math.max(now - lastFrameTimeRef.current, 1), 48);
            lastFrameTimeRef.current = now;
            for (const key of [...activeKeysRef.current]) {
                const target = targetByKeyRef.current.get(key);
                if (!target) { activeKeysRef.current.delete(key); continue; }
                const current = visualByKeyRef.current.get(key) || target;
                const result = advanceConnectionHandleVisual(current, target, elapsed, reducedMotionRef.current);
                visualByKeyRef.current.set(key, result.visual);
                paintVisual(key, result.visual);
                if (result.settled) activeKeysRef.current.delete(key);
            }
            if (activeKeysRef.current.size) frameRef.current = requestAnimationFrame(animate);
        };
        frameRef.current = requestAnimationFrame(animate);
    }, [paintVisual]);

    useLayoutEffect(() => {
        if (suspended) {
            wasSuspendedRef.current = true;
            if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
            frameRef.current = null;
            pendingPointerRef.current = null;
            pointerRef.current = null;
            activeKeysRef.current.clear();
            return;
        }
        const liveKeys = new Set(layout.handles.map((handle) => handle.key));
        for (const handle of layout.handles) {
            const previousAnchor = anchorByKeyRef.current.get(handle.key);
            const currentVisual = visualByKeyRef.current.get(handle.key);
            if (previousAnchor && currentVisual) {
                const translated = translateConnectionHandleVisualWithAnchor(currentVisual, previousAnchor, handle);
                visualByKeyRef.current.set(handle.key, translated);
                paintVisual(handle.key, translated);
            } else if (!currentVisual) {
                const hidden = visualTarget(handle.anchorX, handle.anchorY, false);
                visualByKeyRef.current.set(handle.key, hidden);
                paintVisual(handle.key, hidden);
            }
            anchorByKeyRef.current.set(handle.key, handle);
        }
        for (const key of elementByKeyRef.current.keys()) {
            if (!liveKeys.has(key)) elementByKeyRef.current.delete(key);
        }
        for (const key of anchorByKeyRef.current.keys()) {
            if (!liveKeys.has(key)) anchorByKeyRef.current.delete(key);
        }
        updateTargets(pointerRef.current);
        // The pointer may be stationary when a pan finishes. Recheck its final
        // screen position against the new viewport before showing the handles.
        if (wasSuspendedRef.current && lastPointerRef.current) readPointer(lastPointerRef.current);
        wasSuspendedRef.current = false;
        requestAnimation();
    }, [suspended, layout, paintVisual, readPointer, requestAnimation, updateTargets]);

    useEffect(() => {
        const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
        const syncReducedMotion = () => {
            reducedMotionRef.current = mediaQuery.matches;
            if (mediaQuery.matches && frameRef.current !== null) {
                cancelAnimationFrame(frameRef.current);
                frameRef.current = null;
            }
            updateTargets(pointerRef.current);
            requestAnimation();
        };
        syncReducedMotion();
        mediaQuery.addEventListener("change", syncReducedMotion);
        return () => mediaQuery.removeEventListener("change", syncReducedMotion);
    }, [requestAnimation, updateTargets]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        const updateSize = () => {
            const rect = container.getBoundingClientRect();
            setViewportSize((current) => (current?.width === rect.width && current.height === rect.height ? current : { width: rect.width, height: rect.height }));
        };
        const handlePointerMove = (event: PointerEvent) => {
            lastPointerRef.current = { clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType };
            if (suspendedRef.current) return;
            pendingPointerRef.current = lastPointerRef.current;
            requestAnimation();
        };
        const handlePointerDown = (event: PointerEvent) => {
            if (event.pointerType !== "touch") return;
            lastPointerRef.current = { clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType };
            pendingPointerRef.current = null;
            readPointer(lastPointerRef.current);
            requestAnimation();
        };
        const handlePointerUp = (event: PointerEvent) => {
            if (suspendedRef.current) handlePointerMove(event);
        };
        const handlePointerLeave = () => {
            lastPointerRef.current = null;
            pendingPointerRef.current = null;
            pointerRef.current = null;
            updateTargets(null);
            requestAnimation();
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(container);
        container.ownerDocument.addEventListener("pointermove", handlePointerMove, { passive: true, capture: true });
        container.ownerDocument.addEventListener("pointerdown", handlePointerDown, { passive: true, capture: true });
        container.ownerDocument.addEventListener("pointerup", handlePointerUp, { passive: true, capture: true });
        container.ownerDocument.addEventListener("pointercancel", handlePointerLeave, { passive: true, capture: true });
        container.addEventListener("pointerleave", handlePointerLeave);
        window.addEventListener("blur", handlePointerLeave);
        return () => {
            resizeObserver.disconnect();
            container.ownerDocument.removeEventListener("pointermove", handlePointerMove, true);
            container.ownerDocument.removeEventListener("pointerdown", handlePointerDown, true);
            container.ownerDocument.removeEventListener("pointerup", handlePointerUp, true);
            container.ownerDocument.removeEventListener("pointercancel", handlePointerLeave, true);
            container.removeEventListener("pointerleave", handlePointerLeave);
            window.removeEventListener("blur", handlePointerLeave);
        };
    }, [containerRef, readPointer, requestAnimation, updateTargets]);

    useEffect(
        () => () => {
            if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
        },
        [],
    );

    return (
        <div className="pointer-events-none absolute inset-0 overflow-hidden" style={{ zIndex: APP_LAYERS.connections, visibility: suspended ? "hidden" : undefined }} aria-hidden={referenceSelectionActive || undefined}>
            {layout.handles.map((handle) => (
                <button
                    key={handle.key}
                    data-canvas-connection-handle
                    data-canvas-connection-node-id={handle.nodeId}
                    data-canvas-connection-handle-type={handle.handleType}
                    data-canvas-connection-zoom={handle.zoom}
                    ref={(element) => {
                        if (element) elementByKeyRef.current.set(handle.key, element);
                        else elementByKeyRef.current.delete(handle.key);
                    }}
                    type="button"
                    tabIndex={-1}
                    className="pointer-events-none absolute left-0 top-0 flex cursor-crosshair items-center justify-center border-0 bg-transparent p-0 focus-visible:outline-none"
                    style={{ width: CONNECTION_HANDLE_GEOMETRY.hitWidth, height: CONNECTION_HANDLE_GEOMETRY.hitHeight, transformOrigin: "top left", borderRadius: "50%", opacity: 0, touchAction: "none", "--canvas-connection-handle-scale": HIDDEN_SCALE } as React.CSSProperties}
                    aria-label={handle.handleType === "source" ? `从“${handle.nodeTitle}”创建连线` : `连接到“${handle.nodeTitle}”`}
                    onPointerDown={(event) => {
                        event.stopPropagation();
                        // Touch does not synthesize the mouse events that start the desktop path.
                        if (event.pointerType !== "touch" || !isPrimaryConnectionButton(event.button)) return;
                        event.preventDefault();
                        onConnectStart(event, handle.nodeId, handle.handleType);
                    }}
                    onMouseDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!isPrimaryConnectionButton(event.button)) return;
                        onConnectStart(event, handle.nodeId, handle.handleType);
                    }}
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                    }}
                >
                    <span
                        className="flex items-center justify-center rounded-full border-2 shadow-[0_4px_14px_rgba(0,0,0,.16)]"
                        style={{
                            width: CONNECTION_HANDLE_GEOMETRY.visualDiameter,
                            height: CONNECTION_HANDLE_GEOMETRY.visualDiameter,
                            background: theme.toolbar.panel,
                            borderColor: getCanvasConnectionHandleColor(nodeById.get(handle.nodeId), colorTheme, theme),
                            color: getCanvasConnectionHandleColor(nodeById.get(handle.nodeId), colorTheme, theme),
                            transform: "scale(var(--canvas-connection-handle-scale))",
                        }}
                    >
                        <Plus aria-hidden size={CONNECTION_HANDLE_GEOMETRY.plusSize} strokeWidth={2.4} />
                    </span>
                </button>
            ))}
        </div>
    );
});
