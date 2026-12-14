import * as Y from "yjs";
import type { CanvasPromptDocument, CanvasPromptPart } from "@/types/canvas-prompt";

/** Shared text values use character operations. Reference/snippet chips are
 * embedded identities, not labels parsed back into references after merging. */
type Unit = { insert: string | Exclude<CanvasPromptPart, { type: "text" }>; literal?: true };
type InsertDelta = { insert: Unit['insert']; attributes?: { literal?: boolean } };
function units(parts: readonly CanvasPromptPart[]): Unit[] {
    return parts.flatMap((part): Unit[] => part.type === "text"
        ? Array.from(part.text, insert => ({ insert, ...(part.literal ? { literal: true as const } : {}) }))
        : [{ insert: { ...part } }]);
}
function readUnits(text: Y.Text): Unit[] {
    return (text.toDelta() as InsertDelta[]).flatMap((delta): Unit[] => typeof delta.insert === "string"
        ? Array.from(delta.insert, insert => ({ insert, ...(delta.attributes?.literal === true ? { literal: true as const } : {}) }))
        : [{ insert: delta.insert }]);
}
const length = (unit: Unit) => typeof unit.insert === "string" ? unit.insert.length : 1;
const same = (a: Unit, b: Unit) => JSON.stringify(a) === JSON.stringify(b);

/** Diff only the edited field. Prefix/suffix are code-point boundaries, while
 * Y.Text offsets are UTF-16, so emoji cannot be cut into invalid surrogates. */
export function writeCanvasSharedText(text: Y.Text, value: string | CanvasPromptDocument, origin: unknown) {
    const before = readUnits(text);
    const after = units(typeof value === "string" ? [{ type: "text", text: value }] : value.parts);
    let prefix = 0, suffix = 0;
    while (prefix < before.length && prefix < after.length && same(before[prefix], after[prefix])) prefix++;
    while (suffix < before.length - prefix && suffix < after.length - prefix
        && same(before[before.length - 1 - suffix], after[after.length - 1 - suffix])) suffix++;
    if (prefix === before.length && prefix === after.length) return false;
    const index = before.slice(0, prefix).reduce((n, unit) => n + length(unit), 0);
    const remove = before.slice(prefix, before.length - suffix).reduce((n, unit) => n + length(unit), 0);
    const inserts = after.slice(prefix, after.length - suffix);
    if (!text.doc) throw new Error("Shared text must belong to a document");
    text.doc.transact(() => {
        if (remove) text.delete(index, remove);
        let cursor = index;
        // Consecutive characters with equal attributes are one Yjs insertion.
        for (let i = 0; i < inserts.length; i++) {
            const unit = inserts[i];
            if (typeof unit.insert !== "string") {
                text.insertEmbed(cursor++, unit.insert); continue;
            }
            let chunk = unit.insert;
            while (i + 1 < inserts.length && typeof inserts[i + 1].insert === "string"
                && (inserts[i + 1] as { literal?: true }).literal === unit.literal) chunk += inserts[++i].insert;
            text.insert(cursor, chunk, { literal: unit.literal ?? null });
            cursor += chunk.length;
        }
    }, origin);
    return true;
}

export function readCanvasSharedPrompt(text: Y.Text): CanvasPromptDocument {
    const parts: CanvasPromptPart[] = [];
    for (const delta of text.toDelta()) {
        if (typeof delta.insert === "string") parts.push({ type: "text", text: delta.insert, ...(delta.attributes?.literal === true ? { literal: true } : {}) });
        else parts.push({ ...delta.insert });
    }
    return { version: 1, parts };
}

export function readCanvasSharedText(text: Y.Text) {
    return readCanvasSharedPrompt(text).parts.map(part => part.type === "reference" ? part.label : part.text).join("");
}
