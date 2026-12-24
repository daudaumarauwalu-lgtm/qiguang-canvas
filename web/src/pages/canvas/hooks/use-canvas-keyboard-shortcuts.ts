import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

import { stopCanvasNodeResizeSession, type CanvasNodeResizeSession } from "@/components/canvas/canvas-node-edit-session";
import type { PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import { canGroupSelectedNodes, canUngroupSelectedNodes } from "@/lib/canvas/canvas-node-geometry";
import { ignoresCanvasShortcutTarget, isCanvasMediaHistoryTarget } from "@/lib/canvas/canvas-shortcut-target";
import type { CanvasNodeData, ConnectionHandle, ContextMenuState, Position, SelectionBox } from "@/types/canvas";
import type { BatchConnectionDrag, CanvasNodeDragState } from "./canvas-project-types";

export type UseCanvasKeyboardShortcutsParams = {
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    selectedNodeIdsRef: MutableRefObject<Set<string>>;
    selectedConnectionId: string | null;
    contextMenu: ContextMenuState | null;
    nodeCreatePosition: Position | null;
    pendingConnectionCreateRef: MutableRefObject<PendingConnectionCreate | null>;
    batchConnectingRef: MutableRefObject<BatchConnectionDrag | null>;
    connectingParamsRef: MutableRefObject<ConnectionHandle | null>;
    selectionBoxRef: MutableRefObject<SelectionBox | null>;
    dragRef: MutableRefObject<CanvasNodeDragState>;
    isNodeResizing: boolean;
    resizeSession: CanvasNodeResizeSession;
    infoNodeId: string | null;
    dialogNodeId: string | null;
    undoCanvas: () => unknown;
    redoCanvas: () => unknown;
    groupSelection: () => void;
    ungroupSelection: () => void;
    deleteNodes: (nodeIds: Set<string>) => void;
    deleteConnection: (connectionId: string) => void;
    cancelPendingConnectionCreate: () => void;
    cancelCanvasSelection: () => void;
    finishNodeDrag: (clientX?: number, clientY?: number, cancelled?: boolean, allowActivation?: boolean) => void;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setHoveredNodeId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    setNodeCreatePosition: Dispatch<SetStateAction<Position | null>>;
    setSelectionBox: Dispatch<SetStateAction<SelectionBox | null>>;
    setBatchConnecting: (next: BatchConnectionDrag | null) => void;
    setConnecting: (next: ConnectionHandle | null) => void;
    setInfoNodeId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
};

export function useCanvasKeyboardShortcuts({
    nodesRef,
    selectedNodeIdsRef,
    selectedConnectionId,
    contextMenu,
    nodeCreatePosition,
    pendingConnectionCreateRef,
    batchConnectingRef,
    connectingParamsRef,
    selectionBoxRef,
    dragRef,
    isNodeResizing,
    resizeSession,
    infoNodeId,
    dialogNodeId,
    undoCanvas,
    redoCanvas,
    groupSelection,
    ungroupSelection,
    deleteNodes,
    deleteConnection,
    cancelPendingConnectionCreate,
    cancelCanvasSelection,
    finishNodeDrag,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setHoveredNodeId,
    setContextMenu,
    setNodeCreatePosition,
    setSelectionBox,
    setBatchConnecting,
    setConnecting,
    setInfoNodeId,
    setDialogNodeId,
}: UseCanvasKeyboardShortcutsParams) {
    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const ignoredTarget = ignoresCanvasShortcutTarget(event.target);
            const key = event.key.toLowerCase();
            const isModifierShortcut = event.metaKey || event.ctrlKey;
            const isMediaHistory = isModifierShortcut && !event.altKey && (key === "z" || key === "y") && isCanvasMediaHistoryTarget(event.target);
            if (ignoredTarget && !isMediaHistory) return;

            if (isModifierShortcut && key === "c" && window.getSelection()?.toString()) return;

            if (isModifierShortcut && !event.altKey && key === "z") {
                event.preventDefault();
                if (event.shiftKey) redoCanvas();
                else undoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "y") {
                event.preventDefault();
                redoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "a") {
                event.preventDefault();
                const ids = nodesRef.current.map((node) => node.id);
                selectedNodeIdsRef.current = new Set(ids);
                setSelectedNodeIds(selectedNodeIdsRef.current);
                setSelectedConnectionId(null);
                setContextMenu(null);
                setSelectionBox(null);
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "g") {
                if (event.shiftKey) {
                    if (canUngroupSelectedNodes(selectedNodeIdsRef.current, nodesRef.current)) {
                        event.preventDefault();
                        ungroupSelection();
                    }
                    return;
                }
                if (canGroupSelectedNodes(selectedNodeIdsRef.current, nodesRef.current)) {
                    event.preventDefault();
                    groupSelection();
                }
                return;
            }

            // Native copy/paste events are handled by useCanvasClipboard.

            if (event.key === "Delete" || event.key === "Backspace") {
                if (selectedNodeIdsRef.current.size) {
                    deleteNodes(new Set(selectedNodeIdsRef.current));
                } else if (selectedConnectionId) {
                    deleteConnection(selectedConnectionId);
                }
            }

            if (event.key === "Escape") {
                if (event.defaultPrevented || event.isComposing) return;
                // Dismiss one local layer. Selection stays available for the next action.
                if (contextMenu) { setContextMenu(null); return; }
                if (nodeCreatePosition) { setNodeCreatePosition(null); return; }
                if (pendingConnectionCreateRef.current) { cancelPendingConnectionCreate(); return; }
                if (batchConnectingRef.current) { setBatchConnecting(null); return; }
                if (connectingParamsRef.current) { setConnecting(null); return; }
                if (selectionBoxRef.current) { cancelCanvasSelection(); return; }
                if (dragRef.current.gesture.phase !== "idle") { finishNodeDrag(undefined, undefined, true, false); return; }
                if (isNodeResizing || resizeSession.current) { stopCanvasNodeResizeSession(resizeSession, "cancel"); return; }
                if (infoNodeId) { setInfoNodeId(null); return; }
                if (dialogNodeId) { setDialogNodeId(null); return; }
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(null);
                setHoveredNodeId(null);
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [
        batchConnectingRef,
        cancelPendingConnectionCreate,
        cancelCanvasSelection,
        connectingParamsRef,
        contextMenu,
        deleteConnection,
        deleteNodes,
        dialogNodeId,
        dragRef,
        finishNodeDrag,
        groupSelection,
        infoNodeId,
        isNodeResizing,
        nodeCreatePosition,
        nodesRef,
        pendingConnectionCreateRef,
        redoCanvas,
        resizeSession,
        selectedConnectionId,
        selectedNodeIdsRef,
        selectionBoxRef,
        setBatchConnecting,
        setConnecting,
        setContextMenu,
        setDialogNodeId,
        setHoveredNodeId,
        setInfoNodeId,
        setNodeCreatePosition,
        setSelectedConnectionId,
        setSelectedNodeIds,
        setSelectionBox,
        undoCanvas,
        ungroupSelection,
    ]);
}
