import type { CanvasNodeData, CanvasNodeMetadata, CanvasRetainedMedia } from "@/types/canvas";

type MediaReference = Pick<CanvasNodeMetadata, "storageKey" | "content" | "generationHistoryRecordId">;
export type CanvasMediaKind = "image" | "audio" | "video";
export function isCanvasMediaKind(kind: string): kind is CanvasMediaKind { return kind === "image" || kind === "audio" || kind === "video"; }

/** Only immutable platform task/result addresses are aliases. A receipt alone
 * cannot turn unrelated uploaded bytes into that task's result. */
export function canvasMediaResultIdentity(kind: CanvasMediaKind, image: MediaReference): string | undefined {
    let task: string[] | null = null;
    try {
        if (image.storageKey) {
            const cloud = /^(image|audio|video):cloud-media:([^:]+):([^:]+)$/u.exec(image.storageKey);
            if (!cloud || cloud[1] !== kind) return undefined;
            task = /^(?:file:)?task:([A-Za-z0-9_-]+):(0|[1-9]\d*)$/u.exec(decodeURIComponent(cloud[3]));
        } else {
            task = kind === "image" ? /^\/api\/v1\/images\/([A-Za-z0-9_-]+)\/content\?index=(0|[1-9]\d*)$/u.exec(image.content || "") : null;
            if (kind !== "image") {
                const media = /^\/api\/v1\/(videos|audios)\/([A-Za-z0-9_-]+)\/content$/u.exec(image.content || "");
                if (media?.[1] === `${kind}s`) task = [media[0], media[2], "0"];
            }
            if (!task) {
                const file = /^\/api\/v1\/media-files\/([^/?#]+)\/content$/u.exec(image.content || "");
                if (file) task = /^file:task:([A-Za-z0-9_-]+):(0|[1-9]\d*)$/u.exec(decodeURIComponent(file[1]));
            }
        }
    } catch { return undefined; }
    if (!task || !Number.isSafeInteger(Number(task[2]))) return undefined;
    const identity = `light:${task[1]}:${task[2]}`;
    return !image.generationHistoryRecordId || image.generationHistoryRecordId === identity ? identity : undefined;
}

export function sameCanvasMediaOutput(kind: CanvasMediaKind, a: MediaReference, b: MediaReference) {
    if (a.storageKey && b.storageKey && a.storageKey === b.storageKey) return true;
    if (!a.storageKey && !b.storageKey && a.content && a.content === b.content) return true;
    const identity = canvasMediaResultIdentity(kind, a);
    return Boolean(identity && identity === canvasMediaResultIdentity(kind, b));
}

export const canvasImageResultIdentity = (image: MediaReference) => canvasMediaResultIdentity("image", image);
export const sameCanvasImageOutput = (a: MediaReference, b: MediaReference) => sameCanvasMediaOutput("image", a, b);

/** Keep previous originals in the existing document until history can catch up.
 * No disk/network work belongs on the next generation's submission path. */
export function retainCanvasMediaOutputs(before: CanvasNodeData, requested: CanvasNodeData, next: CanvasNodeData, createId: () => string, preserveCurrent = false): CanvasNodeData {
    const kind = next.type;
    if (!isCanvasMediaKind(kind) || before.type !== kind || requested.type !== kind) return next;
    const present = canvasNodeHistoryMediaOutputs({ ...next, metadata: { ...next.metadata, retainedMedia: undefined } });
    const retained: CanvasRetainedMedia[] = [];
    for (const node of [before, requested, next]) {
        for (const output of canvasNodeHistoryMediaOutputs(node)) {
            if ((!output.storageKey && !output.content) || (output !== node.metadata && output.status !== "success")) continue;
            if (retained.some(value => sameCanvasMediaOutput(kind, output, value))) continue;
            const wasRetained = node.metadata?.retainedMedia?.includes(output as CanvasRetainedMedia);
            if (!preserveCurrent && !wasRetained && present.some(value => sameCanvasMediaOutput(kind, output, value))) continue;
            const prior = output as Partial<CanvasRetainedMedia>;
            retained.push({ id: prior.id || createId(), status: "success", content: output.content, storageKey: output.storageKey,
                generationHistoryRecordId: output.generationHistoryRecordId, naturalWidth: output.naturalWidth, naturalHeight: output.naturalHeight,
                bytes: output.bytes, mimeType: output.mimeType, durationMs: "durationMs" in output ? output.durationMs : undefined,
                prompt: prior.prompt ?? node.metadata?.generationPrompt ?? node.metadata?.prompt, model: prior.model ?? node.metadata?.model });
        }
    }
    if (!retained.length && !next.metadata?.retainedMedia?.length) return next;
    return { ...next, metadata: { ...next.metadata, retainedMedia: retained.length ? retained : undefined } };
}

export function hasDanglingCanvasImagePrimary(node: CanvasNodeData): boolean {
    const metadata = node.metadata;
    return node.type === "image" && typeof metadata?.primaryImageId === "string" && metadata.primaryImageId.length > 0
        && (metadata.images === undefined || Array.isArray(metadata.images))
        && !metadata.images?.some(image => image.id === metadata.primaryImageId);
}

/** Repair proven aliases or a stale selection marker, never choose another
 * image. The top-level original survives history compaction independently. */
export function reconcileCanvasImagePrimary(node: CanvasNodeData): CanvasNodeData {
    if (node.type !== "image" || !node.metadata) return node;
    const metadata = node.metadata;
    const selected = metadata.images?.find(image => image.id === metadata.primaryImageId);
    if (selected && !sameCanvasImageOutput(metadata, selected)) return node;
    const primary = metadata.images?.find(image => image.status === "success" && image.storageKey && sameCanvasImageOutput(metadata, image));
    if (!primary) {
        if (hasDanglingCanvasImagePrimary(node) && (metadata.storageKey || canvasImageResultIdentity(metadata))) {
            return { ...node, metadata: { ...metadata, primaryImageId: undefined } };
        }
        return node;
    }
    if (metadata.storageKey === primary.storageKey && metadata.primaryImageId === primary.id
        && metadata.generationHistoryRecordId === primary.generationHistoryRecordId) return node;
    return { ...node, metadata: { ...metadata, storageKey: primary.storageKey, content: primary.content,
        primaryImageId: primary.id, generationHistoryRecordId: primary.generationHistoryRecordId } };
}

/**
 * A restored image node can retain an old top-level history id after a newer
 * primary image has been selected. The primary slot owns the current media in
 * that case; treating the stale top-level id as current compares two unrelated
 * images and creates a false cloud-sync conflict.
 */
export function canvasNodeHistoryMediaOutputs(node: CanvasNodeData) {
    const metadata = node.metadata;
    if (!metadata || node.type === "text") return [];
    const primary = metadata.images?.find(image => image.id === metadata.primaryImageId)
        || (node.type === "image" ? metadata.images?.find(image => sameCanvasImageOutput(metadata, image)) : undefined);
    const primaryOwnsCurrentMedia = Boolean(
        primary?.generationHistoryRecordId
        && (primary.storageKey || primary.content)
        && primary.generationHistoryRecordId !== metadata.generationHistoryRecordId,
    );
    // A distinct retained original is still an output, not a stale alias.
    const sameMedia = node.type === "image" && primary && sameCanvasImageOutput(metadata, primary) || (primary?.storageKey && metadata.storageKey
        ? primary.storageKey === metadata.storageKey
        : Boolean(primary?.content && primary.content === metadata.content));
    return [...((primaryOwnsCurrentMedia || (node.type === "image" && primary?.storageKey)) && sameMedia ? [] : [metadata]), ...(metadata.images || []), ...(metadata.retainedMedia || [])];
}

export function canvasNodeUsesGenerationHistoryRecord(node: CanvasNodeData, recordId: string) {
    return (node.type === "text" && node.metadata?.generationHistoryRecordId === recordId)
        || canvasNodeHistoryMediaOutputs(node).some(output => output.generationHistoryRecordId === recordId)
        || node.metadata?.texts?.some(text => text.generationHistoryRecordId === recordId) === true;
}

// Attaching a previously persisted output must wake registration even when no
// history row changed. Positions, sizes, selection and prompt typing are absent.
export function canvasHistoryReferenceSignature(nodes: readonly CanvasNodeData[]) {
    return JSON.stringify(nodes.flatMap(node => {
        const ids = new Set([
            ...(node.type === "text" ? [node.metadata?.generationHistoryRecordId] : canvasNodeHistoryMediaOutputs(node).map(output => output.generationHistoryRecordId)),
            ...(node.metadata?.texts || []).map(output => output.generationHistoryRecordId),
        ].filter((id): id is string => Boolean(id)));
        return ids.size ? [[node.id, [...ids].sort()]] : [];
    }).sort(([a], [b]) => String(a).localeCompare(String(b))));
}
