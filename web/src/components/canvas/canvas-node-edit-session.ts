export type CanvasNodeEditField = "title" | "content";

export type CanvasNodeEditSelection = {
    start: number;
    end: number;
    direction: "forward" | "backward" | "none";
};

export type CanvasNodeEditSnapshot = {
    inputStamp?: import("@/lib/canvas/canvas-edit-order").CanvasEditStamp;
    nodeId: string;
    field: CanvasNodeEditField;
    draft: string;
    selection: CanvasNodeEditSelection | null;
    composing: boolean;
};

export type CanvasNodeEditSession = {
    current: CanvasNodeEditSnapshot | null;
};

export function createCanvasNodeEditSession(): CanvasNodeEditSession {
    return { current: null };
}

export function captureCanvasNodeEdit(session: CanvasNodeEditSession, snapshot: CanvasNodeEditSnapshot) {
    session.current = snapshot;
}

export function readCanvasNodeEdit(session: CanvasNodeEditSession, nodeId: string, field: CanvasNodeEditField) {
    const current = session.current;
    return current?.nodeId === nodeId && current.field === field ? current : null;
}

export function clearCanvasNodeEdit(session: CanvasNodeEditSession, nodeId: string, field: CanvasNodeEditField) {
    if (readCanvasNodeEdit(session, nodeId, field)) session.current = null;
}

export function clearCanvasNodeEditSession(session: CanvasNodeEditSession) {
    session.current = null;
}

export function readCanvasNodeSelection(control: HTMLInputElement | HTMLTextAreaElement): CanvasNodeEditSelection {
    return {
        start: control.selectionStart ?? control.value.length,
        end: control.selectionEnd ?? control.value.length,
        direction: control.selectionDirection || "none",
    };
}

export function shouldCommitCanvasNodeTitle(event: { key: string; isComposing?: boolean; nativeEvent?: { isComposing?: boolean } }) {
    return event.key === "Enter" && !event.isComposing && !event.nativeEvent?.isComposing;
}

type ResizeEventTarget = {
    addEventListener(type: "mousemove" | "mouseup" | "pointermove" | "pointerup" | "pointercancel" | "blur", listener: EventListener): void;
    removeEventListener(type: "mousemove" | "mouseup" | "pointermove" | "pointerup" | "pointercancel" | "blur", listener: EventListener): void;
};

export type CanvasNodeResizeEndReason = "complete" | "cancel" | "blur";

export type CanvasNodeResizeSession = {
    current: { nodeId: string; pointerId?: number; stop: (reason?: CanvasNodeResizeEndReason) => void } | null;
};

export function createCanvasNodeResizeSession(): CanvasNodeResizeSession {
    return { current: null };
}

export function beginCanvasNodeResizeSession(
    session: CanvasNodeResizeSession,
    options: {
        nodeId: string;
        target: ResizeEventTarget;
        pointerId?: number;
        onMove: (event: MouseEvent | PointerEvent) => void;
        onEnd: (reason: CanvasNodeResizeEndReason) => void;
    },
) {
    stopCanvasNodeResizeSession(session);
    let stopped = false;
    let rafId: number | null = null;
    let pendingEvent: MouseEvent | PointerEvent | null = null;
    const flushMove = () => {
        rafId = null;
        const ev = pendingEvent;
        pendingEvent = null;
        if (!stopped && ev) options.onMove(ev);
    };
    const handleMove: EventListener = (event) => {
        if (options.pointerId !== undefined && (event as PointerEvent).pointerId !== options.pointerId) return;
        pendingEvent = event as MouseEvent | PointerEvent;
        if (typeof requestAnimationFrame !== "function") {
            flushMove();
            return;
        }
        if (rafId === null) {
            rafId = requestAnimationFrame(flushMove);
        }
    };
    const stop = (reason: CanvasNodeResizeEndReason = "complete") => {
        if (stopped) return;
        if (rafId !== null && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        if (reason === "complete" && pendingEvent) {
            const finalEv = pendingEvent;
            pendingEvent = null;
            options.onMove(finalEv);
        } else {
            pendingEvent = null;
        }
        stopped = true;
        options.target.removeEventListener("mousemove", handleMove);
        options.target.removeEventListener("mouseup", handleStop);
        options.target.removeEventListener("pointermove", handleMove);
        options.target.removeEventListener("pointerup", handleStop);
        options.target.removeEventListener("pointercancel", handleCancel);
        options.target.removeEventListener("blur", handleBlur);
        if (session.current?.stop === stop) session.current = null;
        options.onEnd(reason);
    };
    const handleStop: EventListener = (event) => {
        if (options.pointerId !== undefined && (event as PointerEvent).pointerId !== options.pointerId) return;
        stop();
    };
    const handleCancel: EventListener = (event) => {
        if (options.pointerId !== undefined && (event as PointerEvent).pointerId !== options.pointerId) return;
        stop("cancel");
    };
    const handleBlur: EventListener = () => stop("blur");
    session.current = { nodeId: options.nodeId, pointerId: options.pointerId, stop };
    if (options.pointerId === undefined) {
        options.target.addEventListener("mousemove", handleMove);
        options.target.addEventListener("mouseup", handleStop);
    } else {
        options.target.addEventListener("pointermove", handleMove);
        options.target.addEventListener("pointerup", handleStop);
        options.target.addEventListener("pointercancel", handleCancel);
    }
    options.target.addEventListener("blur", handleBlur);
    return stop;
}

export function stopCanvasNodeResizeSession(session: CanvasNodeResizeSession, reason: CanvasNodeResizeEndReason = "complete") {
    session.current?.stop(reason);
}
/** Textarea selections use UTF-16 offsets, as do native input controls. */
export function rebaseCanvasNodeTextSelection(before: string, after: string, selection: CanvasNodeEditSelection): CanvasNodeEditSelection {
    let prefix = 0, suffix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
    while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
    const oldEnd = before.length - suffix, newEnd = after.length - suffix;
    const map = (offset: number) => offset < prefix ? offset : offset >= oldEnd ? offset + newEnd - oldEnd : newEnd;
    return { ...selection, start: map(selection.start), end: map(selection.end) };
}
