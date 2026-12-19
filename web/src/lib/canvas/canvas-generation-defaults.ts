import { imageParameterPatch, selectAudioModelParameters, selectVideoModelParameters, videoParameterPatch, type PlatformModelParameters } from "@/lib/platform-model-parameters";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import { activeRemoteModelForDefaults } from "@/services/platform-model-directory";
import { useCanvasGenerationPreferencesStore, type CanvasGenerationPreferences } from "@/stores/canvas/use-canvas-generation-preferences-store";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasGenerationMode, CanvasNodeData } from "@/types/canvas";

const fields = {
    image: ["imageVariantId", "imageOutputFormat", "imageGifFrameCount", "imageGifFrameDurationMs", "optionImageGifQuality", "imageGifComplexity", "imageComplexity", "background", "imageAspectRatio", "quality", "size", "count"],
    video: ["videoVariantId", "videoAspectRatio", "videoMode", "vquality", "size", "videoSeconds", "videoGenerateAudio"],
    audio: ["audioLane", "audioCardId", "audioMusicMode", "audioVoiceAction", "audioLanguageHint"],
} as const;

/** One projection for the panel and generation. Viewing defaults never edits the
 * document, undo history or usage memory; explicit choices still own those writes.
 * Node values win, then this model's remembered values, then its first options. */
export function resolveCanvasGenerationDefaults(
    config: AiConfig,
    node: CanvasNodeData | undefined,
    mode: CanvasGenerationMode,
    options: { hasVideoInput?: boolean; model?: PlatformModelParameters; preferences?: CanvasGenerationPreferences } = {},
): AiConfig {
    if (!node || mode === "text") return config;
    const isRemote = config.channelMode === "remote";
    if (!isRemote && mode !== "image") return config;
    const model = options.model ?? (isRemote ? activeRemoteModelForDefaults(config.model, mode) : resolveLocalImageModelParameters(config, config.model));
    if (!model) return config;
    const preferences = options.preferences ?? useCanvasGenerationPreferencesStore.getState().preferences;
    const saved = preferences[isRemote ? "remote" : "local"]?.[mode]?.models?.[config.model];
    const input = { ...config };
    for (const key of fields[mode]) {
        const sourceKey = key === "videoSeconds" ? "seconds" : key === "videoGenerateAudio" ? "generateAudio" : key;
        const value = node.metadata?.[sourceKey] ?? saved?.[sourceKey];
        input[key] = value === undefined ? "" : String(value);
    }
    if (mode === "image") {
        // An existing GIF without a saved level uses its card default, independent of other nodes.
        if (node.metadata?.imageOutputFormat === "gif") input.optionImageGifQuality = node.metadata.optionImageGifQuality ?? "";
        return { ...input, ...imageParameterPatch(model, input, true) };
    }
    if (mode === "video") {
        // A previously selected input-video price row must not be replaced by
        // the text/image row before the caller has collected its references.
        const hasVideoInput = options.hasVideoInput ?? (!selectVideoModelParameters(model, input).cardId
            && Boolean(selectVideoModelParameters(model, input, { hasVideoInput: true }).cardId));
        return { ...input, ...videoParameterPatch(model, input, { repairInvalid: true, hasVideoInput }) };
    }
    const view = selectAudioModelParameters(model, input);
    if (!view.card) return input;
    return { ...input, audioLane: view.lane, audioCardId: view.card.id, audioMusicMode: view.musicMode, audioVoiceAction: view.voiceAction, audioLanguageHint: view.languageHint };
}
