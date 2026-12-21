import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { nanoid } from "nanoid";

import type { CanvasTransientTaskImage } from "@/components/canvas/canvas-display-node";
import type { CanvasTransientTaskMedia } from "@/components/canvas/canvas-task-media-preview";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import type { CloudCanvasTaskSummary } from "@/lib/canvas/canvas-cloud-continuity";
import { CANVAS_OPTION_UPDATE_MESSAGE, hasUnsupportedCanvasOptions, supportedCanvasOptions } from "@/lib/canvas/canvas-cloud-schema";
import {
    canvasVideoTaskSaveFailed,
    discardCanvasGenerationPreparationCard,
    isCanvasGenerationHistoryCard,
    observeCanvasGenerationCard,
} from "@/lib/canvas/canvas-generation-cards";
import { buildCanvasMediaFailureNodeUpdate, resolveCanvasGenerationFailureError } from "@/lib/canvas/canvas-generation-failure";
import { buildCanvasGenerationTarget } from "@/lib/canvas/canvas-generation-continuity";
import {
    applyCanvasImageTaskBinding,
    buildGenerationConfig,
    completeGenerationRequest,
    deliverCanvasImageTaskSlot,
    isGenerationCanceled,
    registerGenerationRequest,
} from "@/lib/canvas/canvas-generation-helpers";
import { clearCanvasGenerationProgress, publishCanvasGenerationProgress } from "@/lib/canvas/canvas-generation-progress";
import { applyGeneratedVideoResult, durableMediaContent, replaceImageMetadata } from "@/lib/canvas/canvas-node-factory";
import { canvasNodeHistoryKey } from "@/lib/canvas/canvas-node-history";
import type { CanvasTaskObservationIdentity, CanvasTaskObservationKind, CanvasTaskObservationPhase } from "@/lib/canvas/canvas-node-observation";
import { fitCanvasNodeToMedia, fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { createCanvasTaskIdentityPersistence, rejectedCanvasTaskPatch } from "@/lib/canvas/canvas-task-identity";
import { readFileAsDataUrl } from "@/lib/image-utils";
import type { GenerationProgressObservation } from "@/services/api/generation-progress";
import type { GeneratedImage, requestGeneration } from "@/services/api/image";
import { createVideoGenerationTask, isVideoTaskFailed, prepareImmediateGeneratedVideo, waitForVideoGenerationTask } from "@/services/api/video";
import { enqueueBackgroundMediaArchive, isRemoteHttpMediaUrl, type BackgroundArchivedMedia } from "@/services/background-media-download";
import { recordCanvasMediaOutput } from "@/services/canvas-media-history-background";
import { readCanvasOriginal } from "@/services/canvas-original-read";
import { saveCanvasGenerationTarget } from "@/services/canvas-project-persistence";
import { prepareImmediateGeneratedImage } from "@/services/image-storage";
import { isCanvasLocalSaveConflictError, persistCanvasProjectPatch, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { generationConfigProblem, type AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import {
    NODE_STATUS_ERROR,
    NODE_STATUS_LOADING,
    NODE_STATUS_SUCCESS,
    type AntdMessageApi,
    type CanvasDocumentHandle,
    type CanvasEditorAccessHandle,
    type CanvasGenerationRequest,
    type CanvasImageDeliveryReceipt,
    type CanvasPageScopeHandle,
    type CanvasTranslate,
} from "./canvas-project-types";

type GenerationTaskRejection = Readonly<{ requestId: string; message: string }>;

export type ObserveTaskUpdateCallback = (
    identity: Omit<CanvasTaskObservationIdentity, "projectId">,
    phase: CanvasTaskObservationPhase,
    update: (node: CanvasNodeData) => CanvasNodeData,
    seedNode?: CanvasNodeData,
    facts?: Parameters<typeof observeCanvasGenerationCard>[5],
) => boolean;

type UseCanvasGenerationDeliveryParams = {
    projectId: string;
    accountId: string;
    mediaScope: string;
    loadedProjectId: string | null;
    pageScope: CanvasPageScopeHandle;
    editorAccess: CanvasEditorAccessHandle;
    documentEditor: CanvasDocumentHandle["editor"];
    observeTaskNode: CanvasDocumentHandle["observeTaskNode"];
    observeTaskUpdate: ObserveTaskUpdateCallback;
    nodes: readonly CanvasNodeData[];
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    projectActiveRef: MutableRefObject<boolean>;
    generationRequestsRef: MutableRefObject<Map<string, CanvasGenerationRequest>>;
    generationRunIdsRef: MutableRefObject<WeakMap<AbortSignal, string>>;
    imageDeliveryReceiptsRef: MutableRefObject<Map<string, CanvasImageDeliveryReceipt>>;
    videoPollIdsRef: MutableRefObject<Set<string>>;
    effectiveConfig: AiConfig;
    isAiConfigReady: (config: AiConfig, model: string, capability: "image" | "text" | "video" | "audio") => boolean;
    setRunningNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setRecoveringImageNodeIds: Dispatch<SetStateAction<Map<string, AbortSignal>>>;
    setTransientImageByNode: Dispatch<SetStateAction<Record<string, CanvasTransientTaskImage[]>>>;
    setTransientMediaByNode: Dispatch<SetStateAction<Record<string, CanvasTransientTaskMedia>>>;
    message: AntdMessageApi;
    t: CanvasTranslate;
};

export function useCanvasGenerationDelivery({
    projectId,
    accountId,
    mediaScope,
    loadedProjectId,
    pageScope,
    editorAccess,
    documentEditor,
    observeTaskNode,
    observeTaskUpdate,
    nodes,
    nodesRef,
    projectActiveRef,
    generationRequestsRef,
    generationRunIdsRef,
    imageDeliveryReceiptsRef,
    videoPollIdsRef,
    effectiveConfig,
    isAiConfigReady,
    setRunningNodeIds,
    setRecoveringImageNodeIds,
    setTransientImageByNode,
    setTransientMediaByNode,
    message,
    t,
}: UseCanvasGenerationDeliveryParams) {
    const showTaskMediaPreview = useCallback((nodeId: string, signal: AbortSignal, url: string, taskId: string) => {
        if (signal.aborted || !projectActiveRef.current || pageScope.signal.aborted) return;
        const node = nodesRef.current.find(item => item.id === nodeId);
        if (!node || (node.type === "audio" ? node.metadata?.audioTaskId : node.metadata?.videoTaskId) !== taskId) return;
        const runId = node.metadata?.generationRunId;
        if (!runId) return;
        setTransientMediaByNode(current => current[nodeId]?.taskId === taskId && current[nodeId]?.runId === runId && current[nodeId]?.scope === mediaScope && current[nodeId]?.url === url
            ? current : { ...current, [nodeId]: { scope: mediaScope, taskId, runId, url } });
    }, [mediaScope, nodesRef, pageScope.signal, projectActiveRef, setTransientMediaByNode]);

    const handleTransientHandoff = useCallback((nodeId: string, image: CanvasTransientTaskImage) => {
        setTransientImageByNode((current) => {
            const candidates = current[nodeId];
            if (!candidates?.some((item) => item.scope === image.scope && item.taskId === image.taskId && item.runId === image.runId && item.slotId === image.slotId && item.resultOrdinal === image.resultOrdinal)) return current;
            const remaining = candidates.filter((item) => item.scope !== image.scope || item.taskId !== image.taskId || item.runId !== image.runId || item.slotId !== image.slotId || item.resultOrdinal !== image.resultOrdinal);
            if (remaining.length) return { ...current, [nodeId]: remaining };
            const { [nodeId]: _handedOff, ...rest } = current;
            return rest;
        });
    }, [setTransientImageByNode]);

    const startGenerationRequest = useCallback((targetNodeId: string, originNodeId: string, runningId = originNodeId, controller = new AbortController()) => {
        if (!projectActiveRef.current || !editorAccess.canEdit()) {
            controller.abort();
            return controller;
        }
        if (!generationRunIdsRef.current.has(controller.signal)) generationRunIdsRef.current.set(controller.signal, nanoid());
        setRunningNodeIds(registerGenerationRequest(generationRequestsRef.current, { targetNodeId, originNodeId, runningNodeId: runningId, controller }));
        return controller;
    }, [editorAccess, generationRequestsRef, generationRunIdsRef, projectActiveRef, setRunningNodeIds]);

    const taskRunId = useCallback((signal: AbortSignal, fallback?: string) => generationRunIdsRef.current.get(signal) || fallback || nanoid(), [generationRunIdsRef]);
    const progressCardsBySignal = useRef(new WeakMap<AbortSignal, Set<string>>());

    const reportGenerationProgress = useCallback((nodeId: string, signal: AbortSignal, value: GenerationProgressObservation) => {
        if (signal.aborted || !projectActiveRef.current) return;
        const current = nodesRef.current.find(node => node.id === nodeId);
        const runId = taskRunId(signal);
        if (current?.metadata?.generationRunId !== runId) return;
        const taskId = current.metadata.videoTaskId || current.metadata.imageTaskId || current.metadata.audioTaskId;
        const card = current.metadata.generationCards?.find(item => item.id === runId || Boolean(taskId && item.taskId === taskId));
        if (card) {
            let ids = progressCardsBySignal.current.get(signal);
            if (!ids) {
                ids = new Set<string>(); progressCardsBySignal.current.set(signal, ids);
                const owned = ids;
                signal.addEventListener("abort", () => owned.forEach(clearCanvasGenerationProgress), { once: true });
            }
            ids.add(card.id);
            publishCanvasGenerationProgress(card.id, value);
        }
    }, [nodesRef, projectActiveRef, taskRunId]);

    const beginTaskObservation = useCallback((nodeId: string, kind: Exclude<CanvasTaskObservationKind, "billing">, signal: AbortSignal) => {
        const runId = taskRunId(signal);
        observeTaskUpdate({ nodeId, kind, runId }, "started", (node) => ({ ...node, metadata: { ...node.metadata, generationRunId: runId, status: NODE_STATUS_LOADING } }));
        return runId;
    }, [observeTaskUpdate, taskRunId]);

    const discardTaskPreparation = useCallback((nodeId: string, runId: string) => {
        const node = nodesRef.current.find((item) => item.id === nodeId);
        if (!node || (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio)) return;
        const card = node.metadata?.generationCards?.find((item) => item.id === runId);
        if (!card || isCanvasGenerationHistoryCard(card)) return;
        const kind = node.type === CanvasNodeType.Image ? "image" : node.type === CanvasNodeType.Audio ? "audio" : "video";
        observeTaskNode({
            identity: { projectId, nodeId, kind, runId },
            phase: "failed",
            update: (before) => discardCanvasGenerationPreparationCard(before, before, runId),
        });
    }, [nodesRef, observeTaskNode, projectId]);

    const finishGenerationRequest = useCallback((targetNodeId: string, controller: AbortController) => {
        progressCardsBySignal.current.get(controller.signal)?.forEach(clearCanvasGenerationProgress);
        progressCardsBySignal.current.delete(controller.signal);
        discardTaskPreparation(targetNodeId, taskRunId(controller.signal));
        setRunningNodeIds(completeGenerationRequest(generationRequestsRef.current, targetNodeId, controller));
    }, [discardTaskPreparation, generationRequestsRef, setRunningNodeIds, taskRunId]);

    const taskIdentityPersistence = useMemo(() => createCanvasTaskIdentityPersistence({
        readNodes: (targetProjectId) => targetProjectId === projectId ? nodesRef.current : null,
        writeProjectNodes: async (targetProjectId, nextNodes) => persistCanvasProjectPatch(targetProjectId, { nodes: nextNodes }),
    }), [nodesRef, projectId]);

    const reportTaskIdentityFailure = useCallback((error: unknown) => {
        if (isGenerationCanceled(error)) return;
        console.error("Canvas task identity persistence failed", { projectId, name: error instanceof Error ? error.name : "UnknownError" });
        message.error({ key: `canvas-task-save:${projectId}`, content: isCanvasLocalSaveConflictError(error)
            ? "画布已在其他页面更新，本页内容已保留；请查看画布同步状态，不要重复提交生成。"
            : t("canvas.localSave.error") });
    }, [message, projectId, t]);

    const persistGenerationTaskIdentity = useCallback(
        async (nodeId: string, taskPatch: NonNullable<CanvasNodeData["metadata"]>, options: {
            kind?: Exclude<CanvasTaskObservationKind, "billing">;
            runId?: string;
            taskId?: string;
            slotId?: string;
            resultId?: string;
            phase?: CanvasTaskObservationPhase;
            persistencePhase?: "before-request" | "accepted" | "terminal";
            rejection?: GenerationTaskRejection;
            fitMedia?: boolean;
            signal?: AbortSignal;
        } = {}) => {
            if (!projectActiveRef.current || !editorAccess.canEdit()) throw new DOMException("画布编辑位置已变化", "AbortError");
            const current = nodesRef.current.find((node) => node.id === nodeId);
            const kind = options.kind || (current?.type === CanvasNodeType.Video ? "video" : current?.type === CanvasNodeType.Text ? "text" : current?.type === CanvasNodeType.Audio ? "audio" : "image");
            const runId = options.runId || taskPatch.generationRunId || current?.metadata?.generationRunId || taskPatch.imageTaskId || taskPatch.videoTaskId || taskPatch.audioTaskId || nanoid();
            if (options.signal?.aborted || pageScope.signal.aborted || (current?.metadata?.generationRunId && current.metadata.generationRunId !== runId)) {
                throw new DOMException("生成任务已取消", "AbortError");
            }
            if (options.rejection) {
                const currentTaskId = kind === "image" ? current?.metadata?.imageTaskId : kind === "video" ? current?.metadata?.videoTaskId : current?.metadata?.audioTaskId;
                if (kind === "text" || currentTaskId !== options.rejection.requestId) throw new DOMException("生成任务已变化", "AbortError");
                taskPatch = { ...taskPatch, ...rejectedCanvasTaskPatch(current?.metadata, kind, options.rejection.requestId, options.rejection.message) };
                options = { ...options, taskId: options.rejection.requestId, phase: "failed", persistencePhase: "terminal" };
            }
            await taskIdentityPersistence({
                projectId,
                nodeId,
                taskPatch: { ...taskPatch, generationRunId: runId },
                persistencePhase: options.persistencePhase,
                canWrite: editorAccess.canEdit,
                isActive: () => projectActiveRef.current && editorAccess.canEdit(),
                onTaskPatch: (targetId, updateMetadata) => {
                    const latest = nodesRef.current.find((item) => item.id === targetId);
                    const phase = options.phase || (latest?.metadata?.generationRunId === runId ? "progress" : "started");
                    const accepted = observeTaskUpdate({ nodeId: targetId, kind, runId, taskId: options.taskId || taskPatch.imageTaskId || taskPatch.videoTaskId || taskPatch.audioTaskId, slotId: options.slotId, resultId: options.resultId }, phase, (item) => {
                        const next = { ...item, metadata: updateMetadata(item.metadata) };
                        return options.fitMedia && next.type === CanvasNodeType.Image && !next.metadata.freeResize ? fitCanvasNodeToMedia(next, next.metadata.naturalWidth, next.metadata.naturalHeight) : next;
                    });
                    if (!accepted) throw new DOMException("生成任务已取消", "AbortError");
                },
            }).catch(error => {
                if (options.rejection) reportTaskIdentityFailure(error);
                throw error;
            });
        },
        [editorAccess, nodesRef, observeTaskUpdate, pageScope.signal, projectActiveRef, projectId, reportTaskIdentityFailure, taskIdentityPersistence],
    );

    const prepareGenerationTarget = useCallback(async (nodeId: string, kind: "image" | "video" | "audio", signal: AbortSignal) => {
        signal.throwIfAborted();
        const node = nodesRef.current.find(item => item.id === nodeId);
        const taskId = kind === "image" ? node?.metadata?.imageTaskId : kind === "audio" ? node?.metadata?.audioTaskId : node?.metadata?.videoTaskId;
        if (!taskId || !editorAccess.canEdit()) throw new Error("生成位置已变化，请在当前节点重新生成");
        const receipt = await saveCanvasGenerationTarget(projectId, { nodeId, taskId, kind }, signal).catch(error => {
            if (error?.code === "CANVAS_FIELD_UNSUPPORTED") throw new Error(CANVAS_OPTION_UPDATE_MESSAGE);
            throw error;
        });
        signal.throwIfAborted();
        if (receipt?.confirmedGeneration?.taskId !== taskId) {
            if (receipt?.state === "conflict") throw new Error("画布存在未解决的版本冲突，编辑已保留，请处理后生成");
            throw new Error("本次生成位置尚未保存就绪，编辑已保留，请稍后重试");
        }
        const latest = nodesRef.current.find(item => item.id === nodeId);
        if (!editorAccess.canEdit() || (kind === "image" ? latest?.metadata?.imageTaskId : kind === "audio" ? latest?.metadata?.audioTaskId : latest?.metadata?.videoTaskId) !== taskId) throw new DOMException("生成任务已取消", "AbortError");
        const origin = generationRequestsRef.current.get(nodeId)?.originNodeId;
        const settingsSource = origin && origin !== nodeId ? nodesRef.current.find(item => item.id === origin) : latest;
        if (!settingsSource) throw new Error("生成来源已移除，请重新选择节点");
        if (hasUnsupportedCanvasOptions(latest?.metadata) || hasUnsupportedCanvasOptions(settingsSource.metadata))
            throw new Error(CANVAS_OPTION_UPDATE_MESSAGE);
        const target = buildCanvasGenerationTarget(useCanvasStore.getState().openProject(projectId), latest, kind);
        if (!target) throw new Error("生成位置已变化，请在当前节点重新生成");
        return { ...target, ...(origin && origin !== nodeId ? { settingsSourceNodeId: origin } : {}),
            ...(supportedCanvasOptions.length ? { supportedOptions: supportedCanvasOptions } : {}) };
    }, [editorAccess, generationRequestsRef, nodesRef, projectId]);

    const audioRequestOptions = useCallback((nodeId: string, signal: AbortSignal) => ({
        readReferenceAudio: (audio: ReferenceAudio, readSignal: AbortSignal) => readCanvasOriginal(audio.storageKey, { kind: "audio", scope: mediaScope, content: audio.url, signal: readSignal }),
        onProgress: (value: GenerationProgressObservation) => reportGenerationProgress(nodeId, signal, value),
    }), [mediaScope, reportGenerationProgress]);

    const imageRequestOptions = useCallback((nodeId: string, signal: AbortSignal, _taskId?: string, _previewSlots?: readonly { slotId: string; resultOrdinal: number }[]) => ({
        onProgress: (value: GenerationProgressObservation) => reportGenerationProgress(nodeId, signal, value),
        signal,
        readReferenceImage: async (image: ReferenceImage, readSignal: AbortSignal) => {
            const blob = await readCanvasOriginal(image.storageKey, { kind: "image", scope: mediaScope, content: image.dataUrl || image.url, signal: readSignal });
            readSignal.throwIfAborted();
            if (!blob) throw Object.assign(new Error("参考素材原件不存在"), { code: "CANVAS_ORIGINAL_MISSING", readStage: "source", sourceKind: "local" });
            return readFileAsDataUrl(blob, { signal: readSignal });
        },
    }), [mediaScope, reportGenerationProgress]);

    const requireCloudProjectId = useCallback(() => {
        const id = useCanvasStore.getState().openProject(projectId)?.cloud?.cloudProjectId;
        if (!id) throw new Error("画布云端身份尚未就绪，生成任务已保留");
        return id;
    }, [projectId]);

    const storeGeneratedImage = useCallback(async ({ nodeId, taskId, resultOrdinal, image, signal, title, prompt, model, source }: {
        nodeId: string; taskId?: string; resultOrdinal: number; image: GeneratedImage; signal: AbortSignal;
        title: string; prompt: string; model: string; source: string;
    }) => {
        const prepared = await prepareImmediateGeneratedImage(image, { signal });
        const uploaded = prepared.uploaded;
        signal.throwIfAborted();
        pageScope.signal.throwIfAborted();
        const displayUrl = prepared.displayUrl || uploaded.url || (image.blob ? "" : image.dataUrl);
        const historyId = taskId ? `light:${taskId}:${resultOrdinal}` : nanoid();
        reportGenerationProgress(nodeId, signal, { stage: "ready" });
        recordCanvasMediaOutput({ id: historyId, ...(taskId ? { resultIdentity: `canvas-image-task:${taskId}:${resultOrdinal}` } : {}),
            status: "success", kind: "image", origin: "ai", source, canvasNodeId: canvasNodeHistoryKey(projectId, nodeId),
            title, prompt, model, storageKey: uploaded.storageKey, fallbackUrl: displayUrl,
            width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType });
        return { uploaded, displayUrl, generationHistoryRecordId: historyId, pendingRemoteUrl: prepared.pendingRemoteUrl };
    }, [pageScope.signal, projectId, reportGenerationProgress]);

    const deliverViewerImage = useCallback(async (node: CanvasNodeData, result: Awaited<ReturnType<typeof requestGeneration>>,
        signal: AbortSignal, prompt: string, model: string) => {
        const runId = taskRunId(signal);
        const image = result.images[0];
        if (!image || (image.resultOrdinal !== undefined && image.resultOrdinal !== 0)) throw new Error(result.error || "原任务未返回对应的全景图");
        const { uploaded, displayUrl, generationHistoryRecordId } = await storeGeneratedImage({ nodeId: node.id,
            taskId: result.taskId, resultOrdinal: 0, image, signal, title: node.title, prompt, model, source: "canvas-image" });
        observeTaskUpdate({ nodeId: node.id, kind: "image", runId, taskId: result.taskId, resultId: generationHistoryRecordId },
            "completed", current => ({ ...current, metadata: { ...replaceImageMetadata(current.metadata, uploaded, displayUrl),
                imageTaskId: undefined, taskReviewRequired: undefined, generationHistoryRecordId, generationRunId: runId, status: NODE_STATUS_SUCCESS, errorDetails: undefined } }));
    }, [observeTaskUpdate, storeGeneratedImage, taskRunId]);

    const deliverImageTaskResult = useCallback(
        async ({ nodeId, slotId, resultOrdinal, taskId, image, signal, title, prompt, model, source }: {
            nodeId: string;
            slotId: string;
            resultOrdinal: number;
            taskId: string;
            image: GeneratedImage;
            signal: AbortSignal;
            title: string;
            prompt: string;
            model: string;
            source: string;
        }) => deliverCanvasImageTaskSlot({
            identity: { taskId, resultOrdinal },
            receipts: imageDeliveryReceiptsRef.current,
            isCurrent: () => !signal.aborted && !pageScope.signal.aborted && nodesRef.current.some((node) => node.id === nodeId && node.metadata?.imageTaskId === taskId),
            isHandled: () => {
                const metadata = nodesRef.current.find((node) => node.id === nodeId)?.metadata;
                return Boolean(
                    metadata?.deletedImageResults?.some((item) => item.taskId === taskId && item.resultOrdinal === resultOrdinal)
                    || metadata?.images?.some((item) => item.generationTaskId === taskId && item.generationResultOrdinal === resultOrdinal && item.storageKey),
                );
            },
            store: () => storeGeneratedImage({ nodeId, taskId, resultOrdinal, image, signal, title, prompt, model, source }),
            bind: async ({ uploaded, displayUrl, generationHistoryRecordId }) => {
                const current = nodesRef.current.find((node) => node.id === nodeId);
                if (!current) return;
                const updated = applyCanvasImageTaskBinding(current, {
                    taskId,
                    resultOrdinal,
                    slotId,
                    image: {
                        id: slotId,
                        generationHistoryRecordId,
                        status: NODE_STATUS_SUCCESS,
                        content: durableMediaContent(uploaded.storageKey, displayUrl),
                        storageKey: uploaded.storageKey,
                        ...(uploaded.width ? { naturalWidth: uploaded.width } : {}),
                        ...(uploaded.height ? { naturalHeight: uploaded.height } : {}),
                        bytes: uploaded.bytes,
                        mimeType: uploaded.mimeType,
                    },
                });
                if (updated?.metadata) await persistGenerationTaskIdentity(nodeId, updated.metadata, {
                    kind: "image", runId: taskRunId(signal, taskId), taskId, slotId, resultId: generationHistoryRecordId, phase: "completed", persistencePhase: "accepted", signal,
                });
            },
        }),
        [imageDeliveryReceiptsRef, nodesRef, pageScope, persistGenerationTaskIdentity, storeGeneratedImage, taskRunId],
    );

    const bindArchivedVideoToNode = useCallback(
        (targetNodeId: string, remoteUrl: string, historyMeta: { id?: string; title: string; prompt?: string; model: string; source: string; resultIdentity?: string } | undefined, archived: BackgroundArchivedMedia) => {
            if (pageScope.signal.aborted || !archived.storageKey) return;
            const videoConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
            documentEditor.reconcileRemote((entry) => {
                let changed = false;
                const nextNodes = entry.nodes.map((node) => {
                    if (node.id !== targetNodeId || node.type !== CanvasNodeType.Video) return node;
                    if (node.metadata?.storageKey) return node;
                    const matchesRemote = node.metadata?.content === remoteUrl
                        || (historyMeta?.id && node.metadata?.generationHistoryRecordId === historyMeta.id);
                    if (!matchesRemote) return node;
                    changed = true;
                    const width = archived.width || node.metadata?.naturalWidth;
                    const height = archived.height || node.metadata?.naturalHeight;
                    const durationMs = archived.durationMs ?? node.metadata?.durationMs;
                    const shouldFitSize = !node.metadata?.freeResize && !node.metadata?.naturalWidth && Boolean(width && height);
                    const nextSize = shouldFitSize
                        ? fitNodeSize(width!, height!, videoConfig.width, videoConfig.height)
                        : {};
                    return {
                        ...node,
                        ...nextSize,
                        metadata: {
                            ...node.metadata,
                            storageKey: archived.storageKey,
                            content: durableMediaContent(archived.storageKey, archived.url || remoteUrl),
                            bytes: archived.bytes,
                            mimeType: archived.mimeType || node.metadata?.mimeType || "video/mp4",
                            ...(width ? { naturalWidth: width } : {}),
                            ...(height ? { naturalHeight: height } : {}),
                            ...(durationMs !== undefined ? { durationMs } : {}),
                        },
                    };
                });
                return changed ? { ...entry, nodes: nextNodes } : entry;
            });
            nodesRef.current = documentEditor.read().nodes;
            if (historyMeta?.id) {
                recordCanvasMediaOutput({
                    id: historyMeta.id,
                    ...(historyMeta.resultIdentity ? { resultIdentity: historyMeta.resultIdentity } : {}),
                    status: "success",
                    kind: "video",
                    origin: "ai",
                    source: historyMeta.source,
                    canvasNodeId: canvasNodeHistoryKey(projectId, targetNodeId),
                    title: historyMeta.title,
                    prompt: historyMeta.prompt,
                    model: historyMeta.model,
                    storageKey: archived.storageKey,
                    fallbackUrl: archived.url || remoteUrl,
                    width: archived.width,
                    height: archived.height,
                    bytes: archived.bytes,
                    mimeType: archived.mimeType,
                    durationMs: archived.durationMs,
                });
            }
        },
        [documentEditor, nodesRef, pageScope.signal, projectId],
    );

    const bindArchivedImageToNode = useCallback(
        (
            targetNodeId: string,
            remoteUrl: string,
            slotId: string | undefined,
            historyMeta: { id?: string; title: string; prompt?: string; model: string; source: string; resultIdentity?: string } | undefined,
            archived: BackgroundArchivedMedia,
        ) => {
            if (pageScope.signal.aborted || !archived.storageKey) return;
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            documentEditor.reconcileRemote((entry) => {
                let changed = false;
                const nextNodes = entry.nodes.map((node) => {
                    if (node.id !== targetNodeId || (node.type !== CanvasNodeType.Image && node.type !== "panorama:viewer")) return node;
                    let slotChanged = false;
                    let updatedPrimaryFromSlot = false;
                    const nextImages = node.metadata?.images?.map((slot) => {
                        if (slot.storageKey) return slot;
                        const matchesSlot = (slotId && slot.id === slotId)
                            || slot.content === remoteUrl
                            || (historyMeta?.id && slot.generationHistoryRecordId === historyMeta.id);
                        if (!matchesSlot) return slot;
                        slotChanged = true;
                        if (node.metadata?.primaryImageId === slot.id) updatedPrimaryFromSlot = true;
                        const slotWidth = archived.width || slot.naturalWidth;
                        const slotHeight = archived.height || slot.naturalHeight;
                        return {
                            ...slot,
                            storageKey: archived.storageKey,
                            content: durableMediaContent(archived.storageKey, archived.url || remoteUrl),
                            bytes: archived.bytes,
                            mimeType: archived.mimeType || slot.mimeType || "image/png",
                            ...(slotWidth ? { naturalWidth: slotWidth } : {}),
                            ...(slotHeight ? { naturalHeight: slotHeight } : {}),
                        };
                    });

                    const matchesTopLevel = !node.metadata?.storageKey && (
                        node.metadata?.content === remoteUrl
                        || updatedPrimaryFromSlot
                        || (historyMeta?.id && node.metadata?.generationHistoryRecordId === historyMeta.id)
                    );
                    if (!slotChanged && !matchesTopLevel) return node;
                    changed = true;

                    if (!matchesTopLevel) {
                        return {
                            ...node,
                            metadata: {
                                ...node.metadata,
                                images: nextImages,
                            },
                        };
                    }

                    const width = archived.width || node.metadata?.naturalWidth;
                    const height = archived.height || node.metadata?.naturalHeight;
                    const shouldFitSize = node.type === CanvasNodeType.Image
                        && !node.metadata?.freeResize
                        && !node.metadata?.naturalWidth
                        && Boolean(width && height);
                    const nextSize = shouldFitSize
                        ? fitNodeSize(width!, height!, imageConfig.width, imageConfig.height)
                        : {};

                    return {
                        ...node,
                        ...nextSize,
                        metadata: {
                            ...node.metadata,
                            ...(nextImages ? { images: nextImages } : {}),
                            storageKey: archived.storageKey,
                            content: durableMediaContent(archived.storageKey, archived.url || remoteUrl),
                            bytes: archived.bytes,
                            mimeType: archived.mimeType || node.metadata?.mimeType || "image/png",
                            ...(width ? { naturalWidth: width } : {}),
                            ...(height ? { naturalHeight: height } : {}),
                        },
                    };
                });
                return changed ? { ...entry, nodes: nextNodes } : entry;
            });
            nodesRef.current = documentEditor.read().nodes;
            if (historyMeta?.id) {
                recordCanvasMediaOutput({
                    id: historyMeta.id,
                    ...(historyMeta.resultIdentity ? { resultIdentity: historyMeta.resultIdentity } : {}),
                    status: "success",
                    kind: "image",
                    origin: "ai",
                    source: historyMeta.source,
                    canvasNodeId: canvasNodeHistoryKey(projectId, targetNodeId),
                    title: historyMeta.title,
                    prompt: historyMeta.prompt,
                    model: historyMeta.model,
                    storageKey: archived.storageKey,
                    fallbackUrl: archived.url || remoteUrl,
                    width: archived.width,
                    height: archived.height,
                    bytes: archived.bytes,
                    mimeType: archived.mimeType,
                });
            }
        },
        [documentEditor, nodesRef, pageScope.signal, projectId],
    );

    const bindArchivedAudioToNode = useCallback(
        (targetNodeId: string, remoteUrl: string, historyMeta: { id?: string; title: string; prompt?: string; model: string; source: string; resultIdentity?: string } | undefined, archived: BackgroundArchivedMedia) => {
            if (pageScope.signal.aborted || !archived.storageKey) return;
            documentEditor.reconcileRemote((entry) => {
                let changed = false;
                const nextNodes = entry.nodes.map((node) => {
                    if (node.id !== targetNodeId || node.type !== CanvasNodeType.Audio) return node;
                    if (node.metadata?.storageKey) return node;
                    const matchesRemote = node.metadata?.content === remoteUrl
                        || (historyMeta?.id && node.metadata?.generationHistoryRecordId === historyMeta.id);
                    if (!matchesRemote) return node;
                    changed = true;
                    const durationMs = archived.durationMs ?? node.metadata?.durationMs;
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            storageKey: archived.storageKey,
                            content: durableMediaContent(archived.storageKey, archived.url || remoteUrl),
                            bytes: archived.bytes,
                            mimeType: archived.mimeType || node.metadata?.mimeType || "audio/mpeg",
                            ...(durationMs !== undefined ? { durationMs } : {}),
                        },
                    };
                });
                return changed ? { ...entry, nodes: nextNodes } : entry;
            });
            nodesRef.current = documentEditor.read().nodes;
            if (historyMeta?.id) {
                recordCanvasMediaOutput({
                    id: historyMeta.id,
                    ...(historyMeta.resultIdentity ? { resultIdentity: historyMeta.resultIdentity } : {}),
                    status: "success",
                    kind: "audio",
                    origin: "ai",
                    source: historyMeta.source,
                    canvasNodeId: canvasNodeHistoryKey(projectId, targetNodeId),
                    title: historyMeta.title,
                    prompt: historyMeta.prompt,
                    model: historyMeta.model,
                    storageKey: archived.storageKey,
                    fallbackUrl: archived.url || remoteUrl,
                    bytes: archived.bytes,
                    mimeType: archived.mimeType,
                    durationMs: archived.durationMs,
                });
            }
        },
        [documentEditor, nodesRef, pageScope.signal, projectId],
    );

    const scheduleBackgroundVideoArchive = useCallback(
        (targetNodeId: string, remoteUrl: string, historyMeta?: { id?: string; title: string; prompt?: string; model: string; source: string; resultIdentity?: string }) => {
            if (!isRemoteHttpMediaUrl(remoteUrl)) return;
            void enqueueBackgroundMediaArchive({
                remoteUrl,
                kind: "video",
                previewWarmup: { scope: mediaScope, previewKey: historyMeta?.id },
                onArchived: (archived) => bindArchivedVideoToNode(targetNodeId, remoteUrl, historyMeta, archived),
            }).catch(() => undefined);
        },
        [bindArchivedVideoToNode, mediaScope],
    );

    const scheduleBackgroundImageArchive = useCallback(
        (targetNodeId: string, remoteUrl: string, slotId?: string, historyMeta?: { id?: string; title: string; prompt?: string; model: string; source: string; resultIdentity?: string }) => {
            if (!isRemoteHttpMediaUrl(remoteUrl)) return;
            void enqueueBackgroundMediaArchive({
                remoteUrl,
                kind: "image",
                previewWarmup: { scope: mediaScope, previewKey: historyMeta?.id },
                onArchived: (archived) => bindArchivedImageToNode(targetNodeId, remoteUrl, slotId, historyMeta, archived),
            }).catch(() => undefined);
        },
        [bindArchivedImageToNode, mediaScope],
    );

    const scheduleBackgroundAudioArchive = useCallback(
        (targetNodeId: string, remoteUrl: string, historyMeta?: { id?: string; title: string; prompt?: string; model: string; source: string; resultIdentity?: string }) => {
            if (!isRemoteHttpMediaUrl(remoteUrl)) return;
            void enqueueBackgroundMediaArchive({
                remoteUrl,
                kind: "audio",
                onArchived: (archived) => bindArchivedAudioToNode(targetNodeId, remoteUrl, historyMeta, archived),
            }).catch(() => undefined);
        },
        [bindArchivedAudioToNode],
    );

    const completeVideoNodeTask = useCallback(
        async (
            nodeId: string,
            config: Parameters<typeof buildGenerationConfig>[0],
            prompt: string,
            images: Parameters<typeof createVideoGenerationTask>[2],
            signal: AbortSignal,
            extra: CanvasNodeData["metadata"] = {},
            videos: ReferenceVideo[] = [],
            audios: ReferenceAudio[] = [],
            historySource = "canvas-video",
        ) => {
            const runId = taskRunId(signal);
            observeTaskUpdate({ nodeId, kind: "video", runId }, "started", (item) => ({ ...item, metadata: { ...item.metadata, generationRunId: runId } }));
            const onProgress = (value: GenerationProgressObservation) => reportGenerationProgress(nodeId, signal, value);
            const task = await createVideoGenerationTask(config, prompt, images, {
                signal,
                onProgress,
                videos,
                audios,
            });
            if (task.provider !== "plugin") {
                const videoTaskProvider = task.provider;
                observeTaskUpdate({ nodeId, kind: "video", runId, taskId: task.id }, "progress", (item) => ({ ...item, metadata: { ...item.metadata, videoTaskId: task.id, videoTaskProvider } }));
            }
            const result = await waitForVideoGenerationTask(config, task, { signal, onProgress, onPreview: (url, taskId) => showTaskMediaPreview(nodeId, signal, url, taskId) });
            const prepared = await prepareImmediateGeneratedVideo(result, signal);
            const video = prepared.file;
            reportGenerationProgress(nodeId, signal, { stage: "ready" });
            const resultIdentity = `canvas-video-task:${task.provider}:${task.id}`;
            const historyRecord = recordCanvasMediaOutput({ status: "success", kind: "video", origin: "ai", source: historySource, resultIdentity, canvasNodeId: canvasNodeHistoryKey(projectId, nodeId), title: prompt.slice(0, 32), prompt, model: config.model, storageKey: video.storageKey, fallbackUrl: video.url, width: video.width, height: video.height, bytes: video.bytes, mimeType: video.mimeType, durationMs: video.durationMs });
            signal.throwIfAborted();
            pageScope.signal.throwIfAborted();
            observeTaskUpdate({ nodeId, kind: "video", runId, taskId: task.id, resultId: historyRecord?.id }, "completed", (item) => {
                const updated = applyGeneratedVideoResult(item, video, extra);
                return { ...updated, metadata: { ...updated.metadata, generationHistoryRecordId: historyRecord?.id, generationRunId: runId } };
            });
            if ("pendingRemoteUrl" in prepared && prepared.pendingRemoteUrl) {
                scheduleBackgroundVideoArchive(
                    nodeId,
                    prepared.pendingRemoteUrl,
                    { id: historyRecord?.id, resultIdentity, title: prompt.slice(0, 32), prompt, model: config.model, source: historySource },
                );
            }
        },
        [observeTaskUpdate, pageScope.signal, projectId, reportGenerationProgress, scheduleBackgroundVideoArchive, showTaskMediaPreview, taskRunId],
    );

    const recordMediaTaskFailure = useCallback((args: {
        nodeId: string;
        kind: "image" | "video" | "audio";
        runId: string;
        error: unknown;
        taskId?: string;
        slotId?: string;
        clearReview?: boolean;
        forceNodeError?: boolean;
        resumedImageTaskId?: string;
    }) => {
        const errorDetails = resolveCanvasGenerationFailureError(args.error, t("canvas.projectPage.generationFailed"));
        const clearVideoTaskId = isVideoTaskFailed(args.error);
        observeTaskUpdate(
            { nodeId: args.nodeId, kind: args.kind, runId: args.runId, taskId: args.taskId, slotId: args.slotId },
            "failed",
            (item) => buildCanvasMediaFailureNodeUpdate(item, {
                errorDetails,
                reviewRequired: false,
                clearReview: args.clearReview ?? clearVideoTaskId,
                clearVideoTaskId,
                forceNodeError: args.forceNodeError,
                failedImageId: args.slotId,
                resumedImageTaskId: args.resumedImageTaskId,
            }),
        );
        return { errorDetails, reviewRequired: false };
    }, [observeTaskUpdate, t]);

    const pollVideoNodeTask = useCallback(
        async (node: CanvasNodeData, silent = false, reviewTask?: CloudCanvasTaskSummary) => {
            const taskId = node.metadata?.videoTaskId || reviewTask?.id;
            if (canvasVideoTaskSaveFailed(node)) return;
            if (!taskId || generationRequestsRef.current.has(node.id) || videoPollIdsRef.current.has(node.id)) return;
            if (node.metadata?.videoTaskProvider === "platform" || reviewTask) return;
            videoPollIdsRef.current.add(node.id);
            let controller: AbortController | undefined;
            let runId = taskId;
            try {
                const generationConfig = buildGenerationConfig(effectiveConfig, node, "video");
                const provider = node.metadata?.videoTaskProvider;
                const recheckingPausedTask = node.metadata?.status === NODE_STATUS_ERROR;
                controller = startGenerationRequest(node.id, node.id, node.id, new AbortController());
                if (recheckingPausedTask) {
                    runId = taskRunId(controller.signal);
                    observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId }, "started", (item) => ({ ...item, metadata: { ...item.metadata, generationRunId: runId } }));
                } else {
                    runId = beginTaskObservation(node.id, "video", controller.signal);
                }
                if (!isAiConfigReady(generationConfig, generationConfig.model, "video")) {
                    if (silent) {
                        observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails: t("workbench.configFirst") } }));
                        return;
                    }
                    message.warning(generationConfigProblem(generationConfig, generationConfig.model, "video"));
                    return;
                }
                if (!recheckingPausedTask) observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId }, "progress", (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } }));
                const taskProvider: "gemini" | "openai" = provider === "gemini" ? "gemini" : "openai";
                let receivedStatus = false;
                const videoResult = await waitForVideoGenerationTask(generationConfig, { id: taskId, provider: taskProvider, model: generationConfig.model }, {
                    signal: controller.signal,
                    onPreview: (url, previewTaskId) => showTaskMediaPreview(node.id, controller!.signal, url, previewTaskId),
                    onProgress: (value) => {
                        if (recheckingPausedTask && !receivedStatus) {
                            receivedStatus = true;
                            observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId }, "progress", (item) => item.metadata?.videoTaskId === taskId ? ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } }) : item);
                        }
                        reportGenerationProgress(node.id, controller!.signal, value);
                    },
                });
                const prepared = await prepareImmediateGeneratedVideo(videoResult, controller.signal);
                const video = prepared.file;
                reportGenerationProgress(node.id, controller.signal, { stage: "ready" });
                const resultIdentity = `canvas-video-task:${taskProvider}:${taskId}`;
                const historyRecord = recordCanvasMediaOutput({ status: "success", kind: "video", origin: "ai", source: "canvas-video", resultIdentity, canvasNodeId: canvasNodeHistoryKey(projectId, node.id), title: node.title, prompt: node.metadata?.generationPrompt ?? node.metadata?.prompt, model: generationConfig.model, storageKey: video.storageKey, fallbackUrl: video.url, width: video.width, height: video.height, bytes: video.bytes, mimeType: video.mimeType, durationMs: video.durationMs });
                controller.signal.throwIfAborted();
                pageScope.signal.throwIfAborted();
                observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId, resultId: historyRecord?.id }, "completed", (item) => {
                    const updated = applyGeneratedVideoResult(item, video, {});
                    return { ...updated, metadata: { ...updated.metadata, generationHistoryRecordId: historyRecord?.id, generationRunId: runId, taskReviewRequired: undefined } };
                });
                if ("pendingRemoteUrl" in prepared && prepared.pendingRemoteUrl) {
                    scheduleBackgroundVideoArchive(
                        node.id,
                        prepared.pendingRemoteUrl,
                        { id: historyRecord?.id, resultIdentity, title: node.title, prompt: node.metadata?.generationPrompt ?? node.metadata?.prompt, model: generationConfig.model, source: "canvas-video" },
                    );
                }
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                recordMediaTaskFailure({ nodeId: node.id, kind: "video", runId, taskId, error, forceNodeError: true });
            } finally {
                videoPollIdsRef.current.delete(node.id);
                if (controller) {
                    finishGenerationRequest(node.id, controller);
                }
            }
        },
        [beginTaskObservation, effectiveConfig, finishGenerationRequest, generationRequestsRef, isAiConfigReady, message, observeTaskUpdate, pageScope.signal, projectId, recordMediaTaskFailure, reportGenerationProgress, scheduleBackgroundVideoArchive, showTaskMediaPreview, startGenerationRequest, t, taskRunId, videoPollIdsRef],
    );

    const pendingRemoteMediaSignature = useMemo(() => {
        if (loadedProjectId !== projectId) return "";
        const parts: string[] = [];
        for (const node of nodes) {
            const meta = node.metadata;
            if (!meta) continue;
            if (
                (node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Image || node.type === "panorama:viewer" || node.type === CanvasNodeType.Audio)
                && meta.status === NODE_STATUS_SUCCESS
                && !meta.storageKey
                && isRemoteHttpMediaUrl(meta.content)
            ) {
                parts.push(`${node.id}|${node.type}|top|${meta.content}`);
            }
            if (node.type === CanvasNodeType.Image && Array.isArray(meta.images)) {
                for (const slot of meta.images) {
                    if (slot.status === NODE_STATUS_SUCCESS && !slot.storageKey && isRemoteHttpMediaUrl(slot.content)) {
                        parts.push(`${node.id}|slot:${slot.id}|${slot.content}`);
                    }
                }
            }
        }
        return parts.join("\n");
    }, [loadedProjectId, nodes, projectId]);

    useEffect(() => {
        if (loadedProjectId !== projectId || !pendingRemoteMediaSignature) return;
        for (const node of nodesRef.current) {
            const meta = node.metadata;
            if (!meta) continue;
            const model = meta.model || "";
            const prompt = meta.generationPrompt ?? meta.prompt;
            const historyId = meta.generationHistoryRecordId;

            if (node.type === CanvasNodeType.Video && meta.status === NODE_STATUS_SUCCESS && !meta.storageKey && isRemoteHttpMediaUrl(meta.content)) {
                scheduleBackgroundVideoArchive(
                    node.id,
                    meta.content,
                    historyId ? { id: historyId, title: node.title, prompt, model, source: "canvas-video" } : undefined,
                );
            } else if (node.type === CanvasNodeType.Audio && meta.status === NODE_STATUS_SUCCESS && !meta.storageKey && isRemoteHttpMediaUrl(meta.content)) {
                scheduleBackgroundAudioArchive(
                    node.id,
                    meta.content,
                    historyId ? { id: historyId, title: node.title, prompt, model, source: "canvas-audio" } : undefined,
                );
            } else if ((node.type === CanvasNodeType.Image || node.type === "panorama:viewer")) {
                let topCoveredBySlot = false;
                if (Array.isArray(meta.images)) {
                    for (const slot of meta.images) {
                        if (slot.status === NODE_STATUS_SUCCESS && !slot.storageKey && isRemoteHttpMediaUrl(slot.content)) {
                            if (slot.content === meta.content) topCoveredBySlot = true;
                            scheduleBackgroundImageArchive(
                                node.id,
                                slot.content,
                                slot.id,
                                slot.generationHistoryRecordId ? { id: slot.generationHistoryRecordId, title: node.title, prompt, model, source: "canvas-image" } : undefined,
                            );
                        }
                    }
                }
                if (!topCoveredBySlot && meta.status === NODE_STATUS_SUCCESS && !meta.storageKey && isRemoteHttpMediaUrl(meta.content)) {
                    scheduleBackgroundImageArchive(
                        node.id,
                        meta.content,
                        undefined,
                        historyId ? { id: historyId, title: node.title, prompt, model, source: "canvas-image" } : undefined,
                    );
                }
            }
        }
    }, [loadedProjectId, nodesRef, pendingRemoteMediaSignature, projectId, scheduleBackgroundAudioArchive, scheduleBackgroundImageArchive, scheduleBackgroundVideoArchive]);

    return {
        showTaskMediaPreview,
        handleTransientHandoff,
        startGenerationRequest,
        taskRunId,
        reportGenerationProgress,
        beginTaskObservation,
        discardTaskPreparation,
        finishGenerationRequest,
        reportTaskIdentityFailure,
        persistGenerationTaskIdentity,
        prepareGenerationTarget,
        audioRequestOptions,
        imageRequestOptions,
        requireCloudProjectId,
        storeGeneratedImage,
        deliverViewerImage,
        deliverImageTaskResult,
        bindArchivedVideoToNode,
        bindArchivedImageToNode,
        bindArchivedAudioToNode,
        scheduleBackgroundVideoArchive,
        scheduleBackgroundImageArchive,
        scheduleBackgroundAudioArchive,
        completeVideoNodeTask,
        pollVideoNodeTask,
        recordMediaTaskFailure,
    };
}
