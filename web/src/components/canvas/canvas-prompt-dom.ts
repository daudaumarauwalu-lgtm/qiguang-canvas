import { normalizeCanvasPromptDocument, projectCanvasPromptDocument } from "@/lib/canvas/canvas-prompt-document";
import type { CanvasPromptDocument, CanvasPromptPart, CanvasPromptSnippet } from "@/types/canvas-prompt";

export type PromptDomPoint = { node: Node; offset: number };
type Segment = { part: CanvasPromptPart; start: PromptDomPoint; end: PromptDomPoint; textNode?: Text };
export type PromptDomSnapshot = { document: CanvasPromptDocument; segments: Segment[]; length: number };

const cleanText = (text: string) => text.replace(/\uFEFF/g, "");
const units = (part: CanvasPromptPart) => part.type === "text" ? part.text.length : 1;

// Only editor-owned DOM creates this payload; paste imports plain text.
export function readSnippetNode(node: HTMLElement): CanvasPromptSnippet | null {
    if (!node.dataset.promptSnippet || !node.dataset.snippetValue) return null;
    return JSON.parse(node.dataset.snippetValue) as CanvasPromptSnippet;
}

// Serialization and caret mapping share this walk. Browser-created text fragments,
// blocks and BRs must mean the same thing in the document and in a saved selection.
function scan(nodes: NodeListOf<ChildNode>, parts: CanvasPromptPart[], literal: boolean, literalNodes?: WeakSet<Node>, segments?: Segment[], editableRoot = false) {
    const endsWithNewline = () => {
        const last = parts.at(-1);
        return last?.type === "text" && last.text.endsWith("\n");
    };
    const append = (part: CanvasPromptPart, start: () => PromptDomPoint, end: () => PromptDomPoint, textNode?: Text) => {
        if (part.type === "text" && !part.text) return;
        parts.push(part);
        if (segments) segments.push({ part, start: start(), end: end(), textNode });
    };
    nodes.forEach((node, index) => {
        const before = () => ({ node: node.parentNode!, offset: index });
        const after = () => ({ node: node.parentNode!, offset: index + 1 });
        if (node.nodeType === Node.TEXT_NODE) {
            const text = cleanText(node.textContent || "");
            append({ type: "text", text, ...(literal || literalNodes?.has(node) ? { literal: true as const } : {}) },
                () => ({ node, offset: 0 }), () => ({ node, offset: (node.textContent || "").length }), node as Text);
        }
        if (!(node instanceof HTMLElement)) return;
        const snippet = readSnippetNode(node);
        if (snippet) { append(snippet, before, after); return; }
        const label = node.dataset.refLabel;
        if (label) {
            append(node.dataset.refNodeId ? { type: "reference", nodeId: node.dataset.refNodeId, label }
                : { type: "text", text: label, ...(literal ? { literal: true as const } : {}) }, before, after);
            return;
        }
        const newline = (start: () => PromptDomPoint, end: () => PromptDomPoint) =>
            append({ type: "text", text: "\n", ...(literal ? { literal: true as const } : {}) }, start, end);
        if (node.tagName === "BR") {
            // Chromium adds a caret anchor after a terminal non-editable chip when
            // its final space is deleted. It is not a user-entered line break.
            // Keep BRs in fragments/blocks and all actual newline text unchanged.
            const last = parts.at(-1);
            let following: ChildNode | null = node.nextSibling;
            while (following?.nodeType === Node.TEXT_NODE && !cleanText(following.textContent || "")) following = following.nextSibling;
            if (editableRoot && !following && last && last.type !== "text") return;
            newline(before, after); return;
        }
        const block = node.tagName === "DIV" || node.tagName === "P";
        if (block && parts.length && !endsWithNewline()) newline(before, () => ({ node, offset: 0 }));
        scan(node.childNodes, parts, literal || node.dataset.promptLiteral === "true", literalNodes, segments);
        if (block && index < nodes.length - 1 && !endsWithNewline()) newline(() => ({ node, offset: node.childNodes.length }), after);
    });
}

export function serializePromptEditor(editor: ParentNode, literalNodes?: WeakSet<Node>): CanvasPromptDocument {
    const parts: CanvasPromptPart[] = [];
    scan(editor.childNodes, parts, false, literalNodes, undefined, editor instanceof HTMLElement && editor.isContentEditable);
    return normalizeCanvasPromptDocument({ version: 1, parts });
}

export function serializeCanvasPromptNodes(nodes: NodeListOf<ChildNode>) {
    const parts: CanvasPromptPart[] = [];
    scan(nodes, parts, false);
    return projectCanvasPromptDocument({ version: 1, parts });
}

export function readPromptDom(editor: HTMLElement): PromptDomSnapshot {
    const parts: CanvasPromptPart[] = [], segments: Segment[] = [];
    scan(editor.childNodes, parts, false, undefined, segments, editor.isContentEditable);
    return { document: normalizeCanvasPromptDocument({ version: 1, parts }), segments, length: parts.reduce((count, part) => count + units(part), 0) };
}

export function promptDomOffset(snapshot: PromptDomSnapshot, point: PromptDomPoint, atomicAffinity: "before" | "after" = "after") {
    const at = document.createRange(), boundary = document.createRange();
    at.setStart(point.node, point.offset); at.collapse(true);
    const compare = (other: PromptDomPoint) => {
        boundary.setStart(other.node, other.offset); boundary.collapse(true);
        return at.compareBoundaryPoints(Range.START_TO_START, boundary);
    };
    let consumed = 0;
    for (const segment of snapshot.segments) {
        if (segment.textNode === point.node) return consumed + cleanText(segment.textNode.data.slice(0, point.offset)).length;
        if (compare(segment.start) <= 0) return consumed;
        const size = units(segment.part);
        if (compare(segment.end) < 0) return (segment.textNode || atomicAffinity === "after") ? consumed + size : consumed;
        consumed += size;
    }
    return consumed;
}

export function promptDomPoint(snapshot: PromptDomSnapshot, editor: HTMLElement, offset: number): PromptDomPoint | null {
    if (offset < 0 || offset > snapshot.length) return null;
    let consumed = 0;
    for (const segment of snapshot.segments) {
        const size = units(segment.part);
        if (offset <= consumed + size) {
            if (segment.textNode) {
                const target = offset - consumed;
                let raw = 0, count = 0;
                while (raw < segment.textNode.length && count < target) {
                    if (segment.textNode.data[raw] !== "\uFEFF") count++;
                    raw++;
                }
                return { node: segment.textNode, offset: raw };
            }
            return offset === consumed ? segment.start : segment.end;
        }
        consumed += size;
    }
    return { node: editor, offset: editor.childNodes.length };
}

export function promptDomRange(editor: HTMLElement, snapshot: PromptDomSnapshot, start: number, end = start): Range | null {
    const from = promptDomPoint(snapshot, editor, start), to = promptDomPoint(snapshot, editor, end);
    if (!from || !to || start > end) return null;
    const range = document.createRange();
    range.setStart(from.node, from.offset); range.setEnd(to.node, to.offset);
    return range;
}

export function activePromptMention(editor: HTMLElement) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed || !editor.contains(selection.anchorNode)) return null;
    const snapshot = readPromptDom(editor);
    const end = promptDomOffset(snapshot, { node: selection.anchorNode!, offset: selection.anchorOffset });
    // Atomic chips are a boundary, never searchable label/button text.
    const text = snapshot.document.parts.map(part => part.type === "text" ? part.text : "\uFFFC").join("").slice(0, end);
    const match = /@([^\s@\uFFFC]*)$/.exec(text);
    if (!match) return null;
    const range = promptDomRange(editor, snapshot, end - match[0].length, end);
    return range ? { range, query: match[1] } : null;
}
