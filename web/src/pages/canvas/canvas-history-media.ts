import { readCanvasOriginalMetadata } from "@/services/canvas-original-read";
import { restoreCanvasMissingImage } from "@/services/canvas-cloud-missing-media";
import { getMediaBlob, readMediaMeta } from "@/services/file-storage";
import { getImageBlob, readImageBlobMeta, readImageUrlMeta } from "@/services/image-storage";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import type { CanvasMediaOperations } from "./canvas-media-operation";
import { acquireCanvasMediaPreview, canvasMediaPreviewCacheKey } from "@/services/canvas-media-preview";
import { canvasImageTaskContentPath, canvasTaskPreviewDescriptorPath } from "@/services/canvas-media-preview-source";
import { readCanvasImageDimensions, readCanvasVideoDimensions, readCanvasTaskImageOriginal } from "@/services/api/canvas-media-preview";
import { acquireMediaOriginalFrame, acquireMediaPreviewDecoder, mediaPreviewOriginalFallback } from "@/services/media-preview-cache";

/** Existing node-bound receipts need no local re-adoption (cloud-only media may have no local blob). */
export function hasCanvasHistoryAssociation(source: CanvasNodeData, projectId: string, records: readonly GenerationHistoryRecord[]) {
    const key = JSON.stringify([projectId, source.id]);
    return records.some(record => record.kind === source.type && !record.detachedAt && record.canvasNodeIds?.includes(key)
        && (Boolean(record.storageKey && record.storageKey === source.metadata?.storageKey)
            || Boolean(record.fallbackUrl && record.fallbackUrl === source.metadata?.content)));
}

export type CanvasHistoryMediaDimensions = { width: number; height: number };

/** Reads only the selected record. A missing image may be restored into its existing local cache. */
export async function resolveCanvasHistoryMediaDimensions(record: GenerationHistoryRecord, scope: string, signal: AbortSignal): Promise<CanvasHistoryMediaDimensions | null> {
    if (record.kind !== "image" && record.kind !== "video") return null;
    const forceVideoRead = record.kind === "video" && record.source === "canvas-asset-save";
    if (!forceVideoRead && isPositive(record.width) && isPositive(record.height)) return { width: record.width, height: record.height };

    if (record.kind === "video") {
        const dimensions = await readCanvasVideoDimensions(record.storageKey, record.fallbackUrl, signal);
        if (dimensions !== undefined) return dimensions;
    }

    const descriptor = record.kind === "image" && record.fallbackUrl ? canvasTaskPreviewDescriptorPath(record.fallbackUrl) : undefined;
    if (descriptor) {
        const dimensions = await readCanvasImageDimensions(descriptor, signal);
        if (dimensions) return dimensions;
        // An unarchived result has no stored header yet; retain the existing fallback.
    }

    signal.throwIfAborted();
    let blob = record.storageKey ? await (record.kind === "image" ? getImageBlob(record.storageKey) : getMediaBlob(record.storageKey)) : null;
    signal.throwIfAborted();
    if (!blob && record.kind === "image" && record.storageKey && (await restoreCanvasMissingImage({ scope, storageKey: record.storageKey, signal }))) {
        blob = await getImageBlob(record.storageKey);
        signal.throwIfAborted();
    }
    const source = blob || record.fallbackUrl || "";
    if (!source) return null;
    const dimensions = record.kind === "image"
        ? await (source instanceof Blob ? readImageBlobMeta(source, { signal }) : readImageUrlMeta(source, { signal }))
        : await readMediaMeta(source, "video", signal);
    return isPositive(dimensions?.width) && isPositive(dimensions?.height) ? { width: dimensions.width, height: dimensions.height } : null;
}

type HistoryDocument = {
    read: () => { nodes: CanvasNodeData[] };
    subscribe: (listener: () => void) => () => void;
};

type CanvasHistoryResultPreparation = {
    source: CanvasNodeData;
    record: GenerationHistoryRecord;
    scope: string;
    documentEditor: HistoryDocument;
    mediaOperations: CanvasMediaOperations;
    apply: (record: GenerationHistoryRecord) => void;
    onUnavailable: (error?: unknown) => void;
    previewTier?: 320 | 1600;
    prepareDisplay?: (record: GenerationHistoryRecord, signal: AbortSignal) => Promise<CanvasHistoryMediaDimensions | null>;
    preserveSource?: () => Promise<unknown>;
    onPreservationError?: (error: unknown) => void;
    waitForCommit?: (signal: AbortSignal) => Promise<void>;
};

/**
 * Known dimensions never require an original read. Missing private video facts
 * come from the server; keep the current result while preparing one command.
 * The source object guard also cancels on
 * prompt, ratio, resize, undo, or Agent edits that replace the node.
 */
export function prepareCanvasHistoryResult({ source, record, scope, documentEditor, mediaOperations, apply, onUnavailable, preserveSource, onPreservationError, previewTier, prepareDisplay, waitForCommit }: CanvasHistoryResultPreparation) {
    if (mediaOperations.selection(source.id) === record.id) return;
    const needsFormat = record.kind === "image" && !record.mimeType?.startsWith("image/");
    const preparePreview = !prepareDisplay && previewTier && record.kind === "image";
    const hasStoredDimensions = isPositive(record.width) && isPositive(record.height);
    const needsDimensions = (record.kind === "video" || (!prepareDisplay && record.kind === "image")) && (!hasStoredDimensions || (record.kind === "video" && record.source === "canvas-asset-save"));
    if (!prepareDisplay && !preparePreview && !needsDimensions && !preserveSource && !needsFormat && !waitForCommit) return mediaOperations.begin(source).commit(() => apply(record));

    const controller = new AbortController();
    const operation = mediaOperations.begin(source, controller.signal, record.id);
    const isCurrentSource = () => documentEditor.read().nodes.find((node) => node.id === source.id) === source;
    const unsubscribe = documentEditor.subscribe(() => {
        if (!isCurrentSource()) controller.abort();
    });
    let preserving = Boolean(preserveSource);
    let releasePreview: (() => void) | undefined;
    void (async () => {
        // Retain the outgoing result's node association before replacing it.
        // This is a history fact, not another undo command or media download.
        if (preserveSource) await preserveSource();
        preserving = false;
        operation.assertActive();
        if (!isCurrentSource()) return;
        const format = needsFormat ? await readCanvasOriginalMetadata(record.storageKey, { kind: "image", content: record.fallbackUrl, scope, signal: operation.signal }) : null;
        const dimensions = needsDimensions ? await resolveCanvasHistoryMediaDimensions(record, scope, operation.signal) : null;
        if (needsDimensions && !dimensions) {
            if (isCurrentSource() && !operation.signal.aborted) onUnavailable();
            return;
        }
        if (preparePreview) {
            const previewSource = { scope, kind: "image" as const, storageKey: record.storageKey, fallback: record.fallbackUrl, previewKey: record.id, tier: previewTier };
            let handle = await acquireCanvasMediaPreview(previewSource, operation.signal, { restoreMissingImage: true });
            // Retain the established original fallback when a derivative is unavailable.
            // Archived, ready previews never take this full-file path.
            const originalPath = canvasImageTaskContentPath(record.fallbackUrl);
            if (!handle && originalPath && mediaPreviewOriginalFallback(canvasMediaPreviewCacheKey(previewSource))) {
                handle = await acquireMediaOriginalFrame(canvasMediaPreviewCacheKey({ scope, kind: "image", fallback: originalPath }),
                    signal => readCanvasTaskImageOriginal(originalPath, signal), operation.signal);
            }
            if (!handle?.url) throw new Error("PREVIEW_UNAVAILABLE");
            releasePreview = handle.release;
            const releaseDecoder = await acquireMediaPreviewDecoder(operation.signal);
            try {
                const decoded = await readImageUrlMeta(handle.url, { signal: operation.signal });
                if (!decoded) throw new Error("PREVIEW_DECODE_FAILED");
            } finally { releaseDecoder(); }
        }
        let preparedRecord = dimensions || format ? { ...record, ...dimensions, ...format } : record;
        if (prepareDisplay) {
            operation.trace("reading");
            const displayDimensions = await prepareDisplay(preparedRecord, operation.signal);
            if (displayDimensions && !(record.kind === "video" && isPositive(preparedRecord.width) && isPositive(preparedRecord.height))) preparedRecord = { ...preparedRecord, ...displayDimensions };
            operation.assertActive();
            operation.trace("ready");
        }
        await waitForCommit?.(operation.signal);
        operation.assertActive();
        if (!isCurrentSource()) return;
        operation.commit(() => apply(preparedRecord));
    })().catch((error) => {
        if (isCurrentSource() && !operation.signal.aborted) {
            operation.trace("failed");
            if (preserving && onPreservationError) onPreservationError(error);
            else onUnavailable(error);
        }
    })
        .finally(() => {
            unsubscribe();
            operation.dispose();
            releasePreview?.();
        });
}

export function canvasHistoryReadError(error?: unknown) {
    const status = error && typeof error === "object" && "status" in error ? Number(error.status) : undefined;
    if (status === 401 || status === 403) return "当前无法读取这条记录，请确认登录状态和访问权限后重试";
    if (status === 404 || status === 410) return "这条历史素材目前不可用，请刷新记录后重试";
    if (error instanceof TypeError) return "网络连接异常，未切换记录，请稍后重试";
    return "目标预览暂时无法读取，已保留原记录，请点击目标记录重试";
}

function isPositive(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}

