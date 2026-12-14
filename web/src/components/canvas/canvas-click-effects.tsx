import { APP_LAYERS } from "@/lib/app-layers";
import { useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

const PARTICLES_PER_CLICK = 10;
const MAX_DURATION_MS = 520;

type CanvasParticle = {
    angle: number;
    color: string;
    distance: number;
    duration: number;
    size: number;
    sparkle: boolean;
    startedAt: number;
    x: number;
    y: number;
};

export type CanvasClickEffectsProps = {
    /** 覆盖整张画布页面的容器，用它的可见区域过滤页面与 portal 中的点击。 */
    workspaceRef: RefObject<HTMLElement | null>;
};

export function CanvasClickEffects({ workspaceRef }: CanvasClickEffectsProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const particlesRef = useRef<CanvasParticle[]>([]);
    const animationFrameRef = useRef<number | null>(null);
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const colorsRef = useRef<string[]>([]);

    colorsRef.current = [theme.toolbar.accent, theme.node.activeStroke, theme.node.text, theme.node.muted];

    useEffect(() => {
        const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

        const clearParticles = () => {
            particlesRef.current = [];
            if (animationFrameRef.current !== null) {
                cancelAnimationFrame(animationFrameRef.current);
                animationFrameRef.current = null;
            }
            clearCanvas(canvasRef.current);
        };

        const drawFrame = (timestamp: number) => {
            animationFrameRef.current = null;
            const canvas = canvasRef.current;
            const context = canvas?.getContext("2d");
            if (!canvas || !context) {
                particlesRef.current = [];
                return;
            }

            const particles = particlesRef.current.filter((particle) => timestamp - particle.startedAt < particle.duration);
            particlesRef.current = particles;
            drawParticles(context, particles, timestamp);

            if (particles.length > 0) {
                animationFrameRef.current = requestAnimationFrame(drawFrame);
            }
        };

        const handlePointerDown = (event: PointerEvent) => {
            if (motionQuery.matches || !workspaceRef.current) return;

            const workspaceRect = workspaceRef.current.getBoundingClientRect();
            if (!isInsideRect(event.clientX, event.clientY, workspaceRect)) return;

            fitCanvas(canvasRef.current);
            const rect = canvasRef.current!.getBoundingClientRect();
            particlesRef.current.push(...createParticles(event.clientX - rect.left, event.clientY - rect.top, colorsRef.current, performance.now()));

            if (animationFrameRef.current === null) {
                drawFrame(performance.now());
            }
        };

        const handleMotionChange = () => {
            if (motionQuery.matches) clearParticles();
        };

        const handleVisibilityChange = () => {
            if (document.visibilityState === "hidden") clearParticles();
        };

        const handleResize = () => {
            clearParticles();
            fitCanvas(canvasRef.current);
        };

        fitCanvas(canvasRef.current);
        document.addEventListener("pointerdown", handlePointerDown, true);
        document.addEventListener("visibilitychange", handleVisibilityChange);
        window.addEventListener("resize", handleResize);
        const resizeObserver = new ResizeObserver(handleResize);
        if (canvasRef.current) resizeObserver.observe(canvasRef.current);
        motionQuery.addEventListener("change", handleMotionChange);

        return () => {
            document.removeEventListener("pointerdown", handlePointerDown, true);
            document.removeEventListener("visibilitychange", handleVisibilityChange);
            window.removeEventListener("resize", handleResize);
            resizeObserver.disconnect();
            motionQuery.removeEventListener("change", handleMotionChange);
            clearParticles();
        };
    }, [workspaceRef]);

    if (typeof document === "undefined") return null;

    return createPortal(
        <canvas
            ref={canvasRef}
            aria-hidden="true"
            data-canvas-click-effects
            style={{
                height: "100vh",
                inset: 0,
                pointerEvents: "none",
                position: "fixed",
                width: "100vw",
                zIndex: APP_LAYERS.effects,
            }}
        />,
        document.body,
    );
}

function createParticles(x: number, y: number, colors: string[], startedAt: number): CanvasParticle[] {
    return Array.from({ length: PARTICLES_PER_CLICK }, (_, index) => ({
        angle: Math.random() * Math.PI * 2,
        color: colors[index % colors.length]!,
        distance: 10 + Math.random() * 18,
        duration: 420 + Math.random() * (MAX_DURATION_MS - 420),
        size: 0.8 + Math.random() * 1.35,
        sparkle: index % 4 === 0,
        startedAt,
        x,
        y,
    }));
}

function drawParticles(context: CanvasRenderingContext2D, particles: CanvasParticle[], timestamp: number) {
    const ratio = window.devicePixelRatio || 1;
    context.clearRect(0, 0, context.canvas.width / ratio, context.canvas.height / ratio);

    for (const particle of particles) {
        const progress = Math.min(1, (timestamp - particle.startedAt) / particle.duration);
        const spread = 1 - (1 - progress) * (1 - progress);
        const opacity = (1 - progress) * (1 - progress);
        const x = particle.x + Math.cos(particle.angle) * particle.distance * spread;
        const y = particle.y + Math.sin(particle.angle) * particle.distance * spread;

        context.save();
        context.fillStyle = particle.color;
        context.globalAlpha = opacity;
        context.beginPath();
        context.arc(x, y, particle.size, 0, Math.PI * 2);
        context.fill();

        if (particle.sparkle) {
            const ray = particle.size * 1.8;
            context.globalAlpha = opacity * 0.55;
            context.strokeStyle = particle.color;
            context.lineWidth = 0.65;
            context.beginPath();
            context.moveTo(x - ray, y);
            context.lineTo(x + ray, y);
            context.moveTo(x, y - ray);
            context.lineTo(x, y + ray);
            context.stroke();
        }
        context.restore();
    }
}

function fitCanvas(canvas: HTMLCanvasElement | null) {
    if (!canvas) return;

    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width * ratio));
    const height = Math.max(1, Math.round(rect.height * ratio));
    if (canvas.width === width && canvas.height === height) return;

    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")?.setTransform(ratio, 0, 0, ratio, 0, 0);
}

function clearCanvas(canvas: HTMLCanvasElement | null) {
    const ratio = window.devicePixelRatio || 1;
    if (canvas) canvas.getContext("2d")?.clearRect(0, 0, canvas.width / ratio, canvas.height / ratio);
}

function isInsideRect(x: number, y: number, rect: DOMRect) {
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}
