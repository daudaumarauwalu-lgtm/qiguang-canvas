import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { MessageInstance } from "antd/es/message/interface";
import { nanoid } from "nanoid";

import type { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import { CanvasNodeHistory } from "@/components/canvas/canvas-node-history";
import type { createCanvasDocumentEditor } from "@/lib/canvas/canvas-document-editor";
import {
    deleteCanvasGenerationCard,
    isCanvasGenerationCardHistoryRecoveryPending,
    resolveCanvasGenerationCardView,
    withCanvasGenerationHistoryReceipts,
} from "@/lib/canvas/canvas-generation-cards";
import { isCanvasMediaKind, retainCanvasMediaOutputs } from "@/lib/canvas/canvas-generation-history-association";
import { deleteCanvasImageTaskSlot } from "@/lib/canvas/canvas-generation-helpers";
import { createCanvasNodeCopyWithConnections } from "@/lib/canvas/canvas-node-copy";
import {
    adoptNodeGenerationHistoryFromSource,
    applyNodeHistoryResult,
    canvasNodeHistoryKey,
    createNodeHistoryCopy,
    nextNodeHistoryCopyPosition,
    runCanvasNodeHistoryPreflight,
    type CanvasNodeHistoryPreflightEntry,
} from "@/lib/canvas/canvas-node-history";
import { adoptExistingCanvasOutput } from "@/services/generation-history";
import { historyPreservationErrorMessage, recordDurableOutput } from "@/services/generation-history-producers";
import { useGenerationHistoryStore } from "@/stores/use-generation-history-store";
import type { CanvasConnection, CanvasNodeData, Position, ViewportTransform } from "@/types/canvas";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import { canvasHistoryReadError, hasCanvasHistoryAssociation, prepareCanvasHistoryResult } from "../canvas-history-media";
import type { createCanvasMediaOperations } from "../canvas-media-operation";

export type UseCanvasHistoryAndCardsParams = {
    projectId: string;
    accountId: string;
    mediaScope: string;
    pageSignal: AbortSignal;
    editorAccess: ReturnType<typeof useCanvasEditorAccess>;
    documentEditor: ReturnType<typeof createCanvasDocumentEditor>;
    mediaOperations: ReturnType<typeof createCanvasMediaOperations>;
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    viewportRef: MutableRefObject<ViewportTransform>;
    setNodes: (next: CanvasNodeData[] | ((prev: CanvasNodeData[]) => CanvasNodeData[])) => void;
    setConnections: (next: CanvasConnection[] | ((prev: CanvasConnection[]) => CanvasConnection[])) => void;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    screenToCanvas: (clientX: number, clientY: number) => Position;
    waitForSpatialGestureEnd: (signal: AbortSignal) => Promise<void>;
    message: MessageInstance;
};

export function useCanvasHistoryAndCards({
    projectId,
    accountId,
    mediaScope,
    pageSignal,
    editorAccess,
    documentEditor,
    mediaOperations,
    nodesRef,
    connectionsRef,
    viewportRef,
    setNodes,
    setConnections,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setDialogNodeId,
    screenToCanvas,
    waitForSpatialGestureEnd,
    message,
}: UseCanvasHistoryAndCardsParams) {
    const historyPreflightsRef = useRef(new Map<string, CanvasNodeHistoryPreflightEntry>());

    const preserveNodeHistory = useCallback(
        (node: CanvasNodeData) =>
            runCanvasNodeHistoryPreflight(
                historyPreflightsRef.current,
                node,
                async () => {
                    const readCurrent = () => nodesRef.current.find((current) => current.id === node.id);
                    const current = () => !pageSignal.aborted && editorAccess.canEdit();
                    return await adoptNodeGenerationHistoryFromSource(node, adoptExistingCanvasOutput, projectId, current, readCurrent);
                },
                `${accountId}:${projectId}`,
            ),
        [accountId, editorAccess, nodesRef, pageSignal, projectId],
    );

    const selectNodeHistoryResult = useCallback(
        (
            nodeId: string,
            record: GenerationHistoryRecord,
            url: string,
            onApplied?: () => void,
            prepareDisplay?: (record: GenerationHistoryRecord, signal: AbortSignal) => Promise<{ width: number; height: number } | null>,
        ) => {
            const source = documentEditor.read().nodes.find((node) => node.id === nodeId);
            if (!source || source.type !== record.kind) return;
            const selectedCard = withCanvasGenerationHistoryReceipts(source, useGenerationHistoryStore.getState().records).metadata?.generationCards?.find(
                (card) => card.id === source.metadata?.selectedGenerationCardId,
            );
            if (!isCanvasMediaKind(source.type) && selectedCard && isCanvasGenerationCardHistoryRecoveryPending(source, selectedCard)) {
                message.warning("当前结果的历史记录尚未保存，请先恢复记录后再切换。");
                return;
            }
            const apply = (selectedRecord: GenerationHistoryRecord) => {
                documentEditor.command(() => {
                    setNodes((prev) => prev.map((node) => (node.id === nodeId ? retainCanvasMediaOutputs(node, node, applyNodeHistoryResult(node, selectedRecord, url), nanoid) : node)));
                });
                onApplied?.();
            };
            const localHistory = useGenerationHistoryStore.getState().records;
            const alreadyAssociated = hasCanvasHistoryAssociation(source, projectId, localHistory);
            prepareCanvasHistoryResult({
                source,
                record,
                scope: mediaScope,
                documentEditor,
                mediaOperations,
                waitForCommit: waitForSpatialGestureEnd,
                apply,
                preserveSource: alreadyAssociated || isCanvasMediaKind(source.type) ? undefined : () => preserveNodeHistory(source),
                onPreservationError: (error) => message.error(historyPreservationErrorMessage(error)),
                prepareDisplay,
                previewTier: Math.max(source.width, source.height) * viewportRef.current.k * Math.min(window.devicePixelRatio || 1, 2) > 288 ? 1600 : 320,
                onUnavailable: (error) => message.warning(canvasHistoryReadError(error)),
            });
        },
        [documentEditor, mediaOperations, mediaScope, message, preserveNodeHistory, projectId, setNodes, viewportRef, waitForSpatialGestureEnd],
    );

    const duplicateNodeHistoryResult = useCallback(
        (nodeId: string, record: GenerationHistoryRecord, url: string, screenPosition: Position) => {
            const source = documentEditor.read().nodes.find((node) => node.id === nodeId);
            if (!source || source.type !== record.kind) return;
            const id = nanoid();
            const anchor = screenToCanvas(screenPosition.x, screenPosition.y);
            const apply = (selectedRecord: GenerationHistoryRecord) => {
                documentEditor.command(() => {
                    setNodes((prev) => [...prev, createNodeHistoryCopy(source, selectedRecord, url, id, nextNodeHistoryCopyPosition(anchor, prev))]);
                    const copied = createCanvasNodeCopyWithConnections(source, connectionsRef.current, { id, position: anchor, connectionId: () => nanoid() });
                    setConnections((prev) => [...prev, ...copied.connections]);
                });
                setSelectedNodeIds(new Set([id]));
                setSelectedConnectionId(null);
                setDialogNodeId(null);
            };
            prepareCanvasHistoryResult({
                source,
                record,
                scope: mediaScope,
                documentEditor,
                mediaOperations,
                waitForCommit: waitForSpatialGestureEnd,
                apply,
                onUnavailable: () => message.warning("历史素材原件暂时无法读取，未创建副本"),
            });
        },
        [connectionsRef, documentEditor, mediaOperations, mediaScope, message, screenToCanvas, setConnections, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, waitForSpatialGestureEnd],
    );

    const recoverGenerationCard = useCallback(
        async (nodeId: string, cardId: string) => {
            if (pageSignal.aborted || !editorAccess.canEdit()) return;
            const node = nodesRef.current.find((item) => item.id === nodeId);
            const card = node?.metadata?.generationCards?.find((item) => item.id === cardId);
            const view = node && card ? resolveCanvasGenerationCardView(node, card) : undefined;
            if (node && card && view?.historyRecoveryPending) {
                const metadata = node.metadata!;
                const image = card.kind === "image" ? view.recoveryImage : undefined;
                const link = documentEditor.prepareGenerationHistoryLink({
                    projectId,
                    nodeId,
                    card: { ...card },
                    media: {
                        imageId: image?.id,
                        content: image ? image.content : metadata.content,
                        storageKey: image ? image.storageKey : metadata.storageKey,
                        runId: metadata.generationRunId,
                    },
                });
                if (!link) return;
                try {
                    const record = await recordDurableOutput({
                        status: "success",
                        kind: card.kind,
                        origin: "ai",
                        source: "canvas-history-repair",
                        canvasNodeId: canvasNodeHistoryKey(projectId, nodeId),
                        title: node.title,
                        prompt: metadata.generationPrompt || metadata.prompt,
                        model: metadata.model,
                        storageKey: image ? image.storageKey : metadata.storageKey,
                        fallbackUrl: image ? image.content : metadata.content,
                        width: image ? image.naturalWidth : metadata.naturalWidth,
                        height: image ? image.naturalHeight : metadata.naturalHeight,
                        bytes: image ? image.bytes : metadata.bytes,
                        mimeType: image ? image.mimeType : metadata.mimeType,
                        durationMs: metadata.durationMs,
                    });
                    if (pageSignal.aborted || !editorAccess.canEdit()) return;
                    if (record) {
                        link.complete(record.id);
                        nodesRef.current = documentEditor.read().nodes;
                    } else {
                        message.warning("结果已保留，但历史仍未保存，请释放浏览器空间后重试。");
                    }
                } finally {
                    link.dispose();
                }
                return;
            }
            message.warning("任务记录暂时不可用，请刷新后重试恢复；不会重新提交生成。");
        },
        [documentEditor, editorAccess, message, nodesRef, pageSignal, projectId],
    );

    const selectGenerationCard = useCallback(
        (nodeId: string, cardId: string) => {
            documentEditor.command(() =>
                setNodes((previous) =>
                    previous.map((node) => {
                        if (node.id !== nodeId) return node;
                        const card = node.metadata?.generationCards?.find((value) => value.id === cardId);
                        return card && resolveCanvasGenerationCardView(node, card).selectable
                            ? { ...node, metadata: { ...node.metadata, selectedGenerationCardId: cardId } }
                            : node;
                    }),
                ),
            );
        },
        [documentEditor, setNodes],
    );

    const deleteGenerationCard = useCallback(
        (nodeId: string, cardId: string) => {
            documentEditor.command(
                () =>
                    setNodes((previous) =>
                        previous.map((node) => {
                            if (node.id !== nodeId) return node;
                            const card = node.metadata?.generationCards?.find((value) => value.id === cardId);
                            const failedImages = card ? resolveCanvasGenerationCardView(node, card).failedImages : [];
                            return failedImages.reduce((current, image) => deleteCanvasImageTaskSlot(current, image.id), deleteCanvasGenerationCard(node, cardId));
                        }),
                    ),
                "user",
            );
        },
        [documentEditor, setNodes],
    );

    const deleteGenerationCards = useCallback(
        (nodeId: string, cardIds: string[]) => {
            if (!cardIds.length) return;
            documentEditor.command(
                () =>
                    setNodes((previous) =>
                        previous.map((node) =>
                            node.id === nodeId
                                ? cardIds.reduce((current, cardId) => {
                                      const card = current.metadata?.generationCards?.find((value) => value.id === cardId);
                                      const failedImages = card ? resolveCanvasGenerationCardView(current, card).failedImages : [];
                                      return failedImages.reduce((value, image) => deleteCanvasImageTaskSlot(value, image.id), deleteCanvasGenerationCard(current, cardId));
                                  }, node)
                                : node,
                        ),
                    ),
                "user",
            );
        },
        [documentEditor, setNodes],
    );

    const renderNodeHistory = useCallback(
        (item: CanvasNodeData) => (
            <CanvasNodeHistory
                projectId={projectId}
                node={item}
                onSelect={selectNodeHistoryResult}
                onCopy={duplicateNodeHistoryResult}
                onSelectGenerationCard={selectGenerationCard}
                onDeleteGenerationCard={deleteGenerationCard}
                onDeleteGenerationCards={deleteGenerationCards}
                onRecoverGenerationCard={recoverGenerationCard}
            />
        ),
        [deleteGenerationCard, deleteGenerationCards, duplicateNodeHistoryResult, projectId, recoverGenerationCard, selectGenerationCard, selectNodeHistoryResult],
    );

    return {
        preserveNodeHistory,
        selectNodeHistoryResult,
        duplicateNodeHistoryResult,
        recoverGenerationCard,
        selectGenerationCard,
        deleteGenerationCard,
        deleteGenerationCards,
        renderNodeHistory,
    };
}
