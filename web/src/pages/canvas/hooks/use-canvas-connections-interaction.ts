import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Dispatch, MouseEvent as ReactMouseEvent, MutableRefObject, PointerEvent as ReactPointerEvent, RefObject, SetStateAction } from "react";
import { nanoid } from "nanoid";

import type { PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import { buildNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import { getNodeSpec } from "@/constant/canvas";
import { audioConnectionSourcePatch } from "@/lib/canvas/canvas-audio-source-selection";
import { planCanvasBatchConnections } from "@/lib/canvas/canvas-batch-connections";
import { findCanvasConnectionDropTarget } from "@/lib/canvas/canvas-connection-drop-target";
import { isCanvasConnectionSurface } from "@/lib/canvas/canvas-connection-hit-layer";
import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-helpers";
import { checkImageMaterialSpecs } from "@/lib/canvas/canvas-image-material-specs";
import { imageOperationInputError } from "@/lib/canvas/canvas-image-operation";
import {
    buildCompatibleMaterialModelPatch,
    evaluateModelMaterialCompatibility,
    evaluateSelectedMaterialCompatibility,
    findFirstCompatibleMaterialModel,
    formatMaterialConnectionRejection,
    type CanvasMaterialCounts,
    type CanvasMaterialMode,
} from "@/lib/canvas/canvas-model-material-compatibility";
import { applyNodeConfigPatch, createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { normalizeConnection } from "@/lib/canvas/canvas-node-geometry";
import { nextNumberedCanvasNodeTitle } from "@/lib/canvas/canvas-node-naming";
import { planCanvasVideoEditConnectionCleanup } from "@/lib/canvas/canvas-video-edit-connections";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { selectImageModelParameters, selectVideoModelParameters } from "@/lib/platform-model-parameters";
import { matchRemoteModel } from "@/services/platform-model-directory";
import {
    canvasGenerationCreationPatch,
    canvasGenerationModelSwitchPatch,
    canvasGenerationPreferenceChannel,
    useCanvasGenerationPreferencesStore,
} from "@/stores/canvas/use-canvas-generation-preferences-store";
import type { AiConfig } from "@/stores/use-config-store";
import {
    CanvasNodeType,
    type CanvasConnection,
    type CanvasNodeData,
    type CanvasNodeTypeId,
    type ConnectionHandle,
    type ContextMenuState,
    type Position,
    type ViewportTransform,
} from "@/types/canvas";
import type { createCanvasDragFrame } from "../canvas-drag-frame";
import type { useCanvasFeedback } from "./use-canvas-feedback";
import type {
    AntdMessageApi,
    BatchConnectionDrag,
    CanvasDocumentHandle,
    CanvasTranslate,
    ConnectionDropTarget,
    PlatformDirectoryHandle,
} from "./canvas-project-types";

type UseCanvasConnectionsInteractionParams = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    setNodes: CanvasDocumentHandle["setNodes"];
    setConnections: CanvasDocumentHandle["setConnections"];
    documentEditor: CanvasDocumentHandle["editor"];
    effectiveConfig: AiConfig;
    platformDirectory: PlatformDirectoryHandle;
    autoNumberMediaNodes: boolean;
    dragFrame: ReturnType<typeof createCanvasDragFrame>;
    containerRef: RefObject<HTMLDivElement | null>;
    viewportRef: MutableRefObject<ViewportTransform>;
    promptCommitRef: MutableRefObject<((finishEditing?: boolean) => void) | null>;
    selectedNodeIdsRef: MutableRefObject<Set<string>>;
    connectingParams: ConnectionHandle | null;
    connectingParamsRef: MutableRefObject<ConnectionHandle | null>;
    setConnectingParams: Dispatch<SetStateAction<ConnectionHandle | null>>;
    batchConnecting: BatchConnectionDrag | null;
    batchConnectingRef: MutableRefObject<BatchConnectionDrag | null>;
    setBatchConnectingState: Dispatch<SetStateAction<BatchConnectionDrag | null>>;
    connectionTargetNodeIdRef: MutableRefObject<string | null>;
    setConnectionTargetNodeId: Dispatch<SetStateAction<string | null>>;
    pendingConnectionCreateRef: MutableRefObject<PendingConnectionCreate | null>;
    setPendingConnectionCreate: Dispatch<SetStateAction<PendingConnectionCreate | null>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setHoveredNodeId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    setMouseWorld: Dispatch<SetStateAction<Position>>;
    screenToCanvas: (clientX: number, clientY: number) => Position;
    playFeedback: ReturnType<typeof useCanvasFeedback>;
    message: AntdMessageApi;
    t: CanvasTranslate;
};

export function useCanvasConnectionsInteraction({
    nodes,
    connections,
    nodesRef,
    connectionsRef,
    setNodes,
    setConnections,
    documentEditor,
    effectiveConfig,
    platformDirectory,
    autoNumberMediaNodes,
    dragFrame,
    containerRef,
    viewportRef,
    promptCommitRef,
    selectedNodeIdsRef,
    connectingParams,
    connectingParamsRef,
    setConnectingParams,
    batchConnecting,
    batchConnectingRef,
    setBatchConnectingState,
    connectionTargetNodeIdRef,
    setConnectionTargetNodeId,
    pendingConnectionCreateRef,
    setPendingConnectionCreate,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setHoveredNodeId,
    setDialogNodeId,
    setContextMenu,
    setMouseWorld,
    screenToCanvas,
    playFeedback,
    message,
    t,
}: UseCanvasConnectionsInteractionParams) {
    const connectionPointerRef = useRef<{ id?: number; type: string } | null>(null);
    const ownsConnectionPointer = useCallback((event: PointerEvent) => {
        const owner = connectionPointerRef.current;
        return !owner || (owner.type === event.pointerType && (owner.id === undefined || owner.id === event.pointerId));
    }, []);
    useEffect(() => () => {
        dragFrame.cancel();
    }, [dragFrame]);

    const setConnecting = useCallback((next: ConnectionHandle | null) => {
        dragFrame.cancel();
        connectingParamsRef.current = next;
        setConnectingParams(next);
        if (!next) {
            connectionPointerRef.current = null;
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
        }
    }, [connectingParamsRef, connectionTargetNodeIdRef, dragFrame, setConnectingParams, setConnectionTargetNodeId]);

    const setBatchConnecting = useCallback((next: BatchConnectionDrag | null) => {
        dragFrame.cancel();
        batchConnectingRef.current = next;
        setBatchConnectingState(next);
        if (!next) {
            connectionPointerRef.current = null;
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
        }
    }, [batchConnectingRef, connectionTargetNodeIdRef, dragFrame, setBatchConnectingState, setConnectionTargetNodeId]);

    const cancelConnectionDrag = useCallback(() => {
        if (pendingConnectionCreateRef.current) return; // Creation menu owns a completed blank drop.
        setConnecting(null);
        setBatchConnecting(null);
    }, [pendingConnectionCreateRef, setConnecting, setBatchConnecting]);

    const isBatchSourceEligible = useCallback((source: CanvasNodeData) => getNodeDefinition(source.type)?.hasSourceHandle ?? true, []);
    const getVideoEditDurationLimit = useCallback((targetNodeId: string, sourceNodes = nodesRef.current) => {
        const target = sourceNodes.find((node) => node.id === targetNodeId);
        if (!target) return null;
        const generationConfig = buildGenerationConfig(effectiveConfig, target, "video");
        if (generationConfig.channelMode !== "remote" || generationConfig.videoMode !== "videoEdit") return null;
        const model = matchRemoteModel(platformDirectory.models, generationConfig.model, "video");
        return selectVideoModelParameters(model, generationConfig, { hasVideoInput: true }).modePolicy?.videoDurationLimit || null;
    }, [effectiveConfig, nodesRef, platformDirectory.models]);

    const validateVideoEditConnectionSources = useCallback((targetNodeId: string, sourceNodeIds: string[], sourceNodes = nodesRef.current) => {
        const limit = getVideoEditDurationLimit(targetNodeId, sourceNodes);
        if (!limit) return { acceptedSourceNodeIds: sourceNodeIds, messages: [] as string[] };
        const candidateConnections = sourceNodeIds.map((fromNodeId, index) => ({ id: `candidate:${index}`, fromNodeId, toNodeId: targetNodeId }));
        const plan = planCanvasVideoEditConnectionCleanup({ nodes: sourceNodes, connections: candidateConnections, targetNodeId, limit });
        const removed = new Set(plan.removedSourceNodeIds);
        return { acceptedSourceNodeIds: sourceNodeIds.filter((sourceNodeId) => !removed.has(sourceNodeId)), messages: plan.messages };
    }, [getVideoEditDurationLimit, nodesRef]);

    const planMaterialAwareConnection = useCallback(({
        targetNodeId,
        candidateConnections,
        sourceNodes = nodesRef.current,
        existingConnections = connectionsRef.current,
    }: {
        targetNodeId: string;
        candidateConnections: CanvasConnection[];
        sourceNodes?: CanvasNodeData[];
        existingConnections?: CanvasConnection[];
    }) => {
        const target = sourceNodes.find((node) => node.id === targetNodeId);
        const materialMode: CanvasMaterialMode | null = target?.type === CanvasNodeType.Image
            ? "image"
            : target?.type === CanvasNodeType.Video
                ? "video"
                : target?.type === CanvasNodeType.Audio ? "audio" : null;
        if (!target || !materialMode) return { ok: true as const, patch: undefined };

        const readCounts = (context: ReturnType<typeof buildNodeGenerationContext>): CanvasMaterialCounts => {
            return { image: context.referenceImages.length, video: context.referenceVideos.length, audio: context.referenceAudios.length };
        };
        const existingCounts = readCounts(buildNodeGenerationContext(targetNodeId, sourceNodes, existingConnections, ""));
        const candidateContext = buildNodeGenerationContext(targetNodeId, sourceNodes, candidateConnections, "");
        const candidateCounts = readCounts(candidateContext);
        const hasMaterialChange = (Object.keys(candidateCounts) as Array<keyof CanvasMaterialCounts>)
            .some((kind) => candidateCounts[kind] !== existingCounts[kind]);
        const audioSourcePatch = audioConnectionSourcePatch(targetNodeId, sourceNodes, existingConnections, candidateConnections);
        if (effectiveConfig.channelMode !== "remote") return { ok: true as const, patch: audioSourcePatch };
        if (platformDirectory.status !== "ready") return { ok: false as const, message: "模型列表加载中，请稍后重试" };

        const generationConfig = { ...buildGenerationConfig(effectiveConfig, target, materialMode), ...audioSourcePatch };
        const currentModel = matchRemoteModel(platformDirectory.models, generationConfig.model, materialMode);
        const imageOperation = materialMode === "image" ? selectImageModelParameters(currentModel || undefined, generationConfig).imageOperation : undefined;
        if (imageOperation) {
            const error = imageOperationInputError(imageOperation, candidateCounts.image, candidateCounts.video, candidateCounts.audio, true);
            return error ? { ok: false as const, message: error } : { ok: true as const, patch: undefined };
        }
        const checkImageSpecs = (model: Parameters<typeof selectImageModelParameters>[0] = currentModel, config: Parameters<typeof selectImageModelParameters>[1] = generationConfig) => {
            if (materialMode !== "image") return undefined;
            return checkImageMaterialSpecs(selectImageModelParameters(model || undefined, config).referenceImageLimit,
                candidateContext.referenceImages.map(ref => { const node = sourceNodes.find(item => item.id === ref.id); return { name: node?.title, bytes: node?.metadata?.bytes, mimeType: node?.metadata?.mimeType }; })).message;
        };
        const acceptCurrentModel = () => {
            const specMessage = checkImageSpecs();
            return specMessage ? { ok: false as const, message: specMessage } : { ok: true as const, patch: audioSourcePatch };
        };
        if (!hasMaterialChange) return acceptCurrentModel();
        const existingTotal = existingCounts.image + existingCounts.video + existingCounts.audio;
        if (existingTotal > 0) {
            const compatibility = evaluateSelectedMaterialCompatibility(currentModel, materialMode, candidateCounts, generationConfig);
            return compatibility.compatible
                ? acceptCurrentModel()
                : { ok: false as const, message: formatMaterialConnectionRejection(compatibility, existingCounts, candidateCounts) };
        }

        if (currentModel) {
            const exact = evaluateSelectedMaterialCompatibility(currentModel, materialMode, candidateCounts, generationConfig);
            if (exact.compatible) return acceptCurrentModel();
        }
        const selected = currentModel && evaluateModelMaterialCompatibility(currentModel, materialMode, candidateCounts).compatible
            ? { model: currentModel }
            : findFirstCompatibleMaterialModel(platformDirectory.models, materialMode, candidateCounts);
        if (!selected) return { ok: false as const, message: "当前没有模型支持这组素材" };

        const changingModel = selected.model.id !== currentModel?.id;
        const basePatch = changingModel
            ? canvasGenerationModelSwitchPatch(
                useCanvasGenerationPreferencesStore.getState().preferences,
                canvasGenerationPreferenceChannel(effectiveConfig),
                materialMode,
                selected.model.id,
                selected.model,
            )
            : {};
        if (!basePatch) return { ok: false as const, message: "当前没有模型支持这组素材" };
        const materialPatch = buildCompatibleMaterialModelPatch(selected.model, materialMode, candidateCounts, { ...generationConfig, ...basePatch });
        if (!materialPatch) return { ok: false as const, message: "当前没有模型支持这组素材" };
        const nextSpecMessage = checkImageSpecs(selected.model, { ...generationConfig, ...basePatch, ...materialPatch, count: String(materialPatch.count ?? basePatch.count ?? generationConfig.count) });
        if (nextSpecMessage) return { ok: false as const, message: nextSpecMessage };
        return {
            ok: true as const,
            patch: { ...basePatch, ...materialPatch, ...audioSourcePatch } as Partial<NonNullable<CanvasNodeData["metadata"]>>,
        };
    }, [connectionsRef, effectiveConfig, nodesRef, platformDirectory.models, platformDirectory.status]);

    const duplicateTargetIds = useMemo(() => {
        if (!connectingParams && !batchConnecting) return new Set<string>();
        const nodeById = new Map(nodes.map(node => [node.id, node]));
        const sources = new Set(connectingParams ? [connectingParams.nodeId] : (batchConnecting?.sourceIds || []).filter(id => {
            const node = nodeById.get(id);
            return node && isBatchSourceEligible(node);
        }));
        const targets = new Map<string, Set<string>>();
        for (const edge of connections) {
            const [source, target] = connectingParams?.handleType === "target"
                ? [edge.toNodeId, edge.fromNodeId] : [edge.fromNodeId, edge.toNodeId];
            if (!sources.has(source)) continue;
            const connected = targets.get(target) || new Set<string>();
            connected.add(source);
            targets.set(target, connected);
        }
        return new Set([...targets].filter(([id, connected]) => connected.size === sources.size && !sources.has(id)).map(([id]) => id));
    }, [connections, connectingParams, batchConnecting, nodes, isBatchSourceEligible]);
    const duplicateTargetIdsRef = useRef(duplicateTargetIds);
    duplicateTargetIdsRef.current = duplicateTargetIds;

    const selectConnectionDestination = useCallback((nodeId: string) => {
        const selection = new Set([nodeId]);
        selectedNodeIdsRef.current = selection;
        setSelectedNodeIds(selection);
        setSelectedConnectionId(null);
        setHoveredNodeId(null);
        setDialogNodeId(nodeId);
    }, [selectedNodeIdsRef, setDialogNodeId, setHoveredNodeId, setSelectedConnectionId, setSelectedNodeIds]);

    const connectNodes = useCallback(
        (current: ConnectionHandle, targetNodeId: string) => {
            if (current.nodeId === targetNodeId) { playFeedback("connection-failure"); return; }

            const connection = normalizeConnection(current.nodeId, targetNodeId, nodesRef.current, current.handleType);
            if (!connection) {
                playFeedback("connection-failure");
                message.warning(t("canvas.projectPage.connectionUnavailable"));
                setPendingConnectionCreate(null);
                setConnecting(null);
                return;
            }
            const { fromNodeId, toNodeId } = connection;
            const exists = connectionsRef.current.some((conn) => conn.fromNodeId === fromNodeId && conn.toNodeId === toNodeId);
            if (exists) { playFeedback("connection-failure"); return; }
            const validation = validateVideoEditConnectionSources(toNodeId, [fromNodeId]);
            if (!validation.acceptedSourceNodeIds.length) {
                playFeedback("connection-failure");
                message.warning(validation.messages[0]);
                return;
            }
            const nextConnection = { id: nanoid(), fromNodeId, toNodeId };
            const materialPlan = planMaterialAwareConnection({
                targetNodeId: toNodeId,
                candidateConnections: [...connectionsRef.current, nextConnection],
            });
            if (!materialPlan.ok) {
                playFeedback("connection-failure");
                message.warning(materialPlan.message);
                return;
            }
            documentEditor.command(() => {
                if (materialPlan.patch) setNodes((previous) => previous.map((node) => node.id === toNodeId ? applyNodeConfigPatch(node, materialPlan.patch!) : node));
                setConnections((prev) => [...prev, nextConnection]);
            });
            playFeedback("connection-success");
            selectConnectionDestination(targetNodeId);
            setContextMenu(null);
        },
        [connectionsRef, documentEditor, message, nodesRef, planMaterialAwareConnection, playFeedback, selectConnectionDestination, setConnecting, setConnections, setContextMenu, setNodes, setPendingConnectionCreate, t, validateVideoEditConnectionSources],
    );

    const connectBatchNodes = useCallback((current: BatchConnectionDrag, targetNodeId: string) => {
        const plan = planCanvasBatchConnections({
            nodes: nodesRef.current,
            connections: connectionsRef.current,
            sourceIds: current.sourceIds,
            targetId: targetNodeId,
            isSourceEligible: isBatchSourceEligible,
        });
        if (!plan.edges.length) {
            playFeedback("connection-failure");
            message.warning("没有可新增的连线");
            return;
        }
        const validation = validateVideoEditConnectionSources(targetNodeId, plan.edges.map((edge) => edge.fromNodeId));
        const acceptedSources = new Set(validation.acceptedSourceNodeIds);
        const acceptedEdges = plan.edges.filter((edge) => acceptedSources.has(edge.fromNodeId));
        if (!acceptedEdges.length) {
            playFeedback("connection-failure");
            message.warning(validation.messages[0] || "没有可新增的连线");
            return;
        }
        const nextConnections = acceptedEdges.map((edge) => ({ id: nanoid(), ...edge }));
        const materialPlan = planMaterialAwareConnection({
            targetNodeId,
            candidateConnections: [...connectionsRef.current, ...nextConnections],
        });
        if (!materialPlan.ok) {
            playFeedback("connection-failure");
            message.warning(materialPlan.message);
            return;
        }
        documentEditor.command(() => {
            if (materialPlan.patch) setNodes((previous) => previous.map((node) => node.id === targetNodeId ? applyNodeConfigPatch(node, materialPlan.patch!) : node));
            setConnections((previous) => [...previous, ...nextConnections]);
        });
        playFeedback("connection-success");
        const skipped = plan.skipped.total + (plan.edges.length - acceptedEdges.length);
        if (skipped) message.warning(`已连接 ${acceptedEdges.length} 个节点，跳过 ${skipped} 个${validation.messages[0] ? `；${validation.messages[0]}` : ""}`);
        else message.success(`已连接 ${acceptedEdges.length} 个节点`);
        selectConnectionDestination(targetNodeId);
        setContextMenu(null);
    }, [connectionsRef, documentEditor, isBatchSourceEligible, message, nodesRef, planMaterialAwareConnection, playFeedback, selectConnectionDestination, setConnections, setContextMenu, setNodes, validateVideoEditConnectionSources]);

    const generationPreferenceMetadata = useCallback(
        (type: CanvasNodeTypeId) => {
            const mode = type === CanvasNodeType.Image ? "image" : type === CanvasNodeType.Video ? "video" : type === CanvasNodeType.Text ? "text" : type === CanvasNodeType.Audio ? "audio" : null;
            if (!mode) return undefined;
            return canvasGenerationCreationPatch(
                useCanvasGenerationPreferencesStore.getState().preferences,
                canvasGenerationPreferenceChannel(effectiveConfig),
                mode,
                effectiveConfig.channelMode === "remote"
                    ? (model) => platformDirectory.status !== "ready" || Boolean(matchRemoteModel(platformDirectory.models, model, mode))
                    : undefined,
            ) || undefined;
        },
        [effectiveConfig, platformDirectory.models, platformDirectory.status],
    );

    const createDefaultNode = useCallback((type: CanvasNodeTypeId, position: Position) => {
        const title = autoNumberMediaNodes
            ? nextNumberedCanvasNodeTitle(type, getNodeSpec(type).title, nodesRef.current)
            : undefined;
        return createCanvasNode(type, position, generationPreferenceMetadata(type), { title });
    }, [autoNumberMediaNodes, generationPreferenceMetadata, nodesRef]);

    const createConnectedNode = useCallback(
        (type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Video | CanvasNodeType.Audio, pending: PendingConnectionCreate) => {
            const newNode = createDefaultNode(type, pending.position);
            const nextNodes = [...nodesRef.current, newNode];
            const batchPlan = pending.kind === "batch" ? planCanvasBatchConnections({ nodes: nextNodes, connections: connectionsRef.current, sourceIds: pending.sourceIds, targetId: newNode.id, isSourceEligible: isBatchSourceEligible }) : null;
            const edges = pending.kind === "single"
                ? [normalizeConnection(pending.connection.nodeId, newNode.id, nextNodes, pending.connection.handleType)].filter((connection): connection is { fromNodeId: string; toNodeId: string } => Boolean(connection))
                : batchPlan!.edges;
            const validationMessages: string[] = [];
            const acceptedEdges = edges.filter((edge) => {
                const validation = validateVideoEditConnectionSources(edge.toNodeId, [edge.fromNodeId], nextNodes);
                validationMessages.push(...validation.messages);
                return validation.acceptedSourceNodeIds.length > 0;
            });
            if (!acceptedEdges.length) {
                playFeedback("connection-failure");
                message.warning(validationMessages[0] || t("canvas.projectPage.connectionUnavailable"));
                setPendingConnectionCreate(null);
                setConnecting(null);
                setBatchConnecting(null);
                return;
            }
            const nextConnections = acceptedEdges.map((connection) => ({ id: nanoid(), ...connection }));
            const materialPlan = planMaterialAwareConnection({
                targetNodeId: newNode.id,
                candidateConnections: [...connectionsRef.current, ...nextConnections],
                sourceNodes: nextNodes,
            });
            if (!materialPlan.ok) {
                playFeedback("connection-failure");
                message.warning(materialPlan.message);
                setPendingConnectionCreate(null);
                setConnecting(null);
                setBatchConnecting(null);
                return;
            }
            const preparedNode = materialPlan.patch ? applyNodeConfigPatch(newNode, materialPlan.patch) : newNode;
            documentEditor.command(() => {
                setNodes((prev) => [...prev, preparedNode]);
                setConnections((prev) => [...prev, ...nextConnections]);
            });
            playFeedback("connection-success");
            if (pending.kind === "batch") {
                const skipped = batchPlan!.skipped.total + (edges.length - acceptedEdges.length);
                if (skipped) message.warning(`已创建节点并连接 ${acceptedEdges.length} 个来源，跳过 ${skipped} 个${validationMessages[0] ? `；${validationMessages[0]}` : ""}`);
                else message.success(`已创建节点并连接 ${acceptedEdges.length} 个来源`);
            }
            selectConnectionDestination(newNode.id);
            setPendingConnectionCreate(null);
            setConnecting(null);
            setBatchConnecting(null);
        },
        [connectionsRef, createDefaultNode, documentEditor, isBatchSourceEligible, message, nodesRef, planMaterialAwareConnection, playFeedback, selectConnectionDestination, setBatchConnecting, setConnecting, setConnections, setNodes, setPendingConnectionCreate, t, validateVideoEditConnectionSources],
    );

    const cancelPendingConnectionCreate = useCallback(() => {
        setPendingConnectionCreate(null);
        setConnecting(null);
        setBatchConnecting(null);
    }, [setBatchConnecting, setConnecting, setPendingConnectionCreate]);

    const getGeometricConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, handleType: "source" | "target"): ConnectionDropTarget => {
            const container = containerRef.current;
            if (!container || !isCanvasConnectionSurface(container.ownerDocument.elementsFromPoint(clientX, clientY), container)) return { nodeId: null, isNearNode: true };
            const rect = container.getBoundingClientRect();
            return findCanvasConnectionDropTarget({
                nodes: nodesRef.current,
                viewport: viewportRef.current,
                pointer: { x: clientX - rect.left, y: clientY - rect.top },
                viewportSize: rect,
                handleType,
                hasSourceHandle: (type) => getNodeDefinition(type)?.hasSourceHandle ?? true,
            });
        }, [containerRef, nodesRef, viewportRef],
    );

    const getConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, current: ConnectionHandle): ConnectionDropTarget => {
            const hit = getGeometricConnectionDropTarget(clientX, clientY, current.handleType === "source" ? "target" : "source");
            if (hit.nodeId && duplicateTargetIdsRef.current.has(hit.nodeId)) return { nodeId: null, isNearNode: true, duplicate: true };
            if (hit.nodeId && !normalizeConnection(current.nodeId, hit.nodeId, nodesRef.current, current.handleType)) return { nodeId: null, isNearNode: true };
            return hit;
        }, [getGeometricConnectionDropTarget, nodesRef],
    );

    const getBatchConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, current: BatchConnectionDrag): ConnectionDropTarget => {
            const hit = getGeometricConnectionDropTarget(clientX, clientY, "target");
            if (hit.nodeId && current.sourceIds.includes(hit.nodeId)) return { nodeId: null, isNearNode: true };
            if (hit.nodeId && duplicateTargetIdsRef.current.has(hit.nodeId)) return { nodeId: null, isNearNode: true, duplicate: true };
            return hit;
        },
        [getGeometricConnectionDropTarget],
    );

    const startConnectionDrag = useCallback(
        (clientX: number, clientY: number, nodeId: string, handleType: "source" | "target") => {
            promptCommitRef.current?.();
            setDialogNodeId(null);
            selectedNodeIdsRef.current = new Set();
            setSelectedNodeIds(new Set());
            setHoveredNodeId(null);
            setMouseWorld(screenToCanvas(clientX, clientY));
            setBatchConnecting(null);
            setConnecting({ nodeId, handleType });
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setSelectedConnectionId(null);
        },
        [connectionTargetNodeIdRef, promptCommitRef, screenToCanvas, selectedNodeIdsRef, setBatchConnecting, setConnecting, setConnectionTargetNodeId, setDialogNodeId, setHoveredNodeId, setMouseWorld, setSelectedConnectionId, setSelectedNodeIds],
    );

    const handleConnectStart = useCallback(
        (event: ReactMouseEvent, nodeId: string, handleType: "source" | "target") => {
            event.stopPropagation();
            startConnectionDrag(event.clientX, event.clientY, nodeId, handleType);
            connectionPointerRef.current = "pointerId" in event
                ? { id: (event as ReactPointerEvent).pointerId, type: (event as ReactPointerEvent).pointerType }
                : { type: "mouse" };
        },
        [startConnectionDrag],
    );

    const handleBatchConnectStart = useCallback((event: ReactPointerEvent<HTMLButtonElement>, sourceIds: string[], anchor: Position) => {
        event.stopPropagation();
        promptCommitRef.current?.();
        setDialogNodeId(null);
        selectedNodeIdsRef.current = new Set();
        setSelectedNodeIds(new Set());
        setHoveredNodeId(null);
        setConnecting(null);
        setBatchConnecting({ sourceIds: [...sourceIds], anchor });
        connectionPointerRef.current = { id: event.pointerId, type: event.pointerType };
        setMouseWorld(screenToCanvas(event.clientX, event.clientY));
        setSelectedConnectionId(null);
    }, [promptCommitRef, screenToCanvas, selectedNodeIdsRef, setBatchConnecting, setConnecting, setDialogNodeId, setHoveredNodeId, setMouseWorld, setSelectedConnectionId, setSelectedNodeIds]);

    return {
        connectionPointerRef,
        ownsConnectionPointer,
        setConnecting,
        setBatchConnecting,
        cancelConnectionDrag,
        isBatchSourceEligible,
        getVideoEditDurationLimit,
        validateVideoEditConnectionSources,
        planMaterialAwareConnection,
        duplicateTargetIds,
        selectConnectionDestination,
        connectNodes,
        connectBatchNodes,
        generationPreferenceMetadata,
        createDefaultNode,
        createConnectedNode,
        cancelPendingConnectionCreate,
        getConnectionDropTarget,
        getBatchConnectionDropTarget,
        startConnectionDrag,
        handleConnectStart,
        handleBatchConnectStart,
    };
}
