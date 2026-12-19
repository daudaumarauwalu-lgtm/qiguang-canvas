import { useCallback, useRef } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { nanoid } from "nanoid";

import type { CanvasAnnotationPayload } from "@/components/canvas/canvas-node-annotation-dialog";
import type { CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import type { CanvasImageCropRect } from "@/components/canvas/canvas-node-crop-dialog";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import type { CanvasImageSplitParams } from "@/components/canvas/canvas-node-split-dialog";
import type { CanvasImageUpscaleParams } from "@/components/canvas/canvas-node-upscale-dialog";
import type { LocalImageEditPayload } from "@/components/canvas/local-image-edit-settings";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { CANVAS_OPTION_UPDATE_MESSAGE, hasUnsupportedCanvasOptions } from "@/lib/canvas/canvas-cloud-schema";
import {
    buildAngleLabel,
    buildAnglePrompt,
    buildGenerationConfig,
    isGenerationCanceled,
} from "@/lib/canvas/canvas-generation-helpers";
import { checkImageMaterialSpecs } from "@/lib/canvas/canvas-image-material-specs";
import { buildImageGenerationMetadata, createCanvasNode, imageMetadata, replaceImageMetadata } from "@/lib/canvas/canvas-node-factory";
import { canvasNodeHistoryKey } from "@/lib/canvas/canvas-node-history";
import type { CanvasTaskObservationIdentity, CanvasTaskObservationKind, CanvasTaskObservationPhase } from "@/lib/canvas/canvas-node-observation";
import { fitCanvasNodeToMedia, fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { selectImageModelParameters } from "@/lib/platform-model-parameters";
import { requestEdit, type RequestOptions } from "@/services/api/image";
import { prepareCanvasImageEdit, startCanvasLocalImageResult } from "@/services/canvas-local-image-results";
import { recordCanvasMediaOutput } from "@/services/canvas-media-history-background";
import { getImageBlob, uploadImage, type UploadedImage } from "@/services/image-storage";
import { matchRemoteModel, newRemoteModel } from "@/services/platform-model-directory";
import { generationConfigProblem, resolveModelForCapability, type AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ContextMenuState } from "@/types/canvas";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import type { createCanvasLocalImageTools } from "../canvas-local-image-tools";
import {
    NODE_STATUS_ERROR,
    NODE_STATUS_IDLE,
    NODE_STATUS_LOADING,
    type AntdMessageApi,
    type CanvasDocumentHandle,
    type CanvasEditorAccessHandle,
    type CanvasPageScopeHandle,
    type CanvasTranslate,
    type PlatformDirectoryHandle,
} from "./canvas-project-types";

type ObserveTaskUpdateFn = (
    identity: Omit<CanvasTaskObservationIdentity, "projectId">,
    phase: CanvasTaskObservationPhase,
    update: (node: CanvasNodeData) => CanvasNodeData,
) => boolean;

type UseCanvasLocalImageActionsParams = {
    projectId: string;
    mediaScope: string;
    pageScope: CanvasPageScopeHandle;
    editorAccess: CanvasEditorAccessHandle;
    documentEditor: CanvasDocumentHandle["editor"];
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    setNodes: CanvasDocumentHandle["setNodes"];
    setConnections: CanvasDocumentHandle["setConnections"];
    effectiveConfig: AiConfig;
    isAiConfigReady: (config: AiConfig, model: string, capability: "image" | "text" | "video" | "audio") => boolean;
    platformDirectory: PlatformDirectoryHandle;
    blockNewAccountMediaRequest: (generation?: boolean) => Promise<boolean>;
    runLocalImageTool: ReturnType<typeof createCanvasLocalImageTools>;
    waitForSpatialGestureEnd: (signal: AbortSignal) => Promise<void>;
    startGenerationRequest: (targetNodeId: string, originNodeId: string, runningId?: string, controller?: AbortController) => AbortController;
    beginTaskObservation: (nodeId: string, kind: Exclude<CanvasTaskObservationKind, "billing">, signal: AbortSignal) => string;
    finishGenerationRequest: (targetNodeId: string, controller: AbortController) => void;
    imageRequestOptions: (nodeId: string, signal: AbortSignal, taskId?: string, previewSlots?: readonly { slotId: string; resultOrdinal: number }[]) => RequestOptions & { readReferenceImage: (image: Parameters<NonNullable<RequestOptions["readReferenceImage"]>>[0], signal: AbortSignal) => Promise<string> };
    observeTaskUpdate: ObserveTaskUpdateFn;
    generateNodeRef: MutableRefObject<((nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, document?: CanvasPromptDocument) => Promise<void>) | null>;
    cropTargetNode: CanvasNodeData | null;
    splitTargetNode: CanvasNodeData | null;
    annotationTarget: { source: CanvasNodeData; lifetime: AbortController; invalid?: boolean; localEdit?: boolean } | null;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    setUpscaleNodeId: Dispatch<SetStateAction<string | null>>;
    setAngleTargetNode: Dispatch<SetStateAction<CanvasNodeData | null>>;
    message: AntdMessageApi;
    t: CanvasTranslate;
};

export function useCanvasLocalImageActions({
    projectId,
    mediaScope,
    pageScope,
    editorAccess,
    documentEditor,
    nodesRef,
    connectionsRef,
    setNodes,
    setConnections,
    effectiveConfig,
    isAiConfigReady,
    platformDirectory,
    blockNewAccountMediaRequest,
    runLocalImageTool,
    waitForSpatialGestureEnd,
    startGenerationRequest,
    beginTaskObservation,
    finishGenerationRequest,
    imageRequestOptions,
    observeTaskUpdate,
    generateNodeRef,
    cropTargetNode,
    splitTargetNode,
    annotationTarget,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setDialogNodeId,
    setContextMenu,
    setUpscaleNodeId,
    setAngleTargetNode,
    message,
    t,
}: UseCanvasLocalImageActionsParams) {
    const createImageReversePromptNodes = useCallback(
        (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Image || (!node.metadata?.content && !node.metadata?.storageKey)) {
                message.warning(t("canvas.projectPage.emptyReverse"));
                return;
            }

            const model = effectiveConfig.channelMode === "remote"
                ? newRemoteModel("text", effectiveConfig.textModel)
                : resolveModelForCapability(effectiveConfig, effectiveConfig.textModel, "text");
            const problem = generationConfigProblem(effectiveConfig, model, "text");
            if (problem) { message.warning(problem); return; }
            const gap = 96;
            const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
            const centerY = node.position.y + node.height / 2;
            const textNode = {
                ...createCanvasNode(
                    CanvasNodeType.Text,
                    { x: node.position.x + node.width + gap + textSpec.width / 2, y: centerY },
                    {
                        content: "",
                        prompt: t("canvas.projectPage.reversePreset"),
                        status: NODE_STATUS_IDLE,
                        fontSize: 14,
                        model,
                        count: 1,
                    },
                ),
                title: t("canvas.projectPage.reverseTitle"),
            };

            documentEditor.command(() => {
                setNodes((prev) => [...prev, textNode]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: textNode.id }]);
            });
            setSelectedNodeIds(new Set([textNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(textNode.id);
            setContextMenu(null);
        },
        [documentEditor, effectiveConfig, message, setConnections, setContextMenu, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, t],
    );

    const cropImageNode = useCallback(async (node: CanvasNodeData, crop: CanvasImageCropRect, signal: AbortSignal) => {
        const ids = await runLocalImageTool(node, { kind: "crop", params: crop }, signal, cropTargetNode || node);
        if (signal.aborted || pageScope.signal.aborted || !editorAccess.canEdit()) return;
        setSelectedNodeIds(new Set(ids));
        setSelectedConnectionId(null);
        setDialogNodeId(ids[0]);
    }, [cropTargetNode, editorAccess, pageScope, runLocalImageTool, setDialogNodeId, setSelectedConnectionId, setSelectedNodeIds]);

    const annotateImageNode = async (node: CanvasNodeData, payload: CanvasAnnotationPayload, signal: AbortSignal) => {
        if (!annotationTarget || annotationTarget.lifetime.signal.aborted) throw new Error("原图片或编辑权限已变化，请退出后重新打开标注");
        const ids = await runLocalImageTool(node, { kind: "annotate", params: payload }, signal, annotationTarget.source);
        if (signal.aborted || pageScope.signal.aborted || !editorAccess.canEdit()) return;
        setSelectedNodeIds(new Set(ids));
        setSelectedConnectionId(null);
        message.success("标注图片已保存");
    };

    const splitImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageSplitParams, signal: AbortSignal) => {
        const ids = await runLocalImageTool(node, { kind: "split", params }, signal, splitTargetNode || node);
        if (signal.aborted || pageScope.signal.aborted || !editorAccess.canEdit()) return;
        setSelectedNodeIds(new Set(ids));
        setSelectedConnectionId(null);
        message.success(t("canvas.projectPage.splitSuccess", { count: ids.length }));
    }, [editorAccess, message, pageScope, runLocalImageTool, setSelectedConnectionId, setSelectedNodeIds, splitTargetNode, t]);

    const localEditUploadRef = useRef<{ revision: string; image: UploadedImage; historyId: string; id: string } | null>(null);
    const submitLocalImageEdit = useCallback(async (node: CanvasNodeData, payload: LocalImageEditPayload, confirmationSignal: AbortSignal, generate: boolean) => {
        const target = annotationTarget;
        const assertActive = () => {
            confirmationSignal.throwIfAborted(); pageScope.signal.throwIfAborted(); target?.lifetime.signal.throwIfAborted();
            const current = documentEditor.read().nodes.find(item => item.id === node.id);
            const same = node.metadata?.storageKey ? current?.metadata?.storageKey === node.metadata.storageKey : current?.metadata?.content === target?.source.metadata?.content;
            if (!target || !editorAccess.canEdit() || !same) throw new Error("原图片或编辑权限已变化，请重新打开局部编辑");
        };
        assertActive();
        if (generate) {
            if (!payload.prompt.trim()) throw new Error("请输入修改要求");
            if (!isAiConfigReady(payload.config, payload.config.model, "image")) throw new Error("请选择可用模型并检查参数");
            if (payload.config.channelMode === "remote") {
                if (platformDirectory.status !== "ready") throw new Error("模型列表加载中，请稍后重试");
            }
            if (await blockNewAccountMediaRequest()) throw new Error("当前无法提交，请检查空间与账号状态");
        }
        assertActive();
        const signal = AbortSignal.any([confirmationSignal, pageScope.signal, target!.lifetime.signal]);
        if (localEditUploadRef.current?.revision !== payload.revision) {
            const id = nanoid();
            const prepared = await prepareCanvasImageEdit(target!.source, mediaScope, { kind: "annotate", document: payload.document, coordinates: payload.coordinates },
                { source: "canvas-local-image", canvasNodeId: canvasNodeHistoryKey(projectId, id), title: "局部编辑标记" }, signal);
            localEditUploadRef.current = { revision: payload.revision, ...prepared, id };
        }
        const { image: marked, id: markId, historyId } = localEditUploadRef.current!;
        if (generate && payload.config.channelMode === "remote") {
            const original = marked.storageKey ? await getImageBlob(marked.storageKey) : null;
            assertActive();
            if (!original) throw new Error("标记原图尚未准备好，请重试或先导入画布");
            const model = matchRemoteModel(platformDirectory.models, payload.config.model, "image");
            const limit = selectImageModelParameters(model || undefined, payload.config).referenceImageLimit;
            const check = checkImageMaterialSpecs(limit, [{ bytes: original.size, mimeType: original.type }]);
            if (check.message) throw new Error(check.message);
        }
        await waitForSpatialGestureEnd(signal);
        assertActive();
        const childId = generate ? nanoid() : null;
        const config = payload.config;
        const prompt = payload.prompt;
        const source = documentEditor.read().nodes.find(item => item.id === node.id)!;
        const metadata = { model: config.model, imageVariantId: config.imageVariantId, imageAspectRatio: config.imageAspectRatio, size: config.size, quality: config.quality, background: config.background, count: Number(config.count), midjourneyPersonalization: config.midjourneyPersonalization ?? "", midjourneyStylize: config.midjourneyStylize, midjourneyWeird: config.midjourneyWeird, midjourneyChaos: config.midjourneyChaos, midjourneyImageWeight: config.midjourneyImageWeight };
        const markSize = fitCanvasNodeToMedia(
            { width: NODE_DEFAULT_SIZE.image.width, height: NODE_DEFAULT_SIZE.image.height, position: { x: 0, y: 0 } },
            marked.width || source.metadata?.naturalWidth,
            marked.height || source.metadata?.naturalHeight,
        );
        documentEditor.command(() => {
            assertActive();
            setNodes(prev => [...prev,
                { id: markId, type: CanvasNodeType.Image, title: "局部编辑标记", position: { x: source.position.x + source.width + 96, y: source.position.y }, width: markSize.width, height: markSize.height, metadata: { ...imageMetadata(marked), generationHistoryRecordId: historyId } },
                ...(childId ? [{ ...NODE_DEFAULT_SIZE.image, id: childId, type: CanvasNodeType.Image, title: payload.prompt.slice(0, 32) || "局部编辑结果", position: { x: source.position.x + source.width + markSize.width + 192, y: source.position.y }, metadata: { ...metadata, prompt } }] : []),
            ]);
            setConnections(prev => [...prev, { id: nanoid(), fromNodeId: source.id, toNodeId: markId }, ...(childId ? [{ id: nanoid(), fromNodeId: markId, toNodeId: childId }] : [])]);
        });
        startCanvasLocalImageResult(marked.storageKey);
        nodesRef.current = documentEditor.read().nodes;
        connectionsRef.current = documentEditor.read().connections;
        localEditUploadRef.current = null;
        setSelectedNodeIds(new Set([childId || markId])); setSelectedConnectionId(null);
        if (childId) {
            setDialogNodeId(childId);
            void generateNodeRef.current?.(childId, "image", prompt);
        }
    }, [annotationTarget, blockNewAccountMediaRequest, connectionsRef, documentEditor, editorAccess, generateNodeRef, isAiConfigReady, mediaScope, nodesRef, pageScope, platformDirectory, projectId, setConnections, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, waitForSpatialGestureEnd]);

    const upscaleImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageUpscaleParams, signal: AbortSignal) => {
        const ids = await runLocalImageTool(node, { kind: "upscale", params }, signal);
        if (signal.aborted || pageScope.signal.aborted || !editorAccess.canEdit()) return;
        setSelectedNodeIds(new Set(ids));
        setSelectedConnectionId(null);
        setDialogNodeId(ids[0]);
        setUpscaleNodeId((current) => current === node.id ? null : current);
    }, [editorAccess, pageScope, runLocalImageTool, setDialogNodeId, setSelectedConnectionId, setSelectedNodeIds, setUpscaleNodeId]);

    const generateAngleNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageAngleParams, confirmationSignal: AbortSignal) => {
            const assertSource = () => {
                confirmationSignal.throwIfAborted();
                pageScope.signal.throwIfAborted();
                const current = documentEditor.read().nodes.find(item => item.id === node.id);
                const same = node.metadata?.storageKey ? current?.metadata?.storageKey === node.metadata.storageKey
                    : !current?.metadata?.storageKey && current?.metadata?.content === node.metadata?.content;
                if (!editorAccess.canEdit() || current?.type !== node.type || !same) throw new Error("原图片或编辑权限已变化，请重新打开多角度");
            };
            assertSource();
            if (hasUnsupportedCanvasOptions(node.metadata)) throw new Error(CANVAS_OPTION_UPDATE_MESSAGE);
            if (!node.metadata?.content && !node.metadata?.storageKey) throw new Error("原图片不可用，请重新打开多角度");
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model, "image")) {
                message.warning(generationConfigProblem(generationConfig, generationConfig.model, "image"));
                return;
            }
            if ((await blockNewAccountMediaRequest())) return;
            assertSource();
            const childId = nanoid();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const title = buildAngleLabel(params);
            const prompt = buildAnglePrompt(params);
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [
                { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content || "", storageKey: node.metadata.storageKey },
            ]);
            setAngleTargetNode(null);
            documentEditor.command(() => {
                setNodes((prev) => [
                    ...prev,
                    {
                        id: childId,
                        type: CanvasNodeType.Image,
                        title,
                        position: { x: node.position.x + node.width + 96, y: node.position.y },
                        width: imageConfig.width,
                        height: imageConfig.height,
                        metadata: { prompt, status: NODE_STATUS_LOADING, ...generationMetadata },
                    },
                ]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            });
            setSelectedNodeIds(new Set([childId]));
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            const runId = beginTaskObservation(childId, "image", controller.signal);
            try {
                const options = imageRequestOptions(childId, controller.signal);
                const reference = { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content || "", storageKey: node.metadata.storageKey };
                const references = [reference];
                const result = await requestEdit(
                    generationConfig,
                    prompt,
                    references,
                    options,
                );
                const image = result.images[0];
                const uploaded = await uploadImage(image.blob || image.dataUrl, { signal: controller.signal });
                const displayUrl = uploaded.url || (image.blob ? "" : image.dataUrl);
                const historyRecord = recordCanvasMediaOutput({ status: "success", kind: "image", origin: "ai", source: "canvas-angle", canvasNodeId: canvasNodeHistoryKey(projectId, childId), title, prompt, model: generationConfig.model, storageKey: uploaded.storageKey, fallbackUrl: displayUrl, width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType });
                const size = fitNodeSize(uploaded.width || imageConfig.width, uploaded.height || imageConfig.height, imageConfig.width, imageConfig.height);
                if (result.error) message.warning(result.error);
                observeTaskUpdate({ nodeId: childId, kind: "image", runId, resultId: historyRecord?.id }, "completed", (item) => ({ ...item, width: size.width, height: size.height, metadata: { ...replaceImageMetadata(item.metadata, uploaded, displayUrl), imageTaskId: undefined, generationHistoryRecordId: historyRecord?.id, generationRunId: runId, errorDetails: undefined } }));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                observeTaskUpdate({ nodeId: childId, kind: "image", runId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } }));
            } finally {
                finishGenerationRequest(childId, controller);
            }
        },
        [beginTaskObservation, blockNewAccountMediaRequest, documentEditor, editorAccess, effectiveConfig, finishGenerationRequest, imageRequestOptions, isAiConfigReady, message, observeTaskUpdate, pageScope, projectId, setAngleTargetNode, setConnections, setDialogNodeId, setNodes, setSelectedNodeIds, startGenerationRequest, t],
    );

    return {
        createImageReversePromptNodes,
        cropImageNode,
        annotateImageNode,
        splitImageNode,
        submitLocalImageEdit,
        upscaleImageNode,
        generateAngleNode,
    };
}
