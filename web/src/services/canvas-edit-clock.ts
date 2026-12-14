import { canvasEditDataGroupsFor, canvasEditFieldPath, canvasEditItemPath, compactCanvasEditOrder, type CanvasEditOrder, type CanvasEditStamp } from "@/lib/canvas/canvas-edit-order";
import { isCanvasOptionKey, CANVAS_CLOUD_SAFE_NUMBER_FIELDS, CANVAS_CLOUD_SAFE_STRING_FIELDS, CANVAS_CLOUD_PROMPT_DOCUMENT_FIELDS } from "@/lib/canvas/canvas-cloud-schema";
import type { CanvasCloudLocalSnapshot } from "@/types/canvas-cloud";

/** Page clock uses elapsed monotonic time after a successful server calibration.
 * Reopening offline has no calibration; such edits remain recoverable but cannot
 * silently defeat another device based on an arbitrary computer clock. */
export function createCanvasEditClock(runtime: { actor: string; wall: () => number; elapsed: () => number }) {
    let anchor: { server: number; elapsed: number } | undefined;
    let sequence = 0;
    let observed = 0;
    const observe = (previous?: CanvasEditOrder) => {
        if (!anchor) return;
        const horizon = anchor.server + runtime.elapsed() - anchor.elapsed + 5 * 60 * 1000;
        for (const stamp of Object.values(previous?.fields || {})) if (stamp.calibrated && stamp.time <= horizon) observed = Math.max(observed, stamp.time);
    };
    return {
        observe,
        calibrate(serverTime: number, started: number) {
            const ended = runtime.elapsed();
            if (!Number.isFinite(serverTime) || serverTime < 0 || ended < started || ended - started > 10_000) return;
            anchor = { server: serverTime + (ended - started) / 2, elapsed: ended };
        },
        next(previous?: CanvasEditOrder): CanvasEditStamp {
            observe(previous);
            const elapsed = runtime.elapsed();
            const calibrated = Boolean(anchor && elapsed >= anchor.elapsed);
            const time = Math.floor(calibrated ? Math.max(anchor!.server + elapsed - anchor!.elapsed, observed + 1) : runtime.wall());
            const own = Object.values(previous?.fields || {}).filter(stamp => stamp.actor === runtime.actor);
            sequence = Math.max(sequence, ...own.map(stamp => stamp.sequence), 0) + 1;
            if (calibrated) observed = time;
            return { actor: runtime.actor, sequence, time: Math.max(0, time), calibrated };
        },
    };
}
const clock = createCanvasEditClock({ actor: crypto.randomUUID(), wall: () => Date.now(), elapsed: () => performance.now() });
export const nextCanvasEditStamp = () => clock.next();
export const observeCanvasEditOrder = (order?: CanvasEditOrder) => clock.observe(order);
export const canvasEditRequestStarted = () => performance.now();
export function calibrateCanvasEditClock(response: Response, started: number) {
    const date = response.headers.get("X-Canvas-Server-Time") || response.headers.get("Date");
    if (date) clock.calibrate(Date.parse(date), started);
}

/** Local values are compared before upload aliases replace storage keys. Only
 * shared fields are considered: browsing, URLs, load status and diagnostics do
 * not become user edits. A new stamp belongs to one actual store mutation. */
export function recordCanvasProjectEdits(before: CanvasCloudLocalSnapshot, after: CanvasCloudLocalSnapshot, inputStamps: Record<string, CanvasEditStamp> = {}): CanvasEditOrder | undefined {
    // The document editor retains references for unaffected objects. Compare
    // only changed entities, not every prompt and media list on each drag frame.
    const changedNodes = changedItemIds(before.nodes, after.nodes);
    const changedEdges = changedItemIds(before.connections, after.connections);
    const old = localFields(before, changedNodes, changedEdges), next = localFields(after, changedNodes, changedEdges);
    const changed = [...new Set([...old.keys(), ...next.keys()])].filter(path => JSON.stringify(old.get(path)) !== JSON.stringify(next.get(path)));
    if (!changed.length) return before.editOrder;
    const fields = { ...before.editOrder?.fields };
    const stamp = clock.next(before.editOrder);
    for (const path of changed) fields[path] = inputStamps[path] || stamp;
    return compactCanvasEditOrder({ version: 1, fields }, after.nodes.map(node => node.id), after.connections.map(edge => edge.id));
}
function changedItemIds<T extends { id: string }>(before: T[], after: T[]) {
    if (before === after) return new Set<string>();
    const previous = new Map(before.map(item => [item.id, item]));
    const changed = new Set<string>();
    for (const item of after) {
        if (previous.get(item.id) !== item) changed.add(item.id);
        previous.delete(item.id);
    }
    for (const id of previous.keys()) changed.add(id);
    return changed;
}
function localFields(snapshot: CanvasCloudLocalSnapshot, changedNodes: Set<string>, changedEdges: Set<string>): Map<string, unknown> {
    const fields = new Map<string, unknown>([["name", snapshot.title], ["document.canvas.backgroundMode", snapshot.backgroundMode], ["document.canvas.showImageInfo", snapshot.showImageInfo]]);
    for (const node of snapshot.nodes) {
        if (!changedNodes.has(node.id)) continue;
        const path = canvasEditItemPath("nodes", node.id), data = node.metadata || {};
        fields.set(path, node.type); fields.set(path + ".title", node.title); fields.set(path + ".position", { position: node.position, groupId: data.groupId }); fields.set(path + ".size", { width: node.width, height: node.height });
        const projected: Record<string, unknown> = {};
        for (const key of [...CANVAS_CLOUD_SAFE_STRING_FIELDS, ...CANVAS_CLOUD_SAFE_NUMBER_FIELDS, ...CANVAS_CLOUD_PROMPT_DOCUMENT_FIELDS,
            "scenePlan", "content", "fontSize", "primaryTextId", "generationMode", "generationType", "reasoningEffort", "freeResize", "groupId", "groupColor", "panoramaView", "generationHistoryRecordId", "generationCards", "selectedGenerationCardId", "deletedGenerationCardIds", "deletedImageResults"] as const) {
            if (key !== 'groupId' && data[key] !== undefined) projected[key] = data[key];
        }
        if (node.type !== "group") for (const key of Object.keys(data)) {
            if (isCanvasOptionKey(key) && data[key] !== undefined) projected[key] = data[key];
        }
        projected.mediaId = data.storageKey;
        projected.sourceMediaId = data.sourceVideoStorageKey;
        projected.referenceMediaIds = data.references;
        projected.images = data.images?.map(slot => ({ id: slot.id, storageKey: slot.storageKey, generationHistoryRecordId: slot.generationHistoryRecordId }));
        projected.retainedMedia = data.retainedMedia?.map(slot => ({ id: slot.id, storageKey: slot.storageKey, generationHistoryRecordId: slot.generationHistoryRecordId }));
        projected.primaryImageId = data.primaryImageId;
        projected.texts = data.texts?.map(slot => ({ id: slot.id, content: slot.content, generationHistoryRecordId: slot.generationHistoryRecordId }));
        // Media content is a display URL. Only text nodes share it as content.
        if (node.type !== "text") { delete projected.content; delete projected.texts; delete projected.primaryTextId; }
        // Task progress, interruption cleanup and archive receipts are observed
        // facts, not a fresh user selection of an older canvas state.
        projected.generationCards = data.generationCards?.map(card => ({ id: card.id, kind: card.kind, taskId: card.taskId }));
        const grouped = new Set<string>();
        for (const keys of canvasEditDataGroupsFor(node.type)) {
            fields.set(path + ".data." + keys[0], Object.fromEntries(keys.filter(key => projected[key] !== undefined).map(key => [key, projected[key]])));
            keys.forEach(key => grouped.add(key));
        }
        for (const [key, value] of Object.entries(projected)) if (!grouped.has(key)) fields.set(canvasEditFieldPath(path + ".data." + key), value);
    }
    for (const edge of snapshot.connections) if (changedEdges.has(edge.id)) fields.set(canvasEditItemPath("edges", edge.id), edge);
    return fields;
}
