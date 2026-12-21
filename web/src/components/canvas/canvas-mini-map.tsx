import { APP_LAYERS } from "@/lib/app-layers";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { useThemeStore } from "@/stores/use-theme-store";
import { type CanvasNodeData, type ViewportTransform } from "@/types/canvas";
import { useCanvasLayout } from "./canvas-layout-context";
import { resolveCanvasTouchChromeMetrics, canvasDesktopNavigationBottom } from "./canvas-touch-chrome";

export const Minimap = memo(function Minimap({
    nodes,
    viewport,
    viewportSize,
    onViewportChange,
}: {
    nodes: CanvasNodeData[];
    viewport: ViewportTransform;
    viewportSize: { width: number; height: number };
    onViewportChange: (viewport: ViewportTransform) => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const registryVersion = useNodeRegistryVersion((state) => state.version);
    const { touch } = useCanvasLayout();
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [isDragging, setIsDragging] = useState(false);
    const metrics = resolveCanvasTouchChromeMetrics(touch, viewportSize.width, viewportSize.height);
    const width = metrics.minimapWidth;
    const height = metrics.minimapHeight;

    const { worldBounds, scale, offset } = useMemo(() => {
        if (!nodes.length) {
            return { worldBounds: { x: -500, y: -500, w: 1000, h: 1000 }, scale: 0.16, offset: { x: 40, y: 0 } };
        }

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;

        for (const node of nodes) {
            minX = Math.min(minX, node.position.x);
            minY = Math.min(minY, node.position.y);
            maxX = Math.max(maxX, node.position.x + node.width);
            maxY = Math.max(maxY, node.position.y + node.height);
        }

        minX -= 500;
        minY -= 500;
        maxX += 500;
        maxY += 500;

        const boundsWidth = maxX - minX;
        const boundsHeight = maxY - minY;
        const nextScale = Math.min(width / boundsWidth, height / boundsHeight);
        const mapContentW = boundsWidth * nextScale;
        const mapContentH = boundsHeight * nextScale;

        return {
            worldBounds: { x: minX, y: minY, w: boundsWidth, h: boundsHeight },
            scale: nextScale,
            offset: { x: (width - mapContentW) / 2, y: (height - mapContentH) / 2 },
        };
    }, [height, nodes, width]);

    const toMinimap = useCallback(
        (worldX: number, worldY: number) => ({
            x: (worldX - worldBounds.x) * scale + offset.x,
            y: (worldY - worldBounds.y) * scale + offset.y,
        }),
        [offset.x, offset.y, scale, worldBounds.x, worldBounds.y],
    );

    const toWorld = useCallback(
        (minimapX: number, minimapY: number) => ({
            x: (minimapX - offset.x) / scale + worldBounds.x,
            y: (minimapY - offset.y) / scale + worldBounds.y,
        }),
        [offset.x, offset.y, scale, worldBounds.x, worldBounds.y],
    );

    useLayoutEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
        const pixelWidth = Math.max(1, Math.round(width * dpr));
        const pixelHeight = Math.max(1, Math.round(height * dpr));
        if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
        if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.globalAlpha = 0.8;

        for (const node of nodes) {
            const x = (node.position.x - worldBounds.x) * scale + offset.x;
            const y = (node.position.y - worldBounds.y) * scale + offset.y;
            const w = Math.max(node.width * scale, 2);
            const h = Math.max(node.height * scale, 2);
            ctx.fillStyle = getNodeDefinition(node.type)?.minimapColor || theme.node.muted;
            if (typeof ctx.roundRect === "function") {
                ctx.beginPath();
                ctx.roundRect(x, y, w, h, 1);
                ctx.fill();
            } else {
                ctx.fillRect(x, y, w, h);
            }
        }
    }, [height, nodes, offset.x, offset.y, registryVersion, scale, theme.node.muted, width, worldBounds.x, worldBounds.y]);

    const viewportRect = useMemo(() => {
        const vx = -viewport.x / viewport.k;
        const vy = -viewport.y / viewport.k;
        const vw = viewportSize.width / viewport.k;
        const vh = viewportSize.height / viewport.k;
        const p1 = toMinimap(vx, vy);
        const p2 = toMinimap(vx + vw, vy + vh);

        return {
            x: p1.x,
            y: p1.y,
            w: Math.max(p2.x - p1.x, 4),
            h: Math.max(p2.y - p1.y, 4),
        };
    }, [toMinimap, viewport.k, viewport.x, viewport.y, viewportSize.height, viewportSize.width]);

    const updateViewportFromEvent = (event: ReactPointerEvent) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;

        const world = toWorld(event.clientX - rect.left, event.clientY - rect.top);
        onViewportChange({
            x: viewportSize.width / 2 - world.x * viewport.k,
            y: viewportSize.height / 2 - world.y * viewport.k,
            k: viewport.k,
        });
    };

    return (
        <div
            data-canvas-mini-map
            className={`absolute overflow-hidden rounded-lg border backdrop-blur-sm ${touch ? "bottom-[calc(72px+env(safe-area-inset-bottom))] left-[calc(8px+env(safe-area-inset-left))] shadow-lg " : "left-6 shadow-2xl"}`}
            style={{ zIndex: APP_LAYERS.chrome, bottom: touch ? undefined : canvasDesktopNavigationBottom(viewportSize.width) + 72, width, height, background: theme.toolbar.panel, borderColor: theme.toolbar.border }}
        >
            <div
                ref={containerRef}
                className="relative h-full w-full cursor-crosshair"
                onPointerDown={(event) => {
                    event.preventDefault();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setIsDragging(true);
                    updateViewportFromEvent(event);
                }}
                onPointerMove={(event) => {
                    if (isDragging) updateViewportFromEvent(event);
                }}
                onPointerUp={() => setIsDragging(false)}
                onPointerCancel={() => setIsDragging(false)}
                onPointerLeave={() => setIsDragging(false)}
            >
                <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
                <div className="pointer-events-none absolute border" style={{ left: viewportRect.x, top: viewportRect.y, width: viewportRect.w, height: viewportRect.h, borderColor: theme.node.activeStroke, background: `${theme.node.activeStroke}18` }} />
            </div>
        </div>
    );
});
