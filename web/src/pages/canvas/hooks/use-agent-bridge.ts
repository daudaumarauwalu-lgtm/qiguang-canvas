import type { CanvasRecoveryRequest } from "@/services/canvas-evidence-recovery";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { nanoid } from "nanoid";
import { useLocation } from "react-router-dom";

import { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import i18n from "@/i18n";
import { useAgentStore, type AgentCanvasTarget } from "@/stores/use-agent-store";
import { applyCanvasAgentOps, type CanvasAgentOp, type CanvasAgentSnapshot } from "@/lib/canvas/canvas-agent-ops";
import type { CanvasGenerationMode } from "@/types/canvas";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import type { CanvasConnection, CanvasNodeData, ContextMenuState, ViewportTransform } from "@/types/canvas";

type GenerateNodeRef = MutableRefObject<((nodeId: string, mode: CanvasGenerationMode, prompt: string, document?: CanvasPromptDocument) => Promise<void>) | null>;

type AgentBridgeParams = {
    pageScope: { id: string; projectId: string; accountId: string | null; signal: AbortSignal };
    projectId: string;
    title: string | undefined;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    selectedNodeIds: Set<string>;
    viewport: ViewportTransform;
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    selectedNodeIdsRef: MutableRefObject<Set<string>>;
    viewportRef: MutableRefObject<ViewportTransform>;
    generateNodeRef: GenerateNodeRef;
    recoverEvidence?: (request: CanvasRecoveryRequest) => Promise<unknown>;
    commitDocument: (next: Pick<CanvasAgentSnapshot, "nodes" | "connections">) => void;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setViewport: Dispatch<SetStateAction<ViewportTransform>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
};

/**
 * Bridge between the canvas and local Agent: publish the current snapshot and guarded apply capability
 * to the Agent store for the local Codex panel. All members except applyAgentOps are internal.
 */
export function useAgentBridge(params: AgentBridgeParams) {
    const { recoverEvidence, pageScope, projectId, title, nodes, connections, selectedNodeIds, viewport, nodesRef, connectionsRef, selectedNodeIdsRef, viewportRef, generateNodeRef, commitDocument, setSelectedNodeIds, setSelectedConnectionId, setViewport, setContextMenu } =
        params;
    const { editable, canEdit } = useCanvasEditorAccess();
    const location = useLocation();
    const setAgentCanvasContext = useAgentStore((state) => state.setCanvasContext);
    const projectTitle = title || i18n.t("canvas.project.untitled");

    const agentSnapshot = useMemo<CanvasAgentSnapshot>(() => ({ projectId, title: projectTitle, nodes, connections, selectedNodeIds: Array.from(selectedNodeIds), viewport }), [connections, projectTitle, nodes, projectId, selectedNodeIds, viewport]);
    const currentSnapshotRef = useRef(agentSnapshot);
    const activeRef = useRef(false);
    const editId = useMemo(() => nanoid(), [editable, pageScope.id]);
    const target = useMemo<AgentCanvasTarget>(() => ({ projectId, accountId: pageScope.accountId, pageId: pageScope.id, editId }), [editId, pageScope.accountId, pageScope.id, projectId]);
    const navigationReady = useMemo(() => agentNavigationReady(location.state, projectId), [location.state, projectId]);
    const activeTargetRef = useRef<AgentCanvasTarget | null>(null);
    activeTargetRef.current = editable && !pageScope.signal.aborted ? target : null;
    const commitDocumentRef = useRef(commitDocument); commitDocumentRef.current = commitDocument;
    currentSnapshotRef.current = agentSnapshot;
    const applyAgentOps = useCallback(
        (ops?: CanvasAgentOp[]) => {
            if (!activeRef.current || activeTargetRef.current !== target || currentSnapshotRef.current.projectId !== projectId || !canEdit()) throw canvasEditorLostError();
            const safeOps = Array.isArray(ops) ? ops.filter((op) => op?.type) : [];
            const before = { projectId, title: projectTitle, nodes: nodesRef.current, connections: connectionsRef.current, selectedNodeIds: Array.from(selectedNodeIdsRef.current), viewport: viewportRef.current };
            const generationOps = safeOps.filter((op): op is Extract<CanvasAgentOp, { type: "run_generation" }> => op.type === "run_generation" && Boolean(op.nodeId));
            const next = applyCanvasAgentOps(
                before,
                safeOps.filter((op) => op.type !== "run_generation"),
            );
            commitDocumentRef.current(next);
            selectedNodeIdsRef.current = new Set(next.selectedNodeIds);

            setSelectedNodeIds(new Set(next.selectedNodeIds));
            setSelectedConnectionId(null);
            // Document edits do not command the view, even if the snapshot has an older camera.
            if (safeOps.some(op => op.type === "set_viewport")) {
                viewportRef.current = next.viewport;
                setViewport(next.viewport);
            }
            setContextMenu(null);
            if (generationOps.length) {
                queueMicrotask(() => {
                    if (!activeRef.current || activeTargetRef.current !== target || currentSnapshotRef.current.projectId !== projectId || !canEdit()) return;
                    generationOps.forEach((op) => {
                        const target = nodesRef.current.find((node) => node.id === op.nodeId);
                        if (!target) return;
                        const prompt = op.prompt?.trim() ? op.prompt : (target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
                        const document = op.prompt?.trim() ? undefined : (target.metadata?.composerContent !== undefined ? target.metadata.composerDocument : target.metadata?.promptDocument);
                        void generateNodeRef.current?.(op.nodeId, op.mode || target?.metadata?.generationMode || "image", prompt, document);
                    });
                });
            }
            return { ...next, projectId, title: projectTitle };
        },
        [canEdit, projectTitle, projectId, target],
    );

    useLayoutEffect(() => {
        activeRef.current = true;
        return () => {
            activeRef.current = false;
        };
    }, []);

    const publishedViewportRef = useRef(viewport);
    const publishContext = useCallback(() => {
        publishedViewportRef.current = viewportRef.current;
        if (!editable || pageScope.signal.aborted || activeTargetRef.current !== target) {
            setAgentCanvasContext(null);
            return;
        }
        setAgentCanvasContext({
            target,
            ...(navigationReady ? { navigationReady } : {}),
            signal: pageScope.signal,
            // Requests always read the live document, including between React renders.
            get snapshot() {
                return { ...currentSnapshotRef.current, nodes: nodesRef.current, connections: connectionsRef.current,
                    selectedNodeIds: Array.from(selectedNodeIdsRef.current), viewport: viewportRef.current };
            },
            applyOps: applyAgentOps,
            recoverEvidence,
        });
    }, [applyAgentOps, recoverEvidence, editable, navigationReady, pageScope.signal, setAgentCanvasContext, target]);
    useEffect(() => {
        publishContext();
    }, [nodes, connections, selectedNodeIds, projectTitle, publishContext]);
    useEffect(() => {
        if (publishedViewportRef.current === viewport) return;
        // Pan/zoom changes no document data. Notify the Agent once motion settles;
        // the getter above remains current throughout the gesture.
        const timer = setTimeout(publishContext, 120);
        return () => clearTimeout(timer);
    }, [viewport, publishContext]);
    useEffect(() => () => {
        if (useAgentStore.getState().canvasContext?.target === target) setAgentCanvasContext(null);
    }, [setAgentCanvasContext, target]);

    return { applyAgentOps };
}

function canvasEditorLostError() {
    return Object.assign(new Error("请先确认画布编辑位置"), { code: "CANVAS_EDITOR_LOST", status: 409 });
}

function agentNavigationReady(value: unknown, projectId: string) {
    const state = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const navigation = state.agentNavigation && typeof state.agentNavigation === "object" ? state.agentNavigation as Record<string, unknown> : {};
    const requestId = String(navigation.requestId || "");
    const intendedProjectId = String(navigation.intendedProjectId || "");
    return requestId && intendedProjectId === projectId ? { requestId, intendedProjectId } : null;
}
