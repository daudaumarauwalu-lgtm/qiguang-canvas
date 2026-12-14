export type PlatformOption = { value: string; label: string; disabled?: boolean; tooltip?: string };

// The initial ratio follows the same visible order as the settings panel.
const aspectRatioOrder = ["adaptive", "1:1", "2:1", "4:3", "3:4", "5:4", "4:5", "3:2", "2:3", "16:9", "9:16", "21:9", "9:21"];
const aspectRatioRanks = new Map(aspectRatioOrder.map((value, index) => [value, index]));
export function displayedAspectRatioOptions<T extends { value: string }>(options: readonly T[]): T[] {
    return options.filter((item) => item.value !== "auto" && item.value !== "panorama")
        .sort((a, b) => (aspectRatioRanks.get(a.value) ?? aspectRatioOrder.length) - (aspectRatioRanks.get(b.value) ?? aspectRatioOrder.length));
}
type Variant = { id: string; label: string; description?: string; memberIds?: string[]; enabled?: boolean; locked?: boolean };
type ImageRow = { label?: string; size?: string; aspectRatios?: string[] | string; enabled?: boolean; locked?: boolean };
export type ImageReferenceImageLimit = { enabled?: boolean; maxCount?: number; formats?: string[]; maxSingleMegabytes?: number; maxTotalMegabytes?: number };
export type ImageAdjustmentParameterKey = "midjourneyStylize" | "midjourneyWeird" | "midjourneyChaos" | "midjourneyImageWeight";
export type ImageAdjustmentControl = { key: ImageAdjustmentParameterKey; label: string; tooltip?: string; min: number; max: number; step: number; defaultValue: number };
export type ImagePromptTextPolicy = { compiler: "duoyuan-midjourney-imagine-v1"; warningBytes: number; maxBytes: number; version?: string };
export type ImageOperationPolicy = { kind: "blend" | "swapFace"; minImages: number; maxImages: number };
export type ImageGifRange = { min: number; max: number; step: number; default: number };
export type ImageGifPublicConfig = { enabled: boolean; frameCount: ImageGifRange; frameDurationMs: ImageGifRange; complexity?: { values: string[]; default?: string } };
export type ImageCard = { gif?: ImageGifPublicConfig; id: string; imageOperation?: ImageOperationPolicy; enabled?: boolean; locked?: boolean; referenceImageLimit?: ImageReferenceImageLimit; variantGroupId?: string; quality?: ImageLevelControl; complexity?: ImageLevelControl; transparentBackground?: ImageBackgroundControl; adjustmentControls?: ImageAdjustmentControl[]; promptTextPolicy?: ImagePromptTextPolicy; resultsPerInvocation?: number; batchEnabled?: boolean; maxBatchSize?: number; sizePricing?: ImageRow[] };
type VideoRow = { label?: string; size?: string; aspectRatios?: string[] | string; enabled?: boolean; locked?: boolean };
type VideoBillingView = { durations?: number[]; durationMode?: string; range?: { min?: number; max?: number; step?: number }; resolutions?: VideoRow[] };
export type VideoModePolicy = { requiresVideoInput?: boolean; fixedDuration?: number; fixedAspectRatio?: string; videoDurationLimit?: { enabled?: boolean; minSeconds?: number; maxSeconds?: number } };
export type VideoMaterialLimit = { enabled?: boolean; image?: number; video?: number; audio?: number; total?: number };
export type VideoReferenceMediaLimit = Partial<Record<"image" | "video" | "audio", { formats?: string[]; maxMegabytes?: number; maxSingleMegabytes?: number; maxResolution?: string; maxFrameRate?: number; minDimension?: number; maxDimension?: number; minPixels?: number; maxPixels?: number; minAspectRatio?: number; maxAspectRatio?: number; minFrameRate?: number }>>;
export type VideoReferenceDurationLimit = { enabled?: boolean; minSeconds?: number; maxSeconds?: number; totalMaxSeconds?: number };
export type VideoCard = VideoBillingView & { id: string; enabled?: boolean; locked?: boolean; variantGroupId?: string; modes?: string[]; modeTooltips?: Record<string, string>; allowVideoInput?: boolean; videoInput?: VideoBillingView; modePolicies?: Record<string, VideoModePolicy>; audioGenerationEnabled?: boolean; materialLimit?: VideoMaterialLimit; referenceMediaLimit?: VideoReferenceMediaLimit; videoDurationLimit?: VideoReferenceDurationLimit; audioDurationLimit?: VideoReferenceDurationLimit };
export type AudioMusicMode = "adaptive" | "custom_lyrics" | "instrumental";
export type AudioVoiceAction = "speech_synthesis" | "voice_design";
export type AudioPublicCard = {
    id: string;
    enabled?: boolean;
    locked?: boolean;
    lane: "music" | "speech";
    displayName?: string;
    sceneLabel?: string;
    promptPlaceholder?: string;
    interfaceType?: string;
    music?: { supportsInstrumental?: boolean; supportsCustomLyrics?: boolean; supportsLyricsOptimizer?: boolean; defaultMode?: string; outputFormat?: string };
    speech?: {
        requiresVoiceId?: boolean;
        supportsVoiceClone?: boolean;
        supportsSubtitles?: boolean;
        defaultVoiceId?: string;
        defaultOutputFormat?: string;
        capabilities?: { speechSynthesis?: boolean; voiceDesign?: boolean; voiceClone?: boolean };
        languageSupport?: { voiceDesign?: string[]; voiceClone?: string[] };
        voiceCloneUpload?: { allowedFormats?: string[]; durationLimitEnabled?: boolean; minDurationSeconds?: number; maxDurationSeconds?: number };
    };
};

export type PlatformModelParameters = {
    id?: string;
    capabilities?: { image?: boolean; video?: boolean; audio?: boolean; batch?: boolean; maxBatchSize?: number };
    imageModelPublicConfig?: { version?: number; variantOptions?: Variant[]; cards?: ImageCard[] };
    videoModelPublicConfig?: { version?: number; variantOptions?: Variant[]; generationModes?: Array<{ key: string; label: string; tooltip?: string }>; cards?: VideoCard[] };
    audioModelPublicConfig?: { version?: number; displayName?: string; cards?: AudioPublicCard[] };
};

type ImageConfig = { imageComplexity?: string; background?: string; imageOutputFormat?: string; imageGifFrameCount?: string; imageGifFrameDurationMs?: string; optionImageGifQuality?: string; imageGifComplexity?: string; imageVariantId?: string; imageAspectRatio?: string; quality?: string; size?: string; count?: string; midjourneyPersonalization?: string; midjourneyStylize?: number; midjourneyWeird?: number; midjourneyChaos?: number; midjourneyImageWeight?: number };
type VideoConfig = { videoVariantId?: string; videoAspectRatio?: string; videoMode?: string; vquality?: string; size?: string; videoSeconds?: string; videoGenerateAudio?: string };
type AudioConfig = {
    audioLane?: string; audioCardId?: string; audioMusicMode?: string; audioLyrics?: string;
    audioVoice?: string; audioSubtitleEnable?: string; audioInstructions?: string;
    audioVoiceAction?: string; audioVoiceSourceType?: string;
    audioVoiceSourceMode?: string; audioVoiceLibraryEntryId?: string; audioCloneSampleAssetId?: string;
    audioVolume?: string; audioRate?: string; audioPitch?: string; audioLanguageHint?: string;
    audioCloneConsentConfirmed?: string;
};

export function selectAudioModelParameters(model: PlatformModelParameters | undefined, config: AudioConfig) {
    const cards = (model?.audioModelPublicConfig?.cards || []).filter(isAvailable);
    const requestedLane = config.audioLane === "music" || config.audioLane === "speech" ? config.audioLane : "";
    const requestedCardId = text(config.audioCardId);
    const card = cards.find((item) => item.id === requestedCardId && (!requestedLane || item.lane === requestedLane))
        || cards.find((item) => !requestedLane || item.lane === requestedLane)
        || cards[0];
    const lane = card?.lane || "";
    const musicModes = card?.lane === "music" ? ([
        card.music?.supportsLyricsOptimizer ? { value: "adaptive", label: "智能填词" } : null,
        card.music?.supportsCustomLyrics ? { value: "custom_lyrics", label: "自定义歌词" } : null,
        card.music?.supportsInstrumental ? { value: "instrumental", label: "纯音乐" } : null,
    ].filter(Boolean) as Array<{ value: AudioMusicMode; label: string }>) : [];
    const requestedMode = text(config.audioMusicMode) as AudioMusicMode;
    const musicMode = musicModes.some((item) => item.value === requestedMode)
        ? requestedMode
        : musicModes[0]?.value || "adaptive";
    const voiceId = text(config.audioVoice) || text(card?.speech?.defaultVoiceId);
    const isCosyVoice = isCosyVoiceCard(card);
    const voiceActions = isCosyVoice ? ([
        card?.speech?.capabilities?.speechSynthesis !== false ? { value: "speech_synthesis" as const, label: "文字转语音" } : null,
        card?.speech?.capabilities?.voiceDesign === true ? { value: "voice_design" as const, label: "音色设计" } : null,
    ].filter(Boolean) as Array<{ value: AudioVoiceAction; label: string }>) : [];
    const requestedVoiceAction = text(config.audioVoiceAction) as AudioVoiceAction;
    const voiceAction = voiceActions.some((item) => item.value === requestedVoiceAction)
        ? requestedVoiceAction
        : voiceActions[0]?.value || "speech_synthesis";
    const voiceSourceMode = config.audioVoiceSourceMode === "sample" ? "sample" : "library";
    const voiceLibraryEntryId = text(config.audioVoiceLibraryEntryId);
    const voiceSourceType = voiceSourceMode === "sample" ? "voice_clone" : text(config.audioVoiceSourceType);
    const languageCodes = supportedAudioLanguages(card, voiceAction, voiceSourceType);
    const languageOptions = languageCodes.map((value) => ({ value, label: AUDIO_LANGUAGE_LABELS[value] || value }));
    const requestedLanguage = text(config.audioLanguageHint);
    const languageHint = languageCodes.includes(requestedLanguage) ? requestedLanguage : languageCodes[0] || requestedLanguage || "zh";
    const invalidReason = !card
        ? "当前模型没有可用的音乐或配音场景"
        : isCosyVoice && !voiceActions.length
            ? "后台未开启可用的语音场景"
        : isCosyVoice && voiceAction === "speech_synthesis" && card.speech?.capabilities?.speechSynthesis === false
            ? "后台未开启语音合成"
        : isCosyVoice && voiceAction === "speech_synthesis" && voiceSourceMode === "library" && !voiceLibraryEntryId
            ? "请先从音色库选择一个音色"
        : isCosyVoice && voiceAction === "speech_synthesis" && voiceSourceMode === "sample" && config.audioCloneConsentConfirmed !== "true"
            ? "请确认你拥有声音样本的授权"
        : card.lane === "speech" && card.speech?.requiresVoiceId && (!isCosyVoice || voiceAction === "speech_synthesis") && !voiceId
            ? "请先填写音色 ID"
            : "";
    return {
        hasPublicConfig: Boolean(model?.audioModelPublicConfig),
        cards,
        card,
        lane,
        musicModes,
        musicMode,
        voiceId,
        isCosyVoice,
        voiceActions,
        voiceAction,
        voiceSourceMode,
        voiceLibraryEntryId,
        voiceSourceType,
        languageOptions,
        languageHint,
        isValid: !invalidReason,
        invalidReason,
    };
}

export function audioPlatformParameters(model: PlatformModelParameters | undefined, config: AudioConfig) {
    const view = selectAudioModelParameters(model, config);
    if (!view.card || !view.isValid) throw new Error(view.invalidReason || "当前音频参数不可用");
    if (view.card.lane === "music") {
        return {
            audioLane: "music",
            audioCardId: view.card.id,
            musicMode: view.musicMode,
            ...(view.musicMode === "custom_lyrics" && text(config.audioLyrics) ? { lyrics: text(config.audioLyrics) } : {}),
        };
    }
    if (view.isCosyVoice && view.voiceAction === "voice_design") return {
        audioLane: "speech",
        audioCardId: view.card.id,
        voiceAction: "voice_design",
        languageHint: view.languageHint,
        outputFormat: text(view.card.speech?.defaultOutputFormat) || "mp3",
    };
    if (view.isCosyVoice) return {
        audioLane: "speech",
        audioCardId: view.card.id,
        text: "",
        voiceAction: "speech_synthesis",
        voiceSourceMode: view.voiceSourceMode,
        ...(view.voiceSourceMode === "library" ? { voiceLibraryEntryId: view.voiceLibraryEntryId } : { cloneConsentConfirmed: true }),
        volume: boundedNumber(config.audioVolume, 50, 0, 100),
        rate: boundedNumber(config.audioRate, 1, 0.5, 2),
        pitch: boundedNumber(config.audioPitch, 1, 0.5, 2),
        languageHint: view.languageHint,
        ...(text(config.audioInstructions) ? { instruction: text(config.audioInstructions) } : {}),
        outputFormat: text(view.card.speech?.defaultOutputFormat) || "mp3",
    };
    return {
        audioLane: "speech",
        audioCardId: view.card.id,
        text: "",
        voiceId: view.voiceId,
        subtitleEnable: config.audioSubtitleEnable !== "false",
    };
}

const AUDIO_LANGUAGE_LABELS: Record<string, string> = {
    zh: "中文", en: "英语", fr: "法语", de: "德语", ja: "日语", ko: "韩语",
    ru: "俄语", pt: "葡萄牙语", th: "泰语", id: "印度尼西亚语", vi: "越南语",
};

function supportedAudioLanguages(card: AudioPublicCard | undefined, action: AudioVoiceAction, sourceType: string) {
    const support = card?.speech?.languageSupport;
    if (action === "voice_design") return uniqueText(support?.voiceDesign);
    if (sourceType === "voice_design") return uniqueText(support?.voiceDesign);
    // Existing library rows created before sourceType was stored are treated as cloned voices by
    // the backend too. Keep the picker on the same list instead of unnecessarily greying them out.
    return uniqueText(support?.voiceClone);
}

function uniqueText(values: string[] | undefined) {
    return [...new Set((values || []).map(text).filter(Boolean))];
}

export function isCosyVoiceCard(card: AudioPublicCard | undefined) {
    if (!card) return false;
    const identity = `${card.interfaceType || ""} ${card.displayName || ""}`.toLowerCase();
    return identity.includes("aliyun-cosyvoice") || identity.includes("cosyvoice");
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

export const standardImageLevels = ["low", "medium", "high"];
export const imageQualityLevels = [...standardImageLevels, "xhigh", "max"];
export const imageLevelLabels: Record<string, string> = { low: "低", medium: "中", high: "高", xhigh: "超高", max: "极致", auto: "自动" };
export type ImageLevelControl = { enabled?: boolean; values?: string[]; description?: string };
export type ImageBackgroundControl = { enabled?: boolean; description?: string };

export function imageControlLevels(control: ImageLevelControl | undefined, fallback = standardImageLevels) {
    return control?.enabled ? control.values ?? fallback : [];
}

function defaultImageQuality(levels: string[]) {
    return levels.includes("high") ? "high" : levels[0];
}

export const IMAGE_QUALITY_VALUES = ["high", "medium", "low"];
const qualityValues = IMAGE_QUALITY_VALUES;
export const IMAGE_COUNT_MARKS = [1, 2, 4] as const;

export function normalizeImageCount(value: unknown) {
    const count = Number(value);
    return IMAGE_COUNT_MARKS.find((mark) => mark === count) ?? IMAGE_COUNT_MARKS[0];
}

export function resolveImageGenerationCount(model: PlatformModelParameters | undefined, config: ImageConfig, requirePublicConfig = false) {
    const view = selectImageModelParameters(model, config);
    if (view.hasPublicConfig) {
        if (!view.isValid) throw new Error(view.invalidReason || "当前图像参数不可用，请选择可用选项");
        return Number(view.count);
    }
    return requirePublicConfig ? 1 : normalizeImageCount(config.count);
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}
function numberText(value: unknown) {
    return Number.isFinite(Number(value)) ? String(Number(value)) : "";
}
function ratios(row: { aspectRatios?: string[] | string }) {
    const value = row.aspectRatios;
    return Array.isArray(value)
        ? value.map(text).filter(Boolean)
        : text(value)
              .split(",")
              .map((item) => item.trim())
              .filter(Boolean);
}
function unique<T>(items: T[], key: (item: T) => string) {
    const seen = new Set<string>();
    return items.filter((item) => !seen.has(key(item)) && Boolean(seen.add(key(item))));
}
function variants(source: Variant[] | undefined) {
    return (source || []).filter((item) => text(item?.id)).map((item) => ({ id: text(item.id), label: text(item.label) || "未命名版本", ...(text(item.description) ? { description: text(item.description) } : {}), memberIds: Array.isArray(item.memberIds) ? item.memberIds.map(text).filter(Boolean) : [], enabled: item.enabled !== false, locked: item.locked === true }));
}
function option(value: unknown, label?: unknown, disabled = false): PlatformOption | null {
    const normalized = text(value);
    return normalized ? { value: normalized, label: text(label) || normalized, ...(disabled ? { disabled: true } : {}) } : null;
}
function matchingVariant<T extends { id: string; variantGroupId?: string }>(cards: T[], selected: string, availableVariants: Variant[]) {
    const hasVariants = availableVariants.length > 0;
    if (!hasVariants) return cards;
    const memberIds = availableVariants.find((item) => item.id === selected)?.memberIds || [];
    return cards.filter((card) => text(card.variantGroupId) === selected || memberIds.includes(card.id));
}
function isVariantAvailable(variant: Variant) {
    return variant.enabled !== false && variant.locked !== true;
}
function belongsToUnlockedVariant<T extends { id: string; variantGroupId?: string }>(card: T, availableVariants: Variant[]) {
    if (!availableVariants.length) return true;
    return availableVariants.some((variant) => isVariantAvailable(variant) && matchingVariant([card], variant.id, availableVariants).length > 0);
}
function unlockedVariantCards<T extends { id: string; variantGroupId?: string }>(cards: T[], selected: string, availableVariants: Variant[]) {
    if (availableVariants.find((variant) => variant.id === selected && !isVariantAvailable(variant))) return [];
    return matchingVariant(cards, selected, availableVariants);
}
function isAvailable(item: { enabled?: boolean; locked?: boolean }) {
    return item.enabled !== false && item.locked !== true;
}
function imageRows(card: ImageCard, includeUnavailable = false) {
    return (card.sizePricing || []).filter((row) => includeUnavailable || isAvailable(row));
}
function videoView(card: VideoCard, useVideoInput = false): VideoBillingView {
    return useVideoInput && card.videoInput ? card.videoInput : card;
}
function videoRows(card: VideoCard, includeUnavailable = false, useVideoInput = false) {
    return (videoView(card, useVideoInput).resolutions || []).filter((row) => includeUnavailable || isAvailable(row));
}
function isImageCardAvailable(card: ImageCard) {
    return isAvailable(card) && imageRows(card).some((row) => Boolean(text(row.size) || text(row.label)));
}
function isVideoCardAvailable(card: VideoCard) {
    const hasUsableView = (useVideoInput: boolean) => Boolean(videoDurations(card, useVideoInput).length)
        && videoRows(card, false, useVideoInput).some((row) => Boolean(text(row.label) && (text(row.size) || text(row.label))));
    return isAvailable(card) && Boolean(card.modes?.length) && (hasUsableView(false) || hasUsableView(true));
}
function first<T>(items: T[]) {
    return items[0];
}
function isBlank(value: unknown) {
    return text(typeof value === "number" ? String(value) : value) === "";
}
function configValue(value: unknown) {
    return text(typeof value === "number" ? String(value) : value);
}
function imageCountMarks(card: ImageCard | undefined) {
    const maximum = card?.batchEnabled === true ? Math.max(1, Math.floor(Number(card.maxBatchSize) || 1)) : 1;
    const marks = IMAGE_COUNT_MARKS.filter((mark) => mark <= maximum);
    return marks.length ? [...marks] : [1];
}
function invalidReason(hasPublicConfig: boolean, valid: boolean, available: boolean) {
    if (!hasPublicConfig || valid) return undefined;
    return available ? "当前参数组合不可用，请选择可用选项" : "当前模型没有可用参数";
}
function videoDurations(card: VideoCard, useVideoInput = false) {
    const view = videoView(card, useVideoInput);
    if (view.durationMode === "range" && view.range) {
        const min = Math.max(1, Math.floor(Number(view.range.min) || 0));
        const max = Math.floor(Number(view.range.max) || 0);
        const step = Math.max(1, Math.floor(Number(view.range.step) || 1));
        const values: string[] = [];
        for (let value = min; value <= max; value += step) values.push(String(value));
        return values;
    }
    return (view.durations || []).map(numberText).filter(Boolean);
}

export function selectImageModelParameters(model: PlatformModelParameters | undefined, config: ImageConfig, repairInvalid = false) {
    const publicConfig = model?.imageModelPublicConfig;
    const hasPublicConfig = Boolean(publicConfig?.cards?.length);
    const availableVariants = variants(publicConfig?.variantOptions);
    const allCards = (publicConfig?.cards || []).filter((card) => card && text(card.id));
    const validCards = allCards.filter(isImageCardAvailable).filter((card) => belongsToUnlockedVariant(card, availableVariants));
    const recoveryVariant = availableVariants.find((variant) => isVariantAvailable(variant) && validCards.some((card) => matchingVariant([card], variant.id, availableVariants).length > 0))?.id || "";
    const configuredVariant = configValue(config.imageVariantId);
    const variantId = configuredVariant && (!repairInvalid || availableVariants.some((variant) => variant.id === configuredVariant && isVariantAvailable(variant) && matchingVariant(validCards, variant.id, availableVariants).length)) ? configuredVariant : recoveryVariant;
    const variantCards = matchingVariant(allCards, variantId, availableVariants);
    const validVariantCards = unlockedVariantCards(validCards, variantId, availableVariants);
    const recoveryCard = first(validVariantCards) || first(validCards);
    const variantOptions = availableVariants.map((variant) => {
        const enabled = isVariantAvailable(variant) && matchingVariant(validCards, variant.id, availableVariants).length > 0;
        return { ...variant, ...(enabled ? {} : { disabled: true }) };
    });
    const gifCards = validVariantCards.filter(card => card.gif?.enabled && validImageGifRange(card.gif.frameCount) && validImageGifRange(card.gif.frameDurationMs));
    const gifCard = gifCards.length === 1 ? gifCards[0] : undefined;
    const gif = gifCard?.gif;
    const outputFormat = config.imageOutputFormat === "gif" && gif ? "gif" : "png";
    if (outputFormat === "gif" && gif && gifCard) {
        const gifFrameCount = imageGifRangeValue(config.imageGifFrameCount, gif.frameCount);
        const gifFrameDurationMs = imageGifRangeValue(config.imageGifFrameDurationMs, gif.frameDurationMs);
        const gifComplexity = config.imageGifComplexity && gif.complexity?.values.includes(config.imageGifComplexity)
            ? config.imageGifComplexity : gif.complexity?.default || "auto";
        const qualityLevels = imageControlLevels(gifCard.quality, qualityValues);
        const quality = config.optionImageGifQuality && qualityLevels.includes(config.optionImageGifQuality)
            ? config.optionImageGifQuality : defaultImageQuality(qualityLevels) ?? "auto";
        const countMarks = imageCountMarks(gifCard);
        const configuredCount = configValue(config.count);
        const count = countMarks.length === 1 ? String(countMarks[0]) : configuredCount && (!repairInvalid || countMarks.includes(Number(configuredCount))) ? configuredCount : String(countMarks[0]);
        const isValid = countMarks.includes(Number(count));
        return {
            hasPublicConfig, isValid, invalidReason: invalidReason(hasPublicConfig, isValid, true), variants: variantOptions, variantId,
            outputFormat, gifEnabled: true, gif, gifFrameCount, gifFrameDurationMs, gifComplexity,
            resolutions: [{ value: "auto", label: "自适应" }] as PlatformOption[], size: "auto",
            ratios: [{ value: "adaptive", label: "自适应" }] as PlatformOption[], ratio: "adaptive",
            qualityEnabled: qualityLevels.length > 0, quality, qualityLevels, complexityControl: gifCard.complexity, complexity: gifComplexity, backgroundControl: undefined as ImageBackgroundControl | undefined, background: "opaque", countMarks, count, resultsPerInvocation: 1,
            cardId: gifCard.id, adjustmentControls: [] as ImageAdjustmentControl[], promptTextPolicy: undefined,
            imageOperation: undefined, referenceImageLimit: gifCard.referenceImageLimit, resolutionLabel: "自适应",
        };
    }
    const resolutions = unique(
        variantCards.flatMap((card) =>
            imageRows(card, true)
                .map((row) => {
                    const value = text(row.size) || text(row.label);
                    const enabled = validVariantCards.some((validCard) => imageRows(validCard).some((validRow) => (text(validRow.size) || text(validRow.label)) === value));
                    return option(value, row.label, !enabled);
                })
                .filter((item): item is PlatformOption => Boolean(item)),
        ),
        (item) => item.value,
    );
    const recoverySize = recoveryCard ? first(imageRows(recoveryCard).map((row) => text(row.size) || text(row.label)).filter(Boolean)) || "" : "";
    const configuredSize = configValue(config.size);
    const size = configuredSize && (!repairInvalid || resolutions.some((item) => item.value === configuredSize && !item.disabled)) ? configuredSize : recoverySize;
    const sizeCards = validVariantCards.filter((card) => imageRows(card).some((row) => (text(row.size) || text(row.label)) === size));
    const ratioOptions = unique(
        variantCards.flatMap((card) =>
            imageRows(card, true)
                .filter((row) => (text(row.size) || text(row.label)) === size)
                .flatMap((row) => ratios(row).map((ratio) => {
                    const enabled = sizeCards.some((validCard) => imageRows(validCard).some((validRow) => (text(validRow.size) || text(validRow.label)) === size && ratios(validRow).includes(ratio)));
                    return option(ratio, undefined, !enabled);
                }))
                .filter((item): item is PlatformOption => Boolean(item)),
        ),
        (item) => item.value,
    );
    const recoveryRow = first(sizeCards.flatMap((card) => imageRows(card).filter((row) => (text(row.size) || text(row.label)) === size)))
        || (recoveryCard ? imageRows(recoveryCard).find((row) => (text(row.size) || text(row.label)) === recoverySize) : undefined);
    const recoveryRatio = repairInvalid ? displayedAspectRatioOptions(ratioOptions).find((item) => !item.disabled)?.value || ""
        : recoveryRow ? first(ratios(recoveryRow)) || "" : "";
    const configuredRatio = configValue(config.imageAspectRatio);
    const ratio = configuredRatio && (!repairInvalid || ratioOptions.some((item) => item.value === configuredRatio && !item.disabled)) ? configuredRatio : recoveryRatio;
    const cards = sizeCards.filter((card) => imageRows(card).some((row) => (text(row.size) || text(row.label)) === size && ratios(row).includes(ratio)));
    const card = cards.length === 1 ? cards[0] : undefined;
    const selectedRow = card ? imageRows(card).find((row) => (
        (text(row.size) || text(row.label)) === size && ratios(row).includes(ratio)
    )) : undefined;
    const countMarks = imageCountMarks(card || first(sizeCards) || recoveryCard);
    const configuredCount = configValue(config.count);
    // A single legal value is a backend-owned constraint, not a missing user
    // choice. Multi-result tasks may grow node.metadata.count to the delivered
    // image total; that historical result count must not become the next batch.
    const count = card && countMarks.length === 1 ? String(countMarks[0]) : configuredCount && (!repairInvalid || countMarks.includes(Number(configuredCount))) ? configuredCount : String(countMarks[0]);
    const validCount = card ? countMarks.includes(Number(count)) : false;
    const qualityLevels = imageControlLevels(card?.quality, qualityValues);
    const qualityEnabled = qualityLevels.length > 0;
    const complexityLevels = imageControlLevels(card?.complexity);
    const complexity = complexityLevels.includes(config.imageComplexity || "") ? config.imageComplexity! : complexityLevels.includes("high") ? "high" : complexityLevels[0];
    const background = card?.transparentBackground?.enabled && config.background === "transparent" ? "transparent" : "opaque";
    const configuredQuality = configValue(config.quality);
    const fallbackQuality = defaultImageQuality(qualityLevels) ?? "low";
    const quality = configuredQuality && (!repairInvalid || !qualityEnabled || qualityLevels.includes(configuredQuality)) ? configuredQuality : repairInvalid || card?.quality?.values ? fallbackQuality : "low";
    const validQuality = !qualityEnabled || qualityLevels.includes(quality);
    const isValid = Boolean(card && validCount && validQuality);
    return {
        hasPublicConfig,
        outputFormat, gifEnabled: Boolean(gif), gif, gifFrameCount: "", gifFrameDurationMs: "", gifComplexity: "auto",
        isValid,
        invalidReason: invalidReason(hasPublicConfig, isValid, validCards.length > 0),
        variants: variantOptions,
        variantId,
        resolutions,
        size,
        ratios: ratioOptions,
        ratio,
        qualityEnabled, qualityLevels, complexityControl: card?.complexity, complexity, backgroundControl: card?.transparentBackground, background,
        quality,
        countMarks,
        count,
        resultsPerInvocation: Math.max(1, Math.floor(Number(card?.resultsPerInvocation) || 1)),
        cardId: card?.id,
        adjustmentControls: card?.adjustmentControls || [],
        promptTextPolicy: card?.promptTextPolicy,
        imageOperation: card?.imageOperation,
        referenceImageLimit: card?.imageOperation ? undefined : card?.referenceImageLimit,
        resolutionLabel: text(selectedRow?.label),
    };
}

export function imageParameterPatch(model: PlatformModelParameters | undefined, config: ImageConfig, repairInvalid = false): Partial<ImageConfig> {
    const view = selectImageModelParameters(model, config, repairInvalid);
    if (!view.hasPublicConfig || (repairInvalid && !view.isValid)) return {};
    if (view.outputFormat === "gif") return {
        imageOutputFormat: "gif", imageVariantId: view.variantId,
        optionImageGifQuality: view.quality, imageGifFrameCount: view.gifFrameCount, imageGifFrameDurationMs: view.gifFrameDurationMs, imageGifComplexity: view.gifComplexity,
        ...((repairInvalid || isBlank(config.count)) ? { count: view.count } : {}),
    };
    return {
        ...(config.imageOutputFormat === "gif" ? { imageOutputFormat: "png" } : {}),
        ...((repairInvalid || isBlank(config.imageVariantId) && view.variantId) ? { imageVariantId: view.variantId } : {}),
        ...((repairInvalid || isBlank(config.quality)) && view.qualityEnabled ? { quality: view.quality } : {}),
        ...((repairInvalid || isBlank(config.size)) && view.size ? { size: view.size } : {}),
        ...((repairInvalid || isBlank(config.imageAspectRatio)) && view.ratio ? { imageAspectRatio: view.ratio } : {}),
        ...((repairInvalid || isBlank(config.count)) && view.count ? { count: view.count } : {}),
    };
}

export function imageAdjustmentParameterPatch(model: PlatformModelParameters | undefined, config: ImageConfig) {
    const controls = selectImageModelParameters(model, config).adjustmentControls;
    return Object.fromEntries(controls.map((control) => [control.key, normalizeAdjustmentValue(config[control.key], control)])) as Partial<Record<ImageAdjustmentParameterKey, number>>;
}

function normalizeAdjustmentValue(value: unknown, control: ImageAdjustmentControl) {
    const numeric = typeof value === "number" || typeof value === "string" ? Number(value) : Number.NaN;
    const source = Number.isFinite(numeric) ? numeric : control.defaultValue;
    const clamped = Math.min(control.max, Math.max(control.min, source));
    const decimals = String(control.step).split(".")[1]?.length || 0;
    return Number((Math.round(clamped / control.step) * control.step).toFixed(decimals));
}

/** Only an explicit version click may replace old image settings with one valid card. */
export function normalizeImageParametersForSelection(model: PlatformModelParameters | undefined, config: ImageConfig): ImageConfig | null {
    const publicConfig = model?.imageModelPublicConfig;
    const selectedVariant = configValue(config.imageVariantId);
    if (!publicConfig?.cards?.length || !selectedVariant) return null;
    const availableVariants = variants(publicConfig.variantOptions);
    if (!availableVariants.some((variant) => variant.id === selectedVariant && isVariantAvailable(variant))) return null;
    const cards = matchingVariant(publicConfig.cards.filter(isImageCardAvailable), selectedVariant, availableVariants)
        .filter((card) => belongsToUnlockedVariant(card, availableVariants));
    const configuredSize = configValue(config.size);
    const configuredRatio = configValue(config.imageAspectRatio);
    const configuredCount = Number(config.count);
    const configuredQuality = configValue(config.quality);
    const candidates = cards.flatMap((card) => imageRows(card).flatMap((row) => {
        const size = text(row.size) || text(row.label);
        return ratios(row).map((ratio) => {
            const marks = imageCountMarks(card);
            const count = marks.includes(configuredCount) ? configuredCount : marks[0];
            const levels = imageControlLevels(card.quality, qualityValues);
            const quality = levels.length > 0
                ? levels.includes(configuredQuality) ? configuredQuality : defaultImageQuality(levels)
                : configuredQuality;
            const choice = { imageVariantId: selectedVariant, size, imageAspectRatio: ratio, count: String(count), quality };
            const score = Number(size === configuredSize) * 4 + Number(ratio === configuredRatio) * 2 + Number(count === configuredCount);
            return { choice, score };
        });
    })).sort((a, b) => b.score - a.score);
    return candidates.find(({ choice }) => selectImageModelParameters(model, choice).isValid)?.choice || null;
}

export function selectVideoModelParameters(model: PlatformModelParameters | undefined, config: VideoConfig, context: { hasVideoInput?: boolean; repairInvalid?: boolean } = {}) {
    const publicConfig = model?.videoModelPublicConfig;
    const hasPublicConfig = Boolean(publicConfig?.cards?.length);
    const availableVariants = variants(publicConfig?.variantOptions);
    const allCards = (publicConfig?.cards || []).filter((card) => card && text(card.id));
    const validCards = allCards.filter(isVideoCardAvailable).filter((card) => belongsToUnlockedVariant(card, availableVariants));
    const recoveryVariant = availableVariants.find((variant) => isVariantAvailable(variant) && matchingVariant(validCards, variant.id, availableVariants).length > 0)?.id || "";
    const configuredVariant = configValue(config.videoVariantId);
    const variantId = configuredVariant && (!context.repairInvalid || availableVariants.some((variant) => variant.id === configuredVariant && isVariantAvailable(variant) && matchingVariant(validCards, variant.id, availableVariants).length)) ? configuredVariant : recoveryVariant;
    const variantCards = matchingVariant(allCards, variantId, availableVariants);
    const validVariantCards = unlockedVariantCards(validCards, variantId, availableVariants);
    const recoveryCard = first(validVariantCards) || first(validCards);
    const variantOptions = availableVariants.map((variant) => {
        const enabled = isVariantAvailable(variant) && matchingVariant(validCards, variant.id, availableVariants).length > 0;
        return { ...variant, ...(enabled ? {} : { disabled: true }) };
    });
    const modes = (publicConfig?.generationModes || [])
        .filter((mode) => variantCards.some((card) => card.modes?.includes(mode.key)))
        .map((mode) => ({ value: mode.key, label: mode.label || mode.key, ...(validVariantCards.some((card) => card.modes?.includes(mode.key)) ? {} : { disabled: true }) }));
    const recoveryMode = context.repairInvalid ? modes.find((item) => !item.disabled)?.value || "" : recoveryCard?.modes?.find((mode) => (publicConfig?.generationModes || []).some((item) => item.key === mode)) || "";
    const configuredMode = configValue(config.videoMode);
    const mode = configuredMode && (!context.repairInvalid || modes.some((item) => item.value === configuredMode && !item.disabled)) ? configuredMode : recoveryMode;
    const modeCards = validVariantCards.filter((card) => card.modes?.includes(mode));
    // Fixed mode semantics are identical across cards. Card-specific limits are
    // selected only after pricing rows identify the actual card below.
    const structuralModePolicy = modeCards.map((card) => card.modePolicies?.[mode]).find(Boolean);
    const useVideoInput = context.hasVideoInput === true || structuralModePolicy?.requiresVideoInput === true;
    const resolutions = unique(
        modeCards.flatMap((card) =>
            videoRows(card, false, useVideoInput)
                .map((row) => ({ label: text(row.label), size: text(row.size) || text(row.label), aspectRatios: ratios(row) }))
                .filter((row) => row.label && row.size),
        ),
        (row) => `${row.label}\u0000${row.size}`,
    );
    const configuredResolution = configValue(config.vquality);
    const configuredSize = configValue(config.size);
    const resolution = configuredResolution || configuredSize
        ? resolutions.find((row) => (!configuredResolution || row.label === configuredResolution) && (!configuredSize || row.size === configuredSize)) || (context.repairInvalid ? first(resolutions) : undefined)
        : first(resolutions);
    const resolutionCards = modeCards.filter((card) => videoRows(card, false, useVideoInput).some((row) => row.label === resolution?.label && (text(row.size) || text(row.label)) === resolution?.size));
    const ratioOptions = unique(
        resolutionCards.flatMap((card) =>
            videoRows(card, false, useVideoInput)
                .filter((row) => text(row.label) === resolution?.label && (text(row.size) || text(row.label)) === resolution?.size)
                .flatMap(ratios)
                .map((ratio) => option(ratio))
                .filter((item): item is PlatformOption => Boolean(item)),
        ),
        (item) => item.value,
    );
    const fixedAspectRatio = text(structuralModePolicy?.fixedAspectRatio);
    const configuredRatio = configValue(config.videoAspectRatio);
    const recoveryRatio = (context.repairInvalid ? displayedAspectRatioOptions(ratioOptions) : ratioOptions).find((item) => !item.disabled)?.value || "";
    const ratio = fixedAspectRatio || (configuredRatio && (!context.repairInvalid || ratioOptions.some((item) => item.value === configuredRatio && !item.disabled)) ? configuredRatio : recoveryRatio);
    const ratioMatchedCards = fixedAspectRatio ? resolutionCards : resolutionCards.filter((card) => videoRows(card, false, useVideoInput).some((row) => row.label === resolution?.label && (text(row.size) || text(row.label)) === resolution?.size && ratios(row).includes(ratio)));
    const fixedDuration = Number.isFinite(Number(structuralModePolicy?.fixedDuration)) ? String(Number(structuralModePolicy?.fixedDuration)) : "";
    const durations = fixedDuration ? [{ value: fixedDuration, label: "自动" }] : unique(
        ratioMatchedCards.flatMap((card) =>
            videoDurations(card, useVideoInput)
                .map((value) => option(value))
                .filter((item): item is PlatformOption => Boolean(item)),
        ),
        (item) => item.value,
    );
    const durationRecoveryCard = first(ratioMatchedCards) || first(resolutionCards) || first(modeCards) || recoveryCard;
    const recoveryDuration = durationRecoveryCard ? first(videoDurations(durationRecoveryCard, useVideoInput)) || "" : "";
    const configuredDuration = configValue(config.videoSeconds);
    const duration = fixedDuration || (configuredDuration && (!context.repairInvalid || durations.some((item) => item.value === configuredDuration)) ? configuredDuration : recoveryDuration);
    const cards = fixedDuration ? ratioMatchedCards : ratioMatchedCards.filter((card) => videoDurations(card, useVideoInput).includes(duration));
    const card = cards.length === 1 ? cards[0] : undefined;
    const modePolicy = card?.modePolicies?.[mode] ?? structuralModePolicy;
    const isValid = Boolean(card && (!modePolicy?.requiresVideoInput || context.hasVideoInput === true));
    return {
        hasPublicConfig,
        isValid,
        invalidReason: invalidReason(hasPublicConfig, isValid, validCards.length > 0),
        variants: variantOptions,
        variantId,
        modes: modes.map((item) => {
            // The selected mode uses the same resolved card as generation. For
            // other choices, show help only when the version's candidates agree.
            const sources = item.value === mode ? (card ? [card] : [])
                : validVariantCards.filter((candidate) => candidate.modes?.includes(item.value));
            const tooltips = new Set(sources.map((candidate) => text(candidate.modeTooltips?.[item.value])));
            const tooltip = tooltips.size === 1 ? [...tooltips][0] : "";
            return { ...item, ...(tooltip ? { tooltip } : {}) };
        }),
        mode,
        resolutions,
        resolution,
        ratios: ratioOptions,
        ratio,
        fixedAspectRatio: fixedAspectRatio || undefined,
        durations,
        duration,
        fixedDuration: fixedDuration || undefined,
        modePolicy,
        audioEnabled: card?.audioGenerationEnabled === true,
        generateAudio: text(config.videoGenerateAudio) !== "false",
        cardId: card?.id,
    };
}

export function videoParameterPatch(model: PlatformModelParameters | undefined, config: VideoConfig, context: { hasVideoInput?: boolean; repairInvalid?: boolean } = {}) {
    const view = selectVideoModelParameters(model, config, context);
    if (!view.hasPublicConfig || (context.repairInvalid && !view.cardId)) return {};
    return {
        ...((context.repairInvalid || isBlank(config.videoVariantId) && view.variantId) ? { videoVariantId: view.variantId } : {}),
        ...((context.repairInvalid || isBlank(config.videoMode)) && view.mode ? { videoMode: view.mode } : {}),
        ...((context.repairInvalid || isBlank(config.vquality)) && view.resolution?.label ? { vquality: view.resolution.label } : {}),
        ...((context.repairInvalid || isBlank(config.size)) && view.resolution?.size ? { size: view.resolution.size } : {}),
        ...((context.repairInvalid || !view.fixedAspectRatio && isBlank(config.videoAspectRatio)) && view.ratio ? { videoAspectRatio: view.ratio } : {}),
        ...((context.repairInvalid || !view.fixedDuration && isBlank(config.videoSeconds)) && view.duration ? { videoSeconds: view.duration } : {}),
        ...(context.repairInvalid ? { videoGenerateAudio: String(view.audioEnabled && view.generateAudio) }
            : isBlank(config.videoGenerateAudio) && view.audioEnabled ? { videoGenerateAudio: String(view.generateAudio) } : {}),
    };
}

/**
 * Explicit version selection may repair an old browser-only memory. It chooses
 * one currently enabled card as a whole, while the submission helpers above
 * intentionally keep rejecting stale nonempty parameters.
 */
export type VideoSelectionContext = { hasVideoInput?: boolean; acceptsCard?: (card: VideoCard) => boolean };

export function normalizeVideoParametersForSelection(model: PlatformModelParameters | undefined, config: VideoConfig, context: VideoSelectionContext = {}): VideoConfig | null {
    const publicConfig = model?.videoModelPublicConfig;
    if (!publicConfig?.cards?.length) return null;
    const availableVariants = variants(publicConfig.variantOptions);
    const configuredModes = publicConfig.generationModes || [];
    const isPublicMode = (mode: string) => !configuredModes.length || configuredModes.some((configured) => configured.key === mode);
    const validCards = publicConfig.cards
        .filter((card) => card && text(card.id))
        .filter(isVideoCardAvailable)
        .filter((card) => !configuredModes.length || card.modes?.some((mode) => configuredModes.some((configured) => configured.key === mode)))
        .filter((card) => belongsToUnlockedVariant(card, availableVariants));
    const requestedVariant = configValue(config.videoVariantId);
    const selectedVariant = requestedVariant || availableVariants.find((variant) => isVariantAvailable(variant) && matchingVariant(validCards, variant.id, availableVariants).length > 0)?.id || "";
    const selectedVariantOption = availableVariants.find((variant) => variant.id === selectedVariant);
    if (availableVariants.length && (!selectedVariantOption || !isVariantAvailable(selectedVariantOption) || !matchingVariant(validCards, selectedVariant, availableVariants).length)) return null;
    const configuredMode = configValue(config.videoMode);
    const configuredResolution = configValue(config.vquality);
    const configuredSize = configValue(config.size);
    const configuredRatio = configValue(config.videoAspectRatio);
    const configuredDuration = configValue(config.videoSeconds);
    const selectionCards = availableVariants.length ? matchingVariant(validCards, selectedVariant, availableVariants) : validCards;
    const candidates = selectionCards.filter((card) => !context.acceptsCard || context.acceptsCard(card)).flatMap((card) => {
        const modes = (card.modes || []).filter((mode) => isPublicMode(mode) && (context.hasVideoInput || card.modePolicies?.[mode]?.requiresVideoInput !== true));
        const mode = modes.includes(configuredMode) ? configuredMode : first(modes);
        if (!mode) return [];
        return videoRows(card, false, context.hasVideoInput).flatMap((row) => {
            const rowSize = text(row.size) || text(row.label);
            const rowRatios = ratios(row);
            if (!rowSize || !text(row.label) || !rowRatios.length) return [];
            const policy = card.modePolicies?.[mode];
            const ratio = text(policy?.fixedAspectRatio) || (rowRatios.includes(configuredRatio) ? configuredRatio : first(rowRatios)) || "";
            const durations = videoDurations(card, context.hasVideoInput);
            const duration = Number.isFinite(Number(policy?.fixedDuration)) ? String(policy?.fixedDuration)
                : durations.includes(configuredDuration) ? configuredDuration : first(durations) || "";
            if (!duration || !ratio) return [];
            const normalized: VideoConfig = {
                videoVariantId: selectedVariant, videoMode: mode, vquality: text(row.label), size: rowSize,
                videoAspectRatio: ratio, videoSeconds: duration,
                videoGenerateAudio: card.audioGenerationEnabled === true && configValue(config.videoGenerateAudio) !== "false" ? "true" : "false",
            };
            // Only complete, unambiguous target configurations can be committed.
            const selected = selectVideoModelParameters(model, normalized, context);
            if (selected.cardId !== card.id || !selected.isValid) return [];
            const score = Number(mode === configuredMode) + Number(text(row.label) === configuredResolution)
                + Number(rowSize === configuredSize) + Number(ratio === configuredRatio) + Number(duration === configuredDuration);
            return [{ normalized, score }];
        });
    });
    return candidates.reduce<typeof candidates[number] | undefined>((best, candidate) => !best || candidate.score > best.score ? candidate : best, undefined)?.normalized || null;
}

/** Compare displayed settings only after target selection; old values never gate a switch. */
export function describeVideoParameterChanges(before: VideoConfig, after: VideoConfig, model?: PlatformModelParameters): string[] {
    const modeLabel = (value: string | undefined) => model?.videoModelPublicConfig?.generationModes?.find((mode) => mode.key === value)?.label || value || "未设置";
    const durationLabel = (value: string | undefined) => !value ? "未设置" : Number(value) <= 0 ? "自动" : `${value}秒`;
    const fields: Array<[string, string, string]> = [
        ["模式", modeLabel(before.videoMode), modeLabel(after.videoMode)],
        ["分辨率", before.vquality || "未设置", after.vquality || "未设置"],
        ["比例", before.videoAspectRatio || "未设置", after.videoAspectRatio || "未设置"],
        ["时长", durationLabel(before.videoSeconds), durationLabel(after.videoSeconds)],
        ["音频", before.videoGenerateAudio === "false" ? "关闭" : "开启", after.videoGenerateAudio === "false" ? "关闭" : "开启"],
    ];
    return fields.filter(([, from, to]) => from !== to).map(([label, from, to]) => `${label} ${from} → ${to}`);
}

export function imagePlatformParameters(model: PlatformModelParameters | undefined, config: ImageConfig) {
    // Quote and submission must use the same defaults, even before a panel has
    // mounted. The patch fills blanks only and never rewrites a saved choice.
    config = { ...config, ...imageParameterPatch(model, config) };
    const view = selectImageModelParameters(model, config);
    if (!view.hasPublicConfig) return {};
    if (view.outputFormat === "gif") return {
        imageCallCardId: view.cardId,
        ...(view.variants.length ? { modelVariantId: view.variantId } : {}),
        outputFormat: "gif", size: "auto", aspectRatio: "adaptive", quality: view.quality,
        frameCount: Number(view.gifFrameCount), frameDurationMs: Number(view.gifFrameDurationMs), count: Number(view.count),
        ...(view.gifComplexity !== "auto" ? { complexity: view.gifComplexity } : {}),
    };
    const count = Number(view.count);
    const adjustmentParameters = imageAdjustmentParameterPatch(model, config);
    return {
        ...(view.variants.length && configValue(config.imageVariantId) ? { modelVariantId: configValue(config.imageVariantId) } : {}),
        ...(configValue(config.size) ? { size: configValue(config.size) } : {}),
        ...(configValue(config.imageAspectRatio) ? { aspectRatio: configValue(config.imageAspectRatio) } : {}),
        ...(Number.isFinite(count) && count > 0 ? { count } : {}),
        ...(view.qualityEnabled && view.qualityLevels.includes(view.quality) ? { quality: view.quality } : {}),
        ...(view.complexityControl?.enabled && view.complexity ? { complexity: view.complexity } : {}),
        ...(view.backgroundControl?.enabled ? { background: view.background } : {}),
        ...(view.promptTextPolicy?.compiler === "duoyuan-midjourney-imagine-v1" && !view.imageOperation && text(config.midjourneyPersonalization)
            ? { midjourneyPersonalization: text(config.midjourneyPersonalization) } : {}),
        ...adjustmentParameters,
    };
}

export function videoPlatformParameters(model: PlatformModelParameters | undefined, config: VideoConfig, context: { hasVideoInput?: boolean } = {}) {
    config = { ...config, ...videoParameterPatch(model, config, context) };
    const view = selectVideoModelParameters(model, config, context);
    if (!view.hasPublicConfig) return {};
    const duration = Number(configValue(config.videoSeconds));
    return {
        ...(view.variants.length && configValue(config.videoVariantId) ? { modelVariantId: configValue(config.videoVariantId) } : {}),
        ...(configValue(config.videoMode) ? { mode: configValue(config.videoMode) } : {}),
        ...(configValue(config.size) ? { size: configValue(config.size) } : {}),
        ...(configValue(config.vquality) ? { resolution: configValue(config.vquality) } : {}),
        ...(view.fixedAspectRatio ? { aspectRatio: view.fixedAspectRatio } : configValue(config.videoAspectRatio) ? { aspectRatio: configValue(config.videoAspectRatio) } : {}),
        ...(view.fixedDuration ? { duration: Number(view.fixedDuration) } : Number.isFinite(duration) && duration > 0 ? { duration } : {}),
        ...(view.audioEnabled && (configValue(config.videoGenerateAudio) === "true" || configValue(config.videoGenerateAudio) === "false") ? { generateAudio: configValue(config.videoGenerateAudio) === "true" } : {}),
    };
}

function validImageGifRange(range: ImageGifRange | undefined): range is ImageGifRange {
    return Boolean(range && [range.min, range.max, range.step, range.default].every(v => Number.isSafeInteger(v) && v > 0)
        && range.max >= range.min && range.default >= range.min && range.default <= range.max && (range.default - range.min) % range.step === 0);
}
function imageGifRangeValue(value: unknown, range: ImageGifRange) {
    const number = Number(value);
    return String(Number.isSafeInteger(number) && number >= range.min && number <= range.max && (number - range.min) % range.step === 0 ? number : range.default);
}
