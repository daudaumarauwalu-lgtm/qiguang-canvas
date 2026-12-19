import { cloneCanvasNodeForUser } from "@/lib/canvas/canvas-node-copy";
import { fitCanvasNodeToMedia } from "@/lib/canvas/canvas-node-size";
import { canvasNodeHistoryMediaOutputs, reconcileCanvasImagePrimary } from "@/lib/canvas/canvas-generation-history-association";
import { canvasCloudMediaContentPathForStorageKey } from "@/services/canvas-cloud-media-identity";
import type { CanvasNodeData, CanvasNodeText, Position } from "@/types/canvas";
import type { GenerationHistoryInput, GenerationHistoryRecord } from "@/types/generation-history";

export type CanvasNodeHistoryEntry = GenerationHistoryRecord & {
    nodeTextId?: string;
    nodeTextStatus?: CanvasNodeText["status"];
    nodeTextErrorDetails?: string;
};

export function canvasNodeHistoryKey(projectId: string, nodeId: string) {
    return JSON.stringify([projectId, nodeId]);
}

export function parseCanvasNodeHistoryKey(value: string): { projectId: string; nodeId: string } | undefined {
    try {
        const parsed = JSON.parse(value);
        if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string" || typeof parsed[1] !== "string") return undefined;
        return { projectId: parsed[0], nodeId: parsed[1] };
    } catch {
        return undefined;
    }
}

export type CanvasNodeHistorySummaryIndex = {
    byNode: ReadonlyMap<string, ReadonlySet<string>>;
    byStorageKey: ReadonlyMap<string, ReadonlySet<string>>;
    byFallbackUrl: ReadonlyMap<string, ReadonlySet<string>>;
    byRecordId: ReadonlyMap<string, GenerationHistoryRecord["kind"]>;
    byTextMigrationPrefix: ReadonlyMap<string, ReadonlySet<string>>;
    byTextMigrationIdentity: ReadonlyMap<string, ReadonlySet<string>>;
};

export function buildCanvasNodeHistorySummaryIndex(records: GenerationHistoryRecord[]): CanvasNodeHistorySummaryIndex {
    const byNode = new Map<string, Set<string>>();
    const byStorageKey = new Map<string, Set<string>>();
    const byFallbackUrl = new Map<string, Set<string>>();
    const byRecordId = new Map<string, GenerationHistoryRecord["kind"]>();
    const byTextMigrationPrefix = new Map<string, Set<string>>();
    const byTextMigrationIdentity = new Map<string, Set<string>>();
    for (const record of records) {
        if (record.kind === "text" && !record.text) continue;
        byRecordId.set(record.id, record.kind);
        for (const nodeId of record.canvasNodeIds || []) addSummaryId(byNode, summaryKey(record.kind, nodeId), record.id);
        if (record.storageKey) addSummaryId(byStorageKey, summaryKey(record.kind, record.storageKey), record.id);
        if (record.fallbackUrl) addSummaryId(byFallbackUrl, summaryKey(record.kind, record.fallbackUrl), record.id);
        if (record.kind === "text" && record.migrationIdentity) {
            const markerEnd = record.migrationIdentity.lastIndexOf(":text:");
            if (record.migrationIdentity.startsWith("legacy-canvas:") && markerEnd >= 0) {
                addSummaryId(byTextMigrationPrefix, record.migrationIdentity.slice(0, markerEnd + 6), record.id);
                addSummaryId(byTextMigrationIdentity, record.migrationIdentity, record.id);
            }
        }
    }
    return { byNode, byStorageKey, byFallbackUrl, byRecordId, byTextMigrationPrefix, byTextMigrationIdentity };
}

export function selectNodeGenerationHistoryCount(node: CanvasNodeData, index: CanvasNodeHistorySummaryIndex, projectId: string) {
    const kind = historyKind(node.type);
    if (!kind) return 0;
    const recordIds = new Set<string>();
    const add = (values?: ReadonlySet<string>) => values?.forEach((id) => recordIds.add(id));
    const nodeHistoryId = canvasNodeHistoryKey(projectId, node.id);
    add(index.byNode.get(summaryKey(kind, nodeHistoryId)));
    if (kind === "text") {
        const persistentIds = [node.metadata?.generationHistoryRecordId, ...(node.metadata?.texts || []).map((text) => text.generationHistoryRecordId)].filter((id): id is string => Boolean(id));
        for (const id of persistentIds) if (index.byRecordId.get(id) === "text") recordIds.add(id);
        const legacyMigrationPrefix = `legacy-canvas:${projectId}:${node.id}:text:`;
        add(index.byTextMigrationPrefix.get(legacyMigrationPrefix));
        let syntheticCount = 0;
        for (const text of node.metadata?.texts || []) {
            const migrationIds = index.byTextMigrationIdentity.get(`${legacyMigrationPrefix}${text.id}`);
            const hasMigration = migrationIds ? Array.from(migrationIds).some((id) => recordIds.has(id)) : false;
            if (!(text.generationHistoryRecordId && recordIds.has(text.generationHistoryRecordId)) && !hasMigration) syntheticCount += 1;
        }
        return recordIds.size + syntheticCount;
    }
    const keys = [node.metadata?.storageKey, ...(node.metadata?.images || []).map((image) => image.storageKey)].filter((key): key is string => Boolean(key));
    for (const key of keys) add(index.byStorageKey.get(summaryKey(kind, key)));
    if (node.metadata?.content) add(index.byFallbackUrl.get(summaryKey(kind, node.metadata.content)));
    return recordIds.size;
}

function historyKind(value: CanvasNodeData["type"]): GenerationHistoryRecord["kind"] | undefined {
    if (value === "image") return "image";
    if (value === "video") return "video";
    if (value === "audio") return "audio";
    if (value === "text") return "text";
    return undefined;
}

function summaryKey(kind: GenerationHistoryRecord["kind"], value: string) {
    return `${kind}\n${value}`;
}

function addSummaryId(index: Map<string, Set<string>>, key: string, id: string) {
    const ids = index.get(key) || new Set<string>();
    ids.add(id);
    index.set(key, ids);
}

export function selectNodeGenerationHistory(node: CanvasNodeData, records: GenerationHistoryRecord[], projectId: string): CanvasNodeHistoryEntry[] {
    if (!["image", "video", "audio", "text"].includes(node.type)) return [];
    const nodeHistoryId = canvasNodeHistoryKey(projectId, node.id);
    if (node.type === "text") {
        const recordIds = new Set([node.metadata?.generationHistoryRecordId, ...(node.metadata?.texts || []).map((text) => text.generationHistoryRecordId)].filter(Boolean));
        const legacyMigrationPrefix = `legacy-canvas:${projectId}:${node.id}:text:`;
        const history = records.filter((record) => record.kind === "text" && Boolean(record.text) && (record.canvasNodeIds?.includes(nodeHistoryId) || recordIds.has(record.id) || Boolean(record.migrationIdentity?.startsWith(legacyMigrationPrefix))));
        const synthetic = (node.metadata?.texts || []).flatMap((text) => {
            const migrationIdentity = `${legacyMigrationPrefix}${text.id}`;
            if (history.some((record) => record.id === text.generationHistoryRecordId || record.migrationIdentity === migrationIdentity)) return [];
            return [
                {
                    id: text.generationHistoryRecordId || `canvas-text-slot:${projectId}:${node.id}:${text.id}`,
                    kind: "text" as const,
                    origin: node.metadata?.model ? ("ai" as const) : ("upload" as const),
                    source: "canvas-text-slot",
                    title: node.title,
                    createdAt: "1970-01-01T00:00:00.000Z",
                    updatedAt: "1970-01-01T00:00:00.000Z",
                    detachedAt: null,
                    contentIdentity: `canvas-text-slot:${nodeHistoryId}:${text.id}`,
                    canvasNodeIds: [nodeHistoryId],
                    text: text.content,
                    nodeTextId: text.id,
                    nodeTextStatus: text.status,
                    nodeTextErrorDetails: text.errorDetails,
                } satisfies CanvasNodeHistoryEntry,
            ];
        });
        return [...history, ...synthetic];
    }
    const keys = new Set([node.metadata?.storageKey, ...(node.metadata?.images || []).map((image) => image.storageKey)].filter(Boolean));
    return records.filter(
        (record) => record.kind === node.type && (record.canvasNodeIds?.includes(nodeHistoryId) || Boolean(record.storageKey && keys.has(record.storageKey)) || Boolean(record.fallbackUrl && record.fallbackUrl === node.metadata?.content)),
    );
}

export function applyNodeHistoryResult(node: CanvasNodeData, record: GenerationHistoryRecord, url: string): CanvasNodeData {
    if (record.kind !== node.type || (!url && !record.storageKey && !record.text)) return node;
    const prompt = record.prompt || "";
    // History only retains the scalar prompt. Keeping a newer structured draft
    // would make the panel display references from a different result.
    const historyPrompt = { prompt, composerContent: undefined, promptDocument: undefined, composerDocument: undefined };
    if (node.type === "text") {
        const text = record.text || url;
        if (!text) return node;
        const matchingText = node.metadata?.texts?.find((item) => item.id === (record as CanvasNodeHistoryEntry).nodeTextId || item.generationHistoryRecordId === record.id);
        // Slot-only entries are a display fallback, not records written to the history store.
        const recordId = (record as CanvasNodeHistoryEntry).nodeTextId ? matchingText?.generationHistoryRecordId : record.id;
        return {
            ...node,
            metadata: {
                ...node.metadata,
                ...historyPrompt,
                content: text,
                primaryTextId: matchingText?.id,
                generationHistoryRecordId: recordId,
                generationHistoryText: recordId ? text : undefined,
                status: node.metadata?.status === "loading" ? "loading" : "success",
                errorDetails: node.metadata?.status === "loading" ? node.metadata.errorDetails : undefined,
                texts: node.metadata?.texts?.map((item) =>
                    item.id === matchingText?.id ? { ...item, content: text, status: "success", errorDetails: undefined, generationHistoryRecordId: recordId, generationHistoryText: recordId ? text : undefined } : item,
                ),
            },
        };
    }
    const hasVisualDimensions = (node.type === "image" || node.type === "video") && isPositive(record.width) && isPositive(record.height);
    // Text and audio are cards, while an image/video history item is the media
    // itself. A selected history result therefore supersedes an old manual frame.
    const fitted = hasVisualDimensions ? fitCanvasNodeToMedia(node, record.width, record.height) : node;
    const { freeResize: _freeResize, ...previousMetadata } = node.metadata || {};
    return reconcileCanvasImagePrimary({
        ...fitted,
        metadata: {
            ...previousMetadata,
            selectedGenerationCardId: undefined,
            errorDetails: undefined,
            cloudRestoreWarning: undefined,
            ...historyPrompt,
            // The cloud key is the durable original. A history fallback may be
            // the same task's owner URL; persist the key's canonical address so
            // saving never interprets this selection as replacement bytes.
            content: canvasCloudMediaContentPathForStorageKey(record.storageKey)
                || (record.storageKey && (url.startsWith("blob:") || url.startsWith("qiguang:")) ? undefined : url || undefined),
            storageKey: record.storageKey,
            naturalWidth: record.width,
            naturalHeight: record.height,
            bytes: record.bytes,
            mimeType: record.mimeType,
            durationMs: record.durationMs,
            primaryImageId: undefined,
            latestGeneratedPrimaryTaskId: undefined,
            generationHistoryRecordId: record.id,
            ...((node.type === "image" || node.type === "video") ? { freeResize: false } : {}),
            status: node.metadata?.status === "loading" || (node.metadata?.status === "error" && Boolean(node.metadata.imageTaskId || node.metadata.videoTaskId || node.metadata.audioTaskId)) ? node.metadata.status : "success",
        },
    });
}

function isPositive(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function nextNodeHistoryCopyPosition(anchor: Position, nodes: CanvasNodeData[]): Position {
    const position = { ...anchor };
    // A small diagonal stagger keeps each repeated copy visible without pushing it offscreen.
    while (nodes.some((node) => Math.abs(node.position.x - position.x) < 24 && Math.abs(node.position.y - position.y) < 24)) {
        position.x += 32;
        position.y += 32;
    }
    return position;
}

export function createNodeHistoryCopy(source: CanvasNodeData, record: GenerationHistoryRecord, url: string, id: string, position: Position): CanvasNodeData {
    const selected = applyNodeHistoryResult(source, record, url);
    const copy = cloneCanvasNodeForUser(selected, id);
    return { ...copy, position };
}

type HistoryRecorder = (input: GenerationHistoryInput) => Promise<GenerationHistoryRecord | null>;

export function compactRecordedImageSlots(node: CanvasNodeData): CanvasNodeData {
    const metadata = node.metadata;
    if (!metadata?.images?.length || metadata.imageTaskId) return node;
    const images = metadata.images.filter((image) => !image.generationHistoryRecordId);
    return { ...node, metadata: { ...metadata, images: images.length ? images : undefined, primaryImageId: images.some((image) => image.id === metadata.primaryImageId) ? metadata.primaryImageId : undefined } };
}

// Batch only the index migration; original media is never opened here.
export async function adoptNodesGenerationHistory(nodes: CanvasNodeData[], record: (inputs: GenerationHistoryInput[]) => Promise<(GenerationHistoryRecord | null)[]>, projectId: string): Promise<CanvasNodeData[]> {
    const inputs: GenerationHistoryInput[] = [];
    const identities = nodes.map(node => {
        const metadata = node.metadata;
        const keys: string[] = [];
        if (!metadata || !["image", "video", "audio"].includes(node.type)) return keys;
        const seen = new Set<string>();
        const outputs = canvasNodeHistoryMediaOutputs(node).filter(output => output === metadata || output.status === "success");
        for (const output of outputs) {
            const identity = output.storageKey || output.content;
            if (!identity || seen.has(identity)) continue;
            // A local copy is an independent visible snapshot. Keep it receipt-free until its
            // media changes or a new generation explicitly attaches its own receipt.
            if (!output.generationHistoryRecordId && metadata.generationHistoryDetachedIdentity === identity) continue;
            seen.add(identity); keys.push(identity);
            inputs.push({ id: output.generationHistoryRecordId, status: "success", kind: node.type as "image" | "video" | "audio", origin: metadata.model ? "ai" : "upload", source: "canvas", canvasNodeId: canvasNodeHistoryKey(projectId, node.id), title: node.title, prompt: metadata.prompt, model: metadata.model, storageKey: output.storageKey, fallbackUrl: output.content, width: output.naturalWidth, height: output.naturalHeight, bytes: output.bytes, mimeType: output.mimeType, durationMs: "durationMs" in output ? output.durationMs : undefined });
        }
        return keys;
    });
    if (!inputs.length) return nodes;
    const results = await record(inputs);
    if (results.length !== inputs.length) throw new Error("历史整理结果不完整");
    let offset = 0;
    return nodes.map((node, index) => {
        const recorded = new Map(identities[index].map(identity => [identity, results[offset++]] as const));
        return applyAdoptedNodeHistory(node, recorded);
    });
}

export async function adoptNodeGenerationHistory(node: CanvasNodeData, record: HistoryRecorder, projectId: string): Promise<CanvasNodeData> {
    if (node.type === "text") {
        const text = node.metadata?.content;
        if (!text?.trim()) return node;
        if (!node.metadata?.generationHistoryRecordId && node.metadata?.generationHistoryDetachedIdentity === text) return node;
        const historyRecord = await record({
            id: node.metadata?.generationHistoryText === text ? node.metadata?.generationHistoryRecordId : undefined,
            status: "success",
            kind: "text",
            origin: node.metadata?.model ? "ai" : "upload",
            source: "canvas",
            canvasNodeId: canvasNodeHistoryKey(projectId, node.id),
            migrationIdentity: node.metadata?.generationHistoryText === text && node.metadata?.generationHistoryRecordId ? undefined : `legacy-canvas:${projectId}:${node.id}:text:current`,
            title: node.title,
            prompt: node.metadata?.prompt,
            model: node.metadata?.model,
            text,
        });
        if (!historyRecord) return node;
        return {
            ...node,
            metadata: {
                ...node.metadata,
                generationHistoryRecordId: historyRecord.id,
                generationHistoryText: text,
                texts: node.metadata?.texts?.map((item) => item.id === node.metadata?.primaryTextId ? { ...item, generationHistoryRecordId: historyRecord.id, generationHistoryText: text } : item),
            },
        };
    }
    return (await adoptNodesGenerationHistory([node], inputs => Promise.all(inputs.map(record)), projectId))[0];
}

/** Snapshot only this operation's source identity, never positions or viewport. */
export function canvasNodePreservationIdentity(node: CanvasNodeData): string {
    const metadata = node.metadata;
    const primary = metadata?.images?.find(image => image.id === metadata.primaryImageId);
    const selectedMedia = primary?.storageKey || primary?.content || metadata?.storageKey || metadata?.content;
    return JSON.stringify([node.type, selectedMedia, metadata?.primaryTextId,
        metadata?.selectedGenerationCardId, metadata?.imageTaskId, metadata?.videoTaskId,
        // Registering a receipt or removing empty temporary slots is not a user
        // media change. Compare actual outputs, without duplicate display aliases.
        node.type === "text" ? metadata?.content : [...new Set(canvasNodeHistoryMediaOutputs(node)
            .map(output => output.storageKey || output.content).filter(Boolean))].sort()]);
}

export type CanvasNodeHistoryPreflightEntry = {
    sourceIdentity: string;
    promise: Promise<CanvasNodeData>;
};

/** One node/source pair owns one preservation promise. A second caller waits
 * for that exact work instead of turning normal overlap into a user error. */
export function runCanvasNodeHistoryPreflight(
    pending: Map<string, CanvasNodeHistoryPreflightEntry>,
    node: CanvasNodeData,
    execute: () => Promise<CanvasNodeData>,
    scopeIdentity = "",
): Promise<CanvasNodeData> {
    const pendingKey = JSON.stringify([scopeIdentity, node.id]);
    const sourceIdentity = canvasNodePreservationIdentity(node);
    const existing = pending.get(pendingKey);
    if (existing) {
        if (existing.sourceIdentity === sourceIdentity) return existing.promise;
        return existing.promise.then(
            () => runCanvasNodeHistoryPreflight(pending, node, execute, scopeIdentity),
            () => runCanvasNodeHistoryPreflight(pending, node, execute, scopeIdentity),
        );
    }

    let entry: CanvasNodeHistoryPreflightEntry;
    const promise = Promise.resolve().then(execute).finally(() => {
        if (pending.get(pendingKey) === entry) pending.delete(pendingKey);
    });
    entry = { sourceIdentity, promise };
    pending.set(pendingKey, entry);
    return promise;
}

/** Preserve the actual source independently of a stale history receipt. The
 * existing record is never rewritten; content identity makes a fresh adoption
 * repeatable. Storage failures and source changes still propagate. */
export async function adoptNodeGenerationHistoryFromSource(
    node: CanvasNodeData,
    record: HistoryRecorder,
    projectId: string,
    isCurrent: () => boolean,
    readCurrent: () => CanvasNodeData | undefined,
) {
    const sourceIdentity = canvasNodePreservationIdentity(node);
    const currentNode = () => {
        const current = readCurrent();
        if (!isCurrent() || !current || canvasNodePreservationIdentity(current) !== sourceIdentity)
            throw Object.assign(new Error("素材已变化，请重新点击生成"), { code: "HISTORY_SOURCE_CHANGED" });
        return current;
    };
    const preserve = async (input: GenerationHistoryInput) => {
        currentNode();
        try {
            const result = await record(input);
            currentNode();
            return result;
        }
        catch (error) {
            if (!input.id || !error || typeof error !== "object" || (error as { code?: unknown }).code !== "HISTORY_IDENTITY_CONFLICT") throw error;
            currentNode();
            const { id: _staleReceipt, ...source } = input;
            const result = await record(source);
            currentNode();
            return result;
        }
    };
    const result = await adoptNodeGenerationHistory(currentNode(), preserve, projectId);
    currentNode();
    return result;
}

function applyAdoptedNodeHistory(node: CanvasNodeData, recorded: Map<string, GenerationHistoryRecord | null>): CanvasNodeData {
    const metadata = node.metadata;
    if (!metadata) return node;
    if (!metadata.images?.length) {
        const identity = metadata.storageKey || metadata.content || "";
        if (!recorded.has(identity)) return node;
        const currentRecord = recorded.get(identity);
        return { ...node, metadata: { ...metadata, generationHistoryRecordId: currentRecord?.id } };
    }
    // Interrupted legacy batches may have a successful slot without a top-level preview.
    // Promote an accepted output before compacting; a tombstone must stay deleted.
    const accepted = metadata.images.filter((image) => (image.storageKey || image.content) && recorded.get(image.storageKey || image.content!));
    const primary = !metadata.content && !metadata.storageKey ? accepted.find((image) => image.id === metadata.primaryImageId) || accepted[0] : undefined;
    const nextMetadata = primary
        ? {
              ...metadata,
              content: primary.content,
              storageKey: primary.storageKey,
              naturalWidth: primary.naturalWidth,
              naturalHeight: primary.naturalHeight,
              bytes: primary.bytes,
              mimeType: primary.mimeType,
          }
        : metadata;
    const images = metadata.images.flatMap((image) => {
        const identity = image.storageKey || image.content;
        if (!identity || !recorded.has(identity)) return [image];
        const result = recorded.get(identity);
        return metadata.imageTaskId && result ? [{ ...image, generationHistoryRecordId: result.id }] : [];
    });
    const currentIdentity = nextMetadata.storageKey || nextMetadata.content || "";
    const currentRecord = recorded.get(currentIdentity);
    return { ...node, metadata: { ...nextMetadata, ...(recorded.has(currentIdentity) ? { generationHistoryRecordId: currentRecord?.id } : {}), images: images.length ? images : undefined, primaryImageId: images.some((image) => image.id === metadata.primaryImageId) ? metadata.primaryImageId : undefined } };
}
