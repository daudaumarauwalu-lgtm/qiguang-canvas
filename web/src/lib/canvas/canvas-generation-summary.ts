import { selectImageModelParameters, selectVideoModelParameters, type PlatformModelParameters } from "../platform-model-parameters";

// Read the same selected card as the parameter panel; summaries must not invent
// a provider version or show stale settings that the selected model rejects.
export function imageGenerationSummary(model: PlatformModelParameters | undefined, config: Parameters<typeof selectImageModelParameters>[1], fallbackVersion: string) {
    const view = selectImageModelParameters(model, config);
    if (!view.hasPublicConfig) return null;
    return {
        version: view.variants.find(item => item.id === view.variantId)?.label || (view.variantId ? "请重新选择版本" : fallbackVersion),
        resolution: view.outputFormat === "gif" ? `GIF · ${view.gifFrameCount} 帧` : view.resolutions.find(item => item.value === view.size)?.label || view.size || "—",
        count: Number.isFinite(Number(view.count)) && Number(view.count) > 0 ? Number(view.count) : "未选择",
    };
}

export function videoGenerationSummary(model: PlatformModelParameters | undefined, config: Parameters<typeof selectVideoModelParameters>[1], fallbackVersion: string, durationLabel: (value: string) => string = (value) => `${value}s`) {
    const view = selectVideoModelParameters(model, config);
    if (!view.hasPublicConfig) return null;
    return [
        config.videoVariantId ? view.variants.find(item => item.id === config.videoVariantId)?.label || "请重新选择版本" : view.variants.find(item => item.id === view.variantId)?.label || fallbackVersion,
        config.videoMode ? view.modes.find(item => item.value === config.videoMode)?.label || "请重新选择模式" : view.modes.find(item => item.value === view.mode)?.label || "请重新选择模式",
        view.resolution?.label || config.vquality || config.size || "—",
        view.duration ? durationLabel(view.duration) : "—",
    ].join("·");
}
