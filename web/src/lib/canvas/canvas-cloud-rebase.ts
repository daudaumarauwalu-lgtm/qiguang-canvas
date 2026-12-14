import type { CanvasCloudDocument } from "@/types/canvas-cloud";

/** Carry acknowledged server additions forward, applying only edits made since
 * the previous local projection. A later concurrent server edit is still
 * checked by the server against the acknowledged revision. */
export function rebaseCanvasCloudDocument(
    previousLocal: CanvasCloudDocument,
    nextLocal: CanvasCloudDocument,
    acknowledged: CanvasCloudDocument,
): CanvasCloudDocument {
    const document = applyChanges(previousLocal, nextLocal, acknowledged, "document") as CanvasCloudDocument;
    const nodeIds = new Set(document.nodes.map(node => node.id));
    document.edges = document.edges.filter(edge => nodeIds.has(edge.fromNodeId) && nodeIds.has(edge.toNodeId));
    document.canvas.recentEditedNodeIds = document.canvas.recentEditedNodeIds.filter(id => nodeIds.has(id));
    return document;
}

const absent = Symbol("absent");
const collections = new Set(["nodes", "edges", "images", "texts", "generationCards"]);

function applyChanges(before: unknown, after: unknown, remote: unknown, field: string): unknown {
    if (equal(before, after)) return copy(remote);
    if (after === absent) return absent;
    // An operation's actor, sequence and time are one piece of evidence. Never
    // combine fields from a local operation and a remote operation.
    if (record(after) && Object.hasOwn(after, "actor") && Object.hasOwn(after, "sequence")
        && Object.hasOwn(after, "time") && Object.hasOwn(after, "calibrated")) return copy(after);
    if (Array.isArray(before) && Array.isArray(after) && Array.isArray(remote) && collections.has(field)) {
        const oldItems = keyed(before);
        const newItems = keyed(after);
        const remoteItems = keyed(remote);
        const result: unknown[] = [];
        for (const item of remote) {
            const id = (item as { id: string }).id;
            if (!newItems.has(id)) {
                if (!oldItems.has(id)) result.push(copy(item));
                continue;
            }
            result.push(applyChanges(oldItems.get(id) ?? absent, newItems.get(id), item, id));
        }
        for (const item of after) {
            const id = (item as { id: string }).id;
            if (!remoteItems.has(id) && !oldItems.has(id)) result.push(copy(item));
            // An acknowledged server deletion remains deleted until the user
            // explicitly changes that item; unrelated edits cannot resurrect it.
            else if (!remoteItems.has(id) && !equal(oldItems.get(id), item)) {
                throw Object.assign(new Error("本次编辑涉及云端已删除的内容，本地编辑已保留"), { code: "CANVAS_MERGE_CONFLICT", status: 409 });
            }
        }
        return result;
    }
    if (record(before) && record(after) && record(remote)) {
        const result: Record<string, unknown> = { ...copy(remote) as Record<string, unknown> };
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (field === "canvas" && (key === "viewport" || key === "recentEditedNodeIds")) {
                // Older cloud documents contain browsing state. Preserve its
                // acknowledged value while applying shared edits.
                continue;
            }
            const value = applyChanges(own(before, key), own(after, key), own(remote, key), key);
            if (value === absent) delete result[key];
            else result[key] = value;
        }
        return result;
    }
    return copy(after);
}

function keyed(items: unknown[]) {
    return new Map(items.map(item => [(item as { id: string }).id, item]));
}
function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
function own(value: Record<string, unknown>, key: string) {
    return Object.hasOwn(value, key) ? value[key] : absent;
}
function copy(value: unknown): unknown {
    return value === absent ? absent : structuredClone(value);
}
function equal(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((value, index) => equal(value, right[index]));
    if (!record(left) || !record(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]));
}
