import { canvasEditDataGroupsFor, createCanvasEditStampLookup, compareCanvasEditStamps, type CanvasEditOrder } from "./canvas-edit-order";
import type { CanvasHistoryEntry } from "./canvas-edit-history";
import type { CanvasCloudDocument, CanvasCloudLocalDocument } from "@/types/canvas-cloud";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

/** Select accepted fields once against live edit evidence. No old cloud
 * snapshot, editor reset, viewport update, or new editing timestamp is needed. */
export function planCanvasCloudReceiptPatch(localOrder: CanvasEditOrder | undefined, remote: Pick<CanvasCloudDocument, 'editOrder'>) {
    const paths: string[] = [];
    const localStamp = createCanvasEditStampLookup(localOrder);
    for (const [path, stamp] of Object.entries(remote.editOrder?.fields || {})) {
        const local = localStamp(path);
        if (!local || compareCanvasEditStamps(stamp, local) === 1) paths.push(path);
    }
    return paths;
}

const metadataKeys = (field: string, type: string): readonly string[] => {
    const group = canvasEditDataGroupsFor(type).find(keys => keys[0] === field);
    const fields: readonly string[] = group || [field];
    return fields.flatMap(key => {
        if (key === "mediaId") return ["storageKey", "content", "bytes", "mimeType", "naturalWidth", "naturalHeight", "cloudRestoreWarning"];
        if (key === "sourceMediaId") return ["sourceVideoStorageKey"];
        if (key === "referenceMediaIds") return ["references"];
        return [key];
    });
};

/** A read result is not an edit: preserve positions and selections changed
 * during the read, and apply the same fact to matching undo frames only. */
export function createCanvasMediaRecoveryReconciler(recovered: ReadonlyMap<CanvasNodeMetadata, CanvasNodeMetadata>) {
    // Opening also adopts generation-history links, which can clone metadata.
    // Match durable carriers and selection, never JavaScript object identity.
    const identity = (metadata: CanvasNodeMetadata) => JSON.stringify([
        metadata.storageKey, metadata.sourceVideoStorageKey, metadata.references,
        metadata.primaryImageId, metadata.selectedGenerationCardId,
        metadata.images?.map(image => [image.id, image.storageKey]),
        metadata.retainedMedia?.map(output => [output.id, output.storageKey]),
        metadata.imageTaskId, metadata.videoTaskId, metadata.audioTaskId, metadata.generationRunId,
    ]);
    const byIdentity = new Map([...recovered].map(([before, after]) => [identity(before), after]));
    return (entry: CanvasHistoryEntry): CanvasHistoryEntry => {
        let changed = false;
        const nodes = entry.nodes.map(node => {
            if (!node.metadata?.cloudRestoreWarning || node.metadata.status === "loading") return node;
            const fact = byIdentity.get(identity(node.metadata));
            if (!fact) return node;
            const metadata = { ...node.metadata };
            for (const key of ["storageKey", "content", "bytes", "mimeType", "naturalWidth", "naturalHeight", "durationMs", "status", "sourceVideoStorageKey", "references"] as const) {
                if (Object.hasOwn(fact, key)) Object.assign(metadata, { [key]: fact[key] });
            }
            if (fact.retainedMedia) metadata.retainedMedia = fact.retainedMedia;
            if (fact.images) metadata.images = node.metadata.images?.map((image, index) => {
                const next = { ...image, ...fact.images![index], generationHistoryRecordId: image.generationHistoryRecordId };
                if (next.status === "success") delete next.errorDetails;
                return next;
            });
            delete metadata.cloudRestoreWarning;
            changed = true;
            return { ...node, metadata };
        });
        return changed ? { ...entry, nodes } : entry;
    };
}

/** A prepared patch preserves all unmentioned fields and object references.
 * The same patch can rebase undo frames without turning a receipt into undo. */
export function createCanvasCloudReceiptReconciler(paths: readonly string[], remote: Pick<CanvasCloudDocument, 'canvas'>, restored: Pick<CanvasCloudLocalDocument, 'nodes' | 'connections'>) {
    const remoteNodes = new Map(restored.nodes.map(node => [node.id, node]));
    const remoteEdges = new Map(restored.connections.map(edge => [edge.id, edge]));
    const nodePaths = new Map<string, string[]>(), edgeIds = new Set<string>();
    for (const path of paths) {
        const match = /^document\.(nodes|edges)\{id=("(?:[^"\\]|\\.)*")\}(?:\.(.+))?$/u.exec(path);
        if (!match) continue;
        const id: string = JSON.parse(match[2]);
        if (match[1] === "edges") edgeIds.add(id);
        else nodePaths.set(id, [...(nodePaths.get(id) || []), match[3] || ""]);
    }
    const patchNode = (node: CanvasNodeData): CanvasNodeData | undefined => {
        const fields = nodePaths.get(node.id);
        if (!fields) return node;
        const incoming = remoteNodes.get(node.id);
        if (!incoming) return fields.includes("") ? undefined : node;
        let next = node;
        for (const field of fields) {
            // An entity stamp is creation/deletion evidence; it cannot replace
            // an existing node, its running task, or other properties.
            if (!field || field === "type") continue;
            if (field.startsWith("data.")) {
                const keys = metadataKeys(field.slice(5), node.type);
                const metadata: CanvasNodeMetadata = { ...next.metadata };
                for (const key of keys) {
                    if (Object.hasOwn(incoming.metadata || {}, key)) Object.assign(metadata, { [key]: (incoming.metadata as Record<string, unknown>)[key] });
                    else delete (metadata as Record<string, unknown>)[key];
                }
                next = { ...next, metadata };
            } else if (field === "size") next = { ...next, width: incoming.width, height: incoming.height };
            else if (field === "position") next = { ...next, position: incoming.position, metadata: { ...next.metadata, groupId: incoming.metadata?.groupId } };
            else if (field === "title") next = { ...next, title: incoming.title };
        }
        return next;
    };
    return (entry: CanvasHistoryEntry): CanvasHistoryEntry => {
        const nodes = entry.nodes.flatMap(node => { const next = patchNode(node); return next ? [next] : []; });
        const present = new Set(nodes.map(node => node.id));
        for (const [id, fields] of nodePaths) {
            const node = remoteNodes.get(id);
            if (fields.includes("") && node && !present.has(id)) { nodes.push(node); present.add(id); }
        }
        const edges = entry.connections.filter(edge => !edgeIds.has(edge.id) && present.has(edge.fromNodeId) && present.has(edge.toNodeId));
        for (const id of edgeIds) {
            const edge = remoteEdges.get(id);
            if (edge && present.has(edge.fromNodeId) && present.has(edge.toNodeId)) edges.push(edge);
        }
        const unchanged = <T>(left: T[], right: T[]) => left.length === right.length && left.every((item, index) => item === right[index]);
        const next = { ...entry,
            nodes: unchanged(nodes, entry.nodes) ? entry.nodes : nodes,
            connections: unchanged(edges, entry.connections) ? entry.connections : edges,
            backgroundMode: paths.includes("document.canvas.backgroundMode") ? remote.canvas.backgroundMode : entry.backgroundMode,
            showImageInfo: paths.includes("document.canvas.showImageInfo") ? remote.canvas.showImageInfo : entry.showImageInfo,
        };
        return next.nodes === entry.nodes && next.connections === entry.connections && next.backgroundMode === entry.backgroundMode && next.showImageInfo === entry.showImageInfo ? entry : next;
    };
}
