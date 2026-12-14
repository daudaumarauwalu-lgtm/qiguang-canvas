import { encodeAnnotation } from "./image-annotation-encoding";
export type AnnotationPoint = { x: number; y: number };
export type AnnotationExport = { document: AnnotationDocument; coordinates: { width: number; height: number }; revision: string };
export type AnnotationTool = "brush" | "rect" | "arrow" | "text" | "number" | "eraser";
export type AnnotationMark = {
    tool: Exclude<AnnotationTool, "text">;
    points: AnnotationPoint[];
    color: string;
    size: number;
    number?: number;
};
export type AnnotationText = { id: string; x: number; y: number; value: string; color: string; size: number };
export type AnnotationDocument = { marks: AnnotationMark[]; texts: AnnotationText[]; nextNumber: number };
export const emptyAnnotation = (): AnnotationDocument => ({ marks: [], texts: [], nextNumber: 1 });
type AnnotationContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Completed documents share immutable marks; history never copies image pixels. */
export function createAnnotationHistory<T extends AnnotationDocument = AnnotationDocument>(initial = emptyAnnotation() as T) {
    let document = initial;
    const past: T[] = [], future: T[] = [];
    let revision = 0;
    let activeGroup: string | undefined;
    return {
        read: () => document,
        get revision() { return revision; },
        get canUndo() { return past.length > 0; },
        get canRedo() { return future.length > 0; },
        endGroup() { activeGroup = undefined; },
        commit(next: T, group?: string) {
            if (next === document) return;
            if (!group || activeGroup !== group) past.push(document);
            activeGroup = group; future.length = 0; document = next; revision++;
        },
        step(direction: "undo" | "redo") {
            activeGroup = undefined;
            const source = direction === "undo" ? past : future;
            const target = direction === "undo" ? future : past;
            const next = source.pop();
            if (next) { target.push(document); document = next; revision++; }
            return document;
        },
    };
}

export function annotationPoint(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }, image: { width: number; height: number }): AnnotationPoint {
    return { x: Math.max(0, Math.min(image.width, (clientX - rect.left) * image.width / Math.max(1, rect.width))), y: Math.max(0, Math.min(image.height, (clientY - rect.top) * image.height / Math.max(1, rect.height))) };
}

export function numberTextColor(color: string) {
    const parts = color.replace("#", "").match(/.{2}/g)?.map(value => parseInt(value, 16)) || [0, 0, 0];
    return parts[0] * .299 + parts[1] * .587 + parts[2] * .114 > 160 ? "#171717" : "#ffffff";
}

/** Also used incrementally while drawing: each pointer sample adds only its new segment. */
export function drawAnnotationSegment(ctx: AnnotationContext, mark: AnnotationMark, from: AnnotationPoint, to: AnnotationPoint) {
    ctx.save();
    ctx.globalCompositeOperation = mark.tool === "eraser" ? "destination-out" : "source-over";
    ctx.strokeStyle = mark.color; ctx.fillStyle = mark.color; ctx.lineWidth = mark.size; ctx.lineCap = "round"; ctx.lineJoin = "round";
    if (from.x === to.x && from.y === to.y) {
        ctx.beginPath(); ctx.arc(to.x, to.y, mark.size / 2, 0, Math.PI * 2); ctx.fill();
    } else {
        ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(to.x, to.y); ctx.stroke();
    }
    ctx.restore();
}

export function drawAnnotationMark(ctx: AnnotationContext, mark: AnnotationMark) {
    const first = mark.points[0], last = mark.points.at(-1);
    if (!first || !last) return;
    if (mark.tool === "brush" || mark.tool === "eraser") {
        mark.points.forEach((point, index) => drawAnnotationSegment(ctx, mark, mark.points[Math.max(0, index - 1)], point));
        return;
    }
    ctx.save(); ctx.strokeStyle = mark.color; ctx.fillStyle = mark.color; ctx.lineWidth = mark.size; ctx.lineJoin = "round"; ctx.lineCap = "round";
    if (mark.tool === "rect") ctx.strokeRect(first.x, first.y, last.x - first.x, last.y - first.y);
    if (mark.tool === "arrow") {
        const angle = Math.atan2(last.y - first.y, last.x - first.x);
        const head = Math.min(Math.hypot(last.x - first.x, last.y - first.y) / 2, mark.size * 4);
        ctx.beginPath(); ctx.moveTo(first.x, first.y); ctx.lineTo(last.x, last.y);
        ctx.moveTo(last.x - head * Math.cos(angle - Math.PI / 6), last.y - head * Math.sin(angle - Math.PI / 6)); ctx.lineTo(last.x, last.y);
        ctx.lineTo(last.x - head * Math.cos(angle + Math.PI / 6), last.y - head * Math.sin(angle + Math.PI / 6)); ctx.stroke();
    }
    if (mark.tool === "number") {
        ctx.beginPath(); ctx.arc(first.x, first.y, mark.size / 2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = numberTextColor(mark.color); ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.font = `600 ${mark.size * .5}px sans-serif`; ctx.fillText(String(mark.number), first.x, first.y, mark.size * .85);
    }
    ctx.restore();
}

export function renderAnnotationMarks(ctx: AnnotationContext, marks: AnnotationMark[], width: number, height: number) {
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height); ctx.restore();
    ctx.save(); ctx.scale(ctx.canvas.width / width, ctx.canvas.height / height);
    marks.forEach(mark => drawAnnotationMark(ctx, mark)); ctx.restore();
}

export function composeAnnotation(ctx: AnnotationContext, paint: AnnotationContext, image: CanvasImageSource, document: AnnotationDocument, coordinates: { width: number; height: number }) {
    // Both export paths use exactly the same drawing and eraser semantics.
    renderAnnotationMarks(paint, document.marks, coordinates.width, coordinates.height);
    ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height); ctx.drawImage(paint.canvas, 0, 0);
    ctx.scale(ctx.canvas.width / coordinates.width, ctx.canvas.height / coordinates.height);
    ctx.textBaseline = 'top';
    for (const text of document.texts) {
        ctx.fillStyle = text.color; ctx.font = `${text.size}px sans-serif`;
        text.value.split('\n').forEach((line, index) => ctx.fillText(line, text.x, text.y + index * text.size * 1.25));
    }
}

export async function exportAnnotation(image: HTMLImageElement, document: AnnotationDocument, signal: AbortSignal, coordinates = { width: image.naturalWidth, height: image.naturalHeight }, source?: Blob): Promise<Blob> {
    signal.throwIfAborted();
    const width = image.naturalWidth, height = image.naturalHeight;
    if (!width || !height) throw new Error("原图片尚未加载完成，请稍后再试");
    const canvas = window.document.createElement("canvas"), overlay = window.document.createElement("canvas");
    canvas.width = overlay.width = width; canvas.height = overlay.height = height;
    try {
        const ctx = canvas.getContext("2d"), paint = overlay.getContext("2d");
        if (!ctx || !paint) throw new Error("图片处理暂不可用，请重试");
        composeAnnotation(ctx, paint, image, document, coordinates);
        signal.throwIfAborted();
        const blob = await encodeAnnotation(source, (type, quality) => new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("图片导出失败，请重试")), type, quality)), () => signal.throwIfAborted());
        signal.throwIfAborted();
        return blob;
    } finally { canvas.width = canvas.height = overlay.width = overlay.height = 0; }
}
