import { defaultConfig, resolveModelForCapability, type AiConfig } from "@/stores/use-config-store";
import i18n from "@/i18n";
import { resolveImageUrl, uploadImage } from "@/services/image-storage";
import { resolveMediaUrl } from "@/services/file-storage";
import { parseCanvasUnresolvedCloudMediaReference } from "@/services/canvas-cloud-media-identity";
import { imageMetadata, referenceUrl } from "@/lib/canvas/canvas-node-factory";
import { imageAdjustmentParameterPatch, imageParameterPatch, resolveImageGenerationCount, selectImageModelParameters, type PlatformModelParameters } from "@/lib/platform-model-parameters";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import type { NodeGenerationInput } from "@/components/canvas/canvas-node-generation";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import type { CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import type { ReferenceImage } from "@/types/image";
import { CanvasNodeType, type CanvasConnection, type CanvasDeletedImageResult, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeMetadata } from "@/types/canvas";
import { nanoid } from "nanoid";
import { resolveActiveRemoteModel } from "@/services/platform-model-directory";
import { canvasVideoTaskSaveFailed, canvasImageTaskOwnsPrimarySelection, settleRestoredCanvasGeneration } from "@/lib/canvas/canvas-generation-cards";
import { resolveCanvasGenerationDefaults } from "@/lib/canvas/canvas-generation-defaults";
import { sameCanvasImageOutput } from "@/lib/canvas/canvas-generation-history-association";

type CanvasGenerationRequest = {
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: { abort: () => void };
};

export function imageExtension(dataUrl: string) {
    return dataUrl.match(/^data:image[/]([^;]+)/)?.[1] || dataUrl.match(/image[/]([^;]+)/)?.[1] || "png";
}

export function audioExtension(mimeType?: string) {
    if (mimeType?.includes("wav")) return "wav";
    if (mimeType?.includes("opus")) return "opus";
    if (mimeType?.includes("aac")) return "aac";
    if (mimeType?.includes("flac")) return "flac";
    if (mimeType?.includes("pcm")) return "pcm";
    return "mp3";
}

export function generationReferenceUrls(context: { referenceImages: ReferenceImage[]; referenceVideos: Array<{ storageKey?: string; url?: string }>; referenceAudios?: Array<{ storageKey?: string; url?: string }> }) {
    return [
        ...context.referenceImages.map(referenceUrl).filter((url): url is string => Boolean(url)),
        ...context.referenceVideos.map((video) => video.storageKey || video.url).filter((url): url is string => Boolean(url)),
        ...(context.referenceAudios || []).map((audio) => audio.storageKey || audio.url).filter((url): url is string => Boolean(url)),
    ];
}

export async function resolveMetadataReferences(metadata: CanvasNodeMetadata, options?: { deferReads?: boolean }) {
    if (metadata.generationType !== "edit") return [];
    if (!metadata.references?.length) return null;
    const references = await Promise.all(
        metadata.references.map(async (url, index) => {
            if (parseCanvasUnresolvedCloudMediaReference(url)) return null;
            const stored = url.startsWith("image:");
            const deferStoredRead = stored && options?.deferReads;
            const dataUrl = stored ? (deferStoredRead ? "" : await resolveImageUrl(url, "")) : url;
            return dataUrl || deferStoredRead ? { id: `${index}`, name: `reference-${index}.png`, type: "image/png", dataUrl, storageKey: stored ? url : undefined } : null;
        }),
    );
    return references.every(Boolean) ? (references as ReferenceImage[]) : null;
}

export async function hydrateCanvasImages(nodes: CanvasNodeData[]) {
    return Promise.all(
        nodes.map(async (node) => {
            const metadata = node.metadata;
            const content = metadata?.content;
            if ((node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) && metadata?.storageKey) return { ...node, metadata: { ...metadata, content: await resolveMediaUrl(metadata.storageKey, content) } };
            // Plugin nodes can also own durable images; blob URLs expire across reloads.
            if (node.type !== CanvasNodeType.Image && metadata?.storageKey?.startsWith("image:")) return { ...node, metadata: { ...metadata, content: await resolveImageUrl(metadata.storageKey, content) } };
            if (node.type !== CanvasNodeType.Image || !metadata) return node;
            const images = await Promise.all(
                (metadata.images || []).map(async (image) => {
                    if (!image.storageKey && !image.content) return image;
                    const resolved = await resolveImageUrl(image.storageKey, image.content || "");
                    return resolved ? { ...image, content: resolved } : image;
                }),
            );
            if (metadata.storageKey) {
                const resolved = await resolveImageUrl(metadata.storageKey, content || "");
                return { ...node, metadata: { ...metadata, ...(resolved ? { content: resolved } : {}), images } };
            }
            if (!content) return images.length ? { ...node, metadata: { ...metadata, images } } : node;
            if (!content.startsWith("data:image/")) return node;
            return { ...node, metadata: { ...metadata, ...imageMetadata(await uploadImage(content), content), images } };
        }),
    );
}

export function mergeUnchangedAdoptedNodes(current: CanvasNodeData[], original: CanvasNodeData[], adopted: CanvasNodeData[]) {
    const originalsById = new Map(original.map((node) => [node.id, node]));
    const adoptedById = new Map(adopted.map((node) => [node.id, node]));
    return current.map((node) => {
        const originalNode = originalsById.get(node.id);
        const adoptedNode = adoptedById.get(node.id);
        return originalNode && adoptedNode && node === originalNode ? adoptedNode : node;
    });
}

export function getGenerationCount(count: string) {
    return Math.max(1, Math.min(15, Math.floor(Math.abs(Number(count)) || 1)));
}

export type CanvasImageBatchSlot<T> = { slotId: string; status: "success"; image: T } | { slotId: string; status: "error"; error: string };

export type CanvasImageTaskIdentity = { taskId: string; resultOrdinal: number };
export type CanvasImageTaskTarget = { slotId: string; resultOrdinal: number };
export type CanvasImageTaskBatchSlot<T> =
    | { slotId: string; resultOrdinal: number; status: "success"; image: T }
    | { slotId: string; resultOrdinal: number; status: "error"; error: string };

export async function requestCanvasImageBatch<T>(slotIds: string[], request: (count: string) => Promise<{ images: T[]; error?: string }>, createSlotId: () => string = nanoid) {
    const result = await request(String(slotIds.length));
    const error = result.error?.trim() || (result.images.length < slotIds.length ? i18n.t("canvas.projectPage.generationFailed") : "");
    const slots: CanvasImageBatchSlot<T>[] = slotIds.map((slotId, index) => {
        const image = result.images[index];
        return image ? { slotId, status: "success", image } : { slotId, status: "error", error };
    });
    result.images.slice(slotIds.length).forEach((image) => slots.push({ slotId: createSlotId(), status: "success", image }));
    return { slots, ...(error ? { error } : {}) };
}

export async function requestCanvasImageTaskBatch<T>(
    targets: CanvasImageTaskTarget[],
    expectedCount: number,
    request: (count: string) => Promise<{ images: T[]; error?: string; taskId?: string }>,
    createSlotId: () => string = nanoid,
) {
    const count = Math.max(1, expectedCount, ...targets.map((target) => target.resultOrdinal + 1));
    const result = await request(String(count));
    const targetByOrdinal = new Map(targets.map((target) => [target.resultOrdinal, target]));
    const byOrdinal = new Map<number, T>();
    result.images.forEach((image, index) => {
        const explicit = (image as { resultOrdinal?: unknown }).resultOrdinal;
        const ordinal = Number.isSafeInteger(explicit) && Number(explicit) >= 0 ? Number(explicit) : index;
        if (ordinal < count + result.images.length && !byOrdinal.has(ordinal)) byOrdinal.set(ordinal, image);
    });
    const error = result.error?.trim() || ([...targetByOrdinal.keys()].some((ordinal) => !byOrdinal.has(ordinal)) ? i18n.t("canvas.projectPage.generationFailed") : "");
    const slots: CanvasImageTaskBatchSlot<T>[] = [];
    for (const resultOrdinal of [...new Set([...targetByOrdinal.keys(), ...[...byOrdinal.keys()].filter(ordinal => ordinal >= count)])].sort((a, b) => a - b)) {
        const target = targetByOrdinal.get(resultOrdinal) || { slotId: createSlotId(), resultOrdinal };
        const image = byOrdinal.get(resultOrdinal);
        slots.push(image ? { ...target, status: "success", image } : { ...target, status: "error", error });
    }
    return { slots, ...(error ? { error } : {}), ...(result.taskId ? { taskId: result.taskId } : {}) };
}

type CanvasImageTaskRecoveryPlan =
    | { status: "ready"; expectedCount: number; slots: CanvasImageTaskTarget[]; images: CanvasNodeImage[]; migrated: boolean }
    | { status: "unsafe"; error: string; reason: "MIXED_RESULT_ORDINALS" | "MISSING_RESULT_SLOTS" | "RESULT_TASK_MISMATCH" | "INVALID_RESULT_ORDINAL" };

export function planCanvasImageTaskRecovery(metadata: CanvasNodeMetadata, taskId: string, createSlotId: () => string = nanoid): CanvasImageTaskRecoveryPlan {
    const retained = (metadata.images || []).filter(image => image.status === "success" && (image.storageKey || image.content)
        && (image.generationTaskId ? image.generationTaskId !== taskId && metadata.generationCards?.some(card => card.kind === "image" && card.taskId === image.generationTaskId)
            : !Number.isInteger(image.generationResultOrdinal) && metadata.generationCards?.some(card => card.kind === "image" && card.taskId === taskId)));
    const images = (metadata.images || []).filter(image => !retained.includes(image));
    const configuredCount = Math.max(0, Math.floor(Number(metadata.count) || 0));
    const expectedCount = Math.max(configuredCount, images.length, 1);
    const hasOrdinal = images.map((image) => Number.isInteger(image.generationResultOrdinal) && (image.generationResultOrdinal ?? -1) >= 0);
    // A saved pending card identifies the original request. Its previous preview
    // is independent of this task; GET results will supply the actual ordinals.
    const hasPendingTaskCard = metadata.imageTaskId === taskId && metadata.generationCards?.some(card =>
        card.kind === "image" && card.taskId === taskId && (card.status === "loading" || card.status === "paused")
        && !metadata.deletedGenerationCardIds?.includes(card.id));
    const canCreateEmptySlots = images.length === 0
        && configuredCount > 0
        && !metadata.videoTaskId
        && (!metadata.imageTaskId || metadata.imageTaskId === taskId)
        && (hasPendingTaskCard || (!metadata.content && !metadata.storageKey && !metadata.deletedImageResults?.length));
    if (hasOrdinal.some(Boolean) && !hasOrdinal.every(Boolean)) return unsafeImageTaskRecovery("MIXED_RESULT_ORDINALS");
    if (!hasOrdinal.some(Boolean) && !canCreateEmptySlots && (!configuredCount || images.length !== configuredCount)) return unsafeImageTaskRecovery("MISSING_RESULT_SLOTS");
    if (images.some((image) => image.generationTaskId && image.generationTaskId !== taskId)) return unsafeImageTaskRecovery("RESULT_TASK_MISMATCH");

    const migrated = !hasOrdinal.some(Boolean) || images.some((image) => image.generationTaskId !== taskId);
    const boundImages = images.map((image, index) => ({
        ...image,
        generationTaskId: taskId,
        generationResultOrdinal: hasOrdinal[index] ? image.generationResultOrdinal : index,
    }));
    const slotsByOrdinal = new Map<number, CanvasImageTaskTarget>();
    for (const image of boundImages) {
        const resultOrdinal = image.generationResultOrdinal!;
        if (resultOrdinal >= expectedCount || slotsByOrdinal.has(resultOrdinal)) return unsafeImageTaskRecovery("INVALID_RESULT_ORDINAL");
        if (image.generationTaskId !== taskId) return unsafeImageTaskRecovery("RESULT_TASK_MISMATCH");
        slotsByOrdinal.set(resultOrdinal, { slotId: image.id, resultOrdinal });
    }
    const deletedOrdinals = deletedImageResultOrdinals(metadata.deletedImageResults, taskId);
    for (let resultOrdinal = 0; resultOrdinal < expectedCount; resultOrdinal += 1) {
        if (!slotsByOrdinal.has(resultOrdinal) && !deletedOrdinals.has(resultOrdinal)) slotsByOrdinal.set(resultOrdinal, { slotId: createSlotId(), resultOrdinal });
    }
    return { status: "ready", expectedCount, slots: [...slotsByOrdinal.values()].sort((a, b) => a.resultOrdinal - b.resultOrdinal), images: [...retained, ...boundImages], migrated };
}

export function attachCanvasImageTaskIdentity(metadata: CanvasNodeMetadata, taskId: string): Pick<CanvasNodeMetadata, "imageTaskId" | "images"> {
    return {
        imageTaskId: taskId,
        images: (metadata.images || []).map((image, index) => image.status === "success" && (image.storageKey || image.content) && image.generationTaskId !== taskId ? image : ({
            ...image,
            generationTaskId: image.generationTaskId || taskId,
            generationResultOrdinal: Number.isInteger(image.generationResultOrdinal) ? image.generationResultOrdinal : index,
        })),
    };
}

function unsafeImageTaskRecovery(reason: Extract<CanvasImageTaskRecoveryPlan, { status: "unsafe" }>["reason"]): CanvasImageTaskRecoveryPlan {
    return { status: "unsafe", reason, error: "已有结果与原任务的对应关系无法确认，已保留现有结果。请保留原任务并联系支持核查。" };
}

export async function deliverCanvasImageTaskSlot<T>({
    identity,
    receipts,
    isCurrent,
    isHandled,
    store,
    bind,
}: {
    identity: CanvasImageTaskIdentity;
    receipts: Map<string, T>;
    isCurrent: () => boolean;
    isHandled: () => boolean;
    store: () => Promise<T>;
    bind: (receipt: T) => Promise<void>;
}): Promise<"bound" | "handled" | "stale" | "pending"> {
    const key = canvasImageTaskReceiptKey(identity);
    if (!isCurrent()) {
        receipts.delete(key);
        return "stale";
    }
    if (isHandled()) {
        receipts.delete(key);
        return "handled";
    }
    let receipt = receipts.get(key);
    if (!receipt) {
        receipt = await store();
        if (!isCurrent()) {
            receipts.delete(key);
            return "stale";
        }
        receipts.set(key, receipt);
    }
    await bind(receipt);
    if (!isCurrent()) {
        receipts.delete(key);
        return "stale";
    }
    if (!isHandled()) return "pending";
    receipts.delete(key);
    return "bound";
}

export function canvasImageTaskReceiptKey({ taskId, resultOrdinal }: CanvasImageTaskIdentity) {
    return `${taskId}\u0000${resultOrdinal}`;
}

/** Agent result siblings are laid out by the server; delivery must not resize them. */
export function canvasImageTaskUsesServerLayout(node: Pick<CanvasNodeData, "id">, taskId?: string) {
    return Boolean(taskId && node.id === `agent-${taskId}`);
}

export function applyCanvasImageTaskBinding(
    node: CanvasNodeData,
    binding: CanvasImageTaskIdentity & { slotId: string; image: CanvasNodeImage },
): CanvasNodeData | null {
    const metadata = node.metadata;
    if (!metadata || metadata.imageTaskId !== binding.taskId || !hasImageTaskIdentity(node)) return null;
    if (deletedImageResultOrdinals(metadata.deletedImageResults, binding.taskId).has(binding.resultOrdinal)) return null;
    const currentImages = metadata.images || [];
    const currentIndex = currentImages.findIndex(
        (image) => image.generationTaskId === binding.taskId && image.generationResultOrdinal === binding.resultOrdinal,
    );
    const item: CanvasNodeImage = {
        ...binding.image,
        id: currentIndex >= 0 ? currentImages[currentIndex].id : binding.slotId,
        generationTaskId: binding.taskId,
        generationResultOrdinal: binding.resultOrdinal,
    };
    const images = currentIndex >= 0
        ? currentImages.map((image, index) => index === currentIndex ? item : image)
        : [...currentImages, item];
    const currentPrimarySlotId = currentCanvasImagePrimarySlotId(metadata, images);
    const preferLatestTaskResult = canvasImageTaskOwnsPrimarySelection(metadata, binding.taskId);
    const preserveExternalPrimary = !preferLatestTaskResult && hasUsableCanvasTopLevelImage(metadata) && !currentPrimarySlotId;
    const currentPrimary = currentPrimarySlotId
        ? images.find((image) => image.id === currentPrimarySlotId && isUsableCanvasImage(image))
        : undefined;
    // Agent-owned layouts select the highest usable ordinal. Interactive
    // batches select once in imageTaskDeliveryPatch after all results settle.
    const taskPrimary = canvasImageTaskUsesServerLayout(node, binding.taskId)
        ? images.filter(image => image.generationTaskId === binding.taskId && isUsableCanvasImage(image))
            .sort((a, b) => (b.generationResultOrdinal ?? -Infinity) - (a.generationResultOrdinal ?? -Infinity))[0] || item
        : item;
    const primary = preferLatestTaskResult ? taskPrimary : currentPrimary || item;
    return {
        ...node,
        metadata: {
            ...metadata,
            images,
            count: Math.max(Number(metadata.count) || 0, binding.resultOrdinal + 1, images.filter(image => image.generationTaskId === binding.taskId).length),
            // Register each durable result immediately, but the selected run
            // promotes its main image only at the existing delivery boundary.
            ...(preserveExternalPrimary || (preferLatestTaskResult && !canvasImageTaskUsesServerLayout(node, binding.taskId))
                ? {} : { ...canvasImagePrimaryMetadata(primary), cloudRestoreWarning: undefined }),
        },
    };
}

export function deleteCanvasImageTaskSlot(node: CanvasNodeData, imageId: string): CanvasNodeData {
    const metadata = node.metadata;
    const removed = metadata?.images?.find((image) => image.id === imageId);
    if (!metadata || !removed) return node;
    const images = metadata.images?.filter((image) => image.id !== imageId) || [];
    const identity = removed.generationTaskId && Number.isInteger(removed.generationResultOrdinal)
        ? { taskId: removed.generationTaskId, resultOrdinal: removed.generationResultOrdinal! }
        : null;
    const deletedImageResults = identity
        ? uniqueDeletedImageResults([...(metadata.deletedImageResults || []), identity])
        : metadata.deletedImageResults;
    const currentPrimarySlotId = currentCanvasImagePrimarySlotId(metadata, metadata.images || []);
    const preserveExternalPrimary = hasUsableCanvasTopLevelImage(metadata) && !currentPrimarySlotId;
    const keptPrimary = currentPrimarySlotId && currentPrimarySlotId !== imageId
        ? images.find((image) => image.id === currentPrimarySlotId && isUsableCanvasImage(image))
        : undefined;
    const primary = keptPrimary || images.find(isUsableCanvasImage);
    return {
        ...node,
        metadata: {
            ...metadata,
            images,
            count: identity && metadata.imageTaskId === identity.taskId
                ? Math.max(Number(metadata.count) || 0, identity.resultOrdinal + 1)
                : images.length,
            deletedImageResults,
            ...(preserveExternalPrimary ? {} : canvasImagePrimaryMetadata(primary)),
        },
    };
}

function hasUsableCanvasTopLevelImage(metadata: CanvasNodeMetadata) {
    return Boolean(metadata.storageKey || metadata.content);
}

function currentCanvasImagePrimarySlotId(metadata: CanvasNodeMetadata, images: CanvasNodeImage[]) {
    if (metadata.primaryImageId) return metadata.primaryImageId;
    return images.find(image => sameCanvasImageOutput(metadata, image))?.id;
}

function canvasImagePrimaryMetadata(primary: CanvasNodeImage | undefined): Pick<CanvasNodeMetadata, "primaryImageId" | "content" | "storageKey" | "naturalWidth" | "naturalHeight" | "bytes" | "mimeType" | "generationHistoryRecordId"> {
    return {
        primaryImageId: primary?.id,
        generationHistoryRecordId: primary?.generationHistoryRecordId,
        content: primary?.content,
        storageKey: primary?.storageKey,
        naturalWidth: primary?.naturalWidth,
        naturalHeight: primary?.naturalHeight,
        bytes: primary?.bytes,
        mimeType: primary?.mimeType,
    };
}

function isUsableCanvasImage(image: CanvasNodeImage) {
    return image.status === "success" && Boolean(image.storageKey || image.content);
}

function deletedImageResultOrdinals(deleted: CanvasDeletedImageResult[] | undefined, taskId: string) {
    return new Set((deleted || []).filter((item) => item.taskId === taskId).map((item) => item.resultOrdinal));
}

function uniqueDeletedImageResults(deleted: CanvasDeletedImageResult[]) {
    const unique = new Map(deleted.map((item) => [canvasImageTaskReceiptKey(item), item]));
    return [...unique.values()];
}

export function canvasImageBatchCompletion(hasSuccess: boolean, firstError: string) {
    return {
        status: hasSuccess ? ("success" as const) : ("error" as const),
        errorDetails: hasSuccess ? undefined : firstError || i18n.t("canvas.projectPage.allFailed"),
    };
}

/** Settlement for the original platform task, independent of an older preview.
 * Deleted ordinals count as handled, but never as newly generated visible media. */
export function canvasImageTaskCompletion(metadata: CanvasNodeMetadata, taskId: string, terminalOrdinals: ReadonlySet<number>, firstError: string) {
    const delivery = imageTaskDeliveryPatch(metadata, taskId, terminalOrdinals);
    const pending = terminalOrdinals.size > 0 && !Object.hasOwn(delivery, "imageTaskId");
    const saved = metadata.images?.some(image => image.generationTaskId === taskId && image.storageKey && image.status === "success");
    const settled = pending
        ? { status: "error" as const, errorDetails: firstError || "结果已生成，暂未显示，请继续查询恢复" }
        : !saved && terminalOrdinals.size > 0 && !firstError
            ? { status: "idle" as const, errorDetails: undefined }
            : canvasImageBatchCompletion(Boolean(saved), firstError);
    return { pending, phase: settled.status === "error" ? "failed" as const : "completed" as const, patch: { ...settled, ...delivery } };
}

export function clearDuplicateCanvasImageBatchError(node: CanvasNodeData): CanvasNodeData {
    const metadata = node.metadata;
    if (!hasImageTaskIdentity(node) && node.type !== CanvasNodeType.Image) return node;
    if (metadata?.status !== "success" || !metadata.errorDetails || !metadata.images?.length) return node;
    const hasUsableSuccess = metadata.images.some((image) => image.status === "success" && Boolean(image.storageKey || image.content));
    const hasMatchingFailedSlot = metadata.images.some((image) => image.status === "error" && image.errorDetails === metadata.errorDetails);
    return hasUsableSuccess && hasMatchingFailedSlot ? { ...node, metadata: { ...metadata, errorDetails: undefined } } : node;
}

type ImageDeliveryPatch = Pick<CanvasNodeMetadata, "imageTaskId" | "cloudRestoreWarning"> & Partial<ReturnType<typeof canvasImagePrimaryMetadata>>;
export function imageTaskDeliveryPatch<T>(slots: CanvasImageBatchSlot<T>[], deliveredSlotIds: ReadonlySet<string>): ImageDeliveryPatch;
export function imageTaskDeliveryPatch(metadata: CanvasNodeMetadata, taskId: string, terminalResultOrdinals?: ReadonlySet<number>): ImageDeliveryPatch;
export function imageTaskDeliveryPatch<T>(
    slotsOrMetadata: CanvasImageBatchSlot<T>[] | CanvasNodeMetadata,
    deliveredOrTaskId: ReadonlySet<string> | string,
    terminalResultOrdinals?: ReadonlySet<number>,
): ImageDeliveryPatch {
    if (Array.isArray(slotsOrMetadata)) {
        const usable = slotsOrMetadata.filter((slot) => slot.status === "success");
        return usable.length > 0 && usable.every((slot) => (deliveredOrTaskId as ReadonlySet<string>).has(slot.slotId)) ? { imageTaskId: undefined } : {};
    }
    const taskId = deliveredOrTaskId as string;
    const expectedCount = Math.max(0, Math.floor(Number(slotsOrMetadata.count) || 0));
    if (!expectedCount) return {};
    const handled = deletedImageResultOrdinals(slotsOrMetadata.deletedImageResults, taskId);
    for (const image of slotsOrMetadata.images || []) {
        if (image.generationTaskId === taskId && Number.isInteger(image.generationResultOrdinal) && image.storageKey) handled.add(image.generationResultOrdinal!);
    }
    // An explicitly empty terminal set means the request/query failed before
    // the platform returned any terminal result evidence. It must not make the
    // vacuous `every` below clear the identity needed for GET-only recovery.
    if (terminalResultOrdinals?.size === 0) return {};
    const requiredOrdinals = terminalResultOrdinals ?? new Set(Array.from({ length: expectedCount }, (_, ordinal) => ordinal));
    if (![...requiredOrdinals].every((ordinal) => handled.has(ordinal))) return {};
    const primary = canvasImageTaskOwnsPrimarySelection(slotsOrMetadata, taskId)
        ? slotsOrMetadata.images?.filter(image => image.generationTaskId === taskId && isUsableCanvasImage(image)
            && requiredOrdinals.has(image.generationResultOrdinal!))
            .sort((a, b) => (b.generationResultOrdinal ?? -Infinity) - (a.generationResultOrdinal ?? -Infinity))[0]
        : undefined;
    return { imageTaskId: undefined, ...(primary ? { ...canvasImagePrimaryMetadata(primary), cloudRestoreWarning: undefined } : {}) };
}

export function mergeCanvasImageBatchSlots(existing: CanvasNodeImage[], slots: Array<CanvasImageBatchSlot<CanvasNodeImage>>) {
    const bySlotId = new Map(slots.map((slot) => [slot.slotId, slot]));
    const merged = existing.map((image) => {
        const slot = bySlotId.get(image.id);
        if (!slot) return image;
        return slot.status === "success" ? { ...slot.image, id: image.id } : { ...image, status: "error" as const, errorDetails: slot.error };
    });
    const existingIds = new Set(existing.map((image) => image.id));
    for (const slot of slots) {
        if (slot.status === "success" && !existingIds.has(slot.slotId)) merged.push({ ...slot.image, id: slot.slotId });
    }
    return merged;
}

export function freezeCanvasImageGenerationConfig(config: AiConfig, model: PlatformModelParameters | undefined) {
    const effectiveModel = model ?? (config.channelMode !== "remote" ? resolveLocalImageModelParameters(config, config.model) : undefined);
    const normalized = effectiveModel
        ? { ...config, ...imageParameterPatch(effectiveModel, config, config.channelMode !== "remote"), ...imageAdjustmentParameterPatch(effectiveModel, config) }
        : config;
    const baseCount = resolveImageGenerationCount(effectiveModel, normalized, config.channelMode === "remote");
    const resultsPerInvocation = effectiveModel && config.channelMode !== "remote"
        ? Math.max(1, selectImageModelParameters(effectiveModel, normalized).resultsPerInvocation || 1)
        : 1;
    return { ...normalized, count: String(baseCount * resultsPerInvocation) };
}

export function activeGenerationNodeIds(requests: Iterable<Pick<CanvasGenerationRequest, "targetNodeId" | "originNodeId" | "runningNodeId">>) {
    const nodeIds = new Set<string>();
    for (const request of requests) {
        nodeIds.add(request.targetNodeId);
        nodeIds.add(request.originNodeId);
        nodeIds.add(request.runningNodeId);
    }
    return nodeIds;
}

export function registerGenerationRequest<T extends CanvasGenerationRequest>(requests: Map<string, T>, request: T) {
    const previous = requests.get(request.targetNodeId);
    if (previous?.controller !== request.controller) previous?.controller.abort();
    requests.set(request.targetNodeId, request);
    return activeGenerationNodeIds(requests.values());
}

export function completeGenerationRequest<T extends CanvasGenerationRequest>(requests: Map<string, T>, targetNodeId: string, controller: T["controller"]) {
    if (requests.get(targetNodeId)?.controller === controller) requests.delete(targetNodeId);
    return activeGenerationNodeIds(requests.values());
}

export async function withGenerationRequestCleanup<T>(operation: () => Promise<T>, cleanup: () => void) {
    try {
        return await operation();
    } finally {
        cleanup();
    }
}

export function abortGenerationRequests<T extends CanvasGenerationRequest>(requests: Map<string, T>, shouldAbort: (request: T) => boolean) {
    const affectedNodeIds = new Set<string>();
    for (const request of [...requests.values()]) {
        if (!shouldAbort(request)) continue;
        request.controller.abort();
        requests.delete(request.targetNodeId);
        affectedNodeIds.add(request.targetNodeId);
        affectedNodeIds.add(request.originNodeId);
        affectedNodeIds.add(request.runningNodeId);
    }
    return { affectedNodeIds, activeNodeIds: activeGenerationNodeIds(requests.values()) };
}

export function getInputSummary(inputs: NodeGenerationInput[]) {
    const resources = [...new Map(inputs.flatMap((input) => (input.type === "group" ? input.children : [input])).map((input) => [input.nodeId, input])).values()];
    return {
        textCount: resources.filter((input) => input.type === "text").length,
        imageCount: resources.filter((input) => input.type === "image").length,
        videoCount: resources.filter((input) => input.type === "video").length,
        audioCount: resources.filter((input) => input.type === "audio").length,
    };
}

export function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, mode: CanvasNodeGenerationMode, context: { hasVideoInput?: boolean } = {}): AiConfig {
    return resolveCanvasGenerationDefaults({
        ...config,
        model: config.channelMode === "remote" ? resolveActiveRemoteModel(node?.metadata?.model, mode) : resolveModelForCapability(config, node?.metadata?.model, mode),
        imageVariantId: node?.metadata?.imageVariantId ?? config.imageVariantId ?? "",
        imageOutputFormat: node?.metadata?.imageOutputFormat ?? config.imageOutputFormat ?? "",
        imageGifFrameCount: node?.metadata?.imageGifFrameCount ?? config.imageGifFrameCount ?? "",
        imageGifFrameDurationMs: node?.metadata?.imageGifFrameDurationMs ?? config.imageGifFrameDurationMs ?? "",
        optionImageGifQuality: node ? node.metadata?.optionImageGifQuality ?? "" : config.optionImageGifQuality,
        imageGifComplexity: node?.metadata?.imageGifComplexity ?? config.imageGifComplexity ?? "",
        imageComplexity: node?.metadata?.imageComplexity ?? config.imageComplexity ?? "",
        imageAspectRatio: node?.metadata?.imageAspectRatio ?? config.imageAspectRatio ?? "",
        midjourneyPersonalization: node?.metadata?.midjourneyPersonalization ?? config.midjourneyPersonalization ?? "",
        midjourneyStylize: node?.metadata?.midjourneyStylize ?? config.midjourneyStylize,
        midjourneyWeird: node?.metadata?.midjourneyWeird ?? config.midjourneyWeird,
        midjourneyChaos: node?.metadata?.midjourneyChaos ?? config.midjourneyChaos,
        midjourneyImageWeight: node?.metadata?.midjourneyImageWeight ?? config.midjourneyImageWeight,
        videoVariantId: node?.metadata?.videoVariantId ?? config.videoVariantId ?? "",
        videoAspectRatio: node?.metadata?.videoAspectRatio ?? config.videoAspectRatio ?? "",
        reasoningEffort: node?.metadata?.reasoningEffort || config.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node?.metadata?.quality || config.quality || defaultConfig.quality,
        size: node?.metadata?.size || config.size || defaultConfig.size,
        background: node?.metadata?.background ?? config.background ?? defaultConfig.background,
        videoSeconds: node?.metadata?.seconds || config.videoSeconds || defaultConfig.videoSeconds,
        vquality: node?.metadata?.vquality || config.vquality || defaultConfig.vquality,
        videoGenerateAudio: node?.metadata?.generateAudio || config.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node?.metadata?.watermark || config.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node?.metadata?.videoMode || config.videoMode || defaultConfig.videoMode,
        audioVoice: node?.metadata?.audioVoice || config.audioVoice || defaultConfig.audioVoice,
        audioFormat: node?.metadata?.audioFormat || config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node?.metadata?.audioSpeed || config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node?.metadata?.audioInstructions || config.audioInstructions || defaultConfig.audioInstructions,
        audioLane: node?.metadata?.audioLane ?? config.audioLane ?? defaultConfig.audioLane,
        audioCardId: node?.metadata?.audioCardId ?? config.audioCardId ?? defaultConfig.audioCardId,
        audioMusicMode: node?.metadata?.audioMusicMode || config.audioMusicMode || defaultConfig.audioMusicMode,
        audioLyrics: node?.metadata?.audioLyrics ?? config.audioLyrics ?? defaultConfig.audioLyrics,
        audioSubtitleEnable: node?.metadata?.audioSubtitleEnable || config.audioSubtitleEnable || defaultConfig.audioSubtitleEnable,
        audioVoiceAction: node?.metadata?.audioVoiceAction || config.audioVoiceAction || defaultConfig.audioVoiceAction,
        audioVoiceSourceMode: node?.metadata?.audioVoiceSourceMode || config.audioVoiceSourceMode || defaultConfig.audioVoiceSourceMode,
        audioVoiceSourceType: node?.metadata?.audioVoiceSourceType || config.audioVoiceSourceType || defaultConfig.audioVoiceSourceType,
        audioVoiceLibraryEntryId: node?.metadata?.audioVoiceLibraryEntryId ?? config.audioVoiceLibraryEntryId ?? defaultConfig.audioVoiceLibraryEntryId,
        audioCloneSampleAssetId: node?.metadata?.audioCloneSampleAssetId ?? config.audioCloneSampleAssetId ?? defaultConfig.audioCloneSampleAssetId,
        audioVolume: node?.metadata?.audioVolume || config.audioVolume || defaultConfig.audioVolume,
        audioRate: node?.metadata?.audioRate || config.audioRate || defaultConfig.audioRate,
        audioPitch: node?.metadata?.audioPitch || config.audioPitch || defaultConfig.audioPitch,
        audioLanguageHint: node?.metadata?.audioLanguageHint || config.audioLanguageHint || defaultConfig.audioLanguageHint,
        audioCloneConsentConfirmed: node?.metadata?.audioCloneConsentConfirmed === "true" ? "true" : "false",
        count: String(node?.metadata?.count || (mode === "image" ? config.canvasImageCount || config.count : config.count) || defaultConfig.count),
    }, node, mode, context);
}

export function buildRetryGenerationConfig(config: AiConfig, sourceNode: CanvasNodeData | undefined, retryNode: CanvasNodeData, mode: CanvasNodeGenerationMode): AiConfig {
    const sourceConfig = { ...buildGenerationConfig(config, sourceNode, mode), count: "1" };
    const metadata = retryNode.metadata;
    if (mode === "image" && retryNode.type === CanvasNodeType.Image && metadata?.generationType) {
        return {
            ...config,
            model: metadata.model || config.imageModel || config.model,
            imageVariantId: metadata.imageVariantId ?? "",
            imageOutputFormat: metadata.imageOutputFormat ?? "",
            imageGifFrameCount: metadata.imageGifFrameCount ?? "",
            imageGifFrameDurationMs: metadata.imageGifFrameDurationMs ?? "",
            optionImageGifQuality: metadata.optionImageGifQuality ?? "",
            imageGifComplexity: metadata.imageGifComplexity ?? "",
            imageComplexity: metadata.imageComplexity ?? "",
            imageAspectRatio: metadata.imageAspectRatio ?? "",
            quality: metadata.quality || config.quality,
            size: metadata.size || config.size,
            background: metadata.background ?? config.background,
            midjourneyPersonalization: metadata.midjourneyPersonalization ?? "",
            midjourneyStylize: metadata.midjourneyStylize ?? config.midjourneyStylize,
            midjourneyWeird: metadata.midjourneyWeird ?? config.midjourneyWeird,
            midjourneyChaos: metadata.midjourneyChaos ?? config.midjourneyChaos,
            midjourneyImageWeight: metadata.midjourneyImageWeight ?? config.midjourneyImageWeight,
            count: "1",
        };
    }
    if (mode !== "video" || retryNode.type !== CanvasNodeType.Video) return sourceConfig;
    return {
        ...sourceConfig,
        model: metadata?.model || sourceConfig.model,
        videoVariantId: metadata?.videoVariantId ?? sourceConfig.videoVariantId,
        videoAspectRatio: metadata?.videoAspectRatio ?? sourceConfig.videoAspectRatio,
        videoMode: metadata?.videoMode ?? sourceConfig.videoMode,
        vquality: metadata?.vquality ?? sourceConfig.vquality,
        size: metadata?.size ?? sourceConfig.size,
        videoSeconds: metadata?.seconds ?? sourceConfig.videoSeconds,
        videoGenerateAudio: metadata?.generateAudio ?? sourceConfig.videoGenerateAudio,
        videoWatermark: metadata?.watermark ?? sourceConfig.videoWatermark,
    };
}

export function hasResumableVideoTask(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Video && !canvasVideoTaskSaveFailed(node) && Boolean(node.metadata?.videoTaskId) && !node.metadata?.taskReviewRequired && (node.metadata?.status === "loading" || node.metadata?.status === "error");
}

export function hasResumableAudioTask(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Audio && Boolean(node.metadata?.audioTaskId) && !node.metadata?.taskReviewRequired && (node.metadata?.status === "loading" || node.metadata?.status === "error");
}

export function hasImageTaskIdentity(node: CanvasNodeData) {
    return Boolean(node.metadata?.imageTaskId) && !node.metadata?.videoTaskId;
}

export function hasResumableImageTask(node: CanvasNodeData) {
    return hasImageTaskIdentity(node) && !node.metadata?.imageTaskRecoveryBlocked && !node.metadata?.taskReviewRequired && (node.metadata?.status === "loading" || node.metadata?.status === "error");
}

export function resetInterruptedGeneration(nodes: CanvasNodeData[]) {
    return nodes.map((sourceNode) => {
        const node = clearDuplicateCanvasImageBatchError(settleRestoredCanvasGeneration(sourceNode));
        return node.metadata?.status === "loading"
            ? hasResumableVideoTask(node) || hasResumableImageTask(node) || hasResumableAudioTask(node)
                ? node
                : {
                      ...node,
                      metadata: {
                          ...node.metadata,
                          status: "error" as const,
                          errorDetails: i18n.t(node.type === CanvasNodeType.Text || node.type === CanvasNodeType.Audio ? "canvas.generation.outcomeUnknown" : "canvas.generation.interrupted"),
                          images: node.metadata.images?.map((image) => (image.status === "loading" ? { ...image, status: "error" as const, errorDetails: i18n.t("canvas.generation.interrupted") } : image)),
                          texts: node.metadata.texts?.map((text) => (text.status === "loading" ? { ...text, status: "error" as const, errorDetails: i18n.t("canvas.generation.outcomeUnknown") } : text)),
                      },
                  }
            : node;
    });
}

export function isGenerationCanceled(error: unknown) {
    return error instanceof Error && (error.message === i18n.t("common.requestCanceled") || error.name === "AbortError");
}

export function sourceNodeReferenceImages(node: CanvasNodeData | null) {
    if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) return [];
    return [
        {
            id: node.id,
            name: `${node.title || node.id}.png`,
            type: node.metadata.mimeType || "image/png",
            dataUrl: node.metadata.content,
            storageKey: node.metadata.storageKey,
        },
    ];
}

export function isAudioFile(file: Pick<File, "type" | "name">) {
    return file.type.startsWith("audio/") || /\.(mp3|wav|m4a|flac|ogg|oga|opus|aac)$/i.test(file.name);
}

export function isVideoFile(file: Pick<File, "type" | "name">) {
    return !isAudioFile(file) && (file.type.startsWith("video/") || (!file.type && /\.(mp4|webm|mov|mkv|avi|m4v|ogv)$/i.test(file.name)));
}

export function isImageFile(file: Pick<File, "type" | "name">) {
    return !isAudioFile(file) && !isVideoFile(file) && (file.type.startsWith("image/") || (!file.type && /\.(png|jpe?g|webp|gif|bmp|avif|svg|tiff?|ico)$/i.test(file.name)));
}

export function isImportableCanvasMediaFile(file: Pick<File, "type" | "name">) {
    return isImageFile(file) || isVideoFile(file) || isAudioFile(file);
}

export function buildAngleLabel(params: CanvasImageAngleParams) {
    const horizontal =
        params.horizontalAngle === 0
            ? i18n.t("canvas.generation.front")
            : params.horizontalAngle > 0
              ? i18n.t("canvas.generation.rotateRight", { angle: params.horizontalAngle })
              : i18n.t("canvas.generation.rotateLeft", { angle: Math.abs(params.horizontalAngle) });
    const pitch = params.pitchAngle === 0 ? i18n.t("canvas.generation.level") : params.pitchAngle > 0 ? i18n.t("canvas.generation.topDown", { angle: params.pitchAngle }) : i18n.t("canvas.generation.lowAngle", { angle: Math.abs(params.pitchAngle) });
    return i18n.t("canvas.generation.angleLabel", { horizontal, pitch, distance: params.cameraDistance.toFixed(1), lens: i18n.t(params.wideAngle ? "canvas.editors.wide" : "canvas.editors.standard") });
}

export function buildAnglePrompt(params: CanvasImageAngleParams) {
    return i18n.t("canvas.generation.anglePrompt", { angle: buildAngleLabel(params) });
}
