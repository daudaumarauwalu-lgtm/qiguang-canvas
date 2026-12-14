import { allSceneElements } from "./core/backgrounds";
import { planCanvasCloudMedia } from "@/lib/canvas/canvas-cloud-media-plan";
import { projectCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-document";
import type { CanvasCloudLocalSnapshot } from "@/types/canvas-cloud";
import { validateScenePlan } from "@/lib/canvas/scene-plan-wire";
import { uploadImage, imageToDataUrl, storeCanvasLocalImage } from "@/services/image-storage";
import { nanoid } from "nanoid";
import { validateDocument } from "./core/commands";
import { createBlankTemplate } from "./core/templates";
import { exportPng, sceneExportSize } from "./core/exports";
import type { SceneDocument } from "./core/types";
import type { CanvasNodeMetadata } from "@/types/canvas";

/** The host owns files; editor documents only hold decoded bytes while the dialog is open. */
export async function openScenePlan(metadata: CanvasNodeMetadata = {}, signal: AbortSignal, onImage?: (source: string, key: string) => void): Promise<SceneDocument> {
    if (!metadata.scenePlan) return createBlankTemplate();
    const document = JSON.parse(validateScenePlan(metadata.scenePlan, metadata.references?.length ?? 0)) as SceneDocument;
    const images = new Map<number, string>();
    for (const element of allSceneElements(document))
        if (element.kind === "image") {
            signal.throwIfAborted();
            const index = Number(element.imageSrc!.split(":")[1]);
            if (!images.has(index)) images.set(index, await imageToDataUrl({ storageKey: metadata.references![index] }, { signal }));
            element.imageSrc = images.get(index)!;
            onImage?.(element.imageSrc, metadata.references![index]);
        }
    signal.throwIfAborted();
    return validateDocument(document);
}

export async function prepareScenePlan(document: SceneDocument, signal: AbortSignal, existingImages: ReadonlyMap<string, string> = new Map(), context = { scope: "local:scene-plan", canvasNodeId: "" }): Promise<CanvasNodeMetadata> {
    const scene = structuredClone(validateDocument(document));
    const references: string[] = [],
        sources = new Map<string, number>();
    for (const element of allSceneElements(scene))
        if (element.kind === "image") {
            signal.throwIfAborted();
            const src = element.imageSrc!;
            if (!sources.has(src)) {
                // This is the host's existing reference-media capacity, not a new per-file byte restriction.
                if (references.length >= 15) throw new Error("一张调度图最多保存15张不同底图，请删除不需要的底图后再保存");
                const key = existingImages.get(src);
                const image = key ? { storageKey: key } : await uploadImage(src, { signal });
                if (!image.storageKey) throw new Error("底图未能保存，请重试");
                sources.set(src, references.length);
                references.push(image.storageKey);
            }
            element.imageSrc = `scene-image:${sources.get(src)}`;
        }
    const scenePlan = validateScenePlan(JSON.stringify(scene), references.length);
    signal.throwIfAborted();
    const png = await exportPng(document, 1600);
    signal.throwIfAborted();
    const historyId = `local-result-${nanoid()}`;
    const size = sceneExportSize(document);
    const image = await storeCanvasLocalImage({ scope: context.scope, preview: png, recipe: { kind: "scene-plan", scenePlan, references }, width: size.width, height: size.height,
        history: { id: historyId, status: "success", kind: "image", origin: "upload", source: "canvas-scene-plan", canvasNodeId: context.canvasNodeId || undefined, title: document.title } }, signal);
    signal.throwIfAborted();
    if (!image.storageKey) throw new Error("调度图预览未能保存，请重试");
    return { scenePlan, references, storageKey: image.storageKey, generationHistoryRecordId: historyId, mimeType: image.mimeType, bytes: image.bytes, naturalWidth: image.width, naturalHeight: image.height, status: "success" };
}

/** Same planner and byte limits as ordinary saving, without network activity. */
export function assertScenePlanFitsCanvas(snapshot: CanvasCloudLocalSnapshot) {
    const plan = planCanvasCloudMedia(snapshot);
    const projected = projectCanvasCloudDocument(plan.snapshot, { mediaIdsByLocalKey: plan.mediaIdsByLocalKey });
    if (projected.diagnostics.some((item) => item.code === "DOCUMENT_TOO_LARGE")) throw new Error("调度图超过当前画布的保存容量，请精简图形或移到新画布；编辑稿仍保留");
}
