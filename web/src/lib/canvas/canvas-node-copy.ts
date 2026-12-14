import type { CanvasConnection, CanvasNodeData, CanvasNodeMetadata, Position } from "@/types/canvas";

type CanvasNodeCopyOptions = {
    id: string;
    position: Position;
    connectionId: (index: number) => string;
};

type ImageClipboardRuntime = {
    supports: (type: string) => boolean;
    createItem: (data: Record<string, Blob | Promise<Blob>>) => ClipboardItem;
    write: (items: ClipboardItem[]) => Promise<void>;
};

export type CanvasImageClipboardOutcome = "copied" | "source-unavailable" | "format-unknown" | "clipboard-unavailable" | "unsupported" | "permission-denied" | "write-failed";
export type CanvasImageClipboardInput = {
    mimeType?: string;
    readOriginal: () => Promise<Blob | null>;
    onOriginalReady?: () => void;
};

const copyOnlyMetadataKeys = new Set<keyof CanvasNodeMetadata>([
    "content",
    "scenePlan",
    "scenePlanOutputId",
    "composerContent",
    "composerDocument",
    "generationPrompt",
    "promptDocument",
    "status",
    "errorDetails",
    "naturalWidth",
    "naturalHeight",
    "images", "retainedMedia",
    "primaryImageId",
    "imageSwapFaceSourceId",
    "storageKey",
    "mimeType",
    "bytes",
    "durationMs",
    "generationBilling",
    "generationRunId", "generationCards", "selectedGenerationCardId", "deletedGenerationCardIds",
    "imageTaskId",
    "videoTaskId",
    "audioTaskId",
    "videoTaskProvider",
    "taskReviewRequired",
    "imageTaskRecoveryBlocked",
    "references",
    "texts",
    "primaryTextId",
    "generationHistoryRecordId",
    "generationHistoryText",
    "generationHistoryDetachedIdentity",
    "groupId",
]);

// A user-created duplicate retains the visible result and editable inputs, but starts as an
// independent snapshot. Reusing the source task/history identity would make a later cloud upload
// look like the source result changed underneath the same immutable receipt.
export function cloneCanvasNodeForUser(source: CanvasNodeData, targetId = source.id): CanvasNodeData {
    const copy = structuredClone(source);
    copy.id = targetId;
    const metadata = copy.metadata;
    if (!metadata) return copy;
    if (targetId !== source.id) {
        if (metadata.promptDocument) metadata.promptDocument = remapPromptDocumentNodeId(metadata.promptDocument, source.id, targetId);
        if (metadata.composerDocument) metadata.composerDocument = remapPromptDocumentNodeId(metadata.composerDocument, source.id, targetId);
    }
    delete metadata.scenePlanOutputId;
    delete metadata.generationBilling;
    delete metadata.generationRunId;
    delete metadata.generationCards;
    delete metadata.selectedGenerationCardId;
    delete metadata.deletedGenerationCardIds;
    delete metadata.imageTaskId;
    delete metadata.videoTaskId;
    delete metadata.audioTaskId;
    delete metadata.audioCloneConsentConfirmed;
    delete metadata.videoTaskProvider;
    delete metadata.taskReviewRequired;
    delete metadata.imageTaskRecoveryBlocked;
    delete metadata.errorDetails;
    delete metadata.generationHistoryRecordId;
    delete metadata.generationHistoryText;
    metadata.generationHistoryDetachedIdentity = metadata.storageKey || metadata.content;
    delete metadata.images;
    delete metadata.retainedMedia;
    delete metadata.primaryImageId;
    delete metadata.texts;
    delete metadata.primaryTextId;
    delete metadata.groupId;
    metadata.status = metadata.content || metadata.storageKey ? "success" : "idle";
    return copy;
}

// The explicit template-copy action omits media; ordinary Ctrl+C uses cloneCanvasNodeForUser.
export function cloneCanvasNodeForClipboard(source: CanvasNodeData): CanvasNodeData {
    const copy = structuredClone(source);
    if (!copy.metadata) return copy;
    copyOnlyMetadataKeys.forEach((key) => delete copy.metadata![key]);
    copy.metadata.status = "idle";
    return copy;
}

export function createCanvasNodeCopyWithConnections(source: CanvasNodeData, connections: CanvasConnection[], options: CanvasNodeCopyOptions) {
    const node = { ...cloneCanvasNodeForUser(source, options.id), position: options.position };
    const copiedConnections = connections
        .filter((connection) => connection.fromNodeId === source.id || connection.toNodeId === source.id)
        .map((connection, index) => ({
            ...connection,
            id: options.connectionId(index),
            fromNodeId: connection.fromNodeId === source.id ? options.id : connection.fromNodeId,
            toNodeId: connection.toNodeId === source.id ? options.id : connection.toNodeId,
        }));
    return { node, connections: copiedConnections };
}

function remapPromptDocumentNodeId(document: CanvasNodeMetadata["promptDocument"], fromNodeId: string, toNodeId: string) {
    if (!document?.parts.some((part) => part.type === "reference" && part.nodeId === fromNodeId)) return document;
    return {
        ...document,
        parts: document.parts.map((part) => (part.type === "reference" && part.nodeId === fromNodeId ? { ...part, nodeId: toNodeId } : part)),
    };
}

// External image copy contains only the original bytes, never a canvas packet.
// Start the write during the gesture; unsupported formats are never converted.
export function copyCanvasImageToSystemClipboard(input: CanvasImageClipboardInput, runtime?: ImageClipboardRuntime): Promise<CanvasImageClipboardOutcome> {
    let active: ImageClipboardRuntime;
    try { active = runtime || browserImageClipboardRuntime(); }
    catch { return Promise.resolve("clipboard-unavailable"); }
    const mime = input.mimeType?.split(";")[0].trim().toLowerCase();
    if (!mime?.startsWith("image/")) return Promise.resolve("format-unknown");
    if (!active.supports(mime)) return Promise.resolve("unsupported");
    let sourceFailed = false;
    const source = Promise.resolve().then(input.readOriginal).then(blob => {
        if (!blob || blob.type !== mime) throw new Error("IMAGE_CLIPBOARD_SOURCE_MISMATCH");
        input.onOriginalReady?.();
        return blob;
    });
    // Consume source failure even when the platform refuses the item synchronously.
    const readable = source.then(() => true, () => { sourceFailed = true; return false; });
    let write: Promise<void>;
    try { write = Promise.resolve(active.write([active.createItem({ [mime]: source })])); }
    catch (error) { write = Promise.reject(error); }
    return write.then(async () => {
        if (!await readable) return "source-unavailable";
        return "copied";
    }, error => {
        if (sourceFailed) return "source-unavailable";
        return error && typeof error === "object" && error.name === "NotAllowedError"
            ? "permission-denied" : "write-failed";
    });
}

function browserImageClipboardRuntime(): ImageClipboardRuntime {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("IMAGE_CLIPBOARD_UNAVAILABLE");
    return {
        supports: type => typeof ClipboardItem.supports === "function" ? ClipboardItem.supports(type) : type === "image/png",
        createItem: data => new ClipboardItem(data),
        write: items => navigator.clipboard.write(items),
    };
}
