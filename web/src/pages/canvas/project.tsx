import { CanvasReadingStyles } from "@/components/canvas/canvas-reading-styles";
import { useCanvasNodeMotion } from "@/components/canvas/canvas-node-motion";
import { indexCanvasConnections, canvasSelectedRoutes } from "@/lib/canvas/canvas-connection-routes";
import { primeCanvasUploadNodes, clearCanvasUploadPrimes } from "@/services/canvas-upload-status";
import { retainCanvasMediaOutputs, reconcileCanvasImagePrimary, hasDanglingCanvasImagePrimary } from "@/lib/canvas/canvas-generation-history-association";
import { observeCanvasGenerationCard, selectedCanvasGenerationCardView, withCanvasGenerationHistoryReceipts } from "@/lib/canvas/canvas-generation-cards";
import { createCanvasDragFrame } from "./canvas-drag-frame";
import { useCanvasFeedback } from "./hooks/use-canvas-feedback";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useCanvasMediaDownload } from "./hooks/use-canvas-media-download";
import { useTranslation } from "react-i18next";

import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { readImageUrlMeta } from "@/services/image-storage";
import { readMediaMeta } from "@/services/file-storage";
import { useCanvasPreviewRetention } from "@/components/canvas/use-canvas-preview-retention";
import { useCanvasPageScope } from "./hooks/use-canvas-page-scope";
import type { CanvasPreviewOrigin } from "@/components/canvas/canvas-node-media-detail";
import { pauseOtherCanvasMedia } from "@/components/canvas/canvas-preview-policy";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { adoptNodesGenerationHistory } from "@/lib/canvas/canvas-node-history";
import { adoptExistingOutputs, getLoadedGenerationRecords } from "@/services/generation-history";
import { createCanvasReferenceKeySelector } from "@/services/generation-retention";
import { recordDurableOutput, selectCanvasTextPrimary } from "@/services/generation-history-producers";
import { scheduleGenerationRetention } from "@/services/generation-history-runtime";
import { nanoid } from "nanoid";
import { canvasThemes } from "@/lib/canvas-theme";
import { APP_LAYERS } from "@/lib/app-layers";
import { canvasWorkViewportForNode, clampCanvasScale, ensureCanvasNodeVisible, isCanvasOutlineScale, isCanvasOverviewScale } from "@/lib/canvas/canvas-viewport";
import { cloneCanvasNodeForClipboard, type CanvasImageClipboardOutcome } from "@/lib/canvas/canvas-node-copy";
import { createCanvasImageCopySession } from "@/services/canvas-image-copy-session";
import { clearCanvasOriginalCache } from "@/services/canvas-original-read";
import { canvasNodeSnapTargets, snapCanvasNodeResize, type CanvasSnapGuide, type CanvasSnapLock, type CanvasSnapResizeIntent, type CanvasSnapTarget } from "@/lib/canvas/canvas-node-snap";
import type { CanvasTaskObservationIdentity, CanvasTaskObservationPhase } from "@/lib/canvas/canvas-node-observation";
import { useThemeStore } from "@/stores/use-theme-store";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasDisplayNode, type CanvasTransientTaskImage } from "@/components/canvas/canvas-display-node";
import type { CanvasOpenedTaskMedia, CanvasTransientTaskMedia } from "@/components/canvas/canvas-task-media-preview";
import { createCanvasNodeEditSession, clearCanvasNodeEditSession, createCanvasNodeResizeSession, stopCanvasNodeResizeSession } from "@/components/canvas/canvas-node-edit-session";
import { CanvasViewportContext, CanvasViewportScaleContext } from "@/components/canvas/canvas-viewport-context";
import { createCanvasLocalImageTools } from "./canvas-local-image-tools";
import { placeCanvasImportedNodes, resolveCanvasImportPlacementState, type CanvasImportPlacementState } from "./canvas-import-placement";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { claimCanvasInsert, releaseCanvasInsert, resolveCanvasInsertResource } from "@/lib/canvas/canvas-asset-insert";
import { App, ConfigProvider, Spin } from "antd";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { ActiveBatchConnectionPath, ActiveConnectionPath, ConnectionPath, connectionIntersectsViewport } from "@/components/canvas/canvas-connections";
import { CanvasNodeContextMenu } from "@/components/canvas/canvas-context-menu";
import { isAudioSourceSelection, planAudioLibrarySelection } from "@/lib/canvas/canvas-audio-source-selection";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import { CanvasNodeHoverToolbar } from "@/components/canvas/canvas-node-hover-toolbar";
import { CanvasSelectionToolbar } from "@/components/canvas/canvas-selection-toolbar";
import { InfiniteCanvas } from "@/components/canvas/infinite-canvas";
import type { CanvasTouchGestureHandlers } from "@/components/canvas/use-canvas-touch-gestures";

import { CanvasClickEffects } from "@/components/canvas/canvas-click-effects";
import { CanvasConnectionHandles } from "@/components/canvas/canvas-connection-handles";
import { findNearestCanvasConnection } from "@/lib/canvas/canvas-connection-hit-layer";
import { Minimap } from "@/components/canvas/canvas-mini-map";
import { CanvasNodePromptPanel, type CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import { canvasNodePromptEditPatch, canvasNodePromptProjection } from "@/components/canvas/canvas-node-prompt-projection";
import { createCanvasPromptDocument, projectCanvasPromptDocument, removeCanvasPromptReferences } from "@/lib/canvas/canvas-prompt-document";
import { CanvasToolbar } from "@/components/canvas/canvas-toolbar";
import { CanvasPromptLibraryProvider } from "@/components/canvas/canvas-prompt-library-context";
import { HanakoLeavesOverlay } from "@/components/canvas/hanako-leaves-overlay";
import type { InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import { CanvasSidePanel } from "@/components/canvas/canvas-side-panel";
import { CanvasLayoutContext } from "@/components/canvas/canvas-layout-context";
import { useCanvasTouchMode } from "@/components/canvas/use-canvas-touch-mode";
import { createCanvasViewportSession, type CanvasViewportSession } from "@/lib/canvas/canvas-viewport-session";
import { useCanvasFocusTransition } from "@/components/canvas/use-canvas-focus-transition";
import { useCanvasViewport } from "@/components/canvas/use-canvas-viewport";
import { CanvasZoomControls } from "@/components/canvas/canvas-zoom-controls";
import { useCanvasSidePanelStore } from "@/stores/use-canvas-side-panel-store";
import { useGenerationHistoryStore } from "@/stores/use-generation-history-store";
import { flushCanvasLocalSave, persistCanvasProjectPatch, preserveCanvasRecoveryDraft, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import { useCanvasDocument } from "./hooks/use-canvas-document";
import { rememberCanvasEditedNodeIds, resolveCanvasRecentEditedNode } from "@/lib/canvas/canvas-recent-edits";
import { createCanvasMediaOperations } from "./canvas-media-operation";
import { useCanvasFileImports } from "./hooks/use-canvas-file-imports";
import { CanvasImportFeedbackPanel } from "./canvas-import-feedback";
import type { PreparedCanvasImport } from "./canvas-import-batch";
import { reconcileCanvasTaskFacts } from "@/lib/canvas/canvas-generation-task-reconcile";
import { useCanvasNodeAssets } from "@/pages/canvas/hooks/use-canvas-node-assets";
import { useCanvasClipboard } from "@/pages/canvas/hooks/use-canvas-clipboard";
import { canvasClipboardFailureMessage } from "@/pages/canvas/canvas-clipboard";
import { useAgentBridge } from "@/pages/canvas/hooks/use-agent-bridge";
import { usePluginHost } from "@/pages/canvas/hooks/use-plugin-host";
import { canvasTaskVideoContentPath } from "@/services/canvas-media-preview-source";
import { matchesRestoredCanvasProjectState, matchesRestoredCanvasProjectViewport, type RestoredCanvasProjectState } from "@/lib/canvas/canvas-restored-project-state";
import { buildCanvasResourceReferences, createCanvasMentionReferenceSelector, getGroupResourceNodes, isCanvasReferenceNode } from "@/lib/canvas/canvas-resource-references";
import { resolveCanvasDownloadableMedia } from "@/lib/canvas/canvas-downloadable-media";
import { planCanvasVideoEditConnectionCleanup } from "@/lib/canvas/canvas-video-edit-connections";
import { applyNodeConfigPatch, createCanvasNode, createCanvasImageClipboardNode, durableMediaContent } from "@/lib/canvas/canvas-node-factory";
import { canGroupSelectedNodes, canUngroupSelectedNodes, isPointWithinNodeBounds } from "@/lib/canvas/canvas-node-geometry";
import { abortGenerationRequests, hasResumableImageTask, hasResumableVideoTask, hasResumableAudioTask, isImportableCanvasMediaFile, mergeUnchangedAdoptedNodes, resetInterruptedGeneration } from "@/lib/canvas/canvas-generation-helpers";
import { getNodeDefinition, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { registerBuiltinNodes } from "@/components/canvas/nodes/builtin-nodes";
import { CanvasRefreshShell } from "@/components/canvas/canvas-refresh-shell";
import { CanvasTopBar } from "@/components/canvas/canvas-top-bar";
import { ConnectionCreateMenu, NodeCreateMenu, type PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ConnectionHandle, type ContextMenuState, type Position, type SelectionBox, type ViewportTransform } from "@/types/canvas";

import { CanvasProjectDialogs, type CanvasAnnotationTargetState } from "./components/canvas-project-dialogs";
import { useCanvasConnectionsInteraction } from "./hooks/use-canvas-connections-interaction";
import { useCanvasDragAndSelection } from "./hooks/use-canvas-drag-and-selection";
import { useCanvasGenerationDelivery } from "./hooks/use-canvas-generation-delivery";
import { useCanvasGenerationRunner } from "./hooks/use-canvas-generation-runner";
import { useCanvasHistoryAndCards } from "./hooks/use-canvas-history-and-cards";
import { useCanvasKeyboardShortcuts } from "./hooks/use-canvas-keyboard-shortcuts";
import { useCanvasLocalImageActions } from "./hooks/use-canvas-local-image-actions";
import { useCanvasNodeOperations } from "./hooks/use-canvas-node-operations";
import { useCanvasSaveAndLeave } from "./hooks/use-canvas-save-and-leave";
import { NODE_STATUS_SUCCESS, sameSnapGuides, type BatchConnectionDrag, type CanvasGenerationRequest, type CanvasImageDeliveryReceipt, type CanvasNodeDragState } from "./hooks/canvas-project-types";

// Register built-in nodes in the shared registry once when the module loads.
registerBuiltinNodes();

const VIDEO_NODE_MAX_WIDTH = 420;
const VIDEO_NODE_MAX_HEIGHT = 420;

// A refused clipboard write is not a permission problem, so each cause keeps its own next step.
function canvasImageCopyFailureMessage(outcome: Exclude<CanvasImageClipboardOutcome, "copied">, mimeType?: string) {
    if (outcome === "format-unknown") return "图片原格式信息尚未确认，请先下载原图";
    if (outcome === "clipboard-unavailable") return "当前浏览器无法使用图片剪贴板，请下载原图";
    if (outcome === "unsupported") {
        const format = ({ "image/jpeg": "JPEG", "image/webp": "WebP", "image/gif": "GIF", "image/avif": "AVIF", "image/png": "PNG" } as Record<string, string>)[mimeType?.split(";")[0].trim().toLowerCase() || ""];
        return `浏览器不支持按${format ? ` ${format} ` : "此"}原格式复制，请下载原图`;
    }
    if (outcome === "permission-denied") return "浏览器剪贴板权限被拒绝，请在浏览器设置中允许后重试";
    if (outcome === "write-failed") return "写入剪贴板失败，请稍后重试或改用下载保存";
    return "图片原件暂时无法读取，请稍后重试或改用下载保存";
}

const canvasComponentTheme = { token: { fontSize: 14 } };

export default function CanvasPage() {
    const [mounted, setMounted] = useState(false);
    const { id } = useParams<{ id: string }>();
    const accountId = useUserStore((state) => state.user?.id || "local");
    const viewportSession = useMemo(createCanvasViewportSession, [id, accountId]);

    useEffect(() => {
        setMounted(true);
    }, []);

    return !mounted ? <CanvasRefreshShell /> : <InfiniteCanvasPage key={`${accountId}:${id}`} viewportSession={viewportSession} />;
}

function InfiniteCanvasPage({ viewportSession }: { viewportSession: CanvasViewportSession }) {
    const { message, modal } = App.useApp();
    const { t, i18n } = useTranslation();
    // Subscribe to the registry version so plugin registration changes rerender the canvas.
    const nodeRegistryVersion = useNodeRegistryVersion((state) => state.version);
    const params = useParams<{ id: string }>();
    const navigate = useNavigate();
    const projectId = params.id || "";
    const accountId = useUserStore((state) => state.user?.id || "local");
    const mediaScope = `${accountId}:${projectId}`;
    const pageScope = useCanvasPageScope(projectId, accountId);
    useEffect(() => () => clearCanvasUploadPrimes(mediaScope), [mediaScope]);
    const editorAccess = useCanvasEditorAccess();
    const blockNewAccountMediaRequest = useCallback(async (_generation = true) => {
        if (pageScope.signal.aborted || !editorAccess.canEdit()) return true;
        return false;
    }, [editorAccess, pageScope]);
    const editSession = useMemo(() => createCanvasNodeEditSession(), [mediaScope]);
    const resizeSession = useMemo(() => createCanvasNodeResizeSession(), [mediaScope]);
    useEffect(() => () => { clearCanvasNodeEditSession(editSession); stopCanvasNodeResizeSession(resizeSession); }, [editSession, resizeSession]);
    const [overviewNodeId, setOverviewNodeId] = useState<string | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const historyInputRef = useRef<HTMLElement | null>(null);
    const workspaceRef = useRef<HTMLElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const fileInputBusyRef = useRef(false);
    const uploadTargetRef = useRef<{ nodeId?: string; position?: Position; referenceNodeId?: string } | null>(null);
    const viewportSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const nodeDraggingRef = useRef(false);
    const edgePanPreviewNodes = useRef<CanvasNodeData[] | null>(null);
    const lastProjectMirrorAt = useRef(0);
    const dragRef = useRef<CanvasNodeDragState>({
        gesture: { phase: "idle" },
        copyPending: false,
        copySourceIds: null,
        copyRestoreSelectionIds: null,
        startWorld: { x: 0, y: 0 },
        initialSelectedNodes: [],
        initialById: new Map(),
        snapLock: {},
        snapTargets: [],
    });

    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const createProject = useCanvasStore((state) => state.createProject);
    const openProject = useCanvasStore((state) => state.openProject);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const renameProject = useCanvasStore((state) => state.renameProject);
    const deleteProjects = useCanvasStore((state) => state.deleteProjects);
    const currentProject = useCanvasStore((state) => state.projects.find((project) => project.id === projectId));
    const rememberCommittedNodeIds = useCallback((nodeIds: readonly string[]) => {
        const nodeId = nodeIds.at(-1);
        if (!nodeId) return;
        const project = useCanvasStore.getState().openProject(projectId);
        if (!project) return;
        const recentEditedNodeIds = rememberCanvasEditedNodeIds(project.recentEditedNodeIds, [nodeId]);
        if (recentEditedNodeIds.length === project.recentEditedNodeIds.length && recentEditedNodeIds.every((id, index) => id === project.recentEditedNodeIds[index])) return;
        updateProject(projectId, { recentEditedNodeIds });
    }, [projectId, updateProject]);
    const cloudProjectId = currentProject?.cloud?.cloudProjectId;
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const warmPaper = useAppearanceStore((state) => state.warmPaper);
    const {
        nodes, setNodes, observeTaskNode, connections, setConnections, chatSessions, activeChatId,
        backgroundMode, setBackgroundMode, showImageInfo, nodesRef, connectionsRef, editor: documentEditor, historyState, prepareTextHistoryLink,
    } = useCanvasDocument(projectId, mediaScope, rememberCommittedNodeIds);
    useCanvasNodeMotion(documentEditor, containerRef, mediaScope);
    const groupColorSessionKeyRef = useRef({});
    const readDocumentNodes = useCallback(() => documentEditor.read().nodes, [documentEditor]);
    const mediaOperations = useMemo(() => createCanvasMediaOperations({
        signal: pageScope.signal,
        canEdit: editorAccess.canEdit,
        subscribeInvalidation: editorAccess.subscribeInvalidation,
        readNodes: () => documentEditor.read().nodes,
        subscribeDocument: documentEditor.subscribe,
    }), [pageScope, editorAccess.canEdit, editorAccess.subscribeInvalidation, documentEditor]);
    const observeTaskUpdate = useCallback((
        identity: Omit<CanvasTaskObservationIdentity, "projectId">,
        phase: CanvasTaskObservationPhase,
        update: (node: CanvasNodeData) => CanvasNodeData,
        seedNode?: CanvasNodeData,
        facts?: Parameters<typeof observeCanvasGenerationCard>[5],
    ) => {
        return observeTaskNode({ identity: { ...identity, projectId }, phase, update: (before) => {
            const requested = update(before);
            const next = observeCanvasGenerationCard(phase === "started" ? withCanvasGenerationHistoryReceipts(before, useGenerationHistoryStore.getState().records) : before, requested, { ...identity, projectId }, phase, undefined, facts);
            return retainCanvasMediaOutputs(before, requested, next, nanoid, phase === "started");
        }, ...(seedNode ? { seedNode } : {}) });
    }, [observeTaskNode, projectId]);
    const playFeedback = useCanvasFeedback(projectId, nodes);
    const touchMode = useCanvasTouchMode();
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [isNodeResizing, setIsNodeResizing] = useState(false);
    const [isPinching, setIsPinching] = useState(false);
    const isSpatialGestureActive = isNodeDragging || isNodeResizing;
    const settledNodesRef = useRef(nodes);
    if (!isSpatialGestureActive) {
        settledNodesRef.current = nodes;
    }
    const settledNodes = settledNodesRef.current;

    const { viewport, setViewport, restoreViewport, minScale: canvasMinScale } = useCanvasViewport(nodes, size, viewportSession, projectId, isSpatialGestureActive || isPinching);
    const commitFocusViewport = useCallback((view: ViewportTransform) => setViewport(view, "focus"), [setViewport]);
    const focusTransition = useCanvasFocusTransition(containerRef, viewport, commitFocusViewport);
    const setAgentViewport = useCallback((next: ViewportTransform | ((previous: ViewportTransform) => ViewportTransform)) => setViewport(next, "agent"), [setViewport]);
    const canvasTool = useCanvasPreferencesStore((state) => state.canvasTool);
    const setCanvasTool = useCanvasPreferencesStore((state) => state.setCanvasTool);
    const nodeSnapEnabled = useCanvasPreferencesStore((state) => state.nodeSnapEnabled);
    const nodeArrangementGap = useCanvasPreferencesStore((state) => state.nodeArrangementGap);
    const autoNumberMediaNodes = useCanvasPreferencesStore((state) => state.autoNumberMediaNodes);
    const [workspaceWidth, setWorkspaceWidth] = useState(() => typeof window === "undefined" ? 0 : window.innerWidth);
    const [mobileSidePanelOpen, setMobileSidePanelOpen] = useState(false);
    const desktopSidePanelOpen = useCanvasSidePanelStore((state) => state.panelOpen);
    const desktopSidePanelWidth = useCanvasSidePanelStore((state) => state.width);
    const canvasLayout = useMemo(() => ({
        workspaceWidth,
        touch: touchMode,
        portrait: touchMode && size.height > size.width,
        compact: workspaceWidth > 0 && workspaceWidth - (!touchMode && desktopSidePanelOpen ? desktopSidePanelWidth : 0) <= 768,
    }), [desktopSidePanelOpen, desktopSidePanelWidth, size.height, size.width, workspaceWidth, touchMode]);
    const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
    const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [editingTitleNodeId, setEditingTitleNodeId] = useState<string | null>(null);
    const [connectingParams, setConnectingParams] = useState<ConnectionHandle | null>(null);
    const [batchConnecting, setBatchConnectingState] = useState<BatchConnectionDrag | null>(null);
    const [connectionTargetNodeId, setConnectionTargetNodeId] = useState<string | null>(null);
    const [pendingConnectionCreate, setPendingConnectionCreate] = useState<PendingConnectionCreate | null>(null);
    const [mouseWorld, setMouseWorld] = useState<Position>({ x: 0, y: 0 });
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
    const [snapGuides, setSnapGuides] = useState<CanvasSnapGuide[]>([]);
    useEffect(() => { if (!nodeSnapEnabled) setSnapGuides([]); }, [nodeSnapEnabled]);
    const resizeSnapLockRef = useRef<CanvasSnapLock>({});
    const resizeSnapTargetsRef = useRef<CanvasSnapTarget[]>([]);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [nodeCreatePosition, setNodeCreatePosition] = useState<Position | null>(null);
    const [blankViewportPromptVisible, setBlankViewportPromptVisible] = useState(false);
    const blankViewportPromptDismissedRef = useRef(false);
    const [runningNodeIds, setRunningNodeIds] = useState<Set<string>>(new Set());
    const [recoveringImageNodeIds, setRecoveringImageNodeIds] = useState<Map<string, AbortSignal>>(new Map());
    const desktopMiniMapOpen = useCanvasPreferencesStore((state) => state.miniMapOpen);
    const setDesktopMiniMapOpen = useCanvasPreferencesStore((state) => state.setMiniMapOpen);
    const [touchMiniMapOpen, setTouchMiniMapOpen] = useState(false);
    const isMiniMapOpen = touchMode ? touchMiniMapOpen : desktopMiniMapOpen;
    const setIsMiniMapOpen = touchMode ? setTouchMiniMapOpen : setDesktopMiniMapOpen;
    const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const assetInsertPendingRef = useRef(false);
    const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null);
    const loadedProjectIdRef = useRef<string | null>(null);
    const restoredProjectStateRef = useRef<RestoredCanvasProjectState | null>(null);
    const promptCommitRef = useRef<((finishEditing?: boolean) => void) | null>(null);
    const registerPromptCommit = useCallback((commit: ((finishEditing?: boolean) => void) | null) => { promptCommitRef.current = commit; }, []);
    const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
    const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
    const [infoNodeId, setInfoNodeId] = useState<string | null>(null);
    const [cropTargetNode, setCropTargetNode] = useState<CanvasNodeData | null>(null);
    const [annotationTarget, setAnnotationTarget] = useState<CanvasAnnotationTargetState | null>(null);
    const [splitTargetNode, setSplitTargetNode] = useState<CanvasNodeData | null>(null);
    const [upscaleNodeId, setUpscaleNodeId] = useState<string | null>(null);
    const [superResolveNodeId, setSuperResolveNodeId] = useState<string | null>(null);
    const [angleTargetNode, setAngleTargetNode] = useState<CanvasNodeData | null>(null);
    const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
    const [previewTaskMedia, setPreviewTaskMedia] = useState<CanvasOpenedTaskMedia>();
    const [scenePlanTarget, setScenePlanTarget] = useState<CanvasNodeData | null>(null);
    const openScenePlanEditor = useCallback((node: CanvasNodeData) => { setScenePlanTarget(node); }, []);
    const [previewOrigin, setPreviewOrigin] = useState<CanvasPreviewOrigin>();
    const [previewImageId, setPreviewImageId] = useState<string | null>(null);
    const [expandedBatchNodeIds, setExpandedBatchNodeIds] = useState<Set<string>>(new Set());
    const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);
    const [referencePickerNodeId, setReferencePickerNodeId] = useState<string | null>(null);

    const selectedNodeIdsRef = useRef(selectedNodeIds);
    const interactionRevisionRef = useRef(0);
    const viewportRef = useRef(viewport);
    const resumeMediaTaskRef = useRef<((node: CanvasNodeData) => Promise<void>) | null>(null);
    const generateNodeRef = useRef<((nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, document?: CanvasPromptDocument) => Promise<void>) | null>(null);
    const connectingParamsRef = useRef(connectingParams);
    const batchConnectingRef = useRef(batchConnecting);
    const connectionTargetNodeIdRef = useRef(connectionTargetNodeId);
    const selectionBoxRef = useRef(selectionBox);
    const pendingConnectionCreateRef = useRef(pendingConnectionCreate);
    const generationRequestsRef = useRef(new Map<string, CanvasGenerationRequest>());
    const generationRunIdsRef = useRef(new WeakMap<AbortSignal, string>());
    const imageDeliveryReceiptsRef = useRef(new Map<string, CanvasImageDeliveryReceipt>());
    // Display-only task pixels. Never pass these into document commands or persistence.
    const [transientImageByNode, setTransientImageByNode] = useState<Record<string, CanvasTransientTaskImage[]>>({});
    const [transientMediaByNode, setTransientMediaByNode] = useState<Record<string, CanvasTransientTaskMedia>>({});
    const videoPollIdsRef = useRef(new Set<string>());
    const projectActiveRef = useRef(true);
    const locallyDeletedNodeIdsRef = useRef(new Set<string>());
    const previousNodeIdsRef = useRef(new Set<string>());

    useLayoutEffect(() => {
        projectActiveRef.current = true;
        return () => {
            projectActiveRef.current = false;
            abortGenerationRequests(generationRequestsRef.current, () => true);
            videoPollIdsRef.current.clear();
        };
    }, []);
    useEffect(() => {
        if (editorAccess.cloudEditable) return;
        setRunningNodeIds(abortGenerationRequests(generationRequestsRef.current, () => true).activeNodeIds);
        videoPollIdsRef.current.clear();
    }, [editorAccess.cloudEditable]);

    const {
        cloudState,
        cloudBlockedReason,
        isManualSaving,
        leavingCanvas,
        titleEditing,
        titleDraft,
        setTitleEditing,
        setTitleDraft,
        startTitleEditing,
        finishTitleEditing,
        saveCurrentCanvas,
        saveCurrentCanvasRef,
        composingControlRef,
        saveAfterCompositionRef,
        createAndOpenProject,
        deleteCurrentProject,
        exportCurrentProject,
    } = useCanvasSaveAndLeave({
        projectId,
        loadedProjectId,
        currentProject,
        pageSignal: pageScope.signal,
        editorAccess,
        documentEditor,
        setNodes,
        viewportRef,
        viewportSaveTimerRef,
        promptCommitRef,
        editSession,
        interactionRevisionRef,
        projectActiveRef,
        generationRequestsRef,
        videoPollIdsRef,
        createProject,
        renameProject,
        updateProject,
        deleteProjects,
        navigate,
        message,
        modal,
        t,
    });

    const generationDelivery = useCanvasGenerationDelivery({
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
    });
    const {
        handleTransientHandoff,
        startGenerationRequest,
        beginTaskObservation,
        finishGenerationRequest,
        imageRequestOptions,
        pollVideoNodeTask,
    } = generationDelivery;

    useEffect(() => {
        if (!hydrated) return;
        let cancelled = false;
        setLoadedProjectId(null);
        const project = openProject(projectId);
        if (!project) {
            navigate("/canvas", { replace: true });
            return;
        }

        const initialize = (project: NonNullable<ReturnType<typeof openProject>>) => {
            const restoredNodes = resetInterruptedGeneration(project.nodes).map(reconcileCanvasImagePrimary);
            if (restoredNodes.some((node, index) => node !== project.nodes[index])) {
                void persistCanvasProjectPatch(projectId, { nodes: restoredNodes }).catch((error) => {
                    console.error("Canvas interrupted generation cleanup could not be saved", error);
                });
            }
            locallyDeletedNodeIdsRef.current.clear();
            previousNodeIdsRef.current = new Set(restoredNodes.map((node) => node.id));
            const restoredSessions = project.chatSessions || [];
            const restoredViewport = restoreViewport(project.viewport);
            viewportRef.current = restoredViewport;
            documentEditor.reset({
                nodes: restoredNodes, connections: project.connections, chatSessions: restoredSessions,
                activeChatId: project.activeChatId || null, backgroundMode: project.backgroundMode, showImageInfo: project.showImageInfo || false,
            });
            nodesRef.current = restoredNodes;
            connectionsRef.current = project.connections;
            restoredProjectStateRef.current = {
                projectId: project.id,
                nodes: restoredNodes,
                connections: project.connections,
                chatSessions: restoredSessions,
                activeChatId: project.activeChatId || null,
                backgroundMode: project.backgroundMode,
                showImageInfo: project.showImageInfo || false,
                viewport: project.viewport,
            };
            setLoadedProjectId(project.id);

            void adoptNodesGenerationHistory(restoredNodes, adoptExistingOutputs, projectId).then((adoptedNodes) => {
                if (cancelled) return;
                if (pageScope.signal.aborted) return;
                const current = documentEditor.read();
                if (current.nodes !== restoredNodes) return;
                const next = mergeUnchangedAdoptedNodes(current.nodes, restoredNodes, adoptedNodes);
                const restored = restoredProjectStateRef.current;
                if (restored?.projectId === projectId && restored.nodes === restoredNodes) restoredProjectStateRef.current = { ...restored, nodes: next };
                documentEditor.reset({ ...current, nodes: next });
                nodesRef.current = next;
            }).catch(() => undefined);
        };
        const needsRecoveryCopy = project.nodes.some((node) => hasDanglingCanvasImagePrimary(node) && reconcileCanvasImagePrimary(node) !== node);
        if (needsRecoveryCopy && project.cloud?.userId) {
            void (async () => {
                await flushCanvasLocalSave(projectId);
                const current = openProject(projectId);
                if (!current || cancelled || pageScope.signal.aborted) return;
                const ownerId = useUserStore.getState().user?.id;
                if (!ownerId || current.cloud?.userId !== ownerId) throw new Error("账号已变化，原稿已保留，请重新打开画布");
                await preserveCanvasRecoveryDraft(current, ownerId, "image-primary-repair");
                if (cancelled || pageScope.signal.aborted) return;
                if (useUserStore.getState().user?.id !== ownerId || openProject(projectId) !== current) throw new Error("画布内容已变化，原稿已保留，请重新打开画布");
                initialize(current);
            })().catch((error) => {
                if (!cancelled && !pageScope.signal.aborted) message.error(error instanceof Error ? error.message : "原稿备份未完成，暂未修正图片，请重新打开画布");
            });
        } else initialize(project);
        return () => {
            cancelled = true;
        };
    }, [hydrated, navigate, openProject, pageScope, projectId, restoreViewport, message]);

    useEffect(() => {
        if (loadedProjectId !== projectId || !editorAccess.canEdit()) return;
        nodesRef.current.filter(hasResumableVideoTask).forEach((node) => {
            void pollVideoNodeTask(node, true);
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editorAccess.editable, loadedProjectId, projectId]);

    useEffect(() => {
        const workspace = workspaceRef.current;
        if (!workspace) return;
        const updateWorkspaceWidth = () => setWorkspaceWidth(workspace.getBoundingClientRect().width);
        updateWorkspaceWidth();
        const resizeObserver = new ResizeObserver(updateWorkspaceWidth);
        resizeObserver.observe(workspace);
        return () => resizeObserver.disconnect();
    }, [loadedProjectId, projectId]);

    useEffect(() => {
        if (loadedProjectId !== projectId || !editorAccess.canUpdateLocally()) return;
        const current = { projectId, nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo };
        if (matchesRestoredCanvasProjectState(restoredProjectStateRef.current, current)) return;
        restoredProjectStateRef.current = null;
        const mirror = () => {
            if (pageScope.signal.aborted || !editorAccess.canUpdateLocally()) return;
            const { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo } = documentEditor.read();
            updateProject(projectId, { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo });
            lastProjectMirrorAt.current = performance.now();
        };
        if (isSpatialGestureActive) {
            return;
        }
        mirror();
    }, [activeChatId, backgroundMode, chatSessions, connections, documentEditor, editorAccess, isSpatialGestureActive, loadedProjectId, nodes, pageScope, projectId, showImageInfo, updateProject]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId]);

    useEffect(() => {
        if (loadedProjectId !== projectId) return;
        if (matchesRestoredCanvasProjectViewport(restoredProjectStateRef.current, { projectId, viewport })) return;
        restoredProjectStateRef.current = null;
        if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        viewportSaveTimerRef.current = setTimeout(() => {
            if (loadedProjectIdRef.current === projectId && editorAccess.canEditLocally()) updateProject(projectId, { viewport: viewportRef.current });
            viewportSaveTimerRef.current = null;
        }, 500);
        return () => {
            if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        };
    }, [editorAccess, loadedProjectId, projectId, updateProject, viewport]);

    useLayoutEffect(() => {
        loadedProjectIdRef.current = loadedProjectId;
    }, [loadedProjectId]);

    useLayoutEffect(() => {
        nodesRef.current = nodes;
        connectionsRef.current = connections;
        selectedNodeIdsRef.current = selectedNodeIds;
        viewportRef.current = viewport;
        connectingParamsRef.current = connectingParams;
        batchConnectingRef.current = batchConnecting;
        connectionTargetNodeIdRef.current = connectionTargetNodeId;
        pendingConnectionCreateRef.current = pendingConnectionCreate;
    }, [nodes, connections, selectedNodeIds, viewport, connectingParams, batchConnecting, connectionTargetNodeId, pendingConnectionCreate]);

    const selectHistoryReferenceKey = useMemo(createCanvasReferenceKeySelector, [pageScope]);
    const historyReferenceKey = useMemo(() => selectHistoryReferenceKey(settledNodes), [settledNodes, selectHistoryReferenceKey]);
    useEffect(() => {
        if (loadedProjectId === projectId) scheduleGenerationRetention();
    }, [historyReferenceKey, loadedProjectId, projectId]);

    useLayoutEffect(() => {
        selectionBoxRef.current = selectionBox;
    }, [selectionBox]);

    useLayoutEffect(() => {
        if (loadedProjectId !== projectId) return;
        const el = containerRef.current;
        if (!el) return;

        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize((current) => current.width === rect.width && current.height === rect.height ? current : { width: rect.width, height: rect.height });
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, [loadedProjectId, projectId]);

    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const currentViewport = viewportRef.current;
        const localX = clientX - (rect?.left || 0);
        const localY = clientY - (rect?.top || 0);

        return {
            x: (localX - currentViewport.x) / currentViewport.k,
            y: (localY - currentViewport.y) / currentViewport.k,
        };
    }, []);

    const getCanvasCenter = useCallback(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        return screenToCanvas((rect?.left || 0) + (rect?.width || size.width) / 2, (rect?.top || 0) + (rect?.height || size.height) / 2);
    }, [screenToCanvas, size.height, size.width]);

    const dragFrame = useMemo(() => createCanvasDragFrame(requestAnimationFrame, cancelAnimationFrame), []);
    const {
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
        connectNodes,
        connectBatchNodes,
        createDefaultNode,
        createConnectedNode,
        cancelPendingConnectionCreate,
        getConnectionDropTarget,
        getBatchConnectionDropTarget,
        startConnectionDrag,
        handleConnectStart,
        handleBatchConnectStart,
    } = useCanvasConnectionsInteraction({
        nodes,
        connections,
        nodesRef,
        connectionsRef,
        setNodes,
        setConnections,
        documentEditor,
        effectiveConfig,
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
    });

    const intersectingNodes = useMemo(() => {
        const width = size.width || containerRef.current?.clientWidth || 1280;
        const height = size.height || containerRef.current?.clientHeight || 800;
        const origin = focusTransition.origin || viewport;
        const overscan = 240 / Math.max(Math.min(viewport.k, origin.k), 0.1);
        const viewLeft = Math.min(-viewport.x / viewport.k, -origin.x / origin.k) - overscan;
        const viewTop = Math.min(-viewport.y / viewport.k, -origin.y / origin.k) - overscan;
        const viewRight = Math.max((width - viewport.x) / viewport.k, (width - origin.x) / origin.k) + overscan;
        const viewBottom = Math.max((height - viewport.y) / viewport.k, (height - origin.y) / origin.k) + overscan;

        return nodes.filter((node) => node.position.x + node.width > viewLeft && node.position.x < viewRight && node.position.y + node.height > viewTop && node.position.y < viewBottom);
    }, [nodes, size.height, size.width, viewport.k, viewport.x, viewport.y, focusTransition.origin]);

    const visibleNodes = useMemo(() => {
        if (touchMode || !dialogNodeId || intersectingNodes.some((node) => node.id === dialogNodeId)) return intersectingNodes;
        const editingNode = nodes.find((node) => node.id === dialogNodeId);
        return editingNode ? [...intersectingNodes, editingNode] : intersectingNodes;
    }, [dialogNodeId, intersectingNodes, nodes, touchMode]);

    const hasUsefulVisibleNode = useMemo(() => {
        if (!nodes.length) return true;
        const hasContentNodes = nodes.some((node) => node.type !== CanvasNodeType.Group);
        return hasContentNodes
            ? intersectingNodes.some((node) => node.type !== CanvasNodeType.Group)
            : intersectingNodes.length > 0;
    }, [intersectingNodes, nodes]);
    useEffect(() => {
        if (loadedProjectId !== projectId || hasUsefulVisibleNode) {
            blankViewportPromptDismissedRef.current = false;
            setBlankViewportPromptVisible(false);
            return;
        }
        if (blankViewportPromptDismissedRef.current) return;
        const timer = window.setTimeout(() => setBlankViewportPromptVisible(true), 400);
        return () => window.clearTimeout(timer);
    }, [hasUsefulVisibleNode, loadedProjectId, projectId, viewport.k, viewport.x, viewport.y]);

    useEffect(() => {
        if (!Object.keys(transientImageByNode).length) return;
        setTransientImageByNode((current) => {
            if (!Object.keys(current).length) return current;
            let changed = false;
            const next: typeof current = {};
            for (const [nodeId, candidates] of Object.entries(current)) {
                const node = settledNodes.find((item) => item.id === nodeId);
                const primary = node?.metadata?.images?.find((item) => item.id === node.metadata?.primaryImageId) || node?.metadata?.images?.[0];
                const retained = !node || node.metadata?.generationRunId !== candidates[0]?.runId || candidates[0]?.scope !== mediaScope
                    ? [] : candidates.filter((candidate) => (node.metadata?.images?.some((item) => item.id === candidate.slotId && item.generationTaskId === candidate.taskId && item.generationResultOrdinal === candidate.resultOrdinal)
                        || !node.metadata?.images?.length && node.metadata?.imageTaskId === candidate.taskId)
                        && !node.metadata?.deletedImageResults?.some((item) => item.taskId === candidate.taskId && item.resultOrdinal === candidate.resultOrdinal)
                        && (node.metadata?.imageTaskId === candidate.taskId || primary?.id === candidate.slotId && Boolean(primary.storageKey || primary.content)));
                if (retained.length) next[nodeId] = retained;
                if (retained.length !== candidates.length) changed = true;
            }
            return changed ? next : current;
        });
    }, [mediaScope, settledNodes, transientImageByNode]);

    useEffect(() => {
        setTransientMediaByNode((current) => {
            if (!Object.keys(current).length) return current;
            let changed = false;
            const next: typeof current = {};
            for (const [nodeId, preview] of Object.entries(current)) {
                const node = settledNodes.find((item) => item.id === nodeId);
                if (preview.scope === mediaScope && node && (node.type === "audio" ? node.metadata?.audioTaskId : node.metadata?.videoTaskId) === preview.taskId && node.metadata?.generationRunId === preview.runId) next[nodeId] = preview;
                else changed = true;
            }
            return changed ? next : current;
        });
    }, [mediaScope, settledNodes]);

    const overview = isCanvasOverviewScale(viewport.k);
    const outline = isCanvasOutlineScale(viewport.k, touchMode);
    const previousOverview = useRef(overview);
    useEffect(() => {
        if (overview !== previousOverview.current || (overviewNodeId && !visibleNodes.some((node) => node.id === overviewNodeId))) setOverviewNodeId(null);
        previousOverview.current = overview;
    }, [overview, overviewNodeId, visibleNodes]);
    useEffect(() => setOverviewNodeId(null), [mediaScope]);

    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const hideConnections = useCanvasPreferencesStore((state) => state.hideConnections);
    const connectionIndex = useMemo(() => indexCanvasConnections(connections), [connections]);
    const selectedRouteIds = useMemo(() => hideConnections ? canvasSelectedRoutes(connectionIndex, selectedNodeIds) : null, [hideConnections, connectionIndex, selectedNodeIds]);
    const visibleConnections = useMemo(() => {
        if (outline) return [];
        const width = size.width || containerRef.current?.clientWidth || 1280;
        const height = size.height || containerRef.current?.clientHeight || 800;
        return connections.filter((connection) => {
            if (selectedRouteIds && !selectedRouteIds.has(connection.id)) return false;
            const from = nodeById.get(connection.fromNodeId);
            const to = nodeById.get(connection.toNodeId);
            return Boolean(from && to && connectionIntersectsViewport(from, to, viewport, width, height));
        });
    }, [connections, nodeById, outline, selectedRouteIds, size.height, size.width, viewport]);

    const singleSelectedNodeId = selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null;
    const toolbarNode = singleSelectedNodeId ? nodeById.get(singleSelectedNodeId) || null : null;
    const contextMenuNode = contextMenu?.type === "node" ? nodeById.get(contextMenu.nodeId) || null : null;
    useCanvasPreviewRetention(settledNodes, mediaScope, isSpatialGestureActive);

    const hasMultipleSelectedNodes = selectedNodeIds.size > 1;
    const selectedNodes = useMemo(() => nodes.filter((node) => selectedNodeIds.has(node.id)), [nodes, selectedNodeIds]);
    const canStartBatchConnection = useMemo(() => selectedNodes.some(isBatchSourceEligible), [isBatchSourceEligible, nodeRegistryVersion, selectedNodes]);
    const batchConnectionSourceIds = useMemo(() => selectedNodes.map((node) => node.id), [selectedNodes]);
    const canGroupSelection = canGroupSelectedNodes(selectedNodeIds, nodes);
    const canUngroupSelection = canUngroupSelectedNodes(selectedNodeIds, nodes);
    const activeNodeId = hasMultipleSelectedNodes ? null : hoveredNodeId || (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
    const groupChildCountById = useMemo(() => {
        const map = new Map<string, number>();
        nodes.forEach((node) => {
            const groupId = node.metadata?.groupId;
            if (groupId) map.set(groupId, (map.get(groupId) || 0) + 1);
        });
        return map;
    }, [nodes]);
    const relatedHighlight = useMemo(() => {
        const nodeIds = new Set<string>();
        const connectionIds = new Set<string>();

        if (!activeNodeId) return { nodeIds, connectionIds };

        const addNode = (nodeId: string) => {
            nodeIds.add(nodeId);
            if (nodeById.get(nodeId)?.type === CanvasNodeType.Group) nodes.forEach((node) => node.metadata?.groupId === nodeId && nodeIds.add(node.id));
        };
        addNode(activeNodeId);
        connections.forEach((connection) => {
            if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
            connectionIds.add(connection.id);
            addNode(connection.fromNodeId);
            addNode(connection.toNodeId);
        });

        return { nodeIds, connectionIds };
    }, [activeNodeId, connections, nodeById, nodes]);

    const selectMentionReferences = useMemo(createCanvasMentionReferenceSelector, [pageScope]);
    const getMentionReferences = useMemo(() => selectMentionReferences(nodes, connections, {
        language: i18n.resolvedLanguage,
        registryVersion: nodeRegistryVersion,
    }), [connections, i18n.resolvedLanguage, nodeRegistryVersion, nodes, selectMentionReferences]);
    const getCanvasReferenceCatalog = useCallback(
        () => buildCanvasResourceReferences(nodesRef.current),
        [nodesRef],
    );
    const connectedNodesByNodeId = useMemo(() => {
        const map = new Map<string, CanvasNodeData[]>();
        connections.forEach((connection) => {
            const source = nodeById.get(connection.fromNodeId);
            if (!source) return;
            const connected = map.get(connection.toNodeId);
            if (connected) connected.push(source);
            else map.set(connection.toNodeId, [source]);
        });
        return map;
    }, [connections, nodeById]);
    const referenceConnectedNodeIds = useMemo(
        () =>
            new Set(
                [
                    referencePickerNodeId,
                    ...(referencePickerNodeId
                        ? connectedNodesByNodeId.get(referencePickerNodeId)?.flatMap((node) => (node.type === CanvasNodeType.Group ? [node.id, ...getGroupResourceNodes(node.id, nodes).map((child) => child.id)] : [node.id])) || []
                        : []),
                ].filter((id): id is string => Boolean(id)),
            ),
        [connectedNodesByNodeId, nodes, referencePickerNodeId],
    );
    const { applyAgentOps } = useAgentBridge({
        projectId,
        pageScope,
        title: currentProject?.title,
        nodes,
        connections,
        selectedNodeIds,
        viewport,
        nodesRef,
        connectionsRef,
        selectedNodeIdsRef,
        viewportRef,
        generateNodeRef,
        commitDocument: (next) => documentEditor.command(() => { setNodes(next.nodes); setConnections(next.connections); }, "agent"),
        setSelectedNodeIds,
        setSelectedConnectionId,
        setViewport: setAgentViewport,
        setContextMenu,
        interactionActive: isSpatialGestureActive,
    });

    const { pluginHost, renderPluginPanel, buildNodeToolbarItems } = usePluginHost({
        mediaScope,
        mediaOperations,
        pageScope,
        effectiveConfig,
        isAiConfigReady,
        theme,
        nodesRef,
        connectionsRef,
        viewportRef,
        setNodes,
        setDialogNodeId,
        applyAgentOps,
    });
    const {
        createNode,
        deleteNodes,
        groupSelection,
        ungroupSelection,
        previewGroupColor,
        startGroupColorSession,
        endGroupColorSession,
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
    } = useCanvasNodeOperations({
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
    });

    const resetViewport = useCallback(() => {
        focusTransition.cancel();
        const project = useCanvasStore.getState().openProject(projectId);
        const recentNode = resolveCanvasRecentEditedNode(nodesRef.current, project?.recentEditedNodeIds || []);
        const preferred = recentNode
            ? canvasWorkViewportForNode(recentNode, size)
            : ensureCanvasNodeVisible(nodesRef.current, size, viewportRef.current);
        setViewport(preferred, "reset");
        setContextMenu(null);
    }, [projectId, size, setViewport, focusTransition.cancel, nodesRef]);

    const focusNode = useCallback(
        (nodeId: string, panelWidth = 0) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node) return;
            const target = canvasWorkViewportForNode(node, { ...size, width: Math.max(240, size.width - panelWidth) });
            setSelectedNodeIds(new Set([nodeId]));
            setSelectedConnectionId(null);
            setContextMenu(null);

            focusTransition.start(target);
        },
        [size, focusTransition.start, nodesRef],
    );

    const returnToWorkPosition = useCallback(() => {
        const project = useCanvasStore.getState().openProject(projectId);
        const recentNode = resolveCanvasRecentEditedNode(nodesRef.current, project?.recentEditedNodeIds || []);
        if (recentNode) focusNode(recentNode.id);
        else resetViewport();
        blankViewportPromptDismissedRef.current = false;
        setBlankViewportPromptVisible(false);
    }, [focusNode, nodesRef, projectId, resetViewport]);

    const setZoomScale = useCallback(
        (scale: number) => {
            const nextScale = clampCanvasScale(scale, canvasMinScale);
            setViewport((prev) => ({
                x: size.width / 2 - ((size.width / 2 - prev.x) / prev.k) * nextScale,
                y: size.height / 2 - ((size.height / 2 - prev.y) / prev.k) * nextScale,
                k: nextScale,
            }), "zoom");
            setContextMenu(null);
        },
        [size.height, size.width, canvasMinScale, setViewport],
    );

    const stepHistory = useCallback((direction: "undo" | "redo", promptNodeId?: string) => {
        const input = historyInputRef.current;
        if (input) {
            documentEditor.end(input);
            historyInputRef.current = null;
        }
        const current = documentEditor.read();
        const records = getLoadedGenerationRecords();
        const stepped = documentEditor.step(direction, (target) => reconcileCanvasTaskFacts({ projectId, target, current, records }).entry);
        if (!stepped) {
            queueMicrotask(() => {
                if (!projectActiveRef.current || !editorAccess.canEditLocally()) return;
                if (input?.isConnected && document.activeElement === input) {
                    historyInputRef.current = input;
                    documentEditor.begin(input);
                }
            });
            return { stepped: false };
        }
        nodesRef.current = documentEditor.read().nodes;
        connectionsRef.current = documentEditor.read().connections;
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        queueMicrotask(() => {
            if (!projectActiveRef.current || !editorAccess.canEditLocally()) return;
            if (input?.isConnected && document.activeElement === input) {
                historyInputRef.current = input;
                documentEditor.begin(input);
            }
            for (const node of nodesRef.current) {
                if (hasResumableVideoTask(node)) void pollVideoNodeTask(node, true);
                else if (hasResumableImageTask(node) || hasResumableAudioTask(node)) void resumeMediaTaskRef.current?.(node);
            }
        });
        const targetNode = promptNodeId ? documentEditor.read().nodes.find((node) => node.id === promptNodeId) : undefined;
        const targetProjection = targetNode ? canvasNodePromptProjection(targetNode) : undefined;
        return {
            stepped: true,
            targetDocument: targetProjection?.document ?? (targetProjection ? createCanvasPromptDocument(targetProjection.value) : undefined),
        };
    }, [connectionsRef, documentEditor, editorAccess, nodesRef, pollVideoNodeTask, projectId]);
    const undoCanvas = useCallback(() => stepHistory("undo"), [stepHistory]);
    const redoCanvas = useCallback(() => stepHistory("redo"), [stepHistory]);

    const {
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
    } = useCanvasDragAndSelection({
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
    });

    useCanvasKeyboardShortcuts({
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
    });

    const waitForSpatialGestureEnd = useCallback((signal: AbortSignal) => new Promise<void>((resolve, reject) => {
        let unsubscribe = () => {};
        const check = () => {
            if (!signal.aborted && (nodeDraggingRef.current || resizeSession.current)) return;
            unsubscribe();
            signal.removeEventListener("abort", check);
            if (signal.aborted) reject(signal.reason);
            else resolve();
        };
        unsubscribe = documentEditor.subscribe(check);
        signal.addEventListener("abort", check, { once: true });
        check();
    }), [documentEditor, resizeSession]);

    const runLocalImageTool = useMemo(() => createCanvasLocalImageTools({ projectId, scope: mediaScope, signal: pageScope.signal, canEdit: editorAccess.canEdit, editor: documentEditor, waitForCommit: waitForSpatialGestureEnd }), [projectId, pageScope, editorAccess.canEdit, documentEditor, mediaScope, waitForSpatialGestureEnd]);

    const commitImportedFiles = useCallback((entries: PreparedCanvasImport[], position: Position, source: CanvasNodeData | undefined, gap: number, previousState?: CanvasImportPlacementState, referenceTarget?: CanvasNodeData) => {
        let committedState: CanvasImportPlacementState | undefined;
        let didCommit = false;
        try {
            documentEditor.command(() => {
                entries.forEach(({ operation }) => operation.assertActive());
                const currentNodes = documentEditor.read().nodes;
                if (referenceTarget && !currentNodes.some((node) => node.id === referenceTarget.id && node.type === referenceTarget.type)) throw new DOMException("参考目标已移除", "AbortError");
                const currentSource = source ? currentNodes.find((node) => node.id === source.id) : undefined;
                const livePrevious = resolveCanvasImportPlacementState(currentNodes, previousState);
                const imported = entries.map(({ index, apply, operation }) => {
                    let node: CanvasNodeData | undefined;
                    operation.commit(() => {
                        const current = index === 0 ? currentSource : undefined;
                        node = apply(position, current);
                    });
                    return node!;
                });
                const placement = placeCanvasImportedNodes(imported, {
                    origin: position,
                    gap,
                    sourceId: source?.id,
                    sourcePlaceholder: currentSource,
                    previousBounds: livePrevious?.bounds,
                });
                const trackedIds = new Set([
                    ...(livePrevious?.nodeIds || []),
                    ...placement.nodes.map((node) => node.id),
                    ...(currentSource ? [currentSource.id] : []),
                ]);
                if (placement.bounds) committedState = { bounds: placement.bounds, nodeIds: [...trackedIds] };
                primeCanvasUploadNodes(mediaScope, placement.nodes);
                if (referenceTarget) {
                    const sourceNodes = [...currentNodes, ...placement.nodes];
                    const validation = validateVideoEditConnectionSources(referenceTarget.id, placement.nodes.map((node) => node.id), sourceNodes);
                    const existingConnections = documentEditor.read().connections;
                    const candidates = [...existingConnections, ...validation.acceptedSourceNodeIds.map((fromNodeId) => ({ id: nanoid(), fromNodeId, toNodeId: referenceTarget.id }))];
                    const plan = planMaterialAwareConnection({ targetNodeId: referenceTarget.id, candidateConnections: candidates, sourceNodes, existingConnections });
                    if (plan.ok) {
                        setConnections(candidates);
                        if (plan.patch) setNodes((nodes) => nodes.map((node) => node.id === referenceTarget.id ? applyNodeConfigPatch(node, plan.patch!) : node));
                        if (validation.acceptedSourceNodeIds.length) setReferencePickerNodeId((current) => current === referenceTarget.id ? null : current);
                    }
                    const warnings = [...validation.messages, ...(!plan.ok ? [plan.message] : [])];
                    if (warnings.length) message.warning(`素材已上传，部分参考未能加入：${warnings.join("；")}`);
                }
                setNodes((prev) => {
                    const replacement = source ? placement.nodes.find((node) => node.id === source.id) : undefined;
                    const additions = replacement ? placement.nodes.filter((node) => node !== replacement) : placement.nodes;
                    const next = replacement
                        ? prev.map((item) => item.id === replacement.id ? replacement : item)
                        : prev;
                    return additions.length ? [...next, ...additions] : next;
                });
                didCommit = true;
            });
        } catch (error) {
            if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
        }
        return didCommit && committedState ? committedState : false;
    }, [documentEditor, setNodes, setConnections, mediaScope, message, planMaterialAwareConnection, validateVideoEditConnectionSources]);
    const canImportFiles = useCallback(async () => !(await blockNewAccountMediaRequest(false)), [blockNewAccountMediaRequest]);
    const fileImports = useCanvasFileImports({
        projectId, userId: accountId, operations: mediaOperations, signal: pageScope.signal, placementGap: nodeArrangementGap,
        beforeRun: canImportFiles, waitForCommit: waitForSpatialGestureEnd, commit: commitImportedFiles,
    });
    const importCanvasFiles = fileImports.start;
    const createImageFileNode = useCallback(async (file: File, position: Position, signal?: AbortSignal) => {
        return importCanvasFiles([file], position, undefined, signal);
    }, [importCanvasFiles]);

    const createTextNodeFromClipboard = useCallback(
        async (text: string, position: Position, signal?: AbortSignal) => {
            const trimmed = text.trim();
            if (!trimmed) return false;
            const operation = mediaOperations.begin(undefined, signal);
            const selection = selectedNodeIdsRef.current;
            const interactionRevision = interactionRevisionRef.current;
            try {
                operation.assertActive();
                const node = {
                    ...createCanvasNode(CanvasNodeType.Text, position, { content: trimmed, status: NODE_STATUS_SUCCESS }),
                    title: trimmed.slice(0, 32) || t("canvas.projectPage.clipboardText"),
                };

                const historyRecord = await recordDurableOutput({ status: "success", kind: "text", origin: "upload", source: "canvas-upload", resultIdentity: `canvas-text:${projectId}:${node.id}`, title: node.title, text: trimmed });
                if (historyRecord) node.metadata = { ...node.metadata, generationHistoryRecordId: historyRecord.id, generationHistoryText: trimmed };
                await waitForSpatialGestureEnd(operation.signal);
                operation.commit(() => documentEditor.command(() => setNodes((prev) => [...prev, node])));
                if (selectedNodeIdsRef.current === selection && interactionRevisionRef.current === interactionRevision) {
                    setSelectedNodeIds(new Set([node.id]));
                    setSelectedConnectionId(null);
                    setContextMenu(null);
                    setDialogNodeId(node.id);
                }
                return true;
            } catch (error) {
                if (operation.signal.aborted) return false;
                throw error;
            } finally { operation.dispose(); }
        },
        [documentEditor, mediaOperations, waitForSpatialGestureEnd, projectId, setNodes, t],
    );

    const { writeNodeClipboard } = useCanvasClipboard({
        ownerId: accountId, projectId, containerRef, screenToCanvas, getCanvasCenter, copyNodes: copySelectedNodes, pasteNodes: pasteCopiedNodes,
        waitForPaste: waitForSpatialGestureEnd, importImage: createImageFileNode, importText: createTextNodeFromClipboard,
        onError: (error) => message.error(canvasClipboardFailureMessage(error)),
    });

    const copyNodeTemplate = useCallback(async (nodeId: string) => {
        const source = nodesRef.current.find((node) => node.id === nodeId);
        if (!source) return;
        try {
            await writeNodeClipboard({ nodes: [cloneCanvasNodeForClipboard(source)], connections: [] });
            useCanvasUiStore.getState().setCanvasClipboard({ nodes: [cloneCanvasNodeForClipboard(source)], connections: [] });
            message.success("节点已复制，按 Ctrl+V 粘贴");
        } catch { message.error("无法写入剪贴板，请选中节点后按 Ctrl+C"); }
    }, [message, nodesRef, writeNodeClipboard]);

    const copyNodeImage = useCallback(async (nodeId: string) => {
        const source = nodesRef.current.find((node) => node.id === nodeId);
        if (!source?.metadata?.storageKey && !source?.metadata?.content) return;
        try {
            await writeNodeClipboard({ nodes: [createCanvasImageClipboardNode(source)], connections: [] });
            if (!pageScope.signal.aborted) {
                useCanvasUiStore.getState().setCanvasClipboard(null);
                message.success("图片已复制");
            }
        } catch { if (!pageScope.signal.aborted) message.error("复制失败，请稍后重试"); }
    }, [writeNodeClipboard, message, nodesRef, pageScope]);

    const imageCopySession = useMemo(() => createCanvasImageCopySession(pageScope.signal, mediaScope, projectId), [pageScope, mediaScope, projectId]);
    useEffect(() => {
        const clear = () => clearCanvasOriginalCache(mediaScope);
        pageScope.signal.addEventListener("abort", clear, { once: true });
        const unsubscribe = editorAccess.subscribeInvalidation(clear);
        return () => { pageScope.signal.removeEventListener("abort", clear); unsubscribe(); clear(); };
    }, [pageScope, mediaScope, editorAccess.subscribeInvalidation]);
    const copyNodeImageExternal = useCallback(async (nodeId: string) => {
        const metadata = nodesRef.current.find((node) => node.id === nodeId)?.metadata;
        if (!metadata?.storageKey && !metadata?.content) return;
        const operation = imageCopySession.copy(metadata);
        if (!operation) return;
        const close = message.loading("正在复制…", 0);
        pageScope.signal.addEventListener("abort", close, { once: true });
        const outcome = await operation.finally(() => {
            pageScope.signal.removeEventListener("abort", close);
            close();
        });
        if (pageScope.signal.aborted) return;
        if (outcome === "copied") {
            useCanvasUiStore.getState().setCanvasClipboard(null);
            message.success("已复制到剪贴板");
        } else message.error(canvasImageCopyFailureMessage(outcome, metadata.mimeType));
    }, [imageCopySession, message, nodesRef, pageScope]);

    const handleNodeResize = useCallback((nodeId: string, width: number, height: number, position?: Position, intent?: CanvasSnapResizeIntent) => {
        const moving = nodesRef.current.find((node) => node.id === nodeId);
        const snapped = nodeSnapEnabled && intent && moving && moving.type !== CanvasNodeType.Group
            ? snapCanvasNodeResize(
                { x: position?.x ?? moving.position.x, y: position?.y ?? moving.position.y, width, height },
                intent.origin, intent.corner, intent,
                resizeSnapTargetsRef.current, viewportRef.current.k, resizeSnapLockRef.current,
            )
            : null;
        resizeSnapLockRef.current = snapped?.lock || {};
        const nextGuides = snapped?.guides || [];
        setSnapGuides((current) => sameSnapGuides(current, nextGuides) ? current : nextGuides);
        const rect = snapped?.rect;
        setNodes((prev) => prev.map((node) => node.id === nodeId ? { ...node, width: rect?.width ?? width, height: rect?.height ?? height, position: rect ? { x: rect.x, y: rect.y } : position || node.position } : node));
    }, [nodeSnapEnabled, nodesRef, setNodes]);

    const handleNodeResizeStart = useCallback((nodeId: string) => {
        resizeSnapLockRef.current = {};
        const moving = nodeSnapEnabled ? nodesRef.current.find((node) => node.id === nodeId && node.type !== CanvasNodeType.Group) : undefined;
        resizeSnapTargetsRef.current = moving ? canvasNodeSnapTargets(moving, nodesRef.current) : [];
        setSnapGuides([]);
        documentEditor.begin("resize");
        setIsNodeResizing(true);
    }, [documentEditor, nodeSnapEnabled, nodesRef]);
    const handleNodeResizeEnd = useCallback((_nodeId: string, reason?: "complete" | "cancel" | "blur") => {
        resizeSnapLockRef.current = {};
        resizeSnapTargetsRef.current = [];
        setSnapGuides([]);
        documentEditor.end("resize", reason === "cancel");
        setIsNodeResizing(false);
    }, [documentEditor]);

    const toggleNodeFreeResize = useCallback((nodeId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                const freeResize = !node.metadata?.freeResize;
                if (freeResize || node.type !== CanvasNodeType.Image) return { ...node, metadata: { ...node.metadata, freeResize } };
                const ratio = (node.metadata?.naturalWidth || node.width) / (node.metadata?.naturalHeight || node.height || 1);
                const height = node.width / ratio;
                return { ...node, height, position: { x: node.position.x, y: node.position.y + node.height / 2 - height / 2 }, metadata: { ...node.metadata, freeResize } };
            }),
        );
    }, [setNodes]);

    const handleNodeContentChange = useCallback((nodeId: string, content: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, content, texts: node.metadata?.texts?.map((text) => (text.id === node.metadata?.primaryTextId ? { ...text, content } : text)) } } : node)));
    }, [setNodes]);

    const handleNodeTitleChange = useCallback((nodeId: string, title: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, title } : node)));
    }, [setNodes]);

    const toggleBatchExpanded = useCallback((nodeId: string) => {
        setExpandedBatchNodeIds((current) => {
            const next = new Set(current);
            if (next.has(nodeId)) next.delete(nodeId);
            else next.add(nodeId);
            return next;
        });
    }, []);

    const setBatchPrimary = useCallback((nodeId: string, itemId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                if (node.type === CanvasNodeType.Text) {
                    const primary = selectCanvasTextPrimary(node.metadata?.texts, itemId);
                    return primary ? { ...node, metadata: { ...node.metadata, ...primary } } : node;
                }
                const image = node.metadata?.images?.find((item) => item.id === itemId);
                if (!image || (!image.content && !image.storageKey)) return node;
                const edge = Math.max(node.width, node.height);
                const nextSize = node.metadata?.freeResize ? { width: node.width, height: node.height } : fitNodeSize(image.naturalWidth || node.width, image.naturalHeight || node.height, edge, edge);
                return {
                    ...node,
                    position: { x: node.position.x + node.width / 2 - nextSize.width / 2, y: node.position.y + node.height / 2 - nextSize.height / 2 },
                    ...nextSize,
                    metadata: {
                        ...node.metadata,
                        content: image.content,
                        storageKey: image.storageKey,
                        naturalWidth: image.naturalWidth,
                        naturalHeight: image.naturalHeight,
                        bytes: image.bytes,
                        mimeType: image.mimeType,
                        primaryImageId: image.id,
                    },
                };
            }),
        );
    }, [setNodes]);

    const {
        preserveNodeHistory,
        selectNodeHistoryResult,
        deleteGenerationCard,
        renderNodeHistory,
    } = useCanvasHistoryAndCards({
        projectId,
        accountId,
        mediaScope,
        pageSignal: pageScope.signal,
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
    });

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string, document?: CanvasPromptDocument) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, { prompt, promptDocument: document }) : node)));
    }, [setNodes]);

    const applyVideoEditCleanup = useCallback((targetNodeId: string, nextNodes: CanvasNodeData[], currentConnections: CanvasConnection[], cleanup: ReturnType<typeof planCanvasVideoEditConnectionCleanup> | null) => {
        const removedReferenceNodeIds = new Set(cleanup?.removedReferenceNodeIds || []);
        setNodes(nextNodes.map((node) => {
            if (node.id !== targetNodeId || !removedReferenceNodeIds.size) return node;
            const projection = canvasNodePromptProjection(node);
            if (!projection.document) return node;
            const promptDocument = removeCanvasPromptReferences(projection.document, removedReferenceNodeIds);
            return promptDocument === projection.document ? node : applyNodeConfigPatch(node, canvasNodePromptEditPatch(node, {
                value: projectCanvasPromptDocument(promptDocument),
                document: promptDocument,
            }));
        }));
        if (cleanup && cleanup.connections !== currentConnections) setConnections(cleanup.connections);
        if (cleanup?.messages.length) {
            const [firstNotice] = cleanup.messages;
            const suffix = cleanup.messages.length > 1 ? `另有 ${cleanup.messages.length - 1} 条不符合要求的连线也已断开。` : "";
            message.warning(`${firstNotice}${suffix}`);
        }
    }, [message, setConnections, setNodes]);

    const handleNodeSettingsChange = useCallback((nodeId: string, patch: Partial<NonNullable<CanvasNodeData["metadata"]>>) => {
        const current = documentEditor.read();
        const currentNode = current.nodes.find((node) => node.id === nodeId);
        if (!currentNode || !editorAccess.canEdit()) return false;
        if (currentNode.type === CanvasNodeType.Audio && isAudioSourceSelection(patch)) {
            const plan = planAudioLibrarySelection(nodeId, current.nodes, current.connections, patch);
            if (!plan.ok) { message.info(plan.message); return false; }
            let nextNode = applyNodeConfigPatch(currentNode, plan.patch);
            const projection = canvasNodePromptProjection(nextNode);
            if (projection.document && plan.removedNodeIds.size) {
                const document = removeCanvasPromptReferences(projection.document, plan.removedNodeIds);
                nextNode = applyNodeConfigPatch(nextNode, canvasNodePromptEditPatch(nextNode, { value: projectCanvasPromptDocument(document), document }));
            }
            const nextNodes = current.nodes.map((node) => node.id === nodeId ? nextNode : node);
            setNodes(nextNodes);
            setConnections(plan.connections);
            return true;
        }
        const nextNode = applyNodeConfigPatch(currentNode, patch);
        const nextNodes = current.nodes.map((node) => node.id === nodeId ? nextNode : node);
        const shouldCheckVideoEdit = patch.videoMode !== undefined || patch.model !== undefined || patch.videoVariantId !== undefined;
        const limit = shouldCheckVideoEdit ? getVideoEditDurationLimit(nodeId, nextNodes) : null;
        const cleanup = limit ? planCanvasVideoEditConnectionCleanup({ nodes: nextNodes, connections: current.connections, targetNodeId: nodeId, limit }) : null;
        applyVideoEditCleanup(nodeId, nextNodes, current.connections, cleanup);
        return true;
    }, [applyVideoEditCleanup, documentEditor, editorAccess, getVideoEditDurationLimit, message, setConnections, setNodes]);

    const handleReferenceVideoDurationsResolved = useCallback((targetNodeId: string, durations: Array<{ nodeId: string; durationMs: number }>) => {
        const current = documentEditor.read();
        const durationByNodeId = new Map(durations.map((item) => [item.nodeId, item.durationMs]));
        const nextNodes = current.nodes.map((node) => {
            const durationMs = durationByNodeId.get(node.id);
            return durationMs && (!node.metadata?.durationMs || node.metadata.durationMs <= 0)
                ? { ...node, metadata: { ...node.metadata, durationMs } }
                : node;
        });
        if (nextNodes.every((node, index) => node === current.nodes[index])) return;
        const limit = getVideoEditDurationLimit(targetNodeId, nextNodes);
        const cleanup = limit ? planCanvasVideoEditConnectionCleanup({ nodes: nextNodes, connections: current.connections, targetNodeId, limit }) : null;
        documentEditor.command(() => applyVideoEditCleanup(targetNodeId, nextNodes, current.connections, cleanup));
    }, [applyVideoEditCleanup, documentEditor, getVideoEditDurationLimit]);

    const commitDiscretePromptEdit = useCallback((edit: () => void) => {
        documentEditor.command(edit);
    }, [documentEditor]);

    const downloadTasks = useMemo(() => cloudProjectId ? { scope: mediaScope, projectId: cloudProjectId, previews: transientMediaByNode, imagePreviews: transientImageByNode } : undefined, [cloudProjectId, mediaScope, transientMediaByNode, transientImageByNode]);
    const { download: downloadCanvasMedia, pendingNodeIds: downloadingNodeIds } = useCanvasMediaDownload(mediaScope, pageScope.signal, nodes, connections, undefined, downloadTasks);
    const toolbarNodeCanDownload = useMemo(() => Boolean(toolbarNode && resolveCanvasDownloadableMedia(nodes, connections, new Set([toolbarNode.id]), downloadTasks).entries.length), [nodes, connections, toolbarNode, downloadTasks]);
    const selectedNodesCanDownload = useMemo(() => hasMultipleSelectedNodes && resolveCanvasDownloadableMedia(nodes, connections, selectedNodeIds, downloadTasks).entries.length > 0, [nodes, connections, selectedNodeIds, hasMultipleSelectedNodes, downloadTasks]);

    const saveNodeAsset = useCanvasNodeAssets(prepareTextHistoryLink);

    const {
        createImageReversePromptNodes,
        cropImageNode,
        annotateImageNode,
        splitImageNode,
        submitLocalImageEdit,
        upscaleImageNode,
        generateAngleNode,
    } = useCanvasLocalImageActions({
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
    });

    const handleFontSizeChange = useCallback((nodeId: string, fontSize: number) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
    }, [setNodes]);

    const handleImageInputChange = useCallback(async (input: HTMLInputElement) => {
        const files = Array.from(input.files || []).filter(isImportableCanvasMediaFile);
        if (!files.length) { uploadTargetRef.current = null; input.value = ""; return; }
        if (fileInputBusyRef.current) return;
        const target = uploadTargetRef.current;
        const selectedFiles = input.files;
        const source = target?.nodeId ? documentEditor.read().nodes.find((node) => node.id === target.nodeId) : undefined;
        const referenceTarget = target?.referenceNodeId ? documentEditor.read().nodes.find((node) => node.id === target.referenceNodeId) : undefined;
        if ((target?.nodeId && !source) || (target?.referenceNodeId && !referenceTarget)) { input.value = ""; uploadTargetRef.current = null; return; }
        const rect = containerRef.current?.getBoundingClientRect();
        const position = target?.position || (referenceTarget ? { x: referenceTarget.position.x - NODE_DEFAULT_SIZE.image.width / 2 - nodeArrangementGap, y: referenceTarget.position.y + NODE_DEFAULT_SIZE.image.height / 2 } : screenToCanvas((rect?.left || 0) + size.width / 2, (rect?.top || 0) + size.height / 2));
        fileInputBusyRef.current = true;
        try {
            await importCanvasFiles(files, position, source, undefined, referenceTarget);
            if (uploadTargetRef.current === target && input.files === selectedFiles) {
                uploadTargetRef.current = null;
                input.value = "";
            }
        } finally {
            fileInputBusyRef.current = false;
        }
    }, [documentEditor, importCanvasFiles, screenToCanvas, size.height, size.width, nodeArrangementGap]);

    const handleUploadRequest = useCallback((nodeId?: string, position?: Position, referenceNodeId?: string) => {
        const input = imageInputRef.current;
        if (!input || fileInputBusyRef.current) return;
        uploadTargetRef.current = { nodeId, position, referenceNodeId };
        if (nodeId) setReferencePickerNodeId((current) => current === nodeId ? null : current);
        input.value = "";
        input.click();
    }, []);
    const handleDrop = useCallback(async (event: ReactDragEvent<HTMLDivElement>) => {
        event.preventDefault();
        const files = Array.from(event.dataTransfer.files).filter(isImportableCanvasMediaFile);
        if (files.length) await importCanvasFiles(files, screenToCanvas(event.clientX, event.clientY));
    }, [importCanvasFiles, screenToCanvas]);
    const handlePromptPasteFiles = useCallback(async (nodeId: string, files: File[]) => {
        const mediaFiles = files.filter(isImportableCanvasMediaFile);
        if (!mediaFiles.length) return;
        const target = documentEditor.read().nodes.find((node) => node.id === nodeId);
        if (!target) {
            await importCanvasFiles(mediaFiles, getCanvasCenter());
            return;
        }
        if (target.type === CanvasNodeType.Text) {
            await importCanvasFiles(mediaFiles, { x: target.position.x + target.width + nodeArrangementGap + NODE_DEFAULT_SIZE.image.width / 2, y: target.position.y + NODE_DEFAULT_SIZE.image.height / 2 });
            return;
        }
        const position = { x: target.position.x - NODE_DEFAULT_SIZE.image.width / 2 - nodeArrangementGap, y: target.position.y + NODE_DEFAULT_SIZE.image.height / 2 };
        await importCanvasFiles(mediaFiles, position, undefined, undefined, target);
    }, [documentEditor, getCanvasCenter, importCanvasFiles, nodeArrangementGap]);

    const preventCanvasContextMenu = useCallback((event: ReactMouseEvent) => {
        if (connectingParamsRef.current || batchConnectingRef.current || dragRef.current.gesture.phase !== "idle") {
            event.preventDefault();
            return;
        }
        if ((event.target as HTMLElement).closest("[data-node-id]")) return;
        event.preventDefault();
        const currentSelection = Array.from(selectedNodeIdsRef.current);
        const selected = nodesRef.current.filter((node) => selectedNodeIdsRef.current.has(node.id));
        if (currentSelection.length && selected.length) {
            const point = screenToCanvas(event.clientX, event.clientY);
            if (isPointWithinNodeBounds(point, selected)) {
                setContextMenu({ type: "selection", x: event.clientX, y: event.clientY, nodeIds: currentSelection });
                return;
            }
        }
        setContextMenu(null);
    }, [nodesRef, screenToCanvas]);

    const {
        handleGenerateNode,
        handleRetryNode,
        deleteBatchImage,
        retryBatchImage,
    } = useCanvasGenerationRunner({
        projectId,
        accountId,
        mediaScope,
        loadedProjectId,
        pageScope,
        editorAccess,
        documentEditor,
        setNodes,
        setConnections,
        nodesRef,
        connectionsRef,
        generationRequestsRef,
        imageDeliveryReceiptsRef,
        generateNodeRef,
        resumeMediaTaskRef,
        effectiveConfig,
        isAiConfigReady,
        blockNewAccountMediaRequest,
        preserveNodeHistory,
        observeTaskUpdate,
        delivery: generationDelivery,
        setTransientImageByNode,
        setExpandedBatchNodeIds,
        message,
        t,
    });

    const insertCanvasText = useCallback(
        (text: string, title?: string) => {
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const node = {
                ...createCanvasNode(CanvasNodeType.Text, center, { content: text, status: NODE_STATUS_SUCCESS }),
                title: title || text.slice(0, 32) || t("canvas.node.untitled"),
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
        },
        [screenToCanvas, setNodes, size.height, size.width, t],
    );

    const handleAssetInsert = useCallback(
        async (payload: InsertAssetPayload) => {
            if (!claimCanvasInsert(assetInsertPendingRef)) return;
            try {
                try {
                    const resource = await resolveCanvasInsertResource(payload);
                    if (resource.kind === "text") {
                        if (!resource.content.trim()) throw new Error("文字内容为空，无法插入画布");
                        insertCanvasText(resource.content, resource.title);
                        setAssetPickerOpen(false);
                        return;
                    }
                    const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
                    const id = `${resource.kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                    let naturalWidth = resource.naturalWidth;
                    let naturalHeight = resource.naturalHeight;
                    if (resource.kind === "image" && (!naturalWidth || !naturalHeight)) {
                        const probed = await readImageUrlMeta(resource.url).catch(() => null);
                        naturalWidth = probed?.width || NODE_DEFAULT_SIZE[CanvasNodeType.Image].width;
                        naturalHeight = probed?.height || NODE_DEFAULT_SIZE[CanvasNodeType.Image].height;
                    } else if (resource.kind === "video" && (!naturalWidth || !naturalHeight)) {
                        const probed = await readMediaMeta(resource.url, "video").catch(() => ({} as { width?: number; height?: number }));
                        naturalWidth = probed?.width || 1280;
                        naturalHeight = probed?.height || 720;
                    }
                    const nextSize = resource.kind === "audio"
                        ? NODE_DEFAULT_SIZE[CanvasNodeType.Audio]
                        : resource.kind === "video"
                          ? fitNodeSize(naturalWidth!, naturalHeight!, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT)
                          : fitNodeSize(naturalWidth!, naturalHeight!);
                    const node: CanvasNodeData = {
                        id,
                        type: resource.kind === "audio" ? CanvasNodeType.Audio : resource.kind === "video" ? CanvasNodeType.Video : CanvasNodeType.Image,
                        title: resource.title,
                        position: { x: center.x - nextSize.width / 2, y: center.y - nextSize.height / 2 },
                        ...nextSize,
                        metadata: {
                            content: durableMediaContent(resource.storageKey, resource.url),
                            storageKey: resource.storageKey,
                            generationHistoryRecordId: resource.generationHistoryRecordId,
                            status: NODE_STATUS_SUCCESS,
                            naturalWidth,
                            naturalHeight,
                            bytes: resource.bytes,
                            mimeType: resource.mimeType,
                            durationMs: resource.durationMs,
                        },
                    };
                    documentEditor.command(() => {
                        primeCanvasUploadNodes(mediaScope, [node]);
                        setNodes((prev) => [...prev, node]);
                    });
                    setSelectedNodeIds(new Set([id]));
                    setSelectedConnectionId(null);
                    setDialogNodeId(id);
                } catch (error) {
                    message.error(error instanceof Error ? error.message : "资源文件不可用，无法插入画布");
                    return;
                }
                setAssetPickerOpen(false);
            } finally {
                releaseCanvasInsert(assetInsertPendingRef);
            }
        },
        [documentEditor, insertCanvasText, mediaScope, message, screenToCanvas, setNodes, size.height, size.width],
    );

    const handleNodeHoverStart = useCallback((nodeId: string) => {
        if (nodeDraggingRef.current) return;
        setHoveredNodeId(nodeId);
    }, []);
    useEffect(() => {
        const stopOldScope = () => {
            const { activeNodeIds } = abortGenerationRequests(generationRequestsRef.current, () => true);
            if (projectActiveRef.current) setRunningNodeIds(activeNodeIds);
            imageDeliveryReceiptsRef.current.clear();
        };
        pageScope.signal.addEventListener("abort", stopOldScope, { once: true });
        return () => {
            pageScope.signal.removeEventListener("abort", stopOldScope);
            stopOldScope();
        };
    }, [pageScope]);

    const handleViewportChange = useCallback((next: ViewportTransform) => { setViewport(next, "gesture"); setContextMenu(null); }, [setViewport]);
    const handleCanvasPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => { if (!referencePickerNodeId) handleCanvasMouseDown(event); }, [referencePickerNodeId, handleCanvasMouseDown]);
    const selectConnection = useCallback((connectionId: string) => { setSelectedConnectionId(connectionId); selectedNodeIdsRef.current = new Set(); setSelectedNodeIds(new Set()); setContextMenu(null); }, []);
    const openConnectionMenuAt = useCallback((connectionId: string, point: Position) => {
        setSelectedConnectionId(connectionId);
        selectedNodeIdsRef.current = new Set();
        setSelectedNodeIds(new Set());
        setContextMenu({ type: "connection", x: point.x, y: point.y, connectionId });
    }, []);
    const openConnectionMenu = useCallback((event: ReactMouseEvent<SVGPathElement>, connectionId: string) => openConnectionMenuAt(connectionId, { x: event.clientX, y: event.clientY }), [openConnectionMenuAt]);
    const handleNodeHoverEnd = useCallback((nodeId: string) => {
        setHoveredNodeId((current) => (current === nodeId ? null : current));
    }, []);
    const handleNodeEditingFinished = useCallback((nodeId: string) => {
        const input = historyInputRef.current;
        if (input?.closest("[data-node-id]")?.getAttribute("data-node-id") !== nodeId) return;
        documentEditor.end(input);
        historyInputRef.current = null;
    }, [documentEditor]);
    const handleNodeTitleEditingChange = useCallback((nodeId: string, editing: boolean) => {
        setEditingTitleNodeId((current) => editing ? nodeId : current === nodeId ? null : current);
    }, []);
    const handleNodeViewImage = useCallback((node: CanvasNodeData, imageId?: string) => {
        const taskId = node.type === "audio" ? node.metadata?.audioTaskId : node.metadata?.videoTaskId;
        const taskContent = node.type === "video" ? canvasTaskVideoContentPath(node.metadata?.content) : undefined;
        setPreviewTaskMedia(taskContent && taskId && node.metadata?.generationRunId
            ? { nodeId: node.id, scope: mediaScope, taskId, runId: node.metadata.generationRunId, url: taskContent } : undefined);
        const video = document.querySelector<HTMLVideoElement>(`[data-node-id="${CSS.escape(node.id)}"] video`);
        const element = document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node.id)}"] [data-canvas-connection-content]`);
        const rect = element?.getBoundingClientRect();
        const cover = element?.querySelector<HTMLImageElement>(node.type === "video" ? "[data-video-cover] img, img" : "img");
        setPreviewOrigin(rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, poster: cover?.currentSrc || element?.querySelector<HTMLElement>("[data-video-poster]")?.dataset.previewSrc || video?.poster || undefined } : undefined);
        pauseOtherCanvasMedia();
        setPreviewNodeId(node.id);
        setPreviewImageId(imageId || null);
    }, [mediaScope]);
    const handleNodeRetry = useCallback(
        (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Text && (node.metadata?.textCount || 1) > 1) {
                void generateNodeRef.current?.(node.id, "text", node.metadata?.prompt || "", node.metadata?.promptDocument);
                return;
            }
            void handleRetryNode(node, undefined, true);
        },
        [handleRetryNode],
    );
    const openNodeMenuAt = useCallback((nodeId: string, point: Position) => {
        const nextSelected = selectedNodeIdsRef.current.has(nodeId) ? selectedNodeIdsRef.current : new Set([nodeId]);
        selectedNodeIdsRef.current = nextSelected;
        setSelectedNodeIds(nextSelected);
        setSelectedConnectionId(null);
        setContextMenu({ type: "node", x: point.x, y: point.y, nodeId });
    }, []);
    const handleNodeContextMenu = useCallback((event: ReactMouseEvent, nodeId: string) => {
        event.preventDefault();
        event.stopPropagation();
        const connectionId = resolveConnectionOnGroupSurface(nodeId, event.clientX, event.clientY);
        if (connectionId) {
            openConnectionMenuAt(connectionId, { x: event.clientX, y: event.clientY });
            return;
        }
        openNodeMenuAt(nodeId, { x: event.clientX, y: event.clientY });
    }, [openConnectionMenuAt, openNodeMenuAt, resolveConnectionOnGroupSurface]);

    const touchGestures = useMemo<CanvasTouchGestureHandlers>(() => ({
        onMultitouchChange: setIsPinching,
        enabled: !referencePickerNodeId,
        getSelectionSnapshot: () => ({ nodeIds: Array.from(selectedNodeIdsRef.current), panelNodeId: dialogNodeId }),
        restoreSelection: ({ nodeIds, panelNodeId }) => {
            const restored = new Set(nodeIds);
            selectedNodeIdsRef.current = restored;
            setSelectedNodeIds(restored);
            setDialogNodeId(panelNodeId);
        },
        isNodeSelected: (nodeId) => selectedNodeIdsRef.current.has(nodeId),
        resolveConnectionAtPoint: (point) => {
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect) return null;
            return findNearestCanvasConnection(visibleConnections, nodeById, viewportRef.current, { x: point.x - rect.left, y: point.y - rect.top });
        },
        selectNode: (nodeId) => {
            setOverviewNodeId(nodeId);
            setContextMenu(null);
            setHoveredNodeId(null);
            setSelectedConnectionId(null);
            selectNodeByEvent({ shiftKey: false, metaKey: false, ctrlKey: false }, nodeId);
        },
        tapNode: (nodeId) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node || node.type === CanvasNodeType.Group) return;
            if (getNodeDefinition(node.type)?.hidePanel) setDialogNodeId(null);
            else setDialogNodeId(nodeId);
        },
        deselectCanvas,
        selectConnection,
        startSelection: (start, point) => {
            startCanvasSelection(start.x, start.y);
            updateCanvasSelection(point.x, point.y);
        },
        updateSelection: (point) => updateCanvasSelection(point.x, point.y),
        endSelection: (point) => {
            updateCanvasSelection(point.x, point.y);
            finishCanvasSelection();
        },
        cancelSelection: cancelCanvasSelection,
        startNodeDrag: (nodeId, start, point) => {
            startNodeDrag(nodeId, start.x, start.y, new Set(selectedNodeIdsRef.current));
            updateNodeDrag(point.x, point.y);
        },
        updateNodeDrag: (point) => { updateNodeDrag(point.x, point.y); },
        endNodeDrag: (point) => finishNodeDrag(point.x, point.y),
        cancelNodeDrag: () => finishNodeDrag(undefined, undefined, true),
        startConnection: (nodeId, handleType, point) => startConnectionDrag(point.x, point.y, nodeId, handleType),
        updateConnection: (point) => updateConnectionDrag(point.x, point.y),
        endConnection: (point) => finishConnectionDrag(point.x, point.y),
        cancelConnection: cancelPendingConnectionCreate,
        openNodeMenu: openNodeMenuAt,
        openConnectionMenu: openConnectionMenuAt,
    }), [cancelCanvasSelection, cancelPendingConnectionCreate, deselectCanvas, dialogNodeId, finishCanvasSelection, finishConnectionDrag, finishNodeDrag, nodeById, nodesRef, openConnectionMenuAt, openNodeMenuAt, referencePickerNodeId, selectConnection, selectNodeByEvent, startCanvasSelection, startConnectionDrag, startNodeDrag, updateCanvasSelection, updateConnectionDrag, updateNodeDrag, visibleConnections]);

    const renderNodePanel = useCallback(
        (panelNode: CanvasNodeData) =>
            getNodeDefinition(panelNode.type)?.Panel ? (
                renderPluginPanel(panelNode)
            ) : (
                <CanvasNodePromptPanel
                    mediaScope={mediaScope}
                    key={panelNode.id}
                    onRegisterCommit={registerPromptCommit}
                    suspended={touchMode && referencePickerNodeId === panelNode.id}
                    node={panelNode}
                    nodes={nodes}
                    isRunning={runningNodeIds.has(panelNode.id)}
                    mentionReferences={getMentionReferences(panelNode)}
                    getCanvasReferences={getCanvasReferenceCatalog}
                    connectedNodes={connectedNodesByNodeId.get(panelNode.id) || []}
                    onPromptChange={handleNodePromptChange}
                    onConfigChange={handleNodeSettingsChange}
                    onDiscreteEdit={commitDiscretePromptEdit}
                    onGenerate={handleGenerateNode}
                    onHistoryStep={stepHistory}
                    onDisconnectReference={disconnectNodeReference}
                    onAddReference={addNodeReference}
                    onReferenceVideoDurationsResolved={handleReferenceVideoDurationsResolved}
                    onStartReferenceSelection={startNodeReferenceSelection}
                    onPasteFiles={handlePromptPasteFiles}
                    modeOverride={getNodeDefinition(panelNode.type)?.useBuiltinPanel?.mode}
                    onImageSettingsOpenChange={setNodeImageSettingsOpen}
                />
            ),
        [
            connectedNodesByNodeId,
            commitDiscretePromptEdit,
            addNodeReference,
            getCanvasReferenceCatalog,
            disconnectNodeReference,
            handleNodeSettingsChange,
            handleGenerateNode,
            handleNodePromptChange,
            handleReferenceVideoDurationsResolved,
            stepHistory,
            getMentionReferences,
            mediaScope,
            nodes,
            renderPluginPanel,
            registerPromptCommit,
            runningNodeIds,
            startNodeReferenceSelection,
            handlePromptPasteFiles,
            touchMode,
            referencePickerNodeId,
        ],
    );

    const canvasToolbar = useMemo(() => <CanvasToolbar
        above={<>
            {blankViewportPromptVisible ? <div
                role="status"
                className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border px-3 py-2 text-sm"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            >
                <span className="px-1">{t("canvas.emptyViewport")}</span>
                <button type="button" className="rounded-full px-3 py-1 font-medium hover:bg-black/5 dark:hover:bg-white/10" onClick={returnToWorkPosition}>{t("canvas.returnToNode")}</button>
                <button
                    type="button"
                    aria-label={t("canvas.dismissReturnToNode")}
                    className="grid size-7 place-items-center rounded-full opacity-70 hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                    onClick={() => {
                        blankViewportPromptDismissedRef.current = true;
                        setBlankViewportPromptVisible(false);
                    }}
                >×</button>
            </div> : null}
            <CanvasImportFeedbackPanel key={mediaScope} scope={mediaScope} batches={fileImports.feedback} retry={fileImports.retry} dismiss={fileImports.dismiss} theme={theme} />
        </>}
        canvasTool={canvasTool}
        canUndo={historyState.canUndo}
        canRedo={historyState.canRedo}
        backgroundMode={backgroundMode}
        onAddImage={() => createNode(CanvasNodeType.Image)}
        onAddVideo={() => createNode(CanvasNodeType.Video)}
        onAddAudio={() => createNode(CanvasNodeType.Audio)}
        onAddScenePlan={() => createNode("scene-plan")}
        onAddText={() => createNode(CanvasNodeType.Text)}
        onAddGroup={() => createNode(CanvasNodeType.Group)}
        onUndo={undoCanvas}
        onRedo={redoCanvas}
        onUpload={() => handleUploadRequest()}
        onCanvasToolChange={setCanvasTool}
        onBackgroundModeChange={setBackgroundMode}
    />, [blankViewportPromptVisible, returnToWorkPosition, t, mediaScope, fileImports.feedback, fileImports.retry, fileImports.dismiss, theme, backgroundMode, canvasTool, createNode, handleUploadRequest, historyState.canRedo, historyState.canUndo, redoCanvas, setBackgroundMode, setCanvasTool, undoCanvas]);
    const canvasZoomControls = useMemo(() => <CanvasZoomControls
        viewportWidth={size.width}
        appearance={{ colorTheme, backgroundMode, onThemeChange: useThemeStore.getState().setTheme, onBackgroundModeChange: setBackgroundMode }}
        onClear={() => setClearConfirmOpen(true)}
        scale={viewport.k}
        minScale={canvasMinScale}
        onScaleChange={setZoomScale}
        onReset={resetViewport}
        isMiniMapOpen={isMiniMapOpen}
        onToggleMiniMap={() => setIsMiniMapOpen(!isMiniMapOpen)}
    />, [size.width, backgroundMode, colorTheme, isMiniMapOpen, resetViewport, setBackgroundMode, setIsMiniMapOpen, setZoomScale, viewport.k, canvasMinScale]);

    if (loadedProjectId !== projectId) return <CanvasRefreshShell />;

    return (
        <ConfigProvider theme={canvasComponentTheme}>
        {leavingCanvas && <div role="status" className="pointer-events-none fixed left-1/2 top-3 z-[1100] flex -translate-x-1/2 items-center gap-2 rounded-lg px-4 py-3 shadow-lg" style={{ background: "var(--background)", color: "var(--foreground)" }}><Spin size="small" />画布保存中…</div>}
        <main ref={workspaceRef}
            onPointerDownCapture={() => { interactionRevisionRef.current++; }}
            onKeyDownCapture={() => { interactionRevisionRef.current++; }}
            onInputCapture={() => { interactionRevisionRef.current++; }}
            onWheelCapture={() => { interactionRevisionRef.current++; }}
            onCompositionStartCapture={(event) => { composingControlRef.current = event.target; }}
            onCompositionEndCapture={(event) => {
                if (composingControlRef.current !== event.target) return;
                composingControlRef.current = null;
                if (!saveAfterCompositionRef.current) return;
                saveAfterCompositionRef.current = false;
                queueMicrotask(() => { if (!pageScope.signal.aborted) void saveCurrentCanvasRef.current(); });
            }}
            onFocusCapture={(event) => {
                const control = event.target as HTMLElement;
                if (!control.matches("input, textarea, [contenteditable=true]")) return;
                if (historyInputRef.current && historyInputRef.current !== control) documentEditor.end(historyInputRef.current);
                historyInputRef.current = control;
                documentEditor.begin(control);
            }}
            onBlurCapture={(event) => {
                const control = event.target;
                if (composingControlRef.current === control) {
                    composingControlRef.current = null;
                    saveAfterCompositionRef.current = false;
                }
                queueMicrotask(() => {
                    documentEditor.end(control);
                    if (historyInputRef.current === control) historyInputRef.current = null;
                });
            }}
            className="group/canvas flex h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.background, color: theme.node.text }}>
            <CanvasPromptLibraryProvider key={mediaScope} accountId={accountId} canEdit={editorAccess.canEdit}>
            <CanvasLayoutContext.Provider value={canvasLayout}>
            <CanvasClickEffects workspaceRef={workspaceRef} />
            <CanvasSidePanel projectId={projectId} cloudProjectId={cloudProjectId} nodes={nodes} readNodes={readDocumentNodes} selectedNodeIds={selectedNodeIds} onFocusNode={focusNode} onPreviewNode={setPreviewNodeId} onInsertAsset={handleAssetInsert} mobileOpen={mobileSidePanelOpen} onMobileOpenChange={setMobileSidePanelOpen} />
            <section data-hanako-sunny-host data-canvas-compact={canvasLayout.compact || undefined} className="hanako-canvas-host relative min-w-0 flex-1 overflow-hidden">
                <CanvasReadingStyles />
                <CanvasTopBar projectId={projectId} title={currentProject?.title || t("canvas.projectPage.untitledCanvas")} titleDraft={titleDraft} isTitleEditing={titleEditing} onTitleDraftChange={(value) => setTitleDraft(value)} onStartTitleEditing={startTitleEditing} onFinishTitleEditing={finishTitleEditing} onCancelTitleEditing={() => setTitleEditing(false)} canUndo={historyState.canUndo} canRedo={historyState.canRedo} onHome={() => navigate("/")} onProjects={() => navigate("/canvas")} onCreateProject={createAndOpenProject} onDeleteProject={deleteCurrentProject} onExportProject={exportCurrentProject} onImportImage={() => handleUploadRequest()} onUndo={undoCanvas} onRedo={redoCanvas} cloudState={cloudState} cloudBlockedReason={cloudBlockedReason} isManualSaving={isManualSaving} onRetrySave={saveCurrentCanvas} mobileOpen={mobileSidePanelOpen} onMobileOpenChange={setMobileSidePanelOpen} />

                <InfiniteCanvas
                    isExternalTouchGestureActive={() => Boolean(resizeSession.current)}
                    cancelExternalTouchGesture={() => stopCanvasNodeResizeSession(resizeSession, "cancel")}
                    containerRef={containerRef}
                    workspaceRef={workspaceRef}
                    viewport={viewport}
                    minScale={canvasMinScale}
                    tool={canvasTool}
                    backgroundMode={backgroundMode}
                    onViewportChange={handleViewportChange}
                    onCanvasMouseDown={handleCanvasPointerDown}
                    onCanvasDeselect={referencePickerNodeId ? undefined : deselectCanvas}
                    onCanvasDoubleClick={(event) => {
                        if (referencePickerNodeId) return;
                        setContextMenu(null);
                        setNodeCreatePosition(screenToCanvas(event.clientX, event.clientY));
                    }}
                    onContextMenu={preventCanvasContextMenu}
                    onDrop={handleDrop}
                    touchGestures={touchGestures}
                    backgroundOverlay={<HanakoLeavesOverlay enabled={colorTheme === "warm-paper" && warmPaper.sunny && warmPaper.leavesLayer === "below"} layer="below" />}
                    foregroundOverlay={<>
                        <HanakoLeavesOverlay enabled={colorTheme === "warm-paper" && warmPaper.sunny && warmPaper.leavesLayer === "above"} layer="above" />
                        {!outline && !focusTransition.origin ? <CanvasConnectionHandles nodes={visibleNodes} viewport={viewport} containerRef={containerRef} connectingHandle={connectingParams} interactionActive={isSpatialGestureActive || Boolean(selectionBox) || Boolean(batchConnecting)} referenceSelectionActive={Boolean(referencePickerNodeId)} selectedNodeIds={selectedNodeIds} onConnectStart={handleConnectStart} /> : null}
                    </>}
                >
                    {fileImports.feedback.flatMap((batch) => batch.placeholders.map((item) => <div key={`${batch.id}:${item.index}`} data-canvas-import-placeholder role="status" className="absolute z-[70] flex items-center justify-center rounded-xl text-xs pointer-events-none" style={{ left: item.x, top: item.y, width: item.width, height: item.height, background: theme.canvas.background, color: theme.node.text }}>
                        <span>{batch.failures.some((failure) => failure.index === item.index) ? "导入失败" : "0%"}</span>
                    </div>))}
                    <svg width={100} height={100} className="absolute left-0 top-0 overflow-visible" style={{ pointerEvents: "none", zIndex: 0 }}>
                        {visibleConnections.map((connection) => {
                            const from = nodeById.get(connection.fromNodeId);
                            const to = nodeById.get(connection.toNodeId);
                            if (!from || !to) return null;

                            return (
                                <ConnectionPath
                                    key={connection.id}
                                    connection={connection}
                                    from={from}
                                    to={to}
                                    active={selectedConnectionId === connection.id || (!hideConnections && relatedHighlight.connectionIds.has(connection.id))}
                                    onSelect={selectConnection}
                                    onContextMenu={openConnectionMenu}
                                />
                            );
                        })}
                    </svg>
                    {!outline && (connectingParams || batchConnecting) ? (
                        <svg width={100} height={100} className="pointer-events-none absolute left-0 top-0 overflow-visible" style={{ zIndex: 55 }}>
                            {connectingParams ? <ActiveConnectionPath node={nodeById.get(connectingParams.nodeId)} handle={connectingParams} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} /> : null}
                            {batchConnecting ? <ActiveBatchConnectionPath anchor={batchConnecting.anchor} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} /> : null}
                        </svg>
                    ) : null}

                    <CanvasViewportContext.Provider value={viewport}>
                    <CanvasViewportScaleContext.Provider value={viewport.k}>
                    {visibleNodes.map((node) => (
                        <CanvasDisplayNode
                            mediaOperations={mediaOperations}
                            key={JSON.stringify([mediaScope, node.id])}
                            data={node}
                            transientImages={transientImageByNode[node.id]}
                            transientMedia={transientMediaByNode[node.id]}
                            onTransientHandoff={handleTransientHandoff}
                            mediaScope={mediaScope}
                            editSession={editSession}
                            resizeSession={resizeSession}
                            outline={outline && dialogNodeId !== node.id}
                            overview={overview}
                            mediaSuspended={node.type === CanvasNodeType.Video ? Boolean(outline || previewNodeId || isSpatialGestureActive || isPinching || selectionBox) : undefined}
                            contentEnabled={(!touchMode && dialogNodeId === node.id) || !overview || (previousOverview.current && overviewNodeId === node.id)}
                            scale={viewport.k}
                            isSelected={selectedNodeIds.has(node.id)}
                            isRelated={relatedHighlight.nodeIds.has(node.id)}
                            isFocusRelated={activeNodeId === node.id && editingTitleNodeId !== node.id}
                            isConnectionTarget={connectionTargetNodeId === node.id}
                            isDuplicateConnectionTarget={!pendingConnectionCreate && duplicateTargetIds.has(node.id)}
                            referenceSelectionState={!referencePickerNodeId ? undefined : node.id === referencePickerNodeId ? "target" : referenceConnectedNodeIds.has(node.id) || !isCanvasReferenceNode(node, nodes) ? "disabled" : "available"}
                            showPanel={(!touchMode || Boolean(getNodeDefinition(node.type)?.Panel)) && !isNodeResizing && dialogNodeId === node.id && !selectionBox && !getNodeDefinition(node.type)?.hidePanel}
                            groupChildCount={groupChildCountById.get(node.id) || 0}
                            isGroupDropTarget={dropTargetGroupId === node.id}
                            batchExpanded={expandedBatchNodeIds.has(node.id)}
                            isQueryRecovering={recoveringImageNodeIds.has(node.id)}
                            isGenerationObserving={runningNodeIds.has(node.id)}
                            mentionReferences={node.type === CanvasNodeType.Text ? getMentionReferences(node) : undefined}
                            pluginHost={pluginHost}
                            registryVersion={nodeRegistryVersion}
                            renderPanel={dialogNodeId === node.id ? renderNodePanel : undefined}
                            renderHistory={renderNodeHistory}
                            onMouseDown={handleNodeMouseDown}
                            onInteractiveSelect={activateInteractiveNode}
                            onSelectCapture={handleNodeSelectCapture}
                            onHoverStart={handleNodeHoverStart}
                            onHoverEnd={handleNodeHoverEnd}
                            onResizeStart={handleNodeResizeStart}
                            onResize={handleNodeResize}
                            onResizeEnd={handleNodeResizeEnd}
                            onContentChange={handleNodeContentChange}
                            onTitleChange={handleNodeTitleChange}
                            onTitleEditingChange={handleNodeTitleEditingChange}
                            onEditingFinished={handleNodeEditingFinished}
                            onToggleBatch={toggleBatchExpanded}
                            onSetBatchPrimary={setBatchPrimary}
                            onRetryBatchImage={retryBatchImage}
                            onDeleteBatchImage={deleteBatchImage}
                            onDeleteGenerationCard={deleteGenerationCard}
                            onRetry={handleNodeRetry}
                            onEditScenePlan={openScenePlanEditor}
                            onViewImage={handleNodeViewImage}
                            onSelectReference={referencePickerNodeId ? selectNodeReference : undefined}
                            onContextMenu={handleNodeContextMenu}
                        />
                    ))}
                    {touchMode && (referencePickerNodeId || dialogNodeId) && (() => {
                        const panelNode = nodeById.get((referencePickerNodeId || dialogNodeId)!);
                        return panelNode && !getNodeDefinition(panelNode.type)?.Panel && !getNodeDefinition(panelNode.type)?.hidePanel && panelNode.type !== CanvasNodeType.Group
                            ? renderNodePanel(panelNode) : null;
                    })()}
                    </CanvasViewportScaleContext.Provider>
                    </CanvasViewportContext.Provider>

                    {snapGuides.length > 0 && <svg width={100} height={100} aria-hidden="true" className="pointer-events-none absolute left-0 top-0 overflow-visible" style={{ zIndex: 60 }}>
                        {snapGuides.map((guide, index) => <line
                            key={`${guide.targetId}-${guide.kind}-${index}`}
                            data-canvas-snap-guide={guide.kind}
                            x1={guide.x1} y1={guide.y1} x2={guide.x2} y2={guide.y2}
                            stroke={theme.canvas.selectionStroke}
                            strokeWidth={1 / viewport.k}
                            strokeDasharray={`${4 / viewport.k} ${4 / viewport.k}`}
                        />)}
                    </svg>}

                    {selectionBox ? (
                        <svg
                            className="pointer-events-none absolute overflow-visible"
                            style={{
                                left: Math.min(selectionBox.startWorldX, selectionBox.currentWorldX),
                                top: Math.min(selectionBox.startWorldY, selectionBox.currentWorldY),
                                width: Math.abs(selectionBox.currentWorldX - selectionBox.startWorldX),
                                height: Math.abs(selectionBox.currentWorldY - selectionBox.startWorldY),
                                zIndex: APP_LAYERS.selection,
                            }}
                        >
                            <rect width="100%" height="100%" fill={theme.canvas.selectionFill} stroke={theme.canvas.selectionStroke} strokeOpacity={0.55} strokeWidth={1 / viewport.k} strokeDasharray={`${6 / viewport.k} ${4 / viewport.k}`} />
                        </svg>
                    ) : null}
                    {pendingConnectionCreate ? <ConnectionCreateMenu pending={pendingConnectionCreate} containerRef={containerRef} viewport={viewport} onCreate={(type) => createConnectedNode(type, pendingConnectionCreate)} onClose={cancelPendingConnectionCreate} /> : null}
                    {nodeCreatePosition ? (
                        <NodeCreateMenu
                            position={nodeCreatePosition}
                            viewport={viewport}
                            containerRef={containerRef}
                            onCreate={(type) => {
                                createNode(type, nodeCreatePosition);
                                setNodeCreatePosition(null);
                            }}
                            onUpload={() => {
                                handleUploadRequest(undefined, nodeCreatePosition);
                                setNodeCreatePosition(null);
                            }}
                            onClose={() => setNodeCreatePosition(null)}
                        />
                    ) : null}
                </InfiniteCanvas>

                {touchMode && referencePickerNodeId ? <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-xl border p-2" style={{ zIndex: APP_LAYERS.editor, background: theme.toolbar.panel, borderColor: theme.toolbar.border }}>
                    <button type="button" className="px-4 py-2 text-sm" onClick={exitNodeReferenceSelection}>完成素材选择</button>
                </div> : null}

                <CanvasNodeHoverToolbar
                    node={outline || focusTransition.origin || editingTitleNodeId || isNodeResizing || nodeImageSettingsOpen || expandedBatchNodeIds.has(toolbarNode?.id || "") || !visibleNodes.some((node) => node.id === toolbarNode?.id) ? null : toolbarNode}
                    viewport={viewport}
                    viewportSize={size}
                    extraTools={toolbarNode ? buildNodeToolbarItems(toolbarNode) : undefined}
                    onDecreaseFont={(node) => handleFontSizeChange(node.id, Math.max(10, (node.metadata?.fontSize || 14) - 2))}
                    onIncreaseFont={(node) => handleFontSizeChange(node.id, Math.min(32, (node.metadata?.fontSize || 14) + 2))}
                    onUpload={(node) => handleUploadRequest(node.id)}
                    onUploadReference={toolbarNode?.id === referencePickerNodeId ? (node) => handleUploadRequest(undefined, undefined, node.id) : undefined}
                    onDownload={downloadCanvasMedia}
                    canDownload={toolbarNodeCanDownload}
                    downloadingNodeIds={downloadingNodeIds}
                    onSaveAsset={(node) => void saveNodeAsset(node)}
                    onMaskEdit={(node) => setAnnotationTarget({ source: node, lifetime: new AbortController(), localEdit: true })}
                    onAnnotate={(node) => { if (editorAccess.canEdit()) setAnnotationTarget({ source: node, lifetime: new AbortController() }); }}
                    onCrop={(node) => setCropTargetNode(node)}
                    onSplit={(node) => setSplitTargetNode(node)}
                    onUpscale={(node) => setUpscaleNodeId(node.id)}
                    onSuperResolve={(node) => setSuperResolveNodeId(node.id)}
                    onAngle={(node) => setAngleTargetNode(node)}
                    onViewImage={handleNodeViewImage}
                    onReversePrompt={createImageReversePromptNodes}
                    onRetry={(node) => void handleRetryNode(node, undefined, true)}
                    onToggleFreeResize={(node) => toggleNodeFreeResize(node.id)}
                    onDelete={(node) => deleteNodes(new Set([node.id]))}
                    onUngroup={(node) => ungroupSelection(new Set([node.id]))}
                    onArrangeGroup={arrangeGroup}
                    onGroupColorPreview={previewGroupColor}
                    onGroupColorSessionStart={startGroupColorSession}
                    onGroupColorSessionEnd={endGroupColorSession}
                />

                {hasMultipleSelectedNodes && !selectionBox ? (
                    <CanvasSelectionToolbar nodes={selectedNodes} viewport={viewport} viewportSize={size} showToolbar={!isSpatialGestureActive && !focusTransition.origin} canDownload={selectedNodesCanDownload} downloading={selectedNodes.some((node) => downloadingNodeIds.has(node.id))} canArrange canGroup={canGroupSelection} canUngroup={canUngroupSelection} batchSourceIds={!referencePickerNodeId && canStartBatchConnection ? batchConnectionSourceIds : []} onDownload={() => downloadCanvasMedia(selectedNodes)} onArrange={arrangeSelection} onGroup={groupSelection} onUngroup={() => ungroupSelection()} onBatchConnectStart={handleBatchConnectStart} />
                ) : null}

                {canvasToolbar}

                {isMiniMapOpen ? <Minimap nodes={nodes} viewport={viewport} viewportSize={size} onViewportChange={(next) => setViewport(next, "minimap")} /> : null}

                {canvasZoomControls}

                {contextMenu ? (
                    <CanvasNodeContextMenu
                        menu={contextMenu}
                        nodeType={contextMenuNode?.type}
                        hasContent={Boolean(contextMenuNode && !selectedCanvasGenerationCardView(contextMenuNode) && (contextMenuNode.metadata?.content || contextMenuNode.metadata?.storageKey))}
                        onSaveAsset={() => { if (contextMenuNode) void saveNodeAsset(contextMenuNode); }}
                        onDownload={() => { if (contextMenuNode) downloadCanvasMedia(contextMenuNode); }}
                        downloading={Boolean(contextMenuNode && downloadingNodeIds.has(contextMenuNode.id))}
                        onInfo={() => { if (contextMenuNode) setInfoNodeId(contextMenuNode.id); }}
                        onCopyNode={() => { if (contextMenuNode) void copyNodeTemplate(contextMenuNode.id); }}
                        onCopyImage={() => { if (contextMenuNode) void copyNodeImage(contextMenuNode.id); }}
                        onCopyImageExternal={() => { if (contextMenuNode) void copyNodeImageExternal(contextMenuNode.id); }}
                        canGroup={contextMenu.type === "node" && canGroupSelection}
                        canUngroup={contextMenu.type === "node" && canUngroupSelection}
                        onClose={() => setContextMenu(null)}
                        onDuplicate={() => {
                            if (contextMenu.type !== "node") return;
                            duplicateNode(contextMenu.nodeId);
                            setContextMenu(null);
                        }}
                        onGroup={() => groupSelection()}
                        onUngroup={() => ungroupSelection()}
                        onDelete={() => {
                            if (contextMenu.type === "node") {
                                deleteNodes(new Set([contextMenu.nodeId]));
                            } else if (contextMenu.type === "selection") {
                                deleteNodes(new Set(contextMenu.nodeIds));
                            } else {
                                deleteConnection(contextMenu.connectionId);
                            }
                            setContextMenu(null);
                        }}
                    />
                ) : null}

                <input ref={imageInputRef} type="file" multiple accept="image/*,video/*,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,.mp3,.wav,.m4a" className="hidden" onChange={(event) => void handleImageInputChange(event.currentTarget)} />

                <CanvasProjectDialogs
                    projectId={projectId}
                    mediaScope={mediaScope}
                    effectiveConfig={effectiveConfig}
                    editorAccess={editorAccess}
                    documentEditor={documentEditor}
                    mediaOperations={mediaOperations}
                    nodeById={nodeById}
                    connections={connections}
                    setNodes={setNodes}
                    setConnections={setConnections}
                    preserveNodeHistory={preserveNodeHistory}
                    waitForSpatialGestureEnd={waitForSpatialGestureEnd}
                    transientImageByNode={transientImageByNode}
                    infoNodeId={infoNodeId}
                    setInfoNodeId={setInfoNodeId}
                    cropTargetNode={cropTargetNode}
                    setCropTargetNode={setCropTargetNode}
                    annotationTarget={annotationTarget}
                    setAnnotationTarget={setAnnotationTarget}
                    splitTargetNode={splitTargetNode}
                    setSplitTargetNode={setSplitTargetNode}
                    upscaleNodeId={upscaleNodeId}
                    setUpscaleNodeId={setUpscaleNodeId}
                    superResolveNodeId={superResolveNodeId}
                    setSuperResolveNodeId={setSuperResolveNodeId}
                    angleTargetNode={angleTargetNode}
                    setAngleTargetNode={setAngleTargetNode}
                    scenePlanTarget={scenePlanTarget}
                    setScenePlanTarget={setScenePlanTarget}
                    previewNodeId={previewNodeId}
                    setPreviewNodeId={setPreviewNodeId}
                    previewImageId={previewImageId}
                    setPreviewImageId={setPreviewImageId}
                    previewTaskMedia={previewTaskMedia}
                    setPreviewTaskMedia={setPreviewTaskMedia}
                    previewOrigin={previewOrigin}
                    clearConfirmOpen={clearConfirmOpen}
                    setClearConfirmOpen={setClearConfirmOpen}
                    clearCanvas={clearCanvas}
                    assetPickerOpen={assetPickerOpen}
                    setAssetPickerOpen={setAssetPickerOpen}
                    onInsertAsset={handleAssetInsert}
                    selectNodeHistoryResult={selectNodeHistoryResult}
                    downloadCanvasMedia={downloadCanvasMedia}
                    saveNodeAsset={saveNodeAsset}
                    cropImageNode={cropImageNode}
                    annotateImageNode={annotateImageNode}
                    splitImageNode={splitImageNode}
                    submitLocalImageEdit={submitLocalImageEdit}
                    upscaleImageNode={upscaleImageNode}
                    generateAngleNode={generateAngleNode}
                    t={t}
                />
            </section>
            </CanvasLayoutContext.Provider>
            </CanvasPromptLibraryProvider>
        </main>
        </ConfigProvider>
    );
}
