import { CanvasGifImage } from './canvas-gif-image';
import { CanvasUploadStatus } from "./canvas-upload-status";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { CanvasEditorLayerContext } from "./canvas-editor-layer";
import type { ReactNode } from "react";
import { GripVertical, Group, Image as ImageIcon, Music2, Puzzle, RefreshCw, Video } from "lucide-react";
import { useCanvasTouchMode } from "./use-canvas-touch-mode";

import { canvasThemes, type CanvasColorTheme } from "@/lib/canvas-theme";
import { getNodeSpec } from "@/constant/canvas";
import { anchorCanvasNodeResize, fitCanvasNodeSizeToAspectRatio, getCanvasNodeResizeMinimum, resizeCanvasNodeSize } from "@/lib/canvas/canvas-node-size";
import type { CanvasSnapResizeIntent } from "@/lib/canvas/canvas-node-snap";
import { getVideoNodeAspectRatio, resizeVideoNodeSize } from "@/lib/canvas/canvas-media-dimensions";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { getCanvasTextNodeContent } from "@/lib/canvas/canvas-text-node-content";
import { getPluginLoadState, retryPluginsLoading, subscribePluginLoadState } from "@/lib/canvas/plugin-loader";
import { buildNodeContext } from "@/lib/canvas/plugin-node-context";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { isCanvasDoubleTap, type CanvasTap } from "@/lib/canvas/canvas-touch-gesture";
import { classifyCanvasNodePointerTarget } from "@/lib/canvas/canvas-node-pointer-intent";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { CanvasHoverVideo, CanvasAudioPlayer } from "./canvas-hover-video";
import { CanvasBackgroundDownloadRecovery } from "./canvas-background-download-recovery";
import { CanvasVideoPoster } from "./canvas-video-poster";
import { CanvasGenerationStatus } from "./canvas-generation-status";
import { isRemoteHttpMediaUrl, retryBackgroundMediaDownload, useBackgroundMediaDownloadState } from "@/services/background-media-download";
import { canvasNodeLoadingLabel, canvasGenerationCardOwnsNodeTask, canvasVideoReviewOwnsSelection, canvasVideoReviewPresentation, canvasUnrecordedImageResults, selectedCanvasGenerationCardView, type CanvasGenerationTaskFacts } from "@/lib/canvas/canvas-generation-cards";
import {
    beginCanvasNodeResizeSession,
    captureCanvasNodeEdit,
    clearCanvasNodeEdit,
    readCanvasNodeEdit,
    readCanvasNodeSelection,
    rebaseCanvasNodeTextSelection,
    shouldCommitCanvasNodeTitle,
    type CanvasNodeEditSelection,
    type CanvasNodeEditSession,
    type CanvasNodeResizeSession,
    type CanvasNodeResizeEndReason,
} from "./canvas-node-edit-session";
import { CanvasNodeType, type CanvasGenerationCard, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeText, type Position } from "@/types/canvas";
import type { CanvasNodeContext, CanvasPluginHost } from "@/types/canvas-plugin";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { useTranslation } from "react-i18next";
import { resolveCanvasGroupStyle } from "@/lib/canvas/canvas-group-style";

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
const selectionBlue = "#2f80ff";
const EMPTY_MENTION_REFERENCES: CanvasResourceReference[] = [];

export type CanvasNodePreviewStatus = "idle" | "loading" | "ready" | "error";

export type CanvasNodeProps = {
    data: CanvasNodeData;
    mediaScope?: string;
    scale: number;
    editSession: CanvasNodeEditSession;
    resizeSession: CanvasNodeResizeSession;
    contentEnabled: boolean;
    overview: boolean;
    previewUrl?: string;
    previewTier?: 320 | 1600;
    mediaSuspended?: boolean;
    onMediaReady?: (ready: boolean) => void;
    onDisplayState?: (state: "loading" | "ready" | "error") => void;
    previewStatus?: CanvasNodePreviewStatus;
    historySwitching?: boolean;
    onRetryPreview?: () => void;
    isSelected: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    isConnectionTarget: boolean;
    isDuplicateConnectionTarget?: boolean;
    referenceSelectionState?: "target" | "disabled" | "available";
    showPanel: boolean;
    isQueryRecovering?: boolean;
    isGenerationObserving?: boolean;
    generationTask?: CanvasGenerationTaskFacts;
    /** A current task source can mount its loader before the result is ready. */
    generationPreviewAvailable?: boolean;
    /** Decoded pixels or playable audio owned by the selected task, not a save receipt. */
    generationPreviewReady?: boolean;
    panoramaDisplayFailed?: boolean;
    panoramaPreviewCard?: CanvasGenerationCard;
    mentionReferences?: CanvasResourceReference[];
    pluginHost?: CanvasPluginHost;
    registryVersion?: number;
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    renderHistory?: (node: CanvasNodeData) => ReactNode;
    groupChildCount?: number;
    isGroupDropTarget?: boolean;
    batchExpanded?: boolean;
    onMouseDown: (event: React.MouseEvent, nodeId: string) => void;
    onInteractiveSelect?: (nodeId: string) => void;
    onSelectCapture?: (event: React.MouseEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onResizeStart: (nodeId: string) => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position, intent?: CanvasSnapResizeIntent) => void;
    onResizeEnd: (nodeId: string, reason?: CanvasNodeResizeEndReason) => void;
    onContentChange: (nodeId: string, content: string) => void;
    onTitleChange: (nodeId: string, title: string) => void;
    onEditingFinished?: (nodeId: string) => void;
    onTitleEditingChange?: (nodeId: string, editing: boolean) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (nodeId: string, itemId: string) => void;
    onRetryBatchImage?: (node: CanvasNodeData, imageId: string) => void;
    onDeleteBatchImage?: (nodeId: string, imageId: string) => void;
    onDeleteGenerationCard?: (nodeId: string, cardId: string) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onViewImage?: (node: CanvasNodeData, imageId?: string) => void;
    onEditScenePlan?: (node: CanvasNodeData) => void;
    onSelectReference?: (nodeId: string) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
};

type NodeContentRendererProps = {
    node: CanvasNodeData;
    generationTask?: CanvasGenerationTaskFacts;
    mediaScope?: string;
    colorTheme: CanvasColorTheme;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    isEditingContent: boolean;
    editDraft: string | null;
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    isBatchRoot: boolean;
    batchCount: number;
    batchExpanded: boolean;
    pluginContext?: CanvasNodeContext | null;
    onContentChange: (nodeId: string, content: string) => void;
    onStopEditing: () => void;
    onEditSelectionChange: (control: HTMLTextAreaElement) => void;
    onEditCompositionChange: (control: HTMLTextAreaElement, composing: boolean) => void;
    mentionReferences: CanvasResourceReference[];
    onRetry?: (node: CanvasNodeData) => void;
    onToggleBatch?: () => void;
    onSetBatchPrimary?: (itemId: string) => void;
    groupChildCount: number;
    onVideoMetadataLoaded?: (width: number, height: number) => void;
    previewUrl?: string;
    previewTier?: 320 | 1600;
    mediaSuspended?: boolean;
    mediaSelected?: boolean;
    mediaHovered?: boolean;
    onMediaReady?: (ready: boolean) => void;
    onDisplayState?: (state: "loading" | "ready" | "error") => void;
    previewStatus: CanvasNodePreviewStatus;
    onRetryPreview?: () => void;
    onViewMedia?: (node: CanvasNodeData) => void;
};

export const CanvasNode = React.memo(function CanvasNode({
    data,
    mediaScope,
    scale,
    previewTier,
    mediaSuspended,
    editSession,
    resizeSession,
    contentEnabled,
    overview,
    previewUrl,
    previewStatus = "idle",
    historySwitching = false,
    onRetryPreview,
    isSelected,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    isDuplicateConnectionTarget = false,
    referenceSelectionState,
    showPanel,
    isQueryRecovering = false,
    isGenerationObserving = false,
    generationTask,
    generationPreviewAvailable = false,
    generationPreviewReady = false,
    panoramaDisplayFailed = false,
    panoramaPreviewCard,
    onDisplayState,
    onMediaReady,
    mentionReferences = EMPTY_MENTION_REFERENCES,
    pluginHost,
    renderPanel,
    renderHistory,
    groupChildCount = 0,
    isGroupDropTarget = false,
    batchExpanded = false,
    onMouseDown,
    onInteractiveSelect,
    onSelectCapture,
    onHoverStart,
    onHoverEnd,
    onResizeStart,
    onResize,
    onResizeEnd,
    onContentChange,
    onTitleChange,
    onEditingFinished,
    onTitleEditingChange,
    onToggleBatch,
    onSetBatchPrimary,
    onRetryBatchImage,
    onDeleteBatchImage,
    onDeleteGenerationCard,
    onRetry,
    onViewImage,
    onEditScenePlan,
    onSelectReference,
    onContextMenu,
}: CanvasNodeProps) {
    const editorHost = React.useContext(CanvasEditorLayerContext);
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const { t } = useTranslation();
    const [hovered, setHovered] = useState(false);
    const definition = getNodeDefinition(data.type);
    const pluginContext = useMemo<CanvasNodeContext | null>(() => (contentEnabled && definition?.Content && pluginHost ? buildNodeContext(pluginHost, data, theme, scale, isSelected) : null), [contentEnabled, data, definition?.Content, isSelected, pluginHost, scale, theme]);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const [titleDraft, setTitleDraft] = useState(data.title || "");
    const [contentDraft, setContentDraft] = useState<string | null>(null);
    const hasImageContent = data.type === CanvasNodeType.Image && hasCanvasNodeMediaSource(data);
    const hasVideoContent = data.type === CanvasNodeType.Video && hasCanvasNodeMediaSource(data);
    const hasAudioContent = data.type === CanvasNodeType.Audio && hasCanvasNodeMediaSource(data);
    const hasTextContent = data.type === CanvasNodeType.Text && Boolean(getCanvasTextNodeContent(data).trim());
    const hasPluginContent = Boolean(definition?.Content);
    const selectedGenerationView = selectedCanvasGenerationCardView(data);
    const selectedGenerationCard = selectedGenerationView?.card || panoramaPreviewCard;
    const selectedFailedImage = selectedGenerationView?.displayFailedImage;
    const saveFailed = selectedGenerationCard?.failureStage === "saving";
    const ownsReview = canvasVideoReviewOwnsSelection(data);
    const showReviewContent = Boolean(!saveFailed && ownsReview && data.metadata?.taskReviewRequired && !hasCanvasNodeMediaSource(data));
    const showGenerationOverlay = Boolean(selectedGenerationCard && !showReviewContent && !generationPreviewReady && !(panoramaDisplayFailed && (selectedGenerationCard.status === "loading" || selectedGenerationCard.status === "success")));
    const generationWarning = data.metadata?.status !== "loading" && (!data.metadata?.taskReviewRequired || ownsReview || generationPreviewReady) ? data.metadata?.errorDetails || data.metadata?.cloudRestoreWarning : undefined;
    const isGroup = data.type === CanvasNodeType.Group;
    const groupStyle = isGroup ? resolveCanvasGroupStyle(data.metadata?.groupColor, colorTheme, theme) : null;
    const batchCount = data.type === CanvasNodeType.Image ? data.metadata?.images?.length || 0 : data.type === CanvasNodeType.Text ? data.metadata?.texts?.length || 0 : 0;
    const isBatchRoot = batchCount > 1;
    // Nodes with the interaction/move toggle ignore content pointer events in move mode and allow interaction in interactive mode.
    // forceInteractive states such as editing stay interactive, as do empty nodes so their upload and generation actions remain usable.
    const supportsInteractionToggle = Boolean(definition?.interactionToggle);
    const forceInteractive = supportsInteractionToggle ? Boolean(definition?.forceInteractive?.(data)) : false;
    const contentInteractive = !supportsInteractionToggle || forceInteractive || !data.metadata?.content ? true : Boolean(data.metadata?.interactive);
    // Transparent nodes such as SVGs blend into the canvas while retaining outlines for selected or related states.
    const transparentBg = Boolean(definition?.transparentBackground);
    const isActive = isSelected || (!isDuplicateConnectionTarget && (isConnectionTarget || isFocusRelated));
    const selectionStroke = theme.node.selectionStroke;
    const hasVisualMediaContent = hasImageContent || hasVideoContent;
    const mediaBorderColor = isActive ? selectionStroke : isRelated ? theme.node.muted : "transparent";
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const titleInputRef = useRef<HTMLInputElement>(null);
    const titleControlRef = useRef<HTMLDivElement>(null);
    const titleTapRef = useRef<CanvasTap | null>(null);
    const videoMediaSizeRef = useRef<{ width: number; height: number } | null>(null);
    const showMediaResolution = useCanvasPreferencesStore(state => state.showMediaResolution);
    const mediaIdentity = data.metadata?.storageKey || data.metadata?.content || "";
    const [readMediaSize, setReadMediaSize] = useState<{ identity: string; width: number; height: number } | null>(null);
    const resolutionWidth = data.metadata?.naturalWidth || (readMediaSize?.identity === mediaIdentity ? readMediaSize.width : 0);
    const resolutionHeight = data.metadata?.naturalHeight || (readMediaSize?.identity === mediaIdentity ? readMediaSize.height : 0);
    const resolution = showMediaResolution && (data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Video) && Number.isFinite(resolutionWidth) && Number.isFinite(resolutionHeight) && resolutionWidth > 0 && resolutionHeight > 0 ? `${Math.round(resolutionWidth)}×${Math.round(resolutionHeight)}` : "";
    const titleDraftRef = useRef(titleDraft);
    const contentDraftRef = useRef(contentDraft);
    const titleComposingRef = useRef(false);
    const contentComposingRef = useRef(false);
    const titleSelectionRef = useRef<CanvasNodeEditSelection | null>(null);
    const contentSelectionRef = useRef<CanvasNodeEditSelection | null>(null);
    const restoreTitleSelectionRef = useRef<CanvasNodeEditSelection | null>(null);
    const restoreContentSelectionRef = useRef<CanvasNodeEditSelection | null>(null);
    const editingTitleRef = useRef(isEditingTitle);
    const editingContentRef = useRef(isEditingContent);
    const resizeRef = useRef({
        isResizing: false,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
        videoAspectRatio: null as number | null,
        minimum: { width: 1, height: 1 },
    });

    titleDraftRef.current = titleDraft;
    contentDraftRef.current = contentDraft;
    editingTitleRef.current = isEditingTitle;
    editingContentRef.current = isEditingContent;

    useEffect(() => {
        if (!editingTitleRef.current) setTitleDraft(data.title || "");
    }, [data.title]);

    const captureTitleEdit = useCallback(
        (control = titleInputRef.current, composing = titleComposingRef.current) => {
            // Enter/blur can finish editing before a queued selection event arrives.
            // That event must not resurrect the already committed title draft.
            if (!editingTitleRef.current) return;
            const selection = control ? readCanvasNodeSelection(control) : titleSelectionRef.current;
            titleSelectionRef.current = selection;
            captureCanvasNodeEdit(editSession, { nodeId: data.id, field: "title", draft: control?.value ?? titleDraftRef.current, selection, composing });
        },
        [data.id, editSession],
    );

    const sharedContent = data.type === CanvasNodeType.Text ? getCanvasTextNodeContent(data) : undefined;
    const captureContentEdit = useCallback(
        (control = textareaRef.current, composing = contentComposingRef.current) => {
            const selection = control ? readCanvasNodeSelection(control) : contentSelectionRef.current;
            contentSelectionRef.current = selection;
            captureCanvasNodeEdit(editSession, { nodeId: data.id, field: "content", draft: control?.value ?? contentDraftRef.current ?? sharedContent ?? "", selection, composing });
        },
        [data.id, editSession, sharedContent],
    );

    useEffect(() => {
        return () => {
            if (editingTitleRef.current) captureTitleEdit();
            else if (editingContentRef.current) captureContentEdit();
        };
    }, [captureContentEdit, captureTitleEdit]);

    const beginTitleEditing = useCallback(() => {
        if (!contentEnabled) return;
        const saved = readCanvasNodeEdit(editSession, data.id, "title");
        const draft = saved?.draft ?? data.title ?? "";
        titleDraftRef.current = draft;
        titleSelectionRef.current = saved?.selection ?? null;
        restoreTitleSelectionRef.current = saved?.selection ?? null;
        titleComposingRef.current = false;
        editingTitleRef.current = true;
        setTitleDraft(draft);
        setIsEditingTitle(true);
    }, [contentEnabled, data.id, data.title, editSession]);

    const beginContentEditing = useCallback(() => {
        if (!contentEnabled || data.type !== CanvasNodeType.Text) return;
        const saved = readCanvasNodeEdit(editSession, data.id, "content");
        const draft = saved?.draft ?? getCanvasTextNodeContent(data);
        contentDraftRef.current = draft;
        contentSelectionRef.current = saved?.selection ?? null;
        restoreContentSelectionRef.current = saved?.selection ?? null;
        contentComposingRef.current = false;
        editingContentRef.current = true;
        setContentDraft(draft);
        setIsEditingContent(true);
    }, [contentEnabled, data, editSession]);

    useEffect(() => {
        if (!isEditingTitle) return;
        const control = titleInputRef.current;
        if (!control) return;
        control.focus();
        const selection = restoreTitleSelectionRef.current;
        if (selection) control.setSelectionRange(selection.start, selection.end, selection.direction);
        else control.select();
        restoreTitleSelectionRef.current = null;
    }, [isEditingTitle]);

    useEffect(() => {
        onTitleEditingChange?.(data.id, isEditingTitle);
        return () => {
            if (isEditingTitle) onTitleEditingChange?.(data.id, false);
        };
    }, [data.id, isEditingTitle, onTitleEditingChange]);

    const finishTitleEditing = useCallback(() => {
        if (!editingTitleRef.current) return;
        const title = titleDraftRef.current.trim() || data.title || t("canvas.node.untitled");
        clearCanvasNodeEdit(editSession, data.id, "title");
        editingTitleRef.current = false;
        setTitleDraft(title);
        setIsEditingTitle(false);
        if (title !== data.title) onTitleChange(data.id, title);
        onEditingFinished?.(data.id);
    }, [data.id, data.title, editSession, onEditingFinished, onTitleChange, t]);

    const cancelTitleEditing = useCallback(() => {
        if (!editingTitleRef.current) return;
        clearCanvasNodeEdit(editSession, data.id, "title");
        editingTitleRef.current = false;
        setTitleDraft(data.title || "");
        setIsEditingTitle(false);
        onEditingFinished?.(data.id);
    }, [data.id, data.title, editSession, onEditingFinished]);

    const stopContentEditing = useCallback(() => {
        if (!editingContentRef.current) return;
        clearCanvasNodeEdit(editSession, data.id, "content");
        editingContentRef.current = false;
        setIsEditingContent(false);
        setContentDraft(null);
        onEditingFinished?.(data.id);
    }, [data.id, editSession, onEditingFinished]);

    const scaleRef = useRef(scale);
    scaleRef.current = scale;

    useEffect(() => {
        if (contentEnabled) return;
        const wasEditing = editingTitleRef.current || editingContentRef.current;
        if (editingTitleRef.current) captureTitleEdit();
        if (editingContentRef.current) captureContentEdit();
        if (titleInputRef.current && document.activeElement === titleInputRef.current) titleInputRef.current.blur();
        if (textareaRef.current && document.activeElement === textareaRef.current) textareaRef.current.blur();
        editingTitleRef.current = false;
        editingContentRef.current = false;
        setIsEditingTitle(false);
        setIsEditingContent(false);
        setContentDraft(null);
        if (wasEditing) onEditingFinished?.(data.id);
    }, [captureContentEdit, captureTitleEdit, contentEnabled, data.id, onEditingFinished]);

    useEffect(() => {
        if (!isEditingTitle) return;
        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Node && titleInputRef.current?.contains(target)) return;
            finishTitleEditing();
        };
        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [finishTitleEditing, isEditingTitle]);

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        if (!textarea) return;
        // TextContent restores the reading viewport before this focus effect.
        // Focusing/restoring a caret must not replace it with the caret's viewport.
        const { scrollTop, scrollLeft } = textarea;
        textarea.focus({ preventScroll: true });
        const selection = restoreContentSelectionRef.current;
        if (selection) textarea.setSelectionRange(selection.start, selection.end, selection.direction);
        else textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        textarea.scrollTop = scrollTop;
        textarea.scrollLeft = scrollLeft;
        restoreContentSelectionRef.current = null;
    }, [isEditingContent]);

    const handleContentChange = useCallback(
        (nodeId: string, value: string) => {
            contentDraftRef.current = value;
            setContentDraft(value);
            onContentChange(nodeId, value);
            captureContentEdit(textareaRef.current);
        },
        [captureContentEdit, onContentChange],
    );

    useLayoutEffect(() => {
        if (!isEditingContent || contentComposingRef.current || sharedContent === undefined) return;
        const before = contentDraftRef.current;
        if (before === null || before === sharedContent) return;
        const control = textareaRef.current;
        const selection = control ? readCanvasNodeSelection(control) : null;
        contentDraftRef.current = sharedContent;
        setContentDraft(sharedContent);
        if (control) {
            control.value = sharedContent;
            if (selection) {
                const mapped = rebaseCanvasNodeTextSelection(before, sharedContent, selection);
                control.setSelectionRange(mapped.start, mapped.end, mapped.direction);
            }
            captureContentEdit(control);
        }
    }, [sharedContent, isEditingContent, captureContentEdit]);

    const handleContentSelectionChange = useCallback(
        (control: HTMLTextAreaElement) => {
            captureContentEdit(control);
        },
        [captureContentEdit],
    );

    const handleContentCompositionChange = useCallback(
        (control: HTMLTextAreaElement, composing: boolean) => {
            contentComposingRef.current = composing;
            captureContentEdit(control, composing);
        },
        [captureContentEdit],
    );

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;
            if (target instanceof Element && target.closest("[data-canvas-resource-mention-menu]")) return;

            stopContentEditing();
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent, stopContentEditing]);

    const beginResize = (event: React.MouseEvent | React.PointerEvent, corner: ResizeCorner, pointerId?: number) => {
        event.stopPropagation();
        event.preventDefault();
        if (resizeSession.current) return;
        onResizeStart(data.id);
        const metadataVideoSize = data.type === CanvasNodeType.Video && data.metadata?.naturalWidth && data.metadata.naturalHeight ? { width: data.metadata.naturalWidth, height: data.metadata.naturalHeight } : null;
        const videoMediaSize = videoMediaSizeRef.current || metadataVideoSize;
        const videoAspectRatio = data.type === CanvasNodeType.Video ? (videoMediaSize ? videoMediaSize.width / videoMediaSize.height : getVideoNodeAspectRatio({ width: data.width, height: data.height })) : null;
        const keepRatio = (data.type === CanvasNodeType.Image && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video || Boolean(definition?.keepAspectRatio?.(data));
        const ratio = data.type === CanvasNodeType.Video ? videoAspectRatio || 1 : (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1);
        const defaultSpec = definition?.defaultSize || getNodeSpec(data.type);
        const defaultSize = keepRatio ? fitCanvasNodeSizeToAspectRatio(defaultSpec, ratio) : defaultSpec;
        resizeRef.current = {
            isResizing: true,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio,
            ratio,
            videoAspectRatio,
            minimum: getCanvasNodeResizeMinimum({ width: data.width, height: data.height }, defaultSize),
        };
        beginCanvasNodeResizeSession(resizeSession, {
            nodeId: data.id,
            target: window,
            pointerId,
            onMove: (event) => {
            if (!resizeRef.current.isResizing) return;

            const liveScale = scaleRef.current;
            const safeScale = Number.isFinite(liveScale) && liveScale > 0 ? liveScale : 1;
            const dx = (event.clientX - resizeRef.current.startX) / safeScale;
            const dy = (event.clientY - resizeRef.current.startY) / safeScale;
            const fromLeft = resizeRef.current.corner.includes("left");
            const fromTop = resizeRef.current.corner.includes("top");
            const proposed = {
                width: resizeRef.current.startWidth + (fromLeft ? -dx : dx),
                height: resizeRef.current.startHeight + (fromTop ? -dy : dy),
            };
            const constrainedBy = Math.abs(dx) >= Math.abs(dy) ? "width" : "height";
            const { width, height } = resizeRef.current.videoAspectRatio
                ? resizeVideoNodeSize(proposed, resizeRef.current.videoAspectRatio, constrainedBy, resizeRef.current.minimum)
                : resizeCanvasNodeSize(proposed, {
                      minimum: resizeRef.current.minimum,
                      ...(resizeRef.current.keepRatio ? { aspectRatio: resizeRef.current.ratio, constrainedBy } : {}),
                  });
            const position = anchorCanvasNodeResize(
                { position: { x: resizeRef.current.startLeft, y: resizeRef.current.startTop }, size: { width: resizeRef.current.startWidth, height: resizeRef.current.startHeight } },
                { width, height },
                resizeRef.current.corner,
            );

            onResize(data.id, width, height, position, {
                origin: { x: resizeRef.current.startLeft, y: resizeRef.current.startTop, width: resizeRef.current.startWidth, height: resizeRef.current.startHeight },
                corner: resizeRef.current.corner,
                minimum: resizeRef.current.minimum,
                aspectRatio: resizeRef.current.videoAspectRatio || (resizeRef.current.keepRatio ? resizeRef.current.ratio : undefined),
                constrainedBy,
            });
        },
            onEnd: (reason) => {
                resizeRef.current.isResizing = false;
                if (reason === "cancel") {
                    onResize(data.id, resizeRef.current.startWidth, resizeRef.current.startHeight, {
                        x: resizeRef.current.startLeft,
                        y: resizeRef.current.startTop,
                    });
                }
                onResizeEnd(data.id, reason);
            },
        });
    };

    const handleResizeMouseDown = (event: React.MouseEvent, corner: ResizeCorner) => beginResize(event, corner);

    const handleResizePointerDownCapture = (event: React.PointerEvent) => {
        if (event.pointerType !== "touch") return;
        const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-resize-corner]") : null;
        const corner = target?.dataset.resizeCorner as ResizeCorner | undefined;
        if (!corner) return;
        beginResize(event, corner, event.pointerId);
    };

    const handleVideoMetadataLoaded = useCallback(
        (naturalWidth: number, naturalHeight: number) => {
            if (data.type !== CanvasNodeType.Video) return;
            if (naturalWidth > 0 && naturalHeight > 0) {
                videoMediaSizeRef.current = { width: naturalWidth, height: naturalHeight };
                setReadMediaSize(previous => previous?.identity === mediaIdentity && previous.width === naturalWidth && previous.height === naturalHeight ? previous : { identity: mediaIdentity, width: naturalWidth, height: naturalHeight });
            }
            // Playback reports media facts. Import, generation and explicit
            // history/ratio commands own geometry, including undo boundaries.
        },
        [data.type, mediaIdentity],
    );

    const handleToggleBatch = useCallback(() => onToggleBatch?.(data.id), [data.id, onToggleBatch]);
    const handleSetBatchPrimary = useCallback((itemId: string) => onSetBatchPrimary?.(data.id, itemId), [data.id, onSetBatchPrimary]);
    // Content does not read canvas position. Its retry action still needs the
    // latest committed node, even when a position-only render is skipped.
    const retryInputRef = useRef({ data, onRetry });
    useLayoutEffect(() => { retryInputRef.current = { data, onRetry }; }, [data, onRetry]);
    const handleContentRetry = useCallback(() => {
        const current = retryInputRef.current;
        current.onRetry?.(current.data);
    }, []);

    const touchMode = useCanvasTouchMode();
    const isTitleControlTarget = (target: EventTarget | null) => target instanceof Node && titleControlRef.current?.contains(target);

    return (
        <div
            data-node-id={data.id}
            className={`node-element absolute flex select-none flex-col rounded-lg overflow-visible transition-shadow duration-200 ${isGroup ? "z-[5]" : isSelected ? "z-50" : "z-10"} ${isDuplicateConnectionTarget ? "[&_*]:!cursor-not-allowed" : ""} ${referenceSelectionState === "available" ? "cursor-pointer" : referenceSelectionState ? "cursor-not-allowed" : ""}`}
            style={{
                translate: `${data.position.x}px ${data.position.y}px`,
                width: data.width,
                height: data.height,
                transition: "box-shadow 200ms ease",
                contain: "layout style",
                cursor: isDuplicateConnectionTarget ? "not-allowed" : undefined,
            }}
            onMouseLeave={() => {
                setHovered(false);
                onHoverEnd(data.id);
            }}
            onPointerDownCapture={handleResizePointerDownCapture}
            onClick={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                const failure = target?.closest("[data-batch-image-error]");
                const selection = window.getSelection();
                if (referenceSelectionState || event.shiftKey || event.metaKey || event.ctrlKey
                    || !failure || target?.closest("button")
                    || (selection && !selection.isCollapsed && failure.contains(selection.anchorNode))) return;
                onInteractiveSelect?.(data.id);
            }}
            onClickCapture={(event) => {
                if (referenceSelectionState || event.shiftKey || event.metaKey || event.ctrlKey || isTitleControlTarget(event.target)) return;
                if (classifyCanvasNodePointerTarget(event.target) === "media-control") onInteractiveSelect?.(data.id);
            }}
            onKeyDownCapture={(event) => {
                if (referenceSelectionState || event.shiftKey || event.metaKey || event.ctrlKey || (event.key !== "Enter" && event.key !== " ")) return;
                if (classifyCanvasNodePointerTarget(event.target) === "media-control") onInteractiveSelect?.(data.id);
            }}
            onMouseDownCapture={(event) => {
                if (isTitleControlTarget(event.target)) {
                    event.stopPropagation();
                    return;
                }
                if (classifyCanvasNodePointerTarget(event.target) === "isolated-control") return;
                if (!referenceSelectionState) onSelectCapture?.(event, data.id);
            }}
            onContextMenu={(event) => {
                if (referenceSelectionState) event.preventDefault();
                else onContextMenu(event, data.id);
            }}
        >
            {!referenceSelectionState && (
                <div ref={titleControlRef} data-canvas-node-title className="absolute left-3 right-3 bottom-[calc(100%+8px)] z-[65]" style={{ touchAction: "none" }} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                    <div className="flex min-w-0 items-center justify-between gap-3">
                    {touchMode && isSelected && hasVideoContent && !isEditingTitle ? <button
                        type="button" data-canvas-node-drag-handle aria-label="拖动视频节点"
                        className="flex size-9 shrink-0 touch-none items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10"
                        style={{ color: theme.node.text, touchAction: "none" }} onClick={event => event.stopPropagation()}
                    ><GripVertical className="size-5" aria-hidden /></button> : null}
                    {contentEnabled && isEditingTitle ? (
                        <input
                            ref={titleInputRef}
                            value={titleDraft}
                            maxLength={64}
                            className="h-6 min-w-0 flex-1 border-0 border-b border-dashed bg-transparent px-0 text-left text-xs font-medium outline-none"
                            style={{ borderColor: groupStyle?.frame || theme.node.muted, color: groupStyle?.title || theme.node.text, fontSize: "12px" }}
                            onChange={(event) => {
                                titleDraftRef.current = event.target.value;
                                setTitleDraft(event.target.value);
                                captureTitleEdit(event.currentTarget);
                            }}
                            onSelect={(event) => captureTitleEdit(event.currentTarget)}
                            onCompositionStart={(event) => {
                                titleComposingRef.current = true;
                                captureTitleEdit(event.currentTarget, true);
                            }}
                            onCompositionEnd={(event) => {
                                titleComposingRef.current = false;
                                captureTitleEdit(event.currentTarget, false);
                            }}
                            onBlur={finishTitleEditing}
                            onKeyDown={(event) => {
                                if (shouldCommitCanvasNodeTitle(event)) finishTitleEditing();
                                if (event.key === "Escape") {
                                    cancelTitleEditing();
                                }
                            }}
                        />
                    ) : (
                        <button
                            type="button"
                            className="block min-w-0 truncate border-b border-dashed border-transparent px-0 py-0.5 text-left text-xs font-medium opacity-75 transition hover:border-current hover:opacity-100"
                            style={{ color: groupStyle?.title || theme.node.text, fontSize: "12px" }}
                            title={t("canvas.node.renameHint")}
                            onPointerUp={(event) => {
                                if (event.pointerType !== "touch") return;
                                event.stopPropagation();
                                const tap = { x: event.clientX, y: event.clientY, time: performance.now() };
                                if (isCanvasDoubleTap(titleTapRef.current, tap)) {
                                    titleTapRef.current = null;
                                    beginTitleEditing();
                                } else titleTapRef.current = tap;
                            }}
                            onDoubleClick={(event) => {
                                event.stopPropagation();
                                beginTitleEditing();
                            }}
                        >
                            {data.title || t("canvas.node.untitled")}
                        </button>
                    )}
                    {resolution ? <span data-node-resolution className="pointer-events-none shrink-0 whitespace-nowrap text-xs tabular-nums opacity-55" style={{ color: theme.node.text, fontSize: "12px" }}>{resolution}</span> : null}
                    </div>
                </div>
            )}

            <div
                data-canvas-node-frame
                className="relative h-full w-full overflow-visible rounded-lg border"
                style={{
                    background: isGroup ? "transparent" : hasImageContent || hasVideoContent || transparentBg ? "transparent" : theme.node.fill,
                    borderColor: groupStyle?.frame || (hasVisualMediaContent ? mediaBorderColor : isActive ? selectionStroke : isRelated ? theme.node.muted : transparentBg ? "transparent" : theme.node.stroke),
                    borderStyle: isGroup ? "dashed" : "solid",
                    boxShadow: isGroupDropTarget ? `0 0 0 2px ${selectionBlue}66, inset 0 0 0 999px ${selectionBlue}10` : isActive ? theme.node.selectionShadow : isRelated ? `0 0 0 1px ${theme.node.muted}55, 0 18px 48px rgba(0,0,0,.14)` : undefined,
                    touchAction: "none",
                }}
                onMouseDownCapture={(event) => {
                    // Selection can replace lightweight content before bubbling begins.
                    // Capture the surface press in the same phase so that first drag survives.
                    if (!referenceSelectionState && classifyCanvasNodePointerTarget(event.target) === "surface") onMouseDown(event, data.id);
                }}
                onMouseDown={(event) => {
                    const pointerTarget = classifyCanvasNodePointerTarget(event.target);
                    if (!referenceSelectionState && pointerTarget === "media-control" && event.button === 0 && !event.shiftKey && !event.metaKey && !event.ctrlKey) onInteractiveSelect?.(data.id);
                    else if (event.button === 0 && referenceSelectionState === "available") {
                        event.stopPropagation();
                        onSelectReference?.(data.id);
                    }
                }}
                onMouseEnter={() => {
                    setHovered(true);
                    onHoverStart(data.id);
                }}
                onDoubleClick={(event) => {
                    if (referenceSelectionState || selectedGenerationCard && !generationPreviewReady) {
                        event.stopPropagation();
                        return;
                    }
                    if (data.type === "scene-plan") { event.stopPropagation(); onEditScenePlan?.(data); return; }
                    if (definition?.onDoubleClick && pluginContext) {
                        if (definition.onDoubleClick(pluginContext)) event.stopPropagation();
                        return;
                    }
                    if ((event.target as HTMLElement).closest("button, video, audio, [data-canvas-media-control]")) return;
                    if ((data.type === CanvasNodeType.Image && (hasImageContent || generationPreviewReady)) || (data.type === CanvasNodeType.Video && hasVideoContent) || (data.type === CanvasNodeType.Audio && Boolean(data.metadata?.content || data.metadata?.storageKey))) {
                        event.stopPropagation();
                        onViewImage?.(data);
                        return;
                    }
                    if (!contentEnabled || data.type !== CanvasNodeType.Text) return;
                    event.stopPropagation();
                    beginContentEditing();
                }}
            >
                <div
                    data-canvas-connection-content
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: isGroup ? "transparent" : hasImageContent || hasVideoContent || transparentBg ? "transparent" : theme.node.fill,
                            pointerEvents: contentInteractive && !isDuplicateConnectionTarget && !referenceSelectionState ? undefined : "none",
                            filter: isDuplicateConnectionTarget ? `brightness(0.65) blur(${2 / scale}px)` : undefined,
                        } as React.CSSProperties
                    }
                >
                    <div data-history-switching={historySwitching || undefined} className={data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Video ? "canvas-history-media-layer flex size-full items-center justify-center" : "contents"} style={{ filter: historySwitching ? `blur(${4 / scale}px)` : undefined }}>
                    {scale < .2 && (data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Audio) ? null : showGenerationOverlay && !generationPreviewAvailable ? null : contentEnabled || data.type === CanvasNodeType.Video && (hovered || isSelected) ? <HeavyNodeContent
                            node={data}
                            colorTheme={colorTheme}
                            theme={theme}
                            isEditingContent={isEditingContent}
                            editDraft={contentDraft}
                            textareaRef={textareaRef}
                            isBatchRoot={isBatchRoot}
                            batchCount={batchCount}
                            batchExpanded={batchExpanded}
                            pluginContext={pluginContext}
                            mentionReferences={mentionReferences}
                            onContentChange={handleContentChange}
                            onStopEditing={stopContentEditing}
                            onEditSelectionChange={handleContentSelectionChange}
                            onEditCompositionChange={handleContentCompositionChange}
                            onRetry={onRetry ? handleContentRetry : undefined}
                            generationTask={generationTask}
                            onToggleBatch={handleToggleBatch}
                            onSetBatchPrimary={handleSetBatchPrimary}
                            groupChildCount={groupChildCount}
                            onViewMedia={onViewImage}
                            onVideoMetadataLoaded={handleVideoMetadataLoaded}
                            onDisplayState={onDisplayState}
                            onMediaReady={onMediaReady}
                            mediaSelected={isSelected}
                            mediaHovered={hovered}
                            mediaSuspended={mediaSuspended}
                            previewTier={previewTier}
                            previewUrl={previewUrl}
                            mediaScope={mediaScope}
                            previewStatus={previewStatus}
                            onRetryPreview={onRetryPreview}
                        /> : <LightNodeContent onDisplayState={onDisplayState} previewTier={previewTier} node={data} colorTheme={colorTheme} theme={theme} overview={overview} previewUrl={previewUrl} previewStatus={previewStatus} onRetryPreview={onRetryPreview} groupChildCount={groupChildCount} mediaScope={mediaScope} />}
                    </div>
                    {scale >= .2 && !referenceSelectionState && renderHistory ? <div data-node-history-clip className="pointer-events-none absolute inset-0 z-[60] overflow-hidden rounded-[inherit]">{renderHistory(data)}</div> : null}
                    {!referenceSelectionState && selectedGenerationCard && showGenerationOverlay ? <CanvasGenerationStatus
                        panoramaPreviewPending={Boolean(panoramaPreviewCard)}
                        audioPreviewPending={generationPreviewAvailable && data.type === CanvasNodeType.Audio}
                        card={selectedGenerationCard}
                        observing={isGenerationObserving && canvasGenerationCardOwnsNodeTask(data, selectedGenerationCard)}
                        task={generationTask}
                        failedImage={selectedFailedImage}
                        retryMode={selectedGenerationView?.retryMode}
                        onRetry={selectedFailedImage && onRetryBatchImage ? () => onRetryBatchImage(data, selectedFailedImage.id) : onRetry && !saveFailed ? handleContentRetry : undefined}
                        onDelete={selectedFailedImage && onDeleteBatchImage ? () => onDeleteBatchImage(data.id, selectedFailedImage.id) : onDeleteGenerationCard && selectedGenerationCard.status === "error" ? () => onDeleteGenerationCard(data.id, selectedGenerationCard.id) : undefined}
                    /> : null}
                </div>

                {mediaScope && (data.type === "scene-plan" || [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio].includes(data.type as CanvasNodeType)) ? <CanvasUploadStatus scope={mediaScope} node={data} theme={theme} previewUrl={previewUrl} previewStatus={previewStatus} /> : null}
                {data.metadata?.status === "loading" && !generationPreviewReady && !selectedGenerationCard && (hasTextContent || hasImageContent || hasVideoContent || hasAudioContent || isQueryRecovering) ? <div role={isQueryRecovering ? "status" : undefined} className="pointer-events-none absolute left-3 top-3 z-[65] flex items-center gap-2 rounded-full px-3 py-1.5 text-xs" style={{ background: theme.toolbar.panel, color: theme.node.text }}><RefreshCw className="size-3.5 animate-spin" />{canvasNodeLoadingLabel(data, generationTask, isQueryRecovering)}</div> : null}
                {generationWarning && (!selectedGenerationCard || generationPreviewAvailable || generationPreviewReady) && (hasImageContent || hasVideoContent || hasAudioContent || generationPreviewReady) ? <GenerationWarning message={generationWarning} theme={theme} queryLabel={data.type === CanvasNodeType.Video ? "核对平台状态" : data.type === CanvasNodeType.Image ? "查询并恢复原任务" : "查询原任务"} onQueryOriginal={!saveFailed && data.metadata?.taskReviewRequired && onRetry ? () => onRetry(data) : undefined} /> : null}

                {!isGroup && !hasImageContent && !hasVideoContent && !hasAudioContent && !hasPluginContent ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 rounded-b-[inherit]" style={{ background: `linear-gradient(to top, ${theme.canvas.background}66, transparent)` }} /> : null}

                {referenceSelectionState && (referenceSelectionState !== "available" || hovered) ? (
                    <div className="pointer-events-none absolute inset-0 z-[60] grid place-items-center rounded-[inherit]" style={{ background: `color-mix(in srgb, ${theme.canvas.background} ${referenceSelectionState === "target" ? 78 : referenceSelectionState === "disabled" ? 60 : 34}%, transparent)`, boxShadow: referenceSelectionState === "available" ? `inset 0 0 0 2px ${selectionBlue}` : undefined }}>
                        {referenceSelectionState !== "disabled" ? <div className="flex flex-col items-center gap-2"><span className="rounded-lg px-3 py-2 text-sm font-medium shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{t(referenceSelectionState === "target" ? "canvas.references.selecting" : "canvas.references.choose")}</span>{referenceSelectionState === "target" ? <span className="rounded-lg px-3 py-1.5 text-xs font-medium shadow-sm" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{t("canvas.references.selectingHint")}</span> : null}</div> : null}
                    </div>
                ) : null}

                {!referenceSelectionState ? <ResizeHandle corner="top-left" onMouseDown={handleResizeMouseDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="top-right" onMouseDown={handleResizeMouseDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="bottom-left" onMouseDown={handleResizeMouseDown} /> : null}
                {!referenceSelectionState ? <ResizeHandle corner="bottom-right" onMouseDown={handleResizeMouseDown} /> : null}
            </div>

            {contentEnabled && showPanel && !isGroup && renderPanel ? (editorHost ? createPortal(
                <div data-canvas-editor-for={data.id} className="pointer-events-auto absolute w-[600px] -translate-x-1/2 pt-4 empty:pointer-events-none empty:w-0 empty:pt-0" style={{ left: data.position.x + data.width / 2, top: data.position.y + data.height }}>{renderPanel(data)}</div>,
                editorHost,
            ) : <div className="absolute left-1/2 top-full z-[70] w-[600px] -translate-x-1/2 pt-4">{renderPanel(data)}</div>) : null}
        </div>
    );
});

function NodeContent(props: NodeContentRendererProps) {
    if (props.node.type === "scene-plan") {
        if (props.previewUrl) return <img src={props.previewUrl} alt={props.node.title} draggable={false} className="pointer-events-none size-full object-contain" />;
        if (props.node.metadata?.storageKey || props.node.metadata?.content) return <LightTypePlaceholder node={props.node} theme={props.theme} overview={false} previewStatus={props.previewStatus} onRetryPreview={props.onRetryPreview} />;
        return <div className="pointer-events-none flex size-full flex-col items-center justify-center gap-4 overflow-hidden p-6" style={{ color: props.theme.node.text, background: props.theme.node.panel }}>
          <svg width="132" height="88" viewBox="0 0 132 88" fill="none" aria-hidden="true" style={{ color: props.theme.toolbar.accent }}>
            <rect x="12" y="8" width="108" height="72" rx="3" fill="currentColor" opacity=".06" />
            <path d="M44 72H22V17H110V72H62" stroke="currentColor" strokeWidth="1.6" />
            <path d="M44 72V54A18 18 0 0 1 62 72" stroke="currentColor" strokeOpacity=".5" />
            <rect x="63" y="22" width="32" height="13" rx="2" stroke="currentColor" />
            <circle cx="53" cy="41" r="5" fill="currentColor" opacity=".8" />
            <circle cx="90" cy="53" r="5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M58 43L71 48L84 51M78 45L84 51L77 54" stroke="currentColor" strokeDasharray="3 3" />
          </svg>
          <div className="text-center"><div className="text-base font-semibold tracking-wide">{props.node.metadata?.scenePlan ? "场面调度 · 编辑稿" : "安排你的场面"}</div><div className="mt-2 text-xs" style={{ color: props.theme.node.muted }}>人物站位 · 摄影机位 · 场景布局</div></div>
          <div className="border-t pt-3 text-xs font-medium" style={{ borderColor: props.theme.node.stroke }}>{props.node.metadata?.scenePlan ? "双击继续编辑调度图" : "双击开始绘制二维调度图"}</div>
        </div>;
    }
    if (props.node.metadata?.taskReviewRequired && !hasCanvasNodeMediaSource(props.node)) {
        if (!canvasVideoReviewOwnsSelection(props.node)) return null; // The selected card's overlay owns its historical reason.
        return <TaskReviewContent node={props.node} theme={props.theme} generationTask={props.generationTask} onRetry={props.onRetry} />;
    }
    if (props.isBatchRoot && props.node.type === CanvasNodeType.Image) return <ImageNodeContent {...props} />;
    if (props.node.type === CanvasNodeType.Text && props.node.metadata?.texts?.length && (props.node.metadata.status !== "error" || props.node.metadata.texts.some((text) => text.content))) return <TextContent {...props} />;
    const hasMedia = (props.node.type === "panorama:viewer" && Boolean(props.previewUrl)) || (props.node.type === CanvasNodeType.Image && Boolean(props.previewUrl))
        || ([CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio].includes(props.node.type as CanvasNodeType) && hasCanvasNodeMediaSource(props.node));
    const hasTextContent = props.node.type === CanvasNodeType.Text && Boolean(getCanvasTextNodeContent(props.node).trim());
    if (props.node.metadata?.status === "loading" && !hasMedia && !hasTextContent) return <LoadingContent theme={props.theme} />;
    if (props.node.metadata?.status === "error" && !hasMedia) return <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} />;

    const Renderer = nodeContentRenderers[props.node.type as CanvasNodeType];
    if (Renderer) return <Renderer {...props} />;

    // Render plugin nodes with their registered renderer, or show the missing-plugin placeholder.
    const definition = getNodeDefinition(props.node.type);
    if (definition?.Content && props.pluginContext) {
        const PluginContent = definition.Content;
        return <PluginContent ctx={props.pluginContext} onDisplayState={props.onDisplayState} />;
    }
    return <MissingPluginContent theme={props.theme} type={props.node.type} />;
}

const HeavyNodeContent = React.memo(NodeContent, (previous, next) => {
    // Keep size, media, editing and every callback observable. Only the outer
    // node uses position; pluginContext still changes for plugin geometry.
    const before = previous.node, after = next.node;
    if (before !== after && (before.id !== after.id || before.type !== after.type || before.title !== after.title
        || before.width !== after.width || before.height !== after.height || before.metadata !== after.metadata)) return false;
    return (Object.keys(next) as Array<keyof NodeContentRendererProps>).every(key => key === "node" || Object.is(previous[key], next[key]))
        && Object.keys(previous).length === Object.keys(next).length;
});

function LightNodeContent({ onDisplayState, previewTier, node, colorTheme, theme, overview, previewUrl, previewStatus, onRetryPreview, groupChildCount, mediaScope }: Pick<NodeContentRendererProps, "node" | "colorTheme" | "theme" | "previewUrl" | "previewStatus" | "onRetryPreview" | "groupChildCount" | "mediaScope" | "previewTier" | "onDisplayState"> & { overview: boolean }) {
    const { t } = useTranslation();
    if (node.type === CanvasNodeType.Text) {
        const text = getCanvasTextNodeContent(node).trim();
        return <div data-node-light-content={overview ? "overview" : "deferred"} className="canvas-text-content size-full overflow-hidden whitespace-pre-wrap break-words p-4 text-sm" style={{ color: text ? theme.node.text : theme.node.placeholder }}>{text ? summarizeNodeText(text) : t("canvas.node.editText")}</div>;
    }
    const staticPreview = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === "panorama:viewer" || node.type === "scene-plan";
    if (staticPreview && previewUrl) {
        return <div data-node-light-content={overview ? "overview" : "deferred"} className="relative size-full overflow-hidden rounded-[inherit]">
            <img key={onDisplayState ? node.metadata?.generationHistoryRecordId || previewUrl : undefined} src={previewUrl} alt={node.title} draggable={false}
                onLoad={onDisplayState && (event => { if (event.currentTarget.currentSrc === new URL(previewUrl, window.location.href).href) onDisplayState("ready"); })}
                onError={onDisplayState && (() => onDisplayState("error"))} className={`pointer-events-none block size-full select-none ${node.type === CanvasNodeType.Image && node.metadata?.freeResize ? "object-fill" : node.type === CanvasNodeType.Video ? "object-cover" : "object-contain"}`} />
            {node.type === CanvasNodeType.Video && node.metadata?.durationMs ? <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white">{formatDurationMs(node.metadata.durationMs)}</span> : null}
        </div>;
    }
    if (node.type === CanvasNodeType.Video && hasCanvasNodeMediaSource(node)) {
        return <div className="relative size-full overflow-hidden rounded-[inherit] bg-black" data-node-light-content={overview ? "overview" : "deferred"}>
            <CanvasVideoPoster storageKey={node.metadata?.storageKey} previewKey={node.metadata?.generationHistoryRecordId} src={node.metadata?.content} scope={mediaScope} tier={previewTier} enabled />
            {node.metadata?.durationMs ? <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white">{formatDurationMs(node.metadata.durationMs)}</span> : null}
        </div>;
    }
    if (node.type === CanvasNodeType.Group) {
        const groupStyle = resolveCanvasGroupStyle(node.metadata?.groupColor, colorTheme, theme);
        return <div data-node-light-content={overview ? "overview" : "deferred"} className="pointer-events-none flex size-full items-start gap-2 p-4 text-xs" style={{ color: groupStyle.title }}><Group className="size-4 shrink-0" style={{ color: groupStyle.icon }} /><span className="truncate">{node.title || t("canvas.node.group")} · {t("canvas.node.nodeCount", { count: groupChildCount })}</span></div>;
    }
    return <LightTypePlaceholder node={node} theme={theme} overview={overview} previewStatus={previewStatus} onRetryPreview={onRetryPreview} />;
}

function LightTypePlaceholder({ node, theme, overview, previewStatus, onRetryPreview }: Pick<NodeContentRendererProps, "node" | "theme" | "previewStatus" | "onRetryPreview"> & { overview: boolean }) {
    const { t } = useTranslation();
    const hasSource = hasCanvasNodeMediaSource(node);
    const Icon = node.type === CanvasNodeType.Image ? ImageIcon : node.type === CanvasNodeType.Video ? Video : node.type === CanvasNodeType.Audio ? Music2 : Puzzle;
    const label = node.type === CanvasNodeType.Image ? t("assets.kinds.image") : node.type === CanvasNodeType.Video ? t("assets.kinds.video") : node.type === CanvasNodeType.Audio ? t("assets.kinds.audio") : node.title || t("canvas.node.missingPlugin");
    return <div data-node-light-content={overview ? "overview" : "deferred"} data-media-source={hasSource ? "present" : "empty"} className="flex size-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
        <Icon className="size-7 opacity-40" />
        <span className="max-w-full truncate text-xs">{label}</span>
        {hasSource && previewStatus === "loading" ? <span className="text-[10px] opacity-65">预览加载中</span> : null}
        {hasSource && previewStatus === "error" && onRetryPreview ? <button type="button" className="rounded-md border px-2 py-1 text-[10px]" style={{ borderColor: theme.node.stroke }} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onRetryPreview(); }}>重试预览</button> : null}
    </div>;
}

function hasCanvasNodeMediaSource(node: CanvasNodeData) {
    if (node.metadata?.content || node.metadata?.storageKey) return true;
    return node.type === CanvasNodeType.Image && Boolean(node.metadata?.images?.some((image) => image.content || image.storageKey));
}

function summarizeNodeText(value: string) {
    const limit = 180;
    return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function formatDurationMs(value: number) {
    const totalSeconds = Math.max(0, Math.floor(value / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

const nodeContentRenderers = {
    [CanvasNodeType.Text]: TextContent,
    [CanvasNodeType.Image]: ImageNodeContent,
    [CanvasNodeType.Video]: VideoNodeContent,
    [CanvasNodeType.Audio]: AudioNodeContent,
    [CanvasNodeType.Group]: GroupNodeContent,
} satisfies Record<CanvasNodeType, (props: NodeContentRendererProps) => ReactNode>;

function GroupNodeContent({ node, colorTheme, theme, groupChildCount }: NodeContentRendererProps) {
    const { t } = useTranslation();
    const groupStyle = resolveCanvasGroupStyle(node.metadata?.groupColor, colorTheme, theme);
    return (
        <div className="pointer-events-none flex h-full w-full p-3">
            <div className="flex h-7 max-w-full items-center gap-2 px-1 text-xs font-medium" style={{ color: groupStyle.title }}>
                <Group className="size-3.5 shrink-0" style={{ color: groupStyle.icon }} />
                <span className="truncate">{node.title || t("canvas.node.group")}</span>
                <span className="shrink-0 text-[11px] font-normal" style={{ color: theme.node.muted }}>
                    {t("canvas.node.nodeCount", { count: groupChildCount })}
                </span>
            </div>
        </div>
    );
}

function LoadingContent({ theme }: Pick<NodeContentRendererProps, "theme">) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.activeStroke }}>
            <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
            <span className="text-[10px] tracking-[0.2em]">{t("canvas.node.generating")}</span>
        </div>
    );
}

function ErrorContent({ node, theme, onRetry }: Pick<NodeContentRendererProps, "node" | "theme" | "onRetry">) {
    const { t } = useTranslation();
    return (
        <div className="flex max-w-[260px] flex-col items-center gap-3 px-5 text-center">
            <div className="text-xs leading-5 text-red-300">{node.metadata?.errorDetails || t("canvas.node.failed")}</div>
            {onRetry ? <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onClick={(event) => {
                    event.stopPropagation();
                    onRetry?.(node);
                }}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <RefreshCw className="size-3.5" />
                {t("canvas.node.retry")}
            </button> : null}
        </div>
    );
}

function TaskReviewContent({ node, theme, generationTask, onRetry }: Pick<NodeContentRendererProps, "node" | "theme" | "generationTask" | "onRetry">) {
    const video = node.type === CanvasNodeType.Video;
    const presentation = video ? canvasVideoReviewPresentation(node, generationTask) : { title: "等待核查", detail: node.metadata?.errorDetails || "任务暂时需要人工核查，请查询原任务。" };
    return (
        <div className="flex max-w-[260px] flex-col items-center gap-3 px-5 text-center">
            <div className="text-sm font-medium" style={{ color: theme.node.text }}>{presentation.title}</div>
            <div className="text-xs leading-5" style={{ color: theme.node.muted }}>{presentation.detail}</div>
            <button
                type="button"
                data-task-review-query="true"
                className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onClick={(event) => {
                    event.stopPropagation();
                    onRetry?.(node);
                }}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <RefreshCw className="size-3.5" />
                {video ? "核对平台状态" : node.type === CanvasNodeType.Image ? "查询并恢复原任务" : "查询原任务"}
            </button>
        </div>
    );
}

function GenerationWarning({ message, theme, queryLabel, onQueryOriginal }: { message: string; theme: NodeContentRendererProps["theme"]; queryLabel: string; onQueryOriginal?: () => void }) {
    return (
        <div
            data-generation-warning="true"
            role="status"
            className="pointer-events-none absolute left-3 top-[calc(100%+8px)] z-40 max-w-[calc(100%-24px)] rounded-lg border px-2.5 py-1.5 text-[11px] leading-4 shadow-sm"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
        >
            <span>{message}</span>
            {onQueryOriginal ? <button type="button" data-task-review-query="true" className="pointer-events-auto ml-2 font-medium underline underline-offset-2" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onQueryOriginal(); }}>{queryLabel}</button> : null}
        </div>
    );
}

function MissingPluginContent({ theme, type }: Pick<NodeContentRendererProps, "theme"> & { type: string }) {
    const { t } = useTranslation();
    const state = useSyncExternalStore(subscribePluginLoadState, getPluginLoadState, getPluginLoadState);
    if (state.phase === "loading") {
        return <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}><RefreshCw className="size-7 animate-spin opacity-50" /><span className="text-sm">正在加载节点组件…</span></div>;
    }
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center" style={{ color: theme.node.placeholder }}>
            <Puzzle className="size-7 opacity-40" />
            <span className="text-sm">{state.phase === "error" ? state.error : t("canvas.node.missingPlugin")}</span>
            <span className="text-[11px] opacity-70">{state.phase === "error" ? "请检查网络后重试。" : t("canvas.node.missingPluginDescription", { type })}</span>
            {state.phase === "error" ? <button type="button" className="rounded-lg border px-2.5 py-1 text-xs transition hover:opacity-80" style={{ borderColor: theme.node.stroke, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); void retryPluginsLoading(); }}>重试加载</button> : null}
        </div>
    );
}

function TextContent({
    node,
    theme,
    isEditingContent,
    editDraft,
    textareaRef,
    mentionReferences,
    mediaScope,
    onContentChange,
    onStopEditing,
    onEditSelectionChange,
    onEditCompositionChange,
}: Pick<NodeContentRendererProps, "node" | "theme" | "isEditingContent" | "editDraft" | "textareaRef" | "mentionReferences" | "mediaScope" | "onContentChange" | "onStopEditing" | "onEditSelectionChange" | "onEditCompositionChange">) {
    const { t } = useTranslation();
    // View-only memory: scrolling neither rerenders React nor edits/saves the document.
    const readingViewport = useRef({ top: 0, left: 0 });
    const readerRef = useRef<HTMLDivElement>(null);
    const rememberViewport = (event: React.UIEvent<HTMLElement>) => {
        readingViewport.current = { top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft };
    };
    useLayoutEffect(() => {
        const element = isEditingContent ? textareaRef.current : readerRef.current;
        if (!element) return;
        element.scrollTop = readingViewport.current.top;
        element.scrollLeft = readingViewport.current.left;
    }, [isEditingContent, textareaRef]);
    const fontSize = node.metadata?.fontSize || 14;
    const textStyle = { fontSize: `calc(${fontSize}px * var(--canvas-body-font-scale, 1.2857142857))`, lineHeight: 1.65, color: theme.node.text, boxSizing: "border-box" } as React.CSSProperties;
    const texts = node.metadata?.texts || [];
    const primaryText = node.metadata?.primaryTextId ? texts.find((text) => text.id === node.metadata?.primaryTextId) : undefined;
    const displayText = primaryText || texts[0];
    const content = isEditingContent && editDraft !== null ? editDraft : getCanvasTextNodeContent(node);
    const paddingClass = node.metadata?.status === "loading" && Boolean(content.trim()) ? "px-4 pb-4 pt-11" : "p-4";

    return (
        <div className="flex h-full w-full flex-col overflow-hidden rounded-lg">
            {isEditingContent ? (
                <CanvasResourceMentionTextarea
                    mediaScope={mediaScope || "local"}
                    ref={textareaRef}
                    data-canvas-no-zoom
                    className={`canvas-text-content thin-scrollbar block h-full w-full resize-none overflow-y-auto overscroll-contain whitespace-pre-wrap break-words border-none bg-transparent m-0 outline-none select-text appearance-none ${paddingClass}`}
                    style={textStyle}
                    value={content}
                    references={mentionReferences}
                    highlightLabels={false}
                    onScroll={rememberViewport}
                    onChange={(value) => onContentChange(node.id, value)}
                    onSelect={(event) => onEditSelectionChange(event.currentTarget)}
                    onKeyUp={(event) => onEditSelectionChange(event.currentTarget)}
                    onPointerUp={(event) => onEditSelectionChange(event.currentTarget)}
                    onCompositionStart={(event) => onEditCompositionChange(event.currentTarget, true)}
                    onCompositionEnd={(event) => onEditCompositionChange(event.currentTarget, false)}
                    onBlur={onStopEditing}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") onStopEditing();
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                />
            ) : content ? (
                <div
                    ref={readerRef}
                    onScroll={rememberViewport}
                    data-canvas-no-zoom
                    className={`canvas-text-content thin-scrollbar block h-full w-full overflow-y-auto overscroll-contain whitespace-pre-wrap break-words bg-transparent ${paddingClass}`}
                    style={textStyle}
                    onWheel={(event) => event.stopPropagation()}
                >
                    {content}
                </div>
            ) : displayText ? (
                <TextSlotStatus text={displayText} />
            ) : (
                <div className="canvas-text-content p-4" style={{ color: theme.node.placeholder }}>
                    {t("canvas.node.editText")}
                </div>
            )}
        </div>
    );
}

function TextSlotStatus({ text }: { text: CanvasNodeText }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const failed = text.status === "error";
    const loading = text.status === "loading";
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: failed ? theme.node.text : theme.node.activeStroke }}>
            {failed ? <span className="text-xs leading-5">{text.errorDetails || t("canvas.node.failed")}</span> : loading ? <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} /> : <span className="text-xs">{t("apiErrors.noContent")}</span>}
            {loading ? <span className="text-[10px] tracking-[0.2em]">{t("canvas.node.generating")}</span> : null}
        </div>
    );
}

function ImageNodeContent(props: NodeContentRendererProps) {
    if (!props.previewUrl && !hasCanvasNodeMediaSource(props.node) && !props.isBatchRoot) return <EmptyImageContent {...props} />;

    return <ImageContent mediaScope={props.mediaScope} mediaSuspended={props.mediaSuspended} node={props.node} previewUrl={props.previewUrl} previewStatus={props.previewStatus} onRetryPreview={props.onRetryPreview} onSetBatchPrimary={props.onSetBatchPrimary} onMediaReady={props.onMediaReady} />;
}

function EmptyImageContent({ theme }: NodeContentRendererProps) {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
            <div className="flex size-14 items-center justify-center rounded-2xl" style={{ background: theme.toolbar.activeBg }}>
                <ImageIcon className="size-6 opacity-30" />
            </div>
            <span className="text-[10px] tracking-[0.18em] opacity-50">{t("canvas.node.emptyImage")}</span>
        </div>
    );
}

function VideoNodeContent({ node, theme, onViewMedia, onVideoMetadataLoaded, onMediaReady, previewUrl, mediaScope, mediaSelected, mediaHovered, mediaSuspended, previewTier }: NodeContentRendererProps) {
    const { t } = useTranslation();
    if (!node.metadata?.content && !node.metadata?.storageKey)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder }}>
                <Video className="size-7 opacity-35" />
                <span className="text-sm">{t("canvas.node.emptyVideo")}</span>
            </div>
        );
    return <CanvasHoverVideo onExpand={onViewMedia ? () => onViewMedia(node) : undefined} storageKey={node.metadata?.storageKey} previewKey={node.metadata?.generationHistoryRecordId} resultIdentity={node.metadata?.generationHistoryRecordId} src={node.metadata?.content} poster={previewUrl} scope={mediaScope} enabled selected={mediaSelected} hovered={mediaHovered} suspended={mediaSuspended} tier={previewTier} nodeId={node.id} onMetadata={onVideoMetadataLoaded} onReady={onMediaReady} stopped={selectedCanvasGenerationCardView(node)?.card.failureStage === "saving"} />;
}

function AudioNodeContent({ node, theme, onMediaReady }: NodeContentRendererProps) {
    const { t } = useTranslation();
    if (!node.metadata?.content && !node.metadata?.storageKey)
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2" style={{ color: theme.node.placeholder }}>
                <Music2 className="size-7 opacity-35" />
                <span className="text-sm">{t("canvas.node.emptyAudio")}</span>
            </div>
        );
    return (
        <div className="relative flex h-full w-full flex-col justify-center gap-3 px-4" style={{ background: theme.node.fill, color: theme.node.text }}>
            <div className="flex min-w-0 items-center gap-2 text-sm opacity-70">
                <Music2 className="size-4 shrink-0" />
                <span className="truncate">{t("canvas.node.audio")}</span>
            </div>
            <CanvasAudioPlayer key={node.metadata?.generationHistoryRecordId || `${node.metadata?.storageKey || ""}\n${node.metadata?.content || ""}`} resultIdentity={node.metadata?.generationHistoryRecordId} storageKey={node.metadata?.storageKey} src={node.metadata?.content} durationMs={node.metadata?.durationMs} theme={theme} onReady={onMediaReady} />
            <CanvasBackgroundDownloadRecovery src={node.metadata?.content} kind="audio" hasStorageKey={Boolean(node.metadata?.storageKey)} variant="overlay" />
        </div>
    );
}

function ImageContent({ node, previewUrl, previewStatus, onRetryPreview, onSetBatchPrimary, mediaScope, mediaSuspended, onMediaReady }: Pick<NodeContentRendererProps, "node" | "previewUrl" | "previewStatus" | "onRetryPreview" | "onSetBatchPrimary" | "mediaScope" | "mediaSuspended" | "onMediaReady">) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const images = node.metadata?.images || [];
    const primary = images.find((image) => image.id === node.metadata?.primaryImageId) || images[0];
    const unrecorded = canvasUnrecordedImageResults(node);
    const hasStorageKey = Boolean(node.metadata?.storageKey);
    const remoteContent = !hasStorageKey && isRemoteHttpMediaUrl(node.metadata?.content) ? node.metadata?.content : undefined;
    const bgDownload = useBackgroundMediaDownloadState(remoteContent, "image", hasStorageKey);
    const showCardRecovery = Boolean(!previewUrl && remoteContent && bgDownload?.status === "error");
    const retryPreviewAndArchive = onRetryPreview
        ? () => {
              if (remoteContent && bgDownload?.status === "error") {
                  retryBackgroundMediaDownload(remoteContent, "image");
              }
              onRetryPreview();
          }
        : undefined;
    return <div className="relative size-full overflow-hidden rounded-lg">
        {node.metadata?.mimeType === 'image/gif' ? <CanvasGifImage key={`${node.id}:${node.metadata.storageKey || node.metadata.content}`} node={node} cover={previewUrl} scope={mediaScope || 'local'} suspended={mediaSuspended} onPreviewReady={() => onMediaReady?.(true)} /> : previewUrl ? <img src={previewUrl} alt={node.title} draggable={false}
            onLoad={event => { if (event.currentTarget.currentSrc === new URL(previewUrl, window.location.href).href) onMediaReady?.(true); }}
            onError={() => { onMediaReady?.(false); if (previewUrl.endsWith("&display=native")) onRetryPreview?.(); }}
            className={`pointer-events-none block size-full select-none ${node.metadata?.freeResize ? "object-fill" : "object-contain"}`} /> : showCardRecovery ? <CanvasBackgroundDownloadRecovery src={remoteContent} kind="image" hasStorageKey={hasStorageKey} variant="card" onRetryExtra={onRetryPreview} /> : hasCanvasNodeMediaSource(node) ? <LightTypePlaceholder node={node} theme={theme} overview={false} previewStatus={previewStatus} onRetryPreview={unrecorded.length ? undefined : retryPreviewAndArchive} /> : <ImageSlotStatus image={primary} />}
        {!showCardRecovery && remoteContent ? <CanvasBackgroundDownloadRecovery src={remoteContent} kind="image" hasStorageKey={hasStorageKey} variant="overlay" onRetryExtra={onRetryPreview} /> : null}
        {unrecorded.length > 0 ? <div className="absolute bottom-3 left-3 right-3 max-h-[45%] overflow-y-auto rounded-xl p-2 text-xs" style={{ background: theme.toolbar.panel, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
            <div className="mb-1 flex flex-wrap items-center gap-x-2">
                <p className="opacity-65">生成记录暂未保存，结果已暂存</p>
                {!previewUrl && previewStatus === "error" && retryPreviewAndArchive ? <button type="button" className="shrink-0 underline" onClick={(event) => { event.stopPropagation(); retryPreviewAndArchive(); }}>重试预览</button> : null}
            </div>
            <div className="flex flex-wrap gap-2">{unrecorded.map((image, index) => <button type="button" key={image.id} className="rounded px-2 py-1 underline" onClick={(event) => { event.stopPropagation(); onSetBatchPrimary?.(image.id); }}>查看结果 {index + 1}</button>)}</div>
        </div> : null}
    </div>;
}

function ImageSlotStatus({ image }: { image?: CanvasNodeImage }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const failed = image?.status === "error";
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: failed ? theme.node.text : theme.node.activeStroke }}>
            {failed ? <span className="text-xs leading-5">{image.errorDetails || t("canvas.node.failed")}</span> : <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />}
            {!failed ? <span className="text-[10px] tracking-[0.2em]">{t("canvas.node.generating")}</span> : null}
        </div>
    );
}

function ResizeHandle({ corner, onMouseDown }: { corner: ResizeCorner; onMouseDown: (event: React.MouseEvent, corner: ResizeCorner) => void }) {
    const positionClass = {
        "top-left": "-left-[14px] -top-[14px] cursor-nwse-resize",
        "top-right": "-right-[14px] -top-[14px] cursor-nesw-resize",
        "bottom-left": "-bottom-[14px] -left-[14px] cursor-nesw-resize",
        "bottom-right": "-bottom-[14px] -right-[14px] cursor-nwse-resize",
    }[corner];

    return <div data-resize-corner={corner} className={`absolute z-50 size-7 ${positionClass}`} onMouseDown={(event) => onMouseDown(event, corner)} />;
}
