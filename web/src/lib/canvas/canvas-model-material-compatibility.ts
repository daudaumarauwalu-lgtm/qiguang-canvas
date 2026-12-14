import {
    selectAudioModelParameters,
    selectImageModelParameters,
    selectVideoModelParameters,
    type AudioPublicCard,
    type ImageCard,
    type PlatformModelParameters,
    type VideoCard,
} from "@/lib/platform-model-parameters";

export type CanvasMaterialKind = "image" | "video" | "audio";
export type CanvasMaterialMode = CanvasMaterialKind;
export type CanvasMaterialCounts = Record<CanvasMaterialKind, number>;

export type CanvasMaterialCompatibility = {
    compatible: boolean;
    reason?: "parameters" | "unavailable";
    incompatibleKinds: CanvasMaterialKind[];
    limits: Partial<Record<CanvasMaterialKind, number>>;
    cardId?: string;
    exceededTotalLimit?: number;
};

export type CanvasMaterialModel = PlatformModelParameters & {
    locked?: boolean;
    id: string;
    type?: string;
    capabilities?: { image?: boolean; video?: boolean; audio?: boolean };
};

type MaterialConfig = {
    imageVariantId?: string;
    imageAspectRatio?: string;
    quality?: string;
    size?: string;
    count?: string | number;
    videoVariantId?: string;
    videoAspectRatio?: string;
    videoMode?: string;
    vquality?: string;
    videoSeconds?: string;
    videoGenerateAudio?: string;
    audioLane?: string;
    audioCardId?: string;
    audioMusicMode?: string;
    audioVoiceSourceMode?: string;
};

const kinds: CanvasMaterialKind[] = ["image", "video", "audio"];
const kindLabels: Record<CanvasMaterialKind, string> = { image: "图片", video: "视频", audio: "音频" };

export function evaluateModelMaterialCompatibility(
    model: CanvasMaterialModel,
    mode: CanvasMaterialMode,
    counts: Partial<CanvasMaterialCounts>,
    allowImageOperations = true,
): CanvasMaterialCompatibility {
    const normalized = normalizeCounts(counts);
    const cards = materialCards(model, mode).filter(card => allowImageOperations || mode !== "image" || !(card as ImageCard).imageOperation);
    const accepted = cards.find((card) => evaluateCard(mode, card, normalized).compatible);
    if (accepted) return { ...evaluateCard(mode, accepted, normalized), cardId: accepted.id };
    if (!hasMaterials(normalized)) return { compatible: cards.length > 0, incompatibleKinds: [], limits: {}, ...(cards[0] ? { cardId: cards[0].id } : {}) };
    if (!cards.length) return { ...missingCompatibility(normalized), reason: "unavailable" };

    const evaluations = cards.map((card) => evaluateCard(mode, card, normalized));
    const limits: CanvasMaterialCompatibility["limits"] = {};
    const incompatibleKinds = kinds.filter((kind) => {
        if (normalized[kind] === 0) return false;
        const capacities = evaluations.map((evaluation) => evaluation.limits[kind]);
        if (capacities.some((capacity) => capacity === undefined)) return false;
        const maximum = Math.max(0, ...capacities.map((capacity) => capacity || 0));
        limits[kind] = maximum;
        return normalized[kind] > maximum;
    });
    return {
        compatible: false,
        incompatibleKinds: incompatibleKinds.length ? incompatibleKinds : kinds.filter((kind) => normalized[kind] > 0),
        limits,
        ...(evaluations.every(result => result.exceededTotalLimit !== undefined)
            ? { exceededTotalLimit: Math.max(...evaluations.map(result => result.exceededTotalLimit ?? 0)) } : {}),
    };
}

export function evaluateSelectedMaterialCompatibility(
    model: CanvasMaterialModel | undefined,
    mode: CanvasMaterialMode,
    counts: Partial<CanvasMaterialCounts>,
    config: MaterialConfig,
): CanvasMaterialCompatibility {
    const normalized = normalizeCounts(counts);
    if (!model) return missingCompatibility(normalized);
    if (!hasMaterials(normalized)) return { compatible: true, incompatibleKinds: [], limits: {} };

    if (mode === "image") {
        const cardId = selectImageModelParameters(model, {
            ...config,
            count: config.count === undefined ? undefined : String(config.count),
        }).cardId;
        const card = model.imageModelPublicConfig?.cards?.find((candidate) => candidate.id === cardId);
        return card ? { ...evaluateCard("image", card, normalized), cardId: card.id } : { ...missingCompatibility(normalized), reason: "parameters" };
    }
    if (mode === "video") {
        const cardId = selectVideoModelParameters(model, config, { hasVideoInput: normalized.video > 0 }).cardId;
        const card = model.videoModelPublicConfig?.cards?.find((candidate) => candidate.id === cardId);
        return card ? { ...evaluateCard("video", card, normalized), cardId: card.id } : { ...missingCompatibility(normalized), reason: "parameters" };
    }
    const card = selectAudioModelParameters(model, config).card;
    if (!card) return missingCompatibility(normalized);
    const evaluated = evaluateCard("audio", card, normalized);
    if (normalized.audio > 0 && config.audioVoiceSourceMode !== "sample") {
        return {
            compatible: false,
            incompatibleKinds: ["audio"],
            limits: { ...evaluated.limits, audio: 0 },
            cardId: card.id,
        };
    }
    return { ...evaluated, cardId: card.id };
}

export function findFirstCompatibleMaterialModel(
    models: CanvasMaterialModel[],
    mode: CanvasMaterialMode,
    counts: Partial<CanvasMaterialCounts>,
) {
    for (const model of models) {
        if (model.locked || !modelSupportsMode(model, mode)) continue;
        const compatibility = evaluateModelMaterialCompatibility(model, mode, counts, false);
        if (compatibility.compatible) return { model, compatibility };
    }
    return undefined;
}

export function buildCompatibleMaterialModelPatch(
    model: CanvasMaterialModel,
    mode: CanvasMaterialMode,
    counts: Partial<CanvasMaterialCounts>,
    config: MaterialConfig,
): Record<string, string | number> | null {
    const normalized = normalizeCounts(counts);
    const exact = evaluateSelectedMaterialCompatibility(model, mode, normalized, config);
    if (exact.compatible) return { model: model.id };
    const compatibility = evaluateModelMaterialCompatibility(model, mode, normalized, false);
    if (!compatibility.compatible || !compatibility.cardId) return null;

    if (mode === "image") {
        const card = model.imageModelPublicConfig?.cards?.find((candidate) => candidate.id === compatibility.cardId);
        if (!card) return null;
        const rows = imageRows(card);
        const selected = rows.find((row) => rowMatchesImageConfig(row, config)) || rows[0];
        const size = text(selected?.size) || text(selected?.label);
        const ratio = rowRatios(selected)[0] || "";
        if (!size || !ratio) return null;
        return {
            model: model.id,
            imageVariantId: variantForCard(model.imageModelPublicConfig?.variantOptions, card),
            size,
            imageAspectRatio: ratio,
            count: 1,
            quality: card.quality?.enabled === true && ["low", "medium", "high"].includes(text(config.quality)) ? text(config.quality) : "low",
        };
    }

    if (mode === "video") {
        const card = model.videoModelPublicConfig?.cards?.find((candidate) => candidate.id === compatibility.cardId);
        if (!card) return null;
        const hasVideoInput = normalized.video > 0;
        const section = hasVideoInput ? card.videoInput : card;
        if (!section) return null;
        const modeKey = selectCardMode(card, config.videoMode, hasVideoInput);
        const modePolicy = card.modePolicies?.[modeKey];
        const rows = videoRows(section);
        const selected = rows.find((row) => rowMatchesVideoConfig(row, config)) || rows[0];
        const size = text(selected?.size) || text(selected?.label);
        const label = text(selected?.label) || size;
        const ratio = text(modePolicy?.fixedAspectRatio) || rowRatios(selected).find((value) => value === text(config.videoAspectRatio)) || rowRatios(selected)[0] || "";
        const duration = Number.isFinite(Number(modePolicy?.fixedDuration))
            ? String(Number(modePolicy?.fixedDuration))
            : videoDurations(section).find((value) => value === text(config.videoSeconds)) || videoDurations(section)[0] || "";
        if (!modeKey || !size || !label || !ratio || !duration) return null;
        return {
            model: model.id,
            videoVariantId: variantForCard(model.videoModelPublicConfig?.variantOptions, card),
            videoMode: modeKey,
            vquality: label,
            size,
            videoAspectRatio: ratio,
            videoSeconds: duration,
            videoGenerateAudio: card.audioGenerationEnabled === true && config.videoGenerateAudio !== "false" ? "true" : "false",
        };
    }

    const card = model.audioModelPublicConfig?.cards?.find((candidate) => candidate.id === compatibility.cardId);
    if (!card) return null;
    return {
        model: model.id,
        audioLane: card.lane,
        audioCardId: card.id,
        audioMusicMode: card.music?.defaultMode || "adaptive",
        audioVoiceSourceMode: normalized.audio > 0 ? "sample" : "library",
        audioVoiceLibraryEntryId: "",
        ...(normalized.audio > 0 ? { audioCloneConsentConfirmed: "false" } : {}),
    };
}

export function formatMaterialIncompatibilityTooltip(result: CanvasMaterialCompatibility) {
    if (result.reason === "parameters") return "当前参数组合不可用，请选择可用参数";
    if (result.reason === "unavailable") return "当前版本暂无可用配置，请选择其他版本";
    if (result.exceededTotalLimit !== undefined) return `该版本合计最多支持 ${result.exceededTotalLimit} 个素材`;
    const labels = result.incompatibleKinds.map((kind) => kindLabels[kind]);
    return labels.length ? `该模型不支持当前连入的${labels.join("、")}素材` : "该模型不支持当前连入的素材";
}

export function formatMaterialConnectionRejection(
    result: CanvasMaterialCompatibility,
    existingCounts: Partial<CanvasMaterialCounts>,
    candidateCounts: Partial<CanvasMaterialCounts>,
) {
    const existing = normalizeCounts(existingCounts);
    const candidate = normalizeCounts(candidateCounts);
    const kind = result.incompatibleKinds[0];
    if (!kind || result.exceededTotalLimit !== undefined) return formatMaterialIncompatibilityTooltip(result);
    const limit = result.limits[kind];
    if (limit !== undefined && candidate[kind] > limit) {
        const current = existing[kind];
        const maximumUnit = kind === "image" ? "张图片" : kind === "video" ? "个视频" : "个音频";
        const currentUnit = kind === "image" ? "张" : maximumUnit;
        return `该模型最多支持${limit}${maximumUnit}，当前已连接${current}${currentUnit}`;
    }
    return formatMaterialIncompatibilityTooltip(result);
}

/** Material checks stay inside the explicitly requested version; never borrow another route. */
export function videoVariantMaterialModel(model: CanvasMaterialModel, variantId: string): CanvasMaterialModel {
    const publicConfig = model.videoModelPublicConfig;
    const variant = publicConfig?.variantOptions?.find((item) => item.id === variantId);
    const enabled = variant && variant.enabled !== false && variant.locked !== true;
    return { ...model, videoModelPublicConfig: { ...publicConfig, cards: enabled
        ? publicConfig?.cards?.filter((card) => card.variantGroupId === variantId || variant.memberIds?.includes(card.id) || card.id === variantId)
        : [] } };
}

export function videoCardAcceptsMaterials(card: VideoCard, counts: Partial<CanvasMaterialCounts>) {
    return evaluateCard("video", card, normalizeCounts(counts)).compatible;
}

export function formatMaterialSelectionRejection(result: CanvasMaterialCompatibility, counts: Partial<CanvasMaterialCounts>) {
    if (result.reason || result.exceededTotalLimit !== undefined) return formatMaterialIncompatibilityTooltip(result);
    const kind = result.incompatibleKinds[0];
    const limit = kind && result.limits[kind];
    if (kind && limit !== undefined && limit > 0) {
        const unit = kind === "image" ? "张图片" : kind === "video" ? "个视频" : "个音频";
        return `该版本最多支持${limit}${unit}，当前已连接${counts[kind] || 0}${unit}`;
    }
    return formatMaterialIncompatibilityTooltip(result);
}

function materialCards(model: CanvasMaterialModel, mode: CanvasMaterialMode): Array<ImageCard | VideoCard | AudioPublicCard> {
    if (mode === "image") return (model.imageModelPublicConfig?.cards || []).filter(isUsableImageCard);
    if (mode === "video") return (model.videoModelPublicConfig?.cards || []).filter(isUsableVideoCard);
    return (model.audioModelPublicConfig?.cards || []).filter((card) => card.enabled !== false && card.locked !== true);
}

function evaluateCard(mode: CanvasMaterialMode, card: ImageCard | VideoCard | AudioPublicCard, counts: CanvasMaterialCounts): CanvasMaterialCompatibility {
    const limits: CanvasMaterialCompatibility["limits"] = {};
    let totalLimit: number | undefined;
    if (mode === "image") {
        const imageCard = card as ImageCard;
        const imageLimit = imageCard.referenceImageLimit?.enabled === true ? nonnegativeInteger(imageCard.referenceImageLimit.maxCount) : undefined;
        if (imageLimit !== undefined) limits.image = imageLimit;
        limits.video = 0;
        limits.audio = 0;
    } else if (mode === "video") {
        const videoCard = card as VideoCard;
        if (videoCard.materialLimit?.enabled === true) {
            kinds.forEach((kind) => { limits[kind] = nonnegativeInteger(videoCard.materialLimit?.[kind]) || 0; });
            totalLimit = nonnegativeInteger(videoCard.materialLimit.total);
        }
        if (!videoCard.allowVideoInput || !videoCard.videoInput) limits.video = 0;
    } else {
        const audioCard = card as AudioPublicCard;
        limits.image = 0;
        limits.video = 0;
        limits.audio = supportsAudioSample(audioCard) ? 1 : 0;
    }
    const incompatibleKinds = kinds.filter((kind) => counts[kind] > 0 && limits[kind] !== undefined && counts[kind] > (limits[kind] || 0));
    if (totalLimit !== undefined && kinds.reduce((sum, kind) => sum + counts[kind], 0) > totalLimit) {
        return { compatible: false, incompatibleKinds, limits, exceededTotalLimit: totalLimit };
    }
    return { compatible: incompatibleKinds.length === 0, incompatibleKinds, limits };
}

function missingCompatibility(counts: CanvasMaterialCounts): CanvasMaterialCompatibility {
    return { compatible: false, incompatibleKinds: kinds.filter((kind) => counts[kind] > 0), limits: {} };
}

function supportsAudioSample(card: AudioPublicCard) {
    const identity = text(card.interfaceType).toLowerCase();
    return card.lane === "speech"
        && identity.includes("cosyvoice")
        && card.speech?.supportsVoiceClone === true
        && card.speech?.capabilities?.voiceClone !== false;
}

function modelSupportsMode(model: CanvasMaterialModel, mode: CanvasMaterialMode) {
    return model.type === mode || model.capabilities?.[mode] === true;
}

function isUsableImageCard(card: ImageCard) {
    return card.enabled !== false && card.locked !== true && imageRows(card).length > 0;
}

function isUsableVideoCard(card: VideoCard) {
    return card.enabled !== false && card.locked !== true && Boolean(card.modes?.length) && videoRows(card).length > 0;
}

function imageRows(card: ImageCard) {
    return (card.sizePricing || []).filter((row) => row.enabled !== false && row.locked !== true && (text(row.size) || text(row.label)) && rowRatios(row).length > 0);
}

function videoRows(section: Pick<VideoCard, "resolutions">) {
    return (section.resolutions || []).filter((row) => row.enabled !== false && row.locked !== true && (text(row.size) || text(row.label)) && rowRatios(row).length > 0);
}

function videoDurations(section: Pick<VideoCard, "durationMode" | "range" | "durations">) {
    if (section.durationMode === "range" && section.range) {
        const min = Math.max(1, Math.floor(Number(section.range.min) || 0));
        const max = Math.floor(Number(section.range.max) || 0);
        const step = Math.max(1, Math.floor(Number(section.range.step) || 1));
        const values: string[] = [];
        for (let value = min; value <= max; value += step) values.push(String(value));
        return values;
    }
    return (section.durations || []).map((value) => String(value)).filter(Boolean);
}

function selectCardMode(card: VideoCard, requested: unknown, hasVideoInput: boolean) {
    const modes = card.modes || [];
    const compatible = (mode: string) => hasVideoInput || card.modePolicies?.[mode]?.requiresVideoInput !== true;
    const selected = text(requested);
    return selected && modes.includes(selected) && compatible(selected) ? selected : modes.find(compatible) || "";
}

function variantForCard(options: Array<{ id: string; memberIds?: string[] }> | undefined, card: { id: string; variantGroupId?: string }) {
    const direct = text(card.variantGroupId);
    if (direct) return direct;
    return options?.find((option) => option.id === card.id || option.memberIds?.includes(card.id))?.id || "";
}

function rowMatchesImageConfig(row: { label?: string; size?: string; aspectRatios?: string[] | string }, config: MaterialConfig) {
    const size = text(row.size) || text(row.label);
    return (!text(config.size) || size === text(config.size)) && (!text(config.imageAspectRatio) || rowRatios(row).includes(text(config.imageAspectRatio)));
}

function rowMatchesVideoConfig(row: { label?: string; size?: string; aspectRatios?: string[] | string }, config: MaterialConfig) {
    const size = text(row.size) || text(row.label);
    return (!text(config.vquality) || text(row.label) === text(config.vquality))
        && (!text(config.size) || size === text(config.size))
        && (!text(config.videoAspectRatio) || rowRatios(row).includes(text(config.videoAspectRatio)));
}

function rowRatios(row: { aspectRatios?: string[] | string } | undefined) {
    const value = row?.aspectRatios;
    return Array.isArray(value) ? value.map(text).filter(Boolean) : text(value).split(",").map((item) => item.trim()).filter(Boolean);
}

function normalizeCounts(counts: Partial<CanvasMaterialCounts>): CanvasMaterialCounts {
    return {
        image: nonnegativeInteger(counts.image) || 0,
        video: nonnegativeInteger(counts.video) || 0,
        audio: nonnegativeInteger(counts.audio) || 0,
    };
}

function nonnegativeInteger(value: unknown) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.floor(number) : undefined;
}

function hasMaterials(counts: CanvasMaterialCounts) {
    return kinds.some((kind) => counts[kind] > 0);
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}
