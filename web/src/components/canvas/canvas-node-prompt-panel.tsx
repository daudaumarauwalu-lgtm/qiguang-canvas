import { createPortal } from "react-dom";
import { memo, useMemo, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { CircleHelp, Maximize2, Minimize2, Settings2 } from "lucide-react";
import { App, Button, Switch, Tooltip, theme as antdTheme } from "antd";
import { useTranslation } from "react-i18next";
import styles from "./canvas-node-prompt-panel.module.css";

import { ModelPicker } from "@/components/model-picker";
import { defaultConfig, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { matchRemoteModel, resolveActiveRemoteModel } from "@/services/platform-model-directory";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import {
    canvasGenerationModelSwitchPatch,
    canvasGenerationPreferenceChannel,
    canvasGenerationPreferenceSnapshot,
    canvasGenerationVideoVariantSwitchPatch,
    canvasGenerationImageSelectionPatch,
    useCanvasGenerationPreferencesStore,
} from "@/stores/canvas/use-canvas-generation-preferences-store";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasImageAdjustmentPopover } from "./canvas-image-adjustment-popover";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasPromptChipInput, type CanvasPromptChipInputHandle, type CanvasPromptHistoryStepResult } from "./canvas-prompt-chip-input";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import { CanvasNodeType, type CanvasGenerationMode, type CanvasNodeData } from "@/types/canvas";
import type { CanvasPromptDocument } from "@/types/canvas-prompt";
import { buildCanvasMentionCandidates, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { imageOperationInputError, orderSwapFaceImages } from "@/lib/canvas/canvas-image-operation";
import { CanvasSwapFaceInputs } from "./canvas-swap-face-inputs";
import { CanvasNodeReferenceBar } from "./canvas-node-reference-bar";
import { CanvasPromptLayerContext } from "./canvas-editor-layer";
import { CanvasPromptPanelFrame } from "./canvas-prompt-panel-frame";
import { savePromptDiagnostics } from "./canvas-prompt-diagnostics";
import { useCanvasCompactLayout } from "./use-canvas-compact-layout";
import { GenerationCreditQuoteButton } from "./generation-credit-quote-button";
import { buildNodeGenerationContext } from "./canvas-node-generation";
import { useGenerationCreditQuote, type GenerationCreditQuoteState } from "@/hooks/use-generation-credit-quote";
import { useReferenceVideoQuoteInput } from "@/hooks/use-reference-video-quote-input";
import { canvasNodePromptEditPatch, canvasNodePromptProjection } from "./canvas-node-prompt-projection";
import { useCanvasLayout } from "./canvas-layout-context";
import { describeVideoParameterChanges, imageAdjustmentParameterPatch, imageParameterPatch, normalizeImageParametersForSelection, selectAudioModelParameters, selectImageModelParameters, selectVideoModelParameters } from "@/lib/platform-model-parameters";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import { resolveCanvasGenerationDefaults } from "@/lib/canvas/canvas-generation-defaults";
import { buildCanvasNodeOutboundPrompt, getCanvasPromptMetrics } from "@/lib/canvas/canvas-prompt-metrics";
import {
    buildCompatibleMaterialModelPatch,
    videoVariantMaterialModel,
    videoCardAcceptsMaterials,
    formatMaterialSelectionRejection,
    evaluateModelMaterialCompatibility,
    evaluateSelectedMaterialCompatibility,
    formatMaterialIncompatibilityTooltip,
    type CanvasMaterialCounts,
    type CanvasMaterialMode,
} from "@/lib/canvas/canvas-model-material-compatibility";

import { checkVideoMaterialSpecs, type VideoMaterialMetadata } from "@/lib/canvas/canvas-video-material-specs";
import { isAudioSourceSelection } from "@/lib/canvas/canvas-audio-source-selection";

export type CanvasNodeGenerationMode = CanvasGenerationMode;
type NodeConfigPatch = Partial<NonNullable<CanvasNodeData["metadata"]>>;
type Props = {
    mediaScope: string;
    node: CanvasNodeData;
    isRunning: boolean;
    onPromptChange: (nodeId: string, prompt: string, document?: CanvasPromptDocument) => void;
    onConfigChange: (nodeId: string, patch: NodeConfigPatch) => boolean | void;
    onDiscreteEdit?: (edit: () => void) => void;
    onGenerate: (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, document?: CanvasPromptDocument) => void;
    onHistoryStep?: (direction: "undo" | "redo", nodeId: string) => CanvasPromptHistoryStepResult;
    mentionReferences?: CanvasResourceReference[];
    getCanvasReferences?: () => CanvasResourceReference[];
    nodes: CanvasNodeData[];
    connectedNodes?: CanvasNodeData[];
    onDisconnectReference?: (fromNodeId: string, toNodeId: string) => void;
    onAddReference?: (fromNodeId: string, toNodeId: string, preparePrompt: (reference: CanvasResourceReference, target: CanvasNodeData, references: CanvasResourceReference[]) => (() => void) | null) => boolean;
    onReferenceVideoDurationsResolved?: (targetNodeId: string, durations: Array<{ nodeId: string; durationMs: number }>) => void;
    onStartReferenceSelection?: (nodeId: string) => void;
    onPasteFiles?: (nodeId: string, files: File[]) => void | Promise<void>;
    onImageSettingsOpenChange?: (open: boolean) => void;
    modeOverride?: CanvasNodeGenerationMode;
    suspended?: boolean;
    onRegisterCommit?: (commit: ((finishEditing?: boolean) => void) | null) => void;
};
export const CanvasNodePromptPanel = memo(function CanvasNodePromptPanel({ mediaScope, node, nodes, isRunning, onPromptChange, onConfigChange, onDiscreteEdit, onGenerate, onHistoryStep, mentionReferences = [], getCanvasReferences, connectedNodes = [], onDisconnectReference, onAddReference, onReferenceVideoDurationsResolved, onStartReferenceSelection, onPasteFiles, onImageSettingsOpenChange, modeOverride, suspended = false, onRegisterCommit }: Props) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const promptLayer = useContext(CanvasPromptLayerContext);
    const promptHost = promptLayer?.host ?? null;
    const compactLayout = useCanvasCompactLayout();
    const { touch } = useCanvasLayout();
    const scrollRef = useRef<HTMLDivElement>(null);
    const referenceReturnRef = useRef<{ scrollTop: number; outerScrollTop: number; range: Range | null } | null>(null);
    useLayoutEffect(() => {
        if (suspended || !referenceReturnRef.current) return;
        const saved = referenceReturnRef.current;
        referenceReturnRef.current = null;
        const scroller = scrollRef.current?.querySelector<HTMLElement>(touch ? "[contenteditable]" : "[data-canvas-prompt-content]");
        if (scroller) scroller.scrollTop = saved.scrollTop;
        if (touch && scrollRef.current) scrollRef.current.scrollTop = saved.outerScrollTop;
        if (saved.range?.startContainer.isConnected && saved.range.endContainer.isConnected) {
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(saved.range);
        }
    }, [suspended, touch]);
    const globalConfig = useEffectiveConfig();
    const platformDirectory = usePlatformModelDirectory(globalConfig.channelMode === "remote");
    const smartReferences = useCanvasPreferencesStore((state) => state.smartPromptReferences);
    const setSmartReferences = useCanvasPreferencesStore((state) => state.setSmartPromptReferences);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { token: colorToken } = antdTheme.useToken();
    const mode = modeOverride ?? defaultMode(node.type);
    // This is a derived render value, not another document/config store. Compare
    // every projected field so prompt edits retain settings, but real config
    // changes (including global channels/models) still reach their consumers.
    const selectNodeConfig = useShallow((value: CanvasNodeData) => buildNodeConfig(globalConfig, value, mode, { hasVideoInput: connectedNodes.some((source) => source.type === CanvasNodeType.Video) }));
    const config = selectNodeConfig(node);
    const { hasTextContent, editsExistingContent: isEditingExistingContent, value: sourceValue, document: sourceDocument } = canvasNodePromptProjection(node);
    const metadata = node.metadata;
    const isTaskRecovery = Boolean(
        metadata?.imageTaskId
        || metadata?.audioTaskId
        || (metadata?.videoTaskId && metadata.videoTaskProvider === "platform"),
    );
    const sourceDocumentKey = JSON.stringify(sourceDocument ?? null);
    const [prompt, setPrompt] = useState(sourceValue);
    const [promptDocument, setPromptDocument] = useState(sourceDocument);
    const [expanded, setExpanded] = useState(false);
    // Keep this node's editing session stable through blur into settings; reset on node change.
    const [editing, setEditing] = useState(false);
    const [collapsed, setCollapsed] = useState(false);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const inputRef = useRef<CanvasPromptChipInputHandle>(null);
    useLayoutEffect(() => {
        onRegisterCommit?.((finishEditing = true) => { inputRef.current?.commit(finishEditing); });
        return () => onRegisterCommit?.(null);
    }, [onRegisterCommit]);
    const pendingSubmitNodeRef = useRef<string | null>(null);
    const { references: availableReferences } = useStableAvailableReferences(mentionReferences, node.id);
    const getMentionCandidates = useCallback(
        () => buildCanvasMentionCandidates(availableReferences, getCanvasReferences?.() || [], node.id),
        [availableReferences, getCanvasReferences, node.id],
    );
    const activePlatformModel = useMemo(
        () => {
            if (config.channelMode !== "remote") return undefined;
            return matchRemoteModel(platformDirectory.models, config.model, mode) || undefined;
        },
        [config.channelMode, config.model, mode, platformDirectory.models, platformDirectory.status],
    );
    const localImageModelParameters = useMemo(
        () => mode === "image" && config.channelMode !== "remote"
            ? resolveLocalImageModelParameters(config, config.model)
            : undefined,
        [config, mode],
    );
    const effectiveImageModelParameters = activePlatformModel ?? localImageModelParameters;
    const repairLocalImage = Boolean(localImageModelParameters);
    const effectiveImageConfig = useMemo(
        () => repairLocalImage ? { ...config, ...imageParameterPatch(effectiveImageModelParameters, config, true) } : config,
        [config, effectiveImageModelParameters, repairLocalImage],
    );
    const selectedImageParameters = useMemo(
        () => mode === "image" ? selectImageModelParameters(effectiveImageModelParameters, effectiveImageConfig, repairLocalImage) : null,
        [effectiveImageModelParameters, effectiveImageConfig.count, effectiveImageConfig.imageAspectRatio, effectiveImageConfig.imageVariantId, effectiveImageConfig.imageOutputFormat, effectiveImageConfig.imageGifFrameCount, effectiveImageConfig.imageGifFrameDurationMs, effectiveImageConfig.optionImageGifQuality, effectiveImageConfig.imageGifComplexity, effectiveImageConfig.imageComplexity, effectiveImageConfig.background, effectiveImageConfig.quality, effectiveImageConfig.size, mode, repairLocalImage],
    );
    const imageOperation = selectedImageParameters?.imageOperation;
    const quoteContext = useMemo(() => buildNodeGenerationContext(
        node.id,
        nodes,
        connectedNodes.map((source, index) => ({ id: `quote:${index}:${source.id}`, fromNodeId: source.id, toNodeId: node.id })),
        imageOperation ? "" : prompt,
        imageOperation ? undefined : promptDocument,
    ), [node.id, nodes, connectedNodes, prompt, promptDocument, imageOperation]);
    // Settings actions need the latest committed materials, not a new callback
    // for every geometry update. This is an event input, not another document.
    const settingsInputsRef = useRef({ nodes, connectedNodes, quoteContext });
    useLayoutEffect(() => { settingsInputsRef.current = { nodes, connectedNodes, quoteContext }; }, [nodes, connectedNodes, quoteContext]);
    const operationError = imageOperationInputError(imageOperation, quoteContext.referenceImages.length, quoteContext.referenceVideos.length, quoteContext.referenceAudios.length);
    const swapImages = imageOperation?.kind === "swapFace" ? orderSwapFaceImages(quoteContext.referenceImages, node.metadata?.imageSwapFaceSourceId) : [];
    const isVoiceDesignRequest = mode === "audio" && config.audioVoiceAction === "voice_design";
    const selectedAudioAssetCount = mode === "audio" && !isVoiceDesignRequest && config.audioVoiceSourceMode === "sample" && config.audioCloneSampleAssetId ? 1 : 0;
    const effectiveAudioReferenceCount = isVoiceDesignRequest ? 0 : quoteContext.referenceAudios.length + selectedAudioAssetCount;
    const audioSampleConflict = !isVoiceDesignRequest && selectedAudioAssetCount > 0 && quoteContext.referenceAudios.length > 0;
    const materialCounts = useMemo<CanvasMaterialCounts>(() => ({
        image: quoteContext.referenceImages.length,
        video: quoteContext.referenceVideos.length,
        audio: effectiveAudioReferenceCount,
    }), [effectiveAudioReferenceCount, quoteContext.referenceImages.length, quoteContext.referenceVideos.length]);
    const materialMode = mode === "image" || mode === "video" || mode === "audio" ? mode : null;
    const materialModelDisabledReason = useCallback((model: import("@/services/api/platform").PlatformModel) => {
        if (!materialMode || !materialCounts.image && !materialCounts.video && !materialCounts.audio) return undefined;
        const compatibility = evaluateModelMaterialCompatibility(model, materialMode, materialCounts);
        return compatibility.compatible ? undefined : formatMaterialIncompatibilityTooltip(compatibility);
    }, [materialCounts, materialMode]);
    const selectedAudioParameters = useMemo(
        () => mode === "audio" && config.channelMode === "remote" ? selectAudioModelParameters(activePlatformModel, config) : null,
        [activePlatformModel, config.audioCardId, config.audioLanguageHint, config.audioLane, config.audioVoiceAction, config.audioVoiceLibraryEntryId, config.audioVoiceSourceMode, config.audioVoiceSourceType, mode],
    );
    const imageAdjustments = useMemo(
        () => mode === "image" ? imageAdjustmentParameterPatch(effectiveImageModelParameters, effectiveImageConfig) : {},
        [effectiveImageModelParameters, effectiveImageConfig.imageAspectRatio, effectiveImageConfig.imageVariantId, effectiveImageConfig.midjourneyChaos, effectiveImageConfig.midjourneyImageWeight, effectiveImageConfig.midjourneyStylize, effectiveImageConfig.midjourneyWeird, effectiveImageConfig.size, mode],
    );
    const outboundPrompt = useMemo(() => {
        const builtinPanel = getNodeDefinition(node.type)?.useBuiltinPanel;
        return buildCanvasNodeOutboundPrompt({
            prompt: quoteContext.prompt,
            promptPrefix: builtinPanel?.writeBackToSelf && builtinPanel.mode === "image" ? builtinPanel.promptPrefix : "",
            sourceText: mode === "text" && node.type === CanvasNodeType.Text ? node.metadata?.content : "",
            formatTextEdit: (source, instruction) => t("canvas.projectPage.editTextPrompt", { source, prompt: instruction }),
        });
    }, [mode, node.metadata?.content, node.type, quoteContext.prompt, t]);
    const promptMetrics = useMemo(() => quoteContext.invalidReferences?.length ? null : getCanvasPromptMetrics({
        prompt: outboundPrompt,
        policy: selectedImageParameters?.promptTextPolicy,
        ratio: selectedImageParameters?.ratio,
        parameters: { ...imageAdjustments, midjourneyPersonalization: config.midjourneyPersonalization },
        referenceImageCount: quoteContext.referenceImages.length,
        resolutionLabel: selectedImageParameters?.resolutionLabel,
    }), [config.midjourneyPersonalization, imageAdjustments.midjourneyChaos, imageAdjustments.midjourneyImageWeight, imageAdjustments.midjourneyStylize, imageAdjustments.midjourneyWeird, quoteContext.invalidReferences?.length, quoteContext.referenceImages.length, outboundPrompt, selectedImageParameters?.promptTextPolicy, selectedImageParameters?.ratio, selectedImageParameters?.resolutionLabel]);
    const videoMetadata = useReferenceVideoQuoteInput(quoteContext.referenceVideos, mode === "video" && config.channelMode === "remote" && !isTaskRecovery);
    const selectedVideoParameters = useMemo(() => {
        if (mode !== "video" || config.channelMode !== "remote") return null;
        const platformModel = matchRemoteModel(platformDirectory.models, config.model, "video") || undefined;
        return selectVideoModelParameters(platformModel, config, { hasVideoInput: quoteContext.referenceVideos.length > 0 });
    }, [config, mode, platformDirectory.models, quoteContext.referenceVideos.length]);
    const videoEditDurationLimit = selectedVideoParameters?.mode === "videoEdit" ? selectedVideoParameters.modePolicy?.videoDurationLimit : undefined;
    const durationHydrationPayload = useMemo(() => {
        const durations = videoMetadata.resolvedDurationMilliseconds;
        if (!durations || durations.length !== quoteContext.referenceVideos.length) return "";
        const missing = quoteContext.referenceVideos.flatMap((video, index) => {
            const known = Number(video.durationMs);
            const durationMs = Number(durations[index]);
            return (!Number.isFinite(known) || known <= 0) && Number.isFinite(durationMs) && durationMs > 0
                ? [{ nodeId: video.id, durationMs }]
                : [];
        });
        return missing.length ? JSON.stringify(missing) : "";
    }, [quoteContext.referenceVideos, videoMetadata.resolvedDurationMilliseconds]);
    useEffect(() => {
        if (!durationHydrationPayload || videoEditDurationLimit?.enabled !== true || !onReferenceVideoDurationsResolved) return;
        onReferenceVideoDurationsResolved(node.id, JSON.parse(durationHydrationPayload));
    }, [durationHydrationPayload, node.id, onReferenceVideoDurationsResolved, videoEditDurationLimit?.enabled]);
    const { quote: requestedQuote, retry } = useGenerationCreditQuote({ config, mode, promptLength: Array.from(prompt).length, referenceImageCount: quoteContext.referenceImages.length, referenceAudioCount: effectiveAudioReferenceCount, ...videoMetadata.input, enabled: !operationError && !isTaskRecovery && !activePlatformModel?.locked && !videoMetadata.loading && !videoMetadata.error && !audioSampleConflict });
    const quote: GenerationCreditQuoteState = operationError ? { status: "unavailable", message: operationError } : videoMetadata.loading ? { status: "loading" } : videoMetadata.error ? { status: "unavailable", message: videoMetadata.error } : requestedQuote;
    const retryQuote = videoMetadata.error ? videoMetadata.retry : retry;
    const canGenerate = !audioSampleConflict && (isTaskRecovery || !activePlatformModel?.locked && ( config.channelMode !== "remote" || mode === "text" || quote.status === "available"));
    const [panelLayout, setPanelLayout] = useState({ width: 0, canCollapse: false });
    const revealCaret = useCallback((revealPanel = false) => {
        const editor = scrollRef.current?.querySelector('[contenteditable="true"]');
        const selection = window.getSelection();
        if (!(editor instanceof HTMLElement) || document.activeElement !== editor || !selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        if (!editor.contains(range.commonAncestorContainer)) return;
        if (revealPanel && scrollRef.current) {
            const outer = scrollRef.current;
            const bounds = outer.getBoundingClientRect();
            const editorBounds = editor.getBoundingClientRect();
            if (editorBounds.top >= bounds.bottom || editorBounds.bottom <= bounds.top) outer.scrollTop += editorBounds.top - bounds.top;
        }
        const caret = range.getBoundingClientRect();
        const bounds = editor.getBoundingClientRect();
        const visibleBottom = Math.min(bounds.bottom, (window.visualViewport?.offsetTop ?? 0) + (window.visualViewport?.height ?? window.innerHeight));
        if (visibleBottom <= bounds.top) return;
        if (!caret.height) return;
        if (caret.bottom > visibleBottom - 8) editor.scrollTop += caret.bottom - visibleBottom + 8;
        else if (caret.top < bounds.top + 8) editor.scrollTop -= bounds.top + 8 - caret.top;
    }, []);
    const handlePanelShrink = useCallback(() => {
        if (touch && expanded && !suspended) revealCaret();
    }, [touch, expanded, suspended, revealCaret]);

    const rememberExplicitSettings = useCallback(
        (patch: NodeConfigPatch) => {
            if (!changesGenerationPreference(mode, patch)) return;
            const nextConfig = configWithNodePatch(config, patch, node.metadata?.textCount);
            const snapshot = canvasGenerationPreferenceSnapshot(mode, nextConfig.model, nextConfig);
            if (!snapshot) return;
            // Preferences are optional browser convenience data. A storage failure
            // must never make the already-applied document edit fail.
            try {
                useCanvasGenerationPreferencesStore.getState().remember(canvasGenerationPreferenceChannel(config), mode, snapshot);
            } catch {
                // The current node keeps its setting; the next browser session falls back safely.
            }
        },
        [config, mode, node.metadata?.textCount],
    );
    const applyDiscreteEdit = useCallback(
        (edit: () => void) => {
            if (onDiscreteEdit) onDiscreteEdit(edit);
            else edit();
        },
        [onDiscreteEdit],
    );
    const applyNodeSettings = useCallback(
        (patch: NodeConfigPatch) => {
            let accepted = false;
            applyDiscreteEdit(() => { accepted = onConfigChange(node.id, patch) !== false; });
            return accepted;
        },
        [applyDiscreteEdit, node.id, onConfigChange],
    );
    const applyUserSettings = useCallback(
        (patch: NodeConfigPatch) => {
            if (applyNodeSettings(patch)) rememberExplicitSettings(patch);
        },
        [applyNodeSettings, rememberExplicitSettings],
    );
    const applyUserModel = useCallback(
        (model: string) => {
            const preferences = useCanvasGenerationPreferencesStore.getState().preferences;
            const platformModel = config.channelMode === "remote" && (mode === "image" || mode === "video" || mode === "audio") ? matchRemoteModel(platformDirectory.models, model, mode) || undefined : undefined;
            const localSwitchParameters = config.channelMode !== "remote" && mode === "image" ? resolveLocalImageModelParameters(config, model) : undefined;
            if (platformModel && materialMode) {
                const compatibility = evaluateModelMaterialCompatibility(platformModel, materialMode, materialCounts);
                if (!compatibility.compatible) {
                    void message.info(formatMaterialIncompatibilityTooltip(compatibility));
                    return;
                }
            }
            const basePatch = canvasGenerationModelSwitchPatch(preferences, canvasGenerationPreferenceChannel(config), mode, model, platformModel ?? localSwitchParameters);
            if (!basePatch) return;
            const materialPatch = platformModel && materialMode
                ? buildCompatibleMaterialModelPatch(platformModel, materialMode, materialCounts, configWithNodePatch(config, basePatch))
                : null;
            if (platformModel && materialMode && !materialPatch) return;
            const patch = { ...basePatch, ...(materialPatch || {}), ...(mode === "audio" ? { audioCloneSampleAssetId: "", audioCloneConsentConfirmed: "false" } : {}) };
            // A model switch replaces all compatible parameters in one node edit,
            // so a prior model cannot leak back through global fallbacks.
            applyDiscreteEdit(() => onConfigChange(node.id, patch));
            rememberExplicitSettings(patch);
        },
        [applyDiscreteEdit, config, materialCounts, materialMode, message, mode, node.id, onConfigChange, platformDirectory.models, rememberExplicitSettings],
    );
    const applyUserImageVariant = useCallback(
        (imageVariantId: string) => {
            const platformModel = config.channelMode === "remote" ? matchRemoteModel(platformDirectory.models, config.model, "image") || undefined : undefined;
            const parameterModel = platformModel ?? (config.channelMode !== "remote" ? resolveLocalImageModelParameters(config, config.model) : undefined);
            rememberExplicitSettings({ imageVariantId: config.imageVariantId });
            const remembered = canvasGenerationImageSelectionPatch(useCanvasGenerationPreferencesStore.getState().preferences, canvasGenerationPreferenceChannel(config), config.model, imageVariantId, undefined, parameterModel);
            const corrected = remembered ? { ...remembered, count: String(remembered.count || 1) } : normalizeImageParametersForSelection(parameterModel, { ...config, imageVariantId });
            if (!corrected) {
                void message.info("当前版本暂不可用，请选择其他版本");
                return;
            }
            if (platformModel && materialMode === "image") {
                const operation = selectImageModelParameters(platformModel, { ...config, ...corrected }).imageOperation;
                if (operation) {
                    const { nodes, connectedNodes } = settingsInputsRef.current;
                    const input = buildNodeGenerationContext(node.id, nodes, connectedNodes.map((source, index) => ({ id: `operation:${index}`, fromNodeId: source.id, toNodeId: node.id })), "");
                    const error = imageOperationInputError(operation, input.referenceImages.length, input.referenceVideos.length, input.referenceAudios.length, true);
                    if (error) { void message.info(`${error}，请先移除多余素材再切换`); return; }
                }
                const compatibility = evaluateSelectedMaterialCompatibility(platformModel, "image", materialCounts, { ...config, ...corrected });
                if (!operation && !compatibility.compatible) {
                    void message.info(formatMaterialIncompatibilityTooltip(compatibility));
                    return;
                }
            }
            applyUserSettings({ ...corrected, count: Number(corrected.count) });
            const correctedFields = ["size", "imageAspectRatio", "count", "quality"] as const;
            if (config.channelMode === "remote" && correctedFields.some((key) => String(config[key]) !== String(corrected[key]))) {
                void message.info("已按当前版本调整生成参数，请确认积分价格");
            }
        },
        [applyUserSettings, config, materialCounts, materialMode, message, node.id, platformDirectory.models, rememberExplicitSettings],
    );
    const applyUserImageOutputFormat = useCallback((format: string) => {
        rememberExplicitSettings({ imageOutputFormat: config.imageOutputFormat || 'png' });
        const patch = canvasGenerationImageSelectionPatch(useCanvasGenerationPreferencesStore.getState().preferences, canvasGenerationPreferenceChannel(config), config.model, config.imageVariantId, format, effectiveImageModelParameters);
        if (patch) applyUserSettings(patch);
    }, [config, effectiveImageModelParameters, rememberExplicitSettings, applyUserSettings]);
    const applyUserVideoVariant = useCallback(
        (videoVariantId: string) => {
            // An imported node may never have written browser preferences yet.
            // Remember the departing version before replacing its active values.
            rememberExplicitSettings({ videoVariantId: config.videoVariantId });
            const preferences = useCanvasGenerationPreferencesStore.getState().preferences;
            const channel = canvasGenerationPreferenceChannel(config);
            const platformModel = config.channelMode === "remote" ? matchRemoteModel(platformDirectory.models, config.model, "video") || undefined : undefined;
            if (platformModel) {
                const compatibility = evaluateModelMaterialCompatibility(videoVariantMaterialModel(platformModel, videoVariantId), "video", materialCounts);
                if (!compatibility.compatible) {
                    void message.info({ key: "canvas-video-version-switch", content: formatMaterialSelectionRejection(compatibility, materialCounts) });
                    return;
                }
            }
            const { nodes, quoteContext } = settingsInputsRef.current;
            const nodesById = new Map(nodes.map((item) => [item.id, item]));
            const materials: VideoMaterialMetadata[] = ([
                ["image", quoteContext.referenceImages], ["video", quoteContext.referenceVideos], ["audio", quoteContext.referenceAudios],
            ] as const).flatMap(([kind, references]) => references.map((reference) => {
                const metadata = nodesById.get(reference.id)?.metadata;
                return { kind, name: reference.name, format: metadata?.mimeType, sizeBytes: metadata?.bytes,
                    width: metadata?.naturalWidth, height: metadata?.naturalHeight,
                    durationSeconds: metadata?.durationMs ? metadata.durationMs / 1000 : undefined };
            }));
            let specificationFailure: string | undefined;
            const patch = canvasGenerationVideoVariantSwitchPatch(preferences, channel, config.model, videoVariantId, platformModel, {
                hasVideoInput: materialCounts.video > 0,
                acceptsCard: (card) => {
                    if (!videoCardAcceptsMaterials(card, materialCounts)) return false;
                    const result = checkVideoMaterialSpecs(card, materials);
                    if (result.message) specificationFailure ||= result.message;
                    return !result.message;
                },
            });
            if (!patch) {
                void message.info({ key: "canvas-video-version-switch", content: specificationFailure || "当前版本暂无适用于这些素材的可用参数，请选择其他版本" });
                return;
            }
            const nextConfig = configWithNodePatch(config, patch);
            const changes = describeVideoParameterChanges(config, nextConfig, platformModel);
            const cardId = selectVideoModelParameters(platformModel, nextConfig, { hasVideoInput: materialCounts.video > 0 }).cardId;
            const card = platformModel?.videoModelPublicConfig?.cards?.find((item) => item.id === cardId);
            const pendingInspection = card && checkVideoMaterialSpecs(card, materials).inspectionRequired;
            applyUserSettings(patch);
            const label = platformModel?.videoModelPublicConfig?.variantOptions?.find((item) => item.id === videoVariantId)?.label;
            if (changes.length || pendingInspection) void message.info({ key: "canvas-video-version-switch", content: `已切换${label ? `到${label}` : "版本"}${changes.length ? `：${changes.join("；")}` : ""}${pendingInspection ? "。部分素材规格将在生成前完成检查" : ""}`, duration: 6 });
        },
        [applyUserSettings, config, materialCounts, message, platformDirectory.models, rememberExplicitSettings],
    );
    const applyUserAudioSettings = useCallback((patch: NodeConfigPatch, remember: boolean) => {
        // Source changes also change connections. The page validates the complete
        // next document, rather than mixing new settings with old material counts.
        if (isAudioSourceSelection(patch)) {
            if (remember) applyUserSettings(patch);
            else applyNodeSettings(patch);
            return;
        }
        const platformModel = config.channelMode === "remote"
            ? matchRemoteModel(platformDirectory.models, config.model, "audio") || undefined
            : undefined;
        if (platformModel && materialMode === "audio") {
            const compatibility = evaluateSelectedMaterialCompatibility(platformModel, "audio", materialCounts, { ...config, ...patch });
            if (!compatibility.compatible) {
                void message.info(formatMaterialIncompatibilityTooltip(compatibility));
                return;
            }
        }
        if (remember) applyUserSettings(patch);
        else applyNodeSettings(patch);
    }, [applyNodeSettings, applyUserSettings, config, materialCounts, materialMode, message, platformDirectory.models]);

    // The document editor can replace a node without changing its id (undo,
    // restore, and Agent updates), so the compatible projection is a dependency.
    useEffect(() => {
        setPrompt(sourceValue);
        setPromptDocument(sourceDocument);
    }, [node.id, sourceDocumentKey, sourceValue]);
    useEffect(() => {
        pendingSubmitNodeRef.current = null;
        setAdvancedOpen(false);
        setCollapsed(false);
        setExpanded(false);
        setEditing(false);
    }, [node.id]);

    const updatePrompt = useCallback(
        (value: string, document?: CanvasPromptDocument) => {
            setPrompt(value);
            setPromptDocument(document);
            if (isEditingExistingContent) onConfigChange(node.id, canvasNodePromptEditPatch(node, { value, document }) as NodeConfigPatch);
            else onPromptChange(node.id, value, document);
        },
        [isEditingExistingContent, node, onConfigChange, onPromptChange],
    );
    const updatePromptDiscrete = useCallback(
        (value: string, document?: CanvasPromptDocument) => {
            applyDiscreteEdit(() => updatePrompt(value, document));
        },
        [applyDiscreteEdit, updatePrompt],
    );
    const submit = useCallback(() => {
        if (isRunning) return;
        if (imageOperation) {
            if (!canGenerate) { void message.info(operationError || "请等待积分计算完成"); return; }
            onGenerate(node.id, mode, "");
            return;
        }
        const edit = inputRef.current?.commit();
        if (!edit) {
            pendingSubmitNodeRef.current = node.id;
            return;
        }
        pendingSubmitNodeRef.current = null;
        updatePrompt(edit.value, edit.document);
        if (!canGenerate) {
            void message.info(audioSampleConflict ? "已从音频库选择声音样本，请先断开节点上连接的音频，或清除音频库选择" : quote.status === "unavailable" ? quote.message : quote.status === "loading" ? "积分计算中，请稍后再生成" : "请登录后再生成");
            return;
        }
        const text = edit.value.trim();
        if (text || isTaskRecovery) onGenerate(node.id, mode, text, edit.document);
    }, [imageOperation, operationError, audioSampleConflict, canGenerate, isRunning, isTaskRecovery, message, mode, node.id, onGenerate, quote, updatePrompt]);
    const retryPendingSubmit = useCallback(() => {
        if (pendingSubmitNodeRef.current !== node.id) return;
        queueMicrotask(() => {
            if (pendingSubmitNodeRef.current === node.id) submit();
        });
    }, [node.id, submit]);
    const insertReference = (referenceNodeId: string) => {
        const reference = availableReferences.find((item) => item.nodeId === referenceNodeId);
        if (reference) inputRef.current?.insertReference(reference);
    };
    const selectMentionReference = useCallback((reference: CanvasResourceReference, value: string, document: CanvasPromptDocument) => {
        return onAddReference?.(reference.nodeId, node.id, () => () => updatePrompt(value, document)) || false;
    }, [node.id, onAddReference, updatePrompt]);
    const replaceMentionReference = useCallback((replacementNodeId: string, preparePrompt: (reference: CanvasResourceReference, references: CanvasResourceReference[]) => (() => void) | null) => {
        return onAddReference?.(replacementNodeId, node.id, (reference, currentTarget, references) => {
            const projection = canvasNodePromptProjection(currentTarget);
            // A remote edit may have arrived before React has refreshed this panel.
            if (projection.editsExistingContent !== isEditingExistingContent || projection.value !== sourceValue || JSON.stringify(projection.document ?? null) !== sourceDocumentKey) return null;
            return preparePrompt(reference, references);
        }) || false;
    }, [isEditingExistingContent, node.id, onAddReference, sourceDocumentKey, sourceValue]);
    const onEscape = () => {
        if (touch && expanded && !advancedOpen) {
            (scrollRef.current?.querySelector('[contenteditable="true"]') as HTMLElement | null)?.blur();
            return true;
        }
        if (!advancedOpen) return false;
        setAdvancedOpen(false);
        setCollapsed(false);
        setExpanded(false);
        return true;
    };
    if (!promptHost) return null;
    return createPortal(
        <>
        <CanvasPromptPanelFrame
            key="prompt-panel"
            host={promptHost} editing={editing} node={node} expanded={expanded} collapsed={collapsed} advancedOpen={advancedOpen}
            compact={compactLayout} touch={touch} onShrink={handlePanelShrink} onLayout={setPanelLayout}
            data-canvas-node-prompt-panel
            data-canvas-no-zoom
            className="pointer-events-auto absolute flex flex-col rounded-2xl border shadow-2xl backdrop-blur"
            data-canvas-touch-prompt={touch ? expanded ? "expanded" : "preview" : undefined}
            style={{ visibility: suspended ? "hidden" : undefined, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, touchAction: touch ? "pan-y" : undefined }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
            onCompositionEndCapture={retryPendingSubmit}
            onFocusCapture={(event) => { if (touch && event.target instanceof HTMLElement && event.target.isContentEditable) setEditing(true); }}
            onInputCapture={() => { if (touch) requestAnimationFrame(() => revealCaret(true)); }}
        >
            <div ref={scrollRef} data-canvas-prompt-scroll className={touch ? "thin-scrollbar min-h-0 overflow-y-auto overscroll-contain rounded-[inherit]" : "contents"}>
            <div data-canvas-prompt-content className={`thin-scrollbar flex min-h-0 flex-col ${touch ? "p-2" : "flex-1 overflow-y-auto overscroll-contain p-3"}`}>
                <div data-canvas-prompt-header className={`flex shrink-0 items-start gap-2 ${touch && expanded ? "px-3 pt-2" : ""}`}>
                    <div className="min-w-0 flex-1">
                        {(imageOperation?.kind !== "swapFace" || Boolean(operationError)) && <CanvasNodeReferenceBar
                            mediaScope={mediaScope}
                            nodeId={node.id}
                            nodes={nodes}
                            connectedNodes={connectedNodes}
                            references={availableReferences}
                            onDisconnect={onDisconnectReference}
                            onStartSelection={(nodeId) => {
                                const selection = window.getSelection();
                                const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
                                referenceReturnRef.current = { outerScrollTop: scrollRef.current?.scrollTop || 0, scrollTop: scrollRef.current?.querySelector<HTMLElement>(touch ? "[contenteditable]" : "[data-canvas-prompt-content]")?.scrollTop || 0, range: range && scrollRef.current?.contains(range.commonAncestorContainer) ? range.cloneRange() : null };
                                onStartReferenceSelection?.(nodeId);
                            }}
                            onInsertReference={insertReference}
                        />}
                    </div>
                    {(touch || panelLayout.canCollapse) && <Tooltip title={t((touch ? expanded : !collapsed) ? "canvas.promptPanel.collapseEditor" : "canvas.promptPanel.expandEditor")}>
                        <Button
                            type="text"
                            data-canvas-prompt-size-toggle
                            className="!mt-0.5 !h-8 !w-8 !min-w-8 shrink-0 !rounded-full !bg-transparent !p-0"
                            style={{ color: theme.node.text }}
                            icon={(touch ? expanded : !collapsed) ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => { if (touch) setExpanded((value) => !value); else setCollapsed((value) => !value); }}
                            aria-label={t((touch ? expanded : !collapsed) ? "canvas.promptPanel.collapseEditor" : "canvas.promptPanel.expandEditor")}
                        />
                    </Tooltip>}
                </div>
                {imageOperation?.kind === "swapFace" ? <CanvasSwapFaceInputs mediaScope={mediaScope} nodeId={node.id} images={swapImages} nodes={nodes} connectedNodes={connectedNodes} onSelect={onStartReferenceSelection} onDisconnect={onDisconnectReference} onSwap={() => swapImages[1] && applyDiscreteEdit(() => onConfigChange(node.id, { imageSwapFaceSourceId: swapImages[1].id }))} /> : imageOperation?.kind === "blend" ? (
                    <div data-canvas-blend-input className="relative grid min-h-28 place-items-center overflow-hidden rounded-xl">
                        <div aria-hidden="true" className="pointer-events-none absolute inset-0 select-none p-3 opacity-25 blur-sm">{prompt || "融图"}</div>
                        <div role="status" className="relative px-4 text-center text-sm">请上传或连线其他图片进行融图<span className="mt-2 block text-xs opacity-60">已选择 {quoteContext.referenceImages.length} 张，需要 2～5 张</span></div>
                    </div>
                ) : <CanvasPromptChipInput
                    mediaScope={mediaScope}
                    ref={inputRef}
                    value={prompt}
                    document={promptDocument}
                    smartReferences={smartReferences}
                    references={availableReferences}
                    getMentionCandidates={getMentionCandidates}
                    touch={touch}
                    onChange={updatePrompt}
                    onDiscreteChange={updatePromptDiscrete}
                    onReferenceSelect={selectMentionReference}
                    onReferenceReplace={replaceMentionReference}
                    onEditBoundary={() => applyDiscreteEdit(() => {})}
                    onPasteFiles={onPasteFiles ? (files) => onPasteFiles(node.id, files) : undefined}
                    onEscape={onEscape}
                    onHistoryStep={onHistoryStep ? (direction) => onHistoryStep(direction, node.id) : undefined}
                    className={touch ? "thin-scrollbar h-[var(--canvas-touch-editor-height)] shrink-0 w-full cursor-text overflow-y-auto rounded-xl px-3 py-2 text-base leading-6 outline-none" : "thin-scrollbar min-h-[80px] flex-1 w-full cursor-text overflow-y-auto resize-none rounded-xl px-3 py-2 text-sm leading-5 outline-none"}
                    style={{ background: "transparent", color: theme.node.text, fontSize: "var(--canvas-prompt-font-size, 16px)", lineHeight: 1.5 }}
                    placeholder={selectedAudioParameters?.voiceAction === "voice_design" ? "描述想要设计的音色，例如：沉稳、温暖、适合纪录片旁白的男声" : t(`canvas.promptPanel.${mode === "text" && hasTextContent ? "editText" : mode}`)}
                />}
                {operationError && <div role="alert" data-canvas-image-operation-error className="py-2 text-sm">{operationError}（当前 {quoteContext.referenceImages.length} 张图片）</div>}
                {advancedOpen && !imageOperation ? (
                    <div
                        data-canvas-prompt-advanced
                        className="mt-2 shrink-0 rounded-xl border px-3 py-2"
                        style={{ borderColor: theme.toolbar.border, background: theme.toolbar.itemHover }}
                    >
                        <div className="flex items-center justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium" style={{ color: theme.node.text }}>
                                <span>智能识别引用</span>
                                <Tooltip title="输入素材编号时，自动关联当前上传或连入的图片、视频和音频。">
                                    <CircleHelp className="size-3.5 shrink-0" style={{ color: theme.node.muted }} aria-label="智能识别引用帮助" />
                                </Tooltip>
                            </div>
                            <Switch size="small" aria-label="智能识别引用" checked={smartReferences} onChange={setSmartReferences} />
                        </div>
                        <div className="mt-2 text-xs" style={{ color: theme.node.muted }}>
                            临时诊断仅在本机保留最近一分钟的尺寸和输入事件，不记录提示词正文，刷新后清空。
                            <button type="button" className="ml-2 rounded px-2 py-1 hover:bg-black/5 dark:hover:bg-white/10"
                                onMouseDown={(event) => event.preventDefault()} onClick={savePromptDiagnostics}>保存提示词诊断</button>
                        </div>
                    </div>
                ) : null}
            </div>
            <div data-canvas-prompt-footer className={`flex shrink-0 min-w-0 items-center gap-2 px-3 pb-3 ${touch ? "flex-wrap pt-1 [&_button]:!h-9 [&_.ant-btn-primary]:!min-w-16" : ""}`}>
                <div className={touch ? "contents" : `${styles.parameters} flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto`}>
                    <CanvasNodeSettings mode={mode} config={config} nodeId={node.id} textCount={node.metadata?.textCount}
                        isRunning={isRunning} compactLayout={touch || compactLayout} touch={touch}
                        onConfigChange={onConfigChange}
                        onNodeConfigChange={applyNodeSettings} onUserConfigChange={applyUserSettings} onUserModelChange={applyUserModel}
                        onUserAudioConfigChange={applyUserAudioSettings}
                        onUserImageVariantChange={applyUserImageVariant} onUserImageOutputFormatChange={applyUserImageOutputFormat} onImageSettingsOpenChange={onImageSettingsOpenChange}
                        onUserVideoVariantChange={applyUserVideoVariant}
                        hasVideoInput={quoteContext.referenceVideos.length > 0}
                        connectedAudioName={quoteContext.referenceAudios[0]?.name}
                        platformModel={activePlatformModel}
                        materialModelDisabledReason={materialModelDisabledReason} />
                </div>
                {!isTaskRecovery && !imageOperation ? (
                    <span
                        data-canvas-prompt-metrics
                        data-tone={promptMetrics?.tone || "unavailable"}
                        className="ml-auto shrink-0 whitespace-nowrap text-[10px] font-normal leading-none tabular-nums"
                        style={{ color: promptMetrics?.tone === "error" ? colorToken.colorErrorText : promptMetrics?.tone === "warning" ? colorToken.colorWarningText : theme.node.faint }}
                        aria-label={promptMetrics ? `最终提示词 ${promptMetrics.characterCount} 字，${promptMetrics.byteCount} 字节` : "最终提示词当前不可计算"}
                    >
                        {promptMetrics ? `${promptMetrics.characterCount}字 / ${promptMetrics.byteCount}字节` : "—字 / —字节"}
                    </span>
                ) : null}
                {!imageOperation && <Tooltip title="高级设置">
                    <Button
                        type="text"
                        className="!h-9 !w-9 !min-w-9 shrink-0 !rounded-full !p-0"
                        style={{ color: advancedOpen ? theme.toolbar.activeText : theme.node.text, background: advancedOpen ? theme.toolbar.activeBg : "transparent" }}
                        icon={<Settings2 className="size-3.5" />}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => setAdvancedOpen((value) => !value)}
                        aria-label="高级设置"
                    />
                </Tooltip>}
                <GenerationCreditQuoteButton quote={quote} mode={mode} isRunning={isRunning} disabled={!isTaskRecovery && ((!imageOperation && !prompt.trim()) || !canGenerate)} disabledReason={!isTaskRecovery && activePlatformModel?.locked ? "即将上架" : operationError ? operationError : !isTaskRecovery && !imageOperation && !prompt.trim() ? "请先输入提示词后再生成" : audioSampleConflict ? "音频库样本和连线音频不能同时使用" : undefined} isTaskRecovery={isTaskRecovery} onRetry={retryQuote} onGenerate={submit} className={touch ? "!h-9 !min-w-16 !px-2" : compactLayout ? "!h-11" : undefined} />
            </div>
            </div>
        </CanvasPromptPanelFrame>
        </>,
        promptHost,
    );
});

function useStableAvailableReferences(references: CanvasResourceReference[], nodeId: string) {
    const key = `${nodeId}\u0000${JSON.stringify(references)}`;
    const stable = useRef<{ key: string; references: CanvasResourceReference[] } | null>(null);
    if (stable.current?.key !== key) stable.current = { key, references: references.filter((reference) => reference.active && reference.nodeId !== nodeId) };
    return stable.current;
}
// Settings do not depend on prompt text, node position, or result pixels. Default
// memo comparison includes every callback; no stale closure is ignored.
const CanvasNodeSettings = memo(function CanvasNodeSettings({
    mode, config, nodeId, textCount, isRunning, compactLayout,
    onConfigChange, onNodeConfigChange, onUserConfigChange, onUserModelChange, onUserAudioConfigChange, onUserImageVariantChange, onUserImageOutputFormatChange,
    onImageSettingsOpenChange, onUserVideoVariantChange, touch,
    hasVideoInput, connectedAudioName, platformModel, materialModelDisabledReason,
}: {
    mode: CanvasNodeGenerationMode;
    config: AiConfig;
    nodeId: string;
    textCount: number | undefined;
    isRunning: boolean;
    compactLayout: boolean;
    onConfigChange: Props["onConfigChange"];
    onNodeConfigChange: (patch: NodeConfigPatch) => void;
    onUserConfigChange: (patch: NodeConfigPatch) => void;
    onUserModelChange: (model: string) => void;
    onUserAudioConfigChange: (patch: NodeConfigPatch, remember: boolean) => void;
    onUserImageVariantChange: (variantId: string) => void;
    onUserImageOutputFormatChange: (format: string) => void;
    onImageSettingsOpenChange: Props["onImageSettingsOpenChange"];
    onUserVideoVariantChange: (variantId: string) => void;
    touch: boolean;
    hasVideoInput: boolean;
    connectedAudioName?: string;
    platformModel?: import("@/services/api/platform").PlatformModel;
    materialModelDisabledReason?: (model: import("@/services/api/platform").PlatformModel) => string | undefined;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const common = { className: touch ? "!h-9 !min-w-24 max-w-[140px] !gap-1 !px-2 [&_.canvas-model-picker-text]:!text-xs" : "max-w-[190px]", disabled: isRunning, compact: compactLayout };
    const parameterClassName = touch ? "!h-9 !max-w-[120px] !justify-start !rounded-full !px-2 !text-xs [&_span]:truncate" : "!h-9 !max-w-full !justify-start !rounded-full !px-2.5";
    if (mode === "image")
        return (
            <>
                <ModelPicker preserveValue config={config} value={config.model} onChange={(model) => onConfigChange(nodeId, { model })} onUserChange={onUserModelChange} capability="image" optionDisabledReason={materialModelDisabledReason} {...common} />
                <CanvasImageSettingsPopover
                    key={nodeId}
                    config={config}
                    placement="topLeft"
                    buttonClassName={parameterClassName}
                    onConfigChange={(key, value) => onUserConfigChange(key === "count" ? { count: Number(value) || 1 } : { [key]: value })}
                    onImageVariantChange={onUserImageVariantChange} onImageOutputFormatChange={onUserImageOutputFormatChange}
                    onOpenChange={onImageSettingsOpenChange}
                    disabled={isRunning}
                />
                <CanvasImageAdjustmentPopover
                    key={nodeId}
                    config={config}
                    placement="topLeft"
                    buttonClassName={parameterClassName}
                    onConfigChange={(key, value) => onNodeConfigChange({ [key]: value })}
                    disabled={isRunning}
                />
            </>
        );
    if (mode === "video") {
        return (
            <>
                <ModelPicker preserveValue config={config} value={config.model} onChange={(model) => onConfigChange(nodeId, { model })} onUserChange={onUserModelChange} capability="video" optionDisabledReason={materialModelDisabledReason} {...common} />
                <CanvasVideoSettingsPopover
                    key={nodeId}
                    config={config}
                    buttonClassName={parameterClassName}
                    onConfigChange={(key, value, reason = "user") => {
                        const patch = videoConfigPatch(key, value);
                        if (reason === "user") onUserConfigChange(patch);
                        else onConfigChange(nodeId, patch);
                    }}
                    onConfigPatch={(patch, reason = "user") => {
                        const nodePatch = Object.assign({}, ...Object.entries(patch).map(([key, value]) => videoConfigPatch(key as keyof AiConfig, value)));
                        if (reason === "user") onUserConfigChange(nodePatch);
                        else onConfigChange(nodeId, nodePatch);
                    }}
                    onVideoVariantChange={onUserVideoVariantChange}
                    hasVideoInput={hasVideoInput}
                    disabled={isRunning}
                />
            </>
        );
    }
    if (mode === "audio") {
        const remoteView = config.channelMode === "remote" ? selectAudioModelParameters(platformModel, config) : null;
        const isVoiceDesign = remoteView?.voiceAction === "voice_design";
        const changeAudioSetting = (key: CanvasAudioSettingKey, value: string) => {
            const patch = audioConfigPatch(key, value);
            onUserAudioConfigChange(patch, !(key === "audioInstructions" || key === "audioLyrics" || key === "audioVoice" || key === "audioCloneConsentConfirmed" || key === "audioCloneSampleAssetId"));
        };
        const patchAudioSettings = (patch: Partial<Pick<AiConfig, CanvasAudioSettingKey>>) => onUserAudioConfigChange(
            Object.assign({}, ...Object.entries(patch).map(([key, value]) => audioConfigPatch(key as CanvasAudioSettingKey, String(value)))),
            true,
        );
        return (
            <>
                <ModelPicker preserveValue config={config} value={config.model} onChange={(model) => onConfigChange(nodeId, { model })} onUserChange={onUserModelChange} capability="audio" optionDisabledReason={materialModelDisabledReason} {...common} />
                {config.channelMode === "remote" ? (
                    <>
                        <CanvasAudioSettingsPopover key={`${nodeId}:scene`} section="scene" config={config} platformModel={platformModel} buttonClassName={parameterClassName} onConfigChange={changeAudioSetting} onConfigPatch={patchAudioSettings} disabled={isRunning} />
                        {isVoiceDesign
                            ? <CanvasAudioSettingsPopover key={`${nodeId}:language`} section="language" config={config} platformModel={platformModel} buttonClassName={parameterClassName} onConfigChange={changeAudioSetting} onConfigPatch={patchAudioSettings} disabled={isRunning} />
                            : <>
                                <CanvasAudioSettingsPopover key={`${nodeId}:library`} section="library" config={config} platformModel={platformModel} connectedAudioName={connectedAudioName} buttonClassName={parameterClassName} onConfigChange={changeAudioSetting} onConfigPatch={patchAudioSettings} disabled={isRunning} />
                                <CanvasAudioSettingsPopover key={`${nodeId}:adjustment`} section="adjustment" config={config} platformModel={platformModel} buttonClassName={parameterClassName} onConfigChange={changeAudioSetting} onConfigPatch={patchAudioSettings} disabled={isRunning} />
                            </>}
                    </>
                ) : (
                    <CanvasAudioSettingsPopover key={`${nodeId}:local-audio`} config={config} platformModel={platformModel} connectedAudioName={connectedAudioName} buttonClassName={parameterClassName} onConfigChange={changeAudioSetting} onConfigPatch={patchAudioSettings} disabled={isRunning} />
                )}
            </>
        );
    }
    return (
        <>
            <ModelPicker preserveValue config={config} value={config.model} onChange={(model) => onConfigChange(nodeId, { model })} onUserChange={onUserModelChange} capability="text" {...common} />
            <CanvasTextSettingsPopover
                key={nodeId}
                config={config}
                buttonClassName={touch ? parameterClassName : undefined}
                count={textCount || 1}
                onConfigChange={(_, value) => onUserConfigChange({ reasoningEffort: value })}
                onCountChange={(textCount) => onUserConfigChange({ textCount })}
                disabled={isRunning}
            />
        </>
    );
});
function defaultMode(type: CanvasNodeData["type"]): CanvasNodeGenerationMode {
    return type === CanvasNodeType.Text ? "text" : type === CanvasNodeType.Video ? "video" : type === CanvasNodeType.Audio ? "audio" : "image";
}
export function buildNodeConfig(globalConfig: AiConfig, node: CanvasNodeData, mode: CanvasNodeGenerationMode, context: { hasVideoInput?: boolean } = {}): AiConfig {
    const nodeModel = node.metadata?.model;
    const resolved = resolveCanvasGenerationDefaults({
        ...globalConfig,
        model: globalConfig.channelMode === "remote" ? resolveActiveRemoteModel(nodeModel, mode) : resolveModelForCapability(globalConfig, nodeModel, mode),
        imageVariantId: node.metadata?.imageVariantId ?? globalConfig.imageVariantId ?? "",
        imageOutputFormat: node.metadata?.imageOutputFormat ?? globalConfig.imageOutputFormat ?? "",
        imageGifFrameCount: node.metadata?.imageGifFrameCount ?? globalConfig.imageGifFrameCount ?? "",
        imageGifFrameDurationMs: node.metadata?.imageGifFrameDurationMs ?? globalConfig.imageGifFrameDurationMs ?? "",
        optionImageGifQuality: node.metadata?.optionImageGifQuality ?? "",
        imageGifComplexity: node.metadata?.imageGifComplexity ?? globalConfig.imageGifComplexity ?? "",
        imageComplexity: node.metadata?.imageComplexity ?? globalConfig.imageComplexity ?? "",
        imageAspectRatio: node.metadata?.imageAspectRatio ?? globalConfig.imageAspectRatio ?? "",
        midjourneyPersonalization: node.metadata?.midjourneyPersonalization ?? globalConfig.midjourneyPersonalization ?? "",
        midjourneyStylize: node.metadata?.midjourneyStylize ?? globalConfig.midjourneyStylize,
        midjourneyWeird: node.metadata?.midjourneyWeird ?? globalConfig.midjourneyWeird,
        midjourneyChaos: node.metadata?.midjourneyChaos ?? globalConfig.midjourneyChaos,
        midjourneyImageWeight: node.metadata?.midjourneyImageWeight ?? globalConfig.midjourneyImageWeight,
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        size: node.metadata?.size || globalConfig.size || defaultConfig.size,
        background: node.metadata?.background ?? globalConfig.background ?? defaultConfig.background,
        videoSeconds: node.metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds,
        vquality: node.metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node.metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        videoVariantId: node.metadata?.videoVariantId ?? globalConfig.videoVariantId ?? "",
        videoAspectRatio: node.metadata?.videoAspectRatio ?? globalConfig.videoAspectRatio ?? "",
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        audioLane: node.metadata?.audioLane ?? globalConfig.audioLane ?? defaultConfig.audioLane,
        audioCardId: node.metadata?.audioCardId ?? globalConfig.audioCardId ?? defaultConfig.audioCardId,
        audioMusicMode: node.metadata?.audioMusicMode || globalConfig.audioMusicMode || defaultConfig.audioMusicMode,
        audioLyrics: node.metadata?.audioLyrics ?? globalConfig.audioLyrics ?? defaultConfig.audioLyrics,
        audioSubtitleEnable: node.metadata?.audioSubtitleEnable || globalConfig.audioSubtitleEnable || defaultConfig.audioSubtitleEnable,
        audioVoiceAction: node.metadata?.audioVoiceAction || globalConfig.audioVoiceAction || defaultConfig.audioVoiceAction,
        audioVoiceSourceMode: node.metadata?.audioVoiceSourceMode || globalConfig.audioVoiceSourceMode || defaultConfig.audioVoiceSourceMode,
        audioVoiceSourceType: node.metadata?.audioVoiceSourceType || globalConfig.audioVoiceSourceType || defaultConfig.audioVoiceSourceType,
        audioVoiceLibraryEntryId: node.metadata?.audioVoiceLibraryEntryId ?? globalConfig.audioVoiceLibraryEntryId ?? defaultConfig.audioVoiceLibraryEntryId,
        audioCloneSampleAssetId: node.metadata?.audioCloneSampleAssetId ?? globalConfig.audioCloneSampleAssetId ?? defaultConfig.audioCloneSampleAssetId,
        audioVolume: node.metadata?.audioVolume || globalConfig.audioVolume || defaultConfig.audioVolume,
        audioRate: node.metadata?.audioRate || globalConfig.audioRate || defaultConfig.audioRate,
        audioPitch: node.metadata?.audioPitch || globalConfig.audioPitch || defaultConfig.audioPitch,
        audioLanguageHint: node.metadata?.audioLanguageHint || globalConfig.audioLanguageHint || defaultConfig.audioLanguageHint,
        audioCloneConsentConfirmed: node.metadata?.audioCloneConsentConfirmed === "true" ? "true" : "false",
        count:
            mode === "image" && getNodeDefinition(node.type)?.useBuiltinPanel?.writeBackToSelf ? "1" : String(node.metadata?.count ?? ((mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count)),
    }, node, mode, context);
    return mode === "image" && getNodeDefinition(node.type)?.useBuiltinPanel?.writeBackToSelf ? { ...resolved, count: "1" } : resolved;
}
function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    return { [key]: value };
}
function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    if (key === "audioVoice") return { audioVoice: value };
    if (key === "audioFormat") return { audioFormat: value };
    if (key === "audioSpeed") return { audioSpeed: value };
    if (key === "audioLane") return { audioLane: value };
    if (key === "audioCardId") return { audioCardId: value };
    if (key === "audioMusicMode") return { audioMusicMode: value };
    if (key === "audioLyrics") return { audioLyrics: value };
    if (key === "audioSubtitleEnable") return { audioSubtitleEnable: value };
    if (key === "audioVoiceAction") return { audioVoiceAction: value };
    if (key === "audioVoiceSourceMode") return { audioVoiceSourceMode: value };
    if (key === "audioVoiceSourceType") return { audioVoiceSourceType: value };
    if (key === "audioVoiceLibraryEntryId") return { audioVoiceLibraryEntryId: value };
    if (key === "audioCloneSampleAssetId") return { audioCloneSampleAssetId: value };
    if (key === "audioVolume") return { audioVolume: value };
    if (key === "audioRate") return { audioRate: value };
    if (key === "audioPitch") return { audioPitch: value };
    if (key === "audioLanguageHint") return { audioLanguageHint: value };
    if (key === "audioCloneConsentConfirmed") return { audioCloneConsentConfirmed: value };
    return { audioInstructions: value };
}

function changesGenerationPreference(mode: CanvasGenerationMode, patch: NodeConfigPatch) {
    const keys: Record<CanvasGenerationMode, Array<keyof NodeConfigPatch>> = {
        image: ["model", "imageVariantId", "imageOutputFormat", "imageGifFrameCount", "imageGifFrameDurationMs", "optionImageGifQuality", "imageGifComplexity", "imageComplexity", "background", "imageAspectRatio", "quality", "size", "count"],
        video: ["model", "videoVariantId", "videoAspectRatio", "videoMode", "vquality", "size", "seconds", "generateAudio"],
        text: ["model", "reasoningEffort", "textCount"],
        audio: ["model", "audioVoice", "audioFormat", "audioSpeed", "audioLane", "audioCardId", "audioMusicMode", "audioLyrics", "audioSubtitleEnable", "audioVoiceAction", "audioVoiceSourceMode", "audioVoiceSourceType", "audioVoiceLibraryEntryId", "audioVolume", "audioRate", "audioPitch", "audioLanguageHint"],
    };
    return keys[mode].some((key) => patch[key] !== undefined);
}

function configWithNodePatch(config: AiConfig, patch: NodeConfigPatch, currentTextCount?: number): AiConfig & { textCount?: number } {
    return {
        ...config,
        model: patch.model ?? config.model,
        imageVariantId: patch.imageVariantId ?? config.imageVariantId,
        imageOutputFormat: patch.imageOutputFormat ?? config.imageOutputFormat,
        imageGifFrameCount: patch.imageGifFrameCount ?? config.imageGifFrameCount,
        imageGifFrameDurationMs: patch.imageGifFrameDurationMs ?? config.imageGifFrameDurationMs,
        optionImageGifQuality: patch.optionImageGifQuality ?? config.optionImageGifQuality,
        imageGifComplexity: patch.imageGifComplexity ?? config.imageGifComplexity,
        imageComplexity: patch.imageComplexity ?? config.imageComplexity,
        background: patch.background ?? config.background,
        imageAspectRatio: patch.imageAspectRatio ?? config.imageAspectRatio,
        quality: patch.quality ?? config.quality,
        size: patch.size ?? config.size,
        count: patch.count === undefined ? config.count : String(patch.count),
        videoVariantId: patch.videoVariantId ?? config.videoVariantId,
        videoAspectRatio: patch.videoAspectRatio ?? config.videoAspectRatio,
        videoMode: patch.videoMode ?? config.videoMode,
        vquality: patch.vquality ?? config.vquality,
        videoSeconds: patch.seconds ?? config.videoSeconds,
        videoGenerateAudio: patch.generateAudio ?? config.videoGenerateAudio,
        reasoningEffort: patch.reasoningEffort ?? config.reasoningEffort,
        audioVoice: patch.audioVoice ?? config.audioVoice,
        audioFormat: patch.audioFormat ?? config.audioFormat,
        audioSpeed: patch.audioSpeed ?? config.audioSpeed,
        audioLane: patch.audioLane ?? config.audioLane,
        audioCardId: patch.audioCardId ?? config.audioCardId,
        audioMusicMode: patch.audioMusicMode ?? config.audioMusicMode,
        audioLyrics: patch.audioLyrics ?? config.audioLyrics,
        audioSubtitleEnable: patch.audioSubtitleEnable ?? config.audioSubtitleEnable,
        audioVoiceAction: patch.audioVoiceAction ?? config.audioVoiceAction,
        audioVoiceSourceMode: patch.audioVoiceSourceMode ?? config.audioVoiceSourceMode,
        audioVoiceSourceType: patch.audioVoiceSourceType ?? config.audioVoiceSourceType,
        audioVoiceLibraryEntryId: patch.audioVoiceLibraryEntryId ?? config.audioVoiceLibraryEntryId,
        audioCloneSampleAssetId: patch.audioCloneSampleAssetId ?? config.audioCloneSampleAssetId,
        audioVolume: patch.audioVolume ?? config.audioVolume,
        audioRate: patch.audioRate ?? config.audioRate,
        audioPitch: patch.audioPitch ?? config.audioPitch,
        audioLanguageHint: patch.audioLanguageHint ?? config.audioLanguageHint,
        audioCloneConsentConfirmed: patch.audioCloneConsentConfirmed ?? config.audioCloneConsentConfirmed,
        textCount: patch.textCount ?? currentTextCount,
    };
}
