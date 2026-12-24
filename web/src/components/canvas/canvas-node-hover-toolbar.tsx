import { canvasVideoTaskSaveFailed, selectedCanvasGenerationCardView } from "@/lib/canvas/canvas-generation-cards";
import { APP_LAYERS } from "@/lib/app-layers";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { App, Dropdown, Modal, Tooltip } from "antd";
import { Download, Ellipsis, FolderPlus, Info, Minus, Music2, Plus, RefreshCw, Trash2, Ungroup, Upload, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { formatBytes, getDataUrlByteSize } from "@/lib/image-utils";
import { useCopyText } from "@/hooks/use-copy-text";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "@/types/canvas";
import type { CanvasNodeToolbarItem } from "@/types/canvas-plugin";
import { CanvasImageEditMenu } from "./canvas-image-edit-menu";
import { IMAGE_QUICK_TOOLS_STORAGE_KEY, buildImageToolbarTools, defaultImageQuickToolIds, readImageQuickToolsConfig, type ImageQuickToolId } from "./canvas-image-toolbar-tools";
import { useCanvasCompactLayout } from "./use-canvas-compact-layout";
import { useCanvasSoftKeyboardOpen } from "./canvas-mobile-viewport";
import { useCanvasLayout } from "./canvas-layout-context";
import { partitionCanvasTouchTools } from "./canvas-touch-chrome";
import type { CanvasNodeArrangement } from "@/lib/canvas/canvas-node-arrangement";
import { CanvasArrangementMenu } from "./canvas-arrangement-menu";
import { CanvasGroupColorMenu } from "./canvas-group-color-menu";
import type { CanvasGroupColor } from "@/types/canvas";

const HOVER_TOOLBAR_EDGE = 12;
const DEFAULT_HOVER_TOOLBAR_WIDTH = 420;
const DEFAULT_HOVER_TOOLBAR_HEIGHT = 48;

export function getCanvasNodeHoverToolbarPosition({
    nodeCentre,
    nodeTop,
    scale,
    toolbarWidth = DEFAULT_HOVER_TOOLBAR_WIDTH,
    toolbarHeight = DEFAULT_HOVER_TOOLBAR_HEIGHT,
    viewportSize,
}: {
    nodeCentre: number;
    nodeTop: number;
    scale: number;
    toolbarWidth?: number;
    toolbarHeight?: number;
    viewportSize?: { width: number; height: number };
}) {
    const rawTop = nodeTop - 32 * scale - 8;
    if (!viewportSize || viewportSize.width <= 0 || viewportSize.height <= 0) {
        return { left: nodeCentre, top: rawTop };
    }
    const clampedWidth = Math.min(Math.max(0, toolbarWidth), Math.max(0, viewportSize.width - HOVER_TOOLBAR_EDGE * 2));
    const minLeft = Math.min(viewportSize.width / 2, clampedWidth / 2 + HOVER_TOOLBAR_EDGE);
    const maxLeft = Math.max(minLeft, viewportSize.width - clampedWidth / 2 - HOVER_TOOLBAR_EDGE);
    const effectiveHeight = Math.max(0, toolbarHeight);
    const minTop = Math.min(viewportSize.height - HOVER_TOOLBAR_EDGE, effectiveHeight + HOVER_TOOLBAR_EDGE);
    const maxTop = Math.max(minTop, viewportSize.height - HOVER_TOOLBAR_EDGE);
    return {
        left: Math.max(minLeft, Math.min(nodeCentre, maxLeft)),
        top: Math.max(minTop, Math.min(rawTop, maxTop)),
    };
}

type CanvasNodeHoverToolbarProps = {
    node: CanvasNodeData | null;
    viewport: ViewportTransform;
    viewportSize?: { width: number; height: number };
    onDecreaseFont: (node: CanvasNodeData) => void;
    onIncreaseFont: (node: CanvasNodeData) => void;
    onUpload: (node: CanvasNodeData) => void;
    onUploadReference?: (node: CanvasNodeData) => void;
    onDownload: (node: CanvasNodeData) => void;
    canDownload?: boolean;
    downloadingNodeIds?: ReadonlySet<string>;
    onSaveAsset: (node: CanvasNodeData) => void;
    onMaskEdit: (node: CanvasNodeData) => void;
    onAnnotate: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onSplit: (node: CanvasNodeData) => void;
    onUpscale: (node: CanvasNodeData) => void;
    onSuperResolve: (node: CanvasNodeData) => void;
    onAngle: (node: CanvasNodeData) => void;
    onViewImage: (node: CanvasNodeData) => void;
    onReversePrompt: (node: CanvasNodeData) => void;
    onRetry: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    onDelete: (node: CanvasNodeData) => void;
    onUngroup?: (node: CanvasNodeData) => void;
    onArrangeGroup?: (node: CanvasNodeData, arrangement: CanvasNodeArrangement) => void;
    onGroupColorPreview?: (node: CanvasNodeData, color: CanvasGroupColor) => void;
    onGroupColorSessionStart?: () => void;
    onGroupColorSessionEnd?: () => void;
    extraTools?: CanvasNodeToolbarItem[];
};

type ToolbarTool = {
    id: string;
    title: string;
    label: string;
    icon: ReactNode;
    onClick: () => void;
    active?: boolean;
    danger?: boolean;
    disabled?: boolean;
};

export function CanvasNodeHoverToolbar({
    node,
    viewport,
    viewportSize,
    onDecreaseFont,
    onIncreaseFont,
    onUpload,
    onUploadReference,
    onDownload,
    canDownload = false,
    downloadingNodeIds,
    onSaveAsset,
    onMaskEdit,
    onAnnotate,
    onCrop,
    onSplit,
    onUpscale,
    onSuperResolve,
    onAngle,
    onViewImage,
    onReversePrompt,
    onRetry,
    onToggleFreeResize,
    onDelete,
    onUngroup,
    onArrangeGroup,
    onGroupColorPreview,
    onGroupColorSessionStart,
    onGroupColorSessionEnd,
    extraTools = [],
}: CanvasNodeHoverToolbarProps) {
    const [quickImageToolIds, setQuickImageToolIds] = useState<ImageQuickToolId[]>(defaultImageQuickToolIds);
    const [showImageToolLabels, setShowImageToolLabels] = useState(true);
    const [touchMoreOpen, setTouchMoreOpen] = useState(false);
    const toolbarRef = useRef<HTMLDivElement>(null);
    const [measuredSize, setMeasuredSize] = useState({ width: DEFAULT_HOVER_TOOLBAR_WIDTH, height: DEFAULT_HOVER_TOOLBAR_HEIGHT });
    const { message } = App.useApp();
    const { t } = useTranslation();
    const copyText = useCopyText();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const compactLayout = useCanvasCompactLayout();
    const { touch } = useCanvasLayout();
    const keyboardOpen = useCanvasSoftKeyboardOpen(compactLayout);

    useEffect(() => {
        try {
            const stored = window.localStorage.getItem(IMAGE_QUICK_TOOLS_STORAGE_KEY);
            if (!stored) return;
            const parsed = JSON.parse(stored) as unknown;
            const config = readImageQuickToolsConfig(parsed);
            setQuickImageToolIds(config.ids);
            setShowImageToolLabels(config.showLabels);
        } catch {
            window.localStorage.removeItem(IMAGE_QUICK_TOOLS_STORAGE_KEY);
        }
    }, []);

    useEffect(() => {
        setTouchMoreOpen(false);
    }, [node?.id]);

    useLayoutEffect(() => {
        const element = toolbarRef.current;
        if (!element) return;
        const measure = () => {
            const width = element.offsetWidth;
            const height = element.offsetHeight;
            if (width <= 0 || height <= 0) return;
            setMeasuredSize((current) => (current.width === width && current.height === height ? current : { width, height }));
        };
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [node?.id, touch, compactLayout, showImageToolLabels, quickImageToolIds, extraTools.length, canDownload]);

    if (!node || (compactLayout && keyboardOpen)) return null;

    const activeNode = node;
    const nodeCentre = viewport.x + (node.position.x + node.width / 2) * viewport.k;
    const nodeTop = viewport.y + node.position.y * viewport.k;
    // Keep the same node-relative vertical anchor for mouse and touch layouts, clamped inside the canvas viewport.
    const { left, top } = getCanvasNodeHoverToolbarPosition({
        nodeCentre,
        nodeTop,
        scale: viewport.k,
        toolbarWidth: measuredSize.width,
        toolbarHeight: measuredSize.height,
        viewportSize,
    });
    const isImage = node.type === CanvasNodeType.Image;
    const isVideo = node.type === CanvasNodeType.Video;
    const isAudio = node.type === CanvasNodeType.Audio;
    const isGroup = node.type === CanvasNodeType.Group;
    const isPanorama = node.type === "panorama:viewer";
    const selectedGenerationView = selectedCanvasGenerationCardView(node);
    const hasImage = isImage && !selectedGenerationView && Boolean(node.metadata?.content || node.metadata?.storageKey);
    const hasVideo = isVideo && !selectedGenerationView && Boolean(node.metadata?.content || node.metadata?.storageKey);
    const hasAudio = isAudio && Boolean(node.metadata?.content || node.metadata?.storageKey);
    const isText = node.type === CanvasNodeType.Text;
    const hasImageTask = isImage && Boolean(node.metadata?.imageTaskId);
    const hasAudioTask = isAudio && Boolean(node.metadata?.audioTaskId);
    const saveFailed = canvasVideoTaskSaveFailed(node);
    const canRetry = !saveFailed && node.metadata?.status === "error"
        && !hasImageTask
        && !hasAudioTask
        && !(isVideo && Boolean(node.metadata?.videoTaskId) && !hasVideo);
    const canQueryImageTask = hasImageTask && node.metadata?.status !== "loading";
    const canQueryVideoTask = !saveFailed && isVideo && Boolean(node.metadata?.videoTaskId) && !hasVideo && node.metadata?.status !== "loading";
    const canQueryAudioTask = hasAudioTask && !hasAudio && node.metadata?.status !== "loading";
    const copyImagePrompt = (target: CanvasNodeData) => {
        const prompt = target.metadata?.prompt?.trim();
        if (!prompt) {
            message.warning(t("canvas.nodeToolbar.noPrompt"));
            return;
        }
        copyText(prompt, t("common.promptCopied"));
    };
    const imageTools = buildImageToolbarTools(node, { onUpload, onToggleFreeResize, onMaskEdit, onAnnotate, onCrop, onSplit, onUpscale, onSuperResolve, onAngle, onViewImage, onCopyPrompt: copyImagePrompt, onReversePrompt });
    const downloadTool: ToolbarTool[] = canDownload ? [{
        id: "download",
        title: t(isGroup ? "canvas.nodeToolbar.batchDownloadTitle" : hasAudio ? "canvas.nodeToolbar.downloadAudio" : hasVideo ? "canvas.nodeToolbar.downloadVideo" : isPanorama ? "common.download" : "canvas.nodeToolbar.downloadImage"),
        label: downloadingNodeIds?.has(node.id) ? "准备下载中…" : t(isGroup ? "canvas.nodeToolbar.batchDownload" : "common.download"),
        disabled: downloadingNodeIds?.has(node.id),
        icon: <Download className="size-4" />,
        onClick: () => onDownload(node),
    }] : [];

    const baseToolbarTools: ToolbarTool[] = [
        ...(isGroup && onGroupColorPreview && onGroupColorSessionStart && onGroupColorSessionEnd ? [{ id: "groupColor", title: "组颜色", label: "", icon: null, onClick: () => {} }] : []),
        ...(isGroup && onArrangeGroup ? [{ id: "arrange", title: "排序", label: "排序", icon: <Info className="size-4" />, onClick: () => {} }] : []),
        ...(isGroup ? downloadTool : []),
        ...(node.type === CanvasNodeType.Group && onUngroup ? [{ id: "ungroup", title: t("canvas.nodeToolbar.ungroupTitle"), label: t("canvas.nodeToolbar.ungroup"), icon: <Ungroup className="size-4" />, onClick: () => onUngroup(node) }] : []),
        ...(!isText ? [{ id: "delete", title: t("canvas.nodeToolbar.removeTitle"), label: t("common.delete"), icon: <Trash2 className="size-4" />, onClick: () => onDelete(node), danger: true }] : []),
    ];
    const nodeToolbarTools: ToolbarTool[] = [
        ...(canQueryImageTask ? [{ id: "queryImageTask", title: "继续查询原图片任务，不会重新生成", label: "继续查询", icon: <RefreshCw className="size-4" />, onClick: () => onRetry(node) }] : []),
        ...(canQueryVideoTask ? [{ id: "queryVideoTask", title: t("canvas.nodeToolbar.queryVideoTaskTitle"), label: t("canvas.nodeToolbar.queryVideoTask"), icon: <RefreshCw className="size-4" />, onClick: () => onRetry(node) }] : []),
        ...(canQueryAudioTask ? [{ id: "queryAudioTask", title: "继续查询原音频任务，不会重新生成", label: "继续查询", icon: <RefreshCw className="size-4" />, onClick: () => onRetry(node) }] : []),
        ...(canRetry ? [{ id: "retry", title: t("canvas.nodeToolbar.retryTitle"), label: t("canvas.node.retry"), icon: <RefreshCw className="size-4" />, onClick: () => onRetry(node) }] : []),
        ...(hasImage || hasVideo || hasAudio || isText ? [{ id: "saveAsset", title: t("common.addToAssets"), label: t("canvas.nodeToolbar.saveAsset"), icon: <FolderPlus className="size-4" />, onClick: () => onSaveAsset(node) }] : []),
        ...(!isGroup && !isPanorama ? downloadTool : []),
        ...(isText ? [{ id: "decreaseFont", title: t("canvas.nodeToolbar.decreaseFont"), label: t("canvas.nodeToolbar.zoomOut"), icon: <Minus className="size-4" />, onClick: () => onDecreaseFont(node) }] : []),
        ...(isText ? [{ id: "increaseFont", title: t("canvas.nodeToolbar.increaseFont"), label: t("canvas.nodeToolbar.zoomIn"), icon: <Plus className="size-4" />, onClick: () => onIncreaseFont(node) }] : []),
        ...(isImage && !hasImage && !onUploadReference ? [{ id: "uploadImage", title: t("canvas.nodeToolbar.uploadImage"), label: t("canvas.nodeToolbar.uploadImage"), icon: <Upload className="size-4" />, onClick: () => onUpload(node) }] : []),
        ...(isVideo ? [{ id: "uploadVideo", title: t(hasVideo ? "canvas.nodeToolbar.replaceVideo" : "canvas.nodeToolbar.uploadVideo"), label: t(hasVideo ? "canvas.nodeToolbar.replaceVideo" : "canvas.nodeToolbar.uploadVideo"), icon: <Video className="size-4" />, onClick: () => onUpload(node) }] : []),
        ...(isAudio ? [{ id: "uploadAudio", title: t(hasAudio ? "canvas.nodeToolbar.replaceAudio" : "canvas.nodeToolbar.uploadAudio"), label: t(hasAudio ? "canvas.nodeToolbar.replaceAudio" : "canvas.nodeToolbar.uploadAudio"), icon: <Music2 className="size-4" />, onClick: () => onUpload(node) }] : []),
        ...(hasImage ? imageTools.map((tool) => ({ id: tool.id, title: tool.title, label: tool.label, icon: tool.icon, active: tool.active, onClick: tool.onClick })) : []),
    ];
    const alwaysVisibleImageTaskTools: ToolbarTool[] = [
        ...nodeToolbarTools.filter((tool) => tool.id === "queryImageTask"),
    ];
    const configurableImageToolbarTools = [...baseToolbarTools, ...nodeToolbarTools].filter((tool) => tool.id !== "queryImageTask");
    const groupToolbarTools: ToolbarTool[] = isGroup ? [...baseToolbarTools.filter((tool) => tool.id !== "delete"), ...nodeToolbarTools, ...extraTools, ...baseToolbarTools.filter((tool) => tool.id === "delete")] : [];
    const rawToolbarTools: ToolbarTool[] = isGroup ? groupToolbarTools : hasImage ? [...alwaysVisibleImageTaskTools, ...quickImageToolIds.flatMap((id) => configurableImageToolbarTools.filter((tool) => tool.id === id))] : [...baseToolbarTools, ...nodeToolbarTools, ...extraTools, ...(isPanorama ? downloadTool : [])];
    const editIds = new Set(["maskEdit", "annotate", "crop", "split"]);
    const toolbarTools = hasImage ? rawToolbarTools.filter(tool => !editIds.has(tool.id)) : rawToolbarTools;
    if (onUploadReference) toolbarTools.unshift({ id: "uploadReference", title: "上传参考", label: "上传参考", icon: <Upload className="size-4" />, onClick: () => onUploadReference(node) });
    if (hasImage) toolbarTools.splice(Math.min(1, toolbarTools.length), 0, { id: "imageEdit", title: "图像编辑", label: "图像编辑", icon: null, onClick: () => {} });
    const preferredTouchToolIds = isGroup
        ? ["groupColor", "arrange", "download"]
        : hasImage
          ? []
          : ["addToConversation", "queryImageTask", "queryVideoTask", "queryAudioTask", "retry", "editVideo", "saveAsset", "download", "uploadImage", "uploadVideo", "uploadAudio"];
    const touchPartition = partitionCanvasTouchTools(toolbarTools, touch && !hasImage, preferredTouchToolIds, 3);
    const visibleToolbarTools = touchPartition.primary;
    const touchMoreItems = [
        ...touchPartition.more.map((tool) => ({ key: tool.id, label: tool.label, icon: tool.icon, danger: tool.danger, disabled: tool.disabled })),
    ];
    return (
        <>
            <div
                ref={toolbarRef}
                data-canvas-node-hover-toolbar
                className={`hide-scrollbar absolute flex max-w-[calc(100%-24px)] -translate-x-1/2 -translate-y-full items-center overflow-x-auto overflow-y-hidden rounded-[18px] border text-[15px] shadow-[0_8px_28px_rgba(15,23,42,.12)] ${touch ? "h-[46px] " : compactLayout ? "h-14 border-black/10 bg-white text-[#242529]" : "h-12 border-black/10 bg-white text-[#242529]"}`}
                style={{ left, top, zIndex: APP_LAYERS.selection, ...(touch ? { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text } : {}) }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
            >
                {visibleToolbarTools.map((tool) => tool.id === "groupColor" && isGroup && onGroupColorPreview && onGroupColorSessionStart && onGroupColorSessionEnd ? (
                    <CanvasGroupColorMenu
                        key={tool.id}
                        nodeId={node.id}
                        value={node.metadata?.groupColor}
                        onSessionStart={onGroupColorSessionStart}
                        onPreview={(color) => onGroupColorPreview(node, color)}
                        onSessionEnd={onGroupColorSessionEnd}
                    />
                ) : tool.id === "arrange" && isGroup && onArrangeGroup ? (
                    <CanvasArrangementMenu key={tool.id} onArrange={(arrangement) => onArrangeGroup(node, arrangement)} />
                ) : tool.id === "imageEdit" ? <CanvasImageEditMenu key={tool.id} actions={imageTools} /> : (
                    <ToolbarAction key={tool.id} {...tool} compact={compactLayout || touch} touch={touch} showLabel={!touch && (tool.id === "queryImageTask" || (isImage ? showImageToolLabels : true))} />
                ))}
                {touch && touchMoreItems.length ? (
                    <Dropdown
                        open={touchMoreOpen}
                        trigger={["click"]}
                        placement="bottomRight"
                        onOpenChange={(open) => {
                            setTouchMoreOpen(open);
                        }}
                        menu={{
                            items: touchMoreItems,
                            onClick: ({ key }) => {
                                touchPartition.more.find((tool) => tool.id === key)?.onClick();
                                setTouchMoreOpen(false);
                            },
                        }}
                    >
                        <button type="button" aria-label={t("canvas.imageTools.more")} className="grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10">
                            <Ellipsis className="size-4" />
                        </button>
                    </Dropdown>
                ) : null}
            </div>
        </>
    );
}

export function CanvasNodeInfoModal({ node, open, onClose }: { node: CanvasNodeData | null; open: boolean; onClose: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { t } = useTranslation();
    const imageBytes = node?.type === CanvasNodeType.Image
        ? (node.metadata?.bytes || (node.metadata?.content ? getDataUrlByteSize(node.metadata.content) : 0))
        : (node?.metadata?.bytes || 0);
    const batchCount = node?.type === CanvasNodeType.Image ? node.metadata?.images?.length || 0 : 0;
    return (
        <Modal className="canvas-node-info-modal" title={t("canvas.nodeToolbar.nodeInfo")} open={open && Boolean(node)} centered footer={null} onCancel={onClose}>
            {node ? (
                <div className="h-[56vh] min-h-[360px] select-text text-sm" data-canvas-shortcuts-ignore>
                    <div className="thin-scrollbar h-full space-y-3 overflow-auto pr-1">
                        <InfoRow label="ID" value={node.id} />
                        <InfoRow label={t("canvas.nodeToolbar.name")} value={node.title || t("canvas.node.untitled")} />
                        <InfoRow label={t("canvas.nodeToolbar.type")} value={node.type === CanvasNodeType.Group ? t("canvas.node.group") : [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text].includes(node.type as CanvasNodeType) ? t(`assets.kinds.${node.type}`) : getNodeDefinition(node.type)?.title || node.type} />
                        <InfoRow label={t("canvas.nodeToolbar.size")} value={`${Math.round(node.width)} x ${Math.round(node.height)}`} />
                        <InfoRow label={t("canvas.nodeToolbar.position")} value={`${Math.round(node.position.x)}, ${Math.round(node.position.y)}`} />
                        <InfoRow label={t("canvas.nodeToolbar.status")} value={node.metadata?.status || "idle"} />
                        {batchCount > 1 ? <InfoRow label={t("canvas.nodeToolbar.imageGroup")} value={t("canvas.references.images", { count: batchCount })} /> : null}
                        {node.metadata?.prompt ? <InfoRow label={t("canvas.references.prompt")} value={node.metadata.prompt} /> : null}
                        {node.metadata?.videoTaskId ? <InfoRow label={t("canvas.nodeToolbar.videoTaskId")} value={node.metadata.videoTaskId} /> : null}
                        {node.metadata?.audioTaskId ? <InfoRow label="音频任务编号" value={node.metadata.audioTaskId} /> : null}
                        {imageBytes ? <InfoRow label={t("canvas.nodeToolbar.imageSize")} value={formatBytes(imageBytes)} /> : null}
                        {node.metadata?.errorDetails ? (
                            <div className="rounded-lg border p-3 text-red-400" style={{ borderColor: theme.node.stroke }}>
                                {node.metadata.errorDetails}
                            </div>
                        ) : null}
                    </div>
                </div>
            ) : null}
        </Modal>
    );
}

function ToolbarAction({ title, label, icon, onClick, showLabel, compact, touch, active = false, danger = false, disabled }: ToolbarTool & { showLabel: boolean; compact: boolean; touch: boolean }) {
    const hasText = showLabel && Boolean(label);
    return (
        <Tooltip title={title} placement="top" mouseEnterDelay={0.2} color="#ffffff" styles={{ root: { color: "#242529", boxShadow: "0 8px 24px rgba(15,23,42,.16)", fontSize: 13, fontWeight: 500 } }}>
            <button type="button" disabled={disabled} className={`group relative flex h-full shrink-0 items-center whitespace-nowrap px-1.5 disabled:opacity-50 ${danger ? "text-[#ef4444]" : ""}`} onClick={onClick} aria-label={title}>
                <span className={`flex ${compact ? "h-11" : "h-9"} items-center ${hasText ? "gap-2 px-2.5" : "justify-center px-2"} rounded-lg transition ${touch ? "group-hover:bg-black/5 dark:group-hover:bg-white/10" : "group-hover:bg-[#f0f0f1]"} ${active && !touch ? "bg-[#eeeeef]" : ""}`}>
                    {icon}
                    {hasText ? <span>{label}</span> : null}
                </span>
            </button>
        </Tooltip>
    );
}

function InfoRow({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-3">
            <span className="opacity-50">{label}</span>
            <span className="min-w-0 whitespace-pre-wrap break-words">{value}</span>
        </div>
    );
}
