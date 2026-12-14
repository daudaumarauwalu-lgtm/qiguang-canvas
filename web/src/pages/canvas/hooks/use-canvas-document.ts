import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import { createCanvasDocumentEditor } from "@/lib/canvas/canvas-document-editor";
import type { CanvasTaskObservation } from "@/lib/canvas/canvas-node-observation";
import type { CanvasHistoryEntry } from "@/lib/canvas/canvas-edit-history";
import type { CanvasTextHistoryLinkOperation, CanvasTextHistoryLinkRequest } from "@/lib/canvas/canvas-text-history-link";
import { clearCanvasChangeContext, recordCanvasChangeSources } from "@/services/canvas-project-persistence";
import { clearLiveCanvasHistoryNodes, setLiveCanvasHistoryNodes } from "@/services/generation-history-runtime";

const emptyDocument = (): CanvasHistoryEntry => ({ nodes: [], connections: [], chatSessions: [], activeChatId: null, backgroundMode: "dots", showImageInfo: false });

export function useCanvasDocument(projectId: string, scope: string, onCommittedNodeIds?: (nodeIds: readonly string[]) => void) {
    const { canUpdateLocally, subscribeInvalidation } = useCanvasEditorAccess();
    const editor = useMemo(() => createCanvasDocumentEditor(emptyDocument(), canUpdateLocally, projectId, (sources, operations) => recordCanvasChangeSources(projectId, sources, operations), onCommittedNodeIds), [canUpdateLocally, onCommittedNodeIds, projectId, scope]);
    const snapshot = useSyncExternalStore(editor.subscribe, editor.getSnapshot);
    const nodesRef = useRef(snapshot.document.nodes);
    const connectionsRef = useRef(snapshot.document.connections);
    const setters = useMemo(() => {
        const set = <K extends keyof CanvasHistoryEntry>(field: K) => (next: CanvasHistoryEntry[K] | ((previous: CanvasHistoryEntry[K]) => CanvasHistoryEntry[K])) => {
            editor.update(field, next);
            nodesRef.current = editor.read().nodes;
            connectionsRef.current = editor.read().connections;
        };
        const observeTaskNode = (observation: CanvasTaskObservation) => {
            const accepted = editor.observeTaskNode(observation);
            nodesRef.current = editor.read().nodes;
            return accepted;
        };
        const prepareTextHistoryLink = (request: CanvasTextHistoryLinkRequest): CanvasTextHistoryLinkOperation | null => {
            const operation = editor.prepareTextHistoryLink({
                ...request,
                identity: { ...request.identity, projectId },
            });
            if (!operation) return null;
            return {
                complete(factId, generationHistoryText) {
                    const accepted = operation.complete(factId, generationHistoryText);
                    nodesRef.current = editor.read().nodes;
                    return accepted;
                },
                dispose: operation.dispose,
            };
        };
        return { setNodes: set("nodes"), observeTaskNode, prepareTextHistoryLink, setConnections: set("connections"), setChatSessions: set("chatSessions"), setActiveChatId: set("activeChatId"), setBackgroundMode: set("backgroundMode"), setShowImageInfo: set("showImageInfo") };
    }, [editor, projectId]);
    nodesRef.current = snapshot.document.nodes;
    connectionsRef.current = snapshot.document.connections;
    useEffect(() => {
        setLiveCanvasHistoryNodes(projectId, snapshot.document.nodes, editor.retainedNodes());
    }, [editor, projectId, snapshot]);
    useEffect(() => {
        const unsubscribe = subscribeInvalidation(editor.invalidatePendingHistoryLinks);
        return () => {
            unsubscribe();
            editor.invalidatePendingHistoryLinks();
        };
    }, [editor, subscribeInvalidation]);
    useEffect(() => () => {
        clearLiveCanvasHistoryNodes(projectId);
        // 离开页面后没有对应内容，未保存的来源批次不能再跟着下一个画布。
        clearCanvasChangeContext(projectId);
    }, [projectId]);
    return { ...snapshot.document, ...setters, editor, nodesRef, connectionsRef, historyState: { canUndo: snapshot.canUndo, canRedo: snapshot.canRedo } };
}
