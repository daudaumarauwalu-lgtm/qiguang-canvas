import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasNodeData } from "@/types/canvas";

export function CanvasReferenceTextPreview({ node, content, emptyText, theme }: { node: CanvasNodeData; content?: string; emptyText: string; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const fontSize = node.metadata?.fontSize || 14;
    return (
        <div
            data-canvas-reference-text-preview
            className="canvas-text-content thin-scrollbar max-h-72 w-[min(24rem,calc(100vw-32px))] overflow-y-auto overscroll-contain whitespace-pre-wrap break-words rounded-lg border p-4 shadow-xl"
            style={{ background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text, fontSize: `calc(${fontSize}px * var(--canvas-body-font-scale, 1.2857142857))`, lineHeight: 1.65 }}
            onWheel={(event) => event.stopPropagation()}
        >
            {content || emptyText}
        </div>
    );
}
