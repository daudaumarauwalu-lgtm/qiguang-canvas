import { imageOperationInputError, orderSwapFaceImages } from "@/lib/canvas/canvas-image-operation";
import { insertCanvasVideoFrame } from "./canvas-video-frame";
import { createCanvasVersionAdoption } from '@/lib/canvas/canvas-version-adoption';
import "@/components/canvas/canvas-assistant-selection.css";
import { CanvasReadingStyles } from "@/components/canvas/canvas-reading-styles";
import { ScenePlanDialogLoader } from "@/components/canvas/scene-plan-dialog-loader";
import type { SceneDocument } from "@/features/scene-plan/core/types";
import { checkImageMaterialSpecs } from "@/lib/canvas/canvas-image-material-specs";
import { captureCanvasMediaOrigin } from "@/components/canvas/canvas-media-motion";
import { useCanvasNodeMotion, type CanvasExitTiming } from "@/components/canvas/canvas-node-motion";
import { indexCanvasConnections, canvasSelectedRoutes } from "@/lib/canvas/canvas-connection-routes";
import { primeCanvasUploadNodes, clearCanvasUploadPrimes } from "@/services/canvas-upload-status";
import type { CanvasSharedTextState } from "@/lib/canvas/canvas-shared-text-document";
import { createCanvasEvidenceRecovery, type CanvasRecoveryRequest } from "@/services/canvas-evidence-recovery";
import { beginCanvasSaveTiming, type CanvasSaveTimingFailure } from "@/services/canvas-save-timing";
import { nextCanvasEditStamp } from "@/services/canvas-edit-clock";
import { canvasEditItemPath, type CanvasEditStamp } from "@/lib/canvas/canvas-edit-order";
import { canvasHistoryReferenceSignature, retainCanvasMediaOutputs, isCanvasMediaKind, reconcileCanvasImagePrimary, hasDanglingCanvasImagePrimary, canvasNodeHistoryMediaOutputs } from "@/lib/canvas/canvas-generation-history-association";
import { recordHistoryPreservationDiagnostic } from "@/services/canvas-history-preservation-diagnostics";
import { readGenerationHistoryIndex } from "@/services/generation-history";
import { publishCanvasGenerationProgress, clearCanvasGenerationProgress } from "@/lib/canvas/canvas-generation-progress";
import type { GenerationProgressObservation } from "@/services/api/generation-progress";
import { canvasNodeStatusTaskId, canvasVideoReviewOwnsSelection, observeCanvasGenerationCard, canvasVideoTaskSaveFailed, deleteCanvasGenerationCard, discardCanvasGenerationPreparationCard, isCanvasGenerationHistoryCard, isCanvasGenerationCardHistoryRecoveryPending, resolveCanvasGenerationCardView, selectedCanvasGenerationCardView, withCanvasGenerationHistoryReceipts } from "@/lib/canvas/canvas-generation-cards";
import { createCanvasDragFrame } from "./canvas-drag-frame";
import { connectionAutoPanDelta, resolveConnectionAutoPanVelocity } from "./canvas-connection-auto-pan";
import { recoverCanvasTaskHistory, requireCanvasHistoryRecord } from "@/services/canvas-task-history-recovery";
import { canvasEditorSession } from "@/services/canvas-editor-session";
import { useCanvasBilling } from "./hooks/use-canvas-billing";
import { useCanvasFeedback } from "./hooks/use-canvas-feedback";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties } from "react";
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useBlocker, useNavigate, useParams, type BlockerFunction } from "react-router-dom";
import { Group, Video } from "lucide-react";
import { useCanvasMediaDownload, type CanvasDownloadTiming } from "./hooks/use-canvas-media-download";
import { useTranslation } from "react-i18next";

import { readImageGenerationTaskResult, requestEdit, requestGeneration, requestImageQuestion, type GeneratedImage } from "@/services/api/image";
import { readAudioGenerationTaskResult, requestCanvasAudioGeneration } from "@/services/api/audio";
import { readCanvasGeneratedMedia } from "@/services/canvas-generated-media";
import { createVideoGenerationTask, isVideoTaskFailed, pollVideoGenerationTask, storeGeneratedVideo, waitForVideoGenerationTask } from "@/services/api/video";
import { platformRemoteCapabilityError } from "@/services/api/platform-boundary";
import { isPlatformErrorCode, platformImageTaskResultIdentity, resolvePlatformModel, recoverPlatformImageArchive, recoverPlatformMediaArchive } from "@/services/api/platform";
import { isClosedPlatformUnrecoverableTask, isConfirmedPlatformSubmissionUnknownRefund, isConfirmedPlatformTaskFailure, isPlatformTaskReviewRequired, platformGenerationTiming, platformGenerationFailureStage, type PlatformGenerationRejection } from "@/services/api/platform-generation-request";
import { generationConfigProblem, resolveModelForCapability, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { matchRemoteModel, newRemoteModel } from "@/services/platform-model-directory";
import { selectImageModelParameters, selectVideoModelParameters } from "@/lib/platform-model-parameters";
import { uploadImage, getImageBlob, type UploadedImage } from "@/services/image-storage";
import { uploadMediaFile } from "@/services/file-storage";
import { useCanvasOriginalNode } from "@/components/canvas/use-canvas-original-url";
import { useCanvasPreviewRetention } from "@/components/canvas/use-canvas-preview-retention";
import { useCanvasPageScope } from "./hooks/use-canvas-page-scope";
import { useAccountMediaStorage } from "./hooks/use-account-media-storage";
import { CanvasNodeHistory } from "@/components/canvas/canvas-node-history";
import { CanvasNodeMediaDetail, type CanvasPreviewOrigin } from "@/components/canvas/canvas-node-media-detail";
import { pauseOtherCanvasMedia } from "@/components/canvas/canvas-preview-policy";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { canvasGenerationCreationPatch, canvasGenerationModelSwitchPatch, canvasGenerationPreferenceChannel, useCanvasGenerationPreferencesStore } from "@/stores/canvas/use-canvas-generation-preferences-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { adoptNodesGenerationHistory, adoptNodeGenerationHistoryFromSource, canvasNodeHistoryKey, applyNodeHistoryResult, createNodeHistoryCopy, nextNodeHistoryCopyPosition, runCanvasNodeHistoryPreflight, type CanvasNodeHistoryPreflightEntry } from "@/lib/canvas/canvas-node-history";
import { adoptExistingOutputs, adoptExistingCanvasOutput, getLoadedGenerationRecords } from "@/services/generation-history";
import { canSyncCanvasGenerationHistory, startCanvasGenerationHistoryWakeListeners } from "@/services/canvas-generation-history-cloud-sync";
import { runCanvasHistorySync, canvasHistorySyncRunFailure, type CanvasHistorySyncResult } from "@/services/canvas-history-sync-runner";
import { canvasHistoryMediaReconciliationSignature } from "@/services/canvas-history-media-reconciliation";
import { preserveCanvasMediaHistory, compactConfirmedCanvasMediaHistory, recordCanvasMediaOutput } from "@/services/canvas-media-history-background";
import { createCanvasReferenceKeySelector } from "@/services/generation-retention";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import { historyPreservationErrorMessage, recordDurableOutput, resolveCanvasTextPrimary, selectCanvasTextPrimary } from "@/services/generation-history-producers";
import { applyAccountMediaStorageQuotaError, formatAccountMediaStorageBytes, isAccountMediaStorageQuotaError, readAccountMediaStorageSnapshot, recheckAccountMediaRequest } from "@/services/account-media-storage";
import { scheduleGenerationRetention } from "@/services/generation-history-runtime";
import { nanoid } from "nanoid";
import { getDataUrlByteSize, readFileAsDataUrl, readImageMeta } from "@/lib/image-utils";
import { canvasThemes } from "@/lib/canvas-theme";
import { APP_LAYERS } from "@/lib/app-layers";
import { canvasWorkViewportForNode, clampCanvasScale, ensureCanvasNodeVisible, isCanvasOutlineScale, isCanvasOverviewScale } from "@/lib/canvas/canvas-viewport";
import { cloneCanvasNodeForUser, cloneCanvasNodeForClipboard, createCanvasNodeCopyWithConnections, type CanvasImageClipboardOutcome } from "@/lib/canvas/canvas-node-copy";
import { createCanvasImageCopySession } from "@/services/canvas-image-copy-session";
import { prefetchCanvasOriginal, clearCanvasOriginalCache, readCanvasOriginal } from "@/services/canvas-original-read";
import { createCanvasNodePointerGesture, reduceCanvasNodePointerGesture, type CanvasNodePointerGesture } from "@/lib/canvas/canvas-node-pointer-intent";
import { canvasNodeSnapTargets, snapCanvasNodeMove, snapCanvasNodeResize, type CanvasSnapGuide, type CanvasSnapLock, type CanvasSnapResizeIntent, type CanvasSnapTarget } from "@/lib/canvas/canvas-node-snap";
import { createCanvasTaskIdentityPersistence, rejectedCanvasTaskPatch } from "@/lib/canvas/canvas-task-identity";
import type { CanvasTaskObservationIdentity, CanvasTaskObservationKind, CanvasTaskObservationPhase } from "@/lib/canvas/canvas-node-observation";
import { useThemeStore } from "@/stores/use-theme-store";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasDisplayNode, type CanvasTransientTaskImage } from "@/components/canvas/canvas-display-node";
import { resolveCanvasOpenedTaskMedia, type CanvasOpenedTaskMedia, type CanvasTransientTaskMedia } from "@/components/canvas/canvas-task-media-preview";
import { canvasTaskImageDisplayNode, resolveCanvasTaskImagePreview } from "@/lib/canvas/canvas-task-image-preview";
import { createCanvasNodeEditSession, clearCanvasNodeEditSession, createCanvasNodeResizeSession, stopCanvasNodeResizeSession } from "@/components/canvas/canvas-node-edit-session";
import { CanvasViewportContext } from "@/components/canvas/canvas-viewport-context";
import { createCanvasLocalImageTools } from "./canvas-local-image-tools";
import { prepareCanvasImageEdit, startCanvasLocalImageResult } from "@/services/canvas-local-image-results";
import { isCanvasLocalImageKey } from "@/lib/canvas/canvas-local-image-result";
import type { CanvasAnnotationPayload } from "@/components/canvas/canvas-node-annotation-dialog";
import { placeCanvasImportedNodes, resolveCanvasImportPlacementState, type CanvasImportPlacementState } from "./canvas-import-placement";
import { fitCanvasNodeToMedia, fitNodeSize, nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { claimCanvasInsert, releaseCanvasInsert, resolveCanvasInsertResource } from "@/lib/canvas/canvas-asset-insert";
import { App, Button, ConfigProvider, Modal, Spin } from "antd";
import { NODE_DEFAULT_SIZE, getNodeSpec } from "@/constant/canvas";
import { ActiveBatchConnectionPath, ActiveConnectionPath, ConnectionPath, connectionIntersectsViewport } from "@/components/canvas/canvas-connections";
import { CanvasNodeContextMenu } from "@/components/canvas/canvas-context-menu";
import { CanvasNodeAngleDialog, type CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import { CanvasNodeCropDialog, type CanvasImageCropRect } from "@/components/canvas/canvas-node-crop-dialog";
import type { LocalImageEditPayload } from "@/components/canvas/local-image-edit-settings";
import { CanvasNodeSplitDialog, type CanvasImageSplitParams } from "@/components/canvas/canvas-node-split-dialog";
import { CanvasNodeUpscaleDialog, type CanvasImageUpscaleParams } from "@/components/canvas/canvas-node-upscale-dialog";
import { buildNodeGenerationContext, buildNodeResponseMessages, hydrateNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import { appendSelectedAudioSample } from "@/lib/canvas/canvas-audio-library";
import { audioConnectionSourcePatch, isAudioSourceSelection, planAudioLibrarySelection, resetDisconnectedAudioSources } from "@/lib/canvas/canvas-audio-source-selection";
import { useAssetStore } from "@/stores/use-asset-store";
import {
    buildCompatibleMaterialModelPatch,
    evaluateModelMaterialCompatibility,
    evaluateSelectedMaterialCompatibility,
    findFirstCompatibleMaterialModel,
    formatMaterialConnectionRejection,
    formatMaterialIncompatibilityTooltip,
    type CanvasMaterialCounts,
    type CanvasMaterialMode,
} from "@/lib/canvas/canvas-model-material-compatibility";
import { buildCanvasNodeOutboundPrompt } from "@/lib/canvas/canvas-prompt-metrics";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import { mergeCanvasGenerationStart } from "@/lib/canvas/canvas-generation-start";
import { buildCanvasGenerationTarget, canvasImageReviewTask, canvasVideoReviewTask, planCanvasCloudTaskRecovery, settleCanvasCloudTaskFailure } from "@/lib/canvas/canvas-generation-continuity";
import { mergeCanvasCloudHistory, type CloudCanvasTaskSummary } from "@/lib/canvas/canvas-cloud-continuity";
import { CanvasNodeHoverToolbar, CanvasNodeInfoModal } from "@/components/canvas/canvas-node-hover-toolbar";
import { CanvasAssistant, type CanvasAssistantHandle } from "@/components/canvas-assistant/canvas-assistant";
import { CanvasSelectionToolbar } from "@/components/canvas/canvas-selection-toolbar";
import { InfiniteCanvas } from "@/components/canvas/infinite-canvas";
import type { CanvasTouchGestureHandlers } from "@/components/canvas/use-canvas-touch-gestures";

import { CanvasClickEffects } from "@/components/canvas/canvas-click-effects";
import { CanvasConnectionHandles } from "@/components/canvas/canvas-connection-handles";
import { findNearestCanvasConnection, isCanvasConnectionSurface } from "@/lib/canvas/canvas-connection-hit-layer";
import { findCanvasConnectionDropTarget } from "@/lib/canvas/canvas-connection-drop-target";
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
import { flushCanvasLocalSave, isCanvasLocalSaveConflictError, persistCanvasProjectPatch, preserveCanvasRecoveryDraft, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { deleteCanvasProject } from "@/services/api/canvas-projects";
import { CanvasEditorBoundary, useCanvasEditorHandover } from "@/components/canvas/canvas-editor-boundary";
import { CanvasOpenTiming, useCanvasOpenMilestone, useCanvasOpenReady } from "@/components/canvas/canvas-open-timing";
import { useCanvasRecentOpen } from "./hooks/use-canvas-recent-open";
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
import { useCanvasCloudReceipt } from "@/pages/canvas/hooks/use-canvas-cloud-receipt";
import { AUTO_SYNC_EDIT_DEBOUNCE_MS, createCanvasVideoReferenceResolver, prepareCanvasProjectLeave, recordCanvasChangeSources, registerCanvasProjectCloudMedia, saveCanvasGenerationTarget } from "@/services/canvas-project-persistence";
import { hasCanvasPageMedia, isCanvasPageFullySynced } from "@/services/canvas-page-persistence";
import { CanvasEditorVersionNotice } from "./canvas-version-notice";
import { hasUnsupportedCanvasOptions, supportedCanvasOptions, CANVAS_OPTION_UPDATE_MESSAGE } from "@/lib/canvas/canvas-cloud-schema";
import { canvasSaveFailureMessage, canvasUnconfirmedSaveIssue } from "@/lib/canvas/canvas-save-diagnostic";
import { canvasSaveDiagnosticKey, useCanvasSaveDiagnostics } from "@/services/canvas-save-diagnostics";
import { resolveCanvasVideoEditorMediaId, readCanvasVideoEditorOriginal } from "@/services/canvas-video-editor-opening";
import { canvasMediaPreviewPath, canvasTaskVideoContentPath, resolveCanvasPreviewContent } from "@/services/canvas-media-preview-source";
import { useVideoEditJobs } from "@/stores/canvas/use-video-edit-jobs";
import type { CanvasVideoEditInput } from "@/lib/canvas/canvas-video-editor-audio";
import { applyCanvasVideoEditorResult } from "@/lib/canvas/canvas-video-editor-result";
import { deleteCanvasProjectMedia, exportCanvasProjectVideoEdit, getCanvasProjectMediaMetadata } from "@/services/api/canvas-project-media";
import { canvasCloudMediaStorageKey, parseCanvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { CanvasSnapshotPanel } from "@/components/canvas/canvas-snapshot-panel";
import { CanvasChangeRecordsPanel } from "@/components/canvas/canvas-change-records-panel";
import { canvasDiagnosticErrorCode, canvasDiagnosticErrorDetails, reportCanvasDiagnostic, startCanvasChangeDiagnosticDelivery, startCanvasSaveDiagnosticReporting } from "@/services/canvas-change-diagnostics";
import { startCanvasDiagnosticObservation } from "@/services/canvas-diagnostic-observation";
import { planCanvasSnapshotSelectionRestore } from "@/lib/canvas/canvas-snapshot-restore";
import { createCanvasSnapshotProjectCopy, type PreparedCanvasSnapshotRestore } from "@/services/canvas-snapshot-restore";
import { canvasCloudNodeHistoryKey, canvasContinuityKey, startCanvasContinuityRefresh, useCanvasContinuityStore } from "@/stores/use-canvas-continuity-store";
import { matchesRestoredCanvasProjectState, matchesRestoredCanvasProjectViewport, type RestoredCanvasProjectState } from "@/lib/canvas/canvas-restored-project-state";
import { buildCanvasResourceReferences, buildNodeMentionReferences, createCanvasMentionReferenceSelector, getGroupResourceNodes, isCanvasReferenceNode, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { resolveCanvasDownloadableMedia } from "@/lib/canvas/canvas-downloadable-media";
import { planCanvasBatchConnections } from "@/lib/canvas/canvas-batch-connections";
import { planCanvasVideoEditConnectionCleanup } from "@/lib/canvas/canvas-video-edit-connections";
import { planCanvasGroupArrangement, planCanvasSelectionArrangement, type CanvasNodeArrangement, type CanvasNodeArrangementPlan } from "@/lib/canvas/canvas-node-arrangement";
import { applyGeneratedVideoResult, applyNodeConfigPatch, audioMetadata, buildAudioGenerationMetadata, buildImageGenerationMetadata, createCanvasNode, createCanvasImageClipboardNode, durableMediaContent, imageMetadata, replaceAudioMetadata, replaceImageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { nextNumberedCanvasNodeTitle } from "@/lib/canvas/canvas-node-naming";
import {
    applyGroupSelection,
    applyUngroupSelection,
    canGroupSelectedNodes,
    canUngroupSelectedNodes,
    collectDeletedNodeIds,
    collectGroupMemberNodes,
    findContainingGroupId,
    findGroupDropTarget,
    getGroupWrapRect,
    isPointWithinNodeBounds,
    normalizeConnection,
    snapNodesIntoGroup,
} from "@/lib/canvas/canvas-node-geometry";
import {
    abortGenerationRequests,
    applyCanvasImageTaskBinding,
    canvasImageTaskUsesServerLayout,
    attachCanvasImageTaskIdentity,
    buildAngleLabel,
    buildAnglePrompt,
    buildGenerationConfig,
    buildRetryGenerationConfig,
    canvasImageBatchCompletion,
    type CanvasImageBatchSlot,
    type CanvasImageTaskBatchSlot,
    completeGenerationRequest,
    freezeCanvasImageGenerationConfig,
    generationReferenceUrls,
    getGenerationCount,
    hasResumableImageTask,
    hasImageTaskIdentity,
    hasResumableVideoTask,
    hasResumableAudioTask,
    imageTaskDeliveryPatch,
    canvasImageTaskCompletion,
    isAudioFile,
    isGenerationCanceled,
    mergeCanvasImageBatchSlots,
    mergeUnchangedAdoptedNodes,
    planCanvasImageTaskRecovery,
    requestCanvasImageTaskBatch,
    registerGenerationRequest,
    resetInterruptedGeneration,
    resolveMetadataReferences,
    sourceNodeReferenceImages,
    deliverCanvasImageTaskSlot,
    deleteCanvasImageTaskSlot,
    withGenerationRequestCleanup,
} from "@/lib/canvas/canvas-generation-helpers";
import { getNodeDefinition, isBuiltinNodeType as isBuiltinType, useNodeRegistryVersion } from "@/lib/canvas/node-registry";
import { registerBuiltinNodes } from "@/components/canvas/nodes/builtin-nodes";
import { CanvasRefreshShell } from "@/components/canvas/canvas-refresh-shell";
import { CanvasTopBar } from "@/components/canvas/canvas-top-bar";
import { ConnectionCreateMenu, NodeCreateMenu, type PendingConnectionCreate } from "@/components/canvas/canvas-create-menus";
import {
    CanvasNodeType,
    type CanvasAssistantImage,
    type CanvasConnection,
    type CanvasGroupColor,
    type CanvasNodeData,
    type CanvasNodeImage,
    type CanvasNodeText,
    type CanvasNodeMetadata,
    type CanvasNodeTypeId,
    type ConnectionHandle,
    type ContextMenuState,
    type Position,
    type SelectionBox,
    type ViewportTransform,
} from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";

// Register built-in nodes in the shared registry once when the module loads.
registerBuiltinNodes();

const CanvasVideoEditorDialog = lazy(() => import("@/components/canvas/canvas-video-editor-dialog").then((module) => ({ default: module.CanvasVideoEditorDialog })));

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

function CanvasVideoEditorOpeningFallback({ title }: { title: string }) {
    return (
        <div data-canvas-shortcuts-ignore data-canvas-video-editor-dialog className="fixed inset-0 flex items-center justify-center bg-black/70 p-4" style={{ zIndex: APP_LAYERS.modal }}>
            <section className="flex min-h-80 w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#151515] text-white shadow-2xl" role="dialog" aria-modal="true" aria-label={`正在打开剪辑 ${title}`}>
                <header className="flex h-14 items-center border-b border-white/10 px-5"><div><h2 className="text-base font-semibold">视频剪辑</h2><p className="max-w-[55vw] truncate text-xs text-white/50">{title} · 正在打开剪辑工具…</p></div></header>
                <div className="grid flex-1 place-items-center text-sm text-white/60"><span className="inline-flex items-center gap-2"><span className="size-4 animate-spin rounded-full border-2 border-white/25 border-t-white/80" />正在打开剪辑工具…</span></div>
            </section>
        </div>
    );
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

type ConnectionDropTarget = {
    nodeId: string | null;
    isNearNode: boolean;
    duplicate?: boolean;
};

type BatchConnectionDrag = {
    sourceIds: string[];
    anchor: Position;
};

type CanvasSelectionModifiers = Pick<ReactMouseEvent, "shiftKey" | "metaKey" | "ctrlKey">;

type CanvasGenerationRequest = {
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: AbortController;
};

type CanvasImageDeliveryReceipt = {
    uploaded: UploadedImage;
    displayUrl: string;
    generationHistoryRecordId?: string;
};

const VIDEO_NODE_MAX_WIDTH = 420;
const VIDEO_NODE_MAX_HEIGHT = 420;
// Stable empty reference array prevents `... || []` from invalidating CanvasNode's React.memo on every render.
const NODE_STATUS_IDLE = "idle" as const;
const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;

function pausesAutomaticImageRecovery(error: unknown) {
    const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
    return ["MediaInspectionUnavailableError", "MediaInspectionTimeoutError", "MediaLocalStorageError"].includes(name);
}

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

function sameSnapGuides(current: readonly CanvasSnapGuide[], next: readonly CanvasSnapGuide[]) {
    return current.length === next.length && current.every((guide, index) => {
        const candidate = next[index];
        return candidate?.targetId === guide.targetId
            && candidate.kind === guide.kind
            && candidate.x1 === guide.x1
            && candidate.y1 === guide.y1
            && candidate.x2 === guide.x2
            && candidate.y2 === guide.y2;
    });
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
        : <CanvasEditorBoundary projectId={id || ""}><InfiniteCanvasPage key={`${accountId}:${id}`} viewportSession={viewportSession} /></CanvasEditorBoundary>}</CanvasOpenTiming>;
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
    const canvasAssistantRef = useRef<CanvasAssistantHandle>(null);
    const generationHistoryHydrated = useGenerationHistoryStore((state) => state.hydrated);
    const generationHistoryRecords = useGenerationHistoryStore((state) => state.records);
    const accountMediaStorage = useAccountMediaStorage();
    const mediaScope = `${accountId}:${projectId}`;
    const pageScope = useCanvasPageScope(projectId, accountId);
    useEffect(() => () => clearCanvasUploadPrimes(mediaScope), [mediaScope]);
    const editorAccess = useCanvasEditorAccess();
    const accountStorageFullMessage = useCallback(
        (usage: { usedBytes: number; limitBytes: number }) => `云空间已满（${formatAccountMediaStorageBytes(usage.usedBytes)} / ${formatAccountMediaStorageBytes(usage.limitBytes)}）。本次新的上传或生成未提交，请清理后再上传或生成。`,
        [],
    );
    const versionAdoptionGuard = useRef<(() => string | undefined) | undefined>(undefined);
    const blockNewAccountMediaRequest = useCallback(async (generation = true) => {
        if (pageScope.signal.aborted || !editorAccess.canEdit()) return true;
        const adoptionBlocked = generation && versionAdoptionGuard.current?.();
        if (adoptionBlocked) { message.info(adoptionBlocked); return true; }
        const userId = accountMediaStorage.userId;
        if (!userId) return false;
        try {
            const full = await recheckAccountMediaRequest(userId);
            // The user may change project/account while a stale quota is checked.
            if (pageScope.signal.aborted || !editorAccess.canEdit() || useUserStore.getState().user?.id !== userId) return true;
            if (!full) return false;
            const usage = readAccountMediaStorageSnapshot().usage;
            if (usage) message.error(accountStorageFullMessage(usage));
            return true;
        } catch (error) {
            if (!pageScope.signal.aborted) message.error(error instanceof Error ? error.message : "无法确认云空间状态，请稍后重试");
            return true;
        }
    }, [accountMediaStorage.userId, accountStorageFullMessage, editorAccess, message, pageScope]);
    const syncAccountMediaQuotaError = useCallback(
        (error: unknown) => {
            if (!accountMediaStorage.userId || !isAccountMediaStorageQuotaError(error)) return "";
            applyAccountMediaStorageQuotaError(accountMediaStorage.userId, error);
            const { usedBytes, limitBytes } = error;
            if (usedBytes === undefined || limitBytes === undefined) return "云空间已满。本次新的上传或生成未提交，请清理后再上传或生成。";
            return accountStorageFullMessage({ usedBytes, limitBytes });
        },
        [accountMediaStorage.userId, accountStorageFullMessage],
    );
    const editSession = useMemo(() => createCanvasNodeEditSession(), [mediaScope]);
    // Draft titles commit on blur, but their ordering belongs to the last input.
    // The existing store mutation consumes this evidence; it owns persistence.
    const pendingInputStamps = useRef<Record<string, CanvasEditStamp>>({});
    const projectTitleInputStamp = useRef<CanvasEditStamp | undefined>(undefined);
    const projectTitleTextBase = useRef<CanvasSharedTextState | undefined>(undefined);
    const nodeTitleTextBases = useRef(new Map<string, CanvasSharedTextState>());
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
    const dragRef = useRef<{
        gesture: CanvasNodePointerGesture;
        copyPending: boolean;
        copySourceIds: Set<string> | null;
        startWorld: Position;
        initialSelectedNodes: { id: string; x: number; y: number }[];
        initialById: Map<string, Position>;
        snapLock: CanvasSnapLock;
        snapTargets: CanvasSnapTarget[];
    }>({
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
    const permissionRecoveryToken = useSyncExternalStore(
        useCallback((listener: () => void) => cloudProjectId && accountId ? canvasEditorSession(cloudProjectId, accountId).subscribe(listener) : () => undefined, [cloudProjectId, accountId]),
        useCallback(() => cloudProjectId && accountId ? canvasEditorSession(cloudProjectId, accountId).getSnapshot().permissionRecoveryToken : undefined, [cloudProjectId, accountId]),
        () => undefined,
    );
    const continuityKey = cloudProjectId ? canvasContinuityKey(accountId, cloudProjectId) : "";
    const continuityState = useCanvasContinuityStore((state) => continuityKey ? state.continuity[continuityKey] : undefined);
    const continuityTasksById = useMemo(() => new Map(continuityState?.tasks.map(task => [task.id, task])), [continuityState?.tasks]);
    const loadContinuity = useCanvasContinuityStore((state) => state.loadContinuity);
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
    const versionAdoption = useMemo(() => createCanvasVersionAdoption({
        read: () => documentEditor.read().nodes,
        active: () => !pageScope.signal.aborted && editorAccess.canEdit() && useUserStore.getState().user?.id === accountId,
        commit: (nodeId, update) => documentEditor.command(() => setNodes(previous => previous.map(node => node.id === nodeId ? update(node) : node)), 'user'),
    }), [documentEditor, setNodes, pageScope, editorAccess.canEdit, accountId]);
    useSyncExternalStore(versionAdoption.subscribe, versionAdoption.getSnapshot);
    const versionAdoptionRef = useRef(versionAdoption);
    versionAdoptionRef.current = versionAdoption;
    versionAdoptionGuard.current = versionAdoption.blocked;
    useEffect(() => documentEditor.subscribe(versionAdoption.reconcile), [documentEditor, versionAdoption]);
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
    useEffect(() => () => {
        // Retry drafts are page-scoped, like the export operation itself.
        const state = useVideoEditJobs.getState();
        for (const [key, job] of Object.entries(state.jobs)) {
            if (key.startsWith(`${mediaScope}:`)) state.clear(key, job.id);
        }
    }, [mediaScope]);
    useCanvasBilling(projectId, nodesRef, observeTaskNode);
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
    const [snapshotsOpen, setSnapshotsOpen] = useState(false);
    const [changeRecordsOpen, setChangeRecordsOpen] = useState(false);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const assetInsertPendingRef = useRef(false);
    const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null);
    useCanvasCloudReceipt(projectId, documentEditor, editorAccess.canEdit, pendingInputStamps, projectTitleInputStamp, loadedProjectId === projectId && editorAccess.cloudEditable);
    useCanvasOpenMilestone("document_ready", loadedProjectId === projectId);
    useCanvasOpenReady(loadedProjectId === projectId && editorAccess.editable);
    useCanvasRecentOpen(accountId, cloudProjectId, loadedProjectId === projectId && editorAccess.cloudEditable && currentProject?.cloud?.userId === accountId);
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
    const [videoEditorTarget, setVideoEditorTarget] = useState<{ requestId: string; nodeId: string; sourceKey?: string; sourceContent?: string; previewUrl?: string; cloudProjectId?: string; mediaId?: string; preparationError?: string; draft?: CanvasVideoEditInput } | null>(null);
    const [previewOrigin, setPreviewOrigin] = useState<CanvasPreviewOrigin>();
    const [previewImageId, setPreviewImageId] = useState<string | null>(null);
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [expandedBatchNodeIds, setExpandedBatchNodeIds] = useState<Set<string>>(new Set());
    const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);
    const [referencePickerNodeId, setReferencePickerNodeId] = useState<string | null>(null);
    const [assistantPicking, setAssistantPicking] = useState(false);
    const changeAssistantPicking = useCallback((active: boolean) => {
        setAssistantPicking(active);
        if (active) { setReferencePickerNodeId(null); setDialogNodeId(null); }
    }, []);
    const readAssistantNodes = useCallback(() => nodesRef.current.map(versionAdoptionRef.current.project), []);
    const selectAssistantReference = useCallback((id: string) => {
        canvasAssistantRef.current?.selectNodes([id], readAssistantNodes(), "toggle");
    }, []);
    useEffect(() => {
        if (referencePickerNodeId) setAssistantPicking(false);
    }, [referencePickerNodeId]);
    useEffect(() => {
        if (!assistantPicking) return;
        const exit = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault(); event.stopImmediatePropagation(); setAssistantPicking(false);
        };
        window.addEventListener("keydown", exit, true);
        return () => window.removeEventListener("keydown", exit, true);
    }, [assistantPicking]);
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
    const showTaskMediaPreview = useCallback((nodeId: string, signal: AbortSignal, url: string, taskId: string) => {
        if (signal.aborted || !projectActiveRef.current || pageScope.signal.aborted) return;
        const node = nodesRef.current.find(item => item.id === nodeId);
        if (!node || (node.type === "audio" ? node.metadata?.audioTaskId : node.metadata?.videoTaskId) !== taskId) return;
        const runId = node.metadata?.generationRunId;
        if (!runId) return;
        setTransientMediaByNode(current => current[nodeId]?.taskId === taskId && current[nodeId]?.runId === runId && current[nodeId]?.scope === mediaScope && current[nodeId]?.url === url
            ? current : { ...current, [nodeId]: { scope: mediaScope, taskId, runId, url } });
    }, [mediaScope, pageScope.signal]);
    const handleTransientHandoff = useCallback((nodeId: string, image: CanvasTransientTaskImage) => {
        setTransientImageByNode((current) => {
            const candidates = current[nodeId];
            if (!candidates?.some((item) => item.scope === image.scope && item.taskId === image.taskId && item.runId === image.runId && item.slotId === image.slotId && item.resultOrdinal === image.resultOrdinal)) return current;
            const remaining = candidates.filter((item) => item.scope !== image.scope || item.taskId !== image.taskId || item.runId !== image.runId || item.slotId !== image.slotId || item.resultOrdinal !== image.resultOrdinal);
            if (remaining.length) return { ...current, [nodeId]: remaining };
            const { [nodeId]: _handedOff, ...rest } = current;
            return rest;
        });
    }, []);
    const videoPollIdsRef = useRef(new Set<string>());
    const cloudHistoryRegistrationRef = useRef({ identityKey: "", projectId: "", signature: "", pending: false, running: false, rerunRequested: false, rerunManualRequested: false, rerunVerifyOnlyRequested: false });
    const continuityRefreshRef = useRef<ReturnType<typeof startCanvasContinuityRefresh> | null>(null);

    const [cloudHistorySyncResult, setCloudHistorySyncResult] = useState<CanvasHistorySyncResult | null>(null);
    const projectActiveRef = useRef(true);
    const locallyDeletedNodeIdsRef = useRef(new Set<string>());
    const appliedContinuityTasksRef = useRef<string | null>(null);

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

    const startGenerationRequest = useCallback((targetNodeId: string, originNodeId: string, runningId = originNodeId, controller = new AbortController()) => {
        if (!projectActiveRef.current || !editorAccess.canEdit()) {
            controller.abort();
            return controller;
        }
        if (!generationRunIdsRef.current.has(controller.signal)) generationRunIdsRef.current.set(controller.signal, nanoid());
        setRunningNodeIds(registerGenerationRequest(generationRequestsRef.current, { targetNodeId, originNodeId, runningNodeId: runningId, controller }));
        return controller;
    }, [editorAccess.canEdit]);

    const taskRunId = useCallback((signal: AbortSignal, fallback?: string) => generationRunIdsRef.current.get(signal) || fallback || nanoid(), []);
    const progressCardsBySignal = useRef(new WeakMap<AbortSignal, Set<string>>());
    const acceptedDiagnosticBySignal = useRef(new WeakSet<AbortSignal>());
    const reportGenerationProgress = useCallback((nodeId: string, signal: AbortSignal, value: GenerationProgressObservation) => {
        if (signal.aborted || !projectActiveRef.current) return;
        const current = nodesRef.current.find(node => node.id === nodeId);
        const runId = taskRunId(signal);
        if (current?.metadata?.generationRunId !== runId) return;
        const taskId = current.metadata.videoTaskId || current.metadata.imageTaskId || current.metadata.audioTaskId;
        if (taskId && value.taskId === taskId && value.taskStatus && !acceptedDiagnosticBySignal.current.has(signal)) {
            acceptedDiagnosticBySignal.current.add(signal);
            reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId, category: "generation", event: "task_accepted", stage: current.type, nodeId, taskId, queueId: runId });
        }
        const card = current.metadata.generationCards?.find(item => item.id === runId || Boolean(taskId && item.taskId === taskId));
        if (card) {
            let ids = progressCardsBySignal.current.get(signal);
            if (!ids) {
                ids = new Set<string>(); progressCardsBySignal.current.set(signal, ids);
                const owned = ids;
                signal.addEventListener("abort", () => owned.forEach(clearCanvasGenerationProgress), { once: true });
            }
            ids.add(card.id);
            publishCanvasGenerationProgress(card.id, value);
        }
    }, [accountId, projectId, taskRunId]);
    const beginTaskObservation = useCallback((nodeId: string, kind: Exclude<CanvasTaskObservationKind, "billing">, signal: AbortSignal) => {
        const runId = taskRunId(signal);
        observeTaskUpdate({ nodeId, kind, runId }, "started", (node) => ({ ...node, metadata: { ...node.metadata, generationRunId: runId, status: NODE_STATUS_LOADING } }));
        return runId;
    }, [observeTaskUpdate, taskRunId]);

    const discardTaskPreparation = useCallback((nodeId: string, runId: string) => {
        const node = nodesRef.current.find((item) => item.id === nodeId);
        if (!node || (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio)) return;
        const card = node.metadata?.generationCards?.find((item) => item.id === runId);
        if (!card || isCanvasGenerationHistoryCard(card)) return;
        const kind = node.type === CanvasNodeType.Image ? "image" : node.type === CanvasNodeType.Audio ? "audio" : "video";
        observeTaskNode({
            identity: { projectId, nodeId, kind, runId },
            phase: "failed",
            update: (before) => discardCanvasGenerationPreparationCard(before, before, runId),
        });
    }, [nodesRef, observeTaskNode, projectId]);

    const finishGenerationRequest = useCallback((targetNodeId: string, controller: AbortController) => {
        progressCardsBySignal.current.get(controller.signal)?.forEach(clearCanvasGenerationProgress);
        progressCardsBySignal.current.delete(controller.signal);
        discardTaskPreparation(targetNodeId, taskRunId(controller.signal));
        setRunningNodeIds(completeGenerationRequest(generationRequestsRef.current, targetNodeId, controller));
    }, [discardTaskPreparation, taskRunId]);

    const taskIdentityPersistence = useMemo(() => createCanvasTaskIdentityPersistence({
        readNodes: (targetProjectId) => targetProjectId === projectId ? nodesRef.current : null,
        writeProjectNodes: async (targetProjectId, nextNodes) => persistCanvasProjectPatch(targetProjectId, { nodes: nextNodes }),
    }), [nodesRef, projectId]);

    const reportTaskIdentityFailure = useCallback((error: unknown) => {
        if (isGenerationCanceled(error)) return;
        reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId, category: "generation", event: "task_identity_failed", stage: "local_write", code: canvasDiagnosticErrorCode(error), outcome: "failed" });
        console.error("Canvas task identity persistence failed", { projectId, name: error instanceof Error ? error.name : "UnknownError" });
        message.error({ key: `canvas-task-save:${projectId}`, content: isCanvasLocalSaveConflictError(error)
            ? "画布已在其他页面更新，本页内容已保留；请查看画布同步状态，不要重复提交生成。"
            : t("canvas.localSave.error") });
    }, [accountId, message, projectId, t]);

    const persistGenerationTaskIdentity = useCallback(
        async (nodeId: string, taskPatch: NonNullable<CanvasNodeData["metadata"]>, options: {
            kind?: Exclude<CanvasTaskObservationKind, "billing">;
            runId?: string;
            taskId?: string;
            slotId?: string;
            resultId?: string;
            phase?: CanvasTaskObservationPhase;
            persistencePhase?: "before-request" | "accepted" | "terminal";
            rejection?: PlatformGenerationRejection;
            fitMedia?: boolean;
            signal?: AbortSignal;
        } = {}) => {
            if (!projectActiveRef.current || !editorAccess.canEdit()) throw new DOMException("画布编辑位置已变化", "AbortError");
            const current = nodesRef.current.find((node) => node.id === nodeId);
            const kind = options.kind || (current?.type === CanvasNodeType.Video ? "video" : current?.type === CanvasNodeType.Text ? "text" : current?.type === CanvasNodeType.Audio ? "audio" : "image");
            const runId = options.runId || taskPatch.generationRunId || current?.metadata?.generationRunId || taskPatch.imageTaskId || taskPatch.videoTaskId || taskPatch.audioTaskId || nanoid();
            if (options.signal?.aborted || pageScope.signal.aborted || (current?.metadata?.generationRunId && current.metadata.generationRunId !== runId)) {
                throw new DOMException("生成任务已取消", "AbortError");
            }
            if (options.rejection) {
                const currentTaskId = kind === "image" ? current?.metadata?.imageTaskId : kind === "video" ? current?.metadata?.videoTaskId : current?.metadata?.audioTaskId;
                if (kind === "text" || currentTaskId !== options.rejection.requestId) throw new DOMException("生成任务已变化", "AbortError");
                taskPatch = { ...taskPatch, ...rejectedCanvasTaskPatch(current?.metadata, kind, options.rejection.requestId, options.rejection.message) };
                options = { ...options, taskId: options.rejection.requestId, phase: "failed", persistencePhase: "terminal" };
            }
            if (options.persistencePhase === "before-request" && (taskPatch.imageTaskId || taskPatch.videoTaskId || taskPatch.audioTaskId)) reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId, category: "generation", event: "before_submit", stage: kind, nodeId, taskId: taskPatch.imageTaskId || taskPatch.videoTaskId || taskPatch.audioTaskId, queueId: runId, outcome: "started" });
            await taskIdentityPersistence({
                projectId,
                nodeId,
                taskPatch: { ...taskPatch, generationRunId: runId },
                persistencePhase: options.persistencePhase,
                canWrite: editorAccess.canEdit,
                isActive: () => projectActiveRef.current && editorAccess.canEdit(),
                onTaskPatch: (targetId, updateMetadata) => {
                    const latest = nodesRef.current.find((item) => item.id === targetId);
                    const phase = options.phase || (latest?.metadata?.generationRunId === runId ? "progress" : "started");
                    const accepted = observeTaskUpdate({ nodeId: targetId, kind, runId, taskId: options.taskId || taskPatch.imageTaskId || taskPatch.videoTaskId || taskPatch.audioTaskId, slotId: options.slotId, resultId: options.resultId }, phase, (item) => {
                        const next = { ...item, metadata: updateMetadata(item.metadata) };
                        return options.fitMedia && next.type === CanvasNodeType.Image && !next.metadata.freeResize ? fitCanvasNodeToMedia(next, next.metadata.naturalWidth, next.metadata.naturalHeight) : next;
                    });
                    if (!accepted) throw new DOMException("生成任务已取消", "AbortError");
                },
            }).catch(error => {
                if (options.rejection) reportTaskIdentityFailure(error);
                throw error;
            });
        },
        [accountId, editorAccess.canEdit, observeTaskUpdate, pageScope.signal, projectId, reportTaskIdentityFailure, taskIdentityPersistence],
    );

    const prepareGenerationTarget = useCallback(async (nodeId: string, kind: "image" | "video" | "audio", signal: AbortSignal) => {
        signal.throwIfAborted();
        const node = nodesRef.current.find(node => node.id === nodeId);
        const taskId = kind === "image" ? node?.metadata?.imageTaskId : kind === "audio" ? node?.metadata?.audioTaskId : node?.metadata?.videoTaskId;
        if (!taskId || !editorAccess.canEdit()) throw new Error("生成位置已变化，请在当前节点重新生成");
        // The original save runner confirms this task card. Later node moves or
        // text edits remain queued and do not delay this generation request.
        const receipt = await saveCanvasGenerationTarget(projectId, { nodeId, taskId, kind }, signal).catch(error => {
            if (error?.code === "CANVAS_FIELD_UNSUPPORTED") throw new Error(canvasSaveFailureMessage("CANVAS_INCOMPATIBLE", { stage: "document", code: error.code }));
            throw error;
        });
        signal.throwIfAborted();
        if (receipt?.confirmedGeneration?.taskId !== taskId) {
            if (["AUTH_REQUIRED", "AUTH_BLOCKED", "SESSION_UNAVAILABLE"].includes(receipt?.blockedReason || "")) throw new Error("登录状态需要恢复，编辑已保留，请重新登录后生成");
            if (receipt?.state === "conflict") throw new Error("画布存在未解决的版本冲突，编辑已保留，请处理后生成");
            const diagnostic = accountId ? useCanvasSaveDiagnostics.getState().entries[canvasSaveDiagnosticKey(accountId, projectId)] : undefined;
            if (receipt?.blockedReason || diagnostic?.code === "CANVAS_FIELD_UNSUPPORTED")
                throw new Error(canvasSaveFailureMessage(receipt?.blockedReason, diagnostic));
            throw new Error("本次生成位置尚未保存到云端，编辑已保留，请稍后重试");
        }
        const latest = nodesRef.current.find(node => node.id === nodeId);
        if (!editorAccess.canEdit() || (kind === "image" ? latest?.metadata?.imageTaskId : kind === "audio" ? latest?.metadata?.audioTaskId : latest?.metadata?.videoTaskId) !== taskId) throw new DOMException("生成任务已取消", "AbortError");
        const origin = generationRequestsRef.current.get(nodeId)?.originNodeId;
        const settingsSource = origin && origin !== nodeId ? nodesRef.current.find(item => item.id === origin) : latest;
        if (!settingsSource) throw new Error("生成来源已移除，请重新选择节点");
        if (hasUnsupportedCanvasOptions(latest?.metadata) || hasUnsupportedCanvasOptions(settingsSource.metadata))
            throw new Error(CANVAS_OPTION_UPDATE_MESSAGE);
        const target = buildCanvasGenerationTarget(useCanvasStore.getState().openProject(projectId), latest, kind);
        if (!target) throw new Error("生成位置已变化，请在当前节点重新生成");
        return { ...target, ...(origin && origin !== nodeId ? { settingsSourceNodeId: origin } : {}),
            ...(supportedCanvasOptions.length ? { supportedOptions: supportedCanvasOptions } : {}) };
    }, [accountId, projectId, editorAccess.canEdit]);

    const audioRequestOptions = useCallback((nodeId: string, signal: AbortSignal) => ({
        readReferenceAudio: (audio: ReferenceAudio, readSignal: AbortSignal) => readCanvasOriginal(audio.storageKey, { kind: "audio", scope: mediaScope, content: audio.url, signal: readSignal }),
        onProgress: (value: GenerationProgressObservation) => reportGenerationProgress(nodeId, signal, value),
        onReferencePreparationError: (error: unknown) => reportCanvasDiagnostic({
            localProjectId: projectId, ownerId: accountId, category: "generation", event: "reference_preparation_failed", stage: "preparing", nodeId, queueId: taskRunId(signal), outcome: "failed",
            ...canvasDiagnosticErrorDetails(error), field: "media",
        }),
    }), [accountId, mediaScope, projectId, reportGenerationProgress, taskRunId]);

    const imageRequestOptions = useCallback((nodeId: string, signal: AbortSignal, taskId?: string, previewSlots?: readonly { slotId: string; resultOrdinal: number }[]) => ({
        onPreview: (images: readonly { url: string; resultOrdinal: number }[], previewTaskId: string) => {
            if (signal.aborted || !projectActiveRef.current || pageScope.signal.aborted) return;
            const node = nodesRef.current.find(item => item.id === nodeId);
            if (node?.metadata?.imageTaskId !== previewTaskId || !node.metadata.generationRunId) return;
            const runId = node.metadata?.generationRunId;
            const readable = images.flatMap(image => {
                const slot = node.metadata?.images?.find(item => item.generationTaskId === previewTaskId && item.generationResultOrdinal === image.resultOrdinal);
                // Restored pending cards have no persisted placeholder pixels. Use
                // the original recovery plan's slots without inserting document data.
                const slotId = node.type === "panorama:viewer" && image.resultOrdinal === 0 ? runId
                    : slot?.id || (!node.metadata?.images?.length ? previewSlots?.find(item => item.resultOrdinal === image.resultOrdinal)?.slotId : undefined);
                return slotId ? [{ ...image, scope: mediaScope, taskId: previewTaskId, runId, slotId }] : [];
            });
            if (!readable.length) return;
            setTransientImageByNode(current => {
                const previous = current[nodeId];
                if (previous?.length === readable.length && previous.every((item, index) => Object.keys(item).every(key => item[key as keyof CanvasTransientTaskImage] === readable[index][key as keyof CanvasTransientTaskImage]))) return current;
                return { ...current, [nodeId]: readable };
            });
        },
        onProgress: (value: GenerationProgressObservation) => reportGenerationProgress(nodeId, signal, value),
        signal,
        taskId,
        resolveReferenceImageSource: (image: ReferenceImage) => {
            const source = parseCanvasCloudMediaStorageKey(image.storageKey);
            return source?.mediaKind === "image" ? { projectId: source.projectId, mediaId: source.mediaId } : undefined;
        },
        readReferenceImage: async (image: ReferenceImage, readSignal: AbortSignal) => {
            const blob = await readCanvasOriginal(image.storageKey, { kind: "image", scope: mediaScope, content: image.dataUrl || image.url, signal: readSignal });
            readSignal.throwIfAborted();
            if (!blob) throw Object.assign(new Error("参考素材原件不存在"), { code: "CANVAS_ORIGINAL_MISSING", readStage: "source", sourceKind: "local" });
            return readFileAsDataUrl(blob, { signal: readSignal });
        },
        onReferencePreparationError: (error: unknown) => reportCanvasDiagnostic({
            localProjectId: projectId, ownerId: accountId, category: "generation", event: "reference_preparation_failed", stage: "preparing", nodeId, queueId: taskRunId(signal), outcome: "failed",
            ...canvasDiagnosticErrorDetails(error),
        }),
        clientContext: { canvasId: projectId, nodeId },
        ...(!taskId ? {
            prepareCanvasTarget: (preparationSignal: AbortSignal) => prepareGenerationTarget(nodeId, "image", preparationSignal),
            canvasTarget: buildCanvasGenerationTarget(
                useCanvasStore.getState().openProject(projectId),
                nodesRef.current.find((node) => node.id === nodeId),
                "image",
            ),
        } : {}),
        onTaskId: async (imageTaskId: string | undefined, rejection?: PlatformGenerationRejection) => {
            const current = nodesRef.current.find((node) => node.id === nodeId);
            const previousTaskId = current?.metadata?.imageTaskId;
            const taskPatch = imageTaskId && current?.metadata && current.type !== "panorama:viewer"
                ? attachCanvasImageTaskIdentity(current.metadata, imageTaskId)
                : { imageTaskId };
            const runId = taskRunId(signal, imageTaskId);
            // Clearing a terminal task from the node must still address the card that
            // owns that task; otherwise the recovery run creates a second card.
            const observationTaskId = imageTaskId || previousTaskId;
            await persistGenerationTaskIdentity(nodeId, current?.type === "panorama:viewer" ? taskPatch : { ...taskPatch, latestGeneratedPrimaryTaskId: imageTaskId }, {
                kind: "image", runId, taskId: observationTaskId, phase: "progress", persistencePhase: "before-request", signal, rejection,
            });
            if (!imageTaskId && previousTaskId) {
                for (const key of imageDeliveryReceiptsRef.current.keys()) {
                    if (key.startsWith(`${previousTaskId}\u0000`)) imageDeliveryReceiptsRef.current.delete(key);
                }
            }
        },
        onQueryRecovery: (recovering: boolean) => {
            if (!projectActiveRef.current || (recovering && signal.aborted)) return;
            setRecoveringImageNodeIds((previous) => {
                if (recovering ? previous.get(nodeId) === signal : previous.get(nodeId) !== signal) return previous;
                const next = new Map(previous);
                if (recovering) next.set(nodeId, signal); else next.delete(nodeId);
                return next;
            });
        },
        onReviewResolved: async () => {
            if (!taskId) return;
            const current = nodesRef.current.find((node) => node.id === nodeId);
            if (current?.metadata?.imageTaskId !== taskId || !current.metadata.taskReviewRequired) return;
            await persistGenerationTaskIdentity(nodeId, { taskReviewRequired: undefined }, {
                kind: "image", runId: taskRunId(signal, taskId), taskId, phase: "progress", persistencePhase: "accepted", signal,
            });
        },
    }), [accountId, mediaScope, pageScope.signal, persistGenerationTaskIdentity, prepareGenerationTarget, projectId, taskRunId, reportGenerationProgress]);

    const requireCloudProjectId = useCallback(() => {
        const id = useCanvasStore.getState().openProject(projectId)?.cloud?.cloudProjectId;
        if (!id) throw new Error("画布云端身份尚未就绪，生成任务已保留");
        return id;
    }, [projectId]);

    const storeGeneratedImage = useCallback(async ({ nodeId, taskId, resultOrdinal, image, signal, title, prompt, model, source }: {
        nodeId: string; taskId?: string; resultOrdinal: number; image: GeneratedImage; signal: AbortSignal;
        title: string; prompt: string; model: string; source: string;
    }) => {
        const uploaded = taskId
            ? await readCanvasGeneratedMedia(requireCloudProjectId(), taskId, resultOrdinal, "image", signal, mediaScope)
            : await uploadImage(image.dataUrl, { signal });
        signal.throwIfAborted();
        pageScope.signal.throwIfAborted();
        const displayUrl = uploaded.url || image.dataUrl;
        const historyId = taskId ? `light:${taskId}:${resultOrdinal}` : nanoid();
        reportGenerationProgress(nodeId, signal, { stage: "ready" });
        recordCanvasMediaOutput({ id: historyId, ...(taskId ? { resultIdentity: `canvas-image-task:${taskId}:${resultOrdinal}` } : {}),
            status: "success", kind: "image", origin: "ai", source, canvasNodeId: canvasNodeHistoryKey(projectId, nodeId),
            title, prompt, model, storageKey: uploaded.storageKey, fallbackUrl: displayUrl,
            width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType });
        return { uploaded, displayUrl, generationHistoryRecordId: historyId };
    }, [mediaScope, pageScope.signal, projectId, reportGenerationProgress, requireCloudProjectId]);

    const deliverViewerImage = useCallback(async (node: CanvasNodeData, result: Awaited<ReturnType<typeof requestGeneration>>,
        signal: AbortSignal, prompt: string, model: string) => {
        const runId = taskRunId(signal);
        const image = result.images[0];
        if (!image || (image.resultOrdinal !== undefined && image.resultOrdinal !== 0)) throw new Error(result.error || "原任务未返回对应的全景图");
        const { uploaded, displayUrl, generationHistoryRecordId } = await storeGeneratedImage({ nodeId: node.id,
            taskId: result.taskId, resultOrdinal: 0, image, signal, title: node.title, prompt, model, source: "canvas-image" });
        observeTaskUpdate({ nodeId: node.id, kind: "image", runId, taskId: result.taskId, resultId: generationHistoryRecordId },
            "completed", current => ({ ...current, metadata: { ...replaceImageMetadata(current.metadata, uploaded, displayUrl),
                imageTaskId: undefined, taskReviewRequired: undefined, generationHistoryRecordId, generationRunId: runId, status: NODE_STATUS_SUCCESS, errorDetails: undefined } }));
    }, [observeTaskUpdate, storeGeneratedImage, taskRunId]);

    const deliverImageTaskResult = useCallback(
        async ({ nodeId, slotId, resultOrdinal, taskId, image, signal, title, prompt, model, source }: {
            nodeId: string;
            slotId: string;
            resultOrdinal: number;
            taskId: string;
            image: GeneratedImage;
            signal: AbortSignal;
            title: string;
            prompt: string;
            model: string;
            source: string;
        }) => deliverCanvasImageTaskSlot({
            identity: { taskId, resultOrdinal },
            receipts: imageDeliveryReceiptsRef.current,
            isCurrent: () => !signal.aborted && !pageScope.signal.aborted && nodesRef.current.some((node) => node.id === nodeId && node.metadata?.imageTaskId === taskId),
            isHandled: () => {
                const metadata = nodesRef.current.find((node) => node.id === nodeId)?.metadata;
                return Boolean(
                    metadata?.deletedImageResults?.some((item) => item.taskId === taskId && item.resultOrdinal === resultOrdinal)
                    || metadata?.images?.some((item) => item.generationTaskId === taskId && item.generationResultOrdinal === resultOrdinal && item.storageKey),
                );
            },
            store: () => storeGeneratedImage({ nodeId, taskId, resultOrdinal, image, signal, title, prompt, model, source }),
            bind: async ({ uploaded, displayUrl, generationHistoryRecordId }) => {
                const current = nodesRef.current.find((node) => node.id === nodeId);
                if (!current) return;
                const updated = applyCanvasImageTaskBinding(current, {
                    taskId,
                    resultOrdinal,
                    slotId,
                    image: {
                        id: slotId,
                        generationHistoryRecordId,
                        status: NODE_STATUS_SUCCESS,
                        content: durableMediaContent(uploaded.storageKey, displayUrl),
                        storageKey: uploaded.storageKey,
                        ...(uploaded.width ? { naturalWidth: uploaded.width } : {}),
                        ...(uploaded.height ? { naturalHeight: uploaded.height } : {}),
                        bytes: uploaded.bytes,
                        mimeType: uploaded.mimeType,
                    },
                });
                if (updated?.metadata) await persistGenerationTaskIdentity(nodeId, updated.metadata, {
                    kind: "image", runId: taskRunId(signal, taskId), taskId, slotId, resultId: generationHistoryRecordId, phase: "completed", persistencePhase: "accepted", signal,
                });
            },
        }).then(outcome => {
            if (outcome === "pending") reportCanvasDiagnostic({ localProjectId: projectId, category: "generation", event: "image_delivery_pending", stage: "binding", code: "RESULT_NOT_BOUND", nodeId, taskId, queueId: taskRunId(signal, taskId), outcome: "failed" });
            return outcome;
        }),
        [pageScope, persistGenerationTaskIdentity, projectId, storeGeneratedImage, taskRunId],
    );

    const completeVideoNodeTask = useCallback(
        async (
            nodeId: string,
            config: Parameters<typeof buildGenerationConfig>[0],
            prompt: string,
            images: Parameters<typeof createVideoGenerationTask>[2],
            signal: AbortSignal,
            extra: CanvasNodeData["metadata"] = {},
            videos: ReferenceVideo[] = [],
            audios: ReferenceAudio[] = [],
            historySource = "canvas-video",
        ) => {
            const runId = taskRunId(signal);
            const onTaskId = async (videoTaskId: string | undefined, rejection?: PlatformGenerationRejection) => {
                await persistGenerationTaskIdentity(nodeId, {
                    videoTaskId,
                    videoTaskProvider: videoTaskId ? "platform" : undefined,
                    model: config.model,
                    videoVariantId: config.videoVariantId,
                    videoAspectRatio: config.videoAspectRatio,
                }, { kind: "video", runId, taskId: videoTaskId, phase: "progress", persistencePhase: "before-request", signal, rejection });
            };
            observeTaskUpdate({ nodeId, kind: "video", runId }, "started", (item) => ({ ...item, metadata: { ...item.metadata, generationRunId: runId } }));
            const onProgress = (value: GenerationProgressObservation) => reportGenerationProgress(nodeId, signal, value);
            const task = await createVideoGenerationTask(config, prompt, images, {
                signal, onProgress,
                videos,
                audios,
                resolveReferenceVideo: createCanvasVideoReferenceResolver(projectId),
                clientContext: { canvasId: projectId, nodeId },
                prepareCanvasTarget: preparationSignal => prepareGenerationTarget(nodeId, "video", preparationSignal),
                canvasTarget: buildCanvasGenerationTarget(
                    useCanvasStore.getState().openProject(projectId),
                    nodesRef.current.find((node) => node.id === nodeId),
                    "video",
                ),
                onTaskId,
            });
            if (task.provider !== "plugin") {
                const videoTaskProvider = task.provider;
                observeTaskUpdate({ nodeId, kind: "video", runId, taskId: task.id }, "progress", (item) => ({ ...item, metadata: { ...item.metadata, videoTaskId: task.id, videoTaskProvider } }));
            }
            const result = await waitForVideoGenerationTask(config, task, { signal, onProgress, onPreview: (url, taskId) => showTaskMediaPreview(nodeId, signal, url, taskId), clientContext: { canvasId: projectId, nodeId }, onTaskId });
            const video = task.provider === "platform"
                ? await readCanvasGeneratedMedia(requireCloudProjectId(), task.id, 0, "video", signal, mediaScope)
                : await storeGeneratedVideo(result);
            reportGenerationProgress(nodeId, signal, { stage: "ready" });
            const historyRecord = recordCanvasMediaOutput({ ...(task.provider === "platform" ? { id: `light:${task.id}:0` } : {}), status: "success", kind: "video", origin: "ai", source: historySource, resultIdentity: `canvas-video-task:${task.provider}:${task.id}`, canvasNodeId: canvasNodeHistoryKey(projectId, nodeId), title: prompt.slice(0, 32), prompt, model: config.model, storageKey: video.storageKey, fallbackUrl: video.url, width: video.width, height: video.height, bytes: video.bytes, mimeType: video.mimeType, durationMs: video.durationMs });
            signal.throwIfAborted();
            pageScope.signal.throwIfAborted();
            observeTaskUpdate({ nodeId, kind: "video", runId, taskId: task.id, resultId: historyRecord?.id }, "completed", (item) => {
                const updated = applyGeneratedVideoResult(item, video, extra);
                return { ...updated, metadata: { ...updated.metadata, generationHistoryRecordId: historyRecord?.id, generationRunId: runId } };
            });
        },
        [mediaScope, observeTaskUpdate, persistGenerationTaskIdentity, prepareGenerationTarget, projectId, requireCloudProjectId, taskRunId, reportGenerationProgress, showTaskMediaPreview],
    );

    const pollVideoNodeTask = useCallback(
        async (node: CanvasNodeData, silent = false, reviewTask?: CloudCanvasTaskSummary) => {
            const taskId = node.metadata?.videoTaskId || reviewTask?.id;
            if (canvasVideoTaskSaveFailed(node)) return;
            if (!taskId || generationRequestsRef.current.has(node.id) || videoPollIdsRef.current.has(node.id)) return;
            videoPollIdsRef.current.add(node.id);
            let controller: AbortController | undefined;
            let runId = taskId;
            try {
                const generationConfig = buildGenerationConfig(effectiveConfig, node, "video");
                const provider = reviewTask ? "platform" : node.metadata?.videoTaskProvider;
                const recheckingPausedTask = node.metadata?.status === NODE_STATUS_ERROR;
                controller = startGenerationRequest(node.id, node.id, node.id, new AbortController());
                if (recheckingPausedTask) {
                    runId = taskRunId(controller.signal);
                    observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId }, "started", (item) => ({ ...item, metadata: { ...item.metadata, generationRunId: runId } }));
                } else {
                    runId = beginTaskObservation(node.id, "video", controller.signal);
                }
                if (provider !== "platform" && !isAiConfigReady(generationConfig, generationConfig.model, "video")) {
                    if (silent) {
                        observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails: t("workbench.configFirst") } }));
                        return;
                    }
                    message.warning(generationConfigProblem(generationConfig, generationConfig.model, "video"));
                    return;
                }
                if (!recheckingPausedTask) observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId }, "progress", (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } }));
                const taskProvider = provider === "gemini" || provider === "platform" ? provider : "openai";
                let receivedStatus = false;
                const videoResult = await waitForVideoGenerationTask(generationConfig, { id: taskId, provider: taskProvider, model: generationConfig.model }, {
                    signal: controller.signal,
                    onPreview: (url, previewTaskId) => showTaskMediaPreview(node.id, controller!.signal, url, previewTaskId),
                    onProgress: (value) => {
                        if (recheckingPausedTask && !receivedStatus) {
                            receivedStatus = true;
                            observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId }, "progress", (item) => item.metadata?.videoTaskId === taskId ? ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } }) : item);
                        }
                        reportGenerationProgress(node.id, controller!.signal, value);
                    },
                    clientContext: { canvasId: projectId, nodeId: node.id },
                    onTaskId: async (videoTaskId) => {
                        // Releasing the active ID still updates the original card; it is not a new run.
                        await persistGenerationTaskIdentity(node.id, {
                            videoTaskId,
                            videoTaskProvider: videoTaskId ? "platform" : undefined,
                            model: generationConfig.model,
                            videoVariantId: generationConfig.videoVariantId,
                            videoAspectRatio: generationConfig.videoAspectRatio,
                        }, { kind: "video", runId, taskId, phase: "progress", persistencePhase: "before-request", signal: controller!.signal });
                    },
                    onReviewResolved: async () => {
                        const current = nodesRef.current.find((item) => item.id === node.id);
                        if (!current?.metadata?.taskReviewRequired || (current.metadata.videoTaskId !== taskId && canvasVideoReviewTask(current, reviewTask)?.id !== taskId)) return;
                        await persistGenerationTaskIdentity(node.id, { taskReviewRequired: undefined, videoTaskId: taskId, videoTaskProvider: "platform" }, {
                            kind: "video", runId, taskId, phase: "progress", persistencePhase: "accepted", signal: controller!.signal,
                        });
                    },
                });
                const video = taskProvider === "platform"
                    ? await readCanvasGeneratedMedia(requireCloudProjectId(), taskId, 0, "video", controller.signal, mediaScope)
                    : await storeGeneratedVideo(videoResult);
                reportGenerationProgress(node.id, controller.signal, { stage: "ready" });
                const historyRecord = recordCanvasMediaOutput({ ...(taskProvider === "platform" ? { id: `light:${taskId}:0` } : {}), status: "success", kind: "video", origin: "ai", source: "canvas-video", resultIdentity: `canvas-video-task:${taskProvider}:${taskId}`, canvasNodeId: canvasNodeHistoryKey(projectId, node.id), title: node.title, prompt: node.metadata?.generationPrompt ?? node.metadata?.prompt, model: generationConfig.model, storageKey: video.storageKey, fallbackUrl: video.url, width: video.width, height: video.height, bytes: video.bytes, mimeType: video.mimeType, durationMs: video.durationMs });
                controller.signal.throwIfAborted();
                pageScope.signal.throwIfAborted();
                observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId, resultId: historyRecord?.id }, "completed", (item) => {
                    const updated = applyGeneratedVideoResult(item, video, {});
                    return { ...updated, metadata: { ...updated.metadata, generationHistoryRecordId: historyRecord?.id, generationRunId: runId, taskReviewRequired: undefined } };
                });
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                const reviewRequired = isPlatformTaskReviewRequired(error);
                if (!silent) (reviewRequired ? message.warning : message.error)(errorDetails);
                observeTaskUpdate({ nodeId: node.id, kind: "video", runId, taskId }, "failed", (item) => ({
                    ...item,
                    metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails, taskReviewRequired: reviewRequired || (isVideoTaskFailed(error) ? undefined : item.metadata?.taskReviewRequired), ...(isVideoTaskFailed(error) ? { videoTaskId: undefined } : {}) },
                }), undefined, { ...platformGenerationTiming(error), failureStage: platformGenerationFailureStage(error) });
            } finally {
                videoPollIdsRef.current.delete(node.id);
                if (controller) {
                    finishGenerationRequest(node.id, controller);
                }
            }
        },
        [mediaScope, beginTaskObservation, projectId, effectiveConfig, finishGenerationRequest, isAiConfigReady, message, observeTaskUpdate, persistGenerationTaskIdentity, reportGenerationProgress, requireCloudProjectId, startGenerationRequest, t, taskRunId, showTaskMediaPreview],
    );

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
            appliedContinuityTasksRef.current = null;
            const restoredSessions = project.chatSessions || [];
            const restoredViewport = restoreViewport(project.viewport);
            viewportRef.current = restoredViewport;
            documentEditor.reset({
                sharedText: project.sharedText,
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
        if (loadedProjectId !== projectId || !cloudProjectId) return;
        const controller = new AbortController();
        const refresh = startCanvasContinuityRefresh({ accountId, projectId: cloudProjectId, loadContinuity: (ownerId, cloudId) => loadContinuity(ownerId, cloudId, controller.signal) });
        continuityRefreshRef.current = refresh;
        return () => {
            refresh();
            controller.abort();
            if (continuityRefreshRef.current === refresh) continuityRefreshRef.current = null;
        };
    }, [accountId, cloudProjectId, loadContinuity, loadedProjectId, projectId]);

    const runCloudHistoryRegistration = useCallback(async (manual = false, verifyOnly = false) => {
        if (document.visibilityState !== "visible" || !navigator.onLine) return;
        const tracker = cloudHistoryRegistrationRef.current;
        const project = useCanvasStore.getState().openProject(projectId);
        const cloudId = project?.cloud?.cloudProjectId;
        if (tracker.running) {
            tracker.rerunRequested = true;
            tracker.rerunManualRequested ||= manual;
            tracker.rerunVerifyOnlyRequested ||= verifyOnly;
            return;
        }
        const user = useUserStore.getState();
        if (!generationHistoryHydrated || loadedProjectId !== projectId || !project?.cloud || !cloudId || !canSyncCanvasGenerationHistory({
            accountId,
            authenticatedAccountId: user.sessionStatus === "authenticated" ? user.user?.id : undefined,
            cloudOwnerId: project.cloud.userId,
            cloudProjectId: cloudId,
            currentCloudProjectId: cloudId,
            confirmedRevision: project.cloud.revision,
            canEdit: editorAccess.canEdit(),
            aborted: pageScope.signal.aborted,
        })) return;
        tracker.running = true;
        tracker.pending = false;
        try {
            const syncInput = {
                accountId,
                localProjectId: projectId,
                cloudProjectId: cloudId,
                nodes: nodesRef.current,
                records: useGenerationHistoryStore.getState().records,
                signal: pageScope.signal,
                isIdentityCurrent: () => {
                    const latestUser = useUserStore.getState();
                    const current = useCanvasStore.getState().openProject(projectId);
                    return Boolean(current?.cloud) && canSyncCanvasGenerationHistory({
                        accountId,
                        authenticatedAccountId: latestUser.sessionStatus === "authenticated" ? latestUser.user?.id : undefined,
                        cloudOwnerId: current?.cloud?.userId,
                        cloudProjectId: cloudId,
                        currentCloudProjectId: current?.cloud?.cloudProjectId,
                        confirmedRevision: current?.cloud?.revision,
                        canEdit: editorAccess.canEdit(),
                        aborted: pageScope.signal.aborted,
                    });
                },
            };
            const syncOptions = { manual, verifyOnly, shouldPause: () => document.visibilityState !== "visible" || !navigator.onLine, permissionRecoveryToken: canvasEditorSession(cloudId, accountId).getSnapshot().permissionRecoveryToken };
            const adoption = verifyOnly ? undefined : await preserveCanvasMediaHistory(syncInput, syncOptions);
            const registeredRecords = getLoadedGenerationRecords();
            const result = await runCanvasHistorySync({ ...syncInput, records: registeredRecords }, syncOptions);
            if (result.status !== "stopped" && adoption?.failed.length) {
                result.failed.push(...adoption.failed);
                result.status = "partial";
                if (adoption.nextRetryAt !== undefined) {
                    result.nextRetryAt = Math.min(result.nextRetryAt ?? Infinity, adoption.nextRetryAt);
                    result.retryable = true;
                }
            }
            if (pageScope.signal.aborted || cloudHistoryRegistrationRef.current.projectId !== projectId) return;
            if (result.status === "stopped") {
                tracker.pending = true;
                return;
            }
            tracker.pending = Boolean(result.paused) || (result.status === "partial" && result.retryable);
            setCloudHistorySyncResult(result);
            if (!verifyOnly && result.status === "synced" && syncInput.isIdentityCurrent()) {
                const registered = new Map(registeredRecords.map(record => [record.id, record]));
                // Deletion or replacement during registration must not let an old
                // receipt remove the only remaining document reference.
                const confirmed = getLoadedGenerationRecords().filter(record => {
                    const previous = registered.get(record.id);
                    return previous?.contentIdentity === record.contentIdentity && previous.resultIdentity === record.resultIdentity;
                });
                documentEditor.reconcileRemote(entry => {
                    const next = entry.nodes.map(node => compactConfirmedCanvasMediaHistory(node, confirmed));
                    return next.some((node, index) => node !== entry.nodes[index]) ? { ...entry, nodes: next } : entry;
                });
                nodesRef.current = documentEditor.read().nodes;
            }
            if (result.registered > 0) continuityRefreshRef.current?.refresh();
        } catch (error) {
            if (!pageScope.signal.aborted) {
                tracker.pending = false;
                setCloudHistorySyncResult(canvasHistorySyncRunFailure(error));
            }
        } finally {
            tracker.running = false;
            if (tracker.rerunRequested && !pageScope.signal.aborted) {
                const rerunManual = tracker.rerunManualRequested;
                const rerunVerifyOnly = tracker.rerunVerifyOnlyRequested;
                tracker.rerunVerifyOnlyRequested = false;
                tracker.rerunRequested = false;
                tracker.rerunManualRequested = false;
                queueMicrotask(() => void runCloudHistoryRegistration(rerunManual, rerunVerifyOnly));
            }
        }
    }, [accountId, documentEditor, editorAccess.canEdit, generationHistoryHydrated, loadedProjectId, pageScope.signal, projectId]);

    const generationHistorySignature = useMemo(
        () => generationHistoryRecords.map((record) => `${record.id}:${record.updatedAt}`).join("|"),
        [generationHistoryRecords],
    );
    useEffect(() => {
        if (!generationHistoryHydrated || loadedProjectId !== projectId) return;
        const project = useCanvasStore.getState().openProject(projectId);
        const tracker = cloudHistoryRegistrationRef.current;
        const identityKey = JSON.stringify([accountId, projectId, project?.cloud?.cloudProjectId || ""]);
        if (tracker.identityKey !== identityKey) {
            Object.assign(tracker, { identityKey, projectId, signature: "", pending: false, running: false, rerunRequested: false, rerunManualRequested: false, rerunVerifyOnlyRequested: false });
            setCloudHistorySyncResult(null);
        }
        const signature = JSON.stringify([generationHistorySignature, canvasHistoryReferenceSignature(nodes), nodes.filter(node => isCanvasMediaKind(node.type)).map(node => [node.id, canvasNodeHistoryMediaOutputs(node).map(output => [output.storageKey, output.content, output.status])]), project?.cloud?.cloudProjectId
            ? canvasHistoryMediaReconciliationSignature({ accountId, localProjectId: projectId, cloudProjectId: project.cloud.cloudProjectId, nodes, records: generationHistoryRecords })
            : ""]);
        if (tracker.signature !== signature) {
            tracker.signature = signature;
            tracker.pending = true;
        }
        if (!tracker.pending || !project?.cloud?.revision || !editorAccess.canEdit()) return;
        void runCloudHistoryRegistration();
    }, [accountId, currentProject?.cloud?.cloudProjectId, currentProject?.cloud?.revision, currentProject?.cloud?.userId, editorAccess.editable, generationHistoryHydrated, generationHistoryRecords, generationHistorySignature, loadedProjectId, nodes, projectId, runCloudHistoryRegistration]);

    useEffect(() => {
        if (!cloudHistorySyncResult?.nextRetryAt || document.visibilityState !== "visible") return;
        const timer = window.setTimeout(() => void runCloudHistoryRegistration(false, cloudHistorySyncResult.verifyOnly === true), Math.max(0, cloudHistorySyncResult.nextRetryAt - Date.now()));
        return () => window.clearTimeout(timer);
    }, [cloudHistorySyncResult, runCloudHistoryRegistration]);

    useEffect(() => {
        if (!permissionRecoveryToken || loadedProjectId !== projectId || !editorAccess.canEdit()) return;
        cloudHistoryRegistrationRef.current.pending = true;
        void runCloudHistoryRegistration();
    }, [permissionRecoveryToken, loadedProjectId, projectId, editorAccess.editable, editorAccess.canEdit, runCloudHistoryRegistration]);

    useEffect(() => {
        if (loadedProjectId !== projectId || !cloudProjectId) return;
        return startCanvasGenerationHistoryWakeListeners(() => {
            const tracker = cloudHistoryRegistrationRef.current;
            tracker.pending = true;
            void runCloudHistoryRegistration();
        });
    }, [cloudProjectId, loadedProjectId, projectId, runCloudHistoryRegistration]);

    useEffect(() => {
        if (loadedProjectId !== projectId || !editorAccess.canEdit() || (cloudProjectId && continuityState?.status !== "ready")) return;
        nodesRef.current.filter(hasResumableVideoTask)
            .forEach((node) => {
                const task = continuityTasksById.get(node.metadata?.videoTaskId || "");
                // On reopen, the document restores the ID before cloud recovery projects review state.
                if (task && planCanvasCloudTaskRecovery(task, node, currentProject?.cloud?.revision, locallyDeletedNodeIdsRef.current.has(node.id)).action === "pause-review") return;
                void pollVideoNodeTask(node, true);
            });
        // Cloud refreshes revisit this entry. Review tasks must remain explicit
        // queries; the existing predicate and in-flight guard own automatic resume.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cloudProjectId, continuityState?.status, editorAccess.editable, loadedProjectId, projectId]);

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
            const { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo, sharedText } = documentEditor.read();
            updateProject(projectId, { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo, sharedText }, pendingInputStamps.current);
            pendingInputStamps.current = {};
            lastProjectMirrorAt.current = performance.now();
        };
        // Checkpoint continuous edge travel at the autosave cadence. A task result,
        // release or cancellation takes the immediate path; explicit saves read
        // the live editor directly.
        if (isNodeDragging && nodes === edgePanPreviewNodes.current) {
            const remaining = lastProjectMirrorAt.current + AUTO_SYNC_EDIT_DEBOUNCE_MS - performance.now();
            if (remaining > 0) {
                const timer = setTimeout(mirror, remaining);
                return () => clearTimeout(timer);
            }
        }
        mirror();
    }, [activeChatId, backgroundMode, chatSessions, connections, documentEditor, isNodeDragging, loadedProjectId, nodes, pageScope, projectId, showImageInfo, updateProject]);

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
    }, [dragFrame]);

    const setBatchConnecting = useCallback((next: BatchConnectionDrag | null) => {
        dragFrame.cancel();
        batchConnectingRef.current = next;
        setBatchConnectingState(next);
        if (!next) {
            connectionPointerRef.current = null;
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
        }
    }, [dragFrame]);

    const cancelConnectionDrag = useCallback(() => {
        if (pendingConnectionCreateRef.current) return; // Creation menu owns a completed blank drop.
        setConnecting(null);
        setBatchConnecting(null);
    }, [setConnecting, setBatchConnecting]);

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
        // Same-count replacement still checks the new file. First material input
        // must select its model before applying that model's image limits.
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
    }, [effectiveConfig, nodesRef, platformDirectory.models, platformDirectory.status]);
    // Build once per gesture/edge change; the pointer path only performs Set lookups.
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
    }, []);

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
        [documentEditor, setConnections, setNodes, message, planMaterialAwareConnection, t, playFeedback, selectConnectionDestination, validateVideoEditConnectionSources],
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
    }, [documentEditor, isBatchSourceEligible, message, planMaterialAwareConnection, playFeedback, setConnections, setNodes, selectConnectionDestination, validateVideoEditConnectionSources]);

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
        [createDefaultNode, documentEditor, isBatchSourceEligible, message, planMaterialAwareConnection, setBatchConnecting, setConnecting, setNodes, setConnections, t, playFeedback, selectConnectionDestination, validateVideoEditConnectionSources],
    );

    const cancelPendingConnectionCreate = useCallback(() => {
        setPendingConnectionCreate(null);
        setConnecting(null);
        setBatchConnecting(null);
    }, [setBatchConnecting, setConnecting]);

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
        }, [],
    );

    const getConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, current: ConnectionHandle): ConnectionDropTarget => {
            const hit = getGeometricConnectionDropTarget(clientX, clientY, current.handleType === "source" ? "target" : "source");
            if (hit.nodeId && duplicateTargetIdsRef.current.has(hit.nodeId)) return { nodeId: null, isNearNode: true, duplicate: true };
            if (hit.nodeId && !normalizeConnection(current.nodeId, hit.nodeId, nodesRef.current, current.handleType)) return { nodeId: null, isNearNode: true };
            return hit;
        }, [getGeometricConnectionDropTarget],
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

    const intersectingNodes = useMemo(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        const width = rect?.width || size.width;
        const height = rect?.height || size.height;
        // Keep the swept viewport mounted once, instead of culling on every animation frame.
        const origin = focusTransition.origin || viewport;
        const viewLeft = Math.min(-viewport.x / viewport.k, -origin.x / origin.k);
        const viewTop = Math.min(-viewport.y / viewport.k, -origin.y / origin.k);
        const viewRight = Math.max((width - viewport.x) / viewport.k, (width - origin.x) / origin.k);
        const viewBottom = Math.max((height - viewport.y) / viewport.k, (height - origin.y) / origin.k);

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
        const containerRect = containerRef.current?.getBoundingClientRect();
        const width = containerRect?.width || size.width;
        const height = containerRect?.height || size.height;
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
    const videoEditorNode = videoEditorTarget ? nodeById.get(videoEditorTarget.nodeId) || null : null;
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
    const recoverCanvasEvidence = useMemo(() => {
        if (!cloudProjectId) return undefined;
        const assertRecoveryActive = () => {
            pageScope.signal.throwIfAborted();
            if (!editorAccess.canEdit()) throw new Error("当前页面没有编辑权，恢复清单已失效");
            if (nodeDraggingRef.current || resizeSession.current || composingControlRef.current || editSession.current) {
                throw new Error("请结束当前拖动或文字编辑，再检查恢复清单");
            }
        };
        const recover = createCanvasEvidenceRecovery({
            projectId: cloudProjectId,
            signal: pageScope.signal,
            assertActive: assertRecoveryActive,
            read: () => documentEditor.read(),
            commit: next => {
                documentEditor.command(() => { setNodes(next.nodes); setConnections(next.connections); });
                recordCanvasChangeSources(projectId, ["restore"]);
                next.nodes.forEach(node => locallyDeletedNodeIdsRef.current.delete(node.id));
            },
            confirm: async () => {
                if (!commitCanvasSaveRef.current()) throw new Error("恢复已放回当前画布，但保存尚未就绪");
                const receipt = await saveCloudProjectNowRef.current(projectId, flushCanvasLocalSave);
                if (!receipt?.documentContentConfirmed) throw new Error("恢复内容尚未确认到云端，请重试同一清单的保存");
            },
        });
        return (request: CanvasRecoveryRequest) => {
            assertRecoveryActive();
            // Include any pending prompt draft before comparing the recovery baseline.
            // The existing prompt editor still owns the edit and its undo boundary.
            if (request.action !== "inspect") promptCommitRef.current?.(false);
            return recover(request);
        };
    }, [cloudProjectId, pageScope.signal, documentEditor, editorAccess.editable, editorAccess.canEdit, projectId, setNodes, setConnections, resizeSession, editSession]);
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
        recoverEvidence: recoverCanvasEvidence,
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
    const createNode = useCallback(
        (type: CanvasNodeTypeId, position?: Position) => {
            const targetPosition = position || getCanvasCenter();
            const newNode = createDefaultNode(type, targetPosition);

            setNodes((prev) => [...prev, newNode]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            const definition = getNodeDefinition(type);
            // Display-only plugin nodes with hidePanel do not open a panel; custom Panels require autoOpenPanel on creation.
            // Plugin nodes declaring useBuiltinPanel open the built-in generation panel on creation, like image nodes.
            // Built-in image and video nodes retain their existing open-on-create behavior.
            const wantsPanel = definition?.hidePanel
                ? false
                : definition?.Panel
                  ? Boolean(definition.autoOpenPanel)
                  : definition?.useBuiltinPanel
                    ? true
                    : isBuiltinType(type) && type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio && type !== CanvasNodeType.Group;
            if (wantsPanel) setDialogNodeId(newNode.id);
        },
        [createDefaultNode, getCanvasCenter],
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
        [documentEditor, setNodes, setConnections],
    );

    // Every writer (keyboard, Agent, plugin and undo) shares removed-node cleanup.
    const previousNodeIdsRef = useRef(new Set<string>());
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
            setVideoEditorTarget((current) => (current && allIds.has(current.nodeId) ? null : current));
            const { activeNodeIds } = abortGenerationRequests(
                generationRequestsRef.current,
                (request) => allIds.has(request.targetNodeId) || allIds.has(request.originNodeId) || allIds.has(request.runningNodeId),
            );
            setRunningNodeIds(activeNodeIds);
            setReferencePickerNodeId((current) => (current && allIds.has(current) ? null : current));
            setExpandedBatchNodeIds((current) => new Set([...current].filter((nodeId) => !allIds.has(nodeId))));
            setContextMenu((current) => (current?.type === "node" && allIds.has(current.nodeId) ? null : current));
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
    }, [documentEditor, setNodes, setConnections]);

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
    }, [documentEditor, setNodes, setConnections]);

    const previewGroupColor = useCallback((node: CanvasNodeData, groupColor: CanvasGroupColor) => {
        setNodes((current) => current.map((item) => item.id === node.id && item.type === CanvasNodeType.Group ? { ...item, metadata: { ...item.metadata, groupColor } } : item));
    }, [setNodes]);
    const startGroupColorSession = useCallback(() => documentEditor.begin(groupColorSessionKeyRef.current), [documentEditor]);
    const endGroupColorSession = useCallback(() => documentEditor.end(groupColorSessionKeyRef.current), [documentEditor]);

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
    }, [applyArrangementPlan, nodeArrangementGap]);

    const arrangeGroup = useCallback((group: CanvasNodeData, arrangement: CanvasNodeArrangement) => {
        applyArrangementPlan(planCanvasGroupArrangement(nodesRef.current, group.id, arrangement, nodeArrangementGap));
    }, [applyArrangementPlan, nodeArrangementGap]);

    const deleteConnection = useCallback((connectionId: string) => {
        const current = documentEditor.read();
        const nextConnections = current.connections.filter(conn => conn.id !== connectionId);
        documentEditor.command(() => {
            setNodes(resetDisconnectedAudioSources(current.nodes, current.connections, nextConnections));
            setConnections(nextConnections);
        }, "user");
        setSelectedConnectionId((current) => (current === connectionId ? null : current));
        setContextMenu((current) => (current?.type === "connection" && current.connectionId === connectionId ? null : current));
    }, [documentEditor, setConnections, setNodes]);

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
            setNodes((nodes) => nodes.map((node) => {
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
        // Preparation can reject a stale occurrence without leaving a new edge.
        // command groups publication/history; it does not roll back failed work.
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
    }, []);

    const exitNodeReferenceSelection = useCallback(() => {
        if (!referencePickerNodeId) return;
        setSelectedNodeIds(new Set([referencePickerNodeId]));
        setDialogNodeId(referencePickerNodeId);
        setReferencePickerNodeId(null);
    }, [referencePickerNodeId]);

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
        [documentEditor, message, planMaterialAwareConnection, playFeedback, referenceConnectedNodeIds, referencePickerNodeId, setConnections, setNodes, validateVideoEditConnectionSources],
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
    }, [cancelPendingConnectionCreate]);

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
    }, [deselectCanvas, documentEditor, setNodes, setConnections]);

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
    }, [documentEditor, setNodes, setConnections]);

    const copySelectedNodes = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        if (!selectedIds.size) return false;

        const copiedNodes = nodesRef.current
            .filter((node) => selectedIds.has(node.id))
            .map((node) => cloneCanvasNodeForUser(node));

        if (!copiedNodes.length) return false;

        useCanvasUiStore.getState().setCanvasClipboard({
            nodes: copiedNodes,
            connections: [],
        });
        return true;
    }, []);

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
        const nextNodes = clipboard.nodes.map((node, index) => {
            const id = `${node.type}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
            idMap.set(node.id, id);
            return {
                ...cloneCanvasNodeForUser(node, id),
                id,
                title: node.title.endsWith(" Copy") ? node.title : `${node.title} Copy`,
                position: {
                    x: node.position.x + dx,
                    y: node.position.y + dy,
                },
            };
        });

        const pastedNodes = nextNodes.map((node) => {
            const groupId = node.metadata?.groupId;
            const sourceId = node.metadata?.imageSwapFaceSourceId;
            if (!groupId && !sourceId) return node;
            return { ...node, metadata: { ...node.metadata, ...(groupId ? { groupId: idMap.get(groupId) } : {}), ...(sourceId ? { imageSwapFaceSourceId: idMap.get(sourceId) } : {}) } };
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
    }, [documentEditor, setNodes, setConnections, editorAccess.canEditLocally, mediaScope]);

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
                    const project = useCanvasStore.getState().openProject(projectId);
                    if (project?.cloud?.cloudProjectId && project.cloud.revision) {
                        await deleteCanvasProject(project.cloud.cloudProjectId, project.cloud.revision).catch(() => {});
                    }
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
        [cancelPendingConnectionCreate, screenToCanvas],
    );

    const handleCanvasMouseDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            if (event.button !== 0) return;
            startCanvasSelection(event.clientX, event.clientY, event.shiftKey);
        },
        [startCanvasSelection],
    );

    // Selection-only logic shared by the drag entry point and outer capture handler.
    // Returns the single target ID after the click, or null for multi-selection or deselection, to sync the toolbar.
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
        canvasAssistantRef.current?.selectNodes([...nextSelected], readAssistantNodes());
        const soloId = nextSelected.size === 1 && nextSelected.has(nodeId) ? nodeId : null;
        return { nextSelected, soloId };
    }, []);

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
    }, [selectNodeByEvent]);

    // Mouse selection opens both controls in the same event. Drag release
    // only completes the gesture; it must not decide whether the editor opens.
    // Editing controls are classified at the node boundary and stay isolated from canvas selection and dragging.
    // Cache the outer capture result for the frame's drag handler to avoid applying shift-selection twice.
    const pendingSelectionRef = useRef<Set<string> | null>(null);
    const connectionGeometryRef = useRef({ nodeById, visibleConnections });
    useLayoutEffect(() => {
        connectionGeometryRef.current = { nodeById, visibleConnections };
    }, [nodeById, visibleConnections]);
    const resolveConnectionOnGroupSurface = useCallback((nodeId: string, clientX: number, clientY: number) => {
        // Event handlers need the currently rendered geometry, without giving
        // every unaffected node new selection/menu callbacks on each drag frame.
        const { nodeById, visibleConnections } = connectionGeometryRef.current;
        if (nodeById.get(nodeId)?.type !== CanvasNodeType.Group) return null;
        const container = containerRef.current;
        const rect = container?.getBoundingClientRect();
        if (!container || !rect || !isCanvasConnectionSurface(container.ownerDocument.elementsFromPoint(clientX, clientY), container)) return null;
        return findNearestCanvasConnection(visibleConnections, nodeById, viewportRef.current, { x: clientX - rect.left, y: clientY - rect.top }, 8);
    }, []);
    const handleNodeSelectCapture = useCallback(
        (event: ReactMouseEvent, nodeId: string) => {
            if (event.button !== 0) return;
            const connectionId = resolveConnectionOnGroupSurface(nodeId, event.clientX, event.clientY);
            if (connectionId) {
                event.preventDefault();
                event.stopPropagation();
                // The surface press cancels native focus changes. Return keyboard
                // ownership from controls such as zoom without scrolling the canvas.
                containerRef.current?.focus({ preventScroll: true });
                pendingSelectionRef.current = null;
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
            // Touch gestures suppress compatibility mouse events and own tap
            // activation separately. A mouse on a touch device still uses this path.
            const node = soloId ? nodesRef.current.find((item) => item.id === soloId) : undefined;
            const canOpen = !outline && !historyTrigger && !event.shiftKey && !event.metaKey && !event.ctrlKey
                && node && node.type !== CanvasNodeType.Group && !getNodeDefinition(node.type)?.hidePanel;
            setDialogNodeId(canOpen ? node.id : null);
        },
        [outline, resolveConnectionOnGroupSurface, selectNodeByEvent],
    );

    const startNodeDrag = useCallback((nodeId: string, clientX: number, clientY: number, nextSelected: Set<string>, copyPending = false) => {
        const currentNodes = nodesRef.current;
        const dragIds = new Set(nextSelected);
        currentNodes.forEach((node) => {
            if (!nextSelected.has(node.id)) return;
            if (!copyPending && node.type === CanvasNodeType.Group) {
                currentNodes.forEach((child) => {
                    if (child.metadata?.groupId === node.id) dragIds.add(child.id);
                });
            }
        });
        const snapMoving = nodeSnapEnabled && nextSelected.size === 1
            ? currentNodes.find((node) => nextSelected.has(node.id) && node.type !== CanvasNodeType.Group)
            : undefined;
        dragRef.current = {
            gesture: createCanvasNodePointerGesture({ x: clientX, y: clientY }),
            copyPending,
            copySourceIds: null,
            startWorld: screenToCanvas(clientX, clientY),
            initialSelectedNodes: currentNodes.filter((node) => dragIds.has(node.id)).map((node) => ({ id: node.id, x: node.position.x, y: node.position.y })),
            initialById: new Map(currentNodes.filter(node => dragIds.has(node.id)).map(node => [node.id, node.position])),
            snapLock: {},
            snapTargets: snapMoving ? canvasNodeSnapTargets(snapMoving, currentNodes) : [],
        };
        setSnapGuides([]);
    }, [nodeSnapEnabled, screenToCanvas]);

    const handleNodeMouseDown = useCallback((event: ReactMouseEvent, nodeId: string) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        // Capture already selected the node; this only starts dragging, with a fallback selection if capture did not run.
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
        // A real group drop owns the final position. Never preview a guide that release cannot keep.
        if (snapped !== moved && findGroupDropTarget(movingIds, snapped)) {
            draft.snapLock = {};
            return { moved, groupTarget: null, guides: [] as CanvasSnapGuide[] };
        }
        draft.snapLock = snap.lock;
        return { moved: snapped, groupTarget: null, guides: snap.guides };
    }, [nodeSnapEnabled]);

    const nodeDragDelta = useCallback((clientX: number, clientY: number) => {
        const point = screenToCanvas(clientX, clientY);
        const start = dragRef.current.startWorld;
        return { x: point.x - start.x, y: point.y - start.y };
    }, [screenToCanvas]);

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
                const selection = new Set(restored.filter(node => copySourceIds.has(node.id)).map(node => node.id));
                selectedNodeIdsRef.current = selection;
                setSelectedNodeIds(selection);
            }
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
            // Blur/cancel has no final coordinates; persist the last rendered position after unpausing history.
            setNodes((prev) => [...prev]);
        }

        edgePanPreviewNodes.current = null;
        if (wasDrag) documentEditor.end("drag", cancelled);
        dragRef.current.gesture = { phase: "idle" };
        dragRef.current.copyPending = false;
        dragRef.current.copySourceIds = null;
        dragRef.current.snapLock = {};
        dragRef.current.snapTargets = [];
        dragRef.current.initialSelectedNodes = [];
        dragRef.current.initialById.clear();
    }, [applyDragSnap, documentEditor, dragFrame, nodeDragDelta]);

    // Edge travel belongs to the active gesture. Drop-target hit testing still
    // rejects the toolbar, so releasing over a control cannot connect through it.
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
    }, [setViewport]);

    const updateNodeDrag = useCallback(
        (clientX: number, clientY: number, mouseDrag = false) => {
            if (dragRef.current.gesture.phase === "idle") return false;
            const gestureResult = reduceCanvasNodePointerGesture(dragRef.current.gesture, { type: "move", point: { x: clientX, y: clientY } });
            dragRef.current.gesture = gestureResult.state;
            // Alt-click is still selection. Create the empty templates once actual dragging starts.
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
                const copies = nodesRef.current.filter((node) => sourceIds.has(node.id)).map((node) => ({ ...cloneCanvasNodeForClipboard(node), id: nanoid() }));
                dragRef.current.initialSelectedNodes = copies.map((node) => ({ id: node.id, x: node.position.x, y: node.position.y }));
                dragRef.current.initialById = new Map(copies.map(node => [node.id, node.position]));
                // Keep the ref current for pointer events that arrive before React renders the insertion.
                nodesRef.current = [...nodesRef.current, ...copies];
                setNodes((prev) => [...prev, ...copies]);
                setSelectedNodeIds(new Set(copies.map((node) => node.id)));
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
        [applyDragSnap, documentEditor, dragFrame, nodeDragDelta, panAtDragEdge, setNodes],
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
        [getBatchConnectionDropTarget, getConnectionDropTarget, screenToCanvas],
    );

    const scheduleConnectionDrag = useCallback((clientX: number, clientY: number, pointerType: string) => {
        if (pendingConnectionCreateRef.current || (!connectingParamsRef.current && !batchConnectingRef.current)) return;
        dragFrame.move(clientX, clientY, (x, y, elapsed) => {
            // Let a previously acquired target go before moving the camera again.
            const hadTarget = Boolean(connectionTargetNodeIdRef.current);
            const panning = pointerType !== "touch" && !hadTarget && panAtDragEdge(x, y, elapsed, "connection_pan");
            updateConnectionDrag(x, y);
            return pointerType !== "touch" && !connectionTargetNodeIdRef.current && (panning || hadTarget);
        });
    }, [dragFrame, panAtDragEdge, updateConnectionDrag]);

    const handleGlobalMouseMove = useCallback(
        (event: MouseEvent) => {
            // Native media controls can consume the release after a poster press.
            // Finish before applying free movement; its position is not a drag
            // endpoint. Keep the last rendered position and the existing undo.
            if (dragRef.current.gesture.phase !== "idle" && (event.buttons & 1) === 0) {
                finishNodeDrag(undefined, undefined, false, false);
                return;
            }
            if (updateNodeDrag(event.clientX, event.clientY, true)) return;
            if (!batchConnectingRef.current && connectionPointerRef.current?.type !== "touch") {
                scheduleConnectionDrag(event.clientX, event.clientY, "mouse");
            }
        },
        [finishNodeDrag, scheduleConnectionDrag, updateNodeDrag],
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
        [screenToCanvas],
    );

    const finishCanvasSelection = useCallback(() => {
        if (selectionBoxRef.current) canvasAssistantRef.current?.selectNodes([...selectedNodeIdsRef.current], readAssistantNodes());
        selectionBoxRef.current = null;
        setSelectionBox(null);
    }, []);

    const handleGlobalPointerMove = useCallback(
        (event: PointerEvent) => {
            if (event.buttons === 0) {
                finishCanvasSelection();
                return;
            }
            updateCanvasSelection(event.clientX, event.clientY);
            if (ownsConnectionPointer(event) && (event.pointerType === "touch" || batchConnectingRef.current)) {
                scheduleConnectionDrag(event.clientX, event.clientY, event.pointerType);
            }
        },
        [finishCanvasSelection, updateCanvasSelection, scheduleConnectionDrag, ownsConnectionPointer],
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
                } else if (dropTarget.isNearNode && !dropTarget.duplicate) {
                    playFeedback("connection-failure");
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
                } else if (dropTarget.isNearNode && !dropTarget.duplicate) {
                    playFeedback("connection-failure");
                    setBatchConnecting(null);
                } else {
                    const position = screenToCanvas(clientX, clientY);
                    setMouseWorld(position);
                    setPendingConnectionCreate({ kind: "batch", sourceIds: currentBatch.sourceIds, position });
                    setBatchConnecting(null);
                }
            }
        },
        [connectBatchNodes, connectNodes, getBatchConnectionDropTarget, getConnectionDropTarget, screenToCanvas, setBatchConnecting, setConnecting, playFeedback, dragFrame],
    );

    const handleGlobalMouseUp = useCallback(
        (event: MouseEvent) => {
            finishNodeDrag(event.clientX, event.clientY);
            finishCanvasSelection();
            if (connectionPointerRef.current?.type === "mouse" && connectionPointerRef.current.id === undefined) finishConnectionDrag(event.clientX, event.clientY);
        },
        [finishCanvasSelection, finishConnectionDrag, finishNodeDrag],
    );

    useEffect(() => {
        const handlePointerUp = (event: PointerEvent) => {
            if (ownsConnectionPointer(event)) dragFrame.cancel();
            finishCanvasSelection();
            finishNodeDrag(event.clientX, event.clientY);
            if (ownsConnectionPointer(event) && (event.pointerType === "touch" || batchConnectingRef.current)) finishConnectionDrag(event.clientX, event.clientY);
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
    }, [finishCanvasSelection, finishConnectionDrag, finishNodeDrag, handleGlobalMouseMove, handleGlobalMouseUp, handleGlobalPointerMove, cancelConnectionDrag, dragFrame, ownsConnectionPointer]);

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
            promptCommitRef.current?.(false);
            if (titleEditing) {
                const nextTitle = (document.activeElement instanceof HTMLInputElement ? document.activeElement.value : titleDraft).trim();
                if (nextTitle) renameProject(projectId, nextTitle, projectTitleInputStamp.current, projectTitleTextBase.current);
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
                chatSessions,
                activeChatId,
                backgroundMode,
                showImageInfo,
                viewport: viewportRef.current,
            }, pendingInputStamps.current);
            pendingInputStamps.current = {};
            endTiming();
            return true;
        } catch (error) { endTiming("failed"); throw error; }
    }, [activeChatId, backgroundMode, chatSessions, documentEditor, editSession, loadedProjectId, projectId, renameProject, setNodes, showImageInfo, titleDraft, titleEditing, updateProject]);
    commitCanvasSaveRef.current = commitCanvasSave;
    const restoreSnapshotSelection = useCallback(async (prepared: PreparedCanvasSnapshotRestore, selectedNodeIds: readonly string[], signal: AbortSignal) => {
        await waitForSpatialGestureEnd(signal);
        signal.throwIfAborted();
        pageScope.signal.throwIfAborted();
        if (!editorAccess.canEdit()) throw new Error("当前页面没有编辑权，未恢复节点");
        const current = documentEditor.read();
        const plan = planCanvasSnapshotSelectionRestore({ snapshot: prepared.document, selectedNodeIds, currentNodes: current.nodes, currentConnections: current.connections });
        if (plan.addedNodes.length || plan.addedConnections.length) {
            documentEditor.command(() => { setNodes(plan.nodes); setConnections(plan.connections); });
            // 只有成功应用了所选快照节点才算一次恢复来源；加载、取消与失败都不记录。
            recordCanvasChangeSources(projectId, ["restore"]);
            plan.addedNodes.forEach(node => locallyDeletedNodeIdsRef.current.delete(node.id));
            setSelectedNodeIds(new Set(plan.addedNodes.map(node => node.id)));
            commitCanvasSaveRef.current();
        }
        return plan;
    }, [documentEditor, editorAccess.canEdit, pageScope.signal, setConnections, setNodes, waitForSpatialGestureEnd]);
    const copySnapshotProject = useCallback(async (prepared: PreparedCanvasSnapshotRestore, signal: AbortSignal) => {
        pageScope.signal.throwIfAborted();
        await createCanvasSnapshotProjectCopy(prepared, {
            expectedUserId: accountId,
            getCurrentUserId: () => {
                if (pageScope.signal.aborted) return undefined;
                const session = useUserStore.getState();
                return session.sessionStatus === "authenticated" ? session.user?.id : undefined;
            },
            importProject: source => useCanvasStore.getState().importProject(source),
            confirmProject: flushCanvasLocalSave,
            readProjects: () => useCanvasStore.getState().projects,
            signal,
        });
        if (!signal.aborted && !pageScope.signal.aborted) message.success("版本副本已创建，可在“我的画布”中打开");
    }, [accountId, message, pageScope.signal]);
    useCanvasEditorHandover(async () => {
        commitCanvasSaveRef.current();
        const receipt = await saveCloudProjectNowRef.current(projectId, flushCanvasLocalSave);
        if (!receipt?.documentContentConfirmed) throw new Error("保存尚未同步");
        if (hasCanvasPageMedia(projectId) && !isCanvasPageFullySynced(projectId)) throw new Error("临时原文件尚未同步");
    });

    const prepareAssistantCanvas = useCallback(async () => {
        pageScope.signal.throwIfAborted();
        if (!editorAccess.canEdit()) return;
        await waitForSpatialGestureEnd(pageScope.signal);
        if (!commitCanvasSaveRef.current()) throw new Error("画布尚未就绪，草稿已保留，请稍后发送");
        const receipt = await saveCloudProjectNowRef.current(projectId, flushCanvasLocalSave);
        pageScope.signal.throwIfAborted();
        if (!receipt?.documentContentConfirmed) throw new Error("画布修改尚未同步，草稿已保留，请稍后发送");
    }, [editorAccess, pageScope.signal, projectId, waitForSpatialGestureEnd]);

    const assistantCanvas = useMemo(() => ({
        read: () => documentEditor.read().nodes,
        subscribe: (listener: () => void) => { const stopDocument = documentEditor.subscribe(listener), stopAdoption = versionAdoption.subscribe(listener); return () => { stopDocument(); stopAdoption(); }; },
        adoption: versionAdoption.getSnapshot,
        adopt: versionAdoption.adopt,
        blocked: versionAdoption.blocked,
    }), [documentEditor, versionAdoption]);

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
        const saveMessageKey = `canvas-save:${projectId}`;
        message.loading({ key: saveMessageKey, content: "正在保存到本地…", duration: 0 });
        const endTiming = beginCanvasSaveTiming(projectId, "manual-save");
        let timingOutcome: "completed" | "unconfirmed" | "failed" | "cancelled" = "cancelled";
        try {
            await flushCanvasLocalSave(projectId);
            const latest = useCanvasStore.getState().projects.find((project) => project.id === projectId);
            if (latest) {
                await window.desktopApi?.saveProjectBackupJson(latest).catch(() => {});
            }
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
        }
    }, [editorAccess.canEdit, projectId, message, pageScope.signal]);

    useEffect(() => {
        if (!currentProject || loadedProjectId !== projectId || !window.desktopApi?.isDesktop) return;
        const timer = window.setTimeout(() => {
            void window.desktopApi?.saveProjectBackupJson(currentProject).catch(() => {});
        }, 1200);
        return () => window.clearTimeout(timer);
    }, [currentProject, loadedProjectId, projectId]);
    saveCurrentCanvasRef.current = saveCurrentCanvas;

    const openVideoEditor = useCallback(async (requested: CanvasNodeData) => {
        if (!editorAccess.canEdit() || requested.type !== CanvasNodeType.Video) return;
        if (useVideoEditJobs.getState().jobs[`${mediaScope}:${requested.id}`]?.state === "running") { message.info("视频正在剪辑，请等待完成"); return; }
        const requestId = nanoid();
        const previousEdit = useVideoEditJobs.getState().jobs[`${mediaScope}:${requested.id}`];
        const draft = previousEdit?.sourceKey === requested.metadata?.storageKey && previousEdit?.sourceContent === requested.metadata?.content ? previousEdit.input : undefined;
        setVideoEditorTarget({ requestId, nodeId: requested.id, sourceKey: requested.metadata?.storageKey, sourceContent: requested.metadata?.content, previewUrl: canvasMediaPreviewPath(requested.metadata?.content, "video-preview"), draft });
        // Display the existing proxy independently of the cloud-save barrier.
        void resolveCanvasPreviewContent({ scope: mediaScope, storageKey: requested.metadata?.storageKey, fallback: requested.metadata?.content, kind: "video" }, pageScope.signal).then((content) => {
            const previewUrl = canvasMediaPreviewPath(content, "video-preview");
            if (previewUrl) setVideoEditorTarget((current) => current?.requestId === requestId ? { ...current, previewUrl: current.previewUrl || previewUrl } : current);
        }).catch(() => { /* Authoritative preparation below reports failures. */ });
        try {
            const session = useUserStore.getState();
            if (session.sessionStatus !== "authenticated" || !session.user?.id) throw new Error("请先登录并完成云端保存，再开始剪辑视频");
            const existingCloud = useCanvasStore.getState().openProject(projectId)?.cloud;
            const existingIdentity = parseCanvasCloudMediaStorageKey(requested.metadata?.storageKey);
            if (existingCloud?.cloudProjectId && existingIdentity?.projectId === existingCloud.cloudProjectId && existingIdentity.mediaKind === "video") {
                setVideoEditorTarget((current) => current?.requestId === requestId ? { ...current, cloudProjectId: existingIdentity.projectId, mediaId: existingIdentity.mediaId } : current);
                return;
            }
            commitCanvasSaveRef.current();
            await saveCloudProjectNowRef.current(projectId, flushCanvasLocalSave);
            const project = useCanvasStore.getState().openProject(projectId);
            const cloud = project?.cloud;
            if (!cloud?.cloudProjectId || cloud.state !== "synced" || !cloud.revision) throw new Error("请先等待这个画布完成云端保存，再开始剪辑");
            const currentNode = documentEditor.read().nodes.find((node) => node.id === requested.id && node.type === CanvasNodeType.Video);
            if (!currentNode) throw new Error("视频节点已不存在");
            const mediaId = await resolveCanvasVideoEditorMediaId({
                userId: session.user.id,
                localProjectId: projectId,
                cloudProjectId: cloud.cloudProjectId,
                confirmedRevision: cloud.revision,
                nodeId: requested.id,
                storageKey: currentNode.metadata?.storageKey,
                signal: pageScope.signal,
            });
            if (!mediaId) throw new Error("这个视频原件还没有完成云端保存，请稍后重试");
            setVideoEditorTarget((current) => current?.requestId === requestId ? { ...current, cloudProjectId: cloud.cloudProjectId, mediaId } : current);
        } catch (reason) {
            const preparationError = reason instanceof Error ? reason.message : "视频剪辑暂时不可用";
            setVideoEditorTarget((current) => current?.requestId === requestId ? { ...current, preparationError } : current);
        }
    }, [documentEditor, editorAccess.canEdit, pageScope.signal, projectId, mediaScope, message]);

    const captureVideoFrame = useCallback(async (seconds: number, mediaId: string, signal: AbortSignal) => {
        const target = videoEditorTarget;
        if (!target?.cloudProjectId) throw new Error("视频剪辑窗口尚未准备完成");
        const source = documentEditor.read().nodes.find(node => node.id === target.nodeId && node.type === CanvasNodeType.Video);
        if (!source || source.metadata?.storageKey !== target.sourceKey || source.metadata?.content !== target.sourceContent) throw new Error("节点视频已变化，请重新打开剪辑");
        if (!await canImportFiles()) throw new Error("云空间不足，暂时无法添加视频帧");
        signal.throwIfAborted();
        await insertCanvasVideoFrame({ source, seconds, mediaId, cloudProjectId: target.cloudProjectId, projectId, userId: accountId,
            scope: mediaScope, gap: nodeArrangementGap, signal, operations: mediaOperations, editor: documentEditor, waitForCommit: waitForSpatialGestureEnd });
    }, [videoEditorTarget, documentEditor, canImportFiles, projectId, accountId, mediaScope, nodeArrangementGap, mediaOperations, waitForSpatialGestureEnd]);

    const applyVideoEditor = useCallback(async (input: CanvasVideoEditInput, resolvedMediaId: string) => {
        const target = videoEditorTarget;
        if (!target?.cloudProjectId || !target.mediaId) throw new Error("视频剪辑窗口尚未准备完成，请稍后重试");
        const source = documentEditor.read().nodes.find((node) => node.id === target.nodeId && node.type === CanvasNodeType.Video);
        if (!source) throw new Error("视频节点已不存在");
        if (source.metadata?.storageKey !== target.sourceKey || source.metadata?.content !== target.sourceContent) throw new Error("节点视频已变化，请重新打开剪辑");
        const operation = mediaOperations.begin(source);
        const operationId = `canvas-video-edit-${nanoid()}`;
        operation.assertActive();
        const jobKey = `${mediaScope}:${source.id}`;
        useVideoEditJobs.getState().put(jobKey, { id: operationId, sourceKey: source.metadata?.storageKey, sourceContent: source.metadata?.content, state: "running", input });
        setVideoEditorTarget(null);
        // The page/source lifecycle owns this work, never the dismissed dialog.
        operation.signal.addEventListener("abort", () => useVideoEditJobs.getState().clear(jobKey, operationId), { once: true });
        let exportedMediaId: string | undefined;
        let registered = false;
        try {
            const project = useCanvasStore.getState().openProject(projectId);
            const cloud = project?.cloud;
            if (!cloud?.cloudProjectId || cloud.cloudProjectId !== target.cloudProjectId || !cloud.revision) {
                throw new Error("画布云端版本已经变化，请保存后重新打开剪辑");
            }
            const existingSource = parseCanvasCloudMediaStorageKey(source.metadata?.sourceVideoStorageKey);
            const baselineMediaId = existingSource?.projectId === target.cloudProjectId && existingSource.mediaKind === "video"
                ? existingSource.mediaId
                : resolvedMediaId;
            const baseline = await readCanvasVideoEditorOriginal({ projectId: target.cloudProjectId, nodeId: target.nodeId, mediaId: baselineMediaId, signal: operation.signal });
            if (baseline.mediaKind !== "video") throw new Error("原视频身份无效，请重新保存画布后再试");
            const baselineKey = canvasCloudMediaStorageKey("video", target.cloudProjectId, baseline.id);
            await registerCanvasProjectCloudMedia({
                localProjectId: projectId,
                cloudProjectId: target.cloudProjectId,
                localKey: baselineKey,
                media: baseline,
                uploadId: `canvas-video-source-${nanoid()}`,
            });
            const requestSignal = operation.signal;
            operation.assertActive();
            const result = await exportCanvasProjectVideoEdit(target.cloudProjectId, resolvedMediaId, { ...input, clientOperationId: operationId, signal: requestSignal });
            exportedMediaId = result.media.id;
            operation.assertActive();
            const localKey = canvasCloudMediaStorageKey("video", target.cloudProjectId, result.media.id);
            await registerCanvasProjectCloudMedia({
                localProjectId: projectId,
                cloudProjectId: target.cloudProjectId,
                localKey,
                media: result.media,
                uploadId: operationId,
            });
            registered = true;
            const record = await recordDurableOutput({ status: "success", kind: "video", origin: "upload", source: "canvas-video-edit",
                canvasNodeId: canvasNodeHistoryKey(projectId, source.id), title: source.title,
                storageKey: localKey, fallbackUrl: result.media.contentPath, bytes: result.media.byteSize,
                mimeType: result.media.contentType, durationMs: Math.round(result.durationSeconds * 1000),
                width: result.media.width, height: result.media.height });
            operation.commit(() => documentEditor.command(() => setNodes((current) => applyCanvasVideoEditorResult(current, source, result, localKey, baselineKey, baseline, record?.id))));
            useVideoEditJobs.getState().clear(jobKey, operationId);
            message.success(input.includeAudio ? "视频剪辑已完成" : "视频剪辑已完成，音频已移除");
        } catch (reason) {
            operation.dispose();
            if (exportedMediaId && !registered) {
                const revision = useCanvasStore.getState().openProject(projectId)?.cloud?.revision;
                if (revision) void deleteCanvasProjectMedia(target.cloudProjectId, exportedMediaId, { baseRevision: revision }).catch(() => undefined);
            }
            if (!operation.signal.aborted) {
                const error = reason instanceof Error ? reason.message : "剪辑失败，请重新打开重试";
                useVideoEditJobs.getState().put(jobKey, { id: operationId, sourceKey: source.metadata?.storageKey, sourceContent: source.metadata?.content, state: "error", error, input });
                message.error(`剪辑未完成，原视频已保留：${error}`);
            }
        }
    }, [documentEditor, mediaOperations, message, projectId, setNodes, videoEditorTarget, mediaScope]);

    const restoreVideoEditorOriginal = useCallback(async () => {
        const target = videoEditorTarget;
        const source = target && documentEditor.read().nodes.find((node) => node.id === target.nodeId && node.type === CanvasNodeType.Video);
        if (!target || !source) throw new Error("视频节点已不存在");
        if (source.metadata?.storageKey !== target.sourceKey || source.metadata?.content !== target.sourceContent) throw new Error("节点视频已变化，请重新打开剪辑");
        const identity = parseCanvasCloudMediaStorageKey(source.metadata?.sourceVideoStorageKey);
        if (!identity || identity.projectId !== target.cloudProjectId || identity.mediaKind !== "video") throw new Error("没有可恢复的原视频");
        const operation = mediaOperations.begin(source);
        try {
            const media = await readCanvasVideoEditorOriginal({ projectId: identity.projectId, nodeId: source.id, mediaId: identity.mediaId, signal: operation.signal });
            if (media.mediaKind !== "video") throw new Error("原视频身份无效，无法恢复");
            operation.commit(() => documentEditor.command(() => setNodes((current) => current.map((node) => {
                if (node.id !== source.id || node.type !== CanvasNodeType.Video) return node;
                const { sourceVideoStorageKey: _restoredSource, ...metadata } = node.metadata || {};
                return {
                    ...node,
                    metadata: {
                        ...metadata,
                        storageKey: canvasCloudMediaStorageKey("video", identity.projectId, media.id),
                        generationHistoryRecordId: undefined,
                        generationHistoryDetachedIdentity: undefined,
                        content: media.contentPath,
                        mimeType: media.contentType,
                        bytes: media.byteSize,
                        durationMs: media.durationSeconds === undefined ? undefined : Math.round(media.durationSeconds * 1000),
                        ...(media.width && media.height ? { naturalWidth: media.width, naturalHeight: media.height } : {}),
                        status: "success",
                        errorDetails: undefined,
                    },
                };
            }))));
            setVideoEditorTarget(null);
            message.success("已恢复原视频");
        } catch (reason) {
            operation.dispose();
            throw reason;
        }
    }, [documentEditor, mediaOperations, message, setNodes, videoEditorTarget]);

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
                canvasAssistantRef.current?.selectNodes(ids, readAssistantNodes());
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
                if (dragRef.current.gesture.phase !== "idle") { finishNodeDrag(undefined, undefined, false, false); return; }
                if (isNodeResizing) return;
                if (infoNodeId) { setInfoNodeId(null); return; }
                if (dialogNodeId) { setDialogNodeId(null); return; }
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(null);
                setHoveredNodeId(null);
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [cancelPendingConnectionCreate, contextMenu, deleteConnection, deleteNodes, dialogNodeId, finishNodeDrag, groupSelection, infoNodeId, isNodeResizing, nodeCreatePosition, redoCanvas, selectedConnectionId, setBatchConnecting, setConnecting, undoCanvas, ungroupSelection]);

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
        [screenToCanvas, setBatchConnecting, setConnecting],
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
    }, [screenToCanvas, setBatchConnecting, setConnecting]);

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
        const base = nodeTitleTextBases.current.get(nodeId);
        if (base && documentEditor.applyDeferredTitle(base, nodeId, title)) return;
        if (inputStamp) pendingInputStamps.current[canvasEditItemPath("nodes", nodeId) + ".title"] = inputStamp;
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, title } : node)));
    }, [documentEditor]);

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
        const current = () => !pageScope.signal.aborted && editorAccess.canEdit()
            && (useUserStore.getState().user?.id || "local") === accountId
            && (accountId === "local" || useUserStore.getState().sessionStatus === "authenticated");
        const cloud = useCanvasStore.getState().openProject(projectId)?.cloud;
        try {
            return await adoptNodeGenerationHistoryFromSource(node, adoptExistingCanvasOutput, projectId, current, readCurrent);
        } catch (error) {
            // This records the pair rejected by the transaction, not a later UI snapshot.
            if (current()) {
                const code = canvasDiagnosticErrorCode(error);
                void recordHistoryPreservationDiagnostic({ accountId, projectId, cloudProjectId: cloud?.cloudProjectId,
                    nodeId: node.id, error, conflict: error, code }).then(diagnostic => {
                    if (current()) reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId,
                        category: "generation", event: "history_preservation_failed", nodeId: node.id,
                        code: diagnostic.code, stage: diagnostic.stage, outcome: "failed" });
                }).catch(() => undefined);
            }
            throw error;
        }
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
        const cloudHistory = cloudProjectId ? useCanvasContinuityStore.getState().nodeHistory[canvasCloudNodeHistoryKey(accountId, cloudProjectId, nodeId)]?.records || [] : [];
        const alreadyAssociated = hasCanvasHistoryAssociation(source, projectId, mergeCanvasCloudHistory(localHistory, cloudHistory, projectId, nodeId));
        prepareCanvasHistoryResult({ source, record, scope: mediaScope, documentEditor, mediaOperations, waitForCommit: waitForSpatialGestureEnd, apply, preserveSource: alreadyAssociated || isCanvasMediaKind(source.type) ? undefined : () => preserveNodeHistory(source), onPreservationError: (error) => message.error(historyPreservationErrorMessage(error)), prepareDisplay, previewTier: Math.max(source.width, source.height) * viewportRef.current.k * Math.min(window.devicePixelRatio || 1, 2) > 288 ? 1600 : 320, onUnavailable: (error) => message.warning(canvasHistoryReadError(error)) });
    }, [accountId, cloudProjectId, documentEditor, mediaOperations, mediaScope, message, preserveNodeHistory, projectId, setNodes, waitForSpatialGestureEnd]);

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

    const createImageReversePromptNodes = useCallback(
        (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Image || (!node.metadata?.content && !node.metadata?.storageKey)) {
                message.warning(t("canvas.projectPage.emptyReverse"));
                return;
            }

            const model = effectiveConfig.channelMode === "remote"
                ? newRemoteModel("text", effectiveConfig.textModel)
                : resolveModelForCapability(effectiveConfig, effectiveConfig.textModel, "text");
            const problem = generationConfigProblem(effectiveConfig, model, "text");
            if (problem) { message.warning(problem); return; }
            const gap = 96;
            const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
            const centerY = node.position.y + node.height / 2;
            const textNode = {
                ...createCanvasNode(
                    CanvasNodeType.Text,
                    { x: node.position.x + node.width + gap + textSpec.width / 2, y: centerY },
                    {
                        content: "",
                        prompt: t("canvas.projectPage.reversePreset"),
                        status: NODE_STATUS_IDLE,
                        fontSize: 14,
                        model,
                        count: 1,
                    },
                ),
                title: t("canvas.projectPage.reverseTitle"),
            };

            documentEditor.command(() => {
                setNodes((prev) => [...prev, textNode]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: textNode.id }]);
            });
            setSelectedNodeIds(new Set([textNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(textNode.id);
            setContextMenu(null);
        },
        [documentEditor, effectiveConfig, message, setNodes, setConnections, t],
    );

    const cropImageNode = useCallback(async (node: CanvasNodeData, crop: CanvasImageCropRect, signal: AbortSignal) => {
        const ids = await runLocalImageTool(node, { kind: "crop", params: crop }, signal, cropTargetNode || node);
        if (signal.aborted || pageScope.signal.aborted || !editorAccess.canEdit()) return;
        setSelectedNodeIds(new Set(ids));
        setSelectedConnectionId(null);
        setDialogNodeId(ids[0]);
    }, [runLocalImageTool, pageScope, editorAccess.canEdit, cropTargetNode]);

    const annotateImageNode = async (node: CanvasNodeData, payload: CanvasAnnotationPayload, signal: AbortSignal) => {
        if (!annotationTarget || annotationTarget.lifetime.signal.aborted) throw new Error("原图片或编辑权限已变化，请退出后重新打开标注");
        const ids = await runLocalImageTool(node, { kind: "annotate", params: payload }, signal, annotationTarget.source);
        if (signal.aborted || pageScope.signal.aborted || !editorAccess.canEdit()) return;
        setSelectedNodeIds(new Set(ids));
        setSelectedConnectionId(null);
        message.success("标注图片已保存");
    };

    const splitImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageSplitParams, signal: AbortSignal) => {
        const ids = await runLocalImageTool(node, { kind: "split", params }, signal, splitTargetNode || node);
        if (signal.aborted || pageScope.signal.aborted || !editorAccess.canEdit()) return;
        setSelectedNodeIds(new Set(ids));
        setSelectedConnectionId(null);
        message.success(t("canvas.projectPage.splitSuccess", { count: ids.length }));
    }, [runLocalImageTool, pageScope, editorAccess.canEdit, message, t, splitTargetNode]);
    const localEditUploadRef = useRef<{ revision: string; image: UploadedImage; historyId: string; id: string } | null>(null);
    const submitLocalImageEdit = useCallback(async (node: CanvasNodeData, payload: LocalImageEditPayload, confirmationSignal: AbortSignal, generate: boolean) => {
        const target = annotationTarget;
        const assertActive = () => {
            confirmationSignal.throwIfAborted(); pageScope.signal.throwIfAborted(); target?.lifetime.signal.throwIfAborted();
            const current = documentEditor.read().nodes.find(item => item.id === node.id);
            const same = node.metadata?.storageKey ? current?.metadata?.storageKey === node.metadata.storageKey : current?.metadata?.content === target?.source.metadata?.content;
            if (!target || !editorAccess.canEdit() || !same) throw new Error("原图片或编辑权限已变化，请重新打开局部编辑");
        };
        assertActive();
        if (generate) {
            if (!payload.prompt.trim()) throw new Error("请输入修改要求");
            if (!isAiConfigReady(payload.config, payload.config.model, "image")) throw new Error("请选择可用模型并检查参数");
            if (payload.config.channelMode === "remote") {
                if (platformDirectory.status !== "ready") throw new Error("模型列表加载中，请稍后重试");
            }
            if (await blockNewAccountMediaRequest()) throw new Error("当前无法提交，请检查空间与账号状态");
        }
        assertActive();
        const signal = AbortSignal.any([confirmationSignal, pageScope.signal, target!.lifetime.signal]);
        if (localEditUploadRef.current?.revision !== payload.revision) {
            const id = nanoid();
            const prepared = await prepareCanvasImageEdit(target!.source, mediaScope, { kind: "annotate", document: payload.document, coordinates: payload.coordinates },
                { source: "canvas-local-image", canvasNodeId: canvasNodeHistoryKey(projectId, id), title: "局部编辑标记" }, signal);
            localEditUploadRef.current = { revision: payload.revision, ...prepared, id };
        }
        const { image: marked, id: markId, historyId } = localEditUploadRef.current!;
        if (generate && payload.config.channelMode === "remote") {
            // A paid generation still validates the real reference before it
            // creates work. "Import to canvas" does not wait for this original.
            const original = marked.storageKey ? await getImageBlob(marked.storageKey) : null;
            assertActive();
            if (!original) throw new Error("标记原图尚未准备好，请重试或先导入画布");
            const model = matchRemoteModel(platformDirectory.models, payload.config.model, "image");
            const limit = selectImageModelParameters(model || undefined, payload.config).referenceImageLimit;
            const check = checkImageMaterialSpecs(limit, [{ bytes: original.size, mimeType: original.type }]);
            if (check.message) throw new Error(check.message);
        }
        await waitForSpatialGestureEnd(signal);
        assertActive();
        const childId = generate ? nanoid() : null;
        const config = payload.config;
        const prompt = payload.prompt;
        const source = documentEditor.read().nodes.find(item => item.id === node.id)!;
        const metadata = { model: config.model, imageVariantId: config.imageVariantId, imageAspectRatio: config.imageAspectRatio, size: config.size, quality: config.quality, background: config.background, count: Number(config.count), midjourneyPersonalization: config.midjourneyPersonalization ?? "", midjourneyStylize: config.midjourneyStylize, midjourneyWeird: config.midjourneyWeird, midjourneyChaos: config.midjourneyChaos, midjourneyImageWeight: config.midjourneyImageWeight };
        documentEditor.command(() => {
            assertActive();
            setNodes(prev => [...prev,
                { ...NODE_DEFAULT_SIZE.image, id: markId, type: CanvasNodeType.Image, title: "局部编辑标记", position: { x: source.position.x + source.width + 96, y: source.position.y }, metadata: { ...imageMetadata(marked), generationHistoryRecordId: historyId } },
                ...(childId ? [{ ...NODE_DEFAULT_SIZE.image, id: childId, type: CanvasNodeType.Image, title: payload.prompt.slice(0, 32) || "局部编辑结果", position: { x: source.position.x + source.width + NODE_DEFAULT_SIZE.image.width + 192, y: source.position.y }, metadata: { ...metadata, prompt } }] : []),
            ]);
            setConnections(prev => [...prev, { id: nanoid(), fromNodeId: source.id, toNodeId: markId }, ...(childId ? [{ id: nanoid(), fromNodeId: markId, toNodeId: childId }] : [])]);
        });
        // Existing generation owns batching, task identity, cancellation and durable results.
        startCanvasLocalImageResult(marked.storageKey);
        nodesRef.current = documentEditor.read().nodes;
        connectionsRef.current = documentEditor.read().connections;
        localEditUploadRef.current = null;
        setSelectedNodeIds(new Set([childId || markId])); setSelectedConnectionId(null);
        if (childId) {
            setDialogNodeId(childId);
            void generateNodeRef.current?.(childId, "image", prompt);
        }
    }, [annotationTarget, documentEditor, editorAccess, pageScope, projectId, mediaScope, platformDirectory, isAiConfigReady, blockNewAccountMediaRequest, setNodes, setConnections, waitForSpatialGestureEnd]);

    const upscaleImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageUpscaleParams, signal: AbortSignal) => {
        const ids = await runLocalImageTool(node, { kind: "upscale", params }, signal);
        if (signal.aborted || pageScope.signal.aborted || !editorAccess.canEdit()) return;
        setSelectedNodeIds(new Set(ids));
        setSelectedConnectionId(null);
        setDialogNodeId(ids[0]);
        setUpscaleNodeId((current) => current === node.id ? null : current);
    }, [runLocalImageTool, pageScope, editorAccess.canEdit]);
    const generateAngleNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageAngleParams, confirmationSignal: AbortSignal) => {
            const assertSource = () => {
                confirmationSignal.throwIfAborted();
                pageScope.signal.throwIfAborted();
                const current = documentEditor.read().nodes.find(item => item.id === node.id);
                const same = node.metadata?.storageKey ? current?.metadata?.storageKey === node.metadata.storageKey
                    : !current?.metadata?.storageKey && current?.metadata?.content === node.metadata?.content;
                if (!editorAccess.canEdit() || current?.type !== node.type || !same) throw new Error("原图片或编辑权限已变化，请重新打开多角度");
            };
            assertSource();
            if (hasUnsupportedCanvasOptions(node.metadata)) throw new Error(CANVAS_OPTION_UPDATE_MESSAGE);
            if (!node.metadata?.content && !node.metadata?.storageKey) throw new Error("原图片不可用，请重新打开多角度");
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model, "image")) {
                message.warning(generationConfigProblem(generationConfig, generationConfig.model, "image"));
                return;
            }
            if ((await blockNewAccountMediaRequest())) return;
            assertSource();
            const childId = nanoid();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const title = buildAngleLabel(params);
            const prompt = buildAnglePrompt(params);
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [
                { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content || "", storageKey: node.metadata.storageKey },
            ]);
            setAngleTargetNode(null);
            documentEditor.command(() => {
                setNodes((prev) => [
                    ...prev,
                    {
                        id: childId,
                        type: CanvasNodeType.Image,
                        title,
                        position: { x: node.position.x + node.width + 96, y: node.position.y },
                        width: imageConfig.width,
                        height: imageConfig.height,
                        metadata: { prompt, status: NODE_STATUS_LOADING, ...generationMetadata },
                    },
                ]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            });
            setSelectedNodeIds(new Set([childId]));
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            const runId = beginTaskObservation(childId, "image", controller.signal);
            try {
                const options = imageRequestOptions(childId, controller.signal);
                const reference = { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content || "", storageKey: node.metadata.storageKey };
                // Platform preparation owns its read/retries. Local channels still need
                // the canonical original, including restored legacy cloud bindings.
                const references = generationConfig.channelMode === "remote" ? [reference]
                    : [{ ...reference, storageKey: undefined, dataUrl: await options.readReferenceImage(reference, controller.signal) }];
                const result = await requestEdit(
                    generationConfig,
                    prompt,
                    references,
                    options,
                );
                const image = result.images[0];
                const uploaded = await uploadImage(image.dataUrl, { signal: controller.signal });
                const historyRecord = recordCanvasMediaOutput({ status: "success", kind: "image", origin: "ai", source: "canvas-angle", canvasNodeId: canvasNodeHistoryKey(projectId, childId), title, prompt, model: generationConfig.model, storageKey: uploaded.storageKey, fallbackUrl: uploaded.url || image.dataUrl, width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType });
                const size = fitNodeSize(uploaded.width || imageConfig.width, uploaded.height || imageConfig.height, imageConfig.width, imageConfig.height);
                if (result.error) message.warning(result.error);
                observeTaskUpdate({ nodeId: childId, kind: "image", runId, resultId: historyRecord?.id }, "completed", (item) => ({ ...item, width: size.width, height: size.height, metadata: { ...replaceImageMetadata(item.metadata, uploaded, image.dataUrl), imageTaskId: undefined, generationHistoryRecordId: historyRecord?.id, generationRunId: runId, errorDetails: undefined } }));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = syncAccountMediaQuotaError(error) || (error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                observeTaskUpdate({ nodeId: childId, kind: "image", runId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } }));
            } finally {
                finishGenerationRequest(childId, controller);
            }
        },
        [documentEditor, pageScope, editorAccess, setNodes, setConnections, beginTaskObservation, blockNewAccountMediaRequest, projectId, effectiveConfig, finishGenerationRequest, imageRequestOptions, message, observeTaskUpdate, startGenerationRequest, syncAccountMediaQuotaError, t],
    );

    const handleFontSizeChange = useCallback((nodeId: string, fontSize: number) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
    }, []);

    const handleImageInputChange = useCallback(async (input: HTMLInputElement) => {
        const files = Array.from(input.files || []).filter(file => file.type.startsWith("image/") || file.type.startsWith("video/") || isAudioFile(file));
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
        const files = Array.from(event.dataTransfer.files).filter(file => file.type.startsWith("image/") || file.type.startsWith("video/") || isAudioFile(file));
        if (files.length) await importCanvasFiles(files, screenToCanvas(event.clientX, event.clientY));
    }, [importCanvasFiles, screenToCanvas]);

    const startTitleEditing = useCallback(() => {
        projectTitleTextBase.current = currentProject?.sharedText;
        projectTitleInputStamp.current = undefined;
        setTitleDraft(currentProject?.title || t("canvas.projectPage.untitledCanvas"));
        setTitleEditing(true);
    }, [currentProject?.title, currentProject?.sharedText, t]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle) renameProject(projectId, nextTitle, projectTitleInputStamp.current, projectTitleTextBase.current);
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

    const handleGenerateNode = useCallback(
        async (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, promptDocument?: CanvasPromptDocument) => {
            if (!editorAccess.canEdit()) return;
            const adoptionBlocked = versionAdoptionGuard.current?.();
            if (adoptionBlocked) { message.info(adoptionBlocked); return; }
            if (effectiveConfig.channelMode === "remote" && (mode === "image" || mode === "video")) {
                let project = useCanvasStore.getState().openProject(projectId);
                let targetCloudProjectId = project?.cloud?.cloudProjectId;
                let continuity = targetCloudProjectId ? useCanvasContinuityStore.getState().continuity[canvasContinuityKey(accountId, targetCloudProjectId)] : undefined;
                if (!targetCloudProjectId || !project?.cloud?.revision || continuity?.status !== "ready") {
                    try {
                        await saveCloudProjectNowRef.current(projectId, flushCanvasLocalSave);
                        project = useCanvasStore.getState().openProject(projectId);
                        targetCloudProjectId = project?.cloud?.cloudProjectId;
                        if (!targetCloudProjectId || !project?.cloud?.revision) throw new Error("cloud project unavailable");
                        continuity = await useCanvasContinuityStore.getState().loadContinuity(accountId, targetCloudProjectId, pageScope.signal);
                    } catch {
                        message.warning(continuity?.status === "error" ? "云端任务核查失败，未提交新任务，请稍后重试。" : "云端画布尚未确认，未提交新任务，请稍后重试。");
                        return;
                    }
                }
                if (continuity.status !== "ready") return;
            }
            const initialNode = nodesRef.current.find((node) => node.id === nodeId);
            if (!initialNode || generationRequestsRef.current.has(nodeId)) return;
            let sourceNode: CanvasNodeData = withCanvasGenerationHistoryReceipts(initialNode, useGenerationHistoryStore.getState().records);
            if (sourceNode.metadata?.videoTaskId && !canvasVideoTaskSaveFailed(sourceNode)) { await pollVideoNodeTask(sourceNode); return; }
            if (sourceNode.metadata?.imageTaskId || sourceNode.metadata?.audioTaskId || sourceNode.type === "panorama:viewer" && sourceNode.metadata?.taskReviewRequired) { await resumeMediaTaskRef.current?.(sourceNode); return; }
            if ((sourceNode.metadata?.generationCards?.filter(card => isCanvasGenerationHistoryCard(card) && (card.status !== "success" || !card.resultIds?.length)).length || 0) >= 256) {
                message.warning("该节点的失败记录较多，请删除一些失败卡片后再生成。"); return;
            }
            if (hasUnsupportedCanvasOptions(sourceNode.metadata)) { message.warning(CANVAS_OPTION_UPDATE_MESSAGE); return; }
            // Capture exactly what the user submitted before the first async lookup.
            // The context contains copied resource descriptors, not live node getters.
            const capturedMetadata = sourceNode.metadata;
            const submittedConfig = buildGenerationConfig(effectiveConfig, sourceNode, mode);
            const submittedOperation = mode === "image" && submittedConfig.channelMode === "remote" ? selectImageModelParameters(matchRemoteModel(platformDirectory.models, submittedConfig.model, "image") || undefined, submittedConfig).imageOperation : undefined;
            let submittedContext = buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, submittedOperation ? "" : prompt, submittedOperation ? undefined : promptDocument);
            if (submittedOperation) {
                const error = imageOperationInputError(submittedOperation, submittedContext.referenceImages.length, submittedContext.referenceVideos.length, submittedContext.referenceAudios.length);
                if (error) { message.warning(error); return; }
                submittedContext = { ...submittedContext, prompt: "", referenceImages: submittedOperation.kind === "swapFace" ? orderSwapFaceImages(submittedContext.referenceImages, capturedMetadata?.imageSwapFaceSourceId) : submittedContext.referenceImages };
            }
            if (submittedContext.invalidReferences?.length) {
                message.warning(`参考引用“${submittedContext.invalidReferences[0].label}”当前不可用，请重新连接素材或删除这处引用标签。`);
                return;
            }
            if (mode === "audio" && sourceNode.metadata?.audioVoiceAction !== "voice_design" && sourceNode.metadata?.audioVoiceSourceMode === "sample" && sourceNode.metadata.audioCloneSampleAssetId) {
                try {
                    const referenceAudios = appendSelectedAudioSample(submittedContext.referenceAudios, sourceNode.metadata.audioCloneSampleAssetId, useAssetStore.getState().assets);
                    submittedContext = { ...submittedContext, referenceAudios, audioCount: referenceAudios.length };
                } catch (error) {
                    message.warning(error instanceof Error ? error.message : "所选音频暂时不可用，请重新选择");
                    return;
                }
            }
            const runController = startGenerationRequest(nodeId, nodeId, nodeId);
            try {
                const baseGenerationConfig = buildGenerationConfig(effectiveConfig, sourceNode, mode, { hasVideoInput: submittedContext.referenceVideos.length > 0 });
                const generationConfig =
                    mode === "image"
                        ? freezeCanvasImageGenerationConfig(
                              baseGenerationConfig,
                              baseGenerationConfig.channelMode === "remote" ? (await resolvePlatformModel(baseGenerationConfig, baseGenerationConfig.model)) || undefined : undefined,
                          )
                        : baseGenerationConfig;
                const platformBoundaryError = platformRemoteCapabilityError(generationConfig, mode);
                if (platformBoundaryError) {
                    message.warning(platformBoundaryError);
                    return;
                }
                if (!isAiConfigReady(generationConfig, generationConfig.model, mode)) {
                    message.warning(generationConfigProblem(generationConfig, generationConfig.model, mode));
                    return;
                }
                if (mode !== "text" && (await blockNewAccountMediaRequest())) return;
                if (pageScope.signal.aborted || runController.signal.aborted || !editorAccess.canEdit() || !nodesRef.current.some((node) => node.id === nodeId)) return;

                // useBuiltinPanel.writeBackToSelf reuses built-in generation while writing the result back to the plugin node.
                // Image mode currently supports display-only nodes such as panoramas, with a useBuiltinPanel.promptPrefix.
                const builtinPanel = sourceNode ? getNodeDefinition(sourceNode.type)?.useBuiltinPanel : undefined;
                if (sourceNode && builtinPanel?.writeBackToSelf && builtinPanel.mode === "image") {
                    const scene = prompt.trim();
                    if (!scene) return;
                    const outboundPrompt = buildCanvasNodeOutboundPrompt({
                        prompt: submittedContext.prompt,
                        promptPrefix: builtinPanel.promptPrefix,
                    });
                    const controller = runController;
                    const runId = beginTaskObservation(nodeId, "image", controller.signal);
                    observeTaskUpdate({ nodeId, kind: "image", runId }, "progress", (node) => ({ ...node, metadata: { ...node.metadata, generationPrompt: outboundPrompt, status: NODE_STATUS_LOADING, errorDetails: undefined } }));
                    try {
                        const context = generationConfig.channelMode === "remote"
                            ? { ...submittedContext, prompt: outboundPrompt }
                            : await hydrateNodeGenerationContext({ ...submittedContext, prompt: outboundPrompt });
                        const refs = context.referenceImages;
                        const result = refs.length
                            ? await requestEdit({ ...generationConfig, count: "1" }, context.prompt, refs, imageRequestOptions(nodeId, controller.signal))
                            : await requestGeneration({ ...generationConfig, count: "1" }, context.prompt, imageRequestOptions(nodeId, controller.signal));
                        await deliverViewerImage(sourceNode, result, controller.signal, scene, generationConfig.model);
                        if (result.error) message.warning(result.error);
                    } catch (error) {
                        if (!isGenerationCanceled(error)) {
                            const errorDetails = syncAccountMediaQuotaError(error) || (error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                            message.error(errorDetails);
                            observeTaskUpdate({ nodeId, kind: "image", runId }, "failed", (node) => ({ ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails, ...(isPlatformTaskReviewRequired(error) ? { taskReviewRequired: true } : {}) } }), undefined, platformGenerationTiming(error));
                        }
                    }
                    return;
                }

                if (runController.signal.aborted) return;
                try {
                    const adoptedSourceNode = isCanvasMediaKind(sourceNode.type) ? sourceNode : await preserveNodeHistory(sourceNode);
                    if (sourceNode.type === CanvasNodeType.Text) sourceNode = adoptedSourceNode;
                }
                catch (error) { console.error("Canvas history preservation failed", error); message.error({ key: `canvas-history-preservation:${projectId}`, content: historyPreservationErrorMessage(error) }); return; }
                if (runController.signal.aborted) return;
                const sourceTextContent = sourceNode?.type === CanvasNodeType.Text ? sourceNode.metadata?.content?.trim() || "" : "";
                const editingTextNode = mode === "text" && Boolean(sourceTextContent);
                const preparingOwnMedia = (mode === "image" || mode === "video") && sourceNode.type === mode;
                if (preparingOwnMedia) {
                    beginTaskObservation(nodeId, mode, runController.signal);
                    if (submittedContext.referenceImages.length || submittedContext.referenceVideos.length || submittedContext.referenceAudios.length) reportGenerationProgress(nodeId, runController.signal, { stage: "preparing" });
                }
                let generationContext: Awaited<ReturnType<typeof hydrateNodeGenerationContext>>;
                try {
                    const outboundPrompt = buildCanvasNodeOutboundPrompt({
                        prompt: submittedContext.prompt,
                        sourceText: editingTextNode ? sourceTextContent : "",
                        formatTextEdit: (source, instruction) => t("canvas.projectPage.editTextPrompt", { source, prompt: instruction }),
                    });
                    // Platform image preparation owns reads, cancellation, retry
                    // and progress; an eager hydration bypasses that boundary.
                    const capturedContext = { ...submittedContext, prompt: outboundPrompt };
                    generationContext = mode === "image" && generationConfig.channelMode === "remote"
                        ? capturedContext : await hydrateNodeGenerationContext(capturedContext);
                } catch (error) {
                    if (!isGenerationCanceled(error)) {
                        const detail = error instanceof Error ? error.message : "参考素材暂时无法读取，请稍后再试";
                        message.error(detail);
                        if (preparingOwnMedia) {
                            const runId = taskRunId(runController.signal);
                            observeTaskUpdate({ nodeId, kind: mode, runId }, "failed", node => discardCanvasGenerationPreparationCard(node, { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails: detail } }, runId));
                        }
                    }
                    return;
                }
                const effectivePrompt = generationContext.prompt.trim();
                if (runController.signal.aborted || !editorAccess.canEdit()) {
                    return;
                }
                const reusesSourceNode = (mode === "text" && sourceNode?.type === CanvasNodeType.Text)
                    || (mode === "audio" && sourceNode?.type === CanvasNodeType.Audio)
                    || (mode === "video" && sourceNode?.type === CanvasNodeType.Video);
                const markSourceStatus = sourceNode?.type !== CanvasNodeType.Image && !editingTextNode && !reusesSourceNode;
                if (!effectivePrompt && (mode === "text" || mode === "audio")) {
                    return;
                }
                let generatedTargetNodeIds: string[] = [];
                let sourceStatusRunId: string | undefined;
                if (markSourceStatus) {
                    sourceStatusRunId = beginTaskObservation(nodeId, mode, runController.signal);
                    observeTaskUpdate({ nodeId, kind: mode, runId: sourceStatusRunId }, "progress", (node) => ({ ...node, metadata: { ...node.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } }));
                }

                try {
                    if (mode === "image") {
                        const count = Number(generationConfig.count);
                        const isImageNode = sourceNode?.type === CanvasNodeType.Image;
                        const reuseImageNode = isImageNode;
                        const referenceImages = generationContext.referenceImages;
                        const generationType = referenceImages.length ? ("edit" as const) : ("generation" as const);
                        const generationMetadata = buildImageGenerationMetadata(generationType, generationConfig, count, referenceImages);
                        const parentConfig = NODE_DEFAULT_SIZE[isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
                        const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                        const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                        const rootId = reuseImageNode ? nodeId : nanoid();
                        const imageIds = Array.from({ length: count }, () => nanoid());
                        const rootNode: CanvasNodeData = {
                            id: rootId,
                            type: CanvasNodeType.Image,
                            title: effectivePrompt.slice(0, 32) || "Generated Image",
                            position: {
                                x: reuseImageNode ? parentPosition.x : parentPosition.x + parentConfig.width + 96,
                                y: reuseImageNode ? parentPosition.y : parentPosition.y + parentConfig.height / 2 - imageConfig.height / 2,
                            },
                            width: reuseImageNode ? sourceNode?.width || imageConfig.width : imageConfig.width,
                            height: reuseImageNode ? sourceNode?.height || imageConfig.height : imageConfig.height,
                            metadata: {
                                primaryImageId: undefined,
                                imageTaskId: undefined,
                                latestGeneratedPrimaryTaskId: undefined,
                                imageTaskRecoveryBlocked: undefined,
                                taskReviewRequired: undefined,
                                deletedImageResults: undefined,
                                prompt: submittedOperation ? capturedMetadata?.prompt : effectivePrompt,
                                generationPrompt: effectivePrompt,
                                status: NODE_STATUS_LOADING,
                                images: imageIds.map((id, generationResultOrdinal) => ({ id, generationResultOrdinal, status: NODE_STATUS_LOADING, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" })),
                                ...generationMetadata,
                            },
                        };

                        if (reuseImageNode) {
                            const preparationAccepted = observeTaskUpdate(
                                { nodeId: rootId, kind: "image", runId: taskRunId(runController.signal) },
                                "progress",
                                (node) => ({
                                    ...node,
                                    metadata: mergeCanvasGenerationStart(node.metadata, capturedMetadata, { ...rootNode.metadata,
                                        images: rootNode.metadata?.images, errorDetails: undefined }),
                                }),
                            );
                            if (!preparationAccepted) return;
                        } else {
                            const generationNodes = [
                                ...nodesRef.current.map((node) =>
                                    node.id === nodeId
                                        ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } }
                                        : node,
                                ),
                                rootNode,
                            ];
                            nodesRef.current = generationNodes;
                            documentEditor.command(() => {
                                setNodes(generationNodes);
                                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]);
                            });
                        }
                        generatedTargetNodeIds = [rootId];

                        const controller = rootId === nodeId ? runController : startGenerationRequest(rootId, nodeId, nodeId, runController);
                        const runId = reuseImageNode ? taskRunId(controller.signal) : beginTaskObservation(rootId, "image", controller.signal);
                        let hasSuccess = false;
                        let hasFailure = false;
                        let reviewRequired = false;
                        let recoveryBlocked = false;
                        let firstError = "";
                        let generatedImages: Array<CanvasImageTaskBatchSlot<GeneratedImage>> = [];
                        let batchTaskId: string | undefined;
                        // Non-task channels bind slots locally, so retain their durable
                        // completion order here. Platform task results select their
                        // primary inside applyCanvasImageTaskBinding.
                        const recordedBatchImages: CanvasNodeImage[] = [];
                        const deliveredSlotIds = new Set<string>();
                        const batchCanceled = await withGenerationRequestCleanup(
                            async () => {
                                try {
                                    const batch = await requestCanvasImageTaskBatch(imageIds.map((slotId, resultOrdinal) => ({ slotId, resultOrdinal })), count, (frozenCount) =>
                                        referenceImages.length
                                            ? requestEdit({ ...generationConfig, count: frozenCount }, effectivePrompt, referenceImages, imageRequestOptions(rootId, controller.signal))
                                            : requestGeneration({ ...generationConfig, count: frozenCount }, effectivePrompt, imageRequestOptions(rootId, controller.signal)),
                                    );
                                    generatedImages = batch.slots;
                                    batchTaskId = batch.taskId;
                                    const readable = generatedImages.flatMap((slot): CanvasTransientTaskImage[] => {
                                        if (slot.status !== "success" || !batchTaskId) return [];
                                        const identity = platformImageTaskResultIdentity(slot.image.dataUrl);
                                        return identity?.taskId === batchTaskId && identity.ordinal === slot.resultOrdinal
                                            ? [{ scope: mediaScope, taskId: batchTaskId, runId, slotId: slot.slotId, resultOrdinal: slot.resultOrdinal, url: slot.image.dataUrl }] : [];
                                    });
                                    if (readable.length && !controller.signal.aborted && !pageScope.signal.aborted) {
                                        setTransientImageByNode((current) => ({ ...current, [rootId]: readable }));
                                    }
                                    if (batch.error) {
                                        firstError = batch.error;
                                        hasFailure = true;
                                    }
                                    const failedSlots = generatedImages.filter((slot) => slot.status === "error");
                                    if (failedSlots.length) {
                                        hasFailure = true;
                                        if (!firstError) firstError = failedSlots[0].error;
                                        for (const failure of failedSlots) observeTaskUpdate({ nodeId: rootId, kind: "image", runId, slotId: failure.slotId }, "failed", (node) => ({ ...node, metadata: { ...node.metadata, images: node.metadata?.images?.map((image) => image.id === failure.slotId ? { ...image, status: NODE_STATUS_ERROR, errorDetails: failure.error } : image) } }));
                                    }
                                    const originalSlotIds = new Set(imageIds);
                                    const extraSlots = generatedImages.filter((slot) => slot.status === "success" && !originalSlotIds.has(slot.slotId));
                                    if (extraSlots.length) {
                                        const generationTaskId = batchTaskId;
                                        for (const slot of extraSlots) observeTaskUpdate({ nodeId: rootId, kind: "image", runId, taskId: generationTaskId, slotId: slot.slotId }, "progress", (node) => {
                                            const images = [...(node.metadata?.images || []), { id: slot.slotId, generationTaskId, generationResultOrdinal: slot.resultOrdinal, status: NODE_STATUS_LOADING, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" }];
                                            return { ...node, metadata: { ...node.metadata, images, count: images.length } };
                                        });
                                    }
                                } catch (error) {
                                    if (isGenerationCanceled(error)) return true;
                                    firstError = syncAccountMediaQuotaError(error) || (error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                                    hasFailure = true;
                                    reviewRequired = isPlatformTaskReviewRequired(error);
                                    for (const slot of nodesRef.current.find((node) => node.id === rootId)?.metadata?.images || []) observeTaskUpdate({ nodeId: rootId, kind: "image", runId, slotId: slot.id }, "failed", (node) => ({ ...node, metadata: { ...node.metadata, ...(reviewRequired ? { taskReviewRequired: true } : {}), images: node.metadata?.images?.map((image) => image.id === slot.id ? { ...image, status: NODE_STATUS_ERROR, errorDetails: firstError } : image) } }), undefined, platformGenerationTiming(error));
                                }
                                for (const generated of generatedImages) {
                                    if (generated.status === "error") continue;
                                    const { slotId: imageId, resultOrdinal, image } = generated;
                                    const taskId = batchTaskId;
                                    try {
                                        if (taskId) {
                                            const outcome = await deliverImageTaskResult({
                                                nodeId: rootId,
                                                slotId: imageId,
                                                resultOrdinal,
                                                taskId,
                                                image,
                                                signal: controller.signal,
                                                title: effectivePrompt.slice(0, 32),
                                                prompt: effectivePrompt,
                                                model: generationConfig.model,
                                                source: "canvas-image",
                                            });
                                            if (outcome === "bound" || outcome === "handled") {
                                                deliveredSlotIds.add(imageId);
                                                const current = nodesRef.current.find((node) => node.id === rootId);
                                                hasSuccess = hasSuccess || Boolean(current?.metadata?.images?.some((item) => item.generationTaskId === taskId && item.status === "success" && item.storageKey));
                                                const primary = current?.metadata?.images?.find((item) => item.id === current.metadata?.primaryImageId);
                                                if (primary?.id === imageId) {
                                                    const imageSize = fitNodeSize(primary.naturalWidth || imageConfig.width, primary.naturalHeight || imageConfig.height, imageConfig.width, imageConfig.height);
                                                    observeTaskUpdate({ nodeId: rootId, kind: "image", runId, taskId, slotId: imageId }, "completed", (node) => node.metadata?.primaryImageId === imageId ? { ...node, ...imageSize } : node);
                                                }
                                            }
                                        } else {
                                            const uploaded = await uploadImage(image.dataUrl, { signal: controller.signal });
                                            const displayUrl = uploaded.url || image.dataUrl;
                                            const historyId = nanoid();
                                            recordCanvasMediaOutput({ id: historyId, status: "success", kind: "image", origin: "ai", source: "canvas-image", canvasNodeId: canvasNodeHistoryKey(projectId, rootId), title: effectivePrompt.slice(0, 32), prompt: effectivePrompt, model: generationConfig.model, storageKey: uploaded.storageKey, fallbackUrl: displayUrl, width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType });
                                            const item: CanvasNodeImage = { id: imageId, generationHistoryRecordId: historyId, status: NODE_STATUS_SUCCESS, content: durableMediaContent(uploaded.storageKey, displayUrl), storageKey: uploaded.storageKey, ...(uploaded.width ? { naturalWidth: uploaded.width } : {}), ...(uploaded.height ? { naturalHeight: uploaded.height } : {}), bytes: uploaded.bytes, mimeType: uploaded.mimeType };
                                            recordedBatchImages.push(item);
                                            const imageSize = fitNodeSize(uploaded.width || imageConfig.width, uploaded.height || imageConfig.height, imageConfig.width, imageConfig.height);
                                            observeTaskUpdate({ nodeId: rootId, kind: "image", runId, slotId: imageId }, "completed", (node) => {
                                                const images = node.metadata?.images?.map((current) => current.id === imageId ? item : current) || [];
                                                if (node.metadata?.primaryImageId) return { ...node, metadata: { ...node.metadata, images } };
                                                return {
                                                    ...node,
                                                    ...imageSize,
                                                    metadata: {
                                                        ...node.metadata,
                                                        content: item.content,
                                                        storageKey: item.storageKey,
                                                        naturalWidth: item.naturalWidth,
                                                        naturalHeight: item.naturalHeight,
                                                        bytes: item.bytes,
                                                        mimeType: item.mimeType,
                                                        images,
                                                        primaryImageId: imageId,
                                                    },
                                                };
                                            });
                                            hasSuccess = true;
                                            deliveredSlotIds.add(imageId);
                                        }
                                    } catch (error) {
                                        if (isGenerationCanceled(error)) return true;
                                        recoveryBlocked = recoveryBlocked || pausesAutomaticImageRecovery(error);
                                        const errorDetails = syncAccountMediaQuotaError(error) || (error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                                        if (!firstError) firstError = errorDetails;
                                        hasFailure = true;
                                        observeTaskUpdate({ nodeId: rootId, kind: "image", runId, slotId: imageId }, "failed", (node) => ({ ...node, metadata: { ...node.metadata, images: node.metadata?.images?.map((current) => current.id === imageId ? { ...current, status: NODE_STATUS_ERROR, errorDetails } : current) } }));
                                    }
                                }
                                return false;
                            },
                            () => {
                                if (controller.signal.aborted || pageScope.signal.aborted) setTransientImageByNode((current) => {
                                    if (current[rootId]?.[0]?.runId !== runId) return current;
                                    const { [rootId]: _cancelled, ...remaining } = current;
                                    return remaining;
                                });
                                if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                            },
                        );
                        if (batchCanceled) return;
                        if (controller.signal.aborted) return;
                        if (hasFailure) {
                            (reviewRequired ? message.warning : message.error)(hasSuccess ? t("canvas.projectPage.partialFailed") : firstError || t("canvas.projectPage.generationFailed"));
                        }
                        const latestGeneratedImage = recordedBatchImages[recordedBatchImages.length - 1];
                        if (latestGeneratedImage) {
                            const latestImageSize = fitNodeSize(latestGeneratedImage.naturalWidth || imageConfig.width, latestGeneratedImage.naturalHeight || imageConfig.height, imageConfig.width, imageConfig.height);
                            observeTaskUpdate({ nodeId: rootId, kind: "image", runId }, "progress", (node) => ({
                                ...node,
                                ...latestImageSize,
                                metadata: {
                                    ...node.metadata,
                                    content: latestGeneratedImage.content,
                                    storageKey: latestGeneratedImage.storageKey,
                                    generationHistoryRecordId: latestGeneratedImage.generationHistoryRecordId,
                                    naturalWidth: latestGeneratedImage.naturalWidth,
                                    naturalHeight: latestGeneratedImage.naturalHeight,
                                    bytes: latestGeneratedImage.bytes,
                                    mimeType: latestGeneratedImage.mimeType,
                                    primaryImageId: latestGeneratedImage.id,
                                },
                            }));
                        }
                        const terminalResultOrdinals = new Set(generatedImages.filter((slot) => slot.status === "success").map((slot) => slot.resultOrdinal));
                        const currentImageNode = nodesRef.current.find((node) => node.id === rootId);
                        const taskId = currentImageNode?.metadata?.imageTaskId;
                        if (taskId && currentImageNode?.metadata) {
                            const completion = canvasImageTaskCompletion(currentImageNode.metadata, taskId, terminalResultOrdinals, firstError);
                            const deliveryPatch = completion.patch;
                            const completionPatch = {
                                ...deliveryPatch,
                                ...(Object.hasOwnProperty.call(deliveryPatch, "imageTaskId") ? { latestGeneratedPrimaryTaskId: undefined } : {}),
                            };
                            try {
                                await persistGenerationTaskIdentity(rootId, {
                                    ...completionPatch,
                                    ...(recoveryBlocked ? { imageTaskRecoveryBlocked: true } : { imageTaskRecoveryBlocked: undefined }),
                                    ...(reviewRequired ? { taskReviewRequired: true } : {}),
                                }, { kind: "image", runId, taskId, phase: completion.phase, persistencePhase: "accepted", fitMedia: Boolean(completionPatch.primaryImageId) && !canvasImageTaskUsesServerLayout(currentImageNode, taskId), signal: controller.signal });
                                if (Object.prototype.hasOwnProperty.call(completionPatch, "imageTaskId")) {
                                    for (const key of imageDeliveryReceiptsRef.current.keys()) {
                                        if (key.startsWith(`${taskId}\u0000`)) imageDeliveryReceiptsRef.current.delete(key);
                                    }
                                }
                            } catch (error) {
                                reportTaskIdentityFailure(error);
                            }
                        } else {
                            observeTaskUpdate({ nodeId: rootId, kind: "image", runId }, "completed", (node) => ({ ...node, metadata: { ...node.metadata, ...canvasImageBatchCompletion(hasSuccess, firstError), ...imageTaskDeliveryPatch(generatedImages, deliveredSlotIds) } }));
                        }
                        return;
                    }

                    if (mode === "video") {
                        const spec = nodeSizeFromRatio(generationConfig.size, NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, NODE_DEFAULT_SIZE[CanvasNodeType.Video].height) || NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                        const reuseVideoNode = sourceNode?.type === CanvasNodeType.Video;
                        const videoId = reuseVideoNode ? nodeId : nanoid();
                        const parent = sourceNode?.position || { x: 0, y: 0 };
                        const videoNode: CanvasNodeData = {
                            id: videoId,
                            type: CanvasNodeType.Video,
                            title: effectivePrompt.slice(0, 32) || "Generated Video",
                            position: reuseVideoNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y },
                            width: reuseVideoNode ? sourceNode.width : spec.width,
                            height: reuseVideoNode ? sourceNode.height : spec.height,
                            metadata: {
                                videoTaskId: undefined,
                                videoTaskProvider: undefined,
                                taskReviewRequired: undefined,
                                prompt: effectivePrompt,
                                generationPrompt: effectivePrompt,
                                status: NODE_STATUS_LOADING,
                                model: generationConfig.model,
                                videoVariantId: generationConfig.videoVariantId,
                                videoAspectRatio: generationConfig.videoAspectRatio,
                                size: generationConfig.size,
                                seconds: generationConfig.videoSeconds,
                                vquality: generationConfig.vquality,
                                generateAudio: generationConfig.videoGenerateAudio,
                                watermark: generationConfig.videoWatermark,
                                videoMode: generationConfig.videoMode,
                                references: generationReferenceUrls(generationContext),
                            },
                        };
                        if (reuseVideoNode) {
                            // Preparation and completion belong to the same task writer.
                            // An ordinary edit here would revoke the task's status ownership.
                            observeTaskUpdate({ nodeId, kind: "video", runId: taskRunId(runController.signal) }, "progress", (node) => ({
                                ...node, metadata: mergeCanvasGenerationStart(node.metadata, capturedMetadata, { ...videoNode.metadata, errorDetails: undefined }),
                            }));
                        } else documentEditor.command(() => {
                            setNodes((prev) => [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), videoNode]);
                            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: videoId }]);
                        });
                        generatedTargetNodeIds = [videoId];
                        const controller = startGenerationRequest(videoId, nodeId, nodeId, runController);
                        beginTaskObservation(videoId, "video", controller.signal);
                        try {
                            await completeVideoNodeTask(
                                videoId,
                                generationConfig,
                                effectivePrompt,
                                generationContext.referenceImages,
                                controller.signal,
                                {
                                    size: generationConfig.size,
                                    seconds: generationConfig.videoSeconds,
                                    vquality: generationConfig.vquality,
                                    generateAudio: generationConfig.videoGenerateAudio,
                                    watermark: generationConfig.videoWatermark,
                                    videoMode: generationConfig.videoMode,
                                    videoVariantId: generationConfig.videoVariantId,
                                    videoAspectRatio: generationConfig.videoAspectRatio,
                                    references: generationReferenceUrls(generationContext),
                                },
                                generationContext.referenceVideos,
                                generationContext.referenceAudios,
                            );
                        } finally {
                            finishGenerationRequest(videoId, controller);
                        }
                        return;
                    }

                    if (mode === "audio") {
                        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                        const reuseAudioNode = sourceNode?.type === CanvasNodeType.Audio;
                        const audioId = reuseAudioNode ? nodeId : nanoid();
                        const parent = sourceNode?.position || { x: 0, y: 0 };
                        const audioNode: CanvasNodeData = {
                            id: audioId,
                            type: CanvasNodeType.Audio,
                            title: effectivePrompt.slice(0, 32) || "Generated Audio",
                            position: reuseAudioNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y + ((sourceNode?.height || spec.height) - spec.height) / 2 },
                            width: reuseAudioNode ? sourceNode.width : spec.width,
                            height: reuseAudioNode ? sourceNode.height : spec.height,
                            metadata: { prompt: effectivePrompt, generationPrompt: effectivePrompt, status: NODE_STATUS_LOADING, ...buildAudioGenerationMetadata(generationConfig) },
                        };
                        documentEditor.command(() => {
                            setNodes((prev) =>
                                reuseAudioNode
                                    ? prev.map((node) => (node.id === nodeId ? { ...node, metadata: mergeCanvasGenerationStart(node.metadata, capturedMetadata, { ...audioNode.metadata, errorDetails: undefined }) } : node))
                                    : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), audioNode],
                            );
                            if (!reuseAudioNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: audioId }]);
                        });
                        generatedTargetNodeIds = [audioId];
                        const controller = startGenerationRequest(audioId, nodeId, nodeId, runController);
                        const runId = beginTaskObservation(audioId, "audio", controller.signal);
                        try {
                            const audio = await requestCanvasAudioGeneration(generationConfig, effectivePrompt, {
                                ...audioRequestOptions(audioId, controller.signal),
                                cloudProjectId: requireCloudProjectId,
                                prepareCanvasTarget: preparationSignal => prepareGenerationTarget(audioId, "audio", preparationSignal),
                                signal: controller.signal,
                                taskId: generationConfig.channelMode === "remote" ? sourceNode.metadata?.audioTaskId : undefined,
                                clientContext: { canvasId: projectId, nodeId: audioId },
                                audios: generationContext.referenceAudios,
                                onPreview: (url, taskId) => showTaskMediaPreview(audioId, controller.signal, url, taskId),
                                onTaskId: async (audioTaskId, rejection) => persistGenerationTaskIdentity(audioId, { audioTaskId }, {
                                    kind: "audio", runId, taskId: audioTaskId, phase: "progress", persistencePhase: "before-request", signal: controller.signal, rejection,
                                }),
                            });
                            const historyRecord = recordCanvasMediaOutput({ ...(audio.taskId ? { id: `light:${audio.taskId}:0`, resultIdentity: `canvas-audio-task:${audio.taskId}:0` } : {}), status: "success", kind: "audio", origin: "ai", source: "canvas-audio", canvasNodeId: canvasNodeHistoryKey(projectId, audioId), title: effectivePrompt.slice(0, 32), prompt: effectivePrompt, model: generationConfig.model, storageKey: audio.storageKey, fallbackUrl: audio.url, bytes: audio.bytes, mimeType: audio.mimeType, durationMs: audio.durationMs });
                            controller.signal.throwIfAborted();
                            pageScope.signal.throwIfAborted();
                            observeTaskUpdate({ nodeId: audioId, kind: "audio", runId, resultId: historyRecord?.id }, "completed", (node) => ({ ...node, metadata: { ...replaceAudioMetadata(node.metadata, audio), audioTaskId: undefined, generationHistoryRecordId: historyRecord?.id, generationRunId: runId } }));
                        } finally {
                            finishGenerationRequest(audioId, controller);
                        }
                        return;
                    }

                    const textCount = getGenerationCount(String(sourceNode?.metadata?.textCount || 1));
                    const parentConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                    const textConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                    const reuseTextNode = sourceNode?.type === CanvasNodeType.Text;
                    const rootId = reuseTextNode ? nodeId : nanoid();
                    const textIds = Array.from({ length: textCount }, () => nanoid());
                    const rootNode: CanvasNodeData = {
                        id: rootId,
                        type: CanvasNodeType.Text,
                        title: reuseTextNode ? sourceNode.title : effectivePrompt.slice(0, 32) || "Generated Text",
                        position: reuseTextNode ? sourceNode.position : { x: parentPosition.x + parentConfig.width + 96, y: parentPosition.y + parentConfig.height / 2 - textConfig.height / 2 },
                        width: reuseTextNode ? sourceNode.width : textConfig.width,
                        height: reuseTextNode ? sourceNode.height : textConfig.height,
                        metadata: {
                            prompt: editingTextNode ? prompt : effectivePrompt,
                            generationPrompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            errorDetails: undefined,
                            fontSize: reuseTextNode ? sourceNode.metadata?.fontSize ?? 14 : 14,
                            model: generationConfig.model,
                            reasoningEffort: generationConfig.reasoningEffort,
                            textCount,
                            texts: textIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "" })),
                            // A reroll keeps the accepted text visible until a new output is durable.
                            // New/empty nodes can stream their first result directly into the preview.
                            primaryTextId: sourceTextContent ? undefined : textIds[0],
                        },
                    };
                    documentEditor.command(() => {
                        setNodes((prev) =>
                            reuseTextNode
                                ? prev.map((node) => (node.id === nodeId ? { ...node, metadata: mergeCanvasGenerationStart(node.metadata, capturedMetadata, rootNode.metadata) } : node))
                                : [...prev, rootNode],
                        );
                        if (!reuseTextNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]);
                    });
                    generatedTargetNodeIds = [rootId];

                    const controller = rootId === nodeId ? runController : startGenerationRequest(rootId, nodeId, nodeId, runController);
                    const runId = beginTaskObservation(rootId, "text", controller.signal);
                    const recordedTexts: CanvasNodeText[] = [];
                    const results = await Promise.all(
                        textIds.map(async (textId): Promise<CanvasNodeText | null> => {
                            let streamed = "";
                            try {
                                const answer = await requestImageQuestion(
                                    generationConfig,
                                    buildNodeResponseMessages({ ...generationContext, prompt: effectivePrompt }),
                                    (text) => {
                                        streamed = text;
                                        observeTaskUpdate({ nodeId: rootId, kind: "text", runId, slotId: textId }, "progress", (node) => ({ ...node, metadata: { ...node.metadata, ...(node.metadata?.primaryTextId === textId ? { content: text } : {}), texts: node.metadata?.texts?.map((item) => item.id === textId ? { ...item, content: text } : item) } }));
                                    },
                                    { signal: controller.signal },
                                );
                                const content = answer || streamed;
                                const historyRecord = await recordDurableOutput({ status: "success", kind: "text", origin: "ai", source: "canvas-text", resultIdentity: `canvas-text:${projectId}:${textId}`, canvasNodeId: canvasNodeHistoryKey(projectId, rootId), title: effectivePrompt.slice(0, 32), prompt: effectivePrompt, model: generationConfig.model, text: content });
                                controller.signal.throwIfAborted();
                                pageScope.signal.throwIfAborted();
                                const completedText = { id: textId, status: NODE_STATUS_SUCCESS, content, ...(historyRecord ? { generationHistoryRecordId: historyRecord.id, generationHistoryText: content } : {}) } satisfies CanvasNodeText;
                                if (historyRecord) recordedTexts.push(completedText);
                                observeTaskUpdate({ nodeId: rootId, kind: "text", runId, slotId: textId, resultId: historyRecord?.id }, "completed", (node) => ({ ...node, metadata: { ...node.metadata, ...(node.metadata?.primaryTextId === textId ? { content } : {}), ...(node.metadata?.primaryTextId === textId && historyRecord ? { generationHistoryRecordId: historyRecord.id, generationHistoryText: content } : {}), texts: node.metadata?.texts?.map((item) => item.id === textId ? completedText : item) } }));
                                return completedText;
                            } catch (error) {
                                if (isGenerationCanceled(error)) return null;
                                const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                                observeTaskUpdate({ nodeId: rootId, kind: "text", runId, slotId: textId }, "failed", (node) => ({ ...node, metadata: { ...node.metadata, texts: node.metadata?.texts?.map((item) => item.id === textId ? { ...item, status: NODE_STATUS_ERROR, errorDetails } : item) } }));
                                return { id: textId, status: NODE_STATUS_ERROR, content: "", errorDetails } satisfies CanvasNodeText;
                            }
                        }),
                    );
                    if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                    if (controller.signal.aborted) return;
                    const completedTexts = results.flatMap((item) => (item?.status === NODE_STATUS_SUCCESS ? [item] : []));
                    const failedTexts = results.filter((item) => item?.status === NODE_STATUS_ERROR);
                    const firstText = completedTexts[0];
                    const latestText = recordedTexts[recordedTexts.length - 1] || firstText;
                    if (completedTexts.length <= 1) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== rootId)));
                    if (failedTexts.length) message.error(firstText ? t("canvas.projectPage.partialTextFailed") : failedTexts[0]?.errorDetails || t("canvas.projectPage.generationFailed"));
                    observeTaskUpdate({ nodeId: rootId, kind: "text", runId, resultId: firstText?.generationHistoryRecordId }, firstText ? "completed" : "failed", (node) => {
                        const primaryText = resolveCanvasTextPrimary(completedTexts, latestText?.id || node.metadata?.primaryTextId);
                        if (primaryText) {
                            return { ...node, metadata: { ...node.metadata, content: primaryText.content, primaryTextId: primaryText.primaryTextId, generationHistoryRecordId: primaryText.generationHistoryRecordId, generationHistoryText: primaryText.generationHistoryText, status: NODE_STATUS_SUCCESS, errorDetails: undefined } };
                        }
                        if (reuseTextNode && sourceTextContent) {
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    content: sourceNode.metadata?.content,
                                    primaryTextId: sourceNode.metadata?.primaryTextId,
                                    generationHistoryRecordId: sourceNode.metadata?.generationHistoryRecordId,
                                    generationHistoryText: sourceNode.metadata?.generationHistoryText,
                                    texts: sourceNode.metadata?.texts,
                                    status: NODE_STATUS_SUCCESS,
                                    errorDetails: undefined,
                                },
                            };
                        }
                        return { ...node, metadata: { ...node.metadata, content: "", primaryTextId: undefined, generationHistoryRecordId: undefined, generationHistoryText: undefined, status: NODE_STATUS_ERROR, errorDetails: t("canvas.projectPage.generationFailed") } };
                    });
                } catch (error) {
                    if (isGenerationCanceled(error)) return;
                    const errorDetails = syncAccountMediaQuotaError(error) || (error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                    const reviewRequired = isPlatformTaskReviewRequired(error);
                    if (mode === "audio" && canvasDiagnosticErrorCode(error)?.startsWith("REFERENCE_PREPARATION_")) {
                        message.error({ content: errorDetails, key: `audio-preparation:${nodeId}` });
                    } else (reviewRequired ? message.warning : message.error)(errorDetails);
                    const targetIds = new Set(generatedTargetNodeIds);
                    if (markSourceStatus && !targetIds.has(nodeId) && sourceStatusRunId) {
                        const source = nodesRef.current.find((item) => item.id === nodeId);
                        if (source?.metadata?.status === NODE_STATUS_LOADING) {
                            observeTaskUpdate({ nodeId, kind: mode, runId: sourceStatusRunId }, "completed", (item) => ({
                                ...item,
                                metadata: {
                                    ...item.metadata,
                                    status: sourceNode.metadata?.status || NODE_STATUS_SUCCESS,
                                    errorDetails: sourceNode.metadata?.errorDetails,
                                },
                            }));
                        }
                    }
                    for (const targetId of targetIds) {
                        const target = nodesRef.current.find((item) => item.id === targetId);
                        if (!target) continue;
                        const kind: Exclude<CanvasTaskObservationKind, "billing"> = target.type === CanvasNodeType.Video ? "video" : target.type === CanvasNodeType.Audio ? "audio" : target.type === CanvasNodeType.Text ? "text" : "image";
                        const runId = taskRunId(runController.signal);
                        observeTaskUpdate({ nodeId: targetId, kind, runId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails, ...(reviewRequired ? { taskReviewRequired: true } : {}), ...(isVideoTaskFailed(error) && item.type === CanvasNodeType.Video ? { videoTaskId: undefined } : {}) } }), undefined, { ...platformGenerationTiming(error), failureStage: platformGenerationFailureStage(error) });
                    }
                }
            } catch (error) {
                if (!isGenerationCanceled(error)) message.error(error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
            } finally {
                finishGenerationRequest(nodeId, runController);
            }
        },
        [accountId, audioRequestOptions, documentEditor, setNodes, setConnections, beginTaskObservation, blockNewAccountMediaRequest, projectId, mediaScope, completeVideoNodeTask, deliverViewerImage, deliverImageTaskResult, effectiveConfig, finishGenerationRequest, imageRequestOptions, isAiConfigReady, preserveNodeHistory, message, observeTaskUpdate, pageScope, persistGenerationTaskIdentity, prepareGenerationTarget, reportTaskIdentityFailure, showTaskMediaPreview, pollVideoNodeTask, requireCloudProjectId, startGenerationRequest, syncAccountMediaQuotaError, t, taskRunId],
    );
    useEffect(() => {
        generateNodeRef.current = handleGenerateNode;
    }, [handleGenerateNode]);

    const handleRetryNode = useCallback(
        async (node: CanvasNodeData, imageId?: string, recoverArchive = false) => {
            if (!editorAccess.canEdit()) return;
            if (generationRequestsRef.current.has(node.id)) return;
            if (node.type === CanvasNodeType.Video && node.metadata?.taskReviewRequired) {
                if (!canvasVideoReviewOwnsSelection(node)) {
                    message.warning("这是一条历史任务记录，请切换到最新任务后核对平台状态。");
                    return;
                }
                const tasks = cloudProjectId ? useCanvasContinuityStore.getState().continuity[canvasContinuityKey(accountId, cloudProjectId)]?.tasks : undefined;
                const latest = newestCanvasTaskByNode(tasks || []).find(task => task.nodeId === node.id);
                if (node.metadata.videoTaskId && (!latest || latest.id === node.metadata.videoTaskId)) {
                    await pollVideoNodeTask(node);
                    return;
                }
                const task = canvasVideoReviewTask(node, latest);
                if (task) { await pollVideoNodeTask(node, false, task); return; }
                message.warning("当前任务记录暂时无法匹配，请稍后核对平台状态。");
                return;
            }
            if ((node.type === CanvasNodeType.Image || node.type === "panorama:viewer") && node.metadata?.taskReviewRequired && !node.metadata?.imageTaskId) {
                // A confirmed submission_unknown refund clears the local image task
                // identity, but the platform task number survives in the cloud
                // continuity list. When a retained paused/loading card still owns the
                // original request, that cloud row is the read-only query target: the
                // resume path below re-reads the exact original task by GET and never
                // re-submits. No matching cloud row leaves the reopen-canvas notice.
                const cloudTasks = cloudProjectId ? useCanvasContinuityStore.getState().continuity[canvasContinuityKey(accountId, cloudProjectId)]?.tasks : undefined;
                const latestImageTask = newestCanvasTaskByNode(cloudTasks || []).find(task => task.nodeId === node.id && task.kind === "image");
                const reviewImageTask = canvasImageReviewTask(node, latestImageTask);
                if (reviewImageTask) {
                    // The auto-resume "started" observation (runId = task id) still
                    // records imageTaskId as already set, and its baseline still does
                    // too, so re-applying imageTaskId through the save owner is rejected
                    // as a conflicting edit after the refund cleared it. A fresh
                    // observation run resets that ledger and its baseline; the original
                    // save owner then registers the original task id within that new
                    // run. This never starts a generation request or a new queue — the
                    // resume path re-entered below owns the querying run.
                    const recoveryRunId = nanoid();
                    observeTaskUpdate({ nodeId: node.id, kind: "image", runId: recoveryRunId, taskId: reviewImageTask.id }, "started", (item) => ({
                        ...item,
                        metadata: { ...item.metadata, generationRunId: recoveryRunId, status: NODE_STATUS_LOADING },
                    }));
                    try {
                        await persistGenerationTaskIdentity(node.id, { imageTaskId: reviewImageTask.id }, {
                            kind: "image", runId: recoveryRunId, taskId: reviewImageTask.id, phase: "progress", persistencePhase: "accepted",
                        });
                    } catch (error) {
                        if (isGenerationCanceled(error)) return;
                        reportTaskIdentityFailure(error);
                        message.warning("原任务编号尚未恢复，请重新打开画布或联系管理员核查");
                        return;
                    }
                    const recovered = nodesRef.current.find(item => item.id === node.id);
                    if (recovered?.metadata?.imageTaskId === reviewImageTask.id) return handleRetryNode(recovered, imageId, recoverArchive);
                }
            }
            if (node.metadata?.taskReviewRequired && !node.metadata?.imageTaskId && !node.metadata?.videoTaskId && !node.metadata?.audioTaskId) {
                message.warning("原任务编号尚未恢复，请重新打开画布或联系管理员核查");
                return;
            }
            if (node.metadata?.videoTaskId) {
                await pollVideoNodeTask(node);
                return;
            }
            if (node.type === CanvasNodeType.Text) {
                const prompt = (node.metadata?.prompt || "").trim();
                if (!prompt) {
                    message.warning(t("canvas.projectPage.retryPromptMissing"));
                    return;
                }
                await handleGenerateNode(node.id, "text", prompt, node.metadata?.promptDocument);
                return;
            }
            if (node.type === "panorama:viewer" && !node.metadata?.imageTaskId) {
                await handleGenerateNode(node.id, "image", node.metadata?.prompt || "", node.metadata?.promptDocument);
                return;
            }
            const sourceNode = node;
            const savedImageMetadata = hasImageTaskIdentity(node) || node.type === CanvasNodeType.Image ? node.metadata : undefined;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const retryMode: CanvasNodeGenerationMode = node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image";
            const resumingImageTask = retryMode === "image" && Boolean(node.metadata?.imageTaskId);
            const resumingPlatformTask = resumingImageTask || (retryMode === "audio" && Boolean(node.metadata?.audioTaskId));
            if (!resumingPlatformTask && hasUnsupportedCanvasOptions(node.metadata)) { message.warning(CANVAS_OPTION_UPDATE_MESSAGE); return; }
            if (!resumingPlatformTask && retryMode !== "text" && (await blockNewAccountMediaRequest())) return;
            const retryConfig = buildRetryGenerationConfig(effectiveConfig, sourceNode, node, retryMode);
            const generationConfig = resumingPlatformTask ? { ...retryConfig, channelMode: "remote" as const } : retryConfig;
            if (!resumingPlatformTask && retryMode === "image" && generationConfig.channelMode === "remote"
                && selectImageModelParameters(matchRemoteModel(platformDirectory.models, generationConfig.model, "image") || undefined, generationConfig).imageOperation) {
                await handleGenerateNode(node.id, "image", "");
                return;
            }
            const platformBoundaryError = platformRemoteCapabilityError(generationConfig, retryMode);
            if (!resumingPlatformTask && platformBoundaryError) {
                message.warning(platformBoundaryError);
                return;
            }
            if (!resumingPlatformTask && !isAiConfigReady(generationConfig, generationConfig.model, retryMode)) {
                message.warning(generationConfigProblem(generationConfig, generationConfig.model, retryMode));
                return;
            }

            let retryContext = hasSavedImageMetadata || resumingPlatformTask ? null : buildNodeGenerationContext(sourceNode.id, nodesRef.current, connectionsRef.current, sourceNode.metadata?.prompt || "", sourceNode.metadata?.promptDocument);
            if (retryContext?.invalidReferences?.length) {
                message.warning(`参考引用“${retryContext.invalidReferences[0].label}”当前不可用，请重新连接素材或删除这处引用标签。`);
                return;
            }
            if (retryMode === "audio" && retryContext && sourceNode.metadata?.audioVoiceAction !== "voice_design" && sourceNode.metadata?.audioVoiceSourceMode === "sample" && sourceNode.metadata.audioCloneSampleAssetId) {
                try {
                    const referenceAudios = appendSelectedAudioSample(retryContext.referenceAudios, sourceNode.metadata.audioCloneSampleAssetId, useAssetStore.getState().assets);
                    retryContext = { ...retryContext, referenceAudios, audioCount: referenceAudios.length };
                } catch (error) {
                    message.warning(error instanceof Error ? error.message : "所选音频暂时不可用，请重新选择");
                    return;
                }
            }
            const deferImageReads = retryMode === "image" && generationConfig.channelMode === "remote";
            const context = retryContext ? deferImageReads ? retryContext : await hydrateNodeGenerationContext(retryContext) : null;
            const prompt = (savedImageMetadata?.generationPrompt || savedImageMetadata?.prompt || context?.prompt || "").trim();
            if (!prompt && !resumingPlatformTask) {
                message.warning(t("canvas.projectPage.retryPromptMissing"));
                return;
            }
            const generationType = savedImageMetadata?.generationType;
            const useReferenceImages = generationType ? generationType === "edit" : Boolean(context?.referenceImages.length);
            const retryReferenceImages = resumingPlatformTask
                ? []
                : hasSavedImageMetadata && savedImageMetadata
                  ? await resolveMetadataReferences(savedImageMetadata, { deferReads: deferImageReads })
                  : useReferenceImages
                    ? context?.referenceImages.length
                        ? context.referenceImages
                        : sourceNodeReferenceImages(sourceNode)
                    : [];
            if (useReferenceImages && !retryReferenceImages) {
                message.error(t("canvas.projectPage.referenceMissing"));
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                      errorDetails: item.metadata?.content ? undefined : t("canvas.projectPage.referenceMissing"),
                                      images: item.metadata?.images?.map((image) => (image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails: t("canvas.projectPage.referenceMissing") } : image)),
                                  },
                              }
                            : item,
                    ),
                );
                return;
            }
            const retryImages = retryReferenceImages || [];

            if (generationRequestsRef.current.has(node.id)) return;
            let adoptedNode: CanvasNodeData;
            try { adoptedNode = isCanvasMediaKind(node.type) || node.type === "panorama:viewer" ? node : await preserveNodeHistory(node); }
            catch (error) { console.error("Canvas history preservation failed", error); message.error({ key: `canvas-history-preservation:${projectId}`, content: historyPreservationErrorMessage(error) }); return; }
            if (pageScope.signal.aborted) return;
            if (generationRequestsRef.current.has(node.id)) return;
            let imageRecoveryPlan: ReturnType<typeof planCanvasImageTaskRecovery> | null = null;
            if (resumingImageTask && node.type !== "panorama:viewer" && node.metadata?.imageTaskId && adoptedNode.metadata) {
                imageRecoveryPlan = planCanvasImageTaskRecovery(adoptedNode.metadata, node.metadata.imageTaskId);
                if (imageRecoveryPlan.status === "unsafe") {
                    reportCanvasDiagnostic({ localProjectId: projectId, ownerId: accountId, category: "generation", event: "task_recovery_blocked", stage: "image", code: imageRecoveryPlan.reason, nodeId: node.id, taskId: node.metadata.imageTaskId, count: adoptedNode.metadata.images?.length || 0, outcome: "failed" });
                    try {
                        await persistGenerationTaskIdentity(node.id, { status: NODE_STATUS_ERROR, errorDetails: imageRecoveryPlan.error, imageTaskRecoveryBlocked: true });
                    } catch (error) {
                        reportTaskIdentityFailure(error);
                        return;
                    }
                    message.error(imageRecoveryPlan.error);
                    return;
                }
                if (imageRecoveryPlan.migrated) {
                    try {
                        await persistGenerationTaskIdentity(node.id, { images: imageRecoveryPlan.images, imageTaskRecoveryBlocked: undefined });
                    } catch (error) {
                        reportTaskIdentityFailure(error);
                        return;
                    }
                    adoptedNode = { ...adoptedNode, metadata: { ...adoptedNode.metadata, images: imageRecoveryPlan.images, imageTaskRecoveryBlocked: undefined } };
                }
                const currentRecoveryMetadata = adoptedNode.metadata;
                if (!currentRecoveryMetadata) return;
                const completionPatch = imageTaskDeliveryPatch(currentRecoveryMetadata, node.metadata.imageTaskId);
                if (Object.prototype.hasOwnProperty.call(completionPatch, "imageTaskId")) {
                    try {
                        await persistGenerationTaskIdentity(node.id, { ...completionPatch, status: NODE_STATUS_SUCCESS, errorDetails: undefined }, {
                            kind: "image", taskId: node.metadata.imageTaskId, phase: "completed", persistencePhase: "accepted", fitMedia: Boolean(completionPatch.primaryImageId) && !canvasImageTaskUsesServerLayout(node, node.metadata.imageTaskId),
                            resultId: currentRecoveryMetadata.images?.find(image => image.generationTaskId === node.metadata?.imageTaskId && image.generationHistoryRecordId)?.generationHistoryRecordId,
                        });
                    } catch (error) {
                        reportTaskIdentityFailure(error);
                        return;
                    }
                    for (const key of imageDeliveryReceiptsRef.current.keys()) {
                        if (key.startsWith(`${node.metadata.imageTaskId}\u0000`)) imageDeliveryReceiptsRef.current.delete(key);
                    }
                    return;
                }
            }
            const controller = startGenerationRequest(node.id, sourceNode.id, node.id, new AbortController());
            const runId = beginTaskObservation(node.id, retryMode, controller.signal);
            observeTaskUpdate({ nodeId: node.id, kind: retryMode, runId, taskId: node.metadata?.imageTaskId, slotId: imageId }, "progress", (item) => ({
                ...item,
                metadata: {
                    ...item.metadata,
                    status: NODE_STATUS_LOADING,
                    errorDetails: undefined,
                    imageTaskRecoveryBlocked: undefined,
                    ...(!item.metadata?.content && adoptedNode.metadata?.content ? { content: adoptedNode.metadata.content, storageKey: adoptedNode.metadata.storageKey, naturalWidth: adoptedNode.metadata.naturalWidth, naturalHeight: adoptedNode.metadata.naturalHeight, bytes: adoptedNode.metadata.bytes, mimeType: adoptedNode.metadata.mimeType } : {}),
                    images: adoptedNode.metadata?.images?.map((image) => ((resumingImageTask && image.generationTaskId === node.metadata?.imageTaskId && !image.storageKey) || image.id === imageId ? { ...image, status: NODE_STATUS_LOADING, errorDetails: undefined } : image)),
                },
            }));

            try {
                if (recoverArchive && resumingImageTask && node.metadata?.taskReviewRequired && node.metadata.imageTaskId) {
                    await recoverPlatformImageArchive(node.metadata.imageTaskId, controller.signal);
                    controller.signal.throwIfAborted();
                }
                if (node.type === "panorama:viewer" && node.metadata?.imageTaskId) {
                    const options = imageRequestOptions(node.id, controller.signal, node.metadata.imageTaskId);
                    const result = await requestGeneration({ ...generationConfig, count: "1" }, prompt, options);
                    await deliverViewerImage(node, result, controller.signal, prompt, generationConfig.model);
                    return;
                }
                if (node.type === CanvasNodeType.Video) {
                    await completeVideoNodeTask(
                        node.id,
                        generationConfig,
                        prompt,
                        retryImages,
                        controller.signal,
                        {
                            size: generationConfig.size,
                            seconds: generationConfig.videoSeconds,
                            vquality: generationConfig.vquality,
                            generateAudio: generationConfig.videoGenerateAudio,
                            watermark: generationConfig.videoWatermark,
                            videoMode: generationConfig.videoMode,
                            videoVariantId: generationConfig.videoVariantId,
                            videoAspectRatio: generationConfig.videoAspectRatio,
                        },
                        context?.referenceVideos || [],
                        context?.referenceAudios || [],
                        "canvas-retry",
                    );
                    return;
                }
                if (node.type === CanvasNodeType.Audio) {
                    if (recoverArchive && node.metadata?.taskReviewRequired && node.metadata.audioTaskId) {
                        await recoverPlatformMediaArchive("audio", node.metadata.audioTaskId, controller.signal);
                        controller.signal.throwIfAborted();
                    }
                    const audio = await requestCanvasAudioGeneration(generationConfig, prompt, {
                        ...audioRequestOptions(node.id, controller.signal),
                        cloudProjectId: requireCloudProjectId,
                        prepareCanvasTarget: preparationSignal => prepareGenerationTarget(node.id, "audio", preparationSignal),
                        signal: controller.signal,
                        taskId: generationConfig.channelMode === "remote" ? node.metadata?.audioTaskId : undefined,
                        clientContext: { canvasId: projectId, nodeId: node.id },
                        audios: context?.referenceAudios || [],
                        onPreview: (url, taskId) => showTaskMediaPreview(node.id, controller.signal, url, taskId),
                        onTaskId: async (audioTaskId, rejection) => persistGenerationTaskIdentity(node.id, { audioTaskId }, {
                            kind: "audio", runId, taskId: audioTaskId, phase: "progress", persistencePhase: "before-request", signal: controller.signal, rejection,
                        }),
                    });
                    const historyRecord = recordCanvasMediaOutput({ ...(audio.taskId ? { id: `light:${audio.taskId}:0`, resultIdentity: `canvas-audio-task:${audio.taskId}:0` } : {}), status: "success", kind: "audio", origin: "ai", source: "canvas-retry", canvasNodeId: canvasNodeHistoryKey(projectId, node.id), title: node.title, prompt, model: generationConfig.model, storageKey: audio.storageKey, fallbackUrl: audio.url, bytes: audio.bytes, mimeType: audio.mimeType, durationMs: audio.durationMs });
                    observeTaskUpdate({ nodeId: node.id, kind: "audio", runId, resultId: historyRecord?.id }, "completed", (item) => ({ ...item, metadata: { ...replaceAudioMetadata(item.metadata, audio), audioTaskId: undefined, generationHistoryRecordId: historyRecord?.id, generationRunId: runId } }));
                    return;
                }

                const storeRetryImageSlots = async (slots: Array<CanvasImageTaskBatchSlot<GeneratedImage>>, taskId?: string): Promise<Array<CanvasImageBatchSlot<CanvasNodeImage>>> =>
                    Promise.all(
                        slots.map(async (slot) => {
                            if (slot.status === "error") return slot;
                            try {
                                // Platform retries have the same durable result identity as
                                // their cloud history. Keep that receipt instead of creating
                                // a second local original and an unrelated history record.
                                const uploaded = taskId
                                    ? await readCanvasGeneratedMedia(requireCloudProjectId(), taskId, slot.resultOrdinal, "image", controller.signal, mediaScope)
                                    : await uploadImage(slot.image.dataUrl, { signal: controller.signal });
                                const displayUrl = uploaded.url || slot.image.dataUrl;
                                const historyId = taskId ? `light:${taskId}:${slot.resultOrdinal}` : nanoid();
                                recordCanvasMediaOutput({ id: historyId, ...(taskId ? { resultIdentity: `canvas-image-task:${taskId}:${slot.resultOrdinal}` } : {}), status: "success", kind: "image", origin: "ai", source: "canvas-retry", canvasNodeId: canvasNodeHistoryKey(projectId, node.id), title: node.title, prompt, model: generationConfig.model, storageKey: uploaded.storageKey, fallbackUrl: displayUrl, width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType });
                                return {
                                    slotId: slot.slotId,
                                    status: "success" as const,
                                    image: {
                                        id: slot.slotId,
                                        generationHistoryRecordId: historyId,
                                        ...(taskId ? { generationTaskId: taskId, generationResultOrdinal: slot.resultOrdinal } : {}),
                                        status: NODE_STATUS_SUCCESS,
                                        content: durableMediaContent(uploaded.storageKey, displayUrl),
                                        storageKey: uploaded.storageKey,
                                        ...(uploaded.width ? { naturalWidth: uploaded.width } : {}),
                                        ...(uploaded.height ? { naturalHeight: uploaded.height } : {}),
                                        bytes: uploaded.bytes,
                                        mimeType: uploaded.mimeType,
                                    },
                                };
                            } catch (error) {
                                if (isGenerationCanceled(error)) throw error;
                                return { slotId: slot.slotId, status: "error" as const, error: error instanceof Error ? error.message : t("canvas.projectPage.generationFailed") };
                            }
                        }),
                    );

                if (resumingImageTask && node.metadata?.imageTaskId) {
                    if (!imageRecoveryPlan || imageRecoveryPlan.status !== "ready") return;
                    const taskId = node.metadata.imageTaskId;
                    let recoveryBlocked = false;
                    const batch = await requestCanvasImageTaskBatch(imageRecoveryPlan.slots, imageRecoveryPlan.expectedCount, (count) =>
                        requestGeneration(
                            { ...generationConfig, count },
                            prompt,
                            imageRequestOptions(node.id, controller.signal, taskId, imageRecoveryPlan?.status === "ready" ? imageRecoveryPlan.slots : undefined),
                        ),
                    );
                    const terminalResultOrdinals = new Set(batch.slots.filter((slot) => slot.status === "success").map((slot) => slot.resultOrdinal));
                    let successfulCount = 0;
                    let firstError = batch.error || "";
                    for (const slot of batch.slots) {
                        if (slot.status === "error") {
                            if (!firstError) firstError = slot.error;
                            continue;
                        }
                        try {
                            const outcome = await deliverImageTaskResult({ nodeId: node.id, slotId: slot.slotId, resultOrdinal: slot.resultOrdinal, taskId, image: slot.image, signal: controller.signal, title: node.title, prompt, model: generationConfig.model, source: "canvas-retry" });
                            if (outcome === "bound" || outcome === "handled") successfulCount += 1;
                        } catch (error) {
                            if (isGenerationCanceled(error)) throw error;
                            recoveryBlocked = recoveryBlocked || pausesAutomaticImageRecovery(error);
                            const errorDetails = error instanceof Error ? error.message : t("canvas.projectPage.generationFailed");
                            if (!firstError) firstError = errorDetails;
                            const slotId = nodesRef.current.find((item) => item.id === node.id)?.metadata?.images?.find((image) => image.generationTaskId === taskId && image.generationResultOrdinal === slot.resultOrdinal)?.id;
                            observeTaskUpdate({ nodeId: node.id, kind: "image", runId, taskId, slotId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, images: item.metadata?.images?.map((image) => image.generationTaskId === taskId && image.generationResultOrdinal === slot.resultOrdinal ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image) } }));
                        }
                    }
                    const current = nodesRef.current.find((item) => item.id === node.id);
                    if (current?.metadata?.imageTaskId === taskId) {
                        const completion = canvasImageTaskCompletion(current.metadata, taskId, terminalResultOrdinals, firstError);
                        const completionPatch = completion.patch;
                        await persistGenerationTaskIdentity(node.id, {
                            ...completionPatch,
                            ...(recoveryBlocked ? { imageTaskRecoveryBlocked: true } : { imageTaskRecoveryBlocked: undefined }),
                            taskReviewRequired: undefined,
                        }, { kind: "image", runId, taskId, phase: completion.phase, persistencePhase: "accepted", fitMedia: Boolean(completionPatch.primaryImageId) && !canvasImageTaskUsesServerLayout(current, taskId), signal: controller.signal });
                        if (Object.prototype.hasOwnProperty.call(completionPatch, "imageTaskId")) {
                            for (const key of imageDeliveryReceiptsRef.current.keys()) {
                                if (key.startsWith(`${taskId}\u0000`)) imageDeliveryReceiptsRef.current.delete(key);
                            }
                        }
                    }
                    if (firstError) successfulCount ? message.warning(firstError) : message.error(firstError);
                    return;
                }

                const retrySlotId = imageId || node.metadata?.primaryImageId || nanoid();
                const batch = await requestCanvasImageTaskBatch([{ slotId: retrySlotId, resultOrdinal: 0 }], 1, (count) =>
                    useReferenceImages
                        ? requestEdit({ ...generationConfig, count }, prompt, retryImages, imageRequestOptions(node.id, controller.signal))
                        : requestGeneration({ ...generationConfig, count }, prompt, imageRequestOptions(node.id, controller.signal)),
                );
                const storedSlots = await storeRetryImageSlots(batch.slots, batch.taskId);
                const successfulSlots = storedSlots.filter((slot) => slot.status === "success");
                const retryImage = successfulSlots.find((slot) => slot.slotId === retrySlotId)?.image || successfulSlots[0]?.image;
                const firstError = batch.error || storedSlots.find((slot) => slot.status === "error")?.error || "";
                const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const generationMetadata = savedImageMetadata?.generationType
                    ? {
                          generationType: savedImageMetadata.generationType,
                          model: generationConfig.model,
                          imageVariantId: savedImageMetadata.imageVariantId,
                          imageAspectRatio: savedImageMetadata.imageAspectRatio,
                          midjourneyPersonalization: generationConfig.midjourneyPersonalization ?? "",
                          size: generationConfig.size,
                          quality: generationConfig.quality,
                          ...(generationConfig.background ? { background: generationConfig.background } : {}),
                          ...(typeof generationConfig.midjourneyStylize === "number" ? { midjourneyStylize: generationConfig.midjourneyStylize } : {}),
                          ...(typeof generationConfig.midjourneyWeird === "number" ? { midjourneyWeird: generationConfig.midjourneyWeird } : {}),
                          ...(typeof generationConfig.midjourneyChaos === "number" ? { midjourneyChaos: generationConfig.midjourneyChaos } : {}),
                          ...(typeof generationConfig.midjourneyImageWeight === "number" ? { midjourneyImageWeight: generationConfig.midjourneyImageWeight } : {}),
                          count: savedImageMetadata.count || 1,
                          references: savedImageMetadata.references,
                      }
                    : buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, retryImages);
                observeTaskUpdate({ nodeId: node.id, kind: "image", runId, slotId: retrySlotId, resultId: retryImage?.generationHistoryRecordId }, retryImage ? "completed" : "failed", (item) => {
                        const images = mergeCanvasImageBatchSlots(item.metadata?.images || [], storedSlots);
                        const makePrimary = Boolean(retryImage) && (!imageId || (!item.metadata?.content && !item.metadata?.storageKey));
                        const edge = imageId ? Math.max(item.width, item.height) : 0;
                        const imageSize =
                            !retryImage || (imageId && item.metadata?.freeResize)
                                ? { width: item.width, height: item.height }
                                : imageId
                                  ? fitNodeSize(retryImage.naturalWidth || item.width, retryImage.naturalHeight || item.height, edge, edge)
                                  : fitNodeSize(retryImage.naturalWidth || imageConfig.width, retryImage.naturalHeight || imageConfig.height, imageConfig.width, imageConfig.height);
                        return {
                            ...item,
                            type: item.type,
                            ...(makePrimary
                                ? { width: imageSize.width, height: imageSize.height }
                                : {}),
                            metadata: {
                                ...item.metadata,
                                ...(makePrimary && retryImage
                                    ? {
                                          content: retryImage.content,
                                          storageKey: retryImage.storageKey,
                                          naturalWidth: retryImage.naturalWidth,
                                          naturalHeight: retryImage.naturalHeight,
                                          bytes: retryImage.bytes,
                                          mimeType: retryImage.mimeType,
                                      }
                                    : {}),
                                images,
                                primaryImageId: makePrimary && retryImage ? retryImage.id : item.metadata?.primaryImageId,
                                ...(retryImage
                                    ? {
                                          prompt,
                                          ...generationMetadata,
                                          status: NODE_STATUS_SUCCESS,
                                          errorDetails: firstError || undefined,
                                      }
                                    : {
                                          status: item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                          errorDetails: item.metadata?.content ? undefined : firstError || t("canvas.projectPage.generationFailed"),
                                      }),
                                ...imageTaskDeliveryPatch(batch.slots, new Set(successfulSlots.map((slot) => slot.slotId))),
                            },
                        };
                });
                if (firstError) successfulSlots.length ? message.warning(firstError) : message.error(firstError);
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = syncAccountMediaQuotaError(error) || (error instanceof Error ? error.message : t("canvas.projectPage.generationFailed"));
                const resumedImageTaskId = resumingImageTask ? node.metadata?.imageTaskId : undefined;
                const resumedAudioTaskId = node.type === CanvasNodeType.Audio ? node.metadata?.audioTaskId : undefined;
                const confirmedImageTaskFailure = typeof resumedImageTaskId === "string" && (
                    isConfirmedPlatformTaskFailure(error, resumedImageTaskId)
                    || isConfirmedPlatformSubmissionUnknownRefund(error, resumedImageTaskId)
                    || isClosedPlatformUnrecoverableTask(error, resumedImageTaskId)
                    || isPlatformErrorCode(error, "LIGHT_TASK_GONE")
                );
                const reviewRequired = isPlatformTaskReviewRequired(error);
                const resumedTaskId = resumedImageTaskId || resumedAudioTaskId;
                const clearReview = !reviewRequired && typeof resumedTaskId === "string" && (
                    isConfirmedPlatformTaskFailure(error, resumedTaskId)
                    || isClosedPlatformUnrecoverableTask(error, resumedTaskId)
                    || isPlatformErrorCode(error, "LIGHT_TASK_GONE")
                );
                (reviewRequired ? message.warning : message.error)(errorDetails);
                const currentTaskId = nodesRef.current.find((item) => item.id === node.id)?.metadata?.imageTaskId;
                const failureTaskId = resumedImageTaskId || currentTaskId;
                observeTaskUpdate({ nodeId: node.id, kind: retryMode, runId, taskId: failureTaskId, slotId: imageId }, "failed", (item) => ({ ...item, metadata: { ...item.metadata, status: confirmedImageTaskFailure || item.type === CanvasNodeType.Video ? NODE_STATUS_ERROR : item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails, ...(reviewRequired ? { taskReviewRequired: true } : clearReview ? { taskReviewRequired: undefined } : {}), images: item.metadata?.images?.map((image) => ((resumingImageTask && image.generationTaskId === resumedImageTaskId) || image.id === imageId ? { ...image, status: NODE_STATUS_ERROR, errorDetails } : image)), ...(isVideoTaskFailed(error) && item.type === CanvasNodeType.Video ? { videoTaskId: undefined } : {}) } }), undefined, { ...platformGenerationTiming(error), failureStage: platformGenerationFailureStage(error) });
            } finally {
                finishGenerationRequest(node.id, controller);
            }
        },
        [accountId, audioRequestOptions, cloudProjectId, documentEditor, setNodes, setConnections, beginTaskObservation, blockNewAccountMediaRequest, projectId, mediaScope, completeVideoNodeTask, deliverViewerImage, deliverImageTaskResult, effectiveConfig, finishGenerationRequest, handleGenerateNode, imageRequestOptions, isAiConfigReady, preserveNodeHistory, message, observeTaskUpdate, pageScope, persistGenerationTaskIdentity, platformDirectory.models, prepareGenerationTarget, reportTaskIdentityFailure, showTaskMediaPreview, pollVideoNodeTask, requireCloudProjectId, startGenerationRequest, syncAccountMediaQuotaError, t],
    );

    resumeMediaTaskRef.current = handleRetryNode;
    const recoverCloudTaskHistory = useCallback(async (task: CloudCanvasTaskSummary, node?: CanvasNodeData) => {
        if (!cloudProjectId) return;
        const links = (documentEditor.read().nodes.find(item => item.id === task.nodeId)?.metadata?.generationCards || [])
            .filter(card => card.taskId === task.id)
            .map(card => documentEditor.prepareGenerationHistoryLink({ projectId, nodeId: task.nodeId, card: { ...card } }));
        try {
            await recoverCanvasTaskHistory(JSON.stringify([accountId, cloudProjectId, "deliver", task.id]), pageScope.signal, task.kind === "video" ? 30 * 60_000 : 10 * 60_000, async (signal) => {
                const recoveryNode = node || { id: task.nodeId, type: task.target.type, title: task.target.title, position: task.target.position, width: task.target.size.width, height: task.target.size.height, metadata: {} };
                const prompt = recoveryNode.metadata?.generationPrompt || recoveryNode.metadata?.prompt || "";
                const retryConfig = { ...buildRetryGenerationConfig(effectiveConfig, recoveryNode, recoveryNode, task.kind), channelMode: "remote" as const };
                if (task.kind === "audio") {
                    if (!await readAudioGenerationTaskResult(task.id, { signal })) return null;
                    const audio = await readCanvasGeneratedMedia(cloudProjectId, task.id, 0, "audio", signal);
                    return async (deliverySignal) => {
                        deliverySignal.throwIfAborted();
                        const record = await recordDurableOutput({ id: `light:${task.id}:0`, status: "success", kind: "audio", origin: "ai", source: "canvas-cloud-recovery", resultIdentity: `canvas-audio-task:${task.id}:0`, canvasNodeId: node && nodesRef.current.some(current => current.id === node.id) ? canvasNodeHistoryKey(projectId, node.id) : undefined, title: recoveryNode.title, prompt, model: retryConfig.model, storageKey: audio.storageKey, fallbackUrl: audio.url, bytes: audio.bytes, mimeType: audio.mimeType, durationMs: audio.durationMs });
                        requireCanvasHistoryRecord(record);
                        if (record && !deliverySignal.aborted) {
                            for (const link of links) link?.complete(record.id);
                            nodesRef.current = documentEditor.read().nodes;
                        }
                    };
                }
                if (task.kind === "video") {
                    const result = await pollVideoGenerationTask(retryConfig, { id: task.id, provider: "platform", model: retryConfig.model }, { signal, platformReadTimeoutMs: 30_000 });
                    if (result.status === "pending") return null;
                    if (result.status === "failed") throw Object.assign(new Error(result.error), { code: "HISTORY_CONTENT_UNAVAILABLE" });
                    return async (deliverySignal) => {
                        const video = await readCanvasGeneratedMedia(cloudProjectId, task.id, 0, "video", deliverySignal, mediaScope);
                        deliverySignal.throwIfAborted();
                        const record = await recordDurableOutput({ id: `light:${task.id}:0`, status: "success", kind: "video", origin: "ai", source: "canvas-cloud-recovery", resultIdentity: `canvas-video-task:platform:${task.id}`, canvasNodeId: node && nodesRef.current.some(current => current.id === node.id) ? canvasNodeHistoryKey(projectId, node.id) : undefined, title: recoveryNode.title, prompt, model: retryConfig.model, storageKey: video.storageKey, fallbackUrl: video.url, width: video.width, height: video.height, bytes: video.bytes, mimeType: video.mimeType, durationMs: video.durationMs });
                        requireCanvasHistoryRecord(record);
                        if (record && !deliverySignal.aborted) {
                            for (const link of links) link?.complete(record.id);
                            nodesRef.current = documentEditor.read().nodes;
                        }
                    };
                }
                const result = await readImageGenerationTaskResult(task.id, Math.max(1, task.resultCount || recoveryNode.metadata?.count || 1), signal);
                if (!result) return null;
                return async (deliverySignal) => {
                    for (const [index, image] of result.images.entries()) {
                        const ordinal = image.resultOrdinal ?? index;
                        const uploaded = await readCanvasGeneratedMedia(cloudProjectId, task.id, ordinal, "image", deliverySignal, mediaScope);
                        deliverySignal.throwIfAborted();
                        const record = await recordDurableOutput({ id: `light:${task.id}:${ordinal}`, status: "success", kind: "image", origin: "ai", source: "canvas-cloud-recovery", resultIdentity: `canvas-image-task:${task.id}:${ordinal}`, canvasNodeId: node && nodesRef.current.some(current => current.id === node.id) ? canvasNodeHistoryKey(projectId, node.id) : undefined, title: recoveryNode.title, prompt, model: retryConfig.model, storageKey: uploaded.storageKey, fallbackUrl: uploaded.url || image.dataUrl, width: uploaded.width, height: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType });
                        requireCanvasHistoryRecord(record);
                        if (record && !deliverySignal.aborted) {
                            for (const link of links) link?.complete(record.id);
                            nodesRef.current = documentEditor.read().nodes;
                        }
                    }
                };
            }, task.status === "completed", cloudProjectId ? canvasEditorSession(cloudProjectId, accountId).getSnapshot().permissionRecoveryToken : undefined);
        } catch (error) {
            if (!isGenerationCanceled(error)) console.warn("Canvas cloud task history recovery failed", error);
        } finally {
            for (const link of links) link?.dispose();
        }
    }, [mediaScope, accountId, cloudProjectId, effectiveConfig, pageScope.signal, projectId, permissionRecoveryToken, documentEditor]);

    useEffect(() => {
        if (!cloudProjectId || loadedProjectId !== projectId || continuityState?.status !== "ready" || !editorAccess.canEdit()) return;
        const recoveryKey = `${cloudProjectId}\n${continuityState.projectRevision}\n${continuityState.tasks.map((task) => `${task.id}:${task.status}:${task.delivery || ""}:${task.stoppedAt || ""}:${task.needsReview ? task.errorCode || "review" : ""}`).join("|")}`;
        for (const task of continuityState.tasks) {
            const current = nodesRef.current.find((node) => node.id === task.nodeId);
            const plan = planCanvasCloudTaskRecovery(task, current, currentProject?.cloud?.revision, locallyDeletedNodeIdsRef.current.has(task.nodeId));
            if (plan.action === "query-history" && (task.status !== "completed" || continuityState.historyRepairPending)) void recoverCloudTaskHistory(task, current);
        }
        if (appliedContinuityTasksRef.current === recoveryKey) return;
        appliedContinuityTasksRef.current = recoveryKey;
        const latestTasks = newestCanvasTaskByNode(continuityState.tasks);
        for (const task of latestTasks) {
            const current = nodesRef.current.find((node) => node.id === task.nodeId);
            const plan = planCanvasCloudTaskRecovery(
                task,
                current,
                currentProject?.cloud?.revision,
                locallyDeletedNodeIdsRef.current.has(task.nodeId),
                generationRequestsRef.current.has(task.nodeId),
            );
            if (plan.action === "ignore") continue;
            if (plan.action === "query-history") continue;
            if (plan.action === "settle-failed") {
                observeTaskUpdate({ nodeId: task.nodeId, kind: task.kind, runId: task.id, taskId: task.id }, "failed", (node) => settleCanvasCloudTaskFailure(node, task), undefined, {
                    startedAt: Date.parse(task.createdAt),
                    ...(task.stoppedAt ? { stoppedAt: Date.parse(task.stoppedAt) } : {}),
                });
                continue;
            }
            const reviewRequired = plan.action === "pause-review";
            const saveFailed = task.kind === "video" && task.delivery === "review";
            const seedNode = plan.action === "seed-and-resume" ? plan.node : undefined;
            const runId = task.id;
            const accepted = observeTaskUpdate({ nodeId: task.nodeId, kind: task.kind, runId, taskId: task.id }, "started", (node) => ({
                ...node,
                metadata: {
                    ...node.metadata,
                    generationRunId: runId,
                    ...(task.kind === "image" && node.type === "panorama:viewer" ? { imageTaskId: task.id } : task.kind === "image"
                        ? { ...attachCanvasImageTaskIdentity({ ...node.metadata, count: Math.max(1, task.resultCount) }, task.id), count: Math.max(1, task.resultCount) }
                        : task.kind === "audio" ? { audioTaskId: task.id } : { videoTaskId: task.id, videoTaskProvider: "platform" as const }),
                    status: reviewRequired ? NODE_STATUS_ERROR : NODE_STATUS_LOADING,
                    errorDetails: saveFailed ? "视频保存失败，自动恢复已停止。" : reviewRequired ? task.error || "任务暂时需要人工核查，请查询原任务。" : undefined,
                    taskReviewRequired: (!saveFailed && reviewRequired) || undefined,
                },
            }), seedNode, {
                ...(saveFailed ? { failureStage: "saving" as const } : {}),
                startedAt: Date.parse(task.createdAt),
                ...(task.stoppedAt ? { stoppedAt: Date.parse(task.stoppedAt) } : {}),
            });
            // Review is stopped work. Page entry must not restart preview downloads.
            if (!accepted || reviewRequired) continue;
            queueMicrotask(() => {
                const node = nodesRef.current.find((item) => item.id === task.nodeId);
                if (node?.metadata?.videoTaskId === task.id) void pollVideoNodeTask(node, true);
                else if (node?.metadata?.imageTaskId === task.id || node?.metadata?.audioTaskId === task.id) void handleRetryNode(node);
            });
        }
    }, [cloudProjectId, continuityState, currentProject?.cloud?.revision, editorAccess.canEdit, handleRetryNode, loadedProjectId, observeTaskUpdate, pollVideoNodeTask, projectId, recoverCloudTaskHistory]);

    useEffect(() => {
        if (loadedProjectId !== projectId || !editorAccess.canEdit() || (cloudProjectId && continuityState?.status !== "ready")) return;
        nodesRef.current.filter(hasResumableImageTask).forEach((node) => void handleRetryNode(node));
        // Resume once after restore. An explicit stop changes the node to idle and does not rerun this effect.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cloudProjectId, continuityState?.status, editorAccess.editable, loadedProjectId, projectId]);

    const deleteBatchImage = useCallback((nodeId: string, imageId: string) => {
        const node = documentEditor.read().nodes.find((item) => item.id === nodeId);
        if (!node || !editorAccess.canEditLocally()) return;
        if ((node?.metadata?.images?.length || 0) <= 2) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== nodeId)));
        const updated = deleteCanvasImageTaskSlot(node, imageId);
        if (updated === node || !updated.metadata) return;
        // Removing a result is a user edit, not a callback from a running task.
        // The existing slot helper retains the identity used to reject late results.
        documentEditor.command(() => setNodes((current) => current.map((item) => item.id === nodeId ? deleteCanvasImageTaskSlot(item, imageId) : item)), "user");
    }, [documentEditor, editorAccess.canEdit, setNodes]);

    const retryBatchImage = useCallback((node: CanvasNodeData, imageId: string) => void handleRetryNode(node, imageId, true), [handleRetryNode]);

    const insertAssistantImage = useCallback(
        async (image: CanvasAssistantImage) => {
            const storedImage = image.storageKey ? { url: image.dataUrl, storageKey: image.storageKey, bytes: 0, mimeType: "image/png" } : await uploadImage(image.dataUrl);
            const displayUrl = storedImage.url || image.dataUrl;
            const dimensions = storedImage.width && storedImage.height ? { width: storedImage.width, height: storedImage.height } : await readImageMeta(displayUrl);
            const config = fitNodeSize(dimensions.width, dimensions.height);
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const node: CanvasNodeData = {
                id,
                type: CanvasNodeType.Image,
                title: image.prompt.slice(0, 32) || "Generated Image",
                position: { x: center.x - config.width / 2, y: center.y - config.height / 2 },
                width: config.width,
                height: config.height,
                metadata: { ...imageMetadata({ ...storedImage, width: dimensions.width, height: dimensions.height }, displayUrl), prompt: image.prompt },
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
        },
        [screenToCanvas, size.height, size.width],
    );

    const insertAssistantText = useCallback(
        (text: string, title?: string) => {
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const node = {
                ...createCanvasNode(CanvasNodeType.Text, center, { content: text, status: NODE_STATUS_SUCCESS }),
                title: title || text.slice(0, 32) || "Assistant Text",
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
        },
        [screenToCanvas, size.height, size.width],
    );

    const handleAssetInsert = useCallback(
        async (payload: InsertAssetPayload) => {
            if (!claimCanvasInsert(assetInsertPendingRef)) return;
            try {
                try {
                    const resource = await resolveCanvasInsertResource(payload);
                    if (resource.kind === "text") {
                        if (!resource.content.trim()) throw new Error("文字内容为空，无法插入画布");
                        insertAssistantText(resource.content, resource.title);
                        setAssetPickerOpen(false);
                        return;
                    }
                    const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
                    const id = `${resource.kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                    if (resource.kind !== "audio" && (!resource.naturalWidth || !resource.naturalHeight)) throw new Error("资源尺寸无效，无法插入画布");
                    const nextSize = resource.kind === "audio"
                        ? NODE_DEFAULT_SIZE[CanvasNodeType.Audio]
                        : resource.kind === "video"
                          ? fitNodeSize(resource.naturalWidth!, resource.naturalHeight!, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT)
                          : fitNodeSize(resource.naturalWidth!, resource.naturalHeight!);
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
                            naturalWidth: resource.naturalWidth,
                            naturalHeight: resource.naturalHeight,
                            bytes: resource.bytes,
                            mimeType: resource.mimeType,
                            durationMs: resource.durationMs,
                        },
                    };
                    setNodes((prev) => [...prev, node]);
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
        [insertAssistantText, message, screenToCanvas, size.height, size.width],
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
        const task = continuityState?.tasks.find(item => item.id === card?.taskId && item.nodeId === nodeId);
        if (node && task) { await recoverCloudTaskHistory(task, node); return; }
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
    }, [continuityState, recoverCloudTaskHistory, message, projectId, documentEditor, pageScope.signal, editorAccess.canEdit]);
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
    const handleCanvasPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => { if (!referencePickerNodeId && !assistantPicking) handleCanvasMouseDown(event); }, [referencePickerNodeId, assistantPicking, handleCanvasMouseDown]);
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
        const state = documentEditor.read().sharedText;
        if (editing && state) nodeTitleTextBases.current.set(nodeId, state);
        else nodeTitleTextBases.current.delete(nodeId);
        setEditingTitleNodeId((current) => editing ? nodeId : current === nodeId ? null : current);
    }, [documentEditor]);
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
        enabled: !referencePickerNodeId && !assistantPicking,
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
    }), [cancelPendingConnectionCreate, deselectCanvas, dialogNodeId, finishCanvasSelection, finishConnectionDrag, finishNodeDrag, nodeById, openConnectionMenuAt, openNodeMenuAt, referencePickerNodeId, assistantPicking, selectConnection, selectNodeByEvent, startCanvasSelection, startConnectionDrag, startNodeDrag, updateCanvasSelection, updateConnectionDrag, updateNodeDrag, visibleConnections]);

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
            <CanvasEditorVersionNotice userId={accountId} projectId={projectId} />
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
            <section data-hanako-sunny-host data-assistant-picking={assistantPicking || undefined} data-canvas-compact={canvasLayout.compact || undefined} className="hanako-canvas-host relative min-w-0 flex-1 overflow-hidden">
                <CanvasReadingStyles />
                <CanvasTopBar projectId={projectId} title={currentProject?.title || t("canvas.projectPage.untitledCanvas")} titleDraft={titleDraft} isTitleEditing={titleEditing} onTitleDraftChange={(value) => { projectTitleInputStamp.current = nextCanvasEditStamp(); setTitleDraft(value); }} onStartTitleEditing={startTitleEditing} onFinishTitleEditing={finishTitleEditing} onCancelTitleEditing={() => setTitleEditing(false)} canUndo={historyState.canUndo} canRedo={historyState.canRedo} onHome={() => navigate("/")} onProjects={() => navigate("/canvas")} onCreateProject={createAndOpenProject} onDeleteProject={deleteCurrentProject} onExportProject={exportCurrentProject} onShowSnapshots={cloudProjectId ? () => setSnapshotsOpen(true) : undefined} onShowChangeRecords={cloudProjectId ? () => setChangeRecordsOpen(true) : undefined} onImportImage={() => handleUploadRequest()} onUndo={undoCanvas} onRedo={redoCanvas} cloudState={cloudState} cloudBlockedReason={cloudBlockedReason} onRetrySave={saveCurrentCanvas} mobileOpen={mobileSidePanelOpen} onMobileOpenChange={setMobileSidePanelOpen} />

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
                    onCanvasDeselect={referencePickerNodeId || assistantPicking ? undefined : deselectCanvas}
                    onCanvasDoubleClick={(event) => {
                        if (referencePickerNodeId || assistantPicking) return;
                        setContextMenu(null);
                        setNodeCreatePosition(screenToCanvas(event.clientX, event.clientY));
                    }}
                    onContextMenu={preventCanvasContextMenu}
                    onDrop={handleDrop}
                    touchGestures={touchGestures}
                    backgroundOverlay={<HanakoLeavesOverlay enabled={colorTheme === "warm-paper" && warmPaper.sunny && warmPaper.leavesLayer === "below"} layer="below" />}
                    foregroundOverlay={<>
                        <HanakoLeavesOverlay enabled={colorTheme === "warm-paper" && warmPaper.sunny && warmPaper.leavesLayer === "above"} layer="above" />
                        {!outline && !focusTransition.origin ? <CanvasConnectionHandles nodes={visibleNodes} viewport={viewport} containerRef={containerRef} connectingHandle={connectingParams} interactionActive={isNodeDragging || isNodeResizing || Boolean(selectionBox)} referenceSelectionActive={Boolean(referencePickerNodeId) || assistantPicking} selectedNodeIds={selectedNodeIds} onConnectStart={handleConnectStart} /> : null}
                    </>}
                >
                    {fileImports.feedback.flatMap(batch => batch.placeholders.map(item => <div key={`${batch.id}:${item.index}`} data-canvas-import-placeholder role="status" className="absolute z-[70] flex items-center justify-center rounded-xl text-xs pointer-events-none" style={{ left: item.x, top: item.y, width: item.width, height: item.height, background: theme.canvas.background, color: theme.node.text }}>
                        <span>{batch.failures.some(failure => failure.index === item.index) ? "导入失败" : "0%"}</span>
                    </div>))}
                    <svg className="absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible" style={{ pointerEvents: "none", transform: "translateZ(0)", zIndex: 0 }}>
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
                            data={versionAdoption.project(node)}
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
                            referenceSelectionState={assistantPicking ? (isCanvasReferenceNode(node, nodes) ? "available" : "disabled") : !referencePickerNodeId ? undefined : node.id === referencePickerNodeId ? "target" : referenceConnectedNodeIds.has(node.id) || !isCanvasReferenceNode(node, nodes) ? "disabled" : "available"}
                            showPanel={(!touchMode || Boolean(getNodeDefinition(node.type)?.Panel)) && !isNodeResizing && dialogNodeId === node.id && !selectionBox && !getNodeDefinition(node.type)?.hidePanel}
                            groupChildCount={groupChildCountById.get(node.id) || 0}
                            isGroupDropTarget={dropTargetGroupId === node.id}
                            batchExpanded={expandedBatchNodeIds.has(node.id)}
                            isQueryRecovering={recoveringImageNodeIds.has(node.id)}
                            isGenerationObserving={runningNodeIds.has(node.id)}
                            generationTask={continuityTasksById.get(canvasNodeStatusTaskId(node) || "")}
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
                            onRetry={handleNodeRetry}
                            onEditScenePlan={openScenePlanEditor}
                            onViewImage={handleNodeViewImage}
                            onSelectReference={assistantPicking ? selectAssistantReference : referencePickerNodeId ? selectNodeReference : undefined}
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


                {assistantPicking && <div data-assistant-canvas-picker className="absolute top-16 flex items-center gap-4 rounded-xl border px-4 py-2" style={{ zIndex: APP_LAYERS.editor }}>
                    <div><strong className="text-sm">从画布添加</strong><p className="text-xs opacity-70">点击素材添加，再次点击移除</p></div>
                    <button type="button" className="rounded-lg border px-3 py-1 text-sm" onClick={() => setAssistantPicking(false)}>退出</button>
                </div>}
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
                    onEditVideo={(node) => void openVideoEditor(node)}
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
                {videoEditorTarget && videoEditorNode ? (
                    <Suspense fallback={<CanvasVideoEditorOpeningFallback title={videoEditorNode.title} />}>
                        <CanvasVideoEditorDialog
                            key={videoEditorTarget.requestId}
                            open
                            projectId={videoEditorTarget.cloudProjectId}
                            nodeId={videoEditorTarget.nodeId}
                            mediaId={videoEditorTarget.mediaId}
                            initialPreviewUrl={videoEditorTarget.previewUrl}
                            initialDraft={videoEditorTarget.draft}
                            preparationError={videoEditorTarget.preparationError}
                            title={videoEditorNode.title}
                            canRestoreOriginal={Boolean(videoEditorNode.metadata?.sourceVideoStorageKey)}
                            onClose={() => setVideoEditorTarget(null)}
                            onApply={applyVideoEditor}
                            onCaptureFrame={captureVideoFrame}
                            onRestoreOriginal={restoreVideoEditorOriginal}
                        />
                    </Suspense>
                ) : null}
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

                {snapshotsOpen && cloudProjectId ? <CanvasSnapshotPanel key={cloudProjectId} open projectId={cloudProjectId} currentNodeIds={nodes.map(node => node.id)} canRestore={editorAccess.editable} onClose={() => setSnapshotsOpen(false)} onRestoreSelection={restoreSnapshotSelection} onCreateProjectCopy={copySnapshotProject} /> : null}
                {changeRecordsOpen && cloudProjectId ? <CanvasChangeRecordsPanel key={cloudProjectId} open projectId={cloudProjectId} currentNodeIds={nodes.map(node => node.id)} onClose={() => setChangeRecordsOpen(false)} /> : null}
                {accountId !== "local" ? <CanvasAssistant key={JSON.stringify([accountId, projectId])} ref={canvasAssistantRef} accountId={accountId} projectId={projectId} cloudProjectId={cloudProjectId} readNodes={readAssistantNodes} beforeSend={prepareAssistantCanvas} canvas={assistantCanvas} picking={assistantPicking} onPickingChange={changeAssistantPicking} onFocusNode={focusNode} /> : null}
                <AssetPickerModal open={assetPickerOpen} onInsert={handleAssetInsert} onClose={() => setAssetPickerOpen(false)} />
            </section>
            </CanvasLayoutContext.Provider>
            </CanvasPromptLibraryProvider>
        </main>
        </ConfigProvider>
    );
}
