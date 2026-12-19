import { nanoid } from "nanoid";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import type { ImageCropRect, ImageSplitParams, ImageUpscaleParams } from "@/lib/canvas/canvas-image-data";
import type { createCanvasDocumentEditor } from "@/lib/canvas/canvas-document-editor";
import { imageMetadata } from "@/lib/canvas/canvas-node-factory";
import { fitCanvasNodeToMedia } from "@/lib/canvas/canvas-node-size";
import { canvasNodeHistoryKey } from "@/lib/canvas/canvas-node-history";
import type { AnnotationExport } from "@/lib/canvas/image-annotation";
import type { LocalImageTransform } from "@/lib/canvas/canvas-local-image-result";
import { openCanvasImageEditContext, prepareCanvasImageEdit, startCanvasLocalImageResult } from "@/services/canvas-local-image-results";
import type { CanvasNodeData } from "@/types/canvas";

export type ImageToolRequest =
    | { kind: "crop"; params: ImageCropRect }
    | { kind: "split"; params: ImageSplitParams }
    | { kind: "upscale"; params: ImageUpscaleParams }
    | { kind: "annotate"; params: AnnotationExport };
type SavedPiece = { node: CanvasNodeData; row: number; column: number };
type Runtime = {
    projectId: string;
    scope: string;
    onCreated?: (nodes: CanvasNodeData[]) => void;
    waitForCommit?: (signal: AbortSignal) => Promise<void>;
    signal: AbortSignal;
    canEdit: () => boolean;
    editor: ReturnType<typeof createCanvasDocumentEditor>;
};

function transforms(request: ImageToolRequest): { row: number; column: number; transform: LocalImageTransform }[] {
    if (request.kind === "annotate") {
        if (!request.params.revision || !request.params.document || !request.params.coordinates?.width || !request.params.coordinates?.height) throw new Error("标注编辑内容不完整，请重新确认；草稿仍保留");
        return [{ row: 0, column: 0, transform: { kind: "annotate", document: request.params.document, coordinates: request.params.coordinates } }];
    }
    if (request.kind === "crop") return [{ row: 0, column: 0, transform: { kind: "crop", crop: request.params } }];
    if (request.kind === "upscale") return [{ row: 0, column: 0, transform: { kind: "upscale", params: request.params } }];
    const cuts = (values: number[] | undefined, count: number) => [0, ...new Set(values?.length ? values.filter(value => Number.isFinite(value) && value > 0 && value < 1).sort((a, b) => a - b) : Array.from({ length: Math.max(0, count - 1) }, (_, i) => (i + 1) / count)), 1];
    const xs = cuts(request.params.verticalLines, request.params.columns), ys = cuts(request.params.horizontalLines, request.params.rows);
    return ys.slice(0, -1).flatMap((y, row) => xs.slice(0, -1).map((x, column) => ({ row, column, transform: { kind: "crop" as const, split: true, crop: { x, y, width: xs[column + 1] - x, height: ys[row + 1] - y } } })));
}

/** The dialog owns preparation; accepted immutable images own later exports. */
export function createCanvasLocalImageTools(runtime: Runtime) {
    const incomplete = new Map<string, { key: string; pieces: Map<number, SavedPiece> }>();
    runtime.signal.addEventListener("abort", () => incomplete.clear(), { once: true });
    return async (source: CanvasNodeData, request: ImageToolRequest, signal: AbortSignal, originalSource = source) => {
        const controller = new AbortController(), cancel = () => controller.abort();
        const validSource = () => {
            const current = runtime.editor.read().nodes.find(node => node.id === originalSource.id);
            const sameMedia = originalSource.metadata?.storageKey ? current?.metadata?.storageKey === originalSource.metadata.storageKey
                : !current?.metadata?.storageKey && current?.metadata?.content === originalSource.metadata?.content;
            return current?.type === originalSource.type && sameMedia ? current : undefined;
        };
        const assertActive = () => {
            if (!runtime.canEdit() || !validSource() || signal.aborted || runtime.signal.aborted) cancel();
            controller.signal.throwIfAborted();
        };
        const unsubscribe = runtime.editor.subscribe(() => { if (!runtime.canEdit() || !validSource()) cancel(); });
        signal.addEventListener("abort", cancel, { once: true }); runtime.signal.addEventListener("abort", cancel, { once: true });
        const batchId = `${originalSource.id}:${request.kind}`;
        try {
            assertActive();
            const key = JSON.stringify([originalSource.metadata?.storageKey || originalSource.metadata?.content, request.kind, request.kind === "annotate" ? request.params.revision : request.params]);
            const previous = incomplete.get(batchId), batch = previous?.key === key ? previous : { key, pieces: new Map<number, SavedPiece>() };
            incomplete.set(batchId, batch);
            const allPieces = transforms(request);
            const sharedEditContext = allPieces.length > 1
                ? await openCanvasImageEditContext(originalSource, runtime.scope, controller.signal)
                : undefined;
            try {
                for (const [index, piece] of allPieces.entries()) {
                    assertActive();
                    if (batch.pieces.has(index)) continue;
                    const id = nanoid();
                    const title = request.kind === "split" ? `${source.title || "图片"} · ${piece.row + 1}行${piece.column + 1}列` : request.kind === "crop" ? "裁剪图片" : request.kind === "upscale" ? "放大图片" : "标注图片";
                    const { image, historyId } = await prepareCanvasImageEdit(originalSource, runtime.scope, piece.transform,
                        { source: "canvas-local-image", canvasNodeId: canvasNodeHistoryKey(runtime.projectId, id), title }, controller.signal, sharedEditContext);
                    const fitted = fitCanvasNodeToMedia({ ...NODE_DEFAULT_SIZE.image, position: { x: 0, y: 0 } }, image.width, image.height);
                    batch.pieces.set(index, { ...piece, node: { width: fitted.width, height: fitted.height, id, type: "image", title, position: { x: 0, y: 0 },
                        metadata: { ...imageMetadata(image), generationHistoryRecordId: historyId, prompt: source.metadata?.prompt } } });
                }
            } finally {
                sharedEditContext?.release();
            }
            await runtime.waitForCommit?.(controller.signal);
            assertActive();
            const current = validSource()!;
            const colWidths = new Map<number, number>();
            const rowHeights = new Map<number, number>();
            for (const { node, row, column } of batch.pieces.values()) {
                colWidths.set(column, Math.max(colWidths.get(column) || 0, node.width));
                rowHeights.set(row, Math.max(rowHeights.get(row) || 0, node.height));
            }
            const colOffsets = new Map<number, number>();
            let curX = 0;
            for (const col of [...colWidths.keys()].sort((a, b) => a - b)) {
                colOffsets.set(col, curX);
                curX += colWidths.get(col)! + 16;
            }
            const rowOffsets = new Map<number, number>();
            let curY = 0;
            for (const row of [...rowHeights.keys()].sort((a, b) => a - b)) {
                rowOffsets.set(row, curY);
                curY += rowHeights.get(row)! + 16;
            }
            const children = [...batch.pieces.values()].map(({ node, row, column }) => ({ ...node,
                position: { x: current.position.x + current.width + 96 + (colOffsets.get(column) || 0), y: current.position.y + (rowOffsets.get(row) || 0) } }));
            runtime.editor.command(() => {
                assertActive();
                runtime.editor.update("nodes", nodes => [...nodes, ...children]);
                runtime.editor.update("connections", edges => [...edges, ...children.map(child => ({ id: nanoid(), fromNodeId: originalSource.id, toNodeId: child.id }))]);
            });
            runtime.onCreated?.(children);
            children.forEach(child => startCanvasLocalImageResult(child.metadata?.storageKey));
            incomplete.delete(batchId);
            return children.map(child => child.id);
        } finally {
            unsubscribe(); signal.removeEventListener("abort", cancel); runtime.signal.removeEventListener("abort", cancel);
            if (controller.signal.aborted) incomplete.delete(batchId);
        }
    };
}
