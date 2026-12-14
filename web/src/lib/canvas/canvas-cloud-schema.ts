// Centralizes the runtime V1 node field and enum allowlists shared by projection and decoding.
export const CANVAS_CLOUD_NODE_TYPES = ["text", "image", "video", "audio", "group", "panorama:viewer", "scene-plan"] as const;
export const CANVAS_CLOUD_BACKGROUND_MODES = ["dots", "lines", "blank"] as const;
export const CANVAS_CLOUD_GENERATION_MODES = ["text", "image", "video", "audio"] as const;
export const CANVAS_CLOUD_GENERATION_TYPES = ["generation", "edit"] as const;
export const CANVAS_CLOUD_REASONING_EFFORTS = ["auto", "low", "medium", "high", "xhigh"] as const;
export const CANVAS_CLOUD_SAFE_STRING_FIELDS = [
    "composerContent",
    "prompt",
    "generationPrompt",
    "errorDetails",
    "model",
    "imageVariantId", "imageOutputFormat", "imageGifFrameCount", "imageGifFrameDurationMs", "optionImageGifQuality", "imageGifComplexity", "imageComplexity",
    "midjourneyPersonalization",
    "imageSwapFaceSourceId",
    "imageAspectRatio",
    "size",
    "quality",
    "background",
    "seconds",
    "vquality",
    "generateAudio",
    "watermark",
    "videoMode",
    "videoVariantId",
    "videoAspectRatio",
    "audioVoice",
    "audioFormat",
    "audioSpeed",
    "audioInstructions",
    "audioLane",
    "audioCardId",
    "audioMusicMode",
    "audioLyrics",
    "audioSubtitleEnable",
    "audioVoiceAction",
    "audioVoiceSourceMode",
    "audioVoiceSourceType",
    "audioVoiceLibraryEntryId",
    "audioCloneSampleAssetId",
    "audioVolume",
    "audioRate",
    "audioPitch",
    "audioLanguageHint",
] as const;
export const CANVAS_CLOUD_SAFE_NUMBER_FIELDS = [
    "count",
    "textCount",
    "midjourneyStylize",
    "midjourneyWeird",
    "midjourneyChaos",
    "midjourneyImageWeight",
] as const;
export const CANVAS_CLOUD_PROMPT_DOCUMENT_FIELDS = ["composerDocument", "promptDocument"] as const;

// Only ordinary scalar generation settings use this namespace. Structural
// fields, media, task identities and local UI state keep their own contracts.
const optionName = /^option[A-Z][A-Za-z0-9]{0,121}$/u;
const understoodFields = new Set<string>([...CANVAS_CLOUD_SAFE_STRING_FIELDS, ...CANVAS_CLOUD_SAFE_NUMBER_FIELDS]);
export function isCanvasOptionKey(key: string): key is `option${string}` {
    return optionName.test(key);
}
export const supportedCanvasOptions = Object.freeze([...understoodFields].filter(isCanvasOptionKey));
export function hasUnsupportedCanvasOptions(data?: object): boolean {
    return !!data && Object.keys(data).some(key => isCanvasOptionKey(key) && !understoodFields.has(key));
}
export const CANVAS_OPTION_UPDATE_MESSAGE = "这个节点使用了新版生成参数，请保存编辑并刷新使用新版后再生成。";
