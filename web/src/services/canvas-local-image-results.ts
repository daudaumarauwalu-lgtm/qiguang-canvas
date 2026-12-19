import { nanoid } from "nanoid";
import type { CanvasNodeData } from "@/types/canvas";
import type { GenerationHistoryInput } from "@/types/generation-history";
import { decodeLocalImage, localImageDimensions, renderLocalImage } from "@/lib/canvas/canvas-local-image-render";
import type { LocalImageSource, LocalImageTransform } from "@/lib/canvas/canvas-local-image-result";
import { acquireCanvasMediaPreview } from "./canvas-media-preview";
import { getImageBlob, storeCanvasLocalImage } from "./image-storage";
import { getCanvasPageMedia } from "./canvas-page-persistence";

type History = Omit<GenerationHistoryInput, "id" | "storageKey" | "status" | "kind" | "origin">;
const historyFor = (history: History) => ({ ...history, id: `local-result-${nanoid()}`, status: "success", kind: "image" as const, origin: "upload" as const });

export type PreparedCanvasImageEditContext = {
    source: LocalImageSource;
    decoded: Awaited<ReturnType<typeof decodeLocalImage>>;
    release: () => void;
};

/** Decode the bounded 1600px preview once so multi-tile splits (up to 12x12) never decode the same source 144 times. */
export async function openCanvasImageEditContext(node: CanvasNodeData, scope: string, signal: AbortSignal): Promise<PreparedCanvasImageEditContext> {
    const source: LocalImageSource = { scope, storageKey: node.metadata?.storageKey, content: node.metadata?.content };
    if (!source.storageKey && !source.content) throw new Error("原图片尚未准备好，请稍后再试");
    if (source.storageKey) {
        source.content = source.content?.startsWith("blob:") || source.content?.startsWith("data:") || source.content?.startsWith("qiguang:") ? undefined : source.content;
        source.blob = getCanvasPageMedia(source.storageKey) || undefined;
    } else if (/^(blob:|data:|qiguang:)/i.test(source.content || "")) {
        source.blob = await (await fetch(source.content!, { signal })).blob();
        source.content = undefined;
    }
    let handle: Awaited<ReturnType<typeof acquireCanvasMediaPreview>> | undefined;
    try {
        handle = await acquireCanvasMediaPreview({ scope, kind: "image", storageKey: node.metadata?.storageKey, fallback: node.metadata?.content, tier: 1600 }, signal);
        if (!handle?.url) throw new Error("图片预览尚未就绪，请重试；编辑内容已保留");
        const blob = await (await fetch(handle.url, { signal })).blob();
        const decoded = await decodeLocalImage(blob, signal);
        let released = false;
        return {
            source,
            decoded,
            release: () => {
                if (released) return;
                released = true;
                decoded.release();
                handle?.release();
            },
        };
    } catch (error) {
        handle?.release();
        throw error;
    }
}

/** Only a bounded preview and the accepted edit must be ready to close a tool. */
export async function prepareCanvasImageEdit(
    node: CanvasNodeData,
    scope: string,
    transform: LocalImageTransform,
    history: History,
    signal: AbortSignal,
    sharedContext?: PreparedCanvasImageEditContext,
) {
    let ownedContext: PreparedCanvasImageEditContext | undefined;
    let stage = "preview";
    try {
        const ctx = sharedContext || (ownedContext = await openCanvasImageEditContext(node, scope, signal));
        const preview = await renderLocalImage(ctx.decoded.image, ctx.decoded.width, ctx.decoded.height, transform, 1600);
        signal.throwIfAborted();
        const width = node.metadata?.naturalWidth, height = node.metadata?.naturalHeight;
        const dimensions = width && height ? localImageDimensions(width, height, transform) : undefined;
        const record = historyFor(history);
        stage = "local_write";
        const image = await storeCanvasLocalImage({ scope, preview: preview.blob, recipe: { kind: "image", source: ctx.source, transform: structuredClone(transform) }, width: dimensions?.width, height: dimensions?.height, history: record }, signal);
        return { image, historyId: record.id };
    } catch (error) {
        if (!signal.aborted && !scope.startsWith("local:")) {
            const { reportCanvasDiagnostic, canvasDiagnosticErrorCode } = await import("./canvas-change-diagnostics");
            const separator = scope.indexOf(":");
            reportCanvasDiagnostic({ ownerId: scope.slice(0, separator), localProjectId: scope.slice(separator + 1), category: "media", event: "local_image_result_failed", stage, code: canvasDiagnosticErrorCode(error), outcome: "failed" });
        }
        throw error;
    } finally { ownedContext?.release(); }
}

/** Plugin screenshots already have pixels; they still use the internal view. */
export async function prepareCanvasImageBlob(input: Blob | string, scope: string, history: History, signal: AbortSignal) {
    const blob = input instanceof Blob ? input : await (await fetch(input, { signal })).blob();
    const decoded = await decodeLocalImage(blob, signal);
    try {
        const preview = await renderLocalImage(decoded.image, decoded.width, decoded.height, { kind: "copy" }, 1600);
        const record = historyFor(history);
        const image = await storeCanvasLocalImage({ scope, preview: preview.blob, recipe: { kind: "ready", blob }, width: decoded.width, height: decoded.height, history: record }, signal);
        return { image, historyId: record.id };
    } finally { decoded.release(); }
}

export function startCanvasLocalImageResult(storageKey?: string) {
    // The durable recipe, not the dialog's AbortSignal, owns the export now.
    // Failures are reported by the existing per-source status and diagnostics.
    if (storageKey) void getImageBlob(storageKey).catch(() => {});
}
