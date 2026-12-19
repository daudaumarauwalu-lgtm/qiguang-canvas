import { CanvasReadingStyles } from "@/components/canvas/canvas-reading-styles";
import { ScenePlanDialogLoader } from "@/components/canvas/scene-plan-dialog-loader";
import type { SceneDocument } from "@/features/scene-plan/core/types";
import { captureCanvasMediaOrigin } from "@/components/canvas/canvas-media-motion";
import { useCanvasNodeMotion, type CanvasExitTiming } from "@/components/canvas/canvas-node-motion";
import { indexCanvasConnections, canvasSelectedRoutes } from "@/lib/canvas/canvas-connection-routes";
import { primeCanvasUploadNodes, clearCanvasUploadPrimes } from "@/services/canvas-upload-status";
import { beginCanvasSaveTiming, type CanvasSaveTimingFailure } from "@/services/canvas-save-timing";
import { nextCanvasEditStamp } from "@/services/canvas-edit-clock";
import { canvasEditItemPath, type CanvasEditStamp } from "@/lib/canvas/canvas-edit-order";
import { retainCanvasMediaOutputs, isCanvasMediaKind, reconcileCanvasImagePrimary, hasDanglingCanvasImagePrimary } from "@/lib/canvas/canvas-generation-history-association";
import { observeCanvasGenerationCard, deleteCanvasGenerationCard, isCanvasGenerationCardHistoryRecoveryPending, resolveCanvasGenerationCardView, selectedCanvasGenerationCardView, withCanvasGenerationHistoryReceipts } from "@/lib/canvas/canvas-generation-cards";
import { createCanvasDragFrame } from "./canvas-drag-frame";
import { useCanvasFeedback } from "./hooks/use-canvas-feedback";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useBlocker, useNavigate, useParams, type BlockerFunction } from "react-router-dom";
import { Group, Video } from "lucide-react";
import { useCanvasMediaDownload, type CanvasDownloadTiming } from "./hooks/use-canvas-media-download";
import { useTranslation } from "react-i18next";

import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { matchRemoteModel } from "@/services/platform-model-directory";
import { readImageUrlMeta } from "@/services/image-storage";
import { readMediaMeta } from "@/services/file-storage";
import { useCanvasOriginalNode } from "@/components/canvas/use-canvas-original-url";
import { useCanvasPreviewRetention } from "@/components/canvas/use-canvas-preview-retention";
import { useCanvasPageScope } from "./hooks/use-canvas-page-scope";
import { CanvasNodeHistory } from "@/components/canvas/canvas-node-history";
import { CanvasNodeMediaDetail, type CanvasPreviewOrigin } from "@/components/canvas/canvas-node-media-detail";
import { pauseOtherCanvasMedia } from "@/components/canvas/canvas-preview-policy";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { adoptNodesGenerationHistory, adoptNodeGenerationHistoryFromSource, canvasNodeHistoryKey, applyNodeHistoryResult, createNodeHistoryCopy, nextNodeHistoryCopyPosition, runCanvasNodeHistoryPreflight, type CanvasNodeHistoryPreflightEntry } from "@/lib/canvas/canvas-node-history";
import { adoptExistingOutputs, adoptExistingCanvasOutput, getLoadedGenerationRecords } from "@/services/generation-history";
import { createCanvasReferenceKeySelector } from "@/services/generation-retention";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import { historyPreservationErrorMessage, recordDurableOutput, selectCanvasTextPrimary } from "@/services/generation-history-producers";
import { scheduleGenerationRetention } from "@/services/generation-history-runtime";
import { nanoid } from "nanoid";
import { canvasThemes } from "@/lib/canvas-theme";
import { APP_LAYERS } from "@/lib/app-layers";
import { canvasWorkViewportForNode, clampCanvasScale, ensureCanvasNodeVisible, isCanvasOutlineScale, isCanvasOverviewScale } from "@/lib/canvas/canvas-viewport";
import { cloneCanvasNodeForClipboard, createCanvasNodeCopyWithConnections, type CanvasImageClipboardOutcome } from "@/lib/canvas/canvas-node-copy";
import { createCanvasImageCopySession } from "@/services/canvas-image-copy-session";
import { clearCanvasOriginalCache } from "@/services/canvas-original-read";
import { canvasNodeSnapTargets, snapCanvasNodeResize, type CanvasSnapGuide, type CanvasSnapLock, type CanvasSnapResizeIntent, type CanvasSnapTarget } from "@/lib/canvas/canvas-node-snap";
import type { CanvasTaskObservationIdentity, CanvasTaskObservationPhase } from "@/lib/canvas/canvas-node-observation";
import { useThemeStore } from "@/stores/use-theme-store";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasDisplayNode, type CanvasTransientTaskImage } from "@/components/canvas/canvas-display-node";
import { resolveCanvasOpenedTaskMedia, type CanvasOpenedTaskMedia, type CanvasTransientTaskMedia } from "@/components/canvas/canvas-task-media-preview";
import { canvasTaskImageDisplayNode, resolveCanvasTaskImagePreview } from "@/lib/canvas/canvas-task-image-preview";
import { createCanvasNodeEditSession, clearCanvasNodeEditSession, createCanvasNodeResizeSession, stopCanvasNodeResizeSession } from "@/components/canvas/canvas-node-edit-session";
import { CanvasViewportContext } from "@/components/canvas/canvas-viewport-context";
import { createCanvasLocalImageTools } from "./canvas-local-image-tools";
import { startCanvasLocalImageResult } from "@/services/canvas-local-image-results";
import { isCanvasLocalImageKey } from "@/lib/canvas/canvas-local-image-result";
import { placeCanvasImportedNodes, resolveCanvasImportPlacementState, type CanvasImportPlacementState } from "./canvas-import-placement";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { claimCanvasInsert, releaseCanvasInsert, resolveCanvasInsertResource } from "@/lib/canvas/canvas-asset-insert";
import { App, Button, ConfigProvider, Modal, Spin } from "antd";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { ActiveBatchConnectionPath, ActiveConnectionPath, ConnectionPath, connectionIntersectsViewport } from "@/components/canvas/canvas-connections";
import { CanvasNodeContextMenu } from "@/components/canvas/canvas-context-menu";
import { CanvasNodeAngleDialog } from "@/components/canvas/canvas-node-angle-dialog";
import { CanvasNodeCropDialog } from "@/components/canvas/canvas-node-crop-dialog";
import { CanvasNodeSplitDialog } from "@/components/canvas/canvas-node-split-dialog";
import { CanvasNodeUpscaleDialog } from "@/components/canvas/canvas-node-upscale-dialog";
import { buildNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import { isAudioSourceSelection, planAudioLibrarySelection } from "@/lib/canvas/canvas-audio-source-selection";
import { evaluateSelectedMaterialCompatibility, formatMaterialIncompatibilityTooltip } from "@/lib/canvas/canvas-model-material-compatibility";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import { type CloudCanvasTaskSummary } from "@/lib/canvas/canvas-cloud-continuity";
import { CanvasNodeHoverToolbar, CanvasNodeInfoModal } from "@/components/canvas/canvas-node-hover-toolbar";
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
import { AssetPickerModal, type InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import { CanvasSidePanel } from "@/components/canvas/canvas-side-panel";
import { CanvasLayoutContext } from "@/components/canvas/canvas-layout-context";
import { useCanvasTouchMode } from "@/components/canvas/use-canvas-touch-mode";
import { createCanvasViewportSession, type CanvasViewportSession } from "@/lib/canvas/canvas-viewport-session";
import { useCanvasFocusTransition } from "@/components/canvas/use-canvas-focus-transition";
import { useCanvasViewport } from "@/components/canvas/use-canvas-viewport";
import { CanvasZoomControls } from "@/components/canvas/canvas-zoom-controls";
import { useCanvasSidePanelStore } from "@/stores/use-canvas-side-panel-store";
import { useGenerationHistoryStore } from "@/stores/use-generation-history-store";
import { flushCanvasLocalSave, isCanvasLocalSaveConflictError, persistCanvasProjectPatch, preserveCanvasRecoveryDraft, useCanvasLocalSaveStatus, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { CanvasOpenTiming, useCanvasOpenMilestone, useCanvasOpenReady } from "@/components/canvas/canvas-open-timing";
import { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import { useCanvasDocument } from "./hooks/use-canvas-document";
import { rememberCanvasEditedNodeIds, resolveCanvasRecentEditedNode } from "@/lib/canvas/canvas-recent-edits";
import { createCanvasMediaOperations } from "./canvas-media-operation";
import { canvasHistoryReadError, hasCanvasHistoryAssociation, prepareCanvasHistoryResult } from "./canvas-history-media";
import { useCanvasFileImports } from "./hooks/use-canvas-file-imports";
import { CanvasImportFeedbackPanel } from "./canvas-import-feedback";
import type { PreparedCanvasImport } from "./canvas-import-batch";
import { reconcileCanvasTaskFacts } from "@/lib/canvas/canvas-generation-task-reconcile";
import { createCanvasSaveShortcutHandler } from "@/pages/canvas/canvas-save-shortcut";
import { blocksCanvasSaveTarget, ignoresCanvasShortcutTarget, isCanvasMediaHistoryTarget } from "@/lib/canvas/canvas-shortcut-target";
import { useCanvasNodeAssets } from "@/pages/canvas/hooks/use-canvas-node-assets";
import { useCanvasClipboard } from "@/pages/canvas/hooks/use-canvas-clipboard";
import { canvasClipboardFailureMessage } from "@/pages/canvas/canvas-clipboard";
import { useAgentBridge } from "@/pages/canvas/hooks/use-agent-bridge";
import { usePluginHost } from "@/pages/canvas/hooks/use-plugin-host";
import { useCanvasProjectPersistence } from "@/pages/canvas/hooks/use-canvas-project-persistence";
import { prepareCanvasProjectLeave } from "@/services/canvas-project-persistence";
import { canvasTaskVideoContentPath } from "@/services/canvas-media-preview-source";
import { reportCanvasDiagnostic, startCanvasChangeDiagnosticDelivery, startCanvasSaveDiagnosticReporting } from "@/services/canvas-change-diagnostics";
import { startCanvasDiagnosticObservation } from "@/services/canvas-diagnostic-observation";
import { matchesRestoredCanvasProjectState, matchesRestoredCanvasProjectViewport, type RestoredCanvasProjectState } from "@/lib/canvas/canvas-restored-project-state";
import { buildCanvasResourceReferences, createCanvasMentionReferenceSelector, getGroupResourceNodes, isCanvasReferenceNode } from "@/lib/canvas/canvas-resource-references";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { resolveCanvasDownloadableMedia } from "@/lib/canvas/canvas-downloadable-media";
import { planCanvasVideoEditConnectionCleanup } from "@/lib/canvas/canvas-video-edit-connections";
import { applyNodeConfigPatch, createCanvasNode, createCanvasImageClipboardNode, durableMediaContent } from "@/lib/canvas/canvas-node-factory";
import { canGroupSelectedNodes, canUngroupSelectedNodes, isPointWithinNodeBounds } from "@/lib/canvas/canvas-node-geometry";
import { abortGenerationRequests, buildGenerationConfig, hasResumableImageTask, hasResumableVideoTask, hasResumableAudioTask, isImportableCanvasMediaFile, mergeUnchangedAdoptedNodes, resetInterruptedGeneration, deleteCanvasImageTaskSlot } from "@/lib/canvas/canvas-generation-helpers";
import { getNodeDefinition, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { registerBuiltinNodes } from "@/components/canvas/nodes/builtin-nodes";
import { CanvasRefreshShell } from "@/components/canvas/canvas-refresh-shell";
import { CanvasTopBar } from "@/components/canvas/canvas-top-bar";
import { ConnectionCreateMenu, NodeCreateMenu, type PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ConnectionHandle, type ContextMenuState, type Position, type SelectionBox, type ViewportTransform } from "@/types/canvas";

import { useCanvasConnectionsInteraction } from "./hooks/use-canvas-connections-interaction";
import { useCanvasDragAndSelection } from "./hooks/use-canvas-drag-and-selection";
import { useCanvasGenerationDelivery } from "./hooks/use-canvas-generation-delivery";
import { useCanvasGenerationRunner } from "./hooks/use-canvas-generation-runner";
import { useCanvasLocalImageActions } from "./hooks/use-canvas-local-image-actions";
import { useCanvasNodeOperations } from "./hooks/use-canvas-node-operations";
import { NODE_STATUS_SUCCESS, sameSnapGuides, type BatchConnectionDrag, type CanvasGenerationRequest, type CanvasImageDeliveryReceipt, type CanvasNodeDragState } from "./hooks/canvas-project-types";

// Register built-in nodes in the shared registry once when the module loads.
registerBuiltinNodes();

// 标注弹窗仍然按需下载，但失败只落在这个弹窗上：画布保持原位，只用局部提示说明下一步，绝不自动刷新。
type CanvasAnnotationDialogComponent = (typeof import("@/components/canvas/canvas-node-annotation-dialog"))["CanvasNodeAnnotationDialog"];
type CanvasAnnotationDialogLoad = { status: "ready"; Dialog: CanvasAnnotationDialogComponent } | { status: "failed"; staleRelease: boolean };

// 浏览器和打包器对动态 import 失败的文案并不统一（Chrome「Failed to fetch dynamically imported module」、
// Firefox「error loading dynamically imported module」、Safari「Importing a module script failed.」、
// Vite 预加载失败等）。只有这类取不到文件的失败才归为页面版本过期；认不出的错误按组件自身问题提示，
// 避免把标注组件自己的程序错误说成发布过期。
const ANNOTATION_MODULE_FETCH_FAILURE = /dynamically imported module|module script failed|unable to preload|networkerror|failed to fetch/i;

function isAnnotationModuleFetchFailure(reason: unknown) {
    const message = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
    return ANNOTATION_MODULE_FETCH_FAILURE.test(message);
}

function CanvasAnnotationDialogPending({ node, onClose }: { node: CanvasNodeData; onClose: () => void }) {
    const [origin] = useState(() => captureCanvasMediaOrigin(node.id));
    return <Modal open footer={null} title={null} closable={false} onCancel={onClose} width="100vw" transitionName="" maskTransitionName=""
        styles={{ container: { padding: 0, boxShadow: "none", background: "transparent" } }} style={{ top: 0, maxWidth: "100vw", margin: 0 }}>
        <span role="status" className="sr-only">正在打开图像编辑…</span>
        {origin?.poster && <img src={origin.poster} alt="图片预览" className="pointer-events-none fixed object-contain" style={{ left: origin.left, top: origin.top, width: origin.width, height: origin.height, filter: "blur(4px)" }} />}
    </Modal>;
}

function CanvasAnnotationDialogUnavailable({ staleRelease, onClose }: { staleRelease: boolean; onClose: () => void }) {
    return (
        <Modal open title="标注工具加载失败" footer={<Button onClick={onClose}>关闭</Button>} onCancel={onClose}>
            <div className="space-y-2 text-sm">
                <p>画布、节点和编辑内容都还在，可以继续查看、编辑和保存；只有图片标注这一次打不开。</p>
                <p>{staleRelease ? "可能是这个页面仍在使用旧版本的标注文件地址，也可能是刚才网络中断。" : "暂时无法确认加载失败的原因；画布内容不受影响。"}</p>
                <p>需要刷新页面时，请先手动确认云端保存：按 Ctrl+S 或点画布顶部保存，等到出现“已保存到云端”；如果有原文件正在后台同步，请等同步完成再刷新。保存失败时请留在当前页面重试。</p>
                <p>这里不会自动刷新，也不会自动跳转；如果保存并刷新后仍然打不开，请把这条提示反馈给管理员。</p>
            </div>
        </Modal>
    );
}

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

function newestCanvasTaskByNode(tasks: readonly CloudCanvasTaskSummary[]) {
    const latest = new Map<string, CloudCanvasTaskSummary>();
    for (const task of tasks) {
        const previous = latest.get(task.nodeId);
        if (!previous || task.createdAt > previous.createdAt || (task.createdAt === previous.createdAt && task.id > previous.id)) latest.set(task.nodeId, task);
    }
    return [...latest.values()];
}

function canvasLeaveTimingFailure(projectId: string, error: unknown, navigating: boolean): CanvasSaveTimingFailure {
    if (navigating) return "navigation";
    const errorName = error instanceof Error ? error.name : "";
    if (isCanvasLocalSaveConflictError(error) || ["CanvasLocalWriteError", "QuotaExceededError"].includes(errorName)) return "local-write";
    const project = useCanvasStore.getState().openProject(projectId);
    if (!project) return "project-unavailable";
    if (project.cloud?.state === "conflict") return "cloud-conflict";
    switch (project.cloud?.blockedReason) {
        case "EDITOR_REQUIRED": return "editor-required";
        case "AUTH_REQUIRED":
        case "AUTH_BLOCKED": return "auth";
        case "SESSION_LOADING":
        case "SESSION_UNAVAILABLE": return "session-unavailable";
        case "CANVAS_INCOMPATIBLE": return "canvas-incompatible";
        case "MEDIA_CONTENT_INVALID":
        case "MEDIA_UNREADABLE":
        case "MEDIA_UPLOAD_TOO_LARGE": return "media";
        case "MEDIA_PROJECT_QUOTA_EXCEEDED":
        case "ACCOUNT_STORAGE_QUOTA_EXCEEDED": return "quota";
        case "REQUEST_TOO_LARGE": return "request-too-large";
        case "REMOTE_INVALID": return "remote-invalid";
        case "OUTCOME_UNKNOWN": return "outcome-unknown";
        case "REMOTE_TEMPORARY": return "remote-temporary";
        case "REMOTE_REQUEST_FAILED": return "remote-request-failed";
        default: return "cloud-unconfirmed";
    }
}

const canvasComponentTheme = { token: { fontSize: 14 } };

export default function CanvasPage() {
    const [mounted, setMounted] = useState(false);
    const { id } = useParams<{ id: string }>();
    const accountId = useUserStore(state => state.user?.id || "local");
    const viewportSession = useMemo(createCanvasViewportSession, [id, accountId]);

    useEffect(() => {
        setMounted(true);
    }, []);

    return <CanvasOpenTiming projectId={id || ""}>{!mounted ? <CanvasRefreshShell />
        : <InfiniteCanvasPage key={`${accountId}:${id}`} viewportSession={viewportSession} />}</CanvasOpenTiming>;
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
    const generationHistoryHydrated = useGenerationHistoryStore((state) => state.hydrated);
    const generationHistoryRecords = useGenerationHistoryStore((state) => state.records);
    const mediaScope = `${accountId}:${projectId}`;
    const pageScope = useCanvasPageScope(projectId, accountId);
    useEffect(() => () => clearCanvasUploadPrimes(mediaScope), [mediaScope]);
    const editorAccess = useCanvasEditorAccess();
    const blockNewAccountMediaRequest = useCallback(async (_generation = true) => {
        if (pageScope.signal.aborted || !editorAccess.canEdit()) return true;
        return false;
    }, [editorAccess, pageScope]);
    const editSession = useMemo(() => createCanvasNodeEditSession(), [mediaScope]);
    // Draft titles commit on blur, but their ordering belongs to the last input.
    // The existing store mutation consumes this evidence; it owns persistence.
    const pendingInputStamps = useRef<Record<string, CanvasEditStamp>>({});
    const projectTitleInputStamp = useRef<CanvasEditStamp | undefined>(undefined);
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
        startWorld: { x: 0, y: 0 },
        initialSelectedNodes: [],
        initialById: new Map(),
        snapLock: {},
        snapTargets: [],
    });

    const config = useConfigStore((state) => state.config);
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
    const { nodes, setNodes, observeTaskNode, connections, setConnections, chatSessions, activeChatId,
        backgroundMode, setBackgroundMode, showImageInfo, nodesRef, connectionsRef, editor: documentEditor, historyState, prepareTextHistoryLink } = useCanvasDocument(projectId, mediaScope, rememberCommittedNodeIds);
    const reportExitTiming = useCallback((timing: CanvasExitTiming) => {
        const scope = `exit_${nanoid(12)}`;
        for (const [stage, durationMs] of [["first_frame", timing.firstFrameMs], ["max_gap", timing.maxGapMs], ["total", timing.elapsedMs]] as const) {
            reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId, category: "display", event: "canvas_node_exit_timing", scope, stage,
                durationMs: Math.round(durationMs), field: "frames", actual: timing.frames, unit: "items", sourceKind: timing.nodeType,
                code: timing.hidden ? "BACKGROUND" : timing.cancelled ? "CANCELLED" : "FINISHED" });
        }
    }, [projectId, accountId]);
    useCanvasNodeMotion(documentEditor, containerRef, mediaScope, reportExitTiming);
    const groupColorSessionKeyRef = useRef({});
    const readDocumentNodes = useCallback(() => documentEditor.read().nodes, [documentEditor]);
    const mediaOperations = useMemo(() => createCanvasMediaOperations({
        signal: pageScope.signal,
        canEdit: editorAccess.canEdit,
        subscribeInvalidation: editorAccess.subscribeInvalidation,
        readNodes: () => documentEditor.read().nodes,
        subscribeDocument: documentEditor.subscribe,
        onDiagnostic: entry => {
            if (!entry.resultId) return;
            reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId, category: "media", event: `selection_${entry.stage}`,
                stage: entry.kind, code: entry.reason, durationMs: entry.durationMs, nodeId: entry.nodeId, mediaId: entry.resultId,
                queueId: `media:${entry.operationId}`, observedAt: new Date(entry.at).toISOString() });
        },
    }), [pageScope, editorAccess.canEdit, editorAccess.subscribeInvalidation, documentEditor, projectId, accountId]);
    const observeTaskUpdate = useCallback((
        identity: Omit<CanvasTaskObservationIdentity, "projectId">,
        phase: CanvasTaskObservationPhase,
        update: (node: CanvasNodeData) => CanvasNodeData,
        seedNode?: CanvasNodeData,
        facts?: Parameters<typeof observeCanvasGenerationCard>[5],
    ) => {
        const accepted = observeTaskNode({ identity: { ...identity, projectId }, phase, update: (before) => {
            const requested = update(before);
            const next = observeCanvasGenerationCard(phase === "started" ? withCanvasGenerationHistoryReceipts(before, useGenerationHistoryStore.getState().records) : before, requested, { ...identity, projectId }, phase, undefined, facts);
            return retainCanvasMediaOutputs(before, requested, next, nanoid, phase === "started");
        }, ...(seedNode ? { seedNode } : {}) });
        if (accepted && (phase === "started" || phase === "completed" || phase === "failed")) reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId, category: "generation", event: `generation_${phase}`, stage: identity.kind, nodeId: identity.nodeId, taskId: identity.taskId, queueId: identity.runId, outcome: phase, ...(phase === "failed" ? { code: "UNKNOWN_ERROR" } : {}) });
        return accepted;
    }, [accountId, observeTaskNode, projectId]);
    const playFeedback = useCanvasFeedback(projectId, nodes);
    const touchMode = useCanvasTouchMode();
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [isNodeResizing, setIsNodeResizing] = useState(false);
    const [isPinching, setIsPinching] = useState(false);
    const { viewport, setViewport, restoreViewport, minScale: canvasMinScale } = useCanvasViewport(nodes, size, viewportSession, projectId, isNodeDragging || isNodeResizing || isPinching);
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
    useCanvasOpenMilestone("document_ready", loadedProjectId === projectId);
    useCanvasOpenReady(loadedProjectId === projectId && editorAccess.editable);
    const loadedProjectIdRef = useRef<string | null>(null);
    const commitCanvasSaveRef = useRef<() => boolean>(() => false);
    const restoredProjectStateRef = useRef<RestoredCanvasProjectState | null>(null);
    const { cloudState, cloudBlockedReason, saveCloudProjectNow } = useCanvasProjectPersistence({ signal: pageScope.signal, canEdit: editorAccess.canEdit, project: currentProject, loadedProjectId, commitBeforeUnload: commitCanvasSaveRef });
    // 本机变更记录诊断：只在画布页挂载期间补报，复用已有的联网/回到页面/打开面板触发。
    useEffect(() => startCanvasChangeDiagnosticDelivery(), []);
    useEffect(() => startCanvasSaveDiagnosticReporting(), []);
    useEffect(() => startCanvasDiagnosticObservation({ localProjectId: projectId, ownerId: accountId, root: containerRef.current }), [accountId, projectId, loadedProjectId]);
    const promptCommitRef = useRef<((finishEditing?: boolean) => void) | null>(null);
    const registerPromptCommit = useCallback((commit: ((finishEditing?: boolean) => void) | null) => { promptCommitRef.current = commit; }, []);
    const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
    const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
    const [infoNodeId, setInfoNodeId] = useState<string | null>(null);
    const [cropTargetNode, setCropTargetNode] = useState<CanvasNodeData | null>(null);
    const [annotationTarget, setAnnotationTarget] = useState<{ source: CanvasNodeData; lifetime: AbortController; invalid?: boolean; localEdit?: boolean } | null>(null);
    const [annotationDialogLoad, setAnnotationDialogLoad] = useState<CanvasAnnotationDialogLoad | null>(null);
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
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [expandedBatchNodeIds, setExpandedBatchNodeIds] = useState<Set<string>>(new Set());
    const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);
    const [referencePickerNodeId, setReferencePickerNodeId] = useState<string | null>(null);
    const platformDirectory = usePlatformModelDirectory(effectiveConfig.channelMode === "remote");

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
    const saveInFlightRef = useRef(false);
    const [isManualSaving, setIsManualSaving] = useState(false);
    const leaveInFlightRef = useRef(false);
    // This notice belongs to the editor lifetime. A global loading message can
    // be queued after its close when an already-confirmed save leaves immediately.
    const [leavingCanvas, setLeavingCanvas] = useState(false);
    const navigationResolutionInFlightRef = useRef(false);
    const saveQueuedRef = useRef(false);
    const composingControlRef = useRef<EventTarget | null>(null);
    const saveAfterCompositionRef = useRef(false);
    const saveCurrentCanvasRef = useRef<() => Promise<void>>(async () => {});
    const saveCloudProjectNowRef = useRef(saveCloudProjectNow);
    saveCloudProjectNowRef.current = saveCloudProjectNow;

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
        const needsRecoveryCopy = project.nodes.some(node => hasDanglingCanvasImagePrimary(node) && reconcileCanvasImagePrimary(node) !== node);
        if (needsRecoveryCopy && project.cloud?.userId) {
            // Do not expose a repaired document to autosave before its original
            // is durable. The store rechecks the exact draft under its own lock.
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
            })().catch(error => {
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
            updateProject(projectId, { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo }, pendingInputStamps.current);
            pendingInputStamps.current = {};
            lastProjectMirrorAt.current = performance.now();
        };
        // Defer store mirroring during active drag or resize gestures so 60fps geometry
        // updates never trigger per-frame CRDT compaction or mid-drag IndexedDB full-library writes.
        // Releasing the gesture clears isNodeDragging/isNodeResizing and immediately runs mirror().
        if (isNodeDragging || isNodeResizing) {
            return;
        }
        mirror();
    }, [activeChatId, backgroundMode, chatSessions, connections, documentEditor, isNodeDragging, isNodeResizing, loadedProjectId, nodes, pageScope, projectId, showImageInfo, updateProject]);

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
    }, [loadedProjectId, projectId, updateProject, viewport]);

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
    const historyReferenceKey = useMemo(() => selectHistoryReferenceKey(nodes), [nodes, selectHistoryReferenceKey]);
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
    });

    const intersectingNodes = useMemo(() => {
        const width = size.width || containerRef.current?.clientWidth || 1280;
        const height = size.height || containerRef.current?.clientHeight || 800;
        // Keep a 240px screen-space overscan margin around the viewport so nodes near edges
        // never unmount/remount thrash media or clip node titles sitting above node bounds.
        const origin = focusTransition.origin || viewport;
        const overscan = 240 / Math.max(Math.min(viewport.k, origin.k), 0.1);
        const viewLeft = Math.min(-viewport.x / viewport.k, -origin.x / origin.k) - overscan;
        const viewTop = Math.min(-viewport.y / viewport.k, -origin.y / origin.k) - overscan;
        const viewRight = Math.max((width - viewport.x) / viewport.k, (width - origin.x) / origin.k) + overscan;
        const viewBottom = Math.max((height - viewport.y) / viewport.k, (height - origin.y) / origin.k) + overscan;

        return nodes.filter((node) => node.position.x + node.width > viewLeft && node.position.x < viewRight && node.position.y + node.height > viewTop && node.position.y < viewBottom);
    }, [nodes, size.height, size.width, viewport.k, viewport.x, viewport.y, focusTransition.origin]);

    // The desktop editor is portaled by its node. Keep that one owner alive
    // across culling so a pan cannot destroy focus or an IME composition.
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
            let changed = false;
            const next: typeof current = {};
            for (const [nodeId, candidates] of Object.entries(current)) {
                const node = nodes.find((item) => item.id === nodeId);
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
    }, [mediaScope, nodes, transientImageByNode]);

    useEffect(() => {
        setTransientMediaByNode(current => {
            let changed = false;
            const next: typeof current = {};
            for (const [nodeId, preview] of Object.entries(current)) {
                const node = nodes.find(item => item.id === nodeId);
                if (preview.scope === mediaScope && node && (node.type === "audio" ? node.metadata?.audioTaskId : node.metadata?.videoTaskId) === preview.taskId && node.metadata?.generationRunId === preview.runId) next[nodeId] = preview;
                else changed = true;
            }
            return changed ? next : current;
        });
    }, [mediaScope, nodes]);

    const overview = isCanvasOverviewScale(viewport.k);
    const outline = isCanvasOutlineScale(viewport.k, touchMode);
    const previousOverview = useRef(overview);
    useEffect(() => {
        if (overview !== previousOverview.current || (overviewNodeId && !visibleNodes.some((node) => node.id === overviewNodeId))) setOverviewNodeId(null);
        previousOverview.current = overview;
    }, [overview, overviewNodeId, visibleNodes]);
    useEffect(() => setOverviewNodeId(null), [mediaScope]);

    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const hideConnections = useCanvasPreferencesStore(state => state.hideConnections);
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
    // The toolbar follows a single selected node selected by click, creation, marquee, or keyboard.
    // A selected node keeps its toolbar while moving.
    const singleSelectedNodeId = selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null;
    const toolbarNode = singleSelectedNodeId ? nodeById.get(singleSelectedNodeId) || null : null;
    const infoNode = infoNodeId ? nodeById.get(infoNodeId) || null : null;
    const imageToolSourceInvalid = (source: CanvasNodeData) => {
        const current = nodeById.get(source.id);
        return !editorAccess.canEdit() || current?.type !== source.type || (source.metadata?.storageKey
            ? current?.metadata?.storageKey !== source.metadata.storageKey
            : Boolean(current?.metadata?.storageKey) || current?.metadata?.content !== source.metadata?.content);
    };
    const cropSource = useCanvasOriginalNode(cropTargetNode, mediaScope);
    // Keep the original captured at opening; replacement must never rebase a drawing silently.
    const annotationSource = useCanvasOriginalNode(annotationTarget?.source || null, mediaScope);
    // 标注弹窗只在真正打开时下载；下载失败只记录在这里，交给局部提示，不交给路由的整页错误。
    useEffect(() => {
        if (!annotationTarget || annotationDialogLoad) return;
        let active = true;
        void import("@/components/canvas/canvas-node-annotation-dialog").then(
            (module) => { if (active) setAnnotationDialogLoad({ status: "ready", Dialog: module.CanvasNodeAnnotationDialog }); },
            (reason) => { if (active) setAnnotationDialogLoad({ status: "failed", staleRelease: isAnnotationModuleFetchFailure(reason) }); },
        );
        return () => { active = false; };
    }, [annotationTarget, annotationDialogLoad]);
    useEffect(() => {
        if (!annotationTarget || annotationTarget.invalid) return;
        const source = annotationTarget.source;
        const check = () => {
            const current = documentEditor.read().nodes.find(node => node.id === source.id);
            const sameMedia = source.metadata?.storageKey ? current?.metadata?.storageKey === source.metadata.storageKey : !current?.metadata?.storageKey && current?.metadata?.content === source.metadata?.content;
            if (!editorAccess.canEdit() || current?.type !== source.type || !sameMedia) {
                annotationTarget.lifetime.abort();
                setAnnotationTarget(target => target?.source === source ? { ...target, invalid: true } : target);
            }
        };
        const unsubscribe = documentEditor.subscribe(check);
        const unsubscribeAccess = editorAccess.subscribeInvalidation(check);
        check();
        return () => { unsubscribe(); unsubscribeAccess(); };
    }, [annotationTarget, documentEditor, editorAccess]);
    const AnnotationDialogComponent = annotationDialogLoad && annotationDialogLoad.status === "ready" ? annotationDialogLoad.Dialog : null;
    const annotationDialogFailure = annotationDialogLoad && annotationDialogLoad.status === "failed" ? annotationDialogLoad : null;
    const splitSource = useCanvasOriginalNode(splitTargetNode, mediaScope);
    const upscaleSource = useCanvasOriginalNode(upscaleNodeId ? nodeById.get(upscaleNodeId) || null : null, mediaScope);
    const superResolveSource = useCanvasOriginalNode(superResolveNodeId ? nodeById.get(superResolveNodeId) || null : null, mediaScope);
    const [cropNode, splitNode, upscaleNode, superResolveNode] = [cropSource.node, splitSource.node, upscaleSource.node, superResolveSource.node];
    const contextMenuNode = contextMenu?.type === "node" ? nodeById.get(contextMenu.nodeId) || null : null;
    const previewBaseNode = previewNodeId ? nodeById.get(previewNodeId) || null : null;
    useCanvasPreviewRetention(nodes, mediaScope);
    const previewSlot = previewImageId ? previewBaseNode?.metadata?.images?.find((image) => image.id === previewImageId) : undefined;
    const previewNode = previewBaseNode && previewSlot ? { ...previewBaseNode, metadata: { ...previewBaseNode.metadata, ...previewSlot } } : previewBaseNode;
    const previewDisplayNode = useMemo(() => previewNode?.type === "image"
        ? canvasTaskImageDisplayNode(previewNode, resolveCanvasTaskImagePreview(previewNode, transientImageByNode[previewNode.id], mediaScope, previewImageId || undefined))
        : resolveCanvasOpenedTaskMedia(previewNode, previewTaskMedia, mediaScope), [previewNode, previewTaskMedia, transientImageByNode, previewImageId, mediaScope]);
    useEffect(() => { if (!previewNodeId) setPreviewTaskMedia(undefined); }, [previewNodeId]);
    useEffect(() => { setPreviewNodeId(null); setPreviewTaskMedia(undefined); }, [mediaScope]);
    const failedOriginalRead = [upscaleSource, superResolveSource].find((source) => source.error);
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
    // The full-canvas catalog is only needed while the @ picker is open. Reading the
    // latest ref here keeps node dragging and canvas selection off this code path.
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
    }, [projectId, size, setViewport, focusTransition.cancel]);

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
        [size, focusTransition.start],
    );

    const returnToWorkPosition = useCallback(() => {
        const project = useCanvasStore.getState().openProject(projectId);
        const recentNode = resolveCanvasRecentEditedNode(nodesRef.current, project?.recentEditedNodeIds || []);
        if (recentNode) focusNode(recentNode.id);
        else resetViewport();
        blankViewportPromptDismissedRef.current = false;
        setBlankViewportPromptVisible(false);
    }, [focusNode, projectId, resetViewport]);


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
        // A toolbar command can keep focus inside the prompt. End its editing
        // group explicitly so that undo is not blocked waiting for a blur.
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
        // Undo can bring back a deleted accepted task. Reattach to that identity;
        // neither a history entry nor this recovery path may create another task.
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
    }, [documentEditor, editorAccess.canEdit, pollVideoNodeTask, projectId]);
    const undoCanvas = useCallback(() => stepHistory("undo"), [stepHistory]);
    const redoCanvas = useCallback(() => stepHistory("redo"), [stepHistory]);

    const leaveCanvas = useCallback(async (action: () => void) => {
        if (leaveInFlightRef.current || pageScope.signal.aborted) return false;
        leaveInFlightRef.current = true;
        const endTiming = beginCanvasSaveTiming(projectId, "leave");
        let timingOutcome: "completed" | "failed" | "cancelled" = "cancelled";
        let timingFailure: CanvasSaveTimingFailure | undefined;
        let navigating = false;
        setLeavingCanvas(true);
        try {
            for (;;) {
                if (composingControlRef.current) {
                    message.info("请先完成当前文字输入，再离开画布");
                    return false;
                }
                if (editorAccess.canEditLocally() && !commitCanvasSaveRef.current()) return false;
                const interaction = interactionRevisionRef.current;
                await prepareCanvasProjectLeave(projectId, () => saveCloudProjectNowRef.current(projectId, flushCanvasLocalSave));
                if (pageScope.signal.aborted) return false;
                if (interaction !== interactionRevisionRef.current) continue;
                navigating = true;
                action();
                timingOutcome = "completed";
                return true;
            }
        } catch (error) {
            timingOutcome = "failed";
            timingFailure = canvasLeaveTimingFailure(projectId, error, navigating);
            if (!pageScope.signal.aborted) message.error("尚未安全保存，已留在当前画布。请重试保存，或先导出备份。");
            return false;
        } finally { endTiming(timingOutcome, timingFailure ? { failure: timingFailure } : undefined); setLeavingCanvas(false); leaveInFlightRef.current = false; }
    }, [editorAccess.canEdit, message, pageScope.signal, projectId]);

    const navigationBlocker = useBlocker(useCallback<BlockerFunction>(({ currentLocation, nextLocation }) =>
        loadedProjectId === projectId && currentLocation.pathname !== nextLocation.pathname
        && Boolean(useCanvasStore.getState().openProject(projectId)), [loadedProjectId, projectId]));
    const navigationBlockerRef = useRef(navigationBlocker);
    navigationBlockerRef.current = navigationBlocker;
    useEffect(() => {
        if (navigationBlocker.state !== "blocked" || leaveInFlightRef.current || navigationResolutionInFlightRef.current) return;
        navigationResolutionInFlightRef.current = true;
        // A second navigation replaces the destination while the same save is
        // pending. Only its owner may resolve/reset the latest router blocker.
        void leaveCanvas(() => {
            const latest = navigationBlockerRef.current;
            if (latest.state === "blocked") latest.proceed();
        }).then(left => {
            const latest = navigationBlockerRef.current;
            if (!left && latest.state === "blocked") latest.reset();
        }).finally(() => { navigationResolutionInFlightRef.current = false; });
    }, [leaveCanvas, navigationBlocker]);

    const createAndOpenProject = useCallback(() => {
        void leaveCanvas(() => {
            const id = createProject(t("canvas.defaultTitle", { count: useCanvasStore.getState().projects.length + 1 }));
            navigate(`/canvas/${id}`);
        });
    }, [createProject, leaveCanvas, navigate, t]);

    const deleteCurrentProject = useCallback(() => {
        modal.confirm({
            title: t("canvas.project.deleteTitle"),
            content: "删除后将从本地移除当前画布工程，此操作不可撤销。如有需要，建议先通过左上角菜单“导出备份 (.zip)”保存。",
            okText: t("common.delete"),
            cancelText: t("common.cancel"),
            okButtonProps: { danger: true },
            onOk: async () => {
                try {
                    deleteProjects([projectId]);
                    await flushCanvasLocalSave(projectId);
                    await window.desktopApi?.deleteProjectBackupJson(projectId).catch(() => {});
                } catch (error) {
                    message.error(t(isCanvasLocalSaveConflictError(error) ? "canvas.localConflict.deleteBlocked" : "canvas.localSave.error"));
                    return;
                }
                projectActiveRef.current = false;
                abortGenerationRequests(generationRequestsRef.current, () => true);
                videoPollIdsRef.current.clear();
                scheduleGenerationRetention();
                navigate("/canvas");
            },
        });
    }, [deleteProjects, message, modal, navigate, projectId, t]);

    const exportCurrentProject = useCallback(async () => {
        const project = useCanvasStore.getState().projects.find((item) => item.id === projectId);
        if (!project) return message.error(t("canvas.projectPage.notFound"));
        const hide = message.loading(t("canvas.projectPage.exporting"), 0);
        try {
            await exportCanvasProjects([project], project.title || t("canvas.title"));
            message.success("备份已打包，已发起下载");
        } catch (error) {
            console.error(error);
            message.error(error instanceof Error ? error.message : t("canvas.sidePanel.exportFailed"));
        } finally {
            hide();
        }
    }, [message, projectId, t]);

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

    const waitForSpatialGestureEnd = useCallback((signal: AbortSignal) => new Promise<void>((resolve, reject) => {
        let unsubscribe = () => {};
        const check = () => {
            if (!signal.aborted && (nodeDraggingRef.current || resizeSession.current)) return;
            unsubscribe();
            signal.removeEventListener("abort", check);
            if (signal.aborted) reject(signal.reason);
            else resolve();
        };
        // The existing drag/resize owner clears its session before end() publishes.
        // Wait for that boundary so an unrelated import cannot split a gesture's undo.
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
                if (referenceTarget && !currentNodes.some(node => node.id === referenceTarget.id && node.type === referenceTarget.type)) throw new DOMException("参考目标已移除", "AbortError");
                const currentSource = source ? currentNodes.find(node => node.id === source.id) : undefined;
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
                    ...placement.nodes.map(node => node.id),
                    ...(currentSource ? [currentSource.id] : []),
                ]);
                if (placement.bounds) committedState = { bounds: placement.bounds, nodeIds: [...trackedIds] };
                primeCanvasUploadNodes(mediaScope, placement.nodes);
                if (referenceTarget) {
                    const sourceNodes = [...currentNodes, ...placement.nodes];
                    const validation = validateVideoEditConnectionSources(referenceTarget.id, placement.nodes.map(node => node.id), sourceNodes);
                    const existingConnections = documentEditor.read().connections;
                    const candidates = [...existingConnections, ...validation.acceptedSourceNodeIds.map(fromNodeId => ({ id: nanoid(), fromNodeId, toNodeId: referenceTarget.id }))];
                    const plan = planMaterialAwareConnection({ targetNodeId: referenceTarget.id, candidateConnections: candidates, sourceNodes, existingConnections });
                    if (plan.ok) {
                        setConnections(candidates);
                        if (plan.patch) setNodes(nodes => nodes.map(node => node.id === referenceTarget.id ? applyNodeConfigPatch(node, plan.patch!) : node));
                        if (validation.acceptedSourceNodeIds.length) setReferencePickerNodeId(current => current === referenceTarget.id ? null : current);
                    }
                    const warnings = [...validation.messages, ...(!plan.ok ? [plan.message] : [])];
                    if (warnings.length) message.warning(`素材已上传，部分参考未能加入：${warnings.join("；")}`);
                }
                setNodes(prev => {
                    const replacement = source ? placement.nodes.find(node => node.id === source.id) : undefined;
                    const additions = replacement ? placement.nodes.filter(node => node !== replacement) : placement.nodes;
                    const next = replacement
                        ? prev.map(item => item.id === replacement.id ? replacement : item)
                        : prev;
                    return additions.length ? [...next, ...additions] : next;
                });
                didCommit = true;
            });
        } catch (error) {
            if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
        }
        // Import completion never steals the user's newer selection or focused input.
        return didCommit && committedState ? committedState : false;
    }, [documentEditor, setNodes, setConnections, mediaScope, message, planMaterialAwareConnection, validateVideoEditConnectionSources]);
    const canImportFiles = useCallback(async () => !(await blockNewAccountMediaRequest(false)), [blockNewAccountMediaRequest]);
    const fileImports = useCanvasFileImports({ projectId, userId: accountId, operations: mediaOperations, signal: pageScope.signal, placementGap: nodeArrangementGap,
        beforeRun: canImportFiles, waitForCommit: waitForSpatialGestureEnd, commit: commitImportedFiles });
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

    const { writeNodeClipboard } = useCanvasClipboard({ ownerId: accountId, projectId, containerRef, screenToCanvas, getCanvasCenter, copyNodes: copySelectedNodes, pasteNodes: pasteCopiedNodes, waitForPaste: waitForSpatialGestureEnd, importImage: createImageFileNode, importText: createTextNodeFromClipboard, onError: error => message.error(canvasClipboardFailureMessage(error)) });

    const copyNodeTemplate = useCallback(async (nodeId: string) => {
        const source = nodesRef.current.find((node) => node.id === nodeId);
        if (!source) return;
        try {
            await writeNodeClipboard({ nodes: [cloneCanvasNodeForClipboard(source)], connections: [] });
            useCanvasUiStore.getState().setCanvasClipboard({ nodes: [cloneCanvasNodeForClipboard(source)], connections: [] });
            message.success("节点已复制，按 Ctrl+V 粘贴");
        } catch { message.error("无法写入剪贴板，请选中节点后按 Ctrl+C"); }
    }, [message, writeNodeClipboard]);

    const copyNodeImage = useCallback(async (nodeId: string) => {
        const source = nodesRef.current.find(node => node.id === nodeId);
        if (!source?.metadata?.storageKey && !source?.metadata?.content) return;
        try {
            await writeNodeClipboard({ nodes: [createCanvasImageClipboardNode(source)], connections: [] });
            if (!pageScope.signal.aborted) {
                useCanvasUiStore.getState().setCanvasClipboard(null);
                message.success("图片已复制");
            }
        } catch { if (!pageScope.signal.aborted) message.error("复制失败，请稍后重试"); }
    }, [writeNodeClipboard, message, pageScope]);

    const imageCopySession = useMemo(() => createCanvasImageCopySession(pageScope.signal, mediaScope, projectId), [pageScope, mediaScope, projectId]);
    useEffect(() => {
        const clear = () => clearCanvasOriginalCache(mediaScope);
        pageScope.signal.addEventListener("abort", clear, { once: true });
        const unsubscribe = editorAccess.subscribeInvalidation(clear);
        return () => { pageScope.signal.removeEventListener("abort", clear); unsubscribe(); clear(); };
    }, [pageScope, mediaScope, editorAccess.subscribeInvalidation]);
    const copyNodeImageExternal = useCallback(async (nodeId: string) => {
        const metadata = nodesRef.current.find(node => node.id === nodeId)?.metadata;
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
    }, [imageCopySession, message, pageScope]);

    const commitCanvasSave = useCallback(() => {
        if (loadedProjectId !== projectId) return false;
        const endTiming = beginCanvasSaveTiming(projectId, "commit-edit");
        try {
            if (viewportSaveTimerRef.current) {
                clearTimeout(viewportSaveTimerRef.current);
                viewportSaveTimerRef.current = null;
            }
            promptCommitRef.current?.(false);
            if (titleEditing) {
                const nextTitle = (document.activeElement instanceof HTMLInputElement ? document.activeElement.value : titleDraft).trim();
                if (nextTitle) renameProject(projectId, nextTitle, projectTitleInputStamp.current);
            }
            const editing = editSession.current;
            if (editing?.field === "title" && !editing.composing) {
                const title = editing.draft.trim();
                if (title && editing.inputStamp) pendingInputStamps.current[canvasEditItemPath("nodes", editing.nodeId) + ".title"] = editing.inputStamp;
                if (title) setNodes(prev => prev.map(node => node.id === editing.nodeId && node.title !== title ? { ...node, title } : node));
            }
            const snapshot = documentEditor.read();
            updateProject(projectId, {
                nodes: snapshot.nodes,
                connections: snapshot.connections,
                chatSessions: snapshot.chatSessions,
                activeChatId: snapshot.activeChatId,
                backgroundMode: snapshot.backgroundMode,
                showImageInfo: snapshot.showImageInfo,
                viewport: viewportRef.current,
            }, pendingInputStamps.current);
            pendingInputStamps.current = {};
            endTiming();
            return true;
        } catch (error) { endTiming("failed"); throw error; }
    }, [documentEditor, editSession, loadedProjectId, projectId, renameProject, setNodes, titleDraft, titleEditing, updateProject]);
    commitCanvasSaveRef.current = commitCanvasSave;

    const saveCurrentCanvas = useCallback(async () => {
        if (!editorAccess.canEdit()) { message.warning("当前页面没有编辑权"); return; }
        if (composingControlRef.current) {
            saveAfterCompositionRef.current = true;
            message.info("完成当前文字输入后将自动保存到本地");
            return;
        }
        if (!commitCanvasSaveRef.current()) { message.warning("画布尚未就绪，请稍后重试保存"); return; }
        if (saveInFlightRef.current) {
            saveQueuedRef.current = true;
            return;
        }
        saveInFlightRef.current = true;
        setIsManualSaving(true);
        const saveMessageKey = `canvas-save:${projectId}`;
        message.loading({ key: saveMessageKey, content: "正在保存到本地…", duration: 0 });
        const endTiming = beginCanvasSaveTiming(projectId, "manual-save");
        let timingOutcome: "completed" | "unconfirmed" | "failed" | "cancelled" = "cancelled";
        try {
            do {
                saveQueuedRef.current = false;
                commitCanvasSaveRef.current();
                const hadPendingLocalSave = Boolean(useCanvasLocalSaveStatus.getState().pendingProjects[projectId]);
                await flushCanvasLocalSave(projectId);
                // When flushCanvasLocalSave had pending changes, commitCanvasMutationBatch already awaited saveProjectBackupJson.
                const latest = useCanvasStore.getState().projects.find((project) => project.id === projectId);
                if (!hadPendingLocalSave && latest && window.desktopApi?.isDesktop) {
                    const res = await window.desktopApi.saveProjectBackupJson(latest);
                    if (!res?.ok) throw new Error("本地备份文件写入失败");
                }
            } while (saveQueuedRef.current && !pageScope.signal.aborted);
            if (!pageScope.signal.aborted) {
                timingOutcome = "completed";
                message.success({ key: saveMessageKey, content: "已保存到本地" });
            }
        } catch (error) {
            timingOutcome = "failed";
            if (!pageScope.signal.aborted) {
                message.error({ key: saveMessageKey, content: "保存未完成，请重试" });
            }
        } finally {
            endTiming(timingOutcome);
            if (pageScope.signal.aborted) message.destroy(saveMessageKey);
            saveInFlightRef.current = false;
            saveQueuedRef.current = false;
            setIsManualSaving(false);
        }
    }, [editorAccess.canEdit, projectId, message, pageScope.signal]);
    saveCurrentCanvasRef.current = saveCurrentCanvas;

    const saveShortcutHandler = useMemo(() => createCanvasSaveShortcutHandler(saveCurrentCanvas), [saveCurrentCanvas]);

    // Prompt editors own bubbling keys (caret/undo). Save must reach the page
    // before that boundary, without taking over any other editing shortcut.
    useEffect(() => {
        const save = (event: KeyboardEvent) => saveShortcutHandler(event, { allowSave: !blocksCanvasSaveTarget(event.target) });
        window.addEventListener("keydown", save, true);
        return () => window.removeEventListener("keydown", save, true);
    }, [saveShortcutHandler]);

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
                if (selectionBoxRef.current) { setSelectionBox(null); return; }
                if (dragRef.current.gesture.phase !== "idle") { finishNodeDrag(undefined, undefined, false, true); return; }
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
    }, [cancelPendingConnectionCreate, contextMenu, deleteConnection, deleteNodes, dialogNodeId, finishNodeDrag, groupSelection, infoNodeId, isNodeResizing, nodeCreatePosition, redoCanvas, resizeSession, selectedConnectionId, setBatchConnecting, setConnecting, undoCanvas, ungroupSelection]);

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
    }, [nodeSnapEnabled, setNodes]);

    const handleNodeResizeStart = useCallback((nodeId: string) => {
        resizeSnapLockRef.current = {};
        const moving = nodeSnapEnabled ? nodesRef.current.find((node) => node.id === nodeId && node.type !== CanvasNodeType.Group) : undefined;
        resizeSnapTargetsRef.current = moving ? canvasNodeSnapTargets(moving, nodesRef.current) : [];
        setSnapGuides([]);
        documentEditor.begin("resize");
        setIsNodeResizing(true);
    }, [documentEditor, nodeSnapEnabled]);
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
    }, []);

    const handleNodeContentChange = useCallback((nodeId: string, content: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, content, texts: node.metadata?.texts?.map((text) => (text.id === node.metadata?.primaryTextId ? { ...text, content } : text)) } } : node)));
    }, []);

    const handleNodeTitleChange = useCallback((nodeId: string, title: string, inputStamp?: CanvasEditStamp) => {
        if (inputStamp) pendingInputStamps.current[canvasEditItemPath("nodes", nodeId) + ".title"] = inputStamp;
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, title } : node)));
    }, []);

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
                const size = node.metadata?.freeResize ? { width: node.width, height: node.height } : fitNodeSize(image.naturalWidth || node.width, image.naturalHeight || node.height, edge, edge);
                return {
                    ...node,
                    position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 },
                    ...size,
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
    }, []);

    const historyPreflightsRef = useRef(new Map<string, CanvasNodeHistoryPreflightEntry>());
    const preserveNodeHistory = useCallback((node: CanvasNodeData) => runCanvasNodeHistoryPreflight(historyPreflightsRef.current, node, async () => {
        const readCurrent = () => nodesRef.current.find(current => current.id === node.id);
        const current = () => !pageScope.signal.aborted && editorAccess.canEdit();
        return await adoptNodeGenerationHistoryFromSource(node, adoptExistingCanvasOutput, projectId, current, readCurrent);
    }, `${accountId}:${projectId}`), [accountId, editorAccess.canEdit, pageScope.signal, projectId]);

    const selectNodeHistoryResult = useCallback((nodeId: string, record: GenerationHistoryRecord, url: string, onApplied?: () => void, prepareDisplay?: (record: GenerationHistoryRecord, signal: AbortSignal) => Promise<{ width: number; height: number } | null>) => {
        const source = documentEditor.read().nodes.find((node) => node.id === nodeId);
        if (!source || source.type !== record.kind) return;
        const selectedCard = withCanvasGenerationHistoryReceipts(source, useGenerationHistoryStore.getState().records).metadata?.generationCards?.find(card => card.id === source.metadata?.selectedGenerationCardId);
        if (!isCanvasMediaKind(source.type) && selectedCard && isCanvasGenerationCardHistoryRecoveryPending(source, selectedCard)) {
            message.warning("当前结果的历史记录尚未保存，请先恢复记录后再切换。"); return;
        }
        const apply = (selectedRecord: GenerationHistoryRecord) => {
            documentEditor.command(() => {
                setNodes((prev) => prev.map((node) => node.id === nodeId ? retainCanvasMediaOutputs(node, node, applyNodeHistoryResult(node, selectedRecord, url), nanoid) : node));
            });
            onApplied?.();
        };
        const localHistory = useGenerationHistoryStore.getState().records;
        const alreadyAssociated = hasCanvasHistoryAssociation(source, projectId, localHistory);
        prepareCanvasHistoryResult({ source, record, scope: mediaScope, documentEditor, mediaOperations, waitForCommit: waitForSpatialGestureEnd, apply, preserveSource: alreadyAssociated || isCanvasMediaKind(source.type) ? undefined : () => preserveNodeHistory(source), onPreservationError: (error) => message.error(historyPreservationErrorMessage(error)), prepareDisplay, previewTier: Math.max(source.width, source.height) * viewportRef.current.k * Math.min(window.devicePixelRatio || 1, 2) > 288 ? 1600 : 320, onUnavailable: (error) => message.warning(canvasHistoryReadError(error)) });
    }, [documentEditor, mediaOperations, mediaScope, message, preserveNodeHistory, projectId, setNodes, waitForSpatialGestureEnd]);

    const duplicateNodeHistoryResult = useCallback((nodeId: string, record: GenerationHistoryRecord, url: string, screenPosition: Position) => {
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
        prepareCanvasHistoryResult({ source, record, scope: mediaScope, documentEditor, mediaOperations, waitForCommit: waitForSpatialGestureEnd, apply, onUnavailable: () => message.warning("历史素材原件暂时无法读取，未创建副本") });
    }, [documentEditor, mediaScope, mediaOperations, message, screenToCanvas, setNodes, setConnections, waitForSpatialGestureEnd]);

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string, document?: CanvasPromptDocument) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, { prompt, promptDocument: document }) : node)));
    }, []);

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
            const nextNodes = current.nodes.map(node => node.id === nodeId ? nextNode : node);
            if ((patch.audioVoiceLibraryEntryId || patch.audioCloneSampleAssetId) && effectiveConfig.channelMode === "remote") {
                const config = buildGenerationConfig(effectiveConfig, nextNode, "audio");
                const model = matchRemoteModel(platformDirectory.models, config.model, "audio");
                const context = buildNodeGenerationContext(nodeId, nextNodes, plan.connections, "");
                const counts = { image: context.referenceImages.length, video: context.referenceVideos.length, audio: context.referenceAudios.length + (config.audioCloneSampleAssetId ? 1 : 0) };
                const compatibility = evaluateSelectedMaterialCompatibility(model, "audio", counts, config);
                if (!compatibility.compatible) { message.info(formatMaterialIncompatibilityTooltip(compatibility)); return false; }
            }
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
    }, [applyVideoEditCleanup, documentEditor, editorAccess, effectiveConfig, getVideoEditDurationLimit, message, platformDirectory.models]);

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

    const reportDownloadTiming = useCallback((timing: CanvasDownloadTiming) => {
        reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId, category: "media", event: "download_timing",
            stage: timing.stage, durationMs: timing.durationMs, nodeId: timing.nodeId, sourceKind: timing.sourceKind, count: timing.samples,
            readStage: timing.readStage, actual: timing.bytes, unit: "bytes",
            code: timing.shared ? "SHARED_READ" : "OWN_READ", outcome: timing.outcome === "completed" ? "completed" : "failed",
            ...(timing.outcome === "cancelled" ? { code: "DOWNLOAD_CANCELLED" } : {}),
        });
    }, [accountId, projectId]);
    const downloadTasks = useMemo(() => cloudProjectId ? { scope: mediaScope, projectId: cloudProjectId, previews: transientMediaByNode, imagePreviews: transientImageByNode } : undefined, [cloudProjectId, mediaScope, transientMediaByNode, transientImageByNode]);
    const { download: downloadCanvasMedia, pendingNodeIds: downloadingNodeIds } = useCanvasMediaDownload(mediaScope, pageScope.signal, nodes, connections, reportDownloadTiming, downloadTasks);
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
        platformDirectory,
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
    }, []);

    const handleImageInputChange = useCallback(async (input: HTMLInputElement) => {
        const files = Array.from(input.files || []).filter(isImportableCanvasMediaFile);
        if (!files.length) { uploadTargetRef.current = null; input.value = ""; return; }
        if (fileInputBusyRef.current) return;
        const target = uploadTargetRef.current;
        const selectedFiles = input.files;
        const source = target?.nodeId ? documentEditor.read().nodes.find(node => node.id === target.nodeId) : undefined;
        const referenceTarget = target?.referenceNodeId ? documentEditor.read().nodes.find(node => node.id === target.referenceNodeId) : undefined;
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
        if (nodeId) setReferencePickerNodeId(current => current === nodeId ? null : current);
        input.value = "";
        input.click();
    }, [handleImageInputChange]);
    const handleDrop = useCallback(async (event: ReactDragEvent<HTMLDivElement>) => {
        event.preventDefault();
        const files = Array.from(event.dataTransfer.files).filter(isImportableCanvasMediaFile);
        if (files.length) await importCanvasFiles(files, screenToCanvas(event.clientX, event.clientY));
    }, [importCanvasFiles, screenToCanvas]);
    const handlePromptPasteFiles = useCallback(async (nodeId: string, files: File[]) => {
        const mediaFiles = files.filter(isImportableCanvasMediaFile);
        if (!mediaFiles.length) return;
        const target = documentEditor.read().nodes.find(node => node.id === nodeId);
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

    const startTitleEditing = useCallback(() => {
        projectTitleInputStamp.current = undefined;
        setTitleDraft(currentProject?.title || t("canvas.projectPage.untitledCanvas"));
        setTitleEditing(true);
    }, [currentProject?.title, t]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle) renameProject(projectId, nextTitle, projectTitleInputStamp.current);
        setTitleEditing(false);
    }, [projectId, renameProject, titleDraft]);

    const preventCanvasContextMenu = useCallback((event: ReactMouseEvent) => {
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
    }, [screenToCanvas]);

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
        platformDirectory,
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
        [screenToCanvas, size.height, size.width, t],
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
        [documentEditor, insertCanvasText, mediaScope, message, screenToCanvas, size.height, size.width],
    );

    // Memoize every callback and render function passed to CanvasNode.
    // CanvasNode uses React.memo, but new prop references would invalidate it on every render and rerender every node
    // during click, hover, or viewport changes, which is especially expensive for Markdown. These useCallback values
    // and their memoized map/handler dependencies remain stable during interaction, so unchanged nodes do not rerender.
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
    const recoverGenerationCard = useCallback(async (nodeId: string, cardId: string) => {
        if (pageScope.signal.aborted || !editorAccess.canEdit()) return;
        const node = nodesRef.current.find(item => item.id === nodeId);
        const card = node?.metadata?.generationCards?.find(item => item.id === cardId);
        const view = node && card ? resolveCanvasGenerationCardView(node, card) : undefined;
        if (node && card && view?.historyRecoveryPending) {
            const metadata = node.metadata!;
            const image = card.kind === "image" ? view.recoveryImage : undefined;
            const link = documentEditor.prepareGenerationHistoryLink({
                projectId, nodeId, card: { ...card },
                media: { imageId: image?.id, content: image ? image.content : metadata.content, storageKey: image ? image.storageKey : metadata.storageKey, runId: metadata.generationRunId },
            });
            if (!link) return;
            try {
                const record = await recordDurableOutput({ status: "success", kind: card.kind, origin: "ai", source: "canvas-history-repair", canvasNodeId: canvasNodeHistoryKey(projectId, nodeId), title: node.title, prompt: metadata.generationPrompt || metadata.prompt, model: metadata.model, storageKey: image ? image.storageKey : metadata.storageKey, fallbackUrl: image ? image.content : metadata.content, width: image ? image.naturalWidth : metadata.naturalWidth, height: image ? image.naturalHeight : metadata.naturalHeight, bytes: image ? image.bytes : metadata.bytes, mimeType: image ? image.mimeType : metadata.mimeType, durationMs: metadata.durationMs });
                if (pageScope.signal.aborted || !editorAccess.canEdit()) return;
                if (record) {
                    link.complete(record.id);
                    nodesRef.current = documentEditor.read().nodes;
                } else message.warning("结果已保留，但历史仍未保存，请释放浏览器空间后重试。");
            } finally {
                link.dispose();
            }
            return;
        }
        message.warning("任务记录暂时不可用，请刷新后重试恢复；不会重新提交生成。");
    }, [message, projectId, documentEditor, pageScope.signal, editorAccess.canEdit]);
    const selectGenerationCard = useCallback((nodeId: string, cardId: string) => {
        documentEditor.command(() => setNodes(previous => previous.map(node => {
            if (node.id !== nodeId) return node;
            const card = node.metadata?.generationCards?.find(value => value.id === cardId);
            return card && resolveCanvasGenerationCardView(node, card).selectable ? { ...node, metadata: { ...node.metadata, selectedGenerationCardId: cardId } } : node;
        })));
    }, [documentEditor, setNodes]);
    const deleteGenerationCard = useCallback((nodeId: string, cardId: string) => {
        documentEditor.command(() => setNodes(previous => previous.map(node => {
            if (node.id !== nodeId) return node;
            const card = node.metadata?.generationCards?.find(value => value.id === cardId);
            const failedImages = card ? resolveCanvasGenerationCardView(node, card).failedImages : [];
            return failedImages.reduce((current, image) => deleteCanvasImageTaskSlot(current, image.id), deleteCanvasGenerationCard(node, cardId));
        })), "user");
    }, [documentEditor, setNodes]);
    const deleteGenerationCards = useCallback((nodeId: string, cardIds: string[]) => {
        if (!cardIds.length) return;
        documentEditor.command(() => setNodes(previous => previous.map(node => node.id === nodeId ? cardIds.reduce((current, cardId) => {
            const card = current.metadata?.generationCards?.find(value => value.id === cardId);
            const failedImages = card ? resolveCanvasGenerationCardView(current, card).failedImages : [];
            return failedImages.reduce((value, image) => deleteCanvasImageTaskSlot(value, image.id), deleteCanvasGenerationCard(current, cardId));
        }, node) : node)), "user");
    }, [documentEditor, setNodes]);
    const renderNodeHistory = useCallback((item: CanvasNodeData) => <CanvasNodeHistory projectId={projectId} node={item} onSelect={selectNodeHistoryResult} onCopy={duplicateNodeHistoryResult} onSelectGenerationCard={selectGenerationCard} onDeleteGenerationCard={deleteGenerationCard} onDeleteGenerationCards={deleteGenerationCards} onRecoverGenerationCard={recoverGenerationCard} />, [projectId, selectNodeHistoryResult, duplicateNodeHistoryResult, selectGenerationCard, deleteGenerationCard, deleteGenerationCards, recoverGenerationCard]);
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
        const taskContent = node.type === "video" ? canvasTaskVideoContentPath(node.metadata?.content)
            : node.type === "audio" && taskId && node.metadata?.content === `/api/v1/audios/${encodeURIComponent(taskId)}/content` ? node.metadata.content : undefined;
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
        cancelSelection: finishCanvasSelection,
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
    }), [cancelPendingConnectionCreate, deselectCanvas, dialogNodeId, finishCanvasSelection, finishConnectionDrag, finishNodeDrag, nodeById, openConnectionMenuAt, openNodeMenuAt, referencePickerNodeId, selectConnection, selectNodeByEvent, startCanvasSelection, startConnectionDrag, startNodeDrag, updateCanvasSelection, updateConnectionDrag, updateNodeDrag, visibleConnections]);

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

    const saveScenePlan = async (scene: SceneDocument, signal: AbortSignal, images: ReadonlyMap<string, string>) => {
        const target = scenePlanTarget;
        const current = target && documentEditor.read().nodes.find(node => node.id === target.id);
        if (!target || !current || current.type !== "scene-plan" || current.metadata?.scenePlan !== target.metadata?.scenePlan) {
            throw new Error("原调度图已变化，未覆盖新内容；当前编辑稿仍保留");
        }
        // Cloud receipts may replace a local file key while this draft is open.
        // Capture the current carrier after checking the editable layout version.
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
                const latest = document.nodes.find(node => node.id === target.id);
                if (!latest || latest.type !== "scene-plan" || latest.metadata?.scenePlan !== target.metadata?.scenePlan
                    || latest.metadata?.scenePlanOutputId !== current.metadata?.scenePlanOutputId) {
                    throw new Error("原调度图已变化，未覆盖新内容；当前编辑稿仍保留");
                }
                const result = scenePlanSaveResult(document, target.id, metadata, historyId);
                assertScenePlanFitsCanvas({ ...document, ...result, title: "", viewport: { x: 0, y: 0, k: 1 }, recentEditedNodeIds: [] });
                return result;
            };
            prepareResult();
            await waitForSpatialGestureEnd(operation.signal);
            const result = prepareResult(metadata.generationHistoryRecordId);
            const apply = () => documentEditor.command(() => { setNodes(result.nodes); setConnections(result.connections); });
            operation.commit(apply);
            startCanvasLocalImageResult(metadata.storageKey);
        } catch (error) {
            if (operation.signal.aborted) throw new Error("节点、页面或编辑权限已变化，未覆盖原图；当前编辑稿仍保留");
            throw error;
        } finally {
            operation.dispose();
        }
    };

    // These controls do not consume node positions. Preserve their element
    // identity while the live document moves, including their open popovers.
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
    />, [blankViewportPromptVisible, returnToWorkPosition, t, accountId, projectId, mediaScope, fileImports.feedback, fileImports.retry, fileImports.dismiss, theme, backgroundMode, canvasTool, createNode, handleUploadRequest, historyState.canRedo, historyState.canUndo, redoCanvas, setBackgroundMode, setCanvasTool, undoCanvas]);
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
    />, [size.width, backgroundMode, colorTheme, isMiniMapOpen, resetViewport, setBackgroundMode, setZoomScale, viewport.k, canvasMinScale]);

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
                // The input commits its final IME text later in this event's bubble phase.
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
                // Let the control commit its final value before closing its history entry.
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
                <CanvasTopBar projectId={projectId} title={currentProject?.title || t("canvas.projectPage.untitledCanvas")} titleDraft={titleDraft} isTitleEditing={titleEditing} onTitleDraftChange={(value) => { projectTitleInputStamp.current = nextCanvasEditStamp(); setTitleDraft(value); }} onStartTitleEditing={startTitleEditing} onFinishTitleEditing={finishTitleEditing} onCancelTitleEditing={() => setTitleEditing(false)} canUndo={historyState.canUndo} canRedo={historyState.canRedo} onHome={() => navigate("/")} onProjects={() => navigate("/canvas")} onCreateProject={createAndOpenProject} onDeleteProject={deleteCurrentProject} onExportProject={exportCurrentProject} onImportImage={() => handleUploadRequest()} onUndo={undoCanvas} onRedo={redoCanvas} cloudState={cloudState} cloudBlockedReason={cloudBlockedReason} isManualSaving={isManualSaving} onRetrySave={saveCurrentCanvas} mobileOpen={mobileSidePanelOpen} onMobileOpenChange={setMobileSidePanelOpen} />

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
                        {!outline && !focusTransition.origin ? <CanvasConnectionHandles nodes={visibleNodes} viewport={viewport} containerRef={containerRef} connectingHandle={connectingParams} interactionActive={isNodeDragging || isNodeResizing || Boolean(selectionBox)} referenceSelectionActive={Boolean(referencePickerNodeId)} selectedNodeIds={selectedNodeIds} onConnectStart={handleConnectStart} /> : null}
                    </>}
                >
                    {fileImports.feedback.flatMap(batch => batch.placeholders.map(item => <div key={`${batch.id}:${item.index}`} data-canvas-import-placeholder role="status" className="absolute z-[70] flex items-center justify-center rounded-xl text-xs pointer-events-none" style={{ left: item.x, top: item.y, width: item.width, height: item.height, background: theme.canvas.background, color: theme.node.text }}>
                        <span>{batch.failures.some(failure => failure.index === item.index) ? "导入失败" : "0%"}</span>
                    </div>))}
                    <svg className="absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible" style={{ pointerEvents: "none", zIndex: 0 }}>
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
                        {!outline && connectingParams ? <ActiveConnectionPath node={nodeById.get(connectingParams.nodeId)} handle={connectingParams} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} /> : null}
                        {!outline && batchConnecting ? <ActiveBatchConnectionPath anchor={batchConnecting.anchor} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} /> : null}
                    </svg>

                    <CanvasViewportContext.Provider value={viewport}>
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
                            mediaSuspended={node.type === CanvasNodeType.Video ? Boolean(outline || previewNodeId || isNodeDragging || isNodeResizing || isPinching || selectionBox) : undefined}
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
                    </CanvasViewportContext.Provider>

                    {snapGuides.length > 0 && <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible" style={{ zIndex: 60 }}>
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
                    <CanvasSelectionToolbar nodes={selectedNodes} viewport={viewport} viewportSize={size} showToolbar={!isNodeDragging && !isNodeResizing && !focusTransition.origin} canDownload={selectedNodesCanDownload} downloading={selectedNodes.some((node) => downloadingNodeIds.has(node.id))} canArrange canGroup={canGroupSelection} canUngroup={canUngroupSelection} batchSourceIds={!referencePickerNodeId && canStartBatchConnection ? batchConnectionSourceIds : []} onDownload={() => downloadCanvasMedia(selectedNodes)} onArrange={arrangeSelection} onGroup={groupSelection} onUngroup={() => ungroupSelection()} onBatchConnectStart={handleBatchConnectStart} />
                ) : null}

                {canvasToolbar}

                {isMiniMapOpen ? <Minimap nodes={nodes} viewport={viewport} viewportSize={size} onViewportChange={next => setViewport(next, "minimap")} /> : null}

                {canvasZoomControls}
                <Modal open={Boolean(failedOriginalRead)} title="素材原件暂时无法读取" okText="重试读取" cancelText="关闭" onOk={() => failedOriginalRead?.retry()} onCancel={() => { setCropTargetNode(null); setSplitTargetNode(null); setUpscaleNodeId(null); setSuperResolveNodeId(null); setAngleTargetNode(null); setPreviewNodeId(null); }}><p>节点和原件引用已保留，可以重试读取后继续操作。</p></Modal>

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

                <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} onClose={() => setInfoNodeId(null)} />
                {scenePlanTarget && <ScenePlanDialogLoader key={scenePlanTarget.id} node={scenePlanTarget} backgroundCandidates={connections.filter(c => c.toNodeId === scenePlanTarget.id).flatMap(c => {
                    const source = nodeById.get(c.fromNodeId);
                    return source?.type === "image" && (source.metadata?.storageKey || source.metadata?.content) ? [{ id: source.id, scope: mediaScope, name: source.title || "画布图片", storageKey: source.metadata.storageKey, url: source.metadata.content }] : [];
                })} onSave={saveScenePlan} onClose={()=>setScenePlanTarget(null)} invalid={!editorAccess.editable || !nodeById.has(scenePlanTarget.id) || nodeById.get(scenePlanTarget.id)?.metadata?.scenePlan!==scenePlanTarget.metadata?.scenePlan} />}
                {annotationTarget ? annotationDialogFailure ? (
                    <CanvasAnnotationDialogUnavailable onClose={() => { setAnnotationTarget(null); setAnnotationDialogLoad(null); }} staleRelease={annotationDialogFailure.staleRelease} />
                ) : AnnotationDialogComponent ? (
                    <AnnotationDialogComponent dataUrl={annotationSource.node?.metadata?.content || ""} source={{ node: annotationTarget.source, scope: mediaScope, error: annotationSource.error, retry: annotationSource.retry }} title={annotationTarget.source.title} invalidReason={annotationTarget.invalid ? "原图片或编辑权限已变化，编辑稿已保留，请退出后重新打开" : undefined} onClose={() => setAnnotationTarget(null)} onConfirm={(payload, signal) => annotateImageNode(annotationSource.node!, payload, signal)} localEdit={annotationTarget.localEdit ? { config: buildGenerationConfig(effectiveConfig, annotationTarget.source, "image"), onGenerate: (payload, signal) => submitLocalImageEdit(annotationSource.node!, payload, signal, true), onImport: (payload, signal) => submitLocalImageEdit(annotationSource.node!, payload, signal, false) } : undefined} />
                ) : (
                    <CanvasAnnotationDialogPending node={annotationTarget.source} onClose={() => setAnnotationTarget(null)} />
                ) : null}
                {cropTargetNode ? <CanvasNodeCropDialog dataUrl={cropNode?.metadata?.content || ""} source={{ node: cropTargetNode, scope: mediaScope, invalid: imageToolSourceInvalid(cropTargetNode), error: cropSource.error, retry: cropSource.retry }} open onClose={() => setCropTargetNode(null)} onConfirm={(crop, signal) => cropImageNode(cropNode!, crop, signal)} /> : null}
                {splitTargetNode ? <CanvasNodeSplitDialog dataUrl={splitNode?.metadata?.content || ""} source={{ node: splitTargetNode, scope: mediaScope, invalid: imageToolSourceInvalid(splitTargetNode), error: splitSource.error, retry: splitSource.retry }} open onClose={() => setSplitTargetNode(null)} onConfirm={(params, signal) => splitImageNode(splitNode!, params, signal)} /> : null}

                {upscaleNode?.metadata?.content ? (
                    <CanvasNodeUpscaleDialog dataUrl={upscaleNode.metadata.content} open={Boolean(upscaleNode)} onClose={() => setUpscaleNodeId(null)} onConfirm={(params, signal) => upscaleImageNode(upscaleNode!, params, signal)} />
                ) : null}

                <Modal title={t("canvas.projectPage.superResolve")} open={Boolean(superResolveNode?.metadata?.content)} centered footer={null} onCancel={() => setSuperResolveNodeId(null)}>
                    <div className="py-8 text-center text-base font-medium">{t("canvas.projectPage.notImplemented")}</div>
                </Modal>

                {angleTargetNode ? <CanvasNodeAngleDialog source={{ node: angleTargetNode, scope: mediaScope, invalid: imageToolSourceInvalid(angleTargetNode) }} open onClose={() => setAngleTargetNode(null)} onConfirm={(params, signal) => generateAngleNode(angleTargetNode, params, signal)} /> : null}

                {previewNode ? <CanvasNodeMediaDetail mediaOperations={mediaOperations} key={previewNode.id} projectId={projectId} node={previewNode} displayNode={previewDisplayNode || undefined} mediaScope={mediaScope} origin={previewOrigin}
                    onSelect={(nodeId, record, url, prepareDisplay) => { if (!editorAccess.canEdit()) return; selectNodeHistoryResult(nodeId, record, url, () => setPreviewImageId(null), prepareDisplay); }}
                    onDownload={node => downloadCanvasMedia([node], previewImageId || undefined)} onSaveAsset={node => void saveNodeAsset(node)}
                    onClose={() => { setPreviewNodeId(null); setPreviewImageId(null); }} /> : null}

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

                <AssetPickerModal open={assetPickerOpen} onInsert={handleAssetInsert} onClose={() => setAssetPickerOpen(false)} />
            </section>
            </CanvasLayoutContext.Provider>
            </CanvasPromptLibraryProvider>
        </main>
        </ConfigProvider>
    );
}
