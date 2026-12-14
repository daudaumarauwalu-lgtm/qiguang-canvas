import { normalizeCanvasPromptDocument } from "@/lib/canvas/canvas-prompt-document";
import type { CanvasPromptDocument, CanvasPromptPart } from "@/types/canvas-prompt";
import { promptDomOffset, promptDomRange, readPromptDom } from "./canvas-prompt-dom";
import type { PromptDomPoint } from "./canvas-prompt-dom";

export type CanvasPromptCaret = {
    offset: number;
    affinity: "before" | "after";
};

export function readCanvasPromptCaret(
    editor: HTMLElement,
    promptDocument: CanvasPromptDocument,
    affinity: CanvasPromptCaret["affinity"] = "after",
): CanvasPromptCaret | null {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (range.startContainer !== editor && !editor.contains(range.startContainer)) return null;
    const offset = promptDomOffset(readPromptDom(editor), { node: range.startContainer, offset: range.startOffset }, affinity);
    return { offset: Math.min(offset, promptDocumentUnitCount(promptDocument)), affinity };
}

export function restoreCanvasPromptCaret(editor: HTMLElement, promptDocument: CanvasPromptDocument, caret: CanvasPromptCaret) {
    const snapshot = readPromptDom(editor);
    const offset = Math.max(0, Math.min(caret.offset, promptDocumentUnitCount(promptDocument), snapshot.length));
    const range = promptDomRange(editor, snapshot, offset);
    if (!range) return;
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

export function mapCanvasPromptCaret(
    source: CanvasPromptDocument,
    target: CanvasPromptDocument,
    caret: CanvasPromptCaret,
): CanvasPromptCaret | null {
    const before = promptDocumentUnits(source);
    const after = promptDocumentUnits(target);
    let prefix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
    let suffix = 0;
    while (
        suffix < before.length - prefix
        && suffix < after.length - prefix
        && before[before.length - suffix - 1] === after[after.length - suffix - 1]
    ) suffix += 1;
    const sourceEnd = before.length - suffix;
    const targetEnd = after.length - suffix;
    const offset = Math.max(0, Math.min(caret.offset, before.length));
    if (offset < prefix) return { ...caret, offset };
    if (offset > sourceEnd) return { ...caret, offset: offset + targetEnd - sourceEnd };
    if (offset === sourceEnd && sourceEnd > prefix) return { ...caret, offset: targetEnd };
    if (offset === prefix) return { ...caret, offset: caret.affinity === "after" ? targetEnd : prefix };
    return null;
}

type PromptPointerPoint = {
    point: PromptDomPoint;
    atomic: boolean;
};

type PromptPointerSelection = {
    pointerId: number;
    startX: number;
    startY: number;
    clientX: number;
    clientY: number;
    anchor: PromptPointerPoint;
    moved: boolean;
    ending: boolean;
};

type PromptAtomicSelectionOptions = {
    isComposing?: () => boolean;
    onSelectionChange?: () => void;
};

const promptAtomicSelector = "[data-prompt-reference], [data-prompt-snippet]";

// Mouse selection keeps the browser's normal character behavior. We only replace
// an endpoint while it is inside an atomic prompt part, using the element midpoint
// as the before/after boundary. The DOM Selection remains the single source of truth.
export function bindCanvasPromptAtomicSelection(
    editor: HTMLElement,
    options: PromptAtomicSelectionOptions = {},
) {
    let pointer: PromptPointerSelection | null = null;
    let frame: number | null = null;
    let suppressClick = false;

    const sync = () => syncCanvasPromptAtomicSelection(editor);
    const applyPointerSelection = () => {
        frame = null;
        const current = pointer;
        if (!current || !current.moved || options.isComposing?.()) {
            sync();
            if (current?.ending) pointer = null;
            return;
        }
        normalizeCanvasPromptPointerSelection(editor, current.anchor, current.clientX, current.clientY);
        sync();
        if (current.ending) pointer = null;
    };
    const schedule = () => {
        if (frame === null) frame = requestAnimationFrame(applyPointerSelection);
    };
    const onPointerDown = (event: PointerEvent) => {
        suppressClick = false;
        if (
            event.pointerType !== "mouse"
            || !event.isPrimary
            || event.button !== 0
            || event.shiftKey
            || event.ctrlKey
            || event.metaKey
            || event.altKey
            || options.isComposing?.()
        ) return;
        const anchor = promptPointAtClientPosition(editor, event.clientX, event.clientY);
        if (!anchor) return;
        pointer = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            clientX: event.clientX,
            clientY: event.clientY,
            anchor,
            moved: false,
            ending: false,
        };
    };
    const onPointerMove = (event: PointerEvent) => {
        if (!pointer || event.pointerId !== pointer.pointerId || !(event.buttons & 1)) return;
        pointer.clientX = event.clientX;
        pointer.clientY = event.clientY;
        if (Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) >= 2) pointer.moved = true;
        schedule();
    };
    const onPointerEnd = (event: PointerEvent) => {
        if (!pointer || event.pointerId !== pointer.pointerId) return;
        pointer.clientX = event.clientX;
        pointer.clientY = event.clientY;
        pointer.ending = true;
        suppressClick = pointer.moved && event.composedPath().includes(editor);
        schedule();
    };
    const onPointerCancel = (event: PointerEvent) => {
        if (!pointer || event.pointerId !== pointer.pointerId) return;
        pointer = null;
        suppressClick = false;
        sync();
    };
    const onSelectionChange = () => {
        schedule();
        options.onSelectionChange?.();
    };
    const onClick = (event: MouseEvent) => {
        if (!suppressClick) return;
        suppressClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    };

    editor.addEventListener("pointerdown", onPointerDown);
    editor.addEventListener("click", onClick, true);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerCancel);
    document.addEventListener("selectionchange", onSelectionChange);
    sync();

    return () => {
        if (frame !== null) cancelAnimationFrame(frame);
        editor.removeEventListener("pointerdown", onPointerDown);
        editor.removeEventListener("click", onClick, true);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerEnd);
        window.removeEventListener("pointercancel", onPointerCancel);
        document.removeEventListener("selectionchange", onSelectionChange);
        editor.querySelectorAll<HTMLElement>(promptAtomicSelector).forEach(node => delete node.dataset.promptSelected);
    };
}

export function syncCanvasPromptAtomicSelection(editor: HTMLElement) {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const ownsSelection = Boolean(
        range
        && !range.collapsed
        && (range.startContainer === editor || editor.contains(range.startContainer))
        && (range.endContainer === editor || editor.contains(range.endContainer)),
    );
    const atomicRange = document.createRange();
    editor.querySelectorAll<HTMLElement>(promptAtomicSelector).forEach(node => {
        let selected = false;
        if (range && ownsSelection) {
            atomicRange.selectNode(node);
            selected = range.compareBoundaryPoints(Range.START_TO_START, atomicRange) <= 0
                && range.compareBoundaryPoints(Range.END_TO_END, atomicRange) >= 0;
        }
        if (selected) node.dataset.promptSelected = "true";
        else delete node.dataset.promptSelected;
    });
}

function normalizeCanvasPromptPointerSelection(
    editor: HTMLElement,
    anchor: PromptPointerPoint,
    clientX: number,
    clientY: number,
) {
    const selection = window.getSelection();
    if (!selection) return false;
    const focusAtPointer = promptPointAtClientPosition(editor, clientX, clientY, true);
    let focus = focusAtPointer?.point;
    if (!focus && anchor.atomic && selection.focusNode && isPromptEditorPoint(editor, selection.focusNode)) {
        focus = { node: selection.focusNode, offset: selection.focusOffset };
    }
    if (!focus || (!anchor.atomic && !focusAtPointer?.atomic)) return false;
    if (!anchor.point.node.isConnected || !focus.node.isConnected) return false;
    selection.setBaseAndExtent(anchor.point.node, anchor.point.offset, focus.node, focus.offset);
    return true;
}

function promptPointAtClientPosition(
    editor: HTMLElement,
    clientX: number,
    clientY: number,
    atomicOnly = false,
): PromptPointerPoint | null {
    const target = document.elementFromPoint(clientX, clientY);
    const atomic = target?.closest<HTMLElement>(promptAtomicSelector);
    if (atomic && editor.contains(atomic)) {
        const parent = atomic.parentNode;
        if (!parent) return null;
        const index = Array.prototype.indexOf.call(parent.childNodes, atomic) as number;
        const rect = atomic.getBoundingClientRect();
        return {
            point: { node: parent, offset: index + Number(clientX >= rect.left + rect.width / 2) },
            atomic: true,
        };
    }
    if (atomicOnly) return null;
    const caretPosition = (document as Document & {
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    }).caretPositionFromPoint?.(clientX, clientY);
    if (caretPosition && isPromptEditorPoint(editor, caretPosition.offsetNode)) {
        return { point: { node: caretPosition.offsetNode, offset: caretPosition.offset }, atomic: false };
    }
    const caretRange = (document as Document & {
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
    }).caretRangeFromPoint?.(clientX, clientY);
    if (!caretRange || !isPromptEditorPoint(editor, caretRange.startContainer)) return null;
    return { point: { node: caretRange.startContainer, offset: caretRange.startOffset }, atomic: false };
}

function isPromptEditorPoint(editor: HTMLElement, node: Node) {
    return node === editor || editor.contains(node);
}

function promptDocumentUnits(promptDocument: CanvasPromptDocument) {
    return normalizeCanvasPromptDocument(promptDocument).parts.flatMap(promptPartUnits);
}

function promptDocumentUnitCount(promptDocument: CanvasPromptDocument) {
    return normalizeCanvasPromptDocument(promptDocument).parts.reduce(
        (count, part) => count + (part.type !== "text" ? 1 : part.text.length),
        0,
    );
}

function promptPartUnits(part: CanvasPromptPart) {
    if (part.type === "reference") return [`reference:${part.nodeId}\u0000${part.label}`];
    if (part.type === "snippet") return [`snippet:${part.id}`];
    const kind = part.literal ? "literal" : "text";
    return Array.from({ length: part.text.length }, (_, index) => `${kind}:${part.text.charCodeAt(index)}`);
}
