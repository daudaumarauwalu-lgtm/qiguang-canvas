import { canvasGenerationKind } from "./canvas-generation-target-kind";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

export type CanvasTaskObservationKind = "image" | "video" | "text" | "audio" | "billing";
export type CanvasTaskObservationPhase = "started" | "progress" | "completed" | "failed";

export type CanvasTaskObservationIdentity = {
    projectId: string;
    nodeId: string;
    kind: CanvasTaskObservationKind;
    /** Stable local operation identity captured before the asynchronous request starts. */
    runId: string;
    /** Provider or platform task identity when one exists. It never replaces runId. */
    taskId?: string;
    /** Durable generation-history identity for a completed output. */
    resultId?: string;
    /** Image/text result slot identity. Several slots may share one runId. */
    slotId?: string;
};

export type CanvasTaskObservation = {
    identity: CanvasTaskObservationIdentity;
    phase: CanvasTaskObservationPhase;
    /** Initial node admitted by the server before it reached this local document. */
    seedNode?: CanvasNodeData;
    update: (node: CanvasNodeData) => CanvasNodeData;
};

type SparseField = {
    scope: "node" | "metadata" | "slot" | "billing";
    field: string;
    beforeExists: boolean;
    before: unknown;
    liveBeforeExists?: boolean;
    liveBefore?: unknown;
    afterExists: boolean;
    after: unknown;
    collection?: "images" | "texts" | "generationCards" | "retainedMedia";
    slotId?: string;
    taskId?: string;
};

type StoredFact = {
    ownerKey: string;
    identity: CanvasTaskObservationIdentity;
    phase: CanvasTaskObservationPhase;
    fields: Map<string, SparseField>;
};

const NODE_FIELDS = new Set(["width", "height", "position"]);
const COMMON_TASK_METADATA_FIELDS = ["generationRunId", "status", "errorDetails", "taskReviewRequired"] as const;
const COMMON_MEDIA_METADATA_FIELDS = [...COMMON_TASK_METADATA_FIELDS, "generationCards", "selectedGenerationCardId", "deletedGenerationCardIds", "retainedMedia"] as const;
const METADATA_FIELDS: Record<CanvasTaskObservationKind, ReadonlySet<keyof CanvasNodeMetadata>> = {
    image: new Set([
        ...COMMON_MEDIA_METADATA_FIELDS,
        "imageTaskId", "latestGeneratedPrimaryTaskId", "imageTaskRecoveryBlocked", "images", "primaryImageId",
        "content", "storageKey", "naturalWidth", "naturalHeight", "bytes", "mimeType", "count", "deletedImageResults",
        "generationHistoryRecordId", "cloudRestoreWarning",
        "generationPrompt",
    ]),
    video: new Set([
        ...COMMON_MEDIA_METADATA_FIELDS,
        "videoTaskId", "videoTaskProvider", "content", "storageKey", "naturalWidth", "naturalHeight", "bytes", "mimeType", "durationMs",
        "generationHistoryRecordId",
        "generationPrompt",
    ]),
    text: new Set([
        ...COMMON_TASK_METADATA_FIELDS,
        "content", "texts", "primaryTextId", "generationHistoryRecordId", "generationHistoryText",
    ]),
    audio: new Set([
        ...COMMON_MEDIA_METADATA_FIELDS,
        "audioTaskId", "content", "storageKey", "bytes", "mimeType", "durationMs", "generationHistoryRecordId",
    ]),
    billing: new Set(["generationBilling"]),
};

export type CanvasTaskObservationMetrics = {
    accepted: number;
    rejected: number;
    visitedNodes: number;
    projectedFacts: number;
};

/** Keeps sparse task facts for one live editor without reading edit history. */
export function createCanvasTaskObservationLedger(projectId?: string) {
    const activeRuns = new Map<string, string>();
    const runBaselines = new Map<string, CanvasNodeData>();
    const seedNodes = new Map<string, CanvasNodeData>();
    const facts = new Map<string, StoredFact>();
    let ownership = new WeakMap<CanvasNodeData, Map<string, string>>();
    const metrics: CanvasTaskObservationMetrics = { accepted: 0, rejected: 0, visitedNodes: 0, projectedFacts: 0 };

    const ownsPersistedTask = (node: CanvasNodeData, identity: CanvasTaskObservationIdentity) => {
        if (!identity.taskId || (identity.kind !== "image" && identity.kind !== "video" && identity.kind !== "audio") || canvasGenerationKind(node.type) !== identity.kind) return false;
        const metadata = node.metadata;
        const currentTaskId = identity.kind === "image" ? metadata?.imageTaskId : identity.kind === "audio" ? metadata?.audioTaskId : metadata?.videoTaskId;
        if (currentTaskId) return currentTaskId === identity.taskId;
        return Boolean(metadata?.generationCards?.some((card) => card.taskId === identity.taskId
            && (card.status === "loading" || card.status === "paused")
            && !metadata.deletedGenerationCardIds?.includes(card.id)));
    };

    const observe = (nodes: CanvasNodeData[], observation: CanvasTaskObservation) => {
        const identity = observation.identity;
        if (!validIdentity(identity) || (projectId !== undefined && identity.projectId !== projectId)) {
            metrics.rejected += 1;
            return { nodes, accepted: false };
        }
        let workingNodes = nodes;
        let nodeIndex = findNodeIndex(nodes, identity.nodeId, metrics);
        const seed = observation.phase === "started" ? observation.seedNode : undefined;
        if (nodeIndex < 0 && seed?.id === identity.nodeId) {
            workingNodes = [...nodes, seed];
            nodeIndex = workingNodes.length - 1;
        }
        if (nodeIndex < 0) {
            metrics.rejected += 1;
            return { nodes, accepted: false };
        }
        const ownerKey = observationOwnerKey(identity);
        const activeRun = activeRuns.get(ownerKey);
        if (observation.phase === "started") {
            if (activeRun !== identity.runId) {
                activeRuns.set(ownerKey, identity.runId);
                runBaselines.set(ownerKey, workingNodes[nodeIndex]);
                for (const [key, fact] of facts) if (fact.ownerKey === ownerKey) facts.delete(key);
            }
        } else if (identity.kind === "billing") {
            if (!activeRun) {
                activeRuns.set(ownerKey, identity.runId);
                runBaselines.set(ownerKey, workingNodes[nodeIndex]);
            }
        } else if (!activeRun && (observation.phase === "failed" || observation.phase === "completed") && ownsPersistedTask(workingNodes[nodeIndex], identity)) {
            // A restored document has no in-memory "started" fact. Its exact
            // persisted task identity may nevertheless accept one authoritative
            // server terminal observation without a synthetic loading update.
            activeRuns.set(ownerKey, identity.runId);
            runBaselines.set(ownerKey, workingNodes[nodeIndex]);
        } else if (activeRun !== identity.runId) {
            metrics.rejected += 1;
            return { nodes, accepted: false };
        }

        const before = workingNodes[nodeIndex];
        const requested = observation.update(before);
        if (!requested || requested.id !== before.id || requested.type !== before.type) {
            metrics.rejected += 1;
            return { nodes, accepted: false };
        }
        const factKey = observationFactKey(identity);
        const existing = facts.get(factKey);
        if (existing && (existing.phase === "completed" || existing.phase === "failed")) {
            metrics.rejected += 1;
            return { nodes, accepted: false };
        }
        const stored = existing || { ownerKey, identity, phase: observation.phase, fields: new Map<string, SparseField>() };
        const baseline = runBaselines.get(ownerKey) || before;
        const changed = permittedChanges(identity, before, requested, baseline, stored, ownership);
        if (!changed.length) {
            stored.identity = identity;
            stored.phase = observation.phase;
            facts.set(factKey, stored);
            if (workingNodes !== nodes) seedNodes.set(identity.nodeId, seed!);
            metrics.accepted += 1;
            return { nodes: workingNodes, accepted: true };
        }
        let next = before;
        for (const field of changed) {
            const fieldKey = sparseFieldKey(field);
            const previousNode = next;
            next = applySparseField(next, field, "live", stored.fields.get(fieldKey), factKey, ownership);
            if (next !== previousNode) markOwnedField(previousNode, next, fieldKey, factKey, ownership);
            stored.fields.set(fieldKey, field);
        }
        stored.identity = identity;
        stored.phase = observation.phase;
        facts.set(factKey, stored);
        if (workingNodes !== nodes) seedNodes.set(identity.nodeId, seed!);
        metrics.accepted += 1;
        if (next === before) return { nodes: workingNodes, accepted: true };
        const result = workingNodes.slice();
        result[nodeIndex] = next;
        return { nodes: result, accepted: true };
    };

    const project = (nodes: CanvasNodeData[]) => {
        if (!facts.size) return nodes;
        let result = nodes;
        for (const [nodeId, seed] of seedNodes) if (!result.some((node) => node.id === nodeId)) result = [...result, seed];
        let byId: Map<string, number> | undefined;
        for (const [factKey, fact] of facts) {
            if (!byId) byId = new Map(result.map((node, index) => [node.id, index]));
            const index = byId.get(fact.identity.nodeId);
            if (index === undefined) continue;
            let node = result[index];
            const geometryAllowed = [...fact.fields.values()].filter(field => field.scope === "node").every(field =>
                ownership.get(node)?.get(sparseFieldKey(field)) === factKey
                || canApply(node as unknown as Record<string, unknown>, field.field, field.beforeExists, field.before, field.afterExists, field.after));
            for (const field of fact.fields.values()) {
                if (field.scope === "node" && !geometryAllowed) continue;
                const fieldKey = sparseFieldKey(field);
                const previousNode = node;
                node = applySparseField(node, field, "project", undefined, factKey, ownership);
                if (node !== previousNode) markOwnedField(previousNode, node, fieldKey, factKey, ownership);
            }
            metrics.projectedFacts += 1;
            if (node !== result[index]) {
                if (result === nodes) result = nodes.slice();
                result[index] = node;
            }
        }
        return result;
    };

    // Object replacement is not a new edit to an unchanged task-owned field.
    // This transfer is also safe for retained history: it never starts/deletes runs.
    const carryDocumentOwnership = (before: CanvasNodeData[], after: CanvasNodeData[]) => {
        if (before === after) return;
        let previousById: Map<string, CanvasNodeData> | undefined;
        for (let index = 0; index < after.length; index++) {
            const node = after[index];
            const previous = before[index]?.id === node.id ? before[index]
                : (previousById ??= new Map(before.map(item => [item.id, item]))).get(node.id);
            if (!previous || previous === node || previous.type !== node.type) continue;
            const markers = ownership.get(previous);
            if (!markers?.size) continue;
            const nextMarkers = new Map(ownership.get(node));
            for (const [fieldKey, factKey] of markers) {
                if (!nextMarkers.has(fieldKey) && equivalent(readSparseValue(previous, fieldKey), readSparseValue(node, fieldKey))) nextMarkers.set(fieldKey, factKey);
            }
            if (nextMarkers.size) ownership.set(node, nextMarkers);
        }
    };

    return {
        observe,
        project,
        carryDocumentOwnership,
        reset() {
            activeRuns.clear();
            runBaselines.clear();
            facts.clear();
            seedNodes.clear();
            ownership = new WeakMap();
        },
        recordDocumentEdit(before: CanvasNodeData[], after: CanvasNodeData[]) {
            const nextIds = new Set(after.map((node) => node.id));
            for (const previous of before) {
                if (nextIds.has(previous.id)) continue;
                seedNodes.delete(previous.id);
                for (const [key, fact] of facts) if (fact.identity.nodeId === previous.id) facts.delete(key);
                for (const key of activeRuns.keys()) {
                    if (key.split("\u0000")[1] === previous.id) {
                        activeRuns.delete(key);
                        runBaselines.delete(key);
                    }
                }
            }
            carryDocumentOwnership(before, after);
        },
        prune(retainedNodeIds: ReadonlySet<string>) {
            for (const [key, fact] of facts) if (!retainedNodeIds.has(fact.identity.nodeId)) facts.delete(key);
            for (const nodeId of seedNodes.keys()) if (!retainedNodeIds.has(nodeId)) seedNodes.delete(nodeId);
            for (const key of activeRuns.keys()) {
                const nodeId = key.split("\u0000")[1];
                if (!retainedNodeIds.has(nodeId)) {
                    activeRuns.delete(key);
                    runBaselines.delete(key);
                }
            }
        },
        getMetrics: () => ({ ...metrics }),
    };
}

function validIdentity(identity: CanvasTaskObservationIdentity) {
    return Boolean(identity.projectId && identity.nodeId && identity.kind && identity.runId);
}

function observationOwnerKey(identity: CanvasTaskObservationIdentity) {
    const billingTask = identity.kind === "billing" ? identity.taskId || identity.runId : "";
    return `${identity.projectId}\u0000${identity.nodeId}\u0000${identity.kind}\u0000${billingTask}`;
}

function observationFactKey(identity: CanvasTaskObservationIdentity) {
    return `${observationOwnerKey(identity)}\u0000${identity.runId}\u0000${identity.slotId || ""}`;
}

function findNodeIndex(nodes: CanvasNodeData[], nodeId: string, metrics: CanvasTaskObservationMetrics) {
    for (let index = 0; index < nodes.length; index += 1) {
        metrics.visitedNodes += 1;
        if (nodes[index].id === nodeId) return index;
    }
    return -1;
}

function permittedChanges(identity: CanvasTaskObservationIdentity, before: CanvasNodeData, after: CanvasNodeData, baseline: CanvasNodeData, stored: StoredFact, ownership: WeakMap<CanvasNodeData, Map<string, string>>) {
    const result: SparseField[] = [];
    const sameRunPrefix = `${observationOwnerKey(identity)}\u0000${identity.runId}\u0000`;
    if (identity.kind === "image" || identity.kind === "video") {
        for (const field of NODE_FIELDS) collectField(result, stored, "node", field, before, after, baseline, ownedByRun(ownership, before, `node:${field}`, sameRunPrefix));
        // A user's move/resize must not admit only part of an aspect-ratio fit.
        if ([...NODE_FIELDS].some(field => !equivalent(before[field as keyof CanvasNodeData], after[field as keyof CanvasNodeData]) && !result.some(change => change.scope === "node" && change.field === field))) result.length = 0;
    }
    const allowed = METADATA_FIELDS[identity.kind];
    const beforeMetadata = before.metadata || {};
    const afterMetadata = after.metadata || {};
    const baselineMetadata = baseline.metadata || {};
    for (const field of allowed) {
        if (field === "generationBilling") {
            collectBilling(result, stored, identity.taskId || identity.runId, beforeMetadata, afterMetadata, baselineMetadata);
        } else if ((field === "images" || field === "texts") && identity.slotId) {
            collectSlot(result, stored, field, identity.slotId, beforeMetadata, afterMetadata, baselineMetadata, ownedByRun(ownership, before, `slot:${field}:${identity.slotId}`, sameRunPrefix));
        } else if (field === "images" || field === "texts" || field === "generationCards" || field === "retainedMedia") {
            collectCollection(result, stored, field, beforeMetadata, afterMetadata, baselineMetadata, before, ownership, sameRunPrefix);
        } else {
            collectField(result, stored, "metadata", field, beforeMetadata, afterMetadata, baselineMetadata, ownedByRun(ownership, before, `metadata:${field}`, sameRunPrefix));
        }
    }
    return result;
}

function collectField(result: SparseField[], stored: StoredFact, scope: "node" | "metadata", field: string, before: object, after: object, baseline: object, sameRunOwned = false) {
    const beforeRecord = before as Record<string, unknown>;
    const afterRecord = after as Record<string, unknown>;
    const baselineRecord = baseline as Record<string, unknown>;
    const beforeExists = Object.prototype.hasOwnProperty.call(beforeRecord, field);
    const afterExists = Object.prototype.hasOwnProperty.call(afterRecord, field);
    if (beforeExists === afterExists && equivalent(beforeRecord[field], afterRecord[field])) return;
    const key = `${scope}:${field}`;
    const previous = stored.fields.get(key);
    const baselineExists = Object.prototype.hasOwnProperty.call(baselineRecord, field);
    const expected = previous ? previous.after : sameRunOwned ? beforeRecord[field] : baselineRecord[field];
    const expectedExists = previous ? previous.afterExists : sameRunOwned ? beforeExists : baselineExists;
    if (beforeExists !== expectedExists || !equivalent(beforeRecord[field], expected)) return;
    result.push({ scope, field, beforeExists: previous ? previous.beforeExists : baselineExists, before: previous ? previous.before : baselineRecord[field], ...(sameRunOwned && !previous ? { liveBeforeExists: beforeExists, liveBefore: beforeRecord[field] } : {}), afterExists, after: afterRecord[field] });
}

function collectCollection(result: SparseField[], stored: StoredFact, collection: "images" | "texts" | "generationCards" | "retainedMedia", before: CanvasNodeMetadata, after: CanvasNodeMetadata, baseline: CanvasNodeMetadata, beforeNode: CanvasNodeData, ownership: WeakMap<CanvasNodeData, Map<string, string>>, sameRunPrefix: string) {
    const ids = new Set<string>();
    for (const values of [before[collection], after[collection]]) {
        if (Array.isArray(values)) for (const item of values) if (item?.id) ids.add(item.id);
    }
    for (const slotId of ids) {
        const key = `slot:${collection}:${slotId}`;
        collectSlot(result, stored, collection, slotId, before, after, baseline, ownedByRun(ownership, beforeNode, key, sameRunPrefix));
    }
}

function ownedByRun(ownership: WeakMap<CanvasNodeData, Map<string, string>>, node: CanvasNodeData, fieldKey: string, sameRunPrefix: string) {
    return ownership.get(node)?.get(fieldKey)?.startsWith(sameRunPrefix) === true;
}

function collectBilling(result: SparseField[], stored: StoredFact, taskId: string, before: CanvasNodeMetadata, after: CanvasNodeMetadata, baseline: CanvasNodeMetadata) {
    const beforeValue = billingValue(before.generationBilling, taskId);
    const afterValue = billingValue(after.generationBilling, taskId);
    if (beforeValue.exists === afterValue.exists && equivalent(beforeValue.value, afterValue.value)) return;
    const key = `billing:${taskId}`;
    const previous = stored.fields.get(key);
    const baselineValue = billingValue(baseline.generationBilling, taskId);
    const expected = previous ? { exists: previous.afterExists, value: previous.after } : baselineValue;
    if (beforeValue.exists !== expected.exists || !equivalent(beforeValue.value, expected.value)) return;
    result.push({ scope: "billing", field: "generationBilling", taskId, beforeExists: previous ? previous.beforeExists : expected.exists, before: previous ? previous.before : expected.value, afterExists: afterValue.exists, after: afterValue.value });
}

function billingValue(collection: CanvasNodeMetadata["generationBilling"], taskId: string) {
    const exists = Boolean(collection && Object.prototype.hasOwnProperty.call(collection, taskId));
    return { exists, value: exists ? collection![taskId] : undefined };
}

function collectSlot(result: SparseField[], stored: StoredFact, collection: "images" | "texts" | "generationCards" | "retainedMedia", slotId: string, before: CanvasNodeMetadata, after: CanvasNodeMetadata, baseline: CanvasNodeMetadata, sameRunOwned = false) {
    const previousValue = slotValue(before[collection], slotId);
    const afterValue = slotValue(after[collection], slotId);
    if (previousValue.exists === afterValue.exists && equivalent(previousValue.value, afterValue.value)) return;
    const key = `slot:${collection}:${slotId}`;
    const previous = stored.fields.get(key);
    const baselineValue = slotValue(baseline[collection], slotId);
    const expected = previous ? { exists: previous.afterExists, value: previous.after } : sameRunOwned ? previousValue : baselineValue;
    if (previousValue.exists !== expected.exists || !equivalent(previousValue.value, expected.value)) return;
    const inheritedBefore = previous?.liveBeforeExists !== undefined
        ? { liveBeforeExists: previous.liveBeforeExists, liveBefore: previous.liveBefore }
        : sameRunOwned && !previous ? { liveBeforeExists: previousValue.exists, liveBefore: previousValue.value } : {};
    result.push({ scope: "slot", field: collection, collection, slotId, beforeExists: previous ? previous.beforeExists : baselineValue.exists, before: previous ? previous.before : baselineValue.value, ...inheritedBefore, afterExists: afterValue.exists, after: afterValue.value });
}

function slotValue(collection: unknown, slotId: string) {
    if (!Array.isArray(collection)) return { exists: false, value: undefined };
    const value = collection.find((item) => item && typeof item === "object" && (item as { id?: unknown }).id === slotId);
    return { exists: value !== undefined, value };
}

function sparseFieldKey(field: SparseField) {
    if (field.scope === "slot") return `slot:${field.collection}:${field.slotId}`;
    if (field.scope === "billing") return `billing:${field.taskId}`;
    return `${field.scope}:${field.field}`;
}

function applySparseField(node: CanvasNodeData, field: SparseField, mode: "live" | "project", previous: SparseField | undefined, factKey: string, ownership: WeakMap<CanvasNodeData, Map<string, string>>): CanvasNodeData {
    const owned = ownership.get(node)?.get(sparseFieldKey(field)) === factKey;
    const liveBeforeExists = previous ? previous.afterExists : field.liveBeforeExists ?? field.beforeExists;
    const liveBefore = previous ? previous.after : Object.prototype.hasOwnProperty.call(field, "liveBefore") ? field.liveBefore : field.before;
    if (field.scope === "node") {
        const record = node as unknown as Record<string, unknown>;
        if (!owned && !canApply(record, field.field, mode === "live" ? liveBeforeExists : field.beforeExists, mode === "live" ? liveBefore : field.before, field.afterExists, field.after)) return node;
        const next = { ...record };
        assign(next, field.field, field.afterExists, field.after);
        return next as unknown as CanvasNodeData;
    }
    const metadata = node.metadata || {};
    if (field.scope === "metadata") {
        const record = metadata as Record<string, unknown>;
        if (!owned && !canApply(record, field.field, mode === "live" ? liveBeforeExists : field.beforeExists, mode === "live" ? liveBefore : field.before, field.afterExists, field.after)) return node;
        const next = { ...record };
        assign(next, field.field, field.afterExists, field.after);
        return { ...node, metadata: next } as CanvasNodeData;
    }
    if (field.scope === "billing") {
        const taskId = field.taskId!;
        const values = { ...metadata.generationBilling };
        const current = billingValue(metadata.generationBilling, taskId);
        const expectedExists = mode === "live" ? liveBeforeExists : field.beforeExists;
        const expected = mode === "live" ? liveBefore : field.before;
        if (!owned && !((current.exists === expectedExists && equivalent(current.value, expected)) || (current.exists === field.afterExists && equivalent(current.value, field.after)))) return node;
        if (field.afterExists) values[taskId] = field.after as never;
        else delete values[taskId];
        return { ...node, metadata: { ...metadata, generationBilling: Object.keys(values).length ? values : undefined } };
    }
    const collection = field.collection!;
    if (collection === "generationCards" && metadata.deletedGenerationCardIds?.includes(field.slotId!)) return node;
    const values = Array.isArray(metadata[collection]) ? [...metadata[collection]!] : [];
    const index = values.findIndex((item) => item.id === field.slotId);
    const currentExists = index >= 0;
    const current = currentExists ? values[index] : undefined;
    const expectedExists = mode === "live" ? liveBeforeExists : field.beforeExists;
    const expected = mode === "live" ? liveBefore : field.before;
    // A run-level placeholder update may precede its per-slot result. History
    // can contain either the original baseline or that known task-owned value.
    const inheritedMatch = mode === "project" && field.liveBeforeExists !== undefined
        && currentExists === field.liveBeforeExists && equivalent(current, field.liveBefore);
    if (!owned && !inheritedMatch && !((currentExists === expectedExists && equivalent(current, expected)) || (currentExists === field.afterExists && equivalent(current, field.after)))) return node;
    if (field.afterExists) {
        if (index >= 0) values[index] = field.after as never;
        else values.push(field.after as never);
    } else if (index >= 0) values.splice(index, 1);
    return { ...node, metadata: { ...metadata, [collection]: values.length ? values : undefined } };
}

function markOwnedField(previous: CanvasNodeData, next: CanvasNodeData, fieldKey: string, factKey: string, ownership: WeakMap<CanvasNodeData, Map<string, string>>) {
    const markers = new Map(ownership.get(previous) || []);
    markers.set(fieldKey, factKey);
    ownership.set(next, markers);
}

function readSparseValue(node: CanvasNodeData, fieldKey: string): unknown {
    const [scope, field, slotId] = fieldKey.split(":");
    if (scope === "node") return (node as unknown as Record<string, unknown>)[field];
    if (scope === "metadata") return (node.metadata as Record<string, unknown> | undefined)?.[field];
    if (scope === "billing") return billingValue(node.metadata?.generationBilling, field).value;
    return slotValue(node.metadata?.[field as "images" | "texts" | "generationCards" | "retainedMedia"], slotId).value;
}

function canApply(record: Record<string, unknown>, key: string, beforeExists: boolean, before: unknown, afterExists: boolean, after: unknown) {
    const exists = Object.prototype.hasOwnProperty.call(record, key);
    const value = record[key];
    return (exists === beforeExists && equivalent(value, before)) || (exists === afterExists && equivalent(value, after));
}

function assign(record: Record<string, unknown>, key: string, exists: boolean, value: unknown) {
    if (exists) record[key] = value;
    else delete record[key];
}

function equivalent(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => equivalent(value, right[index]));
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    return leftKeys.length === rightKeys.length && leftKeys.every((key) => Object.prototype.hasOwnProperty.call(rightRecord, key) && equivalent(leftRecord[key], rightRecord[key]));
}
