import type { CanvasHistoryEntry } from "@/lib/canvas/canvas-edit-history";
import { canvasImageTaskUsesServerLayout, applyCanvasImageTaskBinding, deleteCanvasImageTaskSlot, hasImageTaskIdentity, imageTaskDeliveryPatch } from "@/lib/canvas/canvas-generation-helpers";
import type { CanvasDeletedImageResult, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import { fitCanvasNodeToMedia } from "@/lib/canvas/canvas-node-size";

export type CanvasGenerationResumeIntent = {
    kind: "image" | "video" | "audio";
    nodeId: string;
    taskId: string;
};

export type CanvasTaskFactReconcileInput = {
    projectId: string;
    target: CanvasHistoryEntry;
    current: CanvasHistoryEntry;
    records: readonly GenerationHistoryRecord[];
};

export type CanvasTaskFactReconcileResult = {
    entry: CanvasHistoryEntry;
    resume: CanvasGenerationResumeIntent[];
};

type TaskRecord = { record: GenerationHistoryRecord; taskId?: string; resultOrdinal?: number };

const imageTaskFields: Array<keyof CanvasNodeMetadata> = [
    "imageTaskId", "latestGeneratedPrimaryTaskId", "imageTaskRecoveryBlocked", "images", "primaryImageId",
    "content", "storageKey", "naturalWidth", "naturalHeight", "bytes", "mimeType", "status", "errorDetails", "count",
];

const videoTaskFields: Array<keyof CanvasNodeMetadata> = [
    "videoTaskId", "videoTaskProvider", "content", "storageKey", "naturalWidth", "naturalHeight", "bytes", "mimeType", "durationMs",
    "status", "errorDetails",
];
const audioTaskFields: Array<keyof CanvasNodeMetadata> = [
    "audioTaskId", "content", "storageKey", "bytes", "mimeType", "durationMs", "status", "errorDetails", "generationHistoryRecordId",
];

/**
 * History owns document shape; accepted generation IDs and terminal outputs are
 * monotonic task facts. This function merges only nodes that the target history
 * entry contains and returns query intents without starting any request.
 */
export function reconcileCanvasTaskFacts(input: CanvasTaskFactReconcileInput): CanvasTaskFactReconcileResult {
    const currentNodes = new Map(input.current.nodes.map((node) => [node.id, node]));
    const recordsByNode = taskRecordsByNode(input.projectId, input.records);
    const resume: CanvasGenerationResumeIntent[] = [];
    const nodes = input.target.nodes.map((target) => {
        const current = currentNodes.get(target.id);
        const facts = recordsByNode.get(target.id) || [];
        let reconciled = target;
        if (target.type === "image" || hasImageTaskIdentity(target)) {
            reconciled = reconcileImageNode(target, current && current.type === target.type ? current : undefined, facts, resume);
            reconciled = restoreFailedSlotEdits(target, current, reconciled);
        }
        else if (target.type === "video" || target.type === "audio") reconciled = reconcileSingleMediaNode(target, current?.type === target.type ? current : undefined, facts, resume, target.type === "audio" ? "audio" : "video");
        return reconcileBilling(reconciled, current);
    });
    return { entry: { ...input.target, nodes }, resume };
}

// Failed-slot removal belongs to the document history. Keep terminal task facts,
// but let undo/redo change those removals within the same generation run.
function restoreFailedSlotEdits(target: CanvasNodeData, current: CanvasNodeData | undefined, reconciled: CanvasNodeData) {
    if (!current || target.metadata?.generationRunId !== current.metadata?.generationRunId
        || target.metadata?.imageTaskId !== current.metadata?.imageTaskId) return reconciled;
    const targetImages = target.metadata?.images || [];
    const currentImages = current.metadata?.images || [];
    const metadata = reconciled.metadata || {};
    const key = (value: CanvasDeletedImageResult) => `${value.taskId}\n${value.resultOrdinal}`;
    const wanted = new Set((target.metadata?.deletedImageResults || []).map(key));
    const currentDeleted = new Set((current.metadata?.deletedImageResults || []).map(key));
    const restoring = targetImages.filter(slot => slot.status === "error"
        && !currentImages.some(image => image.id === slot.id)
        && (!slot.generationTaskId || (currentDeleted.has(key({ taskId: slot.generationTaskId, resultOrdinal: slot.generationResultOrdinal! }))
            && !wanted.has(key({ taskId: slot.generationTaskId, resultOrdinal: slot.generationResultOrdinal! })))));
    const removing = new Set(currentImages.filter(slot => slot.status === "error"
        && !targetImages.some(image => image.id === slot.id)).map(slot => slot.id));
    if (!restoring.length && !removing.size) return reconciled;
    const restoredKeys = new Set(restoring.filter(slot => slot.generationTaskId)
        .map(slot => key({ taskId: slot.generationTaskId!, resultOrdinal: slot.generationResultOrdinal! })));
    const images = (metadata.images || []).filter(slot => !removing.has(slot.id));
    for (const slot of restoring) {
        if (!images.some(image => image.id === slot.id)) images.splice(Math.min(targetImages.indexOf(slot), images.length), 0, slot);
    }
    return {
        ...reconciled,
        metadata: {
            ...metadata,
            images,
            count: metadata.imageTaskId ? Math.max(metadata.count || 0, target.metadata?.count || 0) : images.length,
            deletedImageResults: metadata.deletedImageResults?.filter(value => !restoredKeys.has(key(value))),
        },
    };
}

function reconcileImageNode(target: CanvasNodeData, current: CanvasNodeData | undefined, facts: TaskRecord[], resume: CanvasGenerationResumeIntent[]) {
    const targetMetadata = target.metadata || {};
    const currentMetadata = current?.metadata;
    const currentAcceptedTaskId = currentMetadata?.imageTaskId;
    if (currentMetadata && !currentAcceptedTaskId && (currentMetadata.status === "error" || Boolean(currentMetadata.errorDetails?.trim()))) {
        let metadata = copyFields(targetMetadata, currentMetadata, imageTaskFields);
        metadata.deletedImageResults = mergeDeletedImageResults(targetMetadata.deletedImageResults, currentMetadata.deletedImageResults);
        metadata = applyImageTombstones(target, metadata);
        metadata.imageTaskId = undefined;
        metadata.latestGeneratedPrimaryTaskId = undefined;
        metadata.imageTaskRecoveryBlocked = undefined;
        return { ...target, metadata };
    }
    const currentTerminal = !currentAcceptedTaskId && current
        ? currentExplicitImageTask(current, targetMetadata.imageTaskId ? facts.filter((fact) => fact.taskId === targetMetadata.imageTaskId) : facts)
        : undefined;
    const taskId = currentAcceptedTaskId || currentTerminal?.taskId || targetMetadata.imageTaskId;
    let metadata = currentAcceptedTaskId || currentTerminal
        ? copyFields(targetMetadata, currentMetadata || {}, imageTaskFields)
        : { ...targetMetadata };

    metadata.deletedImageResults = mergeDeletedImageResults(targetMetadata.deletedImageResults, currentMetadata?.deletedImageResults);
    metadata = applyImageTombstones(target, metadata);
    if (!taskId) return { ...target, metadata };

    if (currentTerminal) {
        metadata.imageTaskId = undefined;
        metadata.latestGeneratedPrimaryTaskId = undefined;
        metadata.imageTaskRecoveryBlocked = undefined;
        metadata.status = "success";
        metadata.errorDetails = undefined;
        return { ...target, metadata };
    }

    metadata.imageTaskId = taskId;
    const taskRecords = facts.filter((fact) => fact.record.kind === "image" && fact.taskId === taskId && fact.resultOrdinal !== undefined);
    for (const fact of taskRecords) metadata = bindRecordedImage(target, metadata, fact);
    metadata = applyImageTombstones(target, metadata);

    const completion = imageTaskDeliveryPatch(metadata, taskId);
    if (Object.prototype.hasOwnProperty.call(completion, "imageTaskId")) {
        metadata = { ...metadata, ...completion };
        metadata.latestGeneratedPrimaryTaskId = undefined;
        metadata.imageTaskRecoveryBlocked = undefined;
        metadata.status = "success";
        metadata.errorDetails = undefined;
    } else if (!metadata.imageTaskRecoveryBlocked) {
        metadata.status = metadata.status === "error" ? "error" : "loading";
        resume.push({ kind: "image", nodeId: target.id, taskId });
    }
    const result = { ...target, metadata };
    return !current && !canvasImageTaskUsesServerLayout(target, taskId) && target.type === "image" && metadata.primaryImageId !== targetMetadata.primaryImageId && !metadata.freeResize
        ? fitCanvasNodeToMedia(result, metadata.naturalWidth, metadata.naturalHeight) : result;
}

function reconcileSingleMediaNode(target: CanvasNodeData, current: CanvasNodeData | undefined, facts: TaskRecord[], resume: CanvasGenerationResumeIntent[], kind: "video" | "audio") {
    const taskField = kind === "audio" ? "audioTaskId" : "videoTaskId";
    const fields = kind === "audio" ? audioTaskFields : videoTaskFields;
    const targetMetadata = target.metadata || {};
    const currentMetadata = current?.metadata;
    const currentAcceptedTaskId = currentMetadata?.[taskField];
    if (currentMetadata && !currentAcceptedTaskId && (currentMetadata.status === "error" || Boolean(currentMetadata.errorDetails?.trim()))) {
        const metadata = copyFields(targetMetadata, currentMetadata, fields);
        metadata[taskField] = undefined;
        if (kind === "video") metadata.videoTaskProvider = undefined;
        return { ...target, metadata };
    }
    const currentTerminal = !currentAcceptedTaskId && current && targetMetadata[taskField]
        ? currentOutputTask(current, facts.filter((fact) => fact.taskId === targetMetadata[taskField]), kind)
        : undefined;
    const taskId = currentAcceptedTaskId || currentTerminal?.taskId || targetMetadata[taskField];
    let metadata = currentAcceptedTaskId || currentTerminal
        ? copyFields(targetMetadata, currentMetadata || {}, fields)
        : { ...targetMetadata };
    if (!taskId) return { ...target, metadata };

    const terminal = currentTerminal || latestTaskRecord(facts.filter((fact) => fact.record.kind === kind && fact.taskId === taskId));
    if (terminal) {
        metadata = applyRecordedMedia(metadata, terminal.record);
        return { ...target, metadata };
    }

    metadata[taskField] = taskId;
    metadata.status = metadata.status === "error" ? "error" : "loading";
    resume.push({ kind, nodeId: target.id, taskId });
    return { ...target, metadata };
}

function taskRecordsByNode(projectId: string, records: readonly GenerationHistoryRecord[]) {
    const byNode = new Map<string, TaskRecord[]>();
    for (const record of records) {
        const parsed = parseTaskRecord(record);
        if (!parsed) continue;
        for (const encoded of record.canvasNodeIds || []) {
            const nodeId = decodeCanvasNodeId(encoded, projectId);
            if (!nodeId) continue;
            const entries = byNode.get(nodeId) || [];
            entries.push(parsed);
            byNode.set(nodeId, entries);
        }
    }
    return byNode;
}

function decodeCanvasNodeId(encoded: string, projectId: string) {
    try {
        const value: unknown = JSON.parse(encoded);
        return Array.isArray(value) && value.length === 2 && value[0] === projectId && typeof value[1] === "string" ? value[1] : undefined;
    } catch {
        return undefined;
    }
}

function parseTaskRecord(record: GenerationHistoryRecord): TaskRecord | undefined {
    if (record.kind === "audio") {
        const match = /^canvas-audio-task:(.+):0$/.exec(record.resultIdentity || "");
        return match ? { record, taskId: match[1], resultOrdinal: 0 } : undefined;
    }
    if (record.kind === "image") {
        const match = /^canvas-image-task:(.+):(\d+)$/.exec(record.resultIdentity || "");
        if (!match) return undefined;
        return { record, taskId: match[1], resultOrdinal: Number(match[2]) };
    }
    if (record.kind === "video") {
        const match = /^canvas-video-task:(?:openai|gemini|plugin|platform):(.+)$/.exec(record.resultIdentity || "");
        if (!match) return undefined;
        return { record, taskId: match[1] };
    }
    return undefined;
}

function currentOutputTask(node: CanvasNodeData, facts: TaskRecord[], kind: "image" | "video" | "audio") {
    return latestTaskRecord(facts.filter((fact) => fact.record.kind === kind && recordMatchesCurrentOutput(node, fact.record)));
}

function currentExplicitImageTask(node: CanvasNodeData, facts: TaskRecord[]) {
    const metadata = node.metadata;
    if (!metadata) return undefined;
    const image = metadata.images?.find((candidate) => candidate.storageKey
        && candidate.generationTaskId
        && Number.isInteger(candidate.generationResultOrdinal)
        && (candidate.id === metadata.primaryImageId
            || candidate.storageKey === metadata.storageKey
            || Boolean(candidate.content && candidate.content === metadata.content)));
    if (!image?.generationTaskId || !Number.isInteger(image.generationResultOrdinal)) return undefined;
    return latestTaskRecord(facts.filter((fact) => fact.record.kind === "image"
        && fact.taskId === image.generationTaskId
        && fact.resultOrdinal === image.generationResultOrdinal
        && (fact.record.id === image.generationHistoryRecordId || fact.record.storageKey === image.storageKey)));
}

function recordMatchesCurrentOutput(node: CanvasNodeData, record: GenerationHistoryRecord) {
    const metadata = node.metadata;
    if (!metadata) return false;
    const outputs = [metadata, ...(metadata.images || [])];
    return outputs.some((output) =>
        ("generationHistoryRecordId" in output && output.generationHistoryRecordId === record.id)
        || Boolean(record.storageKey && output.storageKey === record.storageKey)
        || Boolean(record.fallbackUrl && output.content === record.fallbackUrl),
    );
}

function latestTaskRecord(records: TaskRecord[]) {
    return records.reduce<TaskRecord | undefined>((latest, value) => !latest || recordTime(value.record) >= recordTime(latest.record) ? value : latest, undefined);
}

function recordTime(record: GenerationHistoryRecord) {
    const value = Date.parse(record.updatedAt || record.createdAt);
    return Number.isFinite(value) ? value : 0;
}

function copyFields(target: CanvasNodeMetadata, source: CanvasNodeMetadata, fields: Array<keyof CanvasNodeMetadata>) {
    const result = { ...target };
    for (const field of fields) {
        if (Object.prototype.hasOwnProperty.call(source, field)) Object.assign(result, { [field]: source[field] });
        else delete (result as Record<string, unknown>)[field];
    }
    return result;
}

function mergeDeletedImageResults(first?: CanvasDeletedImageResult[], second?: CanvasDeletedImageResult[]) {
    const values = new Map<string, CanvasDeletedImageResult>();
    for (const value of [...first || [], ...second || []]) values.set(`${value.taskId}\n${value.resultOrdinal}`, { ...value });
    const result = [...values.values()].sort((a, b) => a.taskId.localeCompare(b.taskId) || a.resultOrdinal - b.resultOrdinal);
    return result.length ? result : undefined;
}

function applyImageTombstones(target: CanvasNodeData, metadata: CanvasNodeMetadata): CanvasNodeMetadata {
    let node: CanvasNodeData = { ...target, metadata };
    for (const tombstone of metadata.deletedImageResults || []) {
        const image = node.metadata?.images?.find((candidate) => candidate.generationTaskId === tombstone.taskId && candidate.generationResultOrdinal === tombstone.resultOrdinal);
        if (image) node = deleteCanvasImageTaskSlot(node, image.id);
    }
    return node.metadata || metadata;
}

function bindRecordedImage(target: CanvasNodeData, metadata: CanvasNodeMetadata, fact: TaskRecord): CanvasNodeMetadata {
    if (!fact.taskId) return metadata;
    const ordinal = fact.resultOrdinal!;
    if (metadata.deletedImageResults?.some((item) => item.taskId === fact.taskId && item.resultOrdinal === ordinal)) return metadata;
    const previous = metadata.images?.find((image) => image.generationTaskId === fact.taskId && image.generationResultOrdinal === ordinal);
    const updated = applyCanvasImageTaskBinding(
        { ...target, metadata },
        {
            taskId: fact.taskId,
            resultOrdinal: ordinal,
            slotId: previous?.id || `task-result:${fact.taskId}:${ordinal}`,
            image: {
                ...previous,
                id: previous?.id || `task-result:${fact.taskId}:${ordinal}`,
                generationHistoryRecordId: fact.record.id,
                status: "success",
                errorDetails: undefined,
                content: fact.record.fallbackUrl,
                storageKey: fact.record.storageKey,
                naturalWidth: fact.record.width,
                naturalHeight: fact.record.height,
                bytes: fact.record.bytes ?? previous?.bytes ?? 0,
                mimeType: fact.record.mimeType || previous?.mimeType || "application/octet-stream",
            },
        },
    );
    return updated?.metadata || metadata;
}

function applyRecordedMedia(metadata: CanvasNodeMetadata, record: GenerationHistoryRecord): CanvasNodeMetadata {
    return {
        ...metadata,
        ...(record.kind === "audio" ? { audioTaskId: undefined } : { videoTaskId: undefined, videoTaskProvider: undefined }),
        generationHistoryRecordId: record.id,
        content: record.fallbackUrl,
        storageKey: record.storageKey,
        naturalWidth: record.width,
        naturalHeight: record.height,
        bytes: record.bytes,
        mimeType: record.mimeType,
        durationMs: record.durationMs,
        status: "success",
        errorDetails: undefined,
    };
}

function reconcileBilling(target: CanvasNodeData, current: CanvasNodeData | undefined): CanvasNodeData {
    const currentBilling = current?.metadata?.generationBilling;
    if (!currentBilling) return target;
    const merged = { ...target.metadata?.generationBilling };
    let changed = false;
    for (const [taskId, billing] of Object.entries(currentBilling)) {
        const existing = merged[taskId];
        if (existing?.status === "settled" && billing.status === "reserved") continue;
        if (existing && existing.status === billing.status && existing.reservedCredits === billing.reservedCredits && existing.refundedCredits === billing.refundedCredits) continue;
        merged[taskId] = billing;
        changed = true;
    }
    return changed ? { ...target, metadata: { ...target.metadata, generationBilling: merged } } : target;
}
