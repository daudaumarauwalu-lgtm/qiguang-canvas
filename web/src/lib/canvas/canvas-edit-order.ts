/** Versioned edit evidence, captured when shared content changes, never at upload.
 * Kept in each document/snapshot so the existing revision transaction owns it.
 * This wire contract is mirrored in the backend, not imported across repositories.
 */
export type CanvasEditStamp = { time: number; sequence: number; actor: string; calibrated: boolean };
export type CanvasEditOrder = { version: 1; fields: Record<string, CanvasEditStamp> };
export const MAX_CANVAS_EDIT_FIELDS = 16000;
export const MAX_CANVAS_EDIT_FUTURE_MS = 5 * 60 * 1000;

export function decodeCanvasEditOrder(value: unknown): CanvasEditOrder {
    const fail = (): never => { throw new Error("Invalid canvas edit order"); };
    const object = (input: unknown): Record<string, unknown> => input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : fail();
    const raw = object(value);
    if (raw.version !== 1 || Object.keys(raw).some(key => key !== "version" && key !== "fields")) fail();
    const fields = object(raw.fields);
    if (Object.keys(fields).length > MAX_CANVAS_EDIT_FIELDS) fail();
    const output: CanvasEditOrder["fields"] = Object.create(null);
    for (const [path, input] of Object.entries(fields)) {
        if (!/^(name|document\.(canvas\.(backgroundMode|showImageInfo)|(?:nodes|edges)\{id="[^\u0000-\u001f]*"\}(?:\.(?:title|type|position|size|data\.[A-Za-z][A-Za-z0-9]*))?))$/u.test(path) || path.length > 400) fail();
        const stamp = object(input);
        if (Object.keys(stamp).length !== 4 || Object.keys(stamp).some(key => !["time", "sequence", "actor", "calibrated"].includes(key))) fail();
        if (!Number.isSafeInteger(stamp.time) || (stamp.time as number) < 0 || !Number.isSafeInteger(stamp.sequence) || (stamp.sequence as number) < 1
            || typeof stamp.actor !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(stamp.actor) || typeof stamp.calibrated !== "boolean") fail();
        output[path] = { time: stamp.time as number, sequence: stamp.sequence as number, actor: stamp.actor as string, calibrated: stamp.calibrated as boolean };
    }
    return { version: 1, fields: output };
}

/** Same device retains sequence even when its wall clock jumps. Disconnected,
 * uncalibrated devices cannot establish a trustworthy physical-time order. */
export function compareCanvasEditStamps(left: CanvasEditStamp, right: CanvasEditStamp): number | undefined {
    if (left.actor === right.actor) return Math.sign(left.sequence - right.sequence);
    if (!left.calibrated || !right.calibrated) return undefined;
    return Math.sign(left.time - right.time) || (left.actor < right.actor ? -1 : left.actor > right.actor ? 1 : Math.sign(left.sequence - right.sequence));
}

export const canvasEditItemPath = (collection: "nodes" | "edges", id: string) => `document.${collection}{id=${JSON.stringify(id)}}`;
export const canvasEditDataGroups = [
    ["content", "texts", "primaryTextId"],
    ["prompt", "promptDocument"],
    ["composerContent", "composerDocument"],
    ["mediaId", "scenePlan", "scenePlanOutputId", "sourceMediaId", "images", "retainedMedia", "primaryImageId", "generationHistoryRecordId", "deletedImageResults", "selectedGenerationCardId"],
] as const;
export function canvasEditDataGroupsFor(type: string): readonly (readonly string[])[] {
    return type === "scene-plan" ? canvasEditDataGroups.map(group => group[0] === "mediaId" ? [...group, "referenceMediaIds"] : group) : canvasEditDataGroups;
}
export function canvasEditFieldPath(path: string): string {
    if (path.endsWith('.data.groupId')) return path.slice(0, -'.data.groupId'.length) + '.position';
    if (/\.position(?:\.|$)/u.test(path)) return path.replace(/\.position(?:\..*)?$/u, ".position");
    if (/\.size(?:\.|$)/u.test(path)) return path.replace(/\.size(?:\..*)?$/u, ".size");
    const data = path.match(/^(.*\.data\.)([^.{]+)(?:[.{].*)?$/u);
    if (data) {
        const group = canvasEditDataGroups.find(keys => (keys as readonly string[]).includes(data[2]));
        return data[1] + (group?.[0] || data[2]);
    }
    return path;
}

/** Evidence for a whole item also covers its creation/deletion. A later field
 * edit participates in delete-vs-modify without reviving unrelated old items. */
export function canvasEditStampAt(order: CanvasEditOrder | undefined, path: string): CanvasEditStamp | undefined {
    const key = canvasEditFieldPath(path);
    const entity = key.match(/^(document\.(?:nodes|edges)\{id=.*?\})(?:\.|$)/u)?.[1];
    const fields = order?.fields || {};
    // Most lookups concern one property. Its own stamp and the entity stamp
    // suffice; only whole-entity deletion/creation compares descendant edits.
    const candidates = key === entity
        ? Object.entries(fields).filter(([field]) => field === key || field.startsWith(key + ".")).map(([, stamp]) => stamp)
        : [fields[key], ...(key.endsWith('.position') ? [fields[key.slice(0, -'.position'.length) + '.data.groupId']] : []), ...(entity && entity !== key ? [fields[entity]] : [])].filter((stamp): stamp is CanvasEditStamp => Boolean(stamp));
    return candidates.reduce<CanvasEditStamp | undefined>((latest, stamp) => !latest || (compareCanvasEditStamps(stamp, latest) ?? Math.sign(stamp.time - latest.time)) > 0 ? stamp : latest, undefined);
}

/** Build once for a read-only batch. Entity lookups otherwise scan every field
 * for every node. Keep the index local to the batch: edit orders can be mutated
 * by callers, so a global identity cache could return stale deletion evidence. */
export function createCanvasEditStampLookup(order: CanvasEditOrder | undefined) {
    const entities = new Map<string, CanvasEditStamp>();
    for (const [path, stamp] of Object.entries(order?.fields || {})) {
        const entity = path.match(/^(document\.(?:nodes|edges)\{id=.*?\})(?:\.|$)/u)?.[1];
        if (!entity) continue;
        const latest = entities.get(entity);
        if (!latest || (compareCanvasEditStamps(stamp, latest) ?? Math.sign(stamp.time - latest.time)) > 0) entities.set(entity, stamp);
    }
    return (path: string): CanvasEditStamp | undefined => {
        const key = canvasEditFieldPath(path);
        const entity = key.match(/^(document\.(?:nodes|edges)\{id=.*?\})(?:\.|$)/u)?.[1];
        return key === entity ? entities.get(key) : canvasEditStampAt(order, key);
    };
}

/** Deleted items need one tombstone, not their former per-field history. Bound
 * obsolete tombstones first; losing their evidence falls back to a conflict,
 * never to silently reviving an old item. Active evidence is not truncated. */
export function compactCanvasEditOrder(order: CanvasEditOrder, nodeIds: string[], edgeIds: string[]): CanvasEditOrder {
    const active = new Set([...nodeIds.map(id => canvasEditItemPath("nodes", id)), ...edgeIds.map(id => canvasEditItemPath("edges", id))]);
    const fields = { ...order.fields };
    const obsolete = new Map<string, CanvasEditStamp>();
    for (const [path, stamp] of Object.entries(fields)) {
        const entity = path.match(/^(document\.(?:nodes|edges)\{id=.*?\})(?:\.|$)/u)?.[1];
        if (entity && !active.has(entity)) {
            const previous = obsolete.get(entity);
            if (!previous || (compareCanvasEditStamps(stamp, previous) ?? Math.sign(stamp.time - previous.time)) > 0) obsolete.set(entity, stamp);
            delete fields[path];
        }
    }
    for (const [entity, stamp] of obsolete) fields[entity] = stamp;
    const excess = Object.keys(fields).length - MAX_CANVAS_EDIT_FIELDS;
    if (excess > 0) [...obsolete.keys()].sort((a, b) => fields[a].time - fields[b].time || a.localeCompare(b)).slice(0, excess).forEach(path => delete fields[path]);
    return { version: 1, fields };
}
