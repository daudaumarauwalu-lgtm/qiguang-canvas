import { useCallback, useEffect } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { nanoid } from "nanoid";

import type { PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import { canvasNodePromptEditPatch, canvasNodePromptProjection } from "@/components/canvas/canvas-node-prompt-projection";
import { resetDisconnectedAudioSources } from "@/lib/canvas/canvas-audio-source-selection";
import { abortGenerationRequests } from "@/lib/canvas/canvas-generation-helpers";
import { planCanvasGroupArrangement, planCanvasSelectionArrangement, type CanvasNodeArrangement, type CanvasNodeArrangementPlan } from "@/lib/canvas/canvas-node-arrangement";
import { cloneCanvasNodeForUser, createCanvasNodeCopyWithConnections } from "@/lib/canvas/canvas-node-copy";
import { applyNodeConfigPatch, createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { applyGroupSelection, applyUngroupSelection, collectDeletedNodeIds, collectGroupMemberNodes, getGroupWrapRect } from "@/lib/canvas/canvas-node-geometry";
import { projectCanvasPromptDocument, removeCanvasPromptReferences } from "@/lib/canvas/canvas-prompt-document";
import { buildNodeMentionReferences, getGroupResourceNodes, isCanvasReferenceNode, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { getNodeDefinition, isBuiltinNodeType as isBuiltinType } from "@/lib/canvas/node-registry";
import { primeCanvasUploadNodes } from "@/services/canvas-upload-status";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import {
    CanvasNodeType,
    type CanvasConnection,
    type CanvasGroupColor,
    type CanvasNodeData,
    type CanvasNodeTypeId,
    type ConnectionHandle,
    type ContextMenuState,
    type Position,
    type SelectionBox,
} from "@/types/canvas";
import type { useCanvasFeedback } from "./use-canvas-feedback";
import type {
    AntdMessageApi,
    BatchConnectionDrag,
    CanvasDocumentHandle,
    CanvasEditorAccessHandle,
    CanvasGenerationRequest,
} from "./canvas-project-types";

type UseCanvasNodeOperationsParams = {
    projectId: string;
    mediaScope: string;
    nodes: CanvasNodeData[];
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    setNodes: CanvasDocumentHandle["setNodes"];
    setConnections: CanvasDocumentHandle["setConnections"];
    documentEditor: CanvasDocumentHandle["editor"];
    editorAccess: CanvasEditorAccessHandle;
    loadedProjectIdRef: MutableRefObject<string | null>;
    previousNodeIdsRef: MutableRefObject<Set<string>>;
    locallyDeletedNodeIdsRef: MutableRefObject<Set<string>>;
    videoPollIdsRef: MutableRefObject<Set<string>>;
    selectedNodeIdsRef: MutableRefObject<Set<string>>;
    connectingParamsRef: MutableRefObject<ConnectionHandle | null>;
    batchConnectingRef: MutableRefObject<BatchConnectionDrag | null>;
    generationRequestsRef: MutableRefObject<Map<string, CanvasGenerationRequest>>;
    groupColorSessionKeyRef: MutableRefObject<object>;
    nodeArrangementGap: number;
    mobileSidePanelOpen: boolean;
    referencePickerNodeId: string | null;
    referenceConnectedNodeIds: Set<string>;
    getCanvasCenter: () => Position;
    createDefaultNode: (type: CanvasNodeTypeId, position: Position) => CanvasNodeData;
    setConnecting: (next: ConnectionHandle | null) => void;
    setBatchConnecting: (next: BatchConnectionDrag | null) => void;
    cancelPendingConnectionCreate: () => void;
    validateVideoEditConnectionSources: (targetNodeId: string, sourceNodeIds: string[], sourceNodes?: CanvasNodeData[]) => { acceptedSourceNodeIds: string[]; messages: string[] };
    planMaterialAwareConnection: (args: { targetNodeId: string; candidateConnections: CanvasConnection[]; sourceNodes?: CanvasNodeData[]; existingConnections?: CanvasConnection[] }) => { ok: true; patch: Partial<NonNullable<CanvasNodeData["metadata"]>> | undefined } | { ok: false; message: string };
    playFeedback: ReturnType<typeof useCanvasFeedback>;
    message: AntdMessageApi;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setHoveredNodeId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setOverviewNodeId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    setSelectionBox: Dispatch<SetStateAction<SelectionBox | null>>;
    setPendingConnectionCreate: Dispatch<SetStateAction<PendingConnectionCreate | null>>;
    setConnectionTargetNodeId: Dispatch<SetStateAction<string | null>>;
    setSplitTargetNode: Dispatch<SetStateAction<CanvasNodeData | null>>;
    setUpscaleNodeId: Dispatch<SetStateAction<string | null>>;
    setSuperResolveNodeId: Dispatch<SetStateAction<string | null>>;
    setInfoNodeId: Dispatch<SetStateAction<string | null>>;
    setCropTargetNode: Dispatch<SetStateAction<CanvasNodeData | null>>;
    setAngleTargetNode: Dispatch<SetStateAction<CanvasNodeData | null>>;
    setPreviewNodeId: Dispatch<SetStateAction<string | null>>;
    setRunningNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setReferencePickerNodeId: Dispatch<SetStateAction<string | null>>;
    setExpandedBatchNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setClearConfirmOpen: Dispatch<SetStateAction<boolean>>;
};

export function useCanvasNodeOperations({
    projectId,
    mediaScope,
    nodes,
    nodesRef,
    connectionsRef,
    setNodes,
    setConnections,
    documentEditor,
    editorAccess,
    loadedProjectIdRef,
    previousNodeIdsRef,
    locallyDeletedNodeIdsRef,
    videoPollIdsRef,
    selectedNodeIdsRef,
    connectingParamsRef,
    batchConnectingRef,
    generationRequestsRef,
    groupColorSessionKeyRef,
    nodeArrangementGap,
    mobileSidePanelOpen,
    referencePickerNodeId,
    referenceConnectedNodeIds,
    getCanvasCenter,
    createDefaultNode,
    setConnecting,
    setBatchConnecting,
    cancelPendingConnectionCreate,
    validateVideoEditConnectionSources,
    planMaterialAwareConnection,
    playFeedback,
    message,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setHoveredNodeId,
    setDialogNodeId,
    setOverviewNodeId,
    setContextMenu,
    setSelectionBox,
    setPendingConnectionCreate,
    setConnectionTargetNodeId,
    setSplitTargetNode,
    setUpscaleNodeId,
    setSuperResolveNodeId,
    setInfoNodeId,
    setCropTargetNode,
    setAngleTargetNode,
    setPreviewNodeId,
    setRunningNodeIds,
    setReferencePickerNodeId,
    setExpandedBatchNodeIds,
    setClearConfirmOpen,
}: UseCanvasNodeOperationsParams) {
    const createNode = useCallback(
        (type: CanvasNodeTypeId, position?: Position) => {
            const targetPosition = position || getCanvasCenter();
            const newNode = createDefaultNode(type, targetPosition);

            setNodes((prev) => [...prev, newNode]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            const definition = getNodeDefinition(type);
            const wantsPanel = definition?.hidePanel
                ? false
                : definition?.Panel
                  ? Boolean(definition.autoOpenPanel)
                  : definition?.useBuiltinPanel
                    ? true
                    : isBuiltinType(type) && type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio && type !== CanvasNodeType.Group;
            if (wantsPanel) setDialogNodeId(newNode.id);
        },
        [createDefaultNode, getCanvasCenter, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds],
    );

    const deleteNodes = useCallback(
        (ids: Set<string>) => {
            if (!ids.size) return;
            const current = documentEditor.read();
            const allIds = collectDeletedNodeIds(ids, current.nodes);
            const nextConnections = current.connections.filter(conn => !allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId));
            allIds.forEach((id) => locallyDeletedNodeIdsRef.current.add(id));
            documentEditor.command(() => {
                setNodes(resetDisconnectedAudioSources(current.nodes.filter(node => !allIds.has(node.id)), current.connections, nextConnections));
                setConnections(nextConnections);
            }, "user");
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
        },
        [documentEditor, locallyDeletedNodeIdsRef, setConnections, setNodes, setSelectedConnectionId, setSelectedNodeIds],
    );

    // Every writer (keyboard, Agent, plugin and undo) shares removed-node cleanup.
    useEffect(() => {
        const nextIds = new Set(nodes.map((node) => node.id));
        const allIds = new Set([...previousNodeIdsRef.current].filter((id) => !nextIds.has(id)));
        nextIds.forEach((id) => locallyDeletedNodeIdsRef.current.delete(id));
        if (loadedProjectIdRef.current === projectId) allIds.forEach((id) => locallyDeletedNodeIdsRef.current.add(id));
        previousNodeIdsRef.current = nextIds;
        if (!allIds.size) return;
        for (const id of allIds) videoPollIdsRef.current.delete(id);
        setPendingConnectionCreate((current) => current && (current.kind === "single" ? allIds.has(current.connection.nodeId) : current.sourceIds.some((id) => allIds.has(id))) ? null : current);
        if (connectingParamsRef.current && allIds.has(connectingParamsRef.current.nodeId)) setConnecting(null);
        if (batchConnectingRef.current?.sourceIds.some((id) => allIds.has(id))) setBatchConnecting(null);
        setConnectionTargetNodeId((current) => current && allIds.has(current) ? null : current);
        setSplitTargetNode((current) => current && allIds.has(current.id) ? null : current);
        setUpscaleNodeId((current) => current && allIds.has(current) ? null : current);
        setSuperResolveNodeId((current) => current && allIds.has(current) ? null : current);
        setHoveredNodeId((current) => (current && allIds.has(current) ? null : current));
        setDialogNodeId((current) => (current && allIds.has(current) ? null : current));
        setInfoNodeId((current) => (current && allIds.has(current) ? null : current));
        setCropTargetNode((current) => (current && allIds.has(current.id) ? null : current));
        setAngleTargetNode((current) => (current && allIds.has(current.id) ? null : current));
        setPreviewNodeId((current) => (current && allIds.has(current) ? null : current));
        const { activeNodeIds } = abortGenerationRequests(
            generationRequestsRef.current,
            (request) => allIds.has(request.targetNodeId) || allIds.has(request.originNodeId) || allIds.has(request.runningNodeId),
        );
        setRunningNodeIds(activeNodeIds);
        setReferencePickerNodeId((current) => (current && allIds.has(current) ? null : current));
        setExpandedBatchNodeIds((current) => new Set([...current].filter((nodeId) => !allIds.has(nodeId))));
        setContextMenu((current) => (current?.type === "node" && allIds.has(current.nodeId) ? null : current));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nodes]);

    const groupSelection = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        const members = collectGroupMemberNodes(selectedIds, nodesRef.current);
        if (members.length < 2) return;
        const rect = getGroupWrapRect(members);
        const created = createCanvasNode(CanvasNodeType.Group, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
        const result = applyGroupSelection(selectedIds, nodesRef.current, connectionsRef.current, { ...created, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height });
        if (!result) return;
        documentEditor.command(() => {
            setNodes(result.nodes);
            setConnections(result.connections);
        });
        setSelectedNodeIds(new Set(result.selectedIds));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
        setContextMenu(null);
    }, [connectionsRef, documentEditor, nodesRef, selectedNodeIdsRef, setConnections, setContextMenu, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const ungroupSelection = useCallback((ids?: Set<string>) => {
        const result = applyUngroupSelection(ids || selectedNodeIdsRef.current, nodesRef.current, connectionsRef.current);
        if (!result) return;
        documentEditor.command(() => {
            setNodes(result.nodes);
            setConnections(result.connections);
        });
        setSelectedNodeIds(new Set(result.selectedIds));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
        setContextMenu(null);
    }, [connectionsRef, documentEditor, nodesRef, selectedNodeIdsRef, setConnections, setContextMenu, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const previewGroupColor = useCallback((node: CanvasNodeData, groupColor: CanvasGroupColor) => {
        setNodes((current) => current.map((item) => item.id === node.id && item.type === CanvasNodeType.Group ? { ...item, metadata: { ...item.metadata, groupColor } } : item));
    }, [setNodes]);
    const startGroupColorSession = useCallback(() => documentEditor.begin(groupColorSessionKeyRef.current), [documentEditor, groupColorSessionKeyRef]);
    const endGroupColorSession = useCallback(() => documentEditor.end(groupColorSessionKeyRef.current), [documentEditor, groupColorSessionKeyRef]);

    const applyArrangementPlan = useCallback((plan: CanvasNodeArrangementPlan) => {
        if (!plan.patches.length) return;
        const positions = new Map(plan.patches.map((patch) => [patch.id, patch.position]));
        documentEditor.command(() => {
            setNodes((current) => {
                const moved = current.map((node) => {
                    const position = positions.get(node.id);
                    return position ? { ...node, position } : node;
                });
                return plan.groupIdsToRewrap.reduce((next, groupId) => {
                    const members = next.filter((node) => node.metadata?.groupId === groupId);
                    if (!members.length) return next;
                    const rect = getGroupWrapRect(members);
                    return next.map((node) => node.id === groupId ? { ...node, position: { x: rect.x, y: rect.y }, width: rect.width, height: rect.height } : node);
                }, moved);
            });
        });
    }, [documentEditor, setNodes]);

    const arrangeSelection = useCallback((arrangement: CanvasNodeArrangement) => {
        applyArrangementPlan(planCanvasSelectionArrangement(nodesRef.current, selectedNodeIdsRef.current, arrangement, nodeArrangementGap));
    }, [applyArrangementPlan, nodeArrangementGap, nodesRef, selectedNodeIdsRef]);

    const arrangeGroup = useCallback((group: CanvasNodeData, arrangement: CanvasNodeArrangement) => {
        applyArrangementPlan(planCanvasGroupArrangement(nodesRef.current, group.id, arrangement, nodeArrangementGap));
    }, [applyArrangementPlan, nodeArrangementGap, nodesRef]);

    const deleteConnection = useCallback((connectionId: string) => {
        const current = documentEditor.read();
        const nextConnections = current.connections.filter(conn => conn.id !== connectionId);
        documentEditor.command(() => {
            setNodes(resetDisconnectedAudioSources(current.nodes, current.connections, nextConnections));
            setConnections(nextConnections);
        }, "user");
        setSelectedConnectionId((currentId) => (currentId === connectionId ? null : currentId));
        setContextMenu((currentMenu) => (currentMenu?.type === "connection" && currentMenu.connectionId === connectionId ? null : currentMenu));
    }, [documentEditor, setConnections, setContextMenu, setNodes, setSelectedConnectionId]);

    const disconnectNodeReference = useCallback((fromNodeId: string, toNodeId: string) => {
        const current = documentEditor.read();
        const nextConnections = current.connections.filter((connection) => connection.fromNodeId !== fromNodeId || connection.toNodeId !== toNodeId);
        if (nextConnections.length === current.connections.length) return;
        const resourceNodeIds = (sourceNodeId: string) => {
            const source = current.nodes.find((node) => node.id === sourceNodeId);
            return source?.type === CanvasNodeType.Group ? getGroupResourceNodes(source.id, current.nodes).map((node) => node.id) : [sourceNodeId];
        };
        const stillConnected = new Set(nextConnections.filter((connection) => connection.toNodeId === toNodeId).flatMap((connection) => resourceNodeIds(connection.fromNodeId)));
        const removedReferenceNodeIds = new Set(resourceNodeIds(fromNodeId).filter((nodeId) => !stillConnected.has(nodeId)));

        documentEditor.command(() => {
            setConnections(nextConnections);
            setNodes(resetDisconnectedAudioSources(current.nodes, current.connections, nextConnections));
            if (!removedReferenceNodeIds.size) return;
            setNodes((currentNodes) => currentNodes.map((node) => {
                if (node.id !== toNodeId) return node;
                const projection = canvasNodePromptProjection(node);
                if (!projection.document) return node;
                const promptDocument = removeCanvasPromptReferences(projection.document, removedReferenceNodeIds);
                if (promptDocument === projection.document) return node;
                return applyNodeConfigPatch(node, canvasNodePromptEditPatch(node, {
                    value: projectCanvasPromptDocument(promptDocument),
                    document: promptDocument,
                }));
            }));
        }, "user");
    }, [documentEditor, setConnections, setNodes]);

    const addNodeReference = useCallback((
        fromNodeId: string,
        toNodeId: string,
        preparePrompt: (reference: CanvasResourceReference, target: CanvasNodeData, references: CanvasResourceReference[]) => (() => void) | null,
    ) => {
        if (!editorAccess.canEditLocally() || fromNodeId === toNodeId) return false;
        const current = documentEditor.read();
        const source = current.nodes.find((node) => node.id === fromNodeId);
        const target = current.nodes.find((node) => node.id === toNodeId);
        if (!source || !target || !isCanvasReferenceNode(source, current.nodes)) return false;
        const currentReferences = buildNodeMentionReferences(target, current.nodes, current.connections);
        const alreadyConnected = currentReferences.some(item => item.nodeId === fromNodeId);
        const nextConnections = alreadyConnected ? current.connections : [...current.connections, { id: nanoid(), fromNodeId, toNodeId }];
        const references = alreadyConnected ? currentReferences : buildNodeMentionReferences(target, current.nodes, nextConnections);
        const reference = references.find((item) => item.nodeId === fromNodeId);
        if (!reference) return false;
        const materialPlan = alreadyConnected ? { ok: true as const, patch: undefined } : planMaterialAwareConnection({
            targetNodeId: toNodeId,
            candidateConnections: nextConnections,
            sourceNodes: current.nodes,
            existingConnections: current.connections,
        });
        if (!materialPlan.ok) {
            message.warning(materialPlan.message);
            return false;
        }
        const applyPrompt = preparePrompt(reference, target, references);
        if (!applyPrompt) return false;
        documentEditor.command(() => {
            if (materialPlan.patch) setNodes((previous) => previous.map((node) => node.id === toNodeId ? applyNodeConfigPatch(node, materialPlan.patch!) : node));
            if (!alreadyConnected) setConnections(nextConnections);
            applyPrompt();
        });
        return true;
    }, [documentEditor, editorAccess, message, planMaterialAwareConnection, setConnections, setNodes]);

    const startNodeReferenceSelection = useCallback((nodeId: string) => {
        setReferencePickerNodeId(nodeId);
        setSelectedNodeIds(new Set([nodeId]));
        setSelectedConnectionId(null);
        setDialogNodeId(null);
    }, [setDialogNodeId, setReferencePickerNodeId, setSelectedConnectionId, setSelectedNodeIds]);

    const exitNodeReferenceSelection = useCallback(() => {
        if (!referencePickerNodeId) return;
        setSelectedNodeIds(new Set([referencePickerNodeId]));
        setDialogNodeId(referencePickerNodeId);
        setReferencePickerNodeId(null);
    }, [referencePickerNodeId, setDialogNodeId, setReferencePickerNodeId, setSelectedNodeIds]);

    const selectNodeReference = useCallback(
        (fromNodeId: string) => {
            if (!referencePickerNodeId || referenceConnectedNodeIds.has(fromNodeId)) return;
            const source = nodesRef.current.find((node) => node.id === fromNodeId);
            if (!source || !isCanvasReferenceNode(source, nodesRef.current)) return;
            const validation = validateVideoEditConnectionSources(referencePickerNodeId, [fromNodeId]);
            if (!validation.acceptedSourceNodeIds.length) {
                message.warning(validation.messages[0]);
                return;
            }
            const nextConnection = { id: nanoid(), fromNodeId, toNodeId: referencePickerNodeId };
            const materialPlan = planMaterialAwareConnection({
                targetNodeId: referencePickerNodeId,
                candidateConnections: [...connectionsRef.current, nextConnection],
            });
            if (!materialPlan.ok) {
                playFeedback("connection-failure");
                message.warning(materialPlan.message);
                return;
            }
            documentEditor.command(() => {
                if (materialPlan.patch) setNodes((previous) => previous.map((node) => node.id === referencePickerNodeId ? applyNodeConfigPatch(node, materialPlan.patch!) : node));
                setConnections((previous) => [...previous, nextConnection]);
            });
            playFeedback("connection-success");
        },
        [connectionsRef, documentEditor, message, nodesRef, planMaterialAwareConnection, playFeedback, referenceConnectedNodeIds, referencePickerNodeId, setConnections, setNodes, validateVideoEditConnectionSources],
    );

    useEffect(() => {
        if (!referencePickerNodeId) return;
        const exit = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            if (mobileSidePanelOpen) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            exitNodeReferenceSelection();
        };
        window.addEventListener("keydown", exit, true);
        return () => window.removeEventListener("keydown", exit, true);
    }, [exitNodeReferenceSelection, mobileSidePanelOpen, referencePickerNodeId]);

    const deselectCanvas = useCallback(() => {
        setOverviewNodeId(null);
        cancelPendingConnectionCreate();
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setSelectionBox(null);
        setHoveredNodeId(null);
        setDialogNodeId(null);
    }, [cancelPendingConnectionCreate, setContextMenu, setDialogNodeId, setHoveredNodeId, setOverviewNodeId, setSelectedConnectionId, setSelectedNodeIds, setSelectionBox]);

    const clearCanvas = useCallback(() => {
        const { activeNodeIds } = abortGenerationRequests(generationRequestsRef.current, () => true);
        setRunningNodeIds(activeNodeIds);
        documentEditor.command(() => {
            setNodes([]);
            setConnections([]);
        });
        setInfoNodeId(null);
        setCropTargetNode(null);
        setAngleTargetNode(null);
        setPreviewNodeId(null);
        deselectCanvas();
        setClearConfirmOpen(false);
    }, [deselectCanvas, documentEditor, generationRequestsRef, setAngleTargetNode, setClearConfirmOpen, setConnections, setCropTargetNode, setInfoNodeId, setNodes, setPreviewNodeId, setRunningNodeIds]);

    const duplicateNode = useCallback((nodeId: string) => {
        const source = nodesRef.current.find((node) => node.id === nodeId);
        if (!source) return;

        const id = `${source.type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const copied = createCanvasNodeCopyWithConnections(source, connectionsRef.current, { id, position: { x: source.position.x + 36, y: source.position.y + 36 }, connectionId: () => nanoid() });
        const next = { ...copied.node, title: source.title + " 副本" };
        documentEditor.command(() => {
            setNodes((prev) => [...prev, next]);
            setConnections((prev) => [...prev, ...copied.connections]);
        });
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        if (next.type !== CanvasNodeType.Group) setDialogNodeId(id);
    }, [connectionsRef, documentEditor, nodesRef, setConnections, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    const copySelectedNodes = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        if (!selectedIds.size) return false;

        const copiedIds = new Set(selectedIds);
        for (const node of nodesRef.current) {
            if (node.metadata?.groupId && selectedIds.has(node.metadata.groupId)) {
                copiedIds.add(node.id);
            }
        }

        const copiedNodes = nodesRef.current
            .filter((node) => copiedIds.has(node.id))
            .map((node) => cloneCanvasNodeForUser(node, node.id, {
                preserveGroupId: Boolean(node.metadata?.groupId && copiedIds.has(node.metadata.groupId)),
            }));

        if (!copiedNodes.length) return false;

        const copiedConnections = connectionsRef.current
            .filter((connection) => copiedIds.has(connection.fromNodeId) && copiedIds.has(connection.toNodeId))
            .map((connection) => structuredClone(connection));

        useCanvasUiStore.getState().setCanvasClipboard({
            nodes: copiedNodes,
            connections: copiedConnections,
        });
        return true;
    }, [connectionsRef, nodesRef, selectedNodeIdsRef]);

    const pasteCopiedNodes = useCallback((position: Position) => {
        if (!editorAccess.canEditLocally()) return false;
        const clipboard = useCanvasUiStore.getState().canvasClipboard;
        if (!clipboard?.nodes.length) return false;

        const center = position;
        const bounds = clipboard.nodes.reduce(
            (acc, node) => ({
                left: Math.min(acc.left, node.position.x),
                top: Math.min(acc.top, node.position.y),
                right: Math.max(acc.right, node.position.x + node.width),
                bottom: Math.max(acc.bottom, node.position.y + node.height),
            }),
            { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
        );
        const dx = center.x - (bounds.left + bounds.right) / 2;
        const dy = center.y - (bounds.top + bounds.bottom) / 2;
        const idMap = new Map<string, string>();
        const timestamp = Date.now();
        clipboard.nodes.forEach((node, index) => {
            const id = `${node.type}-${timestamp}-${index}-${Math.random().toString(36).slice(2, 7)}`;
            idMap.set(node.id, id);
        });
        const nextNodes = clipboard.nodes.map((node) => {
            const id = idMap.get(node.id)!;
            const cloned = cloneCanvasNodeForUser(node, id, {
                preserveGroupId: Boolean(node.metadata?.groupId && idMap.has(node.metadata.groupId)),
                idMap,
            });
            return {
                ...cloned,
                id,
                title: node.title.endsWith(" Copy") ? node.title : `${node.title} Copy`,
                position: {
                    x: node.position.x + dx,
                    y: node.position.y + dy,
                },
            };
        });

        const pastedNodes = nextNodes.map((node) => {
            const rawSourceId = node.metadata?.imageSwapFaceSourceId;
            if (!rawSourceId) return node;
            const mappedSourceId = idMap.get(rawSourceId);
            return {
                ...node,
                metadata: {
                    ...node.metadata,
                    imageSwapFaceSourceId: mappedSourceId,
                },
            };
        });

        const nextConnections = clipboard.connections.flatMap((connection, index) => {
            const fromNodeId = idMap.get(connection.fromNodeId);
            const toNodeId = idMap.get(connection.toNodeId);
            if (!fromNodeId || !toNodeId) return [];
            return [
                {
                    ...connection,
                    id: `conn-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`,
                    fromNodeId,
                    toNodeId,
                },
            ];
        });

        documentEditor.command(() => {
            primeCanvasUploadNodes(mediaScope, pastedNodes);
            setNodes((prev) => [...prev, ...pastedNodes]);
            setConnections((prev) => [...prev, ...nextConnections]);
        });
        setSelectedNodeIds(new Set(pastedNodes.map((node) => node.id)));
        setSelectedConnectionId(null);
        setContextMenu(null);
        setDialogNodeId(pastedNodes[0]?.type === CanvasNodeType.Group ? null : pastedNodes[0]?.id || null);
        return true;
    }, [documentEditor, editorAccess, mediaScope, setConnections, setContextMenu, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds]);

    return {
        createNode,
        deleteNodes,
        groupSelection,
        ungroupSelection,
        previewGroupColor,
        startGroupColorSession,
        endGroupColorSession,
        applyArrangementPlan,
        arrangeSelection,
        arrangeGroup,
        deleteConnection,
        disconnectNodeReference,
        addNodeReference,
        startNodeReferenceSelection,
        exitNodeReferenceSelection,
        selectNodeReference,
        deselectCanvas,
        clearCanvas,
        duplicateNode,
        copySelectedNodes,
        pasteCopiedNodes,
    };
}
