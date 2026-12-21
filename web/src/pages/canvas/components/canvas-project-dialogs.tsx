import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { Button, Modal } from "antd";
import type { TFunction } from "i18next";

import { AssetPickerModal, type InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import type { CanvasTransientTaskImage } from "@/components/canvas/canvas-display-node";
import type { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import { captureCanvasMediaOrigin } from "@/components/canvas/canvas-media-motion";
import { CanvasNodeAngleDialog } from "@/components/canvas/canvas-node-angle-dialog";
import { CanvasNodeCropDialog } from "@/components/canvas/canvas-node-crop-dialog";
import { CanvasNodeInfoModal } from "@/components/canvas/canvas-node-hover-toolbar";
import { CanvasNodeMediaDetail, type CanvasPreviewOrigin } from "@/components/canvas/canvas-node-media-detail";
import { CanvasNodeSplitDialog } from "@/components/canvas/canvas-node-split-dialog";
import { CanvasNodeUpscaleDialog } from "@/components/canvas/canvas-node-upscale-dialog";
import { resolveCanvasOpenedTaskMedia, type CanvasOpenedTaskMedia } from "@/components/canvas/canvas-task-media-preview";
import { ScenePlanDialogLoader } from "@/components/canvas/scene-plan-dialog-loader";
import { useCanvasOriginalNode } from "@/components/canvas/use-canvas-original-url";
import type { SceneDocument } from "@/features/scene-plan/core/types";
import type { createCanvasDocumentEditor } from "@/lib/canvas/canvas-document-editor";
import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-helpers";
import { isCanvasLocalImageKey } from "@/lib/canvas/canvas-local-image-result";
import { canvasNodeHistoryKey } from "@/lib/canvas/canvas-node-history";
import { canvasTaskImageDisplayNode, resolveCanvasTaskImagePreview } from "@/lib/canvas/canvas-task-image-preview";
import { startCanvasLocalImageResult } from "@/services/canvas-local-image-results";
import type { useEffectiveConfig } from "@/stores/use-config-store";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import type { createCanvasMediaOperations } from "../canvas-media-operation";
import type { useCanvasLocalImageActions } from "../hooks/use-canvas-local-image-actions";

type CanvasAnnotationDialogComponent = (typeof import("@/components/canvas/canvas-node-annotation-dialog"))["CanvasNodeAnnotationDialog"];
type CanvasAnnotationDialogLoad = { status: "ready"; Dialog: CanvasAnnotationDialogComponent } | { status: "failed"; staleRelease: boolean };

const ANNOTATION_MODULE_FETCH_FAILURE = /dynamically imported module|module script failed|unable to preload|networkerror|failed to fetch/i;

function isAnnotationModuleFetchFailure(reason: unknown) {
    const message = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
    return ANNOTATION_MODULE_FETCH_FAILURE.test(message);
}

function CanvasAnnotationDialogPending({ node, onClose }: { node: CanvasNodeData; onClose: () => void }) {
    const [origin] = useState(() => captureCanvasMediaOrigin(node.id));
    return (
        <Modal
            open
            footer={null}
            title={null}
            closable={false}
            onCancel={onClose}
            width="100vw"
            transitionName=""
            maskTransitionName=""
            styles={{ container: { padding: 0, boxShadow: "none", background: "transparent" } }}
            style={{ top: 0, maxWidth: "100vw", margin: 0 }}
        >
            <span role="status" className="sr-only">正在打开图像编辑…</span>
            {origin?.poster && (
                <img
                    src={origin.poster}
                    alt="图片预览"
                    className="pointer-events-none fixed object-contain"
                    style={{ left: origin.left, top: origin.top, width: origin.width, height: origin.height, filter: "blur(4px)" }}
                />
            )}
        </Modal>
    );
}

function CanvasAnnotationDialogUnavailable({ staleRelease, onClose }: { staleRelease: boolean; onClose: () => void }) {
    return (
        <Modal open title="标注工具加载失败" footer={<Button onClick={onClose}>关闭</Button>} onCancel={onClose}>
            <div className="space-y-2 text-sm">
                <p>画布、节点和编辑内容都还在，可以继续查看、编辑和保存；只有图片标注这一次打不开。</p>
                <p>{staleRelease ? "可能是当前页面加载标注模块时出错，请先手动按 Ctrl+S 确认“已保存到本地”后再重新打开软件。" : "暂时无法确认加载失败的原因；画布内容不受影响。"}</p>
                <p>需要重启软件或重新进入画布时，请先按 Ctrl+S（或点顶部保存状态）确认已保存到本地；保存失败时请先通过左上角菜单导出备份（.zip）。</p>
            </div>
        </Modal>
    );
}

export type CanvasAnnotationTargetState = {
    source: CanvasNodeData;
    lifetime: AbortController;
    invalid?: boolean;
    localEdit?: boolean;
};

type LocalImageActions = ReturnType<typeof useCanvasLocalImageActions>;

export type CanvasProjectDialogsProps = {
    projectId: string;
    mediaScope: string;
    effectiveConfig: ReturnType<typeof useEffectiveConfig>;
    editorAccess: ReturnType<typeof useCanvasEditorAccess>;
    documentEditor: ReturnType<typeof createCanvasDocumentEditor>;
    mediaOperations: ReturnType<typeof createCanvasMediaOperations>;
    nodeById: Map<string, CanvasNodeData>;
    connections: CanvasConnection[];
    setNodes: (next: CanvasNodeData[] | ((prev: CanvasNodeData[]) => CanvasNodeData[])) => void;
    setConnections: (next: CanvasConnection[] | ((prev: CanvasConnection[]) => CanvasConnection[])) => void;
    preserveNodeHistory: (node: CanvasNodeData) => Promise<unknown>;
    waitForSpatialGestureEnd: (signal: AbortSignal) => Promise<void>;
    transientImageByNode: Record<string, CanvasTransientTaskImage[]>;
    infoNodeId: string | null;
    setInfoNodeId: Dispatch<SetStateAction<string | null>>;
    cropTargetNode: CanvasNodeData | null;
    setCropTargetNode: Dispatch<SetStateAction<CanvasNodeData | null>>;
    annotationTarget: CanvasAnnotationTargetState | null;
    setAnnotationTarget: Dispatch<SetStateAction<CanvasAnnotationTargetState | null>>;
    splitTargetNode: CanvasNodeData | null;
    setSplitTargetNode: Dispatch<SetStateAction<CanvasNodeData | null>>;
    upscaleNodeId: string | null;
    setUpscaleNodeId: Dispatch<SetStateAction<string | null>>;
    superResolveNodeId: string | null;
    setSuperResolveNodeId: Dispatch<SetStateAction<string | null>>;
    angleTargetNode: CanvasNodeData | null;
    setAngleTargetNode: Dispatch<SetStateAction<CanvasNodeData | null>>;
    scenePlanTarget: CanvasNodeData | null;
    setScenePlanTarget: Dispatch<SetStateAction<CanvasNodeData | null>>;
    previewNodeId: string | null;
    setPreviewNodeId: Dispatch<SetStateAction<string | null>>;
    previewImageId: string | null;
    setPreviewImageId: Dispatch<SetStateAction<string | null>>;
    previewTaskMedia: CanvasOpenedTaskMedia | undefined;
    setPreviewTaskMedia: Dispatch<SetStateAction<CanvasOpenedTaskMedia | undefined>>;
    previewOrigin: CanvasPreviewOrigin | undefined;
    clearConfirmOpen: boolean;
    setClearConfirmOpen: Dispatch<SetStateAction<boolean>>;
    clearCanvas: () => void;
    assetPickerOpen: boolean;
    setAssetPickerOpen: Dispatch<SetStateAction<boolean>>;
    onInsertAsset: (payload: InsertAssetPayload) => Promise<void>;
    selectNodeHistoryResult: (
        nodeId: string,
        record: GenerationHistoryRecord,
        url: string,
        onApplied?: () => void,
        prepareDisplay?: (record: GenerationHistoryRecord, signal: AbortSignal) => Promise<{ width: number; height: number } | null>,
    ) => void;
    downloadCanvasMedia: (target: CanvasNodeData | CanvasNodeData[], imageId?: string) => void;
    saveNodeAsset: (node: CanvasNodeData) => Promise<void>;
    cropImageNode: LocalImageActions["cropImageNode"];
    annotateImageNode: LocalImageActions["annotateImageNode"];
    splitImageNode: LocalImageActions["splitImageNode"];
    submitLocalImageEdit: LocalImageActions["submitLocalImageEdit"];
    upscaleImageNode: LocalImageActions["upscaleImageNode"];
    generateAngleNode: LocalImageActions["generateAngleNode"];
    t: TFunction;
};

export function CanvasProjectDialogs({
    projectId,
    mediaScope,
    effectiveConfig,
    editorAccess,
    documentEditor,
    mediaOperations,
    nodeById,
    connections,
    setNodes,
    setConnections,
    preserveNodeHistory,
    waitForSpatialGestureEnd,
    transientImageByNode,
    infoNodeId,
    setInfoNodeId,
    cropTargetNode,
    setCropTargetNode,
    annotationTarget,
    setAnnotationTarget,
    splitTargetNode,
    setSplitTargetNode,
    upscaleNodeId,
    setUpscaleNodeId,
    superResolveNodeId,
    setSuperResolveNodeId,
    angleTargetNode,
    setAngleTargetNode,
    scenePlanTarget,
    setScenePlanTarget,
    previewNodeId,
    setPreviewNodeId,
    previewImageId,
    setPreviewImageId,
    previewTaskMedia,
    setPreviewTaskMedia,
    previewOrigin,
    clearConfirmOpen,
    setClearConfirmOpen,
    clearCanvas,
    assetPickerOpen,
    setAssetPickerOpen,
    onInsertAsset,
    selectNodeHistoryResult,
    downloadCanvasMedia,
    saveNodeAsset,
    cropImageNode,
    annotateImageNode,
    splitImageNode,
    submitLocalImageEdit,
    upscaleImageNode,
    generateAngleNode,
    t,
}: CanvasProjectDialogsProps) {
    const [annotationDialogLoad, setAnnotationDialogLoad] = useState<CanvasAnnotationDialogLoad | null>(null);

    const infoNode = infoNodeId ? nodeById.get(infoNodeId) || null : null;
    const imageToolSourceInvalid = (source: CanvasNodeData) => {
        const current = nodeById.get(source.id);
        return (
            !editorAccess.canEdit()
            || current?.type !== source.type
            || (source.metadata?.storageKey
                ? current?.metadata?.storageKey !== source.metadata.storageKey
                : Boolean(current?.metadata?.storageKey) || current?.metadata?.content !== source.metadata?.content)
        );
    };

    const cropSource = useCanvasOriginalNode(cropTargetNode, mediaScope);
    const annotationSource = useCanvasOriginalNode(annotationTarget?.source || null, mediaScope);
    const splitSource = useCanvasOriginalNode(splitTargetNode, mediaScope);
    const upscaleSource = useCanvasOriginalNode(upscaleNodeId ? nodeById.get(upscaleNodeId) || null : null, mediaScope);
    const superResolveSource = useCanvasOriginalNode(superResolveNodeId ? nodeById.get(superResolveNodeId) || null : null, mediaScope);
    const [cropNode, splitNode, upscaleNode, superResolveNode] = [cropSource.node, splitSource.node, upscaleSource.node, superResolveSource.node];
    const failedOriginalRead = [upscaleSource, superResolveSource].find((source) => source.error);

    useEffect(() => {
        if (!annotationTarget || annotationDialogLoad) return;
        let active = true;
        void import("@/components/canvas/canvas-node-annotation-dialog").then(
            (module) => {
                if (active) setAnnotationDialogLoad({ status: "ready", Dialog: module.CanvasNodeAnnotationDialog });
            },
            (reason) => {
                if (active) setAnnotationDialogLoad({ status: "failed", staleRelease: isAnnotationModuleFetchFailure(reason) });
            },
        );
        return () => {
            active = false;
        };
    }, [annotationTarget, annotationDialogLoad]);

    useEffect(() => {
        if (!annotationTarget || annotationTarget.invalid) return;
        const source = annotationTarget.source;
        const check = () => {
            const current = documentEditor.read().nodes.find((node) => node.id === source.id);
            const sameMedia = source.metadata?.storageKey
                ? current?.metadata?.storageKey === source.metadata.storageKey
                : !current?.metadata?.storageKey && current?.metadata?.content === source.metadata?.content;
            if (!editorAccess.canEdit() || current?.type !== source.type || !sameMedia) {
                annotationTarget.lifetime.abort();
                setAnnotationTarget((target) => (target?.source === source ? { ...target, invalid: true } : target));
            }
        };
        const unsubscribe = documentEditor.subscribe(check);
        const unsubscribeAccess = editorAccess.subscribeInvalidation(check);
        check();
        return () => {
            unsubscribe();
            unsubscribeAccess();
        };
    }, [annotationTarget, documentEditor, editorAccess, setAnnotationTarget]);

    const AnnotationDialogComponent = annotationDialogLoad && annotationDialogLoad.status === "ready" ? annotationDialogLoad.Dialog : null;
    const annotationDialogFailure = annotationDialogLoad && annotationDialogLoad.status === "failed" ? annotationDialogLoad : null;

    const previewBaseNode = previewNodeId ? nodeById.get(previewNodeId) || null : null;
    const previewSlot = previewImageId ? previewBaseNode?.metadata?.images?.find((image) => image.id === previewImageId) : undefined;
    const previewNode = previewBaseNode && previewSlot ? { ...previewBaseNode, metadata: { ...previewBaseNode.metadata, ...previewSlot } } : previewBaseNode;
    const previewDisplayNode = useMemo(
        () =>
            previewNode?.type === "image"
                ? canvasTaskImageDisplayNode(previewNode, resolveCanvasTaskImagePreview(previewNode, transientImageByNode[previewNode.id], mediaScope, previewImageId || undefined))
                : resolveCanvasOpenedTaskMedia(previewNode, previewTaskMedia, mediaScope),
        [previewNode, previewTaskMedia, transientImageByNode, previewImageId, mediaScope],
    );
    useEffect(() => {
        if (!previewNodeId) setPreviewTaskMedia(undefined);
    }, [previewNodeId, setPreviewTaskMedia]);
    useEffect(() => {
        setPreviewNodeId(null);
        setPreviewTaskMedia(undefined);
    }, [mediaScope, setPreviewNodeId, setPreviewTaskMedia]);

    const saveScenePlan = async (scene: SceneDocument, signal: AbortSignal, images: ReadonlyMap<string, string>) => {
        const target = scenePlanTarget;
        const current = target && documentEditor.read().nodes.find((node) => node.id === target.id);
        if (!target || !current || current.type !== "scene-plan" || current.metadata?.scenePlan !== target.metadata?.scenePlan) {
            throw new Error("原调度图已变化，未覆盖新内容；当前编辑稿仍保留");
        }
        const operation = mediaOperations.begin(current, signal);
        try {
            const { prepareScenePlan, assertScenePlanFitsCanvas } = await import("@/features/scene-plan/host-document");
            const { scenePlanSaveResult } = await import("@/features/scene-plan/save-result");
            if (!isCanvasLocalImageKey(current.metadata?.storageKey)) await preserveNodeHistory(current);
            operation.assertActive();
            const metadata = await prepareScenePlan(scene, operation.signal, images, { scope: mediaScope, canvasNodeId: canvasNodeHistoryKey(projectId, target.id) });
            const prepareResult = (historyId?: string) => {
                operation.assertActive();
                const document = documentEditor.read();
                const latest = document.nodes.find((node) => node.id === target.id);
                if (
                    !latest
                    || latest.type !== "scene-plan"
                    || latest.metadata?.scenePlan !== target.metadata?.scenePlan
                    || latest.metadata?.scenePlanOutputId !== current.metadata?.scenePlanOutputId
                ) {
                    throw new Error("原调度图已变化，未覆盖新内容；当前编辑稿仍保留");
                }
                const result = scenePlanSaveResult(document, target.id, metadata, historyId);
                assertScenePlanFitsCanvas({ ...document, ...result, title: "", viewport: { x: 0, y: 0, k: 1 }, recentEditedNodeIds: [] });
                return result;
            };
            prepareResult();
            await waitForSpatialGestureEnd(operation.signal);
            const result = prepareResult(metadata.generationHistoryRecordId);
            const apply = () =>
                documentEditor.command(() => {
                    setNodes(result.nodes);
                    setConnections(result.connections);
                });
            operation.commit(apply);
            startCanvasLocalImageResult(metadata.storageKey);
        } catch (error) {
            if (operation.signal.aborted) throw new Error("节点、页面或编辑权限已变化，未覆盖原图；当前编辑稿仍保留");
            throw error;
        } finally {
            operation.dispose();
        }
    };

    return (
        <>
            <Modal
                open={Boolean(failedOriginalRead)}
                title="素材原件暂时无法读取"
                okText="重试读取"
                cancelText="关闭"
                onOk={() => failedOriginalRead?.retry()}
                onCancel={() => {
                    setCropTargetNode(null);
                    setSplitTargetNode(null);
                    setUpscaleNodeId(null);
                    setSuperResolveNodeId(null);
                    setAngleTargetNode(null);
                    setPreviewNodeId(null);
                }}
            >
                <p>节点和原件引用已保留，可以重试读取后继续操作。</p>
            </Modal>

            <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} onClose={() => setInfoNodeId(null)} />

            {scenePlanTarget && (
                <ScenePlanDialogLoader
                    key={scenePlanTarget.id}
                    node={scenePlanTarget}
                    backgroundCandidates={connections
                        .filter((c) => c.toNodeId === scenePlanTarget.id)
                        .flatMap((c) => {
                            const source = nodeById.get(c.fromNodeId);
                            return source?.type === "image" && (source.metadata?.storageKey || source.metadata?.content)
                                ? [{ id: source.id, scope: mediaScope, name: source.title || "画布图片", storageKey: source.metadata.storageKey, url: source.metadata.content }]
                                : [];
                        })}
                    onSave={saveScenePlan}
                    onClose={() => setScenePlanTarget(null)}
                    invalid={!editorAccess.editable || !nodeById.has(scenePlanTarget.id) || nodeById.get(scenePlanTarget.id)?.metadata?.scenePlan !== scenePlanTarget.metadata?.scenePlan}
                />
            )}

            {annotationTarget ? (
                annotationDialogFailure ? (
                    <CanvasAnnotationDialogUnavailable
                        onClose={() => {
                            setAnnotationTarget(null);
                            setAnnotationDialogLoad(null);
                        }}
                        staleRelease={annotationDialogFailure.staleRelease}
                    />
                ) : AnnotationDialogComponent ? (
                    <AnnotationDialogComponent
                        dataUrl={annotationSource.node?.metadata?.content || ""}
                        source={{ node: annotationTarget.source, scope: mediaScope, error: annotationSource.error, retry: annotationSource.retry }}
                        title={annotationTarget.source.title}
                        invalidReason={annotationTarget.invalid ? "原图片或编辑权限已变化，编辑稿已保留，请退出后重新打开" : undefined}
                        onClose={() => setAnnotationTarget(null)}
                        onConfirm={(payload, signal) => annotateImageNode(annotationSource.node!, payload, signal)}
                        localEdit={
                            annotationTarget.localEdit
                                ? {
                                      config: buildGenerationConfig(effectiveConfig, annotationTarget.source, "image"),
                                      onGenerate: (payload, signal) => submitLocalImageEdit(annotationSource.node!, payload, signal, true),
                                      onImport: (payload, signal) => submitLocalImageEdit(annotationSource.node!, payload, signal, false),
                                  }
                                : undefined
                        }
                    />
                ) : (
                    <CanvasAnnotationDialogPending node={annotationTarget.source} onClose={() => setAnnotationTarget(null)} />
                )
            ) : null}

            {cropTargetNode ? (
                <CanvasNodeCropDialog
                    dataUrl={cropNode?.metadata?.content || ""}
                    source={{ node: cropTargetNode, scope: mediaScope, invalid: imageToolSourceInvalid(cropTargetNode), error: cropSource.error, retry: cropSource.retry }}
                    open
                    onClose={() => setCropTargetNode(null)}
                    onConfirm={(crop, signal) => cropImageNode(cropNode!, crop, signal)}
                />
            ) : null}

            {splitTargetNode ? (
                <CanvasNodeSplitDialog
                    dataUrl={splitNode?.metadata?.content || ""}
                    source={{ node: splitTargetNode, scope: mediaScope, invalid: imageToolSourceInvalid(splitTargetNode), error: splitSource.error, retry: splitSource.retry }}
                    open
                    onClose={() => setSplitTargetNode(null)}
                    onConfirm={(params, signal) => splitImageNode(splitNode!, params, signal)}
                />
            ) : null}

            {upscaleNode?.metadata?.content ? (
                <CanvasNodeUpscaleDialog
                    dataUrl={upscaleNode.metadata.content}
                    open={Boolean(upscaleNode)}
                    onClose={() => setUpscaleNodeId(null)}
                    onConfirm={(params, signal) => upscaleImageNode(upscaleNode!, params, signal)}
                />
            ) : null}

            <Modal title={t("canvas.projectPage.superResolve")} open={Boolean(superResolveNode?.metadata?.content)} centered footer={null} onCancel={() => setSuperResolveNodeId(null)}>
                <div className="py-8 text-center text-base font-medium">{t("canvas.projectPage.notImplemented")}</div>
            </Modal>

            {angleTargetNode ? (
                <CanvasNodeAngleDialog
                    source={{ node: angleTargetNode, scope: mediaScope, invalid: imageToolSourceInvalid(angleTargetNode) }}
                    open
                    onClose={() => setAngleTargetNode(null)}
                    onConfirm={(params, signal) => generateAngleNode(angleTargetNode, params, signal)}
                />
            ) : null}

            {previewNode ? (
                <CanvasNodeMediaDetail
                    mediaOperations={mediaOperations}
                    key={previewNode.id}
                    projectId={projectId}
                    node={previewNode}
                    displayNode={previewDisplayNode || undefined}
                    mediaScope={mediaScope}
                    origin={previewOrigin}
                    onSelect={(nodeId, record, url, prepareDisplay) => {
                        if (!editorAccess.canEdit()) return;
                        selectNodeHistoryResult(nodeId, record, url, () => setPreviewImageId(null), prepareDisplay);
                    }}
                    onDownload={(node) => downloadCanvasMedia([node], previewImageId || undefined)}
                    onSaveAsset={(node) => void saveNodeAsset(node)}
                    onClose={() => {
                        setPreviewNodeId(null);
                        setPreviewImageId(null);
                    }}
                />
            ) : null}

            <Modal
                title={t("canvas.projectPage.clearTitle")}
                open={clearConfirmOpen}
                centered
                onCancel={() => setClearConfirmOpen(false)}
                footer={
                    <>
                        <Button onClick={() => setClearConfirmOpen(false)}>{t("common.cancel")}</Button>
                        <Button danger type="primary" onClick={clearCanvas}>
                            {t("canvas.projectPage.clear")}
                        </Button>
                    </>
                }
            >
                <p className="text-sm opacity-60">{t("canvas.projectPage.clearDescription")}</p>
            </Modal>

            <AssetPickerModal open={assetPickerOpen} onInsert={onInsertAsset} onClose={() => setAssetPickerOpen(false)} />
        </>
    );
}
