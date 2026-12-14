import * as Y from "yjs";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import { readCanvasSharedPrompt, readCanvasSharedText, writeCanvasSharedText } from "./canvas-shared-text";

export type CanvasSharedTextState = { version: 1; state: string };
type TextDocument = { nodes: CanvasNodeData[]; sharedText?: CanvasSharedTextState };
type Value = string | CanvasPromptDocument;
const key = (...parts: string[]) => JSON.stringify(parts);
const equal = (a: Value | undefined, b: Value | undefined) => a === b || JSON.stringify(a) === JSON.stringify(b);
const decode = (state: string) => Uint8Array.from(atob(state), c => c.charCodeAt(0));
function encode(doc: Y.Doc): CanvasSharedTextState {
    const bytes = Y.encodeStateAsUpdate(doc);
    let value = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) value += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return { version: 1, state: btoa(value) };
}

function nodeFields(node: CanvasNodeData): Map<string, Value> {
    const values = new Map<string, Value>([[key(node.id, "title"), node.title ?? ""]]);
    const data = node.metadata ?? {};
    values.set(key(node.id, "prompt"), data.promptDocument ?? data.prompt ?? "");
    values.set(key(node.id, "composerContent"), data.composerDocument ?? data.composerContent ?? "");
    for (const [name, document] of [["prompt", data.promptDocument], ["composerContent", data.composerDocument]] as const)
        for (const part of document?.parts ?? []) if (part.type === "snippet") values.set(key(node.id, name, "snippet", part.id), part.text);
    values.set(key(node.id, "audioInstructions"), data.audioInstructions ?? "");
    values.set(key(node.id, "audioLyrics"), data.audioLyrics ?? "");
    if (node.type === "text") {
        for (const slot of data.texts ?? []) values.set(key(node.id, "text", slot.id), slot.content ?? "");
        if (!data.texts?.some(slot => slot.id === data.primaryTextId)) values.set(key(node.id, "content"), data.content ?? "");
    }
    return values;
}

/** Page/editor-owned Yjs state. No network, persistence queue or global store.
 * Structural edits inspect only changed node identities and do not encode text. */
export function createCanvasSharedTextDocument(initial: CanvasSharedTextState) {
    const doc = new Y.Doc(), local = Symbol("local-text");
    Y.applyUpdate(doc, decode(initial.state), "restore");
    let state = initial;
    let dirty = false;
    const undo = new Y.UndoManager(doc, { trackedOrigins: new Set([local]), captureTimeout: Number.POSITIVE_INFINITY });
    const field = (name: string) => doc.getText(name);
    doc.on("update", () => { dirty = true; });
    const snapshot = () => { if (dirty) { state = encode(doc); dirty = false; } return state; };
    const project = <T extends TextDocument>(input: T): T => {
        let changed = false;
        const nodes = input.nodes.map(node => {
            let next = node;
            let metadata = node.metadata;
            const set = (name: keyof CanvasNodeMetadata, value: unknown) => {
                if (JSON.stringify(metadata?.[name]) === JSON.stringify(value)) return;
                metadata = { ...metadata, [name]: value };
            };
            const title = doc.share.has(key(node.id, "title")) ? readCanvasSharedText(field(key(node.id, "title"))) : node.title ?? '';
            if (title !== (node.title ?? "")) next = { ...next, title };
            for (const name of ["prompt", "composerContent", "audioInstructions", "audioLyrics"] as const) {
                if (!doc.share.has(key(node.id, name))) continue;
                const text = field(key(node.id, name));
                const prompt = readCanvasSharedPrompt(text);
                for (const part of prompt.parts) if (part.type === "snippet" && doc.share.has(key(node.id, name, "snippet", part.id))) part.text = readCanvasSharedText(field(key(node.id, name, "snippet", part.id)));
                const value = prompt.parts.map(part => part.type === "reference" ? part.label : part.text).join("");
                if (value || metadata?.[name] !== undefined) set(name, value);
                const rich = name === "prompt" ? "promptDocument" : name === "composerContent" ? "composerDocument" : undefined;
                if (rich && (text.length || metadata?.[rich] !== undefined)) set(rich, prompt);
            }
            if (node.type === "text") {
                const slots = metadata?.texts?.map(slot => {
                    const content = doc.share.has(key(node.id, "text", slot.id)) ? readCanvasSharedText(field(key(node.id, "text", slot.id))) : slot.content;
                    return content === slot.content ? slot : { ...slot, content };
                });
                if (slots) set("texts", slots);
                const primary = slots?.find(slot => slot.id === metadata?.primaryTextId);
                if (primary || doc.share.has(key(node.id, "content"))) set("content", primary?.content ?? readCanvasSharedText(field(key(node.id, "content"))));
            }
            if (metadata !== node.metadata) next = { ...next, metadata };
            if (next !== node) changed = true;
            return next;
        });
        const sharedText = snapshot();
        return changed || sharedText !== input.sharedText ? { ...input, nodes: changed ? nodes : input.nodes, sharedText } : input;
    };
    return {
        project, snapshot,
        deferred(base: CanvasSharedTextState, fieldKey: string, value: Value) {
            const branch = new Y.Doc();
            try {
                Y.applyUpdate(branch, decode(base.state));
                writeCanvasSharedText(branch.getText(fieldKey), value, 'draft');
                Y.applyUpdate(doc, Y.encodeStateAsUpdate(branch), local);
            } finally { branch.destroy(); }
        },
        title: () => readCanvasSharedText(field(key('name'))),
        local<T extends TextDocument>(before: TextDocument, next: T, undoable = true): T {
            const origin = undoable ? local : 'task';
            const previous = new Map(before.nodes.map(node => [node.id, node]));
            const edits: Array<[string, Value]> = [];
            for (const node of next.nodes) {
                    const old = previous.get(node.id);
                    if (old === node || (old?.metadata === node.metadata && old?.title === node.title)) continue;
                    const oldFields = old ? nodeFields(old) : new Map<string, Value>();
                    for (const [name, value] of nodeFields(node)) {
                        if (!equal(oldFields.get(name), value)) edits.push([name, value]);
                    }
            }
            if (edits.length) doc.transact(() => {
                for (const [name, value] of edits) {
                    // A snippet keeps its embedded identity while its editable
                    // body lives in a Y.Text. Editing it must not replace the chip.
                    const existing = new Map(readCanvasSharedPrompt(field(name)).parts.filter(part => part.type === "snippet").map(part => [part.id, part]));
                    const normalized = typeof value === "string" ? value : { ...value, parts: value.parts.map(part => part.type === "snippet" && existing.has(part.id) ? { ...part, text: existing.get(part.id)!.text } : part) };
                    writeCanvasSharedText(field(name), normalized, origin);
                }
            }, origin);
            return { ...next, sharedText: snapshot() };
        },
        receive(incoming: CanvasSharedTextState) {
            if (incoming.state !== snapshot().state) Y.applyUpdate(doc, decode(incoming.state), "remote");
            return snapshot();
        },
        boundary() { undo.stopCapturing(); },
        marker: () => undo.undoStack.at(-1),
        undo() { undo.undo(); }, redo() { undo.redo(); },
        destroy() { undo.destroy(); doc.destroy(); },
    };
}

/** Used only under the existing local persistence lock, not on drag frames. */
export function mergeCanvasSharedTextStates(left: CanvasSharedTextState, right: CanvasSharedTextState): CanvasSharedTextState {
    if (left.state === right.state) return left;
    const doc = new Y.Doc();
    try { Y.applyUpdate(doc, decode(left.state)); Y.applyUpdate(doc, decode(right.state)); return encode(doc); }
    finally { doc.destroy(); }
}

export function renameCanvasSharedProject(state: CanvasSharedTextState, title: string, base: CanvasSharedTextState = state): CanvasSharedTextState {
    const doc = new Y.Doc();
    try {
        Y.applyUpdate(doc, decode(base.state));
        writeCanvasSharedText(doc.getText(key('name')), title, 'rename');
        Y.applyUpdate(doc, decode(state.state));
        return encode(doc);
    }
    finally { doc.destroy(); }
}

export function readCanvasSharedProjectTitle(state: CanvasSharedTextState): string {
    const doc = new Y.Doc();
    try { Y.applyUpdate(doc, decode(state.state)); return readCanvasSharedText(doc.getText(key('name'))); }
    finally { doc.destroy(); }
}
