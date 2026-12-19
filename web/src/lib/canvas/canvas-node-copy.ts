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
    storageKey?: string;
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
    "sourceVideoStorageKey",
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
export function cloneCanvasNodeForUser(
    source: CanvasNodeData,
    targetId = source.id,
    options?: { preserveGroupId?: boolean; idMap?: ReadonlyMap<string, string> },
): CanvasNodeData {
    const copy = structuredClone(source);
    copy.id = targetId;
    const metadata = copy.metadata;
    if (!metadata) return copy;
    if (options?.idMap || targetId !== source.id) {
        if (metadata.promptDocument) metadata.promptDocument = remapPromptDocumentReferences(metadata.promptDocument, source.id, targetId, options?.idMap);
        if (metadata.composerDocument) metadata.composerDocument = remapPromptDocumentReferences(metadata.composerDocument, source.id, targetId, options?.idMap);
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
    if (!options?.preserveGroupId) delete metadata.groupId;
    else if (metadata.groupId && options.idMap) metadata.groupId = options.idMap.get(metadata.groupId);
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

function remapPromptDocumentReferences(
    document: CanvasNodeMetadata["promptDocument"],
    fromNodeId: string,
    toNodeId: string,
    idMap?: ReadonlyMap<string, string>,
) {
    const resolveTarget = (nodeId: string) => idMap?.get(nodeId) ?? (nodeId === fromNodeId ? toNodeId : nodeId);
    if (!document?.parts.some((part) => part.type === "reference" && resolveTarget(part.nodeId) !== part.nodeId)) return document;
    return {
        ...document,
        parts: document.parts.map((part) => (part.type === "reference" ? { ...part, nodeId: resolveTarget(part.nodeId) } : part)),
    };
}

function normalizeImageMime(raw?: string) {
    const clean = raw?.split(";")[0].trim().toLowerCase() || "";
    return clean === "image/jpg" ? "image/jpeg" : clean;
}

async function convertImageBlobToPng(blob: Blob): Promise<Blob> {
    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
        const bitmap = await createImageBitmap(blob);
        try {
            const canvas = new OffscreenCanvas(Math.max(1, bitmap.width), Math.max(1, bitmap.height));
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("CANVAS_2D_UNAVAILABLE");
            ctx.drawImage(bitmap, 0, 0);
            return await canvas.convertToBlob({ type: "image/png" });
        } finally {
            bitmap.close();
        }
    }
    if (typeof document === "undefined" || typeof Image === "undefined") {
        throw new Error("IMAGE_PNG_TRANSCODE_UNAVAILABLE");
    }
    const url = URL.createObjectURL(blob);
    try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error("IMAGE_DECODE_FAILED"));
            el.src = url;
        });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, img.naturalWidth || img.width);
        canvas.height = Math.max(1, img.naturalHeight || img.height);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("CANVAS_2D_UNAVAILABLE");
        ctx.drawImage(img, 0, 0);
        return await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("PNG_ENCODE_FAILED"))), "image/png");
        });
    } finally {
        URL.revokeObjectURL(url);
    }
}

// External image copy contains only the original bytes, never a canvas packet.
// Desktop writes native OS clipboard directly (with PNG fallback for WebP/AVIF/SVG).
export async function copyCanvasImageToSystemClipboard(input: CanvasImageClipboardInput, runtime?: ImageClipboardRuntime): Promise<CanvasImageClipboardOutcome> {
    const mime = normalizeImageMime(input.mimeType);
    if (!mime.startsWith("image/")) return "format-unknown";

    const desktopWriteImage = !runtime && typeof window !== "undefined" ? window.desktopApi?.writeClipboardImage : undefined;
    if (typeof desktopWriteImage === "function") {
        let blob: Blob | null = null;
        try {
            blob = await input.readOriginal();
        } catch {
            return "source-unavailable";
        }
        if (!blob || !blob.size) return "source-unavailable";
        const blobMime = normalizeImageMime(blob.type);
        if (blobMime && blobMime !== mime) return "source-unavailable";
        input.onOriginalReady?.();
        try {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const originFields = input.storageKey ? { storageKey: input.storageKey } : {};
            const direct = await desktopWriteImage({ bytes, mimeType: mime, ...originFields });
            if (direct?.ok) return "copied";
            const typedSource = blobMime ? blob : blob.slice(0, blob.size, mime);
            const pngBlob = await convertImageBlobToPng(typedSource);
            const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
            const fallback = await desktopWriteImage({ bytes: pngBytes, mimeType: "image/png", ...originFields });
            return fallback?.ok ? "copied" : "write-failed";
        } catch {
            return "write-failed";
        }
    }

    let active: ImageClipboardRuntime;
    try { active = runtime || browserImageClipboardRuntime(); }
    catch { return "clipboard-unavailable"; }

    const directSupported = active.supports(mime);
    const canTranscodePng = !runtime && active.supports("image/png") && (typeof createImageBitmap === "function" || typeof document !== "undefined");
    if (!directSupported && !canTranscodePng) return "unsupported";

    const targetMime = directSupported ? mime : "image/png";
    let sourceFailed = false;
    const source = Promise.resolve().then(input.readOriginal).then(async (blob) => {
        const blobMime = normalizeImageMime(blob?.type);
        if (!blob || !blob.size || (blobMime && blobMime !== mime)) throw new Error("IMAGE_CLIPBOARD_SOURCE_MISMATCH");
        input.onOriginalReady?.();
        const typedBlob = blobMime ? blob : blob.slice(0, blob.size, mime);
        return directSupported ? typedBlob : await convertImageBlobToPng(typedBlob);
    });
    // Consume source failure even when the platform refuses the item synchronously.
    const readable = source.then(() => true, () => { sourceFailed = true; return false; });
    let write: Promise<void>;
    try { write = Promise.resolve(active.write([active.createItem({ [targetMime]: source })])); }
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
