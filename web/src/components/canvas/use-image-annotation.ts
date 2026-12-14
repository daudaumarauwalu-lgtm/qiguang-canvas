import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { annotationPoint, createAnnotationHistory, drawAnnotationMark, drawAnnotationSegment, emptyAnnotation, renderAnnotationMarks, type AnnotationDocument, type AnnotationMark, type AnnotationText, type AnnotationTool } from "@/lib/canvas/image-annotation";

type ImageSize = { width: number; height: number };
export function useImageAnnotation<T extends AnnotationDocument = AnnotationDocument>(image: ImageSize | null, display: ImageSize, disabled: boolean, initial?: T) {
    const [history] = useState(() => createAnnotationHistory<T>(initial));
    const [document, setDocument] = useState(history.read);
    const [tool, setTool] = useState<AnnotationTool>("brush");
    const [color, setColor] = useState("#ef4444");
    const [size, setSize] = useState(12);
    const [textSize, setTextSize] = useState(36);
    const [numberSize, setNumberSize] = useState(64);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [draftText, setDraftTextState] = useState<AnnotationText | null>(null);
    const draftRef = useRef<AnnotationText | null>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null), shapeRef = useRef<HTMLCanvasElement>(null), cursorRef = useRef<HTMLDivElement>(null);
    const action = useRef<{ pointerId: number; mark: AnnotationMark; drawn: number } | null>(null);
    const textDrag = useRef<{ pointerId: number; item: AnnotationText; startX: number; startY: number; scale: number; moved: boolean } | null>(null);
    const frame = useRef<number | null>(null);
    const updateDraft = useCallback((item: AnnotationText | null) => { draftRef.current = item; setDraftTextState(item); }, []);
    const commit = useCallback((next: T, group?: string) => { history.commit(next, group); setDocument(history.read()); }, [history]);
    const writeText = useCallback((item: AnnotationText) => {
        const current = history.read();
        const value = item.value.trimEnd();
        const existing = current.texts.find(text => text.id === item.id);
        const next = { ...item, value };
        if (!existing && !value.trim()) return;
        if (existing && JSON.stringify(existing) === JSON.stringify(next)) return;
        commit({ ...current, texts: value.trim() ? existing ? current.texts.map(text => text.id === item.id ? next : text) : [...current.texts, next] : current.texts.filter(text => text.id !== item.id) });
    }, [commit, history]);
    const finishText = useCallback(() => {
        if (draftRef.current) writeText(draftRef.current);
        updateDraft(null);
        return history.read();
    }, [history, updateDraft, writeText]);

    useEffect(() => {
        if (!image) return;
        const unit = Math.min(image.width, image.height);
        setSize(Math.max(2, Math.round(unit / 100))); setTextSize(Math.max(12, Math.round(unit / 22))); setNumberSize(Math.max(24, Math.round(unit / 14)));
    }, [image]);

    const repaint = useCallback(() => {
        if (!image) return;
        const canvas = canvasRef.current, shape = shapeRef.current;
        if (!canvas || !shape) return;
        const dpr = window.devicePixelRatio || 1;
        const width = Math.max(1, Math.min(image.width, Math.round(display.width * dpr)));
        const height = Math.max(1, Math.min(image.height, Math.round(display.height * dpr)));
        for (const item of [canvas, shape]) { if (item.width !== width) item.width = width; if (item.height !== height) item.height = height; }
        const ctx = canvas.getContext("2d");
        if (ctx) renderAnnotationMarks(ctx, history.read().marks, image.width, image.height);
        shape.getContext("2d")?.clearRect(0, 0, width, height);
    }, [display.width, display.height, history, image]);
    useLayoutEffect(repaint, [document, repaint]);

    const flush = useCallback(() => {
        frame.current = null;
        const pending = action.current, canvas = canvasRef.current, shape = shapeRef.current;
        if (!pending || !canvas || !shape || !image) return;
        const { mark } = pending;
        const line = mark.tool === "brush" || mark.tool === "eraser";
        const ctx = (line ? canvas : shape).getContext("2d");
        if (!ctx) return;
        if (!line) ctx.clearRect(0, 0, shape.width, shape.height);
        ctx.save(); ctx.scale(canvas.width / image.width, canvas.height / image.height);
        if (line) {
            for (let index = pending.drawn; index < mark.points.length; index++) drawAnnotationSegment(ctx, mark, mark.points[Math.max(0, index - 1)], mark.points[index]);
            pending.drawn = mark.points.length;
        } else drawAnnotationMark(ctx, mark);
        ctx.restore();
    }, [image]);
    const schedule = () => { if (frame.current === null) frame.current = requestAnimationFrame(flush); };
    const cancelFrame = useCallback(() => { if (frame.current !== null) cancelAnimationFrame(frame.current); frame.current = null; }, []);
    useEffect(() => cancelFrame, [cancelFrame]);
    const cancelGesture = useCallback(() => {
        cancelFrame(); action.current = null;
        if (textDrag.current) { textDrag.current = null; updateDraft(null); }
        repaint();
    }, [cancelFrame, repaint, updateDraft]);
    useEffect(() => { if (disabled) cancelGesture(); }, [cancelGesture, disabled]);
    // A geometry change or window blur ends the transient gesture without moving its coordinates.
    useLayoutEffect(() => { cancelGesture(); }, [display.width, display.height, cancelGesture]);
    useEffect(() => { window.addEventListener("blur", cancelGesture); return () => window.removeEventListener("blur", cancelGesture); }, [cancelGesture]);

    const point = (event: ReactPointerEvent<HTMLElement>) => annotationPoint(event.clientX, event.clientY, canvasRef.current!.getBoundingClientRect(), image!);
    const previewCursor = (event: ReactPointerEvent<HTMLElement>) => {
        const cursor = cursorRef.current, canvas = canvasRef.current;
        if (!cursor || !canvas || !image) return;
        const rect = canvas.getBoundingClientRect(), diameter = (tool === "number" ? numberSize : size) * rect.width / image.width;
        cursor.style.display = tool === "brush" || tool === "eraser" || tool === "number" ? "flex" : "none";
        cursor.style.left = `${event.clientX - rect.left}px`; cursor.style.top = `${event.clientY - rect.top}px`;
        cursor.style.width = `${diameter}px`; cursor.style.height = `${diameter}px`; cursor.style.fontSize = `${diameter * .5}px`;
    };
    const hideCursor = () => { if (cursorRef.current) cursorRef.current.style.display = "none"; };
    const start = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (disabled || !image || event.button !== 0 || action.current) return;
        event.preventDefault(); event.stopPropagation(); finishText(); setSelectedId(null);
        const at = point(event);
        if (tool === "text") {
            const item = { id: crypto.randomUUID(), ...at, value: "", color, size: textSize };
            updateDraft(item); setSelectedId(item.id); return;
        }
        const mark: AnnotationMark = { tool, color, size: tool === "number" ? numberSize : size, points: [at], ...(tool === "number" ? { number: history.read().nextNumber } : {}) };
        if (tool === "number") { commit({ ...history.read(), marks: [...history.read().marks, mark], nextNumber: history.read().nextNumber + 1 }); return; }
        event.currentTarget.setPointerCapture(event.pointerId);
        action.current = { pointerId: event.pointerId, mark, drawn: 0 }; schedule();
    };
    const move = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (disabled || !image) return;
        previewCursor(event);
        const pending = action.current;
        if (!pending || pending.pointerId !== event.pointerId) return;
        const at = point(event), last = pending.mark.points.at(-1)!;
        if (Math.hypot(at.x - last.x, at.y - last.y) < .25) return;
        if (pending.mark.tool === "rect" || pending.mark.tool === "arrow") pending.mark.points = [pending.mark.points[0], at];
        else pending.mark.points.push(at);
        schedule();
    };
    const stop = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (action.current?.pointerId !== event.pointerId) return;
        move(event); cancelFrame(); flush();
        const mark = action.current!.mark; action.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        commit({ ...history.read(), marks: [...history.read().marks, mark] });
    };
    const step = (direction: "undo" | "redo") => { cancelGesture(); finishText(); history.step(direction); setDocument(history.read()); setSelectedId(null); };
    const selectTool = (next: AnnotationTool) => { cancelGesture(); finishText(); setSelectedId(null); setTool(next); hideCursor(); };
    const selectText = (text: AnnotationText) => { finishText(); setSelectedId(text.id); setColor(text.color); setTextSize(text.size); };
    const editText = (text: AnnotationText) => { selectText(text); updateDraft({ ...text }); };
    const deleteText = () => {
        const id = selectedId; updateDraft(null); setSelectedId(null);
        if (history.read().texts.some(item => item.id === id)) commit({ ...history.read(), texts: history.read().texts.filter(item => item.id !== id) });
    };
    const changeTextStyle = (patch: Partial<Pick<AnnotationText, "color" | "size">>) => {
        if (draftRef.current) updateDraft({ ...draftRef.current, ...patch });
        else { const text = history.read().texts.find(item => item.id === selectedId); if (text) writeText({ ...text, ...patch }); }
    };
    const startTextDrag = (event: ReactPointerEvent<HTMLElement>, text: AnnotationText) => {
        if (disabled || event.button !== 0 || !image) return;
        event.preventDefault(); event.stopPropagation(); selectText(text);
        event.currentTarget.setPointerCapture(event.pointerId);
        textDrag.current = { pointerId: event.pointerId, item: text, startX: event.clientX, startY: event.clientY, scale: canvasRef.current!.getBoundingClientRect().width / image.width, moved: false };
    };
    const moveTextDrag = (event: ReactPointerEvent<HTMLElement>) => {
        const drag = textDrag.current; if (!drag || drag.pointerId !== event.pointerId || !image) return;
        const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) < 3) return;
        drag.moved = true;
        updateDraft({ ...drag.item, x: Math.max(0, Math.min(image.width - 1, drag.item.x + dx / drag.scale)), y: Math.max(0, Math.min(image.height - 1, drag.item.y + dy / drag.scale)) });
    };
    const stopTextDrag = (event: ReactPointerEvent<HTMLElement>) => {
        if (textDrag.current?.pointerId !== event.pointerId) return;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        if (textDrag.current.moved) finishText();
        textDrag.current = null;
    };
    const prepareSave = () => {
        if (action.current) {
            cancelFrame(); flush();
            const { mark, pointerId } = action.current; action.current = null;
            if (canvasRef.current?.hasPointerCapture(pointerId)) canvasRef.current.releasePointerCapture(pointerId);
            commit({ ...history.read(), marks: [...history.read().marks, mark] });
        }
        textDrag.current = null;
        return finishText();
    };
    return { history, document, commit, tool, color, size, textSize, numberSize, selectedId, draftText, canvasRef, shapeRef, cursorRef,
        setColor, setSize, setTextSize, setNumberSize, selectTool, selectText, editText, deleteText, changeTextStyle, updateDraft, finishText, cancelGesture, prepareSave,
        start, move, stop, hideCursor, step, startTextDrag, moveTextDrag, stopTextDrag,
        isDraggingText: () => Boolean(textDrag.current),
        clear: () => { cancelGesture(); updateDraft(null); setSelectedId(null); commit({ ...history.read(), ...emptyAnnotation() }); },
        hasContent: document.marks.length > 0 || document.texts.length > 0 || Boolean(draftText?.value.trim()),
    };
}
