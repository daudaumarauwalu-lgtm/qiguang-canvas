import type { GenerationDeletionMarker, GenerationHistoryRecord, GenerationRetentionPlan, GenerationTextAssetDeletionTarget } from "@/types/generation-history";
import type { CanvasNodeData } from "@/types/canvas";

export const GENERATION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

// Placed content and explicit inputs are roots; arbitrary strings are not, but valid storage keys remain roots wherever they occur.
// Cloud cleanup and local history cleanup consume this same field policy.
const REFERENCE_VALUE_FIELDS = new Set(["content", "dataUrl", "url", "text", "coverUrl", "fallbackUrl"]);
const TASK_REFERENCE_FIELDS = new Set(["imageTaskId", "videoTaskId", "generationTaskId"]);
const GENERATION_CARD_STATUSES = new Set(["loading", "success", "error", "paused"]);

type RetentionEntry = GenerationHistoryRecord | GenerationDeletionMarker;

export function collectCanvasReferenceKeys(projects: readonly unknown[], liveNodes: readonly unknown[]) {
    const references = new Set<string>();
    projects.forEach((project) => collectReferences(project, references));
    liveNodes.forEach((node) => collectReferences(node, references));
    return references;
}

export type CanvasReferenceKeySelector = (nodes: readonly CanvasNodeData[]) => string;

type CanvasReferenceNodeIdentity = Pick<CanvasNodeData, "id" | "type" | "title" | "metadata">;

// Create this once for a page scope. It deliberately keeps no data outside that scope.
export function createCanvasReferenceKeySelector(): CanvasReferenceKeySelector {
    let previousNodes: CanvasReferenceNodeIdentity[] | null = null;
    let previousKey = "";

    return (nodes) => {
        if (previousNodes && hasSameCanvasReferenceNodeIdentities(previousNodes, nodes)) return previousKey;

        previousNodes = Array.from(nodes, canvasReferenceNodeIdentity);
        previousKey = JSON.stringify(Array.from(collectCanvasReferenceKeys([], nodes)).sort());
        return previousKey;
    };
}

export function syncGenerationReferenceState(records: GenerationHistoryRecord[], canvasReferences: ReadonlySet<string>, now: number) {
    const detachedAt = new Date(now).toISOString();
    return records.map((record) => {
        if (isGenerationEntryReferenced(record, canvasReferences)) return record.detachedAt === null ? record : { ...record, detachedAt: null };
        if (record.detachedAt !== null && Number.isFinite(Date.parse(record.detachedAt))) return record;
        return { ...record, detachedAt };
    });
}

export function planGenerationRetention(entries: RetentionEntry[], canvasReferences: ReadonlySet<string>, now: number): GenerationRetentionPlan {
    const plan = emptyPlan();
    const candidateAssetKeys = new Set<string>();
    const candidateBlobKeys = new Set<string>();
    const protectedKeys = new Set<string>();
    const candidateTextAssets = new Map<string, GenerationTextAssetDeletionTarget>();
    const protectedTextIdentities = new Set<string>();
    const protectedText = new Set<string>();

    for (const entry of entries) {
        if (isDeletionMarker(entry)) {
            if (entry.completedAt) continue;
            if (isGenerationEntryReferenced(entry, canvasReferences)) {
                protectStorageKey(entry.storageKey, protectedKeys);
                protectTextAsset(entry, protectedTextIdentities, protectedText);
                continue;
            }
            plan.deletePendingDeletionIds.push(entry.recordId);
            selectStorageKey(entry.storageKey, candidateAssetKeys, candidateBlobKeys);
            selectTextAsset(entry, candidateTextAssets);
            continue;
        }

        if (isGenerationEntryReferenced(entry, canvasReferences)) {
            if (entry.detachedAt !== null) plan.updateRecords.push({ ...entry, detachedAt: null });
            protectStorageKey(entry.storageKey, protectedKeys);
            protectTextAsset(entry, protectedTextIdentities, protectedText);
            continue;
        }
        const detachedTime = entry.detachedAt === null ? Number.NaN : Date.parse(entry.detachedAt);
        if (!Number.isFinite(detachedTime)) {
            plan.updateRecords.push({ ...entry, detachedAt: new Date(now).toISOString() });
            protectStorageKey(entry.storageKey, protectedKeys);
            protectTextAsset(entry, protectedTextIdentities, protectedText);
            continue;
        }
        if (now - detachedTime <= GENERATION_RETENTION_MS) {
            protectStorageKey(entry.storageKey, protectedKeys);
            protectTextAsset(entry, protectedTextIdentities, protectedText);
            continue;
        }
        plan.deleteRecordIds.push(entry.id);
        selectStorageKey(entry.storageKey, candidateAssetKeys, candidateBlobKeys);
        selectTextAsset(entry, candidateTextAssets);
    }

    plan.deleteAssetStorageKeys = Array.from(candidateAssetKeys).filter((storageKey) => !protectedKeys.has(storageKey));
    plan.deleteTextAssetTargets = Array.from(candidateTextAssets.values()).filter((target) => !protectedTextIdentities.has(target.contentIdentity) && !protectedText.has(target.text));
    plan.deleteBlobStorageKeys = Array.from(candidateBlobKeys).filter((storageKey) => !protectedKeys.has(storageKey));
    return plan;
}

export function filterRetainedGenerationAssets<T>(assets: T[], storageKeys: string[], textTargets: GenerationTextAssetDeletionTarget[]) {
    const deletedStorageKeys = new Set(storageKeys);
    return assets.filter((asset) => {
        const value = object(asset);
        const data = object(value.data);
        if (value.kind !== "text") return !deletedStorageKeys.has(text(data.storageKey));
        const metadata = object(value.metadata);
        const contentIdentity = text(value.contentIdentity) || text(metadata.contentIdentity);
        const content = text(data.content);
        return !textTargets.some((target) => (contentIdentity && contentIdentity === target.contentIdentity) || (content && content === target.text));
    });
}

export function planManualGenerationDeletion(record: GenerationHistoryRecord, canvasReferences: ReadonlySet<string>, now: number): GenerationRetentionPlan {
    const plan = emptyPlan();
    plan.deleteRecordIds.push(record.id);
    if (record.storageKey || (record.kind === "text" && record.text))
        plan.addPendingDeletions.push({
            recordId: record.id,
            resultIdentity: record.resultIdentity,
            kind: record.kind,
            contentIdentity: record.contentIdentity,
            migrationIdentity: record.migrationIdentity,
            requestedAt: new Date(now).toISOString(),
            storageKey: record.storageKey,
            text: record.kind === "text" ? record.text : undefined,
        });
    if (!isGenerationEntryReferenced(record, canvasReferences)) {
        if (record.storageKey) {
            plan.deleteAssetStorageKeys.push(record.storageKey);
            plan.deleteBlobStorageKeys.push(record.storageKey);
        }
        const textTarget = generationTextAssetTarget(record);
        if (textTarget) plan.deleteTextAssetTargets.push(textTarget);
    }
    return plan;
}

export function isGenerationEntryReferenced(entry: RetentionEntry, canvasReferences: ReadonlySet<string>) {
    if (entry.storageKey && canvasReferences.has(entry.storageKey)) return true;
    if (canvasReferences.has(entry.contentIdentity)) return true;
    if ("fallbackUrl" in entry && entry.fallbackUrl && canvasReferences.has(entry.fallbackUrl)) return true;
    return "text" in entry && Boolean(entry.text && canvasReferences.has(entry.text));
}

function emptyPlan(): GenerationRetentionPlan {
    return {
        updateRecords: [],
        deleteRecordIds: [],
        deletePendingDeletionIds: [],
        deleteAssetStorageKeys: [],
        deleteTextAssetTargets: [],
        deleteBlobStorageKeys: [],
        addPendingDeletions: [],
    };
}

function isDeletionMarker(entry: RetentionEntry): entry is GenerationDeletionMarker {
    return "recordId" in entry;
}

function selectStorageKey(storageKey: string | undefined, assetKeys: Set<string>, blobKeys: Set<string>) {
    if (!storageKey) return;
    assetKeys.add(storageKey);
    blobKeys.add(storageKey);
}

function protectStorageKey(storageKey: string | undefined, protectedKeys: Set<string>) {
    if (storageKey) protectedKeys.add(storageKey);
}

function selectTextAsset(entry: RetentionEntry, targets: Map<string, GenerationTextAssetDeletionTarget>) {
    const target = generationTextAssetTarget(entry);
    if (target) targets.set(`${target.contentIdentity}\u0000${target.text}`, target);
}

function protectTextAsset(entry: RetentionEntry, identities: Set<string>, contents: Set<string>) {
    const target = generationTextAssetTarget(entry);
    if (!target) return;
    identities.add(target.contentIdentity);
    contents.add(target.text);
}

function generationTextAssetTarget(entry: RetentionEntry) {
    if (entry.kind !== "text") return null;
    const content = entry.text?.trim();
    return content ? { contentIdentity: entry.contentIdentity, text: content } : null;
}

function collectReferences(value: unknown, references: Set<string>) {
    if (typeof value === "string") {
        const storageKey = value.trim();
        if (isStorageKey(storageKey)) references.add(storageKey);
        return;
    }
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
        value.forEach((item) => collectReferences(item, references));
        return;
    }
    collectGenerationCardTaskReferences((value as Record<string, unknown>).generationCards, references);
    const node = value as { type?: string; metadata?: unknown };
    if (["image", "video", "audio"].includes(node.type || "") && node.metadata && typeof node.metadata === "object") {
        // Result history is not a placed asset. The displayed media and explicit inputs remain roots.
        const { images, ...placed } = node.metadata as Record<string, unknown>;
        collectReferences(placed, references);
        if (Array.isArray(images)) images.filter((image) => !object(image).generationHistoryRecordId).forEach((image) => collectReferences(image, references));
        return;
    }
    Object.entries(value).forEach(([key, item]) => {
        if (typeof item === "string" && TASK_REFERENCE_FIELDS.has(key)) {
            const taskId = taskReferenceId(item);
            if (taskId) references.add(`lightTask:${taskId}`);
            return;
        }
        if (key === "references" && Array.isArray(item)) {
            for (const reference of item) {
                if (typeof reference !== "string") continue;
                const normalized = reference.trim();
                if (isStorageKey(normalized) || /^(?:https?:\/\/|\/(?!\/))\S+$/i.test(normalized)) references.add(normalized);
            }
            return;
        }
        if (typeof item === "string" && (key === "storageKey" || REFERENCE_VALUE_FIELDS.has(key))) {
            const normalized = item.trim();
            if (normalized && (key !== "storageKey" || isStorageKey(normalized))) references.add(normalized);
            return;
        }
        collectReferences(item, references);
    });
}

function collectGenerationCardTaskReferences(value: unknown, references: Set<string>) {
    if (!Array.isArray(value)) return;
    for (const rawCard of value) {
        if (!rawCard || typeof rawCard !== "object" || Array.isArray(rawCard)) continue;
        const card = rawCard as Record<string, unknown>;
        const taskId = taskReferenceId(card.taskId);
        if (!taskId || !isGenerationCard(card)) continue;
        const hasResult = Array.isArray(card.resultIds) && card.resultIds.some((id) => taskReferenceId(id));
        if (card.status !== "success" || !hasResult) references.add(`lightTask:${taskId}`);
    }
}

function isGenerationCard(card: Record<string, unknown>) {
    return (
        Boolean(taskReferenceId(card.id)) &&
        (card.kind === "image" || card.kind === "video") &&
        typeof card.status === "string" &&
        GENERATION_CARD_STATUSES.has(card.status) &&
        typeof card.startedAt === "number" &&
        Number.isFinite(card.startedAt) &&
        card.startedAt >= 0
    );
}

function taskReferenceId(value: unknown) {
    const taskId = text(value);
    return taskId && Array.from(taskId).length <= 128 && !/[\/\\\s\u0000-\u001f\u007f]/u.test(taskId) ? taskId : null;
}

function isStorageKey(value: string) {
    return /^(?:image|video|audio|file|video-reference|audio-reference):[^\s]+$/i.test(value);
}

function hasSameCanvasReferenceNodeIdentities(previous: readonly CanvasReferenceNodeIdentity[], nodes: readonly CanvasNodeData[]) {
    if (previous.length !== nodes.length) return false;
    return previous.every((saved, index) => {
        const current = nodes[index];
        return saved.id === current.id && saved.type === current.type && saved.title === current.title && saved.metadata === current.metadata;
    });
}

function canvasReferenceNodeIdentity(node: CanvasNodeData): CanvasReferenceNodeIdentity {
    return { id: node.id, type: node.type, title: node.title, metadata: node.metadata };
}

function object(value: unknown) {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}
