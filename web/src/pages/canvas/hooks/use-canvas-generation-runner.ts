import { useCallback, useEffect } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { nanoid } from "nanoid";

import type { CanvasTransientTaskImage } from "@/components/canvas/canvas-display-node";
import { buildNodeGenerationContext, buildNodeResponseMessages, hydrateNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { appendSelectedAudioSample } from "@/lib/canvas/canvas-audio-library";
import { CANVAS_OPTION_UPDATE_MESSAGE, hasUnsupportedCanvasOptions } from "@/lib/canvas/canvas-cloud-schema";
import {
    canvasVideoReviewOwnsSelection,
    canvasVideoTaskSaveFailed,
    isCanvasGenerationHistoryCard,
    withCanvasGenerationHistoryReceipts,
} from "@/lib/canvas/canvas-generation-cards";
import { shouldShowCanvasGenerationErrorToast } from "@/lib/canvas/canvas-generation-failure";
import {
    buildGenerationConfig,
    buildRetryGenerationConfig,
    canvasImageBatchCompletion,
    canvasImageTaskCompletion,
    canvasImageTaskUsesServerLayout,
    deleteCanvasImageTaskSlot,
    freezeCanvasImageGenerationConfig,
    generationReferenceUrls,
    getGenerationCount,
    hasImageTaskIdentity,
    hasResumableImageTask,
    imageTaskDeliveryPatch,
    isGenerationCanceled,
    mergeCanvasImageBatchSlots,
    planCanvasImageTaskRecovery,
    requestCanvasImageTaskBatch,
    resolveMetadataReferences,
    sourceNodeReferenceImages,
    withGenerationRequestCleanup,
    type CanvasImageBatchSlot,
    type CanvasImageTaskBatchSlot,
} from "@/lib/canvas/canvas-generation-helpers";
import { isCanvasMediaKind } from "@/lib/canvas/canvas-generation-history-association";
import { mergeCanvasGenerationStart } from "@/lib/canvas/canvas-generation-start";
import { imageOperationInputError, orderSwapFaceImages } from "@/lib/canvas/canvas-image-operation";
import { buildAudioGenerationMetadata, buildImageGenerationMetadata, durableMediaContent, replaceAudioMetadata } from "@/lib/canvas/canvas-node-factory";
import { canvasNodeHistoryKey } from "@/lib/canvas/canvas-node-history";
import type { CanvasTaskObservationKind } from "@/lib/canvas/canvas-node-observation";
import { fitNodeSize, nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { buildCanvasNodeOutboundPrompt } from "@/lib/canvas/canvas-prompt-metrics";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { selectImageModelParameters } from "@/lib/platform-model-parameters";
import { requestCanvasAudioGeneration } from "@/services/api/audio";
import { requestEdit, requestGeneration, requestImageQuestion, type GeneratedImage } from "@/services/api/image";
import { isPlatformErrorCode, platformImageTaskResultIdentity, recoverPlatformImageArchive, recoverPlatformMediaArchive, resolvePlatformModel } from "@/services/api/platform";
import { platformRemoteCapabilityError } from "@/services/api/platform-boundary";
import {
    isClosedPlatformUnrecoverableTask,
    isConfirmedPlatformSubmissionUnknownRefund,
    isConfirmedPlatformTaskFailure,
    isPlatformTaskReviewRequired,
    platformGenerationTiming,
} from "@/services/api/platform-generation-request";
import { canvasDiagnosticErrorCode, reportCanvasDiagnostic } from "@/services/canvas-change-diagnostics";
import { readCanvasGeneratedMedia } from "@/services/canvas-generated-media";
import { recordCanvasMediaOutput } from "@/services/canvas-media-history-background";
import { historyPreservationErrorMessage, recordDurableOutput, resolveCanvasTextPrimary } from "@/services/generation-history-producers";
import { uploadImage } from "@/services/image-storage";
import { matchRemoteModel } from "@/services/platform-model-directory";
import { useAssetStore } from "@/stores/use-asset-store";
import { generationConfigProblem, type AiConfig } from "@/stores/use-config-store";
import { useGenerationHistoryStore } from "@/stores/use-generation-history-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeText } from "@/types/canvas";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import type { ObserveTaskUpdateCallback, useCanvasGenerationDelivery } from "./use-canvas-generation-delivery";
import {
    NODE_STATUS_ERROR,
    NODE_STATUS_LOADING,
    NODE_STATUS_SUCCESS,
    pausesAutomaticImageRecovery,
    type AntdMessageApi,
    type CanvasDocumentHandle,
    type CanvasEditorAccessHandle,
    type CanvasGenerationRequest,
    type CanvasImageDeliveryReceipt,
    type CanvasPageScopeHandle,
    type CanvasTranslate,
    type PlatformDirectoryHandle,
} from "./canvas-project-types";

type GenerationDeliveryApi = ReturnType<typeof useCanvasGenerationDelivery>;

type UseCanvasGenerationRunnerParams = {
    projectId: string;
    accountId: string;
    mediaScope: string;
    loadedProjectId: string | null;
    pageScope: CanvasPageScopeHandle;
    editorAccess: CanvasEditorAccessHandle;
    documentEditor: CanvasDocumentHandle["editor"];
    setNodes: CanvasDocumentHandle["setNodes"];
    setConnections: CanvasDocumentHandle["setConnections"];
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    generationRequestsRef: MutableRefObject<Map<string, CanvasGenerationRequest>>;
    imageDeliveryReceiptsRef: MutableRefObject<Map<string, CanvasImageDeliveryReceipt>>;
    generateNodeRef: MutableRefObject<((nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, document?: CanvasPromptDocument) => Promise<void>) | null>;
    resumeMediaTaskRef: MutableRefObject<((node: CanvasNodeData) => Promise<void>) | null>;
    effectiveConfig: AiConfig;
    isAiConfigReady: (config: AiConfig, model: string, capability: "image" | "text" | "video" | "audio") => boolean;
    platformDirectory: PlatformDirectoryHandle;
    blockNewAccountMediaRequest: (generation?: boolean) => Promise<boolean>;
    preserveNodeHistory: (node: CanvasNodeData) => Promise<CanvasNodeData>;
    observeTaskUpdate: ObserveTaskUpdateCallback;
    delivery: GenerationDeliveryApi;
    setTransientImageByNode: Dispatch<SetStateAction<Record<string, CanvasTransientTaskImage[]>>>;
    setExpandedBatchNodeIds: Dispatch<SetStateAction<Set<string>>>;
    message: AntdMessageApi;
    t: CanvasTranslate;
};

export function useCanvasGenerationRunner({
    projectId,
    accountId,
    mediaScope,
    loadedProjectId,
    pageScope,
    editorAccess,
    documentEditor,
    setNodes,
    setConnections,
    nodesRef,
    connectionsRef,
    generationRequestsRef,
    imageDeliveryReceiptsRef,
    generateNodeRef,
    resumeMediaTaskRef,
    effectiveConfig,
    isAiConfigReady,
    platformDirectory,
    blockNewAccountMediaRequest,
    preserveNodeHistory,
    observeTaskUpdate,
    delivery,
    setTransientImageByNode,
    setExpandedBatchNodeIds,
    message,
    t,
}: UseCanvasGenerationRunnerParams) {
    const {
        showTaskMediaPreview,
        startGenerationRequest,
        taskRunId,
        reportGenerationProgress,
        beginTaskObservation,
        finishGenerationRequest,
        reportTaskIdentityFailure,
        persistGenerationTaskIdentity,
        prepareGenerationTarget,
        audioRequestOptions,
        imageRequestOptions,
        requireCloudProjectId,
        deliverViewerImage,
        deliverImageTaskResult,
        completeVideoNodeTask,
        pollVideoNodeTask,
        recordMediaTaskFailure,
    } = delivery;

    const handleGenerateNode = useCallback(
        async (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, promptDocument?: CanvasPromptDocument) => {
            if (!editorAccess.canEdit()) return;
            const initialNode = nodesRef.current.find((node) => node.id === nodeId);
            if (!initialNode || generationRequestsRef.current.has(nodeId)) return;
            let sourceNode: CanvasNodeData = withCanvasGenerationHistoryReceipts(initialNode, useGenerationHistoryStore.getState().records);
            if (sourceNode.metadata?.videoTaskId && !canvasVideoTaskSaveFailed(sourceNode)) { await pollVideoNodeTask(sourceNode); return; }
            if (sourceNode.metadata?.imageTaskId || sourceNode.metadata?.audioTaskId || sourceNode.type === "panorama:viewer" && sourceNode.metadata?.taskReviewRequired) { await resumeMediaTaskRef.current?.(sourceNode); return; }
            if ((sourceNode.metadata?.generationCards?.filter(card => isCanvasGenerationHistoryCard(card) && (card.status !== "success" || !card.resultIds?.length)).length || 0) >= 256) {
                message.warning("该节点的失败记录较多，请删除一些失败卡片后再生成。"); return;
            }
            if (hasUnsupportedCanvasOptions(sourceNode.metadata)) { message.warning(CANVAS_OPTION_UPDATE_MESSAGE); return; }
            const capturedMetadata = sourceNode.metadata;
            const submittedConfig = buildGenerationConfig(effectiveConfig, sourceNode, mode);
            const submittedOperation = mode === "image" && submittedConfig.channelMode === "remote" ? selectImageModelParameters(matchRemoteModel(platformDirectory.models, submittedConfig.model, "image") || undefined, submittedConfig).imageOperation : undefined;
            let submittedContext = buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, submittedOperation ? "" : prompt, submittedOperation ? undefined : promptDocument);
            if (submittedOperation) {
                const error = imageOperationInputError(submittedOperation, submittedContext.referenceImages.length, submittedContext.referenceVideos.length, submittedContext.referenceAudios.length);
                if (error) { message.warning(error); return; }
                submittedContext = { ...submittedContext, prompt: "", referenceImages: submittedOperation.kind === "swapFace" ? orderSwapFaceImages(submittedContext.referenceImages, capturedMetadata?.imageSwapFaceSourceId) : submittedContext.referenceImages };
            }
            if (submittedContext.invalidReferences?.length) {
                message.warning(`参考引用“${submittedContext.invalidReferences[0].label}”当前不可用，请重新连接素材或删除这处引用标签。`);
                return;
            }
            if (mode === "audio" && sourceNode.metadata?.audioVoiceAction !== "voice_design" && sourceNode.metadata?.audioVoiceSourceMode === "sample" && sourceNode.metadata.audioCloneSampleAssetId) {
                try {
                    const referenceAudios = appendSelectedAudioSample(submittedContext.referenceAudios, sourceNode.metadata.audioCloneSampleAssetId, useAssetStore.getState().assets);
                    submittedContext = { ...submittedContext, referenceAudios, audioCount: referenceAudios.length };
                } catch (error) {
                    message.warning(error instanceof Error ? error.message : "所选音频暂时不可用，请重新选择");
                    return;
                }
            }
            const runController = startGenerationRequest(nodeId, nodeId, nodeId);
            try {
                const baseGenerationConfig = buildGenerationConfig(effectiveConfig, sourceNode, mode, { hasVideoInput: submittedContext.referenceVideos.length > 0 });
                const generationConfig =
                    mode === "image"
                        ? freezeCanvasImageGenerationConfig(
                              baseGenerationConfig,
                              baseGenerationConfig.channelMode === "remote" ? (await resolvePlatformModel(baseGenerationConfig, baseGenerationConfig.model)) || undefined : undefined,
                          )
                        : baseGenerationConfig;
                const platformBoundaryError = platformRemoteCapabilityError(generationConfig, mode);
                if (platformBoundaryError) {
                    message.warning(platformBoundaryError);
                    return;
                }
                if (!isAiConfigReady(generationConfig, generationConfig.model, mode)) {
                    message.warning(generationConfigProblem(generationConfig, generationConfig.model, mode));
                    return;
                }
                if (mode !== "text" && (await blockNewAccountMediaRequest())) return;
                if (pageScope.signal.aborted || runController.signal.aborted || !editorAccess.canEdit() || !nodesRef.current.some((node) => node.id === nodeId)) return;

                const builtinPanel = sourceNode ? getNodeDefinition(sourceNode.type)?.useBuiltinPanel : undefined;
                if (sourceNode && builtinPanel?.writeBackToSelf && builtinPanel.mode === "image") {
                    const scene = prompt.trim();
                    if (!scene) return;
                    const outboundPrompt = buildCanvasNodeOutboundPrompt({
                        prompt: submittedContext.prompt,
                        promptPrefix: builtinPanel.promptPrefix,
                    });
                    const controller = runController;
                    const runId = beginTaskObservation(nodeId, "image", controller.signal);
                    observeTaskUpdate({ nodeId, kind: "image", runId }, "progress", (node) => ({ ...node, metadata: { ...node.metadata, generationPrompt: outboundPrompt, status: NODE_STATUS_LOADING, errorDetails: undefined } }));
                    try {
                        const context = { ...submittedContext, prompt: outboundPrompt };
                        const refs = context.referenceImages;
                        const result = refs.length
                            ? await requestEdit({ ...generationConfig, count: "1" }, context.prompt, refs, imageRequestOptions(nodeId, controller.signal))
                            : await requestGeneration({ ...generationConfig, count: "1" }, context.prompt, imageRequestOptions(nodeId, controller.signal));
                        await deliverViewerImage(sourceNode, result, controller.signal, scene, generationConfig.model);
                        if (result.error) message.warning(result.error);
                    } catch (error) {
                        if (!isGenerationCanceled(error)) {
                            recordMediaTaskFailure({ nodeId, kind: "image", runId, error, forceNodeError: true });
                        }
                    }
                    return;
                }

                if (runController.signal.aborted) return;
                try {
                    const adoptedSourceNode = isCanvasMediaKind(sourceNode.type) ? sourceNode : await preserveNodeHistory(sourceNode);
                    if (sourceNode.type === CanvasNodeType.Text) sourceNode = adoptedSourceNode;
                }
                catch (error) { console.error("Canvas history preservation failed", error); message.error({ key: `canvas-history-preservation:${projectId}`, content: historyPreservationErrorMessage(error) }); return; }
                if (runController.signal.aborted) return;
                const sourceTextContent = sourceNode?.type === CanvasNodeType.Text ? sourceNode.metadata?.content?.trim() || "" : "";
                const editingTextNode = mode === "text" && Boolean(sourceTextContent);
                const preparingOwnMedia = (mode === "image" || mode === "video") && sourceNode.type === mode;
                if (preparingOwnMedia) {
                    beginTaskObservation(nodeId, mode, runController.signal);
                    if (submittedContext.referenceImages.length || submittedContext.referenceVideos.length || submittedContext.referenceAudios.length) reportGenerationProgress(nodeId, runController.signal, { stage: "preparing" });
                }
                let generationContext: Awaited<ReturnType<typeof hydrateNodeGenerationContext>>;
                try {
                    const outboundPrompt = buildCanvasNodeOutboundPrompt({
                        prompt: submittedContext.prompt,
                        sourceText: editingTextNode ? sourceTextContent : "",
                        formatTextEdit: (source, instruction) => t("canvas.projectPage.editTextPrompt", { source, prompt: instruction }),
                    });
                    const capturedContext = { ...submittedContext, prompt: outboundPrompt };
                    generationContext = mode === "text"
                        ? await hydrateNodeGenerationContext(capturedContext) : capturedContext;
                } catch (error) {
                    if (!isGenerationCanceled(error)) {
                        const detail = error instanceof Error ? error.message : "参考素材暂时无法读取，请稍后再试";
                        if (preparingOwnMedia) {
                            const runId = taskRunId(runController.signal);
                            recordMediaTaskFailure({ nodeId, kind: mode, runId, error: new Error(detail), forceNodeError: true });
                        } else {
                            message.error(detail);
                        }
                    }
                    return;
                }
                const effectivePrompt = generationContext.prompt.trim();
                if (runController.signal.aborted || !editorAccess.canEdit()) {
                    return;
                }
                const reusesSourceNode = (mode === "text" && sourceNode?.type === CanvasNodeType.Text)
                    || (mode === "audio" && sourceNode?.type === CanvasNodeType.Audio)
                    || (mode === "video" && sourceNode?.type === CanvasNodeType.Video);
                const markSourceStatus = sourceNode?.type !== CanvasNodeType.Image && !editingTextNode && !reusesSourceNode;
                if (!effectivePrompt && (mode === "text" || mode === "audio")) {
                    return;
                }
                let generatedTargetNodeIds: string[] = [];
                let generatedTargets: Array<{ id: string; kind: Exclude<CanvasTaskObservationKind, "billing"> }> = [];
                let sourceStatusRunId: string | undefined;
                if (markSourceStatus) {
                    sourceStatusRunId = beginTaskObservation(nodeId, mode, runController.signal);
                    observeTaskUpdate({ nodeId, kind: mode, runId: sourceStatusRunId }, "progress", (node) => ({ ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } }));
                }

                try {
                    if (mode === "image") {
                        const count = Number(generationConfig.count);
                        const isImageNode = sourceNode?.type === CanvasNodeType.Image;
                        const reuseImageNode = isImageNode;
                        const referenceImages = generationContext.referenceImages;
                        const generationType = referenceImages.length ? ("edit" as const) : ("generation" as const);
                        const generationMetadata = buildImageGenerationMetadata(generationType, generationConfig, count, referenceImages);
                        const parentConfig = NODE_DEFAULT_SIZE[isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
                        const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                        const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                        const rootId = reuseImageNode ? nodeId : nanoid();
                        const imageIds = Array.from({ length: count }, () => nanoid());
                        const rootNode: CanvasNodeData = {
                            id: rootId,
                            type: CanvasNodeType.Image,
                            title: effectivePrompt.slice(0, 32) || "Generated Image",
                            position: {
                                x: reuseImageNode ? parentPosition.x : parentPosition.x + parentConfig.width + 96,
                                y: reuseImageNode ? parentPosition.y : parentPosition.y + parentConfig.height / 2 - imageConfig.height / 2,
                            },
                            width: reuseImageNode ? sourceNode?.width || imageConfig.width : imageConfig.width,
                            height: reuseImageNode ? sourceNode?.height || imageConfig.height : imageConfig.height,
                            metadata: {
                                primaryImageId: undefined,
                                imageTaskId: undefined,
                                latestGeneratedPrimaryTaskId: undefined,
                                imageTaskRecoveryBlocked: undefined,
                                taskReviewRequired: undefined,
                                deletedImageResults: undefined,
                                prompt: submittedOperation ? capturedMetadata?.prompt : effectivePrompt,
                                generationPrompt: effectivePrompt,
                                status: NODE_STATUS_LOADING,
                                images: imageIds.map((id, generationResultOrdinal) => ({ id, generationResultOrdinal, status: NODE_STATUS_LOADING, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" })),
                                ...generationMetadata,
                            },
                        };

                        if (reuseImageNode) {
                            const preparationAccepted = observeTaskUpdate(
                                { nodeId: rootId, kind: "image", runId: taskRunId(runController.signal) },
                                "progress",
                                (node) => ({
                                    ...node,
                                    metadata: mergeCanvasGenerationStart(node.metadata, capturedMetadata, { ...rootNode.metadata,
                                        images: rootNode.metadata?.images, errorDetails: undefined }),
                                }),
                            );
                            if (!preparationAccepted) return;
                        } else {
                            const generationNodes = [
                                ...nodesRef.current.map((node) =>
                                    node.id === nodeId
                                        ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } }
                                        : node,
                                ),
                                rootNode,
                            ];
                            nodesRef.current = generationNodes;
                            documentEditor.command(() => {
                                setNodes(generationNodes);
                                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]);
                            });
                        }
                        generatedTargetNodeIds = [rootId];
                        generatedTargets = [{ id: rootId, kind: "image" }];

                        const controller = rootId === nodeId ? runController : startGenerationRequest(rootId, nodeId, nodeId, runController);
                        const runId = reuseImageNode ? taskRunId(controller.signal) : beginTaskObservation(rootId, "image", controller.signal);
                        let hasSuccess = false;
                        let hasFailure = false;
                        let reviewRequired = false;
                        let recoveryBlocked = false;
                        let firstError = "";
                        let generatedImages: Array<CanvasImageTaskBatchSlot<GeneratedImage>> = [];
                        let batchTaskId: string | undefined;
                        const recordedBatchImages: CanvasNodeImage[] = [];
                        const deliveredSlotIds = new Set<string>();
                        const batchCanceled = await withGenerationRequestCleanup(
                            async () => {
                                try {
                                    const batch = await requestCanvasImageTaskBatch(imageIds.map((slotId, resultOrdinal) => ({ slotId, resultOrdinal })), count, (frozenCount) =>
                                        referenceImages.length
                                            ? requestEdit({ ...generationConfig, count: frozenCount }, effectivePrompt, referenceImages, imageRequestOptions(rootId, controller.signal))
                                            : requestGeneration({ ...generationConfig, count: frozenCount }, effectivePrompt, imageRequestOptions(rootId, controller.signal)),
                                    );
                                    generatedImages = batch.slots;
                                    batchTaskId = batch.taskId;
                                    const readable = generatedImages.flatMap((slot): CanvasTransientTaskImage[] => {
                                        if (slot.status !== "success" || !batchTaskId) return [];
                                        const identity = platformImageTaskResultIdentity(slot.image.dataUrl);
                                        return identity?.taskId === batchTaskId && identity.ordinal === slot.resultOrdinal
                                            ? [{ scope: mediaScope, taskId: batchTaskId, runId, slotId: slot.slotId, resultOrdinal: slot.resultOrdinal, url: slot.image.dataUrl }] : [];
                                    });
                                    if (readable.length && !controller.signal.aborted && !pageScope.signal.aborted) {
                                        setTransientImageByNode((current) => ({ ...current, [rootId]: readable }));
                                    }
                                    if (batch.error) {
                                        firstError = batch.error;
                                        hasFailure = true;
                                    }
                                    const failedSlots = generatedImages.filter((slot) => slot.status === "error");
                                    if (failedSlots.length) {
                                        hasFailure = true;
                                        if (!firstError) firstError = failedSlots[0].error;
                                        for (const failure of failedSlots) observeTaskUpdate({ nodeId: rootId, kind: "image", runId, slotId: failure.slotId }, "failed", (node) => ({ ...node, metadata: { ...node.metadata, images: node.metadata?.images?.map((image) => image.id === failure.slotId ? { ...image, status: NODE_STATUS_ERROR, errorDetails: failure.error } : image) } }));
                                    }
                                    const originalSlotIds = new Set(imageIds);
                                    const extraSlots = generatedImages.filter((slot) => slot.status === "success" && !originalSlotIds.has(slot.slotId));
                                    if (extraSlots.length) {
                                        const generationTaskId = batchTaskId;
                                        for (const slot of extraSlots) observeTaskUpdate({ nodeId: rootId, kind: "image", runId, taskId: generationTaskId, slotId: slot.slotId }, "progress", (node) => {
                                            const images = [...(node.metadata?.images || []), { id: slot.slotId, generationTaskId, generationResultOrdinal: slot.resultOrdinal, status: NODE_STATUS_LOADING, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" }];
                                            return { ...node, metadata: { ...node.metadata, images, count: images.length } };
                                        });
                                    }
                                } catch (error) {
                                    if (isGenerationCanceled(error)) return true;
                                    firstError = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                                    hasFailure = true;
                                    reviewRequired = isPlatformTaskReviewRequired(error);
                                    for (const slot of nodesRef.current.find((node) => node.id === rootId)?.metadata?.images || []) observeTaskUpdate({ nodeId: rootId, kind: "image", runId, slotId: slot.id }, "failed", (node) => ({ ...node, metadata: { ...node.metadata, ...(reviewRequired ? { taskReviewRequired: true } : {}), images: node.metadata?.images?.map((image) => image.id === slot.id ? { ...image, status: NODE_STATUS_ERROR, errorDetails: firstError } : image) } }), undefined, platformGenerationTiming(error));
                                }
                                for (const generated of generatedImages) {
                                    if (generated.status === "error") continue;
                                    const { slotId: imageId, resultOrdinal, image } = generated;
                                    const taskId = batchTaskId;
                                    try {
                                        if (taskId) {
                                            const outcome = await deliverImageTaskResult({
                                                nodeId: rootId,
                                                slotId: imageId,
                                                resultOrdinal,
                                                taskId,
                                                image,
                                                signal: controller.signal,
                                                title: effectivePrompt.slice(0, 32),
                                                prompt: effectivePrompt,
                                                model: generationConfig.model,
                                                source: "canvas-image",
                                            });
                                            if (outcome === "bound" || outcome === "handled") {
                                                deliveredSlotIds.add(imageId);
                                                const current = nodesRef.current.find((node) => node.id === rootId);
                                                hasSuccess = hasSuccess || Boolean(current?.metadata?.images?.some((item) => item.generationTaskId === taskId && item.status === "success" && item.storageKey));
                                                const primary = current?.metadata?.images?.find((item) => item.id === current.metadata?.primaryImageId);
                                                if (primary?.id === imageId) {
                                                    const imageSize = fitNodeSize(primary.naturalWidth || imageConfig.width, primary.naturalHeight || imageConfig.height, imageConfig.width, imageConfig.height);
                                                    observeTaskUpdate({ nodeId: rootId, kind: "image", runId, taskId, slotId: imageId }, "completed", (node) => node.metadata?.primaryImageId === imageId ? { ...node, ...imageSize } : node);
                                                }
                                            }
                                        } else {
                                            const uploaded = await uploadImage(image.blob || image.dataUrl, { signal: controller.signal });
                                            const displayUrl = uploaded.url || (image.blob ? "" : image.dataUrl);
                                            const historyId = nanoid();
                                            recordCanvasMediaOutput({ id: historyId, status: "success", kind: "image", origin: "ai", source: "canvas-image", canvasNodeId: canvasNodeHistoryKey(projectId, rootId), title: effectivePrompt.slice(0, 32), prompt: effectivePrompt, model: generationConfig.model, storageKey: uploaded.storageKey, fallbackUrl: displayUrl, width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType });
                                            const item: CanvasNodeImage = { id: imageId, generationHistoryRecordId: historyId, status: NODE_STATUS_SUCCESS, content: durableMediaContent(uploaded.storageKey, displayUrl), storageKey: uploaded.storageKey, ...(uploaded.width ? { naturalWidth: uploaded.width } : {}), ...(uploaded.height ? { naturalHeight: uploaded.height } : {}), bytes: uploaded.bytes, mimeType: uploaded.mimeType };
                                            recordedBatchImages.push(item);
                                            const imageSize = fitNodeSize(uploaded.width || imageConfig.width, uploaded.height || imageConfig.height, imageConfig.width, imageConfig.height);
                                            observeTaskUpdate({ nodeId: rootId, kind: "image", runId, slotId: imageId }, "completed", (node) => {
                                                const images = node.metadata?.images?.map((current) => current.id === imageId ? item : current) || [];
                                                if (node.metadata?.primaryImageId) return { ...node, metadata: { ...node.metadata, images } };
                                                return {
                                                    ...node,
                                                    ...imageSize,
                                                    metadata: {
                                                        ...node.metadata,
                                                        content: item.content,
                                                        storageKey: item.storageKey,
                                                        naturalWidth: item.naturalWidth,
                                                        naturalHeight: item.naturalHeight,
                                                        bytes: item.bytes,
                                                        mimeType: item.mimeType,
                                                        images,
                                                        primaryImageId: imageId,
                                                    },
                                                };
                                            });
                                            hasSuccess = true;
                                            deliveredSlotIds.add(imageId);
                                        }
                                    } catch (error) {
                                        if (isGenerationCanceled(error)) return true;
                                        recoveryBlocked = recoveryBlocked || pausesAutomaticImageRecovery(error);
                                        const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                                        if (!firstError) firstError = errorDetails;
                                        hasFailure = true;
                                        observeTaskUpdate({ nodeId: rootId, kind: "image", runId, slotId: imageId }, "failed", (node) => ({ ...node, metadata: { ...node.metadata, images: node.metadata?.images?.map((current) => current.id === imageId ? { ...current, status: NODE_STATUS_ERROR, errorDetails } : current) } }));
                                    }
                                }
                                return false;
                            },
                            () => {
                                if (controller.signal.aborted || pageScope.signal.aborted) setTransientImageByNode((current) => {
                                    if (current[rootId]?.[0]?.runId !== runId) return current;
                                    const { [rootId]: _cancelled, ...remaining } = current;
                                    return remaining;
                                });
                                if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                            },
                        );
                        if (batchCanceled) return;
                        if (controller.signal.aborted) return;
                        if (hasFailure && hasSuccess) {
                            message.warning(t("canvas.projectPage.partialFailed"));
                        }
                        const latestGeneratedImage = recordedBatchImages[recordedBatchImages.length - 1];
                        if (latestGeneratedImage) {
                            const latestImageSize = fitNodeSize(latestGeneratedImage.naturalWidth || imageConfig.width, latestGeneratedImage.naturalHeight || imageConfig.height, imageConfig.width, imageConfig.height);
                            observeTaskUpdate({ nodeId: rootId, kind: "image", runId }, "progress", (node) => ({
                                ...node,
                                ...latestImageSize,
                                metadata: {
                                    ...node.metadata,
                                    content: latestGeneratedImage.content,
                                    storageKey: latestGeneratedImage.storageKey,
                                    generationHistoryRecordId: latestGeneratedImage.generationHistoryRecordId,
                                    naturalWidth: latestGeneratedImage.naturalWidth,
                                    naturalHeight: latestGeneratedImage.naturalHeight,
                                    bytes: latestGeneratedImage.bytes,
                                    mimeType: latestGeneratedImage.mimeType,
                                    primaryImageId: latestGeneratedImage.id,
                                },
                            }));
                        }
                        const terminalResultOrdinals = new Set(generatedImages.filter((slot) => slot.status === "success").map((slot) => slot.resultOrdinal));
                        const currentImageNode = nodesRef.current.find((node) => node.id === rootId);
                        const taskId = currentImageNode?.metadata?.imageTaskId;
                        if (taskId && currentImageNode?.metadata) {
                            const completion = canvasImageTaskCompletion(currentImageNode.metadata, taskId, terminalResultOrdinals, firstError);
                            const deliveryPatch = completion.patch;
                            const completionPatch = {
                                ...deliveryPatch,
                                ...(Object.hasOwnProperty.call(deliveryPatch, "imageTaskId") ? { latestGeneratedPrimaryTaskId: undefined } : {}),
                            };
                            try {
                                await persistGenerationTaskIdentity(rootId, {
                                    ...completionPatch,
                                    ...(recoveryBlocked ? { imageTaskRecoveryBlocked: true } : { imageTaskRecoveryBlocked: undefined }),
                                    ...(reviewRequired ? { taskReviewRequired: true } : {}),
                                }, { kind: "image", runId, taskId, phase: completion.phase, persistencePhase: "accepted", fitMedia: Boolean(completionPatch.primaryImageId) && !canvasImageTaskUsesServerLayout(currentImageNode, taskId), signal: controller.signal });
                                if (Object.prototype.hasOwnProperty.call(completionPatch, "imageTaskId")) {
                                    for (const key of imageDeliveryReceiptsRef.current.keys()) {
                                        if (key.startsWith(`${taskId}\u0000`)) imageDeliveryReceiptsRef.current.delete(key);
                                    }
                                }
                            } catch (error) {
                                reportTaskIdentityFailure(error);
                            }
                        } else {
                            observeTaskUpdate({ nodeId: rootId, kind: "image", runId }, "completed", (node) => ({ ...node, metadata: { ...node.metadata, ...canvasImageBatchCompletion(hasSuccess, firstError), ...imageTaskDeliveryPatch(generatedImages, deliveredSlotIds) } }));
                        }
                        return;
                    }

                    if (mode === "video") {
                        const spec = nodeSizeFromRatio(generationConfig.size, NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, NODE_DEFAULT_SIZE[CanvasNodeType.Video].height) || NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                        const reuseVideoNode = sourceNode?.type === CanvasNodeType.Video;
                        const videoId = reuseVideoNode ? nodeId : nanoid();
                        const parent = sourceNode?.position || { x: 0, y: 0 };
                        const videoNode: CanvasNodeData = {
                            id: videoId,
                            type: CanvasNodeType.Video,
                            title: effectivePrompt.slice(0, 32) || "Generated Video",
                            position: reuseVideoNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y },
                            width: reuseVideoNode ? sourceNode.width : spec.width,
                            height: reuseVideoNode ? sourceNode.height : spec.height,
                            metadata: {
                                videoTaskId: undefined,
                                videoTaskProvider: undefined,
                                taskReviewRequired: undefined,
                                prompt: effectivePrompt,
                                generationPrompt: effectivePrompt,
                                status: NODE_STATUS_LOADING,
                                model: generationConfig.model,
                                videoVariantId: generationConfig.videoVariantId,
                                videoAspectRatio: generationConfig.videoAspectRatio,
                                size: generationConfig.size,
                                seconds: generationConfig.videoSeconds,
                                vquality: generationConfig.vquality,
                                generateAudio: generationConfig.videoGenerateAudio,
                                watermark: generationConfig.videoWatermark,
                                videoMode: generationConfig.videoMode,
                                references: generationReferenceUrls(generationContext),
                            },
                        };
                        if (reuseVideoNode) {
                            observeTaskUpdate({ nodeId, kind: "video", runId: taskRunId(runController.signal) }, "progress", (node) => ({
                                ...node, metadata: mergeCanvasGenerationStart(node.metadata, capturedMetadata, { ...videoNode.metadata, errorDetails: undefined }),
                            }));
                        } else {
                            const generationNodes = [
                                ...nodesRef.current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)),
                                videoNode,
                            ];
                            nodesRef.current = generationNodes;
                            documentEditor.command(() => {
                                setNodes(generationNodes);
                                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: videoId }]);
                            });
                        }
                        generatedTargetNodeIds = [videoId];
                        generatedTargets = [{ id: videoId, kind: "video" }];
                        const controller = startGenerationRequest(videoId, nodeId, nodeId, runController);
                        const videoRunId = beginTaskObservation(videoId, "video", controller.signal);
                        try {
                            await completeVideoNodeTask(
                                videoId,
                                generationConfig,
                                effectivePrompt,
                                generationContext.referenceImages,
                                controller.signal,
                                {
                                    size: generationConfig.size,
                                    seconds: generationConfig.videoSeconds,
                                    vquality: generationConfig.vquality,
                                    generateAudio: generationConfig.videoGenerateAudio,
                                    watermark: generationConfig.videoWatermark,
                                    videoMode: generationConfig.videoMode,
                                    videoVariantId: generationConfig.videoVariantId,
                                    videoAspectRatio: generationConfig.videoAspectRatio,
                                    references: generationReferenceUrls(generationContext),
                                },
                                generationContext.referenceVideos,
                                generationContext.referenceAudios,
                            );
                        } catch (error) {
                            if (!isGenerationCanceled(error)) {
                                recordMediaTaskFailure({ nodeId: videoId, kind: "video", runId: videoRunId, error, forceNodeError: true });
                            }
                        } finally {
                            finishGenerationRequest(videoId, controller);
                        }
                        return;
                    }

                    if (mode === "audio") {
                        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                        const reuseAudioNode = sourceNode?.type === CanvasNodeType.Audio;
                        const audioId = reuseAudioNode ? nodeId : nanoid();
                        const parent = sourceNode?.position || { x: 0, y: 0 };
                        const audioNode: CanvasNodeData = {
                            id: audioId,
                            type: CanvasNodeType.Audio,
                            title: effectivePrompt.slice(0, 32) || "Generated Audio",
                            position: reuseAudioNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y + ((sourceNode?.height || spec.height) - spec.height) / 2 },
                            width: reuseAudioNode ? sourceNode.width : spec.width,
                            height: reuseAudioNode ? sourceNode.height : spec.height,
                            metadata: { prompt: effectivePrompt, generationPrompt: effectivePrompt, status: NODE_STATUS_LOADING, ...buildAudioGenerationMetadata(generationConfig) },
                        };
                        if (reuseAudioNode) {
                            documentEditor.command(() => {
                                setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: mergeCanvasGenerationStart(node.metadata, capturedMetadata, { ...audioNode.metadata, errorDetails: undefined }) } : node)));
                            });
                        } else {
                            const generationNodes = [
                                ...nodesRef.current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)),
                                audioNode,
                            ];
                            nodesRef.current = generationNodes;
                            documentEditor.command(() => {
                                setNodes(generationNodes);
                                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: audioId }]);
                            });
                        }
                        generatedTargetNodeIds = [audioId];
                        generatedTargets = [{ id: audioId, kind: "audio" }];
                        const controller = startGenerationRequest(audioId, nodeId, nodeId, runController);
                        const runId = beginTaskObservation(audioId, "audio", controller.signal);
                        try {
                            const audio = await requestCanvasAudioGeneration(generationConfig, effectivePrompt, {
                                ...audioRequestOptions(audioId, controller.signal),
                                cloudProjectId: requireCloudProjectId,
                                prepareCanvasTarget: preparationSignal => prepareGenerationTarget(audioId, "audio", preparationSignal),
                                signal: controller.signal,
                                taskId: generationConfig.channelMode === "remote" ? sourceNode.metadata?.audioTaskId : undefined,
                                clientContext: { canvasId: projectId, nodeId: audioId },
                                images: generationContext.referenceImages,
                                videos: generationContext.referenceVideos,
                                audios: generationContext.referenceAudios,
                                onPreview: (url, taskId) => showTaskMediaPreview(audioId, controller.signal, url, taskId),
                                onTaskId: async (audioTaskId, rejection) => persistGenerationTaskIdentity(audioId, { audioTaskId }, {
                                    kind: "audio", runId, taskId: audioTaskId, phase: "progress", persistencePhase: "before-request", signal: controller.signal, rejection,
                                }),
                            });
                            const historyRecord = recordCanvasMediaOutput({ ...(audio.taskId ? { id: `light:${audio.taskId}:0`, resultIdentity: `canvas-audio-task:${audio.taskId}:0` } : {}), status: "success", kind: "audio", origin: "ai", source: "canvas-audio", canvasNodeId: canvasNodeHistoryKey(projectId, audioId), title: effectivePrompt.slice(0, 32), prompt: effectivePrompt, model: generationConfig.model, storageKey: audio.storageKey, fallbackUrl: audio.url, bytes: audio.bytes, mimeType: audio.mimeType, durationMs: audio.durationMs });
                            controller.signal.throwIfAborted();
                            pageScope.signal.throwIfAborted();
                            observeTaskUpdate({ nodeId: audioId, kind: "audio", runId, resultId: historyRecord?.id }, "completed", (node) => ({ ...node, metadata: { ...replaceAudioMetadata(node.metadata, audio), audioTaskId: undefined, generationHistoryRecordId: historyRecord?.id, generationRunId: runId } }));
                        } catch (error) {
                            if (!isGenerationCanceled(error)) {
                                recordMediaTaskFailure({ nodeId: audioId, kind: "audio", runId, error, forceNodeError: true });
                            }
                        } finally {
                            finishGenerationRequest(audioId, controller);
                        }
                        return;
                    }

                    const textCount = getGenerationCount(String(sourceNode?.metadata?.textCount || 1));
                    const parentConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                    const textConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                    const reuseTextNode = sourceNode?.type === CanvasNodeType.Text;
                    const rootId = reuseTextNode ? nodeId : nanoid();
                    const textIds = Array.from({ length: textCount }, () => nanoid());
                    const rootNode: CanvasNodeData = {
                        id: rootId,
                        type: CanvasNodeType.Text,
                        title: reuseTextNode ? sourceNode.title : effectivePrompt.slice(0, 32) || "Generated Text",
                        position: reuseTextNode ? sourceNode.position : { x: parentPosition.x + parentConfig.width + 96, y: parentPosition.y + parentConfig.height / 2 - textConfig.height / 2 },
                        width: reuseTextNode ? sourceNode.width : textConfig.width,
                        height: reuseTextNode ? sourceNode.height : textConfig.height,
                        metadata: {
                            prompt: editingTextNode ? prompt : effectivePrompt,
                            generationPrompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            errorDetails: undefined,
                            fontSize: reuseTextNode ? sourceNode.metadata?.fontSize ?? 14 : 14,
                            model: generationConfig.model,
                            reasoningEffort: generationConfig.reasoningEffort,
                            textCount,
                            texts: textIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "" })),
                            primaryTextId: sourceTextContent ? undefined : textIds[0],
                        },
                    };
                    documentEditor.command(() => {
                        setNodes((prev) =>
                            reuseTextNode
                                ? prev.map((node) => (node.id === nodeId ? { ...node, metadata: mergeCanvasGenerationStart(node.metadata, capturedMetadata, rootNode.metadata) } : node))
                                : [...prev, rootNode],
                        );
                        if (!reuseTextNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]);
                    });
                    generatedTargetNodeIds = [rootId];
                    generatedTargets = [{ id: rootId, kind: "text" }];

                    const controller = rootId === nodeId ? runController : startGenerationRequest(rootId, nodeId, nodeId, runController);
                    const runId = beginTaskObservation(rootId, "text", controller.signal);
                    const recordedTexts: CanvasNodeText[] = [];
                    const results = await Promise.all(
                        textIds.map(async (textId): Promise<CanvasNodeText | null> => {
                            let streamed = "";
                            try {
                                const answer = await requestImageQuestion(
                                    generationConfig,
                                    buildNodeResponseMessages({ ...generationContext, prompt: effectivePrompt }),
                                    (text) => {
                                        streamed = text;
                                        observeTaskUpdate({ nodeId: rootId, kind: "text", runId, slotId: textId }, "progress", (node) => ({ ...node, metadata: { ...node.metadata, ...(node.metadata?.primaryTextId === textId ? { content: text } : {}), texts: node.metadata?.texts?.map((item) => item.id === textId ? { ...item, content: text } : item) } }));
                                    },
                                    { signal: controller.signal },
                                );
                                const content = answer || streamed;
                                const historyRecord = await recordDurableOutput({ status: "success", kind: "text", origin: "ai", source: "canvas-text", resultIdentity: `canvas-text:${projectId}:${textId}`, canvasNodeId: canvasNodeHistoryKey(projectId, rootId), title: effectivePrompt.slice(0, 32), prompt: effectivePrompt, model: generationConfig.model, text: content });
                                controller.signal.throwIfAborted();
                                pageScope.signal.throwIfAborted();
                                const completedText = { id: textId, status: NODE_STATUS_SUCCESS, content, ...(historyRecord ? { generationHistoryRecordId: historyRecord.id, generationHistoryText: content } : {}) } satisfies CanvasNodeText;
                                if (historyRecord) recordedTexts.push(completedText);
                                observeTaskUpdate({ nodeId: rootId, kind: "text", runId, slotId: textId, resultId: historyRecord?.id }, "completed", (node) => ({ ...node, metadata: { ...node.metadata, ...(node.metadata?.primaryTextId === textId ? { content } : {}), ...(node.metadata?.primaryTextId === textId && historyRecord ? { generationHistoryRecordId: historyRecord.id, generationHistoryText: content } : {}), texts: node.metadata?.texts?.map((item) => item.id === textId ? completedText : item) } }));
                                return completedText;
                            } catch (error) {
                                if (isGenerationCanceled(error)) return null;
                                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                                observeTaskUpdate({ nodeId: rootId, kind: "text", runId, slotId: textId }, "failed", (node) => ({ ...node, metadata: { ...node.metadata, texts: node.metadata?.texts?.map((item) => item.id === textId ? { ...item, status: NODE_STATUS_ERROR, errorDetails } : item) } }));
                                return { id: textId, status: NODE_STATUS_ERROR, content: "", errorDetails } satisfies CanvasNodeText;
                            }
                        }),
                    );
                    if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                    if (controller.signal.aborted) return;
                    const completedTexts = results.flatMap((item) => (item?.status === NODE_STATUS_SUCCESS ? [item] : []));
                    const failedTexts = results.filter((item) => item?.status === NODE_STATUS_ERROR);
                    const firstText = completedTexts[0];
                    const latestText = recordedTexts[recordedTexts.length - 1] || firstText;
                    if (completedTexts.length <= 1) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== rootId)));
                    if (failedTexts.length) message.error(firstText ? t("canvas.projectPage.partialTextFailed") : failedTexts[0]?.errorDetails || t("canvas.projectPage.generationFailed"));
                    observeTaskUpdate({ nodeId: rootId, kind: "text", runId, resultId: firstText?.generationHistoryRecordId }, firstText ? "completed" : "failed", (node) => {
                        const primaryText = resolveCanvasTextPrimary(completedTexts, latestText?.id || node.metadata?.primaryTextId);
                        if (primaryText) {
                            return { ...node, metadata: { ...node.metadata, content: primaryText.content, primaryTextId: primaryText.primaryTextId, generationHistoryRecordId: primaryText.generationHistoryRecordId, generationHistoryText: primaryText.generationHistoryText, status: NODE_STATUS_SUCCESS, errorDetails: undefined } };
                        }
                        if (reuseTextNode && sourceTextContent) {
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    content: sourceNode.metadata?.content,
                                    primaryTextId: sourceNode.metadata?.primaryTextId,
                                    generationHistoryRecordId: sourceNode.metadata?.generationHistoryRecordId,
                                    generationHistoryText: sourceNode.metadata?.generationHistoryText,
                                    texts: sourceNode.metadata?.texts,
                                    status: NODE_STATUS_SUCCESS,
                                    errorDetails: undefined,
                                },
                            };
                        }
                        return { ...node, metadata: { ...node.metadata, content: "", primaryTextId: undefined, generationHistoryRecordId: undefined, generationHistoryText: undefined, status: NODE_STATUS_ERROR, errorDetails: t("canvas.projectPage.generationFailed") } };
                    });
                } catch (error) {
                    if (isGenerationCanceled(error)) return;
                    const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                    const reviewRequired = isPlatformTaskReviewRequired(error);
                    const hasObservedMediaTarget = generatedTargets.some((item) => item.kind !== "text");
                    const isAudioPrepError = mode === "audio" && Boolean(canvasDiagnosticErrorCode(error)?.startsWith("REFERENCE_PREPARATION_"));
                    if (isAudioPrepError && !hasObservedMediaTarget) {
                        message.error({ content: errorDetails, key: `audio-preparation:${nodeId}` });
                    } else if (shouldShowCanvasGenerationErrorToast({ hasObservedTargetNode: hasObservedMediaTarget })) {
                        (reviewRequired ? message.warning : message.error)(errorDetails);
                    }
                    const targetIds = new Set(generatedTargetNodeIds);
                    if (markSourceStatus && !targetIds.has(nodeId) && sourceStatusRunId) {
                        const source = nodesRef.current.find((item) => item.id === nodeId);
                        if (source?.metadata?.status === NODE_STATUS_LOADING) {
                            observeTaskUpdate({ nodeId, kind: mode, runId: sourceStatusRunId }, "completed", (item) => ({
                                ...item,
                                metadata: {
                                    ...item.metadata,
                                    status: sourceNode.metadata?.status || NODE_STATUS_SUCCESS,
                                    errorDetails: sourceNode.metadata?.errorDetails,
                                },
                            }));
                        }
                    }
                    const runId = taskRunId(runController.signal);
                    for (const target of generatedTargets) {
                        if (target.kind === "text") {
                            observeTaskUpdate({ nodeId: target.id, kind: "text", runId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } }), undefined, platformGenerationTiming(error));
                        } else {
                            recordMediaTaskFailure({ nodeId: target.id, kind: target.kind, runId, error, forceNodeError: true });
                        }
                    }
                }
            } catch (error) {
                if (!isGenerationCanceled(error)) message.error(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
            } finally {
                finishGenerationRequest(nodeId, runController);
            }
        },
        [audioRequestOptions, beginTaskObservation, blockNewAccountMediaRequest, completeVideoNodeTask, connectionsRef, deliverImageTaskResult, deliverViewerImage, documentEditor, editorAccess, effectiveConfig, finishGenerationRequest, generationRequestsRef, imageDeliveryReceiptsRef, imageRequestOptions, isAiConfigReady, mediaScope, message, nodesRef, observeTaskUpdate, pageScope, persistGenerationTaskIdentity, platformDirectory.models, pollVideoNodeTask, prepareGenerationTarget, preserveNodeHistory, projectId, recordMediaTaskFailure, reportGenerationProgress, reportTaskIdentityFailure, requireCloudProjectId, resumeMediaTaskRef, setConnections, setExpandedBatchNodeIds, setNodes, setTransientImageByNode, showTaskMediaPreview, startGenerationRequest, t, taskRunId],
    );

    useEffect(() => {
        generateNodeRef.current = handleGenerateNode;
    }, [generateNodeRef, handleGenerateNode]);

    const handleRetryNode = useCallback(
        async (node: CanvasNodeData, imageId?: string, recoverArchive = false) => {
            if (!editorAccess.canEdit()) return;
            if (generationRequestsRef.current.has(node.id)) return;
            if (node.type === CanvasNodeType.Video && node.metadata?.taskReviewRequired) {
                if (!canvasVideoReviewOwnsSelection(node)) {
                    message.warning("这是一条历史任务记录，请切换到最新任务后核对平台状态。");
                    return;
                }
                if (node.metadata.videoTaskId) {
                    await pollVideoNodeTask(node);
                    return;
                }
                message.warning("当前任务记录暂时无法匹配，请稍后核对平台状态。");
                return;
            }
            if (node.metadata?.taskReviewRequired && !node.metadata?.imageTaskId && !node.metadata?.videoTaskId && !node.metadata?.audioTaskId) {
                message.warning("原任务编号尚未恢复，请重新打开画布或联系管理员核查");
                return;
            }
            if (node.metadata?.videoTaskId) {
                await pollVideoNodeTask(node);
                return;
            }
            if (node.type === CanvasNodeType.Text) {
                const prompt = (node.metadata?.prompt || "").trim();
                if (!prompt) {
                    message.warning(t("canvas.projectPage.retryPromptMissing"));
                    return;
                }
                await handleGenerateNode(node.id, "text", prompt, node.metadata?.promptDocument);
                return;
            }
            if (node.type === "panorama:viewer" && !node.metadata?.imageTaskId) {
                await handleGenerateNode(node.id, "image", node.metadata?.prompt || "", node.metadata?.promptDocument);
                return;
            }
            const sourceNode = node;
            const savedImageMetadata = hasImageTaskIdentity(node) || node.type === CanvasNodeType.Image ? node.metadata : undefined;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const retryMode: CanvasNodeGenerationMode = node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image";
            const resumingImageTask = retryMode === "image" && Boolean(node.metadata?.imageTaskId);
            const resumingPlatformTask = resumingImageTask || (retryMode === "audio" && Boolean(node.metadata?.audioTaskId));
            if (!resumingPlatformTask && hasUnsupportedCanvasOptions(node.metadata)) { message.warning(CANVAS_OPTION_UPDATE_MESSAGE); return; }
            if (!resumingPlatformTask && retryMode !== "text" && (await blockNewAccountMediaRequest())) return;
            const retryConfig = buildRetryGenerationConfig(effectiveConfig, sourceNode, node, retryMode);
            const generationConfig = resumingPlatformTask ? { ...retryConfig, channelMode: "remote" as const } : retryConfig;
            if (!resumingPlatformTask && retryMode === "image" && generationConfig.channelMode === "remote"
                && selectImageModelParameters(matchRemoteModel(platformDirectory.models, generationConfig.model, "image") || undefined, generationConfig).imageOperation) {
                await handleGenerateNode(node.id, "image", "");
                return;
            }
            const platformBoundaryError = platformRemoteCapabilityError(generationConfig, retryMode);
            if (!resumingPlatformTask && platformBoundaryError) {
                message.warning(platformBoundaryError);
                return;
            }
            if (!resumingPlatformTask && !isAiConfigReady(generationConfig, generationConfig.model, retryMode)) {
                message.warning(generationConfigProblem(generationConfig, generationConfig.model, retryMode));
                return;
            }

            let retryContext = hasSavedImageMetadata || resumingPlatformTask ? null : buildNodeGenerationContext(sourceNode.id, nodesRef.current, connectionsRef.current, sourceNode.metadata?.prompt || "", sourceNode.metadata?.promptDocument);
            if (retryContext?.invalidReferences?.length) {
                message.warning(`参考引用“${retryContext.invalidReferences[0].label}”当前不可用，请重新连接素材或删除这处引用标签。`);
                return;
            }
            if (retryMode === "audio" && retryContext && sourceNode.metadata?.audioVoiceAction !== "voice_design" && sourceNode.metadata?.audioVoiceSourceMode === "sample" && sourceNode.metadata.audioCloneSampleAssetId) {
                try {
                    const referenceAudios = appendSelectedAudioSample(retryContext.referenceAudios, sourceNode.metadata.audioCloneSampleAssetId, useAssetStore.getState().assets);
                    retryContext = { ...retryContext, referenceAudios, audioCount: referenceAudios.length };
                } catch (error) {
                    message.warning(error instanceof Error ? error.message : "所选音频暂时不可用，请重新选择");
                    return;
                }
            }
            const deferImageReads = retryMode !== "text";
            const context = retryContext ? deferImageReads ? retryContext : await hydrateNodeGenerationContext(retryContext) : null;
            const prompt = (savedImageMetadata?.generationPrompt || savedImageMetadata?.prompt || context?.prompt || "").trim();
            const hasVideoReferences = retryMode === "video" && Boolean(
                context?.referenceImages.length || context?.referenceVideos.length || context?.referenceAudios.length,
            );
            if (!prompt && !resumingPlatformTask && !hasVideoReferences) {
                message.warning(t("canvas.projectPage.retryPromptMissing"));
                return;
            }
            const generationType = savedImageMetadata?.generationType;
            const useReferenceImages = generationType ? generationType === "edit" : Boolean(context?.referenceImages.length);
            const retryReferenceImages = resumingPlatformTask
                ? []
                : hasSavedImageMetadata && savedImageMetadata
                  ? await resolveMetadataReferences(savedImageMetadata, { deferReads: deferImageReads })
                  : useReferenceImages
                    ? context?.referenceImages.length
                        ? context.referenceImages
                        : sourceNodeReferenceImages(sourceNode)
                    : [];
            if (useReferenceImages && !retryReferenceImages) {
                message.error(t("canvas.projectPage.referenceMissing"));
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                      errorDetails: item.metadata?.content ? undefined : t("canvas.projectPage.referenceMissing"),
                                      images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails: t("canvas.projectPage.referenceMissing") } : image)),
                                  },
                              }
                            : item,
                    ),
                );
                return;
            }
            const retryImages = retryReferenceImages || [];

            if (generationRequestsRef.current.has(node.id)) return;
            let adoptedNode: CanvasNodeData;
            try { adoptedNode = isCanvasMediaKind(node.type) || node.type === "panorama:viewer" ? node : await preserveNodeHistory(node); }
            catch (error) { console.error("Canvas history preservation failed", error); message.error({ key: `canvas-history-preservation:${projectId}`, content: historyPreservationErrorMessage(error) }); return; }
            if (pageScope.signal.aborted) return;
            if (generationRequestsRef.current.has(node.id)) return;
            let imageRecoveryPlan: ReturnType<typeof planCanvasImageTaskRecovery> | null = null;
            if (resumingImageTask && node.type !== "panorama:viewer" && node.metadata?.imageTaskId && adoptedNode.metadata) {
                imageRecoveryPlan = planCanvasImageTaskRecovery(adoptedNode.metadata, node.metadata.imageTaskId);
                if (imageRecoveryPlan.status === "unsafe") {
                    reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId, category: "generation", event: "task_recovery_blocked", stage: "image", code: imageRecoveryPlan.reason, nodeId: node.id, taskId: node.metadata.imageTaskId, count: adoptedNode.metadata.images?.length || 0, outcome: "failed" });
                    try {
                        await persistGenerationTaskIdentity(node.id, { status: NODE_STATUS_ERROR, errorDetails: imageRecoveryPlan.error, imageTaskRecoveryBlocked: true });
                    } catch (error) {
                        reportTaskIdentityFailure(error);
                        return;
                    }
                    message.error(imageRecoveryPlan.error);
                    return;
                }
                if (imageRecoveryPlan.migrated) {
                    try {
                        await persistGenerationTaskIdentity(node.id, { images: imageRecoveryPlan.images, imageTaskRecoveryBlocked: undefined });
                    } catch (error) {
                        reportTaskIdentityFailure(error);
                        return;
                    }
                    adoptedNode = { ...adoptedNode, metadata: { ...adoptedNode.metadata, images: imageRecoveryPlan.images, imageTaskRecoveryBlocked: undefined } };
                }
                const currentRecoveryMetadata = adoptedNode.metadata;
                if (!currentRecoveryMetadata) return;
                const completionPatch = imageTaskDeliveryPatch(currentRecoveryMetadata, node.metadata.imageTaskId);
                if (Object.prototype.hasOwnProperty.call(completionPatch, "imageTaskId")) {
                    try {
                        await persistGenerationTaskIdentity(node.id, { ...completionPatch, status: NODE_STATUS_SUCCESS, errorDetails: undefined }, {
                            kind: "image", taskId: node.metadata.imageTaskId, phase: "completed", persistencePhase: "accepted", fitMedia: Boolean(completionPatch.primaryImageId) && !canvasImageTaskUsesServerLayout(node, node.metadata.imageTaskId),
                            resultId: currentRecoveryMetadata.images?.find(image => image.generationTaskId === node.metadata?.imageTaskId && image.generationHistoryRecordId)?.generationHistoryRecordId,
                        });
                    } catch (error) {
                        reportTaskIdentityFailure(error);
                        return;
                    }
                    for (const key of imageDeliveryReceiptsRef.current.keys()) {
                        if (key.startsWith(`${node.metadata.imageTaskId}\u0000`)) imageDeliveryReceiptsRef.current.delete(key);
                    }
                    return;
                }
            }
            const controller = startGenerationRequest(node.id, sourceNode.id, node.id, new AbortController());
            const runId = beginTaskObservation(node.id, retryMode, controller.signal);
            observeTaskUpdate({ nodeId: node.id, kind: retryMode, runId, taskId: node.metadata?.imageTaskId, slotId: imageId }, "progress", (item) => ({
                ...item,
                metadata: {
                    ...item.metadata,
                    status: NODE_STATUS_LOADING,
                    errorDetails: undefined,
                    imageTaskRecoveryBlocked: undefined,
                    ...(!item.metadata?.content && adoptedNode.metadata?.content ? { content: adoptedNode.metadata.content, storageKey: adoptedNode.metadata.storageKey, naturalWidth: adoptedNode.metadata.naturalWidth, naturalHeight: adoptedNode.metadata.naturalHeight, bytes: adoptedNode.metadata.bytes, mimeType: adoptedNode.metadata.mimeType } : {}),
                    images: adoptedNode.metadata?.images?.map((image) => ((resumingImageTask && image.generationTaskId === node.metadata?.imageTaskId && !image.storageKey) || image.id === imageId ? { ...image, status: NODE_STATUS_LOADING, errorDetails: undefined } : image)),
                },
            }));

            try {
                if (recoverArchive && resumingImageTask && node.metadata?.taskReviewRequired && node.metadata.imageTaskId) {
                    await recoverPlatformImageArchive(node.metadata.imageTaskId, controller.signal);
                    controller.signal.throwIfAborted();
                }
                if (node.type === "panorama:viewer" && node.metadata?.imageTaskId) {
                    const options = imageRequestOptions(node.id, controller.signal, node.metadata.imageTaskId);
                    const result = await requestGeneration({ ...generationConfig, count: "1" }, prompt, options);
                    await deliverViewerImage(node, result, controller.signal, prompt, generationConfig.model);
                    return;
                }
                if (node.type === CanvasNodeType.Video) {
                    await completeVideoNodeTask(
                        node.id,
                        generationConfig,
                        prompt,
                        retryImages,
                        controller.signal,
                        {
                            size: generationConfig.size,
                            seconds: generationConfig.videoSeconds,
                            vquality: generationConfig.vquality,
                            generateAudio: generationConfig.videoGenerateAudio,
                            watermark: generationConfig.videoWatermark,
                            videoMode: generationConfig.videoMode,
                            videoVariantId: generationConfig.videoVariantId,
                            videoAspectRatio: generationConfig.videoAspectRatio,
                        },
                        context?.referenceVideos || [],
                        context?.referenceAudios || [],
                        "canvas-retry",
                    );
                    return;
                }
                if (node.type === CanvasNodeType.Audio) {
                    if (recoverArchive && node.metadata?.taskReviewRequired && node.metadata.audioTaskId) {
                        await recoverPlatformMediaArchive("audio", node.metadata.audioTaskId, controller.signal);
                        controller.signal.throwIfAborted();
                    }
                    const audio = await requestCanvasAudioGeneration(generationConfig, prompt, {
                        ...audioRequestOptions(node.id, controller.signal),
                        cloudProjectId: requireCloudProjectId,
                        prepareCanvasTarget: preparationSignal => prepareGenerationTarget(node.id, "audio", preparationSignal),
                        signal: controller.signal,
                        taskId: generationConfig.channelMode === "remote" ? node.metadata?.audioTaskId : undefined,
                        clientContext: { canvasId: projectId, nodeId: node.id },
                        audios: context?.referenceAudios || [],
                        onPreview: (url, taskId) => showTaskMediaPreview(node.id, controller.signal, url, taskId),
                        onTaskId: async (audioTaskId, rejection) => persistGenerationTaskIdentity(node.id, { audioTaskId }, {
                            kind: "audio", runId, taskId: audioTaskId, phase: "progress", persistencePhase: "before-request", signal: controller.signal, rejection,
                        }),
                    });
                    const historyRecord = recordCanvasMediaOutput({ ...(audio.taskId ? { id: `light:${audio.taskId}:0`, resultIdentity: `canvas-audio-task:${audio.taskId}:0` } : {}), status: "success", kind: "audio", origin: "ai", source: "canvas-retry", canvasNodeId: canvasNodeHistoryKey(projectId, node.id), title: node.title, prompt, model: generationConfig.model, storageKey: audio.storageKey, fallbackUrl: audio.url, bytes: audio.bytes, mimeType: audio.mimeType, durationMs: audio.durationMs });
                    observeTaskUpdate({ nodeId: node.id, kind: "audio", runId, resultId: historyRecord?.id }, "completed", (item) => ({ ...item, metadata: { ...replaceAudioMetadata(item.metadata, audio), audioTaskId: undefined, generationHistoryRecordId: historyRecord?.id, generationRunId: runId } }));
                    return;
                }

                const storeRetryImageSlots = async (slots: Array<CanvasImageTaskBatchSlot<GeneratedImage>>, taskId?: string): Promise<Array<CanvasImageBatchSlot<CanvasNodeImage>>> =>
                    Promise.all(
                        slots.map(async (slot) => {
                            if (slot.status === "error") return slot;
                            try {
                                const uploaded = taskId
                                    ? await readCanvasGeneratedMedia(requireCloudProjectId(), taskId, slot.resultOrdinal, "image", controller.signal, mediaScope)
                                    : await uploadImage(slot.image.blob || slot.image.dataUrl, { signal: controller.signal });
                                const displayUrl = uploaded.url || (slot.image.blob ? "" : slot.image.dataUrl);
                                const historyId = taskId ? `light:${taskId}:${slot.resultOrdinal}` : nanoid();
                                recordCanvasMediaOutput({ id: historyId, ...(taskId ? { resultIdentity: `canvas-image-task:${taskId}:${slot.resultOrdinal}` } : {}), status: "success", kind: "image", origin: "ai", source: "canvas-retry", canvasNodeId: canvasNodeHistoryKey(projectId, node.id), title: node.title, prompt, model: generationConfig.model, storageKey: uploaded.storageKey, fallbackUrl: displayUrl, width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType });
                                return {
                                    slotId: slot.slotId,
                                    status: "success" as const,
                                    image: {
                                        id: slot.slotId,
                                        generationHistoryRecordId: historyId,
                                        ...(taskId ? { generationTaskId: taskId, generationResultOrdinal: slot.resultOrdinal } : {}),
                                        status: NODE_STATUS_SUCCESS,
                                        content: durableMediaContent(uploaded.storageKey, displayUrl),
                                        storageKey: uploaded.storageKey,
                                        ...(uploaded.width ? { naturalWidth: uploaded.width } : {}),
                                        ...(uploaded.height ? { naturalHeight: uploaded.height } : {}),
                                        bytes: uploaded.bytes,
                                        mimeType: uploaded.mimeType,
                                    },
                                };
                            } catch (error) {
                                if (isGenerationCanceled(error)) throw error;
                                return { slotId: slot.slotId, status: "error" as const, error: error instanceof Error ? error.message : t("canvas.projectPage.generationFailed") };
                            }
                        }),
                    );

                if (resumingImageTask && node.metadata?.imageTaskId) {
                    if (!imageRecoveryPlan || imageRecoveryPlan.status !== "ready") return;
                    const taskId = node.metadata.imageTaskId;
                    let recoveryBlocked = false;
                    const batch = await requestCanvasImageTaskBatch(imageRecoveryPlan.slots, imageRecoveryPlan.expectedCount, (count) =>
                        requestGeneration(
                            { ...generationConfig, count },
                            prompt,
                            imageRequestOptions(node.id, controller.signal, taskId, imageRecoveryPlan?.status === "ready" ? imageRecoveryPlan.slots : undefined),
                        ),
                    );
                    const terminalResultOrdinals = new Set(batch.slots.filter((slot) => slot.status === "success").map((slot) => slot.resultOrdinal));
                    let successfulCount = 0;
                    let firstError = batch.error || "";
                    for (const slot of batch.slots) {
                        if (slot.status === "error") {
                            if (!firstError) firstError = slot.error;
                            continue;
                        }
                        try {
                            const outcome = await deliverImageTaskResult({ nodeId: node.id, slotId: slot.slotId, resultOrdinal: slot.resultOrdinal, taskId, image: slot.image, signal: controller.signal, title: node.title, prompt, model: generationConfig.model, source: "canvas-retry" });
                            if (outcome === "bound" || outcome === "handled") successfulCount += 1;
                        } catch (error) {
                            if (isGenerationCanceled(error)) throw error;
                            recoveryBlocked = recoveryBlocked || pausesAutomaticImageRecovery(error);
                            const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                            if (!firstError) firstError = errorDetails;
                            const slotId = nodesRef.current.find((item) => item.id === node.id)?.metadata?.images?.find((image) => image.generationTaskId === taskId && image.generationResultOrdinal === slot.resultOrdinal)?.id;
                            observeTaskUpdate({ nodeId: node.id, kind: "image", runId, taskId, slotId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, images: item.metadata?.images?.map((image) => image.generationTaskId === taskId && image.generationResultOrdinal === slot.resultOrdinal ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image) } }));
                        }
                    }
                    const current = nodesRef.current.find((item) => item.id === node.id);
                    if (current?.metadata?.imageTaskId === taskId) {
                        const completion = canvasImageTaskCompletion(current.metadata, taskId, terminalResultOrdinals, firstError);
                        const completionPatch = completion.patch;
                        await persistGenerationTaskIdentity(node.id, {
                            ...completionPatch,
                            ...(recoveryBlocked ? { imageTaskRecoveryBlocked: true } : { imageTaskRecoveryBlocked: undefined }),
                            taskReviewRequired: undefined,
                        }, { kind: "image", runId, taskId, phase: completion.phase, persistencePhase: "accepted", fitMedia: Boolean(completionPatch.primaryImageId) && !canvasImageTaskUsesServerLayout(current, taskId), signal: controller.signal });
                        if (Object.prototype.hasOwnProperty.call(completionPatch, "imageTaskId")) {
                            for (const key of imageDeliveryReceiptsRef.current.keys()) {
                                if (key.startsWith(`${taskId}\u0000`)) imageDeliveryReceiptsRef.current.delete(key);
                            }
                        }
                    }
                    if (firstError) successfulCount ? message.warning(firstError) : message.error(firstError);
                    return;
                }

                const retrySlotId = imageId || node.metadata?.primaryImageId || nanoid();
                const batch = await requestCanvasImageTaskBatch([{ slotId: retrySlotId, resultOrdinal: 0 }], 1, (count) =>
                    useReferenceImages
                        ? requestEdit({ ...generationConfig, count }, prompt, retryImages, imageRequestOptions(node.id, controller.signal))
                        : requestGeneration({ ...generationConfig, count }, prompt, imageRequestOptions(node.id, controller.signal)),
                );
                const storedSlots = await storeRetryImageSlots(batch.slots, batch.taskId);
                const successfulSlots = storedSlots.filter((slot) => slot.status === "success");
                const retryImage = successfulSlots.find((slot) => slot.slotId === retrySlotId)?.image || successfulSlots[0]?.image;
                const firstError = batch.error || storedSlots.find((slot) => slot.status === "error")?.error || "";
                const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const generationMetadata = savedImageMetadata?.generationType
                    ? {
                          generationType: savedImageMetadata.generationType,
                          model: generationConfig.model,
                          imageVariantId: savedImageMetadata.imageVariantId,
                          imageAspectRatio: savedImageMetadata.imageAspectRatio,
                          midjourneyPersonalization: generationConfig.midjourneyPersonalization ?? "",
                          size: generationConfig.size,
                          quality: generationConfig.quality,
                          ...(generationConfig.background ? { background: generationConfig.background } : {}),
                          ...(typeof generationConfig.midjourneyStylize === "number" ? { midjourneyStylize: generationConfig.midjourneyStylize } : {}),
                          ...(typeof generationConfig.midjourneyWeird === "number" ? { midjourneyWeird: generationConfig.midjourneyWeird } : {}),
                          ...(typeof generationConfig.midjourneyChaos === "number" ? { midjourneyChaos: generationConfig.midjourneyChaos } : {}),
                          ...(typeof generationConfig.midjourneyImageWeight === "number" ? { midjourneyImageWeight: generationConfig.midjourneyImageWeight } : {}),
                          count: savedImageMetadata.count || 1,
                          references: savedImageMetadata.references,
                      }
                    : buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, retryImages);
                observeTaskUpdate({ nodeId: node.id, kind: "image", runId, slotId: retrySlotId, resultId: retryImage?.generationHistoryRecordId }, retryImage ? "completed" : "failed", (item) => {
                    const images = mergeCanvasImageBatchSlots(item.metadata?.images || [], storedSlots);
                    const makePrimary = Boolean(retryImage) && (!imageId || (!item.metadata?.content && !item.metadata?.storageKey));
                    const edge = imageId ? Math.max(item.width, item.height) : 0;
                    const imageSize =
                        !retryImage || (imageId && item.metadata?.freeResize)
                            ? { width: item.width, height: item.height }
                            : imageId
                              ? fitNodeSize(retryImage.naturalWidth || item.width, retryImage.naturalHeight || item.height, edge, edge)
                              : fitNodeSize(retryImage.naturalWidth || imageConfig.width, retryImage.naturalHeight || imageConfig.height, imageConfig.width, imageConfig.height);
                    return {
                        ...item,
                        type: item.type,
                        ...(makePrimary
                            ? { width: imageSize.width, height: imageSize.height }
                            : {}),
                        metadata: {
                            ...item.metadata,
                            ...(makePrimary && retryImage
                                ? {
                                      content: retryImage.content,
                                      storageKey: retryImage.storageKey,
                                      naturalWidth: retryImage.naturalWidth,
                                      naturalHeight: retryImage.naturalHeight,
                                      bytes: retryImage.bytes,
                                      mimeType: retryImage.mimeType,
                                  }
                                : {}),
                            images,
                            primaryImageId: makePrimary && retryImage ? retryImage.id : item.metadata?.primaryImageId,
                            ...(retryImage
                                ? {
                                      prompt,
                                      ...generationMetadata,
                                      status: NODE_STATUS_SUCCESS,
                                      errorDetails: firstError || undefined,
                                  }
                                : {
                                      status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                      errorDetails: item.metadata?.content ? undefined : firstError || t("canvas.projectPage.generationFailed"),
                                  }),
                            ...imageTaskDeliveryPatch(batch.slots, new Set(successfulSlots.map((slot) => slot.slotId))),
                        },
                    };
                });
                if (firstError && successfulSlots.length) message.warning(firstError);
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                const resumedImageTaskId = resumingImageTask ? node.metadata?.imageTaskId : undefined;
                const resumedAudioTaskId = node.type === CanvasNodeType.Audio ? node.metadata?.audioTaskId : undefined;
                const confirmedImageTaskFailure = typeof resumedImageTaskId === "string" && (
                    isConfirmedPlatformTaskFailure(error, resumedImageTaskId)
                    || isConfirmedPlatformSubmissionUnknownRefund(error, resumedImageTaskId)
                    || isClosedPlatformUnrecoverableTask(error, resumedImageTaskId)
                    || isPlatformErrorCode(error, "LIGHT_TASK_GONE")
                );
                const reviewRequired = isPlatformTaskReviewRequired(error);
                const resumedTaskId = resumedImageTaskId || resumedAudioTaskId;
                const clearReview = !reviewRequired && typeof resumedTaskId === "string" && (
                    isConfirmedPlatformTaskFailure(error, resumedTaskId)
                    || isClosedPlatformUnrecoverableTask(error, resumedTaskId)
                    || isPlatformErrorCode(error, "LIGHT_TASK_GONE")
                );
                const currentTaskId = nodesRef.current.find((item) => item.id === node.id)?.metadata?.imageTaskId;
                const failureTaskId = resumedImageTaskId || currentTaskId;
                if (retryMode === "text") {
                    message.error(errorDetails);
                    observeTaskUpdate({ nodeId: node.id, kind: "text", runId, taskId: failureTaskId, slotId: imageId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } }), undefined, platformGenerationTiming(error));
                } else {
                    recordMediaTaskFailure({
                        nodeId: node.id,
                        kind: retryMode,
                        runId,
                        error,
                        taskId: failureTaskId,
                        slotId: imageId,
                        clearReview,
                        forceNodeError: confirmedImageTaskFailure || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio,
                        resumedImageTaskId,
                    });
                }
            } finally {
                finishGenerationRequest(node.id, controller);
            }
        },
        [accountId, audioRequestOptions, beginTaskObservation, blockNewAccountMediaRequest, completeVideoNodeTask, connectionsRef, deliverImageTaskResult, deliverViewerImage, editorAccess, effectiveConfig, finishGenerationRequest, generationRequestsRef, handleGenerateNode, imageDeliveryReceiptsRef, imageRequestOptions, isAiConfigReady, mediaScope, message, nodesRef, observeTaskUpdate, pageScope, persistGenerationTaskIdentity, platformDirectory.models, pollVideoNodeTask, prepareGenerationTarget, preserveNodeHistory, projectId, recordMediaTaskFailure, reportTaskIdentityFailure, requireCloudProjectId, setNodes, showTaskMediaPreview, startGenerationRequest, t],
    );

    resumeMediaTaskRef.current = handleRetryNode;

    useEffect(() => {
        if (loadedProjectId !== projectId || !editorAccess.canEdit()) return;
        nodesRef.current.filter(hasResumableImageTask).forEach((node) => void handleRetryNode(node));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editorAccess.editable, loadedProjectId, projectId]);

    const deleteBatchImage = useCallback((nodeId: string, imageId: string) => {
        const node = documentEditor.read().nodes.find((item) => item.id === nodeId);
        if (!node || !editorAccess.canEditLocally()) return;
        if ((node?.metadata?.images?.length || 0) <= 2) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== nodeId)));
        const updated = deleteCanvasImageTaskSlot(node, imageId);
        if (updated === node || !updated.metadata) return;
        documentEditor.command(() => setNodes((current) => current.map((item) => item.id === nodeId ? deleteCanvasImageTaskSlot(item, imageId) : item)), "user");
    }, [documentEditor, editorAccess, setExpandedBatchNodeIds, setNodes]);

    const retryBatchImage = useCallback((node: CanvasNodeData, imageId: string) => void handleRetryNode(node, imageId, true), [handleRetryNode]);

    return {
        handleGenerateNode,
        handleRetryNode,
        deleteBatchImage,
        retryBatchImage,
    };
}
