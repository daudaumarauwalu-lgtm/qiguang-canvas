import { isReasoningEffort } from '@/lib/reasoning-effort';
import { publishGenerationBilling, clearGenerationBilling, type GenerationBilling, type GenerationBillingUpdate } from "./platform-generation-billing";
import axios from "axios";

import i18n from "@/i18n";
import { type AiConfig, type ModelCapability } from "@/stores/use-config-store";
import type { ImageAdjustmentParameterKey, PlatformModelParameters } from "@/lib/platform-model-parameters";
import { matchRemoteModel, normalizeRemoteModelValue } from "@/services/platform-model-directory";
import { hasPlatformGenerationResult, platformErrorMessage, platformRequestError } from "./platform-http-error";
import { hasMatchingPlatformTaskIdentity } from "./platform-generation-request";
import { createPlatformRequestSignal, PLATFORM_IMAGE_OBSERVATION_TIMEOUT_MS, PLATFORM_TASK_READ_TIMEOUT_MS, PLATFORM_VIDEO_OBSERVATION_TIMEOUT_MS } from "./platform-task-observation";
import { withPlatformCanvasGenerationSession } from "./platform-canvas-generation-session";

export { PlatformHttpError, PLATFORM_SESSION_UNAUTHORIZED_EVENT, platformErrorMessage, platformRequestError } from "./platform-http-error";

const apiText = (key: string) => i18n.t(`apiErrors.${key}`);

import { platformApiUrl } from "#platform-api-url";
export { platformApiUrl, PLATFORM_API_BASE_URL } from "#platform-api-url";

export type PlatformModel = PlatformModelParameters & {
    reasoningEfforts?: import('@/lib/reasoning-effort').ReasoningEffort[];
    assistantToolCalling?: 'native' | 'structured' | 'unsupported';
    locked?: boolean;
    id: string;
    model?: string;
    displayName?: string;
    type?: ModelCapability;
    capabilities?: { image?: boolean; video?: boolean; text?: boolean; audio?: boolean; batch?: boolean; maxBatchSize?: number };
};

export type PlatformChatMessage = {
    role: "system" | "user" | "assistant";
    content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
};

export type PlatformGenerationResponse = {
    preview?: { url: string };
    previews?: Array<{ url: string; resultOrdinal: number; contentRevision?: string; readable?: boolean; previewReady?: boolean; contentType?: string }>;
    delivery?: "saving" | "review" | "ready";
    progress?: number;
    createdAt?: string;
    stoppedAt?: string;
    billing?: GenerationBilling | null;
    clientContext?: GenerationBillingUpdate["clientContext"];
    id?: string;
    object?: string;
    status?: string;
    model?: string;
    code?: string;
    submissionClosed?: boolean;
    needsReview?: boolean;
    errorCode?: "LIGHT_TASK_WAIT_REVIEW" | "LIGHT_TASK_RESULT_REVIEW";
    data?: Array<{ url?: string; b64_json?: string }>;
    error?: string | { message?: string };
};

type PlatformChatResponse = {
    reply?: string;
    error?: string | { message?: string };
};

let platformModelsCache: PlatformModel[] | null = null;
let platformModelsRequest: { scope: string | null; generation: number; promise: Promise<PlatformModel[]> } | null = null;
let platformModelsScope: string | null = null;
let platformModelsGeneration = 0;

/** Keep browser-only catalog data fenced to the authenticated account that read it. */
export function setPlatformModelsCacheScope(scope: string | null) {
    if (platformModelsScope === scope) return;
    platformModelsScope = scope;
    clearGenerationBilling();
    platformModelsGeneration += 1;
    platformModelsCache = null;
    platformModelsRequest = null;
}

export function invalidatePlatformModelsCache() {
    platformModelsCache = null;
    platformModelsGeneration += 1;
    platformModelsRequest = null;
}

const safeText = (value: unknown) => typeof value === "string" ? value.trim() : "";
const safeBoolean = (value: unknown) => value === true;
const safeNumber = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : undefined;
const safeRatios = (value: unknown) => Array.isArray(value)
    ? value.map(safeText).filter(Boolean)
    : safeText(value).split(",").map((item) => item.trim()).filter(Boolean);

function safeVariants(value: unknown) {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const source = item as Record<string, unknown>;
        const id = safeText(source.id);
        if (!id) return [];
        return [{ id, label: safeText(source.label) || id, ...(safeText(source.description) ? { description: safeText(source.description) } : {}), ...(Array.isArray(source.memberIds) ? { memberIds: source.memberIds.map(safeText).filter(Boolean) } : {}), ...(source.enabled === false ? { enabled: false } : {}), ...(safeBoolean(source.locked) ? { locked: true } : {}) }];
    });
}

function safeImageReferenceLimit(value: unknown) {
    if (!value || typeof value !== "object") return undefined;
    const source = value as Record<string, unknown>;
    const enabled = typeof source.enabled === "boolean" ? source.enabled : undefined;
    const maxCount = safeNumber(source.maxCount);
    const maxSingleMegabytes = safeNumber(source.maxSingleMegabytes);
    const maxTotalMegabytes = safeNumber(source.maxTotalMegabytes);
    const formats = Array.isArray(source.formats) ? source.formats.map(safeText).filter(Boolean) : [];
    if (enabled === undefined && maxCount === undefined && maxSingleMegabytes === undefined && maxTotalMegabytes === undefined && !formats.length) return undefined;
    return {
        ...(enabled !== undefined ? { enabled } : {}),
        ...(maxCount !== undefined ? { maxCount } : {}),
        ...(formats.length ? { formats } : {}),
        ...(maxSingleMegabytes !== undefined ? { maxSingleMegabytes } : {}),
        ...(maxTotalMegabytes !== undefined ? { maxTotalMegabytes } : {}),
    };
}

function safeVideoMaterialLimit(value: unknown) {
    if (!value || typeof value !== "object") return undefined;
    const source = value as Record<string, unknown>;
    if (source.enabled !== true) return source.enabled === false ? { enabled: false } : undefined;
    const image = safeNumber(source.image);
    const video = safeNumber(source.video);
    const audio = safeNumber(source.audio);
    if (![image, video, audio].every((count) => count !== undefined && Number.isInteger(count) && count >= 0)) return undefined;
    return { enabled: true, image, video, audio };
}

function safeImagePromptTextPolicy(value: unknown) {
    if (!value || typeof value !== "object") return undefined;
    const source = value as Record<string, unknown>;
    const warningBytes = safeNumber(source.warningBytes);
    const maxBytes = safeNumber(source.maxBytes);
    const version = safeText(source.version);
    if (source.compiler !== "duoyuan-midjourney-imagine-v1"
        || !Number.isInteger(warningBytes)
        || !Number.isInteger(maxBytes)
        || Number(warningBytes) <= 0
        || Number(maxBytes) < Number(warningBytes)
        || (version && !/^\d+(?:\.\d+)?$/.test(version))) return undefined;
    return {
        compiler: "duoyuan-midjourney-imagine-v1" as const,
        warningBytes: Number(warningBytes),
        maxBytes: Number(maxBytes),
        ...(version ? { version } : {}),
    };
}

const IMAGE_ADJUSTMENT_KEYS = new Set<ImageAdjustmentParameterKey>(["midjourneyStylize", "midjourneyWeird", "midjourneyChaos", "midjourneyImageWeight"]);

function safeImageAdjustmentControls(value: unknown) {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    return value.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const control = entry as Record<string, unknown>;
        const key = safeText(control.key);
        const label = safeText(control.label);
        const tooltip = safeText(control.tooltip);
        const min = safeNumber(control.min);
        const max = safeNumber(control.max);
        const step = safeNumber(control.step);
        const defaultValue = safeNumber(control.defaultValue);
        if (!IMAGE_ADJUSTMENT_KEYS.has(key as ImageAdjustmentParameterKey) || seen.has(key) || !label || min === undefined || max === undefined || step === undefined || defaultValue === undefined) return [];
        if (min > max || step <= 0 || defaultValue < min || defaultValue > max) return [];
        seen.add(key);
        return [{ key: key as ImageAdjustmentParameterKey, label, ...(tooltip ? { tooltip } : {}), min, max, step, defaultValue }];
    });
}

function safeImageGifConfig(value: unknown): import("@/lib/platform-model-parameters").ImageGifPublicConfig | undefined {
    if (!value || typeof value !== "object") return undefined;
    const source = value as Record<string, unknown>;
    const range = (input: unknown) => {
        if (!input || typeof input !== "object") return undefined;
        const row = input as Record<string, unknown>;
        const numbers = [row.min, row.max, row.step, row.default];
        if (!numbers.every(value => Number.isSafeInteger(value) && Number(value) > 0)) return undefined;
        const [min, max, step, defaultValue] = numbers as number[];
        if (max < min || (max - min) % step || defaultValue < min || defaultValue > max || (defaultValue - min) % step) return undefined;
        return { min, max, step, default: defaultValue };
    };
    const frameCount = range(source.frameCount), frameDurationMs = range(source.frameDurationMs);
    if (source.enabled !== true || !frameCount || !frameDurationMs) return undefined;
    const raw = source.complexity as { values?: unknown; default?: unknown } | undefined;
    const options = Array.isArray(raw?.values) ? [...new Set(raw.values.filter((v): v is string => typeof v === "string" && !!v.trim() && v === v.trim() && v !== "auto"))] : [];
    return { enabled: true, frameCount, frameDurationMs, ...(options.length ? { complexity: { values: options, default: typeof raw?.default === "string" && options.includes(raw.default) ? raw.default : "auto" } } : {}) };
}

function safeImageControl(value: unknown) {
    if (!value || typeof value !== "object") return undefined;
    const control = value as Record<string, unknown>;
    if (control.enabled !== true) return undefined;
    return { enabled: true, ...(Array.isArray(control.values) ? { values: control.values.filter((v): v is string => typeof v === "string") } : {}),
        ...(safeText(control.description) ? { description: safeText(control.description) } : {}) };
}

function safeImagePublicConfig(value: unknown) {
    if (!value || typeof value !== "object") return undefined;
    const source = value as Record<string, unknown>;
    if (!Array.isArray(source.cards)) return undefined;
    return {
        version: 1 as const,
        variantOptions: safeVariants(source.variantOptions),
        cards: source.cards.flatMap((item) => {
            if (!item || typeof item !== "object") return [];
            const card = item as Record<string, unknown>;
            const id = safeText(card.id);
            if (!id) return [];
            const rows = Array.isArray(card.sizePricing) ? card.sizePricing.flatMap((row) => {
                if (!row || typeof row !== "object") return [];
                const item = row as Record<string, unknown>;
                const label = safeText(item.label);
                const size = safeText(item.size) || label;
                return size ? [{ ...(label ? { label } : {}), size, aspectRatios: safeRatios(item.aspectRatios), enabled: item.enabled !== false, ...(safeBoolean(item.locked) ? { locked: true } : {}) }] : [];
            }) : [];
            const referenceImageLimit = safeImageReferenceLimit(card.referenceImageLimit);
            const gif = safeImageGifConfig(card.gif);
            const operation = card.imageOperation as { kind?: string; minImages?: number; maxImages?: number } | undefined;
            const imageOperation = operation && (operation.kind === "blend" || operation.kind === "swapFace") && operation.minImages === 2 && operation.maxImages === (operation.kind === "blend" ? 5 : 2) ? { kind: operation.kind, minImages: operation.minImages, maxImages: operation.maxImages } as import("@/lib/platform-model-parameters").ImageOperationPolicy : undefined;
            const adjustmentControls = safeImageAdjustmentControls(card.adjustmentControls);
            const promptTextPolicy = safeImagePromptTextPolicy(card.promptTextPolicy);
            const candidateResultsPerInvocation = safeNumber(card.resultsPerInvocation);
            const resultsPerInvocation = candidateResultsPerInvocation !== undefined && Number.isInteger(candidateResultsPerInvocation) && candidateResultsPerInvocation >= 1 && candidateResultsPerInvocation <= 4 ? candidateResultsPerInvocation : undefined;
            return [{ id, ...(gif ? { gif } : {}), ...(imageOperation ? { imageOperation } : {}), ...(safeText(card.variantGroupId) ? { variantGroupId: safeText(card.variantGroupId) } : {}), enabled: card.enabled !== false, ...(safeBoolean(card.locked) ? { locked: true } : {}), ...(referenceImageLimit ? { referenceImageLimit } : {}), ...Object.fromEntries(["quality", "complexity", "transparentBackground"].flatMap(key => { const control = safeImageControl(card[key]); return control ? [[key, control]] : []; })), ...(adjustmentControls.length ? { adjustmentControls } : {}), ...(promptTextPolicy ? { promptTextPolicy } : {}), ...(resultsPerInvocation !== undefined ? { resultsPerInvocation } : {}), ...(safeBoolean(card.batchEnabled) ? { batchEnabled: true } : {}), ...(safeNumber(card.maxBatchSize) !== undefined ? { maxBatchSize: safeNumber(card.maxBatchSize) } : {}), sizePricing: rows }];
        }),
    };
}

function safeVideoPublicConfig(value: unknown) {
    if (!value || typeof value !== "object") return undefined;
    const source = value as Record<string, unknown>;
    if (!Array.isArray(source.cards)) return undefined;
    return {
        version: 1 as const,
        variantOptions: safeVariants(source.variantOptions),
        generationModes: Array.isArray(source.generationModes) ? source.generationModes.flatMap((item) => {
            if (!item || typeof item !== "object") return [];
            const mode = item as Record<string, unknown>;
            const key = safeText(mode.key);
            return key ? [{ key, label: safeText(mode.label) || key, ...(safeText(mode.tooltip) ? { tooltip: safeText(mode.tooltip) } : {}) }] : [];
        }) : [],
        cards: source.cards.flatMap((item) => {
            if (!item || typeof item !== "object") return [];
            const card = item as Record<string, unknown>;
            const id = safeText(card.id);
            if (!id) return [];
            const modes = Array.isArray(card.modes) ? card.modes.map(safeText).filter(Boolean) : [];
            const rawTooltips = card.modeTooltips && typeof card.modeTooltips === "object" && !Array.isArray(card.modeTooltips)
                ? card.modeTooltips as Record<string, unknown> : undefined;
            const modeTooltips = rawTooltips ? Object.fromEntries(modes.map((key) => [key, safeText(rawTooltips[key])])) : undefined;
            const safeBillingSection = (value: unknown) => {
                if (!value || typeof value !== "object") return undefined;
                const section = value as Record<string, unknown>;
                const sectionResolutions = Array.isArray(section.resolutions) ? section.resolutions.flatMap((row) => {
                    if (!row || typeof row !== "object") return [];
                    const item = row as Record<string, unknown>;
                    const label = safeText(item.label);
                    const size = safeText(item.size) || label;
                    return label && size ? [{ label, size, aspectRatios: safeRatios(item.aspectRatios), enabled: item.enabled !== false }] : [];
                }) : [];
                const sectionRange = section.range && typeof section.range === "object" ? section.range as Record<string, unknown> : undefined;
                const sectionMin = safeNumber(sectionRange?.min); const sectionMax = safeNumber(sectionRange?.max); const sectionStep = safeNumber(sectionRange?.step);
                return {
                    ...(section.durationMode === "range" && sectionMin !== undefined && sectionMax !== undefined && sectionStep !== undefined ? { durationMode: "range", range: { min: sectionMin, max: sectionMax, step: sectionStep } } : {}),
                    durations: Array.isArray(section.durations) ? section.durations.map(safeNumber).filter((item): item is number => item !== undefined) : [],
                    resolutions: sectionResolutions,
                };
            };
            const resolutions = Array.isArray(card.resolutions) ? card.resolutions.flatMap((row) => {
                if (!row || typeof row !== "object") return [];
                const item = row as Record<string, unknown>;
                const label = safeText(item.label);
                const size = safeText(item.size) || label;
                return label && size ? [{ label, size, aspectRatios: safeRatios(item.aspectRatios), enabled: item.enabled !== false, ...(safeBoolean(item.locked) ? { locked: true } : {}) }] : [];
            }) : [];
            const range = card.range && typeof card.range === "object" ? card.range as Record<string, unknown> : undefined;
            const min = safeNumber(range?.min); const max = safeNumber(range?.max); const step = safeNumber(range?.step);
            const videoInput = safeBillingSection(card.videoInput);
            const materialLimit = safeVideoMaterialLimit(card.materialLimit);
            const modePolicies = card.modePolicies && typeof card.modePolicies === "object"
                ? Object.fromEntries(Object.entries(card.modePolicies as Record<string, unknown>).flatMap(([key, value]) => {
                    if (!value || typeof value !== "object") return [];
                    const policy = value as Record<string, unknown>;
                    const durationLimit = policy.videoDurationLimit && typeof policy.videoDurationLimit === "object" ? policy.videoDurationLimit as Record<string, unknown> : undefined;
                    const minSeconds = safeNumber(durationLimit?.minSeconds); const maxSeconds = safeNumber(durationLimit?.maxSeconds);
                    return [[key, {
                        requiresVideoInput: safeBoolean(policy.requiresVideoInput),
                        ...(safeNumber(policy.fixedDuration) !== undefined ? { fixedDuration: safeNumber(policy.fixedDuration) } : {}),
                        ...(safeText(policy.fixedAspectRatio) ? { fixedAspectRatio: safeText(policy.fixedAspectRatio) } : {}),
                        ...(safeBoolean(durationLimit?.enabled) && minSeconds !== undefined && maxSeconds !== undefined
                            ? { videoDurationLimit: { enabled: true, minSeconds, maxSeconds } }
                            : {}),
                    }]];
                }))
                : undefined;
            return [{ id, ...(safeText(card.variantGroupId) ? { variantGroupId: safeText(card.variantGroupId) } : {}), enabled: card.enabled !== false, ...(safeBoolean(card.locked) ? { locked: true } : {}), modes, ...(modeTooltips ? { modeTooltips } : {}), ...(card.durationMode === "range" && min !== undefined && max !== undefined && step !== undefined ? { durationMode: "range", range: { min, max, step } } : {}), durations: Array.isArray(card.durations) ? card.durations.map(safeNumber).filter((item): item is number => item !== undefined) : [], resolutions, ...(safeBoolean(card.allowVideoInput) ? { allowVideoInput: true } : {}), ...(videoInput ? { videoInput } : {}), ...(modePolicies && Object.keys(modePolicies).length ? { modePolicies } : {}), ...(safeBoolean(card.audioGenerationEnabled) ? { audioGenerationEnabled: true } : {}), ...(materialLimit ? { materialLimit } : {}), referenceMediaLimit: safeVideoReferenceMediaLimit(card.referenceMediaLimit), videoDurationLimit: safeVideoReferenceDurationLimit(card.videoDurationLimit), audioDurationLimit: safeVideoReferenceDurationLimit(card.audioDurationLimit) }];
        }),
    };
}

function safeVideoReferenceMediaLimit(value: unknown): import("@/lib/platform-model-parameters").VideoReferenceMediaLimit | undefined {
    if (!value || typeof value !== "object") return undefined;
    const source = value as Record<string, unknown>;
    return Object.fromEntries(["image", "video", "audio"].flatMap((kind) => {
        if (!source[kind] || typeof source[kind] !== "object") return [];
        const rule = source[kind] as Record<string, unknown>;
        const formats = Array.isArray(rule.formats) ? rule.formats.map(safeText).filter(Boolean) : [];
        const maxMegabytes = safeNumber(rule.maxMegabytes);
        const maxSingleMegabytes = kind === "image" ? safeNumber(rule.maxSingleMegabytes) : undefined;
        const maxResolution = kind !== "audio" && /^[2-8]K$/.test(safeText(rule.maxResolution)) ? safeText(rule.maxResolution) : undefined;
        const maxFrameRate = kind === "video" ? safeNumber(rule.maxFrameRate) : undefined;
        const specs = kind === "video" ? Object.fromEntries(["minDimension","maxDimension","minPixels","maxPixels","minAspectRatio","maxAspectRatio","minFrameRate"].flatMap(key => {
            const value = safeNumber(rule[key]);
            return value && value > 0 ? [[key, value]] : [];
        })) : {};
        return [[kind, { ...(formats.length ? { formats } : {}),
            ...(maxMegabytes && maxMegabytes > 0 ? { maxMegabytes } : {}),
            ...(maxSingleMegabytes && maxSingleMegabytes > 0 ? { maxSingleMegabytes } : {}),
            ...(maxResolution ? { maxResolution } : {}), ...(maxFrameRate && maxFrameRate > 0 ? { maxFrameRate } : {}), ...specs,
        }]];
    }));
}

function safeVideoReferenceDurationLimit(value: unknown) {
    if (!value || typeof value !== "object") return undefined;
    const source = value as Record<string, unknown>;
    return { enabled: source.enabled === true, ...Object.fromEntries(["minSeconds", "maxSeconds", "totalMaxSeconds"].flatMap((key) => {
        const number = safeNumber(source[key]);
        return number !== undefined && number >= 0 ? [[key, number]] : [];
    })) };
}

function safeAudioPublicConfig(value: unknown) {
    if (!value || typeof value !== "object") return undefined;
    const source = value as Record<string, unknown>;
    if (!Array.isArray(source.cards)) return undefined;
    const cards = source.cards.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const card = item as Record<string, unknown>;
        const id = safeText(card.id);
        const lane: "music" | "speech" | "" = card.lane === "music" || card.lane === "speech" ? card.lane : "";
        if (!id || !lane) return [];
        const music = card.music && typeof card.music === "object" ? card.music as Record<string, unknown> : undefined;
        const speech = card.speech && typeof card.speech === "object" ? card.speech as Record<string, unknown> : undefined;
        return [{
            id,
            lane,
            enabled: card.enabled !== false,
            ...(safeBoolean(card.locked) ? { locked: true } : {}),
            ...(safeText(card.displayName) ? { displayName: safeText(card.displayName) } : {}),
            ...(safeText(card.sceneLabel) ? { sceneLabel: safeText(card.sceneLabel) } : {}),
            ...(safeText(card.promptPlaceholder) ? { promptPlaceholder: safeText(card.promptPlaceholder) } : {}),
            ...(safeText(card.interfaceType) ? { interfaceType: safeText(card.interfaceType) } : {}),
            ...(lane === "music" && music ? { music: {
                supportsInstrumental: safeBoolean(music.supportsInstrumental),
                supportsCustomLyrics: safeBoolean(music.supportsCustomLyrics),
                supportsLyricsOptimizer: safeBoolean(music.supportsLyricsOptimizer),
                ...(safeText(music.defaultMode) ? { defaultMode: safeText(music.defaultMode) } : {}),
                ...(safeText(music.outputFormat) ? { outputFormat: safeText(music.outputFormat) } : {}),
            } } : {}),
            ...(lane === "speech" && speech ? { speech: {
                requiresVoiceId: safeBoolean(speech.requiresVoiceId),
                supportsVoiceClone: safeBoolean(speech.supportsVoiceClone),
                supportsSubtitles: safeBoolean(speech.supportsSubtitles),
                ...(safeText(speech.defaultVoiceId) ? { defaultVoiceId: safeText(speech.defaultVoiceId) } : {}),
                ...(safeText(speech.defaultOutputFormat) ? { defaultOutputFormat: safeText(speech.defaultOutputFormat) } : {}),
                ...(speech.capabilities && typeof speech.capabilities === "object" ? { capabilities: {
                    speechSynthesis: safeBoolean((speech.capabilities as Record<string, unknown>).speechSynthesis),
                    voiceDesign: safeBoolean((speech.capabilities as Record<string, unknown>).voiceDesign),
                    voiceClone: safeBoolean((speech.capabilities as Record<string, unknown>).voiceClone),
                } } : {}),
                ...(speech.languageSupport && typeof speech.languageSupport === "object" ? { languageSupport: {
                    ...(Array.isArray((speech.languageSupport as Record<string, unknown>).voiceDesign) ? { voiceDesign: ((speech.languageSupport as Record<string, unknown>).voiceDesign as unknown[]).map(safeText).filter(Boolean) } : {}),
                    ...(Array.isArray((speech.languageSupport as Record<string, unknown>).voiceClone) ? { voiceClone: ((speech.languageSupport as Record<string, unknown>).voiceClone as unknown[]).map(safeText).filter(Boolean) } : {}),
                } } : {}),
                ...(speech.voiceCloneUpload && typeof speech.voiceCloneUpload === "object" ? { voiceCloneUpload: {
                    ...(Array.isArray((speech.voiceCloneUpload as Record<string, unknown>).allowedFormats) ? { allowedFormats: ((speech.voiceCloneUpload as Record<string, unknown>).allowedFormats as unknown[]).map(safeText).filter(Boolean) } : {}),
                    ...(safeBoolean((speech.voiceCloneUpload as Record<string, unknown>).durationLimitEnabled) ? { durationLimitEnabled: true } : {}),
                    ...(safeNumber((speech.voiceCloneUpload as Record<string, unknown>).minDurationSeconds) !== undefined ? { minDurationSeconds: safeNumber((speech.voiceCloneUpload as Record<string, unknown>).minDurationSeconds) } : {}),
                    ...(safeNumber((speech.voiceCloneUpload as Record<string, unknown>).maxDurationSeconds) !== undefined ? { maxDurationSeconds: safeNumber((speech.voiceCloneUpload as Record<string, unknown>).maxDurationSeconds) } : {}),
                } } : {}),
            } } : {}),
        }];
    });
    return { version: 1 as const, ...(safeText(source.displayName) ? { displayName: safeText(source.displayName) } : {}), cards };
}

/** Convert the remote catalog into a deliberately narrow, credential-free client shape. */
export function sanitizePlatformModel(value: unknown): PlatformModel | null {
    if (!value || typeof value !== "object") return null;
    const source = value as Record<string, unknown>;
    const id = safeText(source.id);
    if (!id) return null;
    const capabilities = source.capabilities && typeof source.capabilities === "object" ? source.capabilities as Record<string, unknown> : {};
    return {
        id,
        ...(Array.isArray(source.reasoningEfforts) ? { reasoningEfforts: source.reasoningEfforts.filter(isReasoningEffort) } : {}),
        ...(source.assistantToolCalling === 'native' || source.assistantToolCalling === 'structured' || source.assistantToolCalling === 'unsupported' ? {assistantToolCalling:source.assistantToolCalling} : {}),
        ...(source.locked === true ? { locked: true } : {}),
        ...(safeText(source.model) ? { model: safeText(source.model) } : {}),
        ...(safeText(source.displayName) ? { displayName: safeText(source.displayName) } : {}),
        ...(source.type === "llm" ? { type: "text" as const } : source.type === "image" || source.type === "video" || source.type === "text" || source.type === "audio" ? { type: source.type } : {}),
        capabilities: {
            ...(safeBoolean(capabilities.image) ? { image: true } : {}),
            ...(safeBoolean(capabilities.video) ? { video: true } : {}),
            ...(safeBoolean(capabilities.text) ? { text: true } : {}),
            ...(safeBoolean(capabilities.audio) ? { audio: true } : {}),
            ...(safeBoolean(capabilities.batch) ? { batch: true } : {}),
            ...(safeNumber(capabilities.maxBatchSize) !== undefined ? { maxBatchSize: safeNumber(capabilities.maxBatchSize) } : {}),
        },
        ...(safeImagePublicConfig(source.imageModelPublicConfig) ? { imageModelPublicConfig: safeImagePublicConfig(source.imageModelPublicConfig) } : {}),
        ...(safeVideoPublicConfig(source.videoModelPublicConfig) ? { videoModelPublicConfig: safeVideoPublicConfig(source.videoModelPublicConfig) } : {}),
        ...(safeAudioPublicConfig(source.audioModelPublicConfig) ? { audioModelPublicConfig: safeAudioPublicConfig(source.audioModelPublicConfig) } : {}),
    };
}

/** Use the backend's existing authenticated LLM route; provider credentials never enter the browser. */
export async function requestPlatformChat(modelId: string, messages: PlatformChatMessage[], signal?: AbortSignal) {
    try {
        const response = await axios.post<PlatformChatResponse>("/api/chat", { modelId, messages }, { headers: { "Content-Type": "application/json" }, signal });
        if (response.data.error) throw platformRequestError(response.data, apiText("requestFailed"));
        return safeText(response.data.reply);
    } catch (error) {
        if (axios.isCancel(error)) throw error;
        if (axios.isAxiosError(error)) throw platformRequestError(error.response?.data, apiText("requestFailed"), error.response?.status);
        throw error instanceof Error ? error : new Error(apiText("requestFailed"));
    }
}



export function platformModelId(config: AiConfig, value?: string) {
    return normalizeRemoteModelValue(value || config.model || config.imageModel);
}

export function isPlatformErrorCode(error: unknown, code: string) {
    return error instanceof Error && (error as Error & { code?: string }).code === code;
}

export async function fetchPlatformModels() {
    if (platformModelsCache) return platformModelsCache;
    const scope = platformModelsScope;
    const generation = platformModelsGeneration;
    if (platformModelsRequest && platformModelsRequest.scope === scope && platformModelsRequest.generation === generation) return platformModelsRequest.promise;
    const pending = (async () => {
    try {
        const response = await axios.get<{ data?: PlatformModel[] }>(platformApiUrl("models"));
        const models = (response.data.data || []).map(sanitizePlatformModel).filter((model): model is PlatformModel => Boolean(model));
        // A late response remains valid for the caller that started it, but must not
        // repopulate a newer account's cache.
        if (platformModelsScope === scope && platformModelsGeneration === generation) platformModelsCache = models;
        return models;
    } catch (error) {
        if (axios.isAxiosError(error)) throw platformRequestError(error.response?.data, apiText("modelReadFailed"), error.response?.status);
        throw platformRequestError(undefined, apiText("modelReadFailed"));
    }
    })();
    const request = { scope, generation, promise: pending };
    platformModelsRequest = request;
    try {
        return await pending;
    } finally {
        if (platformModelsRequest === request) platformModelsRequest = null;
    }
}

/** Resolve a picker value to the backend's stable model id. */
export async function resolvePlatformModelId(config: AiConfig, value?: string, capability?: ModelCapability) {
    const raw = value || config.model || config.imageModel;
    if (!normalizeRemoteModelValue(raw)) return "";
    let models: PlatformModel[];
    try { models = await fetchPlatformModels(); } catch { return ""; }
    const model = matchRemoteModel(models, raw, capability);
    if (model?.locked) throw new Error("即将上架");
    return model?.id || "";
}

export async function resolvePlatformModel(config: AiConfig, value?: string, capability?: ModelCapability) {
    const raw = value || config.model || config.imageModel;
    try {
        return matchRemoteModel(await fetchPlatformModels(), raw, capability) || null;
    } catch {
        return null;
    }
}

export async function createPlatformGeneration(path: "images/generations" | "images/edits" | "videos" | "audios", body: Record<string, unknown>, signal?: AbortSignal, receiptTimeoutMs = path === "videos" ? PLATFORM_VIDEO_OBSERVATION_TIMEOUT_MS : PLATFORM_IMAGE_OBSERVATION_TIMEOUT_MS) {
    const scope = platformModelsScope; const generation = platformModelsGeneration;
    const expectedTaskId = typeof body.requestId === "string" ? body.requestId : "";
    const request = createPlatformRequestSignal(signal, receiptTimeoutMs);
    try {
        const response = await withPlatformCanvasGenerationSession(body, (editorSessionId) => axios.post<PlatformGenerationResponse>(
            platformApiUrl(path),
            body,
            {
                headers: {
                    "Content-Type": "application/json",
                    ...(editorSessionId ? { "X-Canvas-Editor-Session": editorSessionId } : {}),
                },
                signal: request.signal,
            },
        ));
        const payload = response.data;
        if (scope === platformModelsScope && generation === platformModelsGeneration) publishGenerationBillingForTask(payload, expectedTaskId);
        if (((payload.error && payload.needsReview !== true) || isResultlessTerminalFailure(payload)) && !hasGenerationResult(payload)) throw platformRequestError(payload, apiText("requestFailed"), response.status);
        return payload;
    } catch (error) {
        if (axios.isCancel(error)) {
            if (signal?.aborted || !request.didTimeout()) throw error;
            throw platformRequestError({
                code: "PLATFORM_GENERATION_RECEIPT_TIMEOUT",
                taskId: expectedTaskId,
                error: "平台暂未返回创建回执，本轮查询已暂停，可继续查询原任务。",
            }, apiText("requestFailed"), 408, false);
        }
        if (axios.isAxiosError(error)) {
            const payload = error.response?.data as PlatformGenerationResponse | undefined;
            if (scope === platformModelsScope && payload?.code === "LIGHT_MODEL_UNAVAILABLE") invalidatePlatformModelsCache();
            if (payload && scope === platformModelsScope && generation === platformModelsGeneration) publishGenerationBillingForTask(payload, expectedTaskId);
            if (error.response?.status === 502 && payload && hasGenerationResult(payload)) return payload;
            throw platformRequestError(payload, apiText("requestFailed"), error.response?.status);
        }
        throw error instanceof Error ? error : new Error(apiText("requestFailed"));
    } finally {
        request.dispose();
    }
}

function hasGenerationResult(payload: PlatformGenerationResponse) {
    return hasPlatformGenerationResult(payload.data);
}

function isResultlessTerminalFailure(payload: PlatformGenerationResponse) {
    return payload.status?.trim().toLowerCase() === "failed" && !hasGenerationResult(payload);
}

export function readPlatformVideoTask(id: string, signal?: AbortSignal, timeoutMs = PLATFORM_TASK_READ_TIMEOUT_MS) {
    return readPlatformGenerationTask(`videos/${encodeURIComponent(id)}`, apiText("videoTaskQueryFailed"), signal, id, timeoutMs);
}

export function readPlatformImageTask(id: string, signal?: AbortSignal, timeoutMs = PLATFORM_TASK_READ_TIMEOUT_MS) {
    return readPlatformGenerationTask(`images/generations/${encodeURIComponent(id)}`, "查询图片生成任务失败，请稍后重试", signal, id, timeoutMs);
}

/** Manual recovery only. Unknown submissions and normal reads never restart archival. */
export async function recoverPlatformImageArchive(id: string, signal?: AbortSignal) {
    return recoverPlatformMediaArchive("image", id, signal);
}

export async function recoverPlatformMediaArchive(kind: "image" | "audio", id: string, signal?: AbortSignal) {
    const task = await (kind === "image" ? readPlatformImageTask : readPlatformAudioTask)(id, signal);
    signal?.throwIfAborted();
    if (task.id !== id) throw new Error("原任务编号不一致，已停止恢复");
    if (task.delivery !== "review") return;
    const request = createPlatformRequestSignal(signal, PLATFORM_TASK_READ_TIMEOUT_MS);
    try {
        await axios.post(platformApiUrl(`${kind}s/${encodeURIComponent(id)}/archive/retry`), {}, { signal: request.signal });
    } catch (error) {
        if (axios.isAxiosError(error)) throw platformRequestError(error.response?.data, "原件恢复暂未确认，请稍后查询原任务", error.response?.status);
        throw error;
    } finally {
        request.dispose();
    }
}

export function readPlatformAudioTask(id: string, signal?: AbortSignal, timeoutMs = PLATFORM_TASK_READ_TIMEOUT_MS) {
    return readPlatformGenerationTask(`audios/${encodeURIComponent(id)}`, "查询音频生成任务失败，请稍后重试", signal, id, timeoutMs);
}

async function readPlatformGenerationTask(path: string, fallback: string, signal?: AbortSignal, expectedTaskId?: string, timeoutMs = PLATFORM_TASK_READ_TIMEOUT_MS) {
    const scope = platformModelsScope; const generation = platformModelsGeneration;
    const request = createPlatformRequestSignal(signal, timeoutMs);
    try {
        const response = await axios.get<PlatformGenerationResponse>(platformApiUrl(path), { signal: request.signal });
        if (scope === platformModelsScope && generation === platformModelsGeneration) publishGenerationBillingForTask(response.data, expectedTaskId);
        // Preserve usable partial media, while giving result-less terminal
        // failures the same structured identity as a non-2xx task response.
        if (((response.data.error && response.data.status !== "failed" && !response.data.needsReview) || isResultlessTerminalFailure(response.data)) && !hasGenerationResult(response.data)) throw platformRequestError(response.data, fallback, response.status);
        return response.data;
    } catch (error) {
        if (axios.isCancel(error)) {
            if (signal?.aborted || !request.didTimeout()) throw error;
            throw platformRequestError({
                code: "PLATFORM_TASK_READ_TIMEOUT",
                taskId: expectedTaskId,
                error: "单次任务查询等待超时，本轮查询已暂停，可继续查询原任务。",
            }, fallback, 408, false);
        }
        if (axios.isAxiosError(error)) {
            const payload = error.response?.data as PlatformGenerationResponse | undefined;
            if (payload && scope === platformModelsScope && generation === platformModelsGeneration) publishGenerationBillingForTask(payload, expectedTaskId);
            if (error.response?.status === 502 && payload && hasGenerationResult(payload)) return payload;
            throw platformRequestError(payload, fallback, error.response?.status);
        }
        throw error instanceof Error ? error : new Error(fallback);
    } finally {
        request.dispose();
    }
}

function publishGenerationBillingForTask(payload: PlatformGenerationResponse, expectedTaskId: string | undefined) {
    if (!expectedTaskId || !hasMatchingPlatformTaskIdentity(payload, expectedTaskId)) return;
    publishGenerationBilling(payload);
}

export function platformVideoContentUrl(id: string) {
    return platformApiUrl(`videos/${encodeURIComponent(id)}/content`);
}

export function platformAudioContentUrl(id: string) {
    return platformApiUrl(`audios/${encodeURIComponent(id)}/content`);
}

function platformImageTaskContentPath(source: string) {
    let url: URL;
    try {
        if (source.startsWith("/")) {
            if (source.startsWith("//")) return;
            url = new URL(source, "http://canvas.invalid");
        } else {
            if (typeof window === "undefined") return;
            url = new URL(source);
            if (url.origin !== window.location.origin || url.username || url.password) return;
        }
    } catch { return; }
    if (!/^\/api\/v1\/images\/[^/?#]+\/content$/u.test(url.pathname) || url.hash || !/^\?index=(?:0|[1-9]\d*)$/u.test(url.search)) return;
    const ordinal = Number(url.search.slice("?index=".length));
    if (!Number.isSafeInteger(ordinal)) return;
    return { path: url.pathname + url.search, taskId: url.pathname.split("/")[4], ordinal };
}

export function platformImageTaskResultIdentity(source: string) {
    const parsed = platformImageTaskContentPath(source);
    return parsed ? { taskId: parsed.taskId, ordinal: parsed.ordinal } : undefined;
}

export function platformImageTaskResultOrdinal(source: string) {
    return platformImageTaskContentPath(source)?.ordinal;
}

export function platformImageContentUrl(source: string) {
    return platformImageTaskContentPath(source)?.path || `${platformApiUrl("images/content")}?source=${encodeURIComponent(source)}`;
}

async function platformDownloadErrorPayload(value: unknown) {
    if (typeof Blob === "undefined" || !(value instanceof Blob)) return value;
    try {
        return JSON.parse(await value.text()) as unknown;
    } catch {
        return value;
    }
}

/** Download a completed platform video through the same error boundary as every other platform request. */
export async function downloadPlatformVideoContent(id: string, signal?: AbortSignal) {
    try {
        const response = await axios.get<Blob>(platformVideoContentUrl(id), { responseType: "blob", signal });
        return response.data;
    } catch (error) {
        if (axios.isCancel(error)) throw error;
        if (axios.isAxiosError(error)) throw platformRequestError(await platformDownloadErrorPayload(error.response?.data), apiText("videoDownloadFailed"), error.response?.status);
        throw error instanceof Error ? error : new Error(apiText("videoDownloadFailed"));
    }
}

export async function downloadPlatformAudioContent(id: string, signal?: AbortSignal) {
    try {
        const response = await axios.get<Blob>(platformAudioContentUrl(id), { responseType: "blob", signal });
        return response.data;
    } catch (error) {
        if (axios.isCancel(error)) throw error;
        if (axios.isAxiosError(error)) throw platformRequestError(await platformDownloadErrorPayload(error.response?.data), apiText("audioGenerationFailed"), error.response?.status);
        throw error instanceof Error ? error : new Error(apiText("audioGenerationFailed"));
    }
}

/** Download an owner-checked platform image through the same-origin content route. */
export async function downloadPlatformImageContent(source: string, signal?: AbortSignal): Promise<Blob> {
    try {
        const response = await axios.get<Blob>(platformImageContentUrl(source), { responseType: "blob", signal });
        return response.data;
    } catch (error) {
        if (axios.isCancel(error)) throw error;
        if (axios.isAxiosError(error)) throw platformRequestError(await platformDownloadErrorPayload(error.response?.data), apiText("requestFailed"), error.response?.status);
        throw error instanceof Error ? error : new Error(apiText("requestFailed"));
    }
}
