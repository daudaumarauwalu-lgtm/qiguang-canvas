import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { Dispatch, MouseEvent as ReactMouseEvent, MutableRefObject, PointerEvent as ReactPointerEvent, RefObject, SetStateAction } from "react";
import { nanoid } from "nanoid";

import type { PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import { findNearestCanvasConnection, isCanvasConnectionSurface } from "@/lib/canvas/canvas-connection-hit-layer";
import { cloneCanvasNodeForUser } from "@/lib/canvas/canvas-node-copy";
import { findContainingGroupId, findGroupDropTarget, snapNodesIntoGroup } from "@/lib/canvas/canvas-node-geometry";
import { createCanvasNodePointerGesture, reduceCanvasNodePointerGesture } from "@/lib/canvas/canvas-node-pointer-intent";
import { canvasNodeSnapTargets, snapCanvasNodeMove, type CanvasSnapGuide } from "@/lib/canvas/canvas-node-snap";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import {
    CanvasNodeType,
    type CanvasConnection,
    type CanvasNodeData,
    type ConnectionHandle,
    type ContextMenuState,
    type Position,
    type SelectionBox,
    type ViewportTransform,
} from "@/types/canvas";
import { connectionAutoPanDelta, resolveConnectionAutoPanVelocity } from "../canvas-connection-auto-pan";
import type { createCanvasDragFrame } from "../canvas-drag-frame";
import type { useCanvasFeedback } from "./use-canvas-feedback";
import {
    sameSnapGuides,
    type BatchConnectionDrag,
    type CanvasDocumentHandle,
    type CanvasNodeDragState,
    type CanvasSelectionModifiers,
    type ConnectionDropTarget,
} from "./canvas-project-types";

type UseCanvasDragAndSelectionParams = {
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    setNodes: CanvasDocumentHandle["setNodes"];
    documentEditor: CanvasDocumentHandle["editor"];
    containerRef: RefObject<HTMLDivElement | null>;
    viewportRef: MutableRefObject<ViewportTransform>;
    setViewport: (next: ViewportTransform, reason: "gesture" | "connection_pan") => void;
    nodeById: Map<string, CanvasNodeData>;
    visibleConnections: CanvasConnection[];
    outline: boolean;
    nodeSnapEnabled: boolean;
    dragFrame: ReturnType<typeof createCanvasDragFrame>;
    dragRef: MutableRefObject<CanvasNodeDragState>;
    nodeDraggingRef: MutableRefObject<boolean>;
    edgePanPreviewNodes: MutableRefObject<CanvasNodeData[] | null>;
    selectedNodeIdsRef: MutableRefObject<Set<string>>;
    selectionBoxRef: MutableRefObject<SelectionBox | null>;
    connectingParamsRef: MutableRefObject<ConnectionHandle | null>;
    batchConnectingRef: MutableRefObject<BatchConnectionDrag | null>;
    connectionTargetNodeIdRef: MutableRefObject<string | null>;
    pendingConnectionCreateRef: MutableRefObject<PendingConnectionCreate | null>;
    connectionPointerRef: MutableRefObject<{ id?: number; type: string } | null>;
    ownsConnectionPointer: (event: PointerEvent) => boolean;
    screenToCanvas: (clientX: number, clientY: number) => Position;
    cancelPendingConnectionCreate: () => void;
    cancelConnectionDrag: () => void;
    getConnectionDropTarget: (clientX: number, clientY: number, current: ConnectionHandle) => ConnectionDropTarget;
    getBatchConnectionDropTarget: (clientX: number, clientY: number, current: BatchConnectionDrag) => ConnectionDropTarget;
    connectNodes: (current: ConnectionHandle, targetNodeId: string) => void;
    connectBatchNodes: (current: BatchConnectionDrag, targetNodeId: string) => void;
    setConnecting: (next: ConnectionHandle | null) => void;
    setBatchConnecting: (next: BatchConnectionDrag | null) => void;
    playFeedback: ReturnType<typeof useCanvasFeedback>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setHoveredNodeId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setOverviewNodeId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    setNodeCreatePosition: Dispatch<SetStateAction<Position | null>>;
    setSelectionBox: Dispatch<SetStateAction<SelectionBox | null>>;
    setSnapGuides: Dispatch<SetStateAction<CanvasSnapGuide[]>>;
    setIsNodeDragging: Dispatch<SetStateAction<boolean>>;
    setDropTargetGroupId: Dispatch<SetStateAction<string | null>>;
    setConnectionTargetNodeId: Dispatch<SetStateAction<string | null>>;
    setMouseWorld: Dispatch<SetStateAction<Position>>;
    setPendingConnectionCreate: Dispatch<SetStateAction<PendingConnectionCreate | null>>;
};

export function useCanvasDragAndSelection({
    nodesRef,
    setNodes,
    documentEditor,
    containerRef,
    viewportRef,
    setViewport,
    nodeById,
    visibleConnections,
    outline,
    nodeSnapEnabled,
    dragFrame,
    dragRef,
    nodeDraggingRef,
    edgePanPreviewNodes,
    selectedNodeIdsRef,
    selectionBoxRef,
    connectingParamsRef,
    batchConnectingRef,
    connectionTargetNodeIdRef,
    pendingConnectionCreateRef,
    connectionPointerRef,
    ownsConnectionPointer,
    screenToCanvas,
    cancelPendingConnectionCreate,
    cancelConnectionDrag,
    getConnectionDropTarget,
    getBatchConnectionDropTarget,
    connectNodes,
    connectBatchNodes,
    setConnecting,
    setBatchConnecting,
    playFeedback,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setHoveredNodeId,
    setDialogNodeId,
    setOverviewNodeId,
    setContextMenu,
    setNodeCreatePosition,
    setSelectionBox,
    setSnapGuides,
    setIsNodeDragging,
    setDropTargetGroupId,
    setConnectionTargetNodeId,
    setMouseWorld,
    setPendingConnectionCreate,
}: UseCanvasDragAndSelectionParams) {
    const startCanvasSelection = useCallback(
        (clientX: number, clientY: number, additive = false) => {
            setContextMenu(null);
            setNodeCreatePosition(null);
            setHoveredNodeId(null);
            setDialogNodeId(null);
            if (pendingConnectionCreateRef.current) cancelPendingConnectionCreate();
            const world = screenToCanvas(clientX, clientY);
            const nextSelectionBox = {
                startWorldX: world.x,
                startWorldY: world.y,
                currentWorldX: world.x,
                currentWorldY: world.y,
                additive,
                initialSelectedNodeIds: additive ? Array.from(selectedNodeIdsRef.current) : [],
            };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            if (!additive) {
                selectedNodeIdsRef.current = new Set();
                setSelectedNodeIds(new Set());
            }

            setSelectedConnectionId(null);
        },
        [cancelPendingConnectionCreate, pendingConnectionCreateRef, screenToCanvas, selectedNodeIdsRef, selectionBoxRef, setContextMenu, setDialogNodeId, setHoveredNodeId, setNodeCreatePosition, setSelectedConnectionId, setSelectedNodeIds, setSelectionBox],
    );

    const handleCanvasMouseDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            if (event.button !== 0) return;
            startCanvasSelection(event.clientX, event.clientY, event.shiftKey);
        },
        [startCanvasSelection],
    );

    const selectNodeByEvent = useCallback((event: CanvasSelectionModifiers, nodeId: string) => {
        const nextSelected = new Set(selectedNodeIdsRef.current);
        if (event.shiftKey || event.metaKey || event.ctrlKey) {
            if (nextSelected.has(nodeId)) nextSelected.delete(nodeId);
            else nextSelected.add(nodeId);
        } else if (!nextSelected.has(nodeId)) {
            nextSelected.clear();
            nextSelected.add(nodeId);
        }
        selectedNodeIdsRef.current = nextSelected;
        setSelectedNodeIds(nextSelected);
        const soloId = nextSelected.size === 1 && nextSelected.has(nodeId) ? nodeId : null;
        return { nextSelected, soloId };
    }, [selectedNodeIdsRef, setSelectedNodeIds]);

    const activateInteractiveNode = useCallback((nodeId: string) => {
        const node = nodesRef.current.find((item) => item.id === nodeId);
        if (!node || node.type === CanvasNodeType.Group) return;
        setOverviewNodeId(nodeId);
        setContextMenu(null);
        setHoveredNodeId(null);
        setSelectedConnectionId(null);
        if (selectedNodeIdsRef.current.size !== 1 || !selectedNodeIdsRef.current.has(nodeId)) {
            selectNodeByEvent({ shiftKey: false, metaKey: false, ctrlKey: false }, nodeId);
        }
        if (getNodeDefinition(node.type)?.hidePanel) setDialogNodeId(null);
        else setDialogNodeId(nodeId);
    }, [nodesRef, selectNodeByEvent, selectedNodeIdsRef, setContextMenu, setDialogNodeId, setHoveredNodeId, setOverviewNodeId, setSelectedConnectionId]);

    const pendingSelectionRef = useRef<Set<string> | null>(null);
    const pendingActivationRef = useRef<{ nodeId: string; modifiersHeld: boolean; historyTrigger: boolean } | null>(null);
    const connectionGeometryRef = useRef({ nodeById, visibleConnections });
    useLayoutEffect(() => {
        connectionGeometryRef.current = { nodeById, visibleConnections };
    }, [nodeById, visibleConnections]);

    const resolveConnectionOnGroupSurface = useCallback((nodeId: string, clientX: number, clientY: number) => {
        const { nodeById: currentNodeById, visibleConnections: currentVisibleConnections } = connectionGeometryRef.current;
        if (currentNodeById.get(nodeId)?.type !== CanvasNodeType.Group) return null;
        const container = containerRef.current;
        const rect = container?.getBoundingClientRect();
        if (!container || !rect || !isCanvasConnectionSurface(container.ownerDocument.elementsFromPoint(clientX, clientY), container)) return null;
        return findNearestCanvasConnection(currentVisibleConnections, currentNodeById, viewportRef.current, { x: clientX - rect.left, y: clientY - rect.top }, 8);
    }, [containerRef, viewportRef]);

    const handleNodeSelectCapture = useCallback(
        (event: ReactMouseEvent, nodeId: string) => {
            if (event.button !== 0) return;
            const connectionId = resolveConnectionOnGroupSurface(nodeId, event.clientX, event.clientY);
            if (connectionId) {
                event.preventDefault();
                event.stopPropagation();
                containerRef.current?.focus({ preventScroll: true });
                pendingSelectionRef.current = null;
                pendingActivationRef.current = null;
                selectedNodeIdsRef.current = new Set();
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(connectionId);
                setDialogNodeId(null);
                setHoveredNodeId(null);
                setContextMenu(null);
                return;
            }
            const historyTrigger = event.target instanceof Element && event.target.closest("[data-node-history-trigger]");
            if (!historyTrigger) setOverviewNodeId(event.shiftKey || event.metaKey || event.ctrlKey ? null : nodeId);
            setContextMenu(null);
            setHoveredNodeId(null);
            setSelectedConnectionId(null);
            const { nextSelected, soloId } = selectNodeByEvent(event, nodeId);
            pendingSelectionRef.current = nextSelected;
            pendingActivationRef.current = {
                nodeId,
                modifiersHeld: Boolean(event.shiftKey || event.metaKey || event.ctrlKey || event.altKey),
                historyTrigger: Boolean(historyTrigger),
            };
            const node = soloId ? nodesRef.current.find((item) => item.id === soloId) : undefined;
            const canOpen = !outline && !historyTrigger && !event.shiftKey && !event.metaKey && !event.ctrlKey
                && node && node.type !== CanvasNodeType.Group && !getNodeDefinition(node.type)?.hidePanel;
            setDialogNodeId(canOpen ? node.id : null);
        },
        [containerRef, nodesRef, outline, resolveConnectionOnGroupSurface, selectNodeByEvent, selectedNodeIdsRef, setContextMenu, setDialogNodeId, setHoveredNodeId, setOverviewNodeId, setSelectedConnectionId, setSelectedNodeIds],
    );

    const startNodeDrag = useCallback((_nodeId: string, clientX: number, clientY: number, nextSelected: Set<string>, copyPending = false) => {
        const currentNodes = nodesRef.current;
        const dragIds = new Set(nextSelected);
        let expanded = true;
        while (expanded) {
            expanded = false;
            currentNodes.forEach((node) => {
                if (node.metadata?.groupId && dragIds.has(node.metadata.groupId) && !dragIds.has(node.id)) {
                    dragIds.add(node.id);
                    expanded = true;
                }
            });
        }
        const snapMoving = nodeSnapEnabled && nextSelected.size === 1
            ? currentNodes.find((node) => nextSelected.has(node.id) && node.type !== CanvasNodeType.Group)
            : undefined;
        dragRef.current = {
            gesture: createCanvasNodePointerGesture({ x: clientX, y: clientY }),
            copyPending,
            copySourceIds: null,
            copyRestoreSelectionIds: copyPending ? new Set(nextSelected) : null,
            startWorld: screenToCanvas(clientX, clientY),
            initialSelectedNodes: currentNodes.filter((node) => dragIds.has(node.id)).map((node) => ({ id: node.id, x: node.position.x, y: node.position.y })),
            initialById: new Map(currentNodes.filter(node => dragIds.has(node.id)).map(node => [node.id, node.position])),
            snapLock: {},
            snapTargets: snapMoving ? canvasNodeSnapTargets(snapMoving, currentNodes) : [],
        };
        setSnapGuides([]);
    }, [dragRef, nodeSnapEnabled, nodesRef, screenToCanvas, setSnapGuides]);

    const handleNodeMouseDown = useCallback((event: ReactMouseEvent, nodeId: string) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        const nextSelected = pendingSelectionRef.current ?? selectNodeByEvent(event, nodeId).nextSelected;
        pendingSelectionRef.current = null;
        startNodeDrag(nodeId, event.clientX, event.clientY, nextSelected, event.altKey);
    }, [selectNodeByEvent, startNodeDrag]);

    const applyDragSnap = useCallback((moved: CanvasNodeData[]) => {
        const draft = dragRef.current;
        const movingIds = new Set(draft.initialById.keys());
        const groupTarget = findGroupDropTarget(movingIds, moved);
        const moving = draft.initialSelectedNodes.length === 1 ? moved.find((node) => node.id === draft.initialSelectedNodes[0].id) : undefined;
        if (!nodeSnapEnabled || !moving || moving.type === CanvasNodeType.Group || draft.copySourceIds || groupTarget) {
            draft.snapLock = {};
            return { moved, groupTarget, guides: [] as CanvasSnapGuide[] };
        }
        const snap = snapCanvasNodeMove(
            { x: moving.position.x, y: moving.position.y, width: moving.width, height: moving.height },
            draft.snapTargets,
            viewportRef.current.k,
            draft.snapLock,
        );
        const snapped = snap.rect.x === moving.position.x && snap.rect.y === moving.position.y ? moved : moved.map((node) => node.id === moving.id ? { ...node, position: { x: snap.rect.x, y: snap.rect.y } } : node);
        if (snapped !== moved && findGroupDropTarget(movingIds, snapped)) {
            draft.snapLock = {};
            return { moved, groupTarget: null, guides: [] as CanvasSnapGuide[] };
        }
        draft.snapLock = snap.lock;
        return { moved: snapped, groupTarget: null, guides: snap.guides };
    }, [dragRef, nodeSnapEnabled, viewportRef]);

    const nodeDragDelta = useCallback((clientX: number, clientY: number) => {
        const point = screenToCanvas(clientX, clientY);
        const start = dragRef.current.startWorld;
        return { x: point.x - start.x, y: point.y - start.y };
    }, [dragRef, screenToCanvas]);

    const finishNodeDrag = useCallback((clientX?: number, clientY?: number, cancelled = false, allowActivation = true) => {
        if (dragRef.current.gesture.phase === "idle") return;
        dragFrame.cancel();

        const gestureEvent = cancelled || (!allowActivation && dragRef.current.gesture.phase === "pending") ? { type: "cancel" as const } : { type: "up" as const };
        const gestureResult = reduceCanvasNodePointerGesture(dragRef.current.gesture, gestureEvent);
        dragRef.current.gesture = gestureResult.state;
        const wasDrag = gestureResult.intent === "end-drag" || gestureResult.intent === "cancel-drag";
        const initialPositions = dragRef.current.initialSelectedNodes;
        const initialById = dragRef.current.initialById;

        if (cancelled && wasDrag) {
            const copySourceIds = dragRef.current.copySourceIds;
            const restored = copySourceIds ? nodesRef.current.filter(node => !initialById.has(node.id)) : nodesRef.current.map(node => {
                const initial = initialById.get(node.id);
                return initial ? { ...node, position: { x: initial.x, y: initial.y } } : node;
            });
            nodesRef.current = restored;
            setNodes(restored);
            if (copySourceIds) {
                const restoreIds = dragRef.current.copyRestoreSelectionIds || copySourceIds;
                const selection = new Set(restored.filter(node => restoreIds.has(node.id)).map(node => node.id));
                selectedNodeIdsRef.current = selection;
                setSelectedNodeIds(selection);
            }
        }

        const activation = pendingActivationRef.current;
        if (
            allowActivation
            && !cancelled
            && gestureResult.intent === "activate-node"
            && activation
            && !activation.modifiersHeld
            && selectedNodeIdsRef.current.size > 1
            && selectedNodeIdsRef.current.has(activation.nodeId)
        ) {
            const soloSelection = new Set([activation.nodeId]);
            selectedNodeIdsRef.current = soloSelection;
            setSelectedNodeIds(soloSelection);
            setSelectedConnectionId(null);
            setContextMenu(null);
            setHoveredNodeId(null);
            const node = nodesRef.current.find((item) => item.id === activation.nodeId);
            if (!activation.historyTrigger) setOverviewNodeId(activation.nodeId);
            const canOpen = !outline && !activation.historyTrigger && node && node.type !== CanvasNodeType.Group && !getNodeDefinition(node.type)?.hidePanel;
            setDialogNodeId(canOpen ? node.id : null);
        }

        if (wasDrag) {
            nodeDraggingRef.current = false;
            setIsNodeDragging(false);
            setDropTargetGroupId(null);
            setSnapGuides([]);
        }
        if (!cancelled && wasDrag && clientX != null && clientY != null) {
            const { x: dx, y: dy } = nodeDragDelta(clientX, clientY);
            const movedIds = new Set(initialPositions.map((item) => item.id));
            const raw = nodesRef.current.map((node) => {
                const initial = initialById.get(node.id);
                return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
            });
            const { moved: positioned, groupTarget: targetGroup } = applyDragSnap(raw);
            const positions = new Map(positioned.filter((node) => movedIds.has(node.id)).map((node) => [node.id, node.position]));
            setNodes((prev) => {
                const moved = prev.map((node) => {
                    const position = positions.get(node.id);
                    return position ? { ...node, position } : node;
                });
                if (targetGroup) return snapNodesIntoGroup(movedIds, moved, targetGroup);
                return moved.map((node) => {
                    if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group) return node;
                    const groupId = findContainingGroupId(node, moved);
                    if (node.metadata?.groupId === groupId) return node;
                    return { ...node, metadata: { ...node.metadata, groupId } };
                });
            });
        } else if (!cancelled && wasDrag) {
            setNodes((prev) => [...prev]);
        }

        edgePanPreviewNodes.current = null;
        if (wasDrag) documentEditor.end("drag", cancelled);
        dragRef.current.gesture = { phase: "idle" };
        dragRef.current.copyPending = false;
        dragRef.current.copySourceIds = null;
        dragRef.current.copyRestoreSelectionIds = null;
        dragRef.current.snapLock = {};
        dragRef.current.snapTargets = [];
        dragRef.current.initialSelectedNodes = [];
        dragRef.current.initialById.clear();
        pendingActivationRef.current = null;
    }, [applyDragSnap, documentEditor, dragFrame, dragRef, edgePanPreviewNodes, nodeDragDelta, nodeDraggingRef, nodesRef, outline, selectedNodeIdsRef, setContextMenu, setDialogNodeId, setDropTargetGroupId, setHoveredNodeId, setIsNodeDragging, setNodes, setOverviewNodeId, setSelectedConnectionId, setSelectedNodeIds, setSnapGuides]);

    const panAtDragEdge = useCallback((clientX: number, clientY: number, elapsed: number, reason: "gesture" | "connection_pan") => {
        const container = containerRef.current;
        if (!container) return false;
        const velocity = resolveConnectionAutoPanVelocity({ x: clientX, y: clientY }, container.getBoundingClientRect());
        if (!velocity.x && !velocity.y) return false;

        const hit = container.ownerDocument.elementFromPoint(clientX, clientY);
        if (!hit || hit.closest('[role="dialog"], [role="menu"], .ant-popover, .ant-modal-root, [data-canvas-upload-panel]')) return false;

        const delta = connectionAutoPanDelta(velocity, elapsed);
        if (delta.x || delta.y) {
            const current = viewportRef.current;
            const next = { ...current, x: current.x + delta.x, y: current.y + delta.y };
            viewportRef.current = next;
            setViewport(next, reason);
        }
        return true;
    }, [containerRef, setViewport, viewportRef]);

    const updateNodeDrag = useCallback(
        (clientX: number, clientY: number, mouseDrag = false) => {
            if (dragRef.current.gesture.phase === "idle") return false;
            const gestureResult = reduceCanvasNodePointerGesture(dragRef.current.gesture, { type: "move", point: { x: clientX, y: clientY } });
            dragRef.current.gesture = gestureResult.state;
            if (gestureResult.intent === "pending") return true;
            if (gestureResult.intent === "start-drag") {
                documentEditor.begin("drag");
                nodeDraggingRef.current = true;
                setIsNodeDragging(true);
            }
            if (mouseDrag && dragRef.current.copyPending) {
                dragRef.current.copyPending = false;
                const sourceIds = new Set(dragRef.current.initialSelectedNodes.map((item) => item.id));
                dragRef.current.copySourceIds = sourceIds;
                const sourceNodes = nodesRef.current.filter((node) => sourceIds.has(node.id));
                const idMap = new Map(sourceNodes.map((node) => [node.id, nanoid()]));
                const copies = sourceNodes.map((node) => {
                    const nextId = idMap.get(node.id)!;
                    const cloned = cloneCanvasNodeForUser(node, nextId, {
                        preserveGroupId: Boolean(node.metadata?.groupId && idMap.has(node.metadata.groupId)),
                        idMap,
                    });
                    const rawSwapSource = cloned.metadata?.imageSwapFaceSourceId;
                    if (!rawSwapSource) return cloned;
                    return {
                        ...cloned,
                        metadata: { ...cloned.metadata, imageSwapFaceSourceId: idMap.get(rawSwapSource) },
                    };
                });
                dragRef.current.initialSelectedNodes = copies.map((node) => ({ id: node.id, x: node.position.x, y: node.position.y }));
                dragRef.current.initialById = new Map(copies.map(node => [node.id, node.position]));
                nodesRef.current = [...nodesRef.current, ...copies];
                setNodes((prev) => [...prev, ...copies]);
                const restoreSourceIds = dragRef.current.copyRestoreSelectionIds || sourceIds;
                const mappedSelection = new Set([...restoreSourceIds].map((id) => idMap.get(id)).filter((id): id is string => Boolean(id)));
                const nextSelection = mappedSelection.size ? mappedSelection : new Set(copies.map((node) => node.id));
                selectedNodeIdsRef.current = nextSelection;
                setSelectedNodeIds(nextSelection);
                setDialogNodeId(null);
            }
            dragFrame.move(clientX, clientY, (x, y, elapsed) => {
                const { initialById, gesture } = dragRef.current;
                if (gesture.phase !== "dragging") return false;
                const panning = mouseDrag && panAtDragEdge(x, y, elapsed, "gesture");
                const delta = nodeDragDelta(x, y);
                const moved = documentEditor.read().nodes.map(node => {
                    const initial = initialById.get(node.id);
                    return initial ? { ...node, position: { x: initial.x + delta.x, y: initial.y + delta.y } } : node;
                });
                const snapped = applyDragSnap(moved);
                setDropTargetGroupId(snapped.groupTarget?.id || null);
                setSnapGuides((current) => sameSnapGuides(current, snapped.guides) ? current : snapped.guides);
                edgePanPreviewNodes.current = panning ? snapped.moved : null;
                setNodes(snapped.moved);
                return panning;
            });
            return true;
        },
        [applyDragSnap, documentEditor, dragFrame, dragRef, edgePanPreviewNodes, nodeDragDelta, nodeDraggingRef, nodesRef, panAtDragEdge, setDialogNodeId, setDropTargetGroupId, setIsNodeDragging, setNodes, setSelectedNodeIds, setSnapGuides],
    );

    const updateConnectionDrag = useCallback(
        (clientX: number, clientY: number) => {
            if (connectingParamsRef.current && !pendingConnectionCreateRef.current) {
                const dropTarget = getConnectionDropTarget(clientX, clientY, connectingParamsRef.current);
                connectionTargetNodeIdRef.current = dropTarget.nodeId;
                setConnectionTargetNodeId(dropTarget.nodeId);
                setMouseWorld(screenToCanvas(clientX, clientY));
            } else if (batchConnectingRef.current && !pendingConnectionCreateRef.current) {
                const dropTarget = getBatchConnectionDropTarget(clientX, clientY, batchConnectingRef.current);
                connectionTargetNodeIdRef.current = dropTarget.nodeId;
                setConnectionTargetNodeId(dropTarget.nodeId);
                setMouseWorld(screenToCanvas(clientX, clientY));
            }
        },
        [batchConnectingRef, connectingParamsRef, connectionTargetNodeIdRef, getBatchConnectionDropTarget, getConnectionDropTarget, pendingConnectionCreateRef, screenToCanvas, setConnectionTargetNodeId, setMouseWorld],
    );

    const scheduleConnectionDrag = useCallback((clientX: number, clientY: number, pointerType: string) => {
        if (pendingConnectionCreateRef.current || (!connectingParamsRef.current && !batchConnectingRef.current)) return;
        dragFrame.move(clientX, clientY, (x, y, elapsed) => {
            const hadTarget = Boolean(connectionTargetNodeIdRef.current);
            const panning = pointerType !== "touch" && !hadTarget && panAtDragEdge(x, y, elapsed, "connection_pan");
            updateConnectionDrag(x, y);
            return pointerType !== "touch" && !connectionTargetNodeIdRef.current && (panning || hadTarget);
        });
    }, [batchConnectingRef, connectingParamsRef, connectionTargetNodeIdRef, dragFrame, panAtDragEdge, pendingConnectionCreateRef, updateConnectionDrag]);

    const handleGlobalMouseMove = useCallback(
        (event: MouseEvent) => {
            if (dragRef.current.gesture.phase !== "idle" && (event.buttons & 1) === 0) {
                finishNodeDrag(undefined, undefined, false, false);
                return;
            }
            if (updateNodeDrag(event.clientX, event.clientY, true)) return;
            if (connectionPointerRef.current?.type !== "touch") {
                scheduleConnectionDrag(event.clientX, event.clientY, "mouse");
            }
        },
        [connectionPointerRef, dragRef, finishNodeDrag, scheduleConnectionDrag, updateNodeDrag],
    );

    const updateCanvasSelection = useCallback(
        (clientX: number, clientY: number) => {
            const currentSelection = selectionBoxRef.current;
            if (!currentSelection) return;
            const world = screenToCanvas(clientX, clientY);
            const rectX = Math.min(currentSelection.startWorldX, world.x);
            const rectY = Math.min(currentSelection.startWorldY, world.y);
            const rectW = Math.abs(world.x - currentSelection.startWorldX);
            const rectH = Math.abs(world.y - currentSelection.startWorldY);
            const nextSelected = new Set<string>(currentSelection.additive ? currentSelection.initialSelectedNodeIds : []);

            nodesRef.current.forEach((node) => {
                const intersects = rectX < node.position.x + node.width && rectX + rectW > node.position.x && rectY < node.position.y + node.height && rectY + rectH > node.position.y;
                if (intersects) nextSelected.add(node.id);
            });

            const nextSelectionBox = { ...currentSelection, currentWorldX: world.x, currentWorldY: world.y };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            selectedNodeIdsRef.current = nextSelected;
            setSelectedNodeIds(nextSelected);
        },
        [nodesRef, screenToCanvas, selectedNodeIdsRef, selectionBoxRef, setSelectedNodeIds, setSelectionBox],
    );

    const selectionMoveRafRef = useRef<number | null>(null);
    const pendingSelectionPointRef = useRef<{ x: number; y: number } | null>(null);

    const flushCanvasSelectionMove = useCallback(() => {
        selectionMoveRafRef.current = null;
        const pt = pendingSelectionPointRef.current;
        pendingSelectionPointRef.current = null;
        if (pt) updateCanvasSelection(pt.x, pt.y);
    }, [updateCanvasSelection]);

    const finishCanvasSelection = useCallback(() => {
        if (selectionMoveRafRef.current !== null) {
            cancelAnimationFrame(selectionMoveRafRef.current);
            selectionMoveRafRef.current = null;
        }
        if (pendingSelectionPointRef.current) {
            const pt = pendingSelectionPointRef.current;
            pendingSelectionPointRef.current = null;
            updateCanvasSelection(pt.x, pt.y);
        }
        selectionBoxRef.current = null;
        setSelectionBox(null);
    }, [selectionBoxRef, setSelectionBox, updateCanvasSelection]);

    const cancelCanvasSelection = useCallback(() => {
        if (selectionMoveRafRef.current !== null) {
            cancelAnimationFrame(selectionMoveRafRef.current);
            selectionMoveRafRef.current = null;
        }
        pendingSelectionPointRef.current = null;
        const current = selectionBoxRef.current;
        selectionBoxRef.current = null;
        setSelectionBox(null);
        if (current) {
            const restored = new Set(current.initialSelectedNodeIds);
            selectedNodeIdsRef.current = restored;
            setSelectedNodeIds(restored);
        }
    }, [selectedNodeIdsRef, selectionBoxRef, setSelectedNodeIds, setSelectionBox]);

    const handleGlobalPointerMove = useCallback(
        (event: PointerEvent) => {
            if (event.buttons === 0) {
                finishCanvasSelection();
            } else if (selectionBoxRef.current) {
                pendingSelectionPointRef.current = { x: event.clientX, y: event.clientY };
                if (selectionMoveRafRef.current === null) {
                    selectionMoveRafRef.current = requestAnimationFrame(flushCanvasSelectionMove);
                }
            }
            if (ownsConnectionPointer(event) && event.pointerType === "touch") {
                scheduleConnectionDrag(event.clientX, event.clientY, event.pointerType);
            }
        },
        [finishCanvasSelection, flushCanvasSelectionMove, ownsConnectionPointer, scheduleConnectionDrag, selectionBoxRef],
    );

    const finishConnectionDrag = useCallback(
        (clientX: number, clientY: number) => {
            dragFrame.cancel();
            if (pendingConnectionCreateRef.current) return;
            const currentConnection = connectingParamsRef.current;
            if (currentConnection) {
                const dropTarget = getConnectionDropTarget(clientX, clientY, currentConnection);
                if (dropTarget.nodeId) {
                    connectNodes(currentConnection, dropTarget.nodeId);
                    setConnecting(null);
                } else if (dropTarget.isNearNode) {
                    if (!dropTarget.duplicate) playFeedback("connection-failure");
                    setConnecting(null);
                } else {
                    setMouseWorld(screenToCanvas(clientX, clientY));
                    setPendingConnectionCreate({ kind: "single", connection: currentConnection, position: screenToCanvas(clientX, clientY) });
                }
                return;
            }
            const currentBatch = batchConnectingRef.current;
            if (currentBatch) {
                const dropTarget = getBatchConnectionDropTarget(clientX, clientY, currentBatch);
                if (dropTarget.nodeId) {
                    connectBatchNodes(currentBatch, dropTarget.nodeId);
                    setBatchConnecting(null);
                } else if (dropTarget.isNearNode) {
                    if (!dropTarget.duplicate) playFeedback("connection-failure");
                    setBatchConnecting(null);
                } else {
                    const position = screenToCanvas(clientX, clientY);
                    setMouseWorld(position);
                    setPendingConnectionCreate({ kind: "batch", sourceIds: currentBatch.sourceIds, position });
                    setBatchConnecting(null);
                }
            }
        },
        [batchConnectingRef, connectBatchNodes, connectNodes, connectingParamsRef, dragFrame, getBatchConnectionDropTarget, getConnectionDropTarget, pendingConnectionCreateRef, playFeedback, screenToCanvas, setBatchConnecting, setConnecting, setMouseWorld, setPendingConnectionCreate],
    );

    const handleGlobalMouseUp = useCallback(
        (event: MouseEvent) => {
            if (event.button !== 0) return;
            finishNodeDrag(event.clientX, event.clientY);
            finishCanvasSelection();
            if (connectionPointerRef.current?.type === "mouse" && connectionPointerRef.current.id === undefined) finishConnectionDrag(event.clientX, event.clientY);
        },
        [connectionPointerRef, finishCanvasSelection, finishConnectionDrag, finishNodeDrag],
    );

    useEffect(() => {
        const handlePointerUp = (event: PointerEvent) => {
            if (event.pointerType === "mouse" && event.button !== 0) return;
            if (ownsConnectionPointer(event)) dragFrame.cancel();
            finishCanvasSelection();
            finishNodeDrag(event.clientX, event.clientY);
            if (ownsConnectionPointer(event) && event.pointerType === "touch") finishConnectionDrag(event.clientX, event.clientY);
        };
        const finishInterruptedDrag = (cancelled: boolean) => {
            finishCanvasSelection();
            finishNodeDrag(undefined, undefined, cancelled);
            cancelConnectionDrag();
        };
        const handlePointerCancel = (event: PointerEvent) => {
            if (ownsConnectionPointer(event)) finishInterruptedDrag(true);
        };
        const handleWindowBlur = () => {
            finishCanvasSelection();
            finishNodeDrag(undefined, undefined, false, false);
            cancelConnectionDrag();
        };
        window.addEventListener("mousemove", handleGlobalMouseMove);
        window.addEventListener("mouseup", handleGlobalMouseUp);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", handlePointerCancel);
        window.addEventListener("blur", handleWindowBlur);
        window.addEventListener("pointermove", handleGlobalPointerMove);
        return () => {
            window.removeEventListener("mousemove", handleGlobalMouseMove);
            window.removeEventListener("mouseup", handleGlobalMouseUp);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", handlePointerCancel);
            window.removeEventListener("blur", handleWindowBlur);
            window.removeEventListener("pointermove", handleGlobalPointerMove);
        };
    }, [cancelConnectionDrag, dragFrame, finishCanvasSelection, finishConnectionDrag, finishNodeDrag, handleGlobalMouseMove, handleGlobalMouseUp, handleGlobalPointerMove, ownsConnectionPointer]);

    return {
        startCanvasSelection,
        handleCanvasMouseDown,
        selectNodeByEvent,
        activateInteractiveNode,
        resolveConnectionOnGroupSurface,
        handleNodeSelectCapture,
        startNodeDrag,
        handleNodeMouseDown,
        finishNodeDrag,
        updateNodeDrag,
        updateConnectionDrag,
        updateCanvasSelection,
        finishCanvasSelection,
        cancelCanvasSelection,
        finishConnectionDrag,
    };
}
