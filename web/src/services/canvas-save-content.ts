import type { CanvasCloudLocalSnapshot } from "@/types/canvas-cloud";
import * as Y from "yjs";

// The live editor retains deleted text for undo; a persisted Y.Doc collects it.
// Compare the same Yjs encoding, including operation IDs and deletion history,
// without touching that live editor. Positions reuse the same immutable state,
// so their receipt checks do not decode the text again.
const sharedReceipts = new WeakMap<object, { source: string; state: string }>();
function sharedTextReceipt(shared: NonNullable<CanvasCloudLocalSnapshot["sharedText"]>) {
    const cached = sharedReceipts.get(shared);
    if (cached?.source === shared.state) return { ...shared, state: cached.state };
    const doc = new Y.Doc();
    let state = shared.state;
    try {
        Y.applyUpdate(doc, Uint8Array.from(atob(state), char => char.charCodeAt(0)));
        const bytes = Y.encodeStateAsUpdate(doc);
        let encoded = "";
        for (let offset = 0; offset < bytes.length; offset += 8192) encoded += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
        state = btoa(encoded);
    } catch {
        // Invalid records stay exact; this comparison never authorizes a save
        // or replaces the existing document/schema validation.
    } finally { doc.destroy(); }
    sharedReceipts.set(shared, { source: shared.state, state });
    return { ...shared, state };
}

/** Same operations, including deletions; comparing never changes the live undo document. */
export function sameCanvasSharedTextReceipt(left: CanvasCloudLocalSnapshot['sharedText'], right: CanvasCloudLocalSnapshot['sharedText']) {
    if (left === right) return true;
    if (!left || !right || left.version !== right.version) return false;
    return left.state === right.state || sharedTextReceipt(left).state === sharedTextReceipt(right).state;
}

// A cloud receipt identifies shared work, not this browser's view of it.
export const canvasSaveContent = (value: CanvasCloudLocalSnapshot) => JSON.stringify({ title: value.title, backgroundMode: value.backgroundMode, showImageInfo: value.showImageInfo, nodes: value.nodes, connections: value.connections, ...(value.editOrder ? { editOrder: value.editOrder } : {}), ...(value.sharedText ? { sharedText: sharedTextReceipt(value.sharedText) } : {}) }, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
});

// Local merges and cloud reconstruction insert object properties differently.
// Normalize their representation, retaining every JSON field and array order.

export async function canvasSaveContentFingerprint(content: string) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
