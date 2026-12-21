import { imageParameterPatch, type PlatformModelParameters } from "@/lib/platform-model-parameters";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import { useCanvasGenerationPreferencesStore, type CanvasGenerationPreferences } from "@/stores/canvas/use-canvas-generation-preferences-store";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasGenerationMode, CanvasNodeData } from "@/types/canvas";

const imageFields = [
    "imageVariantId",
    "imageOutputFormat",
    "imageGifFrameCount",
    "imageGifFrameDurationMs",
    "optionImageGifQuality",
    "imageGifComplexity",
    "imageComplexity",
    "background",
    "imageAspectRatio",
    "quality",
    "size",
    "count",
] as const;

/** One projection for the panel and generation. Viewing defaults never edits the
 * document, undo history or usage memory; explicit choices still own those writes.
 * Node values win, then this model's remembered values, then its first options. */
export function resolveCanvasGenerationDefaults(
    config: AiConfig,
    node: CanvasNodeData | undefined,
    mode: CanvasGenerationMode,
    options: { hasVideoInput?: boolean; model?: PlatformModelParameters; preferences?: CanvasGenerationPreferences } = {},
): AiConfig {
    if (!node || mode !== "image") return config;
    const model = options.model ?? resolveLocalImageModelParameters(config, config.model);
    if (!model) return config;
    const preferences = options.preferences ?? useCanvasGenerationPreferencesStore.getState().preferences;
    const saved = preferences.local?.image?.models?.[config.model];
    const input = { ...config };
    for (const key of imageFields) {
        const value = node.metadata?.[key] ?? saved?.[key];
        input[key] = value === undefined ? "" : String(value);
    }
    if (node.metadata?.imageOutputFormat === "gif") input.optionImageGifQuality = node.metadata.optionImageGifQuality ?? "";
    return { ...input, ...imageParameterPatch(model, input, true) };
}
