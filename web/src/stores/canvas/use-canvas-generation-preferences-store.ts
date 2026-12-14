import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { browserPreferenceStorage } from "@/lib/browser-preference-storage";
import { defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { imageParameterPatch, videoParameterPatch, normalizeVideoParametersForSelection, selectAudioModelParameters, selectImageModelParameters, selectVideoModelParameters, type PlatformModelParameters } from "@/lib/platform-model-parameters";
import type { CanvasGenerationMode, CanvasNodeMetadata } from "@/types/canvas";

export type CanvasGenerationPreferenceChannel = "remote" | "local";
export type CanvasGenerationPreferenceSnapshot = {
    model: string;
    imageVariantId?: string;
    imageOutputFormat?: string;
    imageGifFrameCount?: string;
    imageGifFrameDurationMs?: string;
    optionImageGifQuality?: string;
    imageGifComplexity?: string;
    imageComplexity?: string;
    background?: string;

    imageAspectRatio?: string;
    quality?: string;
    size?: string;
    count?: number;
    videoVariantId?: string;
    videoAspectRatio?: string;
    videoMode?: string;
    vquality?: string;
    seconds?: string;
    generateAudio?: string;
    reasoningEffort?: NonNullable<CanvasNodeMetadata["reasoningEffort"]>;
    textCount?: number;
    audioVoice?: string;
    audioFormat?: string;
    audioSpeed?: string;
    audioLane?: string;
    audioCardId?: string;
    audioMusicMode?: string;
    audioLyrics?: string;
    audioSubtitleEnable?: string;
    audioVoiceAction?: string;
    audioVoiceSourceMode?: string;
    audioVoiceSourceType?: string;
    audioVoiceLibraryEntryId?: string;
    audioVolume?: string;
    audioRate?: string;
    audioPitch?: string;
    audioLanguageHint?: string;
};

type CanvasGenerationPreferenceScope = {
    lastModel: string;
    models: Record<string, CanvasGenerationPreferenceSnapshot>;
    /** Video keeps one local habit per backend version; other modes stay model-scoped. */
    imageVersions?: Record<string, Record<string, { lastFormat: string; formats: Record<string, CanvasGenerationPreferenceSnapshot> }>>;
    videoVersions?: Record<string, Record<string, CanvasGenerationPreferenceSnapshot>>;
};

export type CanvasGenerationPreferences = Record<CanvasGenerationPreferenceChannel, Partial<Record<CanvasGenerationMode, CanvasGenerationPreferenceScope>>>;

type CanvasGenerationPreferencesStore = {
    preferences: CanvasGenerationPreferences;
    remember: (channel: CanvasGenerationPreferenceChannel, mode: CanvasGenerationMode, snapshot: CanvasGenerationPreferenceSnapshot) => void;
};

const preferenceModes: CanvasGenerationMode[] = ["image", "video", "text", "audio"];
const reasoningEfforts = new Set<NonNullable<CanvasNodeMetadata["reasoningEffort"]>>(["auto", "low", "medium", "high", "xhigh"]);

export const CANVAS_GENERATION_PREFERENCES_KEY = "infinite-canvas:generation-preferences";

/** Browser-only working habits. Only an explicit node edit or manual creation copies a snapshot into a document. */
export const useCanvasGenerationPreferencesStore = create<CanvasGenerationPreferencesStore>()(
    persist(
        (set) => ({
            preferences: { remote: {}, local: {} },
            remember: (channel, mode, snapshot) => {
                const safeSnapshot = normalizeSnapshot(mode, snapshot);
                if (!safeSnapshot) return;
                set((state) => {
                    const channelPreferences = state.preferences[channel] || {};
                    const scope = channelPreferences[mode] || { lastModel: "", models: {} };
                    const videoVersions = mode === "video" && safeSnapshot.videoVariantId
                        ? {
                            ...scope.videoVersions,
                            [safeSnapshot.model]: {
                                ...scope.videoVersions?.[safeSnapshot.model],
                                [safeSnapshot.videoVariantId]: safeSnapshot,
                            },
                        }
                        : scope.videoVersions;
                    const imageVersions = mode === "image" ? rememberImageFormat(scope.imageVersions, safeSnapshot) : scope.imageVersions;
                    return {
                        preferences: {
                            ...state.preferences,
                            [channel]: {
                                ...channelPreferences,
                                [mode]: {
                                    lastModel: safeSnapshot.model,
                                    models: { ...scope.models, [safeSnapshot.model]: safeSnapshot },
                                    ...(videoVersions ? { videoVersions } : {}),
                                    ...(imageVersions ? { imageVersions } : {}),
                                },
                            },
                        },
                    };
                });
            },
        }),
        {
            name: CANVAS_GENERATION_PREFERENCES_KEY,
            storage: createJSONStorage(() => browserPreferenceStorage),
            partialize: (state) => ({ preferences: state.preferences }),
            merge: (persisted, current) => ({ ...current, preferences: normalizePreferences((persisted as Partial<CanvasGenerationPreferencesStore> | undefined)?.preferences) }),
        },
    ),
);

export function canvasGenerationPreferenceChannel(config: Pick<AiConfig, "channelMode">): CanvasGenerationPreferenceChannel {
    return config.channelMode === "local" ? "local" : "remote";
}

export function canvasGenerationPreferenceSnapshot(mode: CanvasGenerationMode, model: string, config: Pick<AiConfig, "imageVariantId" | "imageOutputFormat" | "imageGifFrameCount" | "imageGifFrameDurationMs" | "optionImageGifQuality" | "imageGifComplexity" | "imageComplexity" | "background" | "imageAspectRatio" | "quality" | "size" | "count" | "videoVariantId" | "videoAspectRatio" | "videoMode" | "vquality" | "videoSeconds" | "videoGenerateAudio" | "reasoningEffort" | "audioVoice" | "audioFormat" | "audioSpeed" | "audioLane" | "audioCardId" | "audioMusicMode" | "audioLyrics" | "audioSubtitleEnable" | "audioVoiceAction" | "audioVoiceSourceMode" | "audioVoiceSourceType" | "audioVoiceLibraryEntryId" | "audioVolume" | "audioRate" | "audioPitch" | "audioLanguageHint"> & { textCount?: number }): CanvasGenerationPreferenceSnapshot | null {
    const selectedModel = text(model);
    if (!selectedModel) return null;
    if (mode === "image") return { ...imageFormatFields(config), model: selectedModel, imageVariantId: text(config.imageVariantId), imageAspectRatio: text(config.imageAspectRatio), quality: text(config.quality), size: text(config.size), count: positiveCount(config.count) || 1 };
    if (mode === "video") return { model: selectedModel, videoVariantId: text(config.videoVariantId), videoAspectRatio: text(config.videoAspectRatio), videoMode: text(config.videoMode), vquality: text(config.vquality), size: text(config.size), seconds: text(config.videoSeconds), generateAudio: text(config.videoGenerateAudio) || "true" };
    if (mode === "text") return { model: selectedModel, reasoningEffort: reasoningEfforts.has(config.reasoningEffort || "auto") ? config.reasoningEffort || "auto" : "auto", textCount: positiveCount(config.textCount) || 1 };
    return { model: selectedModel, audioVoice: text(config.audioVoice), audioFormat: text(config.audioFormat), audioSpeed: text(config.audioSpeed), audioLane: text(config.audioLane), audioCardId: text(config.audioCardId), audioMusicMode: text(config.audioMusicMode), audioLyrics: String(config.audioLyrics || ""), audioSubtitleEnable: text(config.audioSubtitleEnable) || "true", audioVoiceAction: text(config.audioVoiceAction) || "speech_synthesis", audioVoiceSourceMode: text(config.audioVoiceSourceMode) || "library", audioVoiceSourceType: text(config.audioVoiceSourceType), audioVoiceLibraryEntryId: text(config.audioVoiceLibraryEntryId), audioVolume: text(config.audioVolume) || "50", audioRate: text(config.audioRate) || "1", audioPitch: text(config.audioPitch) || "1", audioLanguageHint: text(config.audioLanguageHint) || "zh" };
}

/** A new manual node uses only an explicitly saved model choice. Missing preferences retain the legacy empty-node behavior. */
export function canvasGenerationCreationPatch(preferences: CanvasGenerationPreferences, channel: CanvasGenerationPreferenceChannel, mode: CanvasGenerationMode, isUsableModel?: (model: string) => boolean): Partial<CanvasNodeMetadata> | null {
    const scope = preferences[channel]?.[mode];
    const model = text(scope?.lastModel);
    const snapshot = model ? scope?.models?.[model] : undefined;
    if (!snapshot || (isUsableModel && !isUsableModel(model))) return null;
    return canvasGenerationSnapshotPatch(mode, snapshot);
}

/** An explicit model switch starts from that model's own settings, never from the node or another model. */
export function canvasGenerationModelSwitchPatch(preferences: CanvasGenerationPreferences, channel: CanvasGenerationPreferenceChannel, mode: CanvasGenerationMode, model: string, platformModel?: PlatformModelParameters): Partial<CanvasNodeMetadata> | null {
    const selectedModel = text(model);
    if (!selectedModel) return null;
    const saved = preferences[channel]?.[mode]?.models?.[selectedModel];
    let snapshot = saved || defaultSnapshot(mode, selectedModel, platformModel);
    if (mode === "image" && platformModel) {
        const normalized = imageParameterPatch(platformModel, { ...snapshot, count: String(snapshot.count || 1) }, true);
        snapshot = { ...snapshot, ...normalized, count: Number(normalized.count || snapshot.count || 1) };
    }
    if (mode === "video" && platformModel) {
        const normalized = videoParameterPatch(platformModel, {
            videoVariantId: snapshot.videoVariantId,
            videoAspectRatio: snapshot.videoAspectRatio,
            videoMode: snapshot.videoMode,
            vquality: snapshot.vquality,
            size: snapshot.size,
            videoSeconds: snapshot.seconds,
            videoGenerateAudio: snapshot.generateAudio,
        }, { repairInvalid: true });
        if (normalized.videoMode) snapshot = {
            ...snapshot,
            videoVariantId: normalized.videoVariantId,
            videoAspectRatio: normalized.videoAspectRatio,
            videoMode: normalized.videoMode,
            vquality: normalized.vquality,
            size: normalized.size,
            seconds: normalized.videoSeconds,
            generateAudio: normalized.videoGenerateAudio,
        };
    }
    if (mode === "audio" && platformModel) {
        const view = selectAudioModelParameters(platformModel, saved || {});
        if (view.hasPublicConfig && view.card) {
            return {
                model,
                ...canvasGenerationSnapshotPatch(mode, snapshot),
                audioVoice: view.voiceId,
                audioLane: view.card.lane,
                audioCardId: view.card.id,
                audioMusicMode: view.musicMode,
                audioVoiceAction: view.voiceAction,
                audioLanguageHint: view.languageHint,
                audioCloneConsentConfirmed: "false",
            };
        }
    }
    const patch = canvasGenerationSnapshotPatch(mode, snapshot);
    // These legacy node fields affect a request but have no canvas control. An
    // explicit model change must still remove a value left by the prior model.
    if (mode === "image") return { ...patch, background: defaultConfig.background };
    if (mode === "video") return { ...patch, watermark: defaultConfig.videoWatermark };
    return patch;
}

/** A version click is explicit: restore that version's habit, then make the entire card valid in one patch. */
export function canvasGenerationVideoVariantSwitchPatch(preferences: CanvasGenerationPreferences, channel: CanvasGenerationPreferenceChannel, model: string, videoVariantId: string, platformModel?: PlatformModelParameters, context: import("@/lib/platform-model-parameters").VideoSelectionContext = {}): Partial<CanvasNodeMetadata> | null {
    const selectedModel = text(model);
    const selectedVariant = text(videoVariantId);
    if (!selectedModel || !selectedVariant) return null;
    const saved = videoVariantSnapshot(preferences[channel]?.video, selectedModel, selectedVariant);
    const base = saved || { ...defaultSnapshot("video", selectedModel, platformModel), videoVariantId: selectedVariant };
    const normalized = platformModel
        ? normalizeVideoParametersForSelection(platformModel, saved ? {
            videoVariantId: selectedVariant,
            videoAspectRatio: base.videoAspectRatio,
            videoMode: base.videoMode,
            vquality: base.vquality,
            size: base.size,
            videoSeconds: base.seconds,
            videoGenerateAudio: base.generateAudio,
        } : { ...videoParameterPatch(platformModel, { videoVariantId: selectedVariant }, { ...context, repairInvalid: true }), videoVariantId: selectedVariant }, context)
        : null;
    if (platformModel?.videoModelPublicConfig?.cards?.length && !normalized) return null;
    const snapshot: CanvasGenerationPreferenceSnapshot = {
        ...base,
        model: selectedModel,
        videoVariantId: selectedVariant,
        ...(normalized ? {
            videoMode: normalized.videoMode,
            vquality: normalized.vquality,
            size: normalized.size,
            videoAspectRatio: normalized.videoAspectRatio,
            seconds: normalized.videoSeconds,
            generateAudio: normalized.videoGenerateAudio,
        } : {}),
    };
    return { ...canvasGenerationSnapshotPatch("video", snapshot), watermark: defaultConfig.videoWatermark };
}

export function canvasGenerationSnapshotPatch(mode: CanvasGenerationMode, snapshot: CanvasGenerationPreferenceSnapshot): Partial<CanvasNodeMetadata> {
    if (mode === "image") {
        return { ...imageFormatFields(snapshot), model: snapshot.model, imageVariantId: snapshot.imageVariantId || "", imageAspectRatio: snapshot.imageAspectRatio || "", quality: snapshot.quality || "", size: snapshot.size || "", count: snapshot.count || 1 };
    }
    if (mode === "video") {
        return { model: snapshot.model, videoVariantId: snapshot.videoVariantId || "", videoAspectRatio: snapshot.videoAspectRatio || "", videoMode: snapshot.videoMode || "", vquality: snapshot.vquality || "", size: snapshot.size || "", seconds: snapshot.seconds || "", generateAudio: snapshot.generateAudio || "true" };
    }
    if (mode === "text") return { model: snapshot.model, reasoningEffort: snapshot.reasoningEffort || "auto", textCount: snapshot.textCount || 1 };
    return { model: snapshot.model, audioVoice: snapshot.audioVoice || "", audioFormat: snapshot.audioFormat || "", audioSpeed: snapshot.audioSpeed || "", audioLane: snapshot.audioLane || "", audioCardId: snapshot.audioCardId || "", audioMusicMode: snapshot.audioMusicMode || "adaptive", audioLyrics: snapshot.audioLyrics || "", audioSubtitleEnable: snapshot.audioSubtitleEnable || "true", audioVoiceAction: snapshot.audioVoiceAction || "speech_synthesis", audioVoiceSourceMode: snapshot.audioVoiceSourceMode || "library", audioVoiceSourceType: snapshot.audioVoiceSourceType || "", audioVoiceLibraryEntryId: snapshot.audioVoiceLibraryEntryId || "", audioVolume: snapshot.audioVolume || "50", audioRate: snapshot.audioRate || "1", audioPitch: snapshot.audioPitch || "1", audioLanguageHint: snapshot.audioLanguageHint || "zh", audioCloneConsentConfirmed: "false" };
}

function defaultSnapshot(mode: CanvasGenerationMode, model: string, platformModel?: PlatformModelParameters): CanvasGenerationPreferenceSnapshot {
    if (mode === "image" && platformModel) {
        const view = selectImageModelParameters(platformModel, {}, true);
        if (view.hasPublicConfig) return { model, imageVariantId: view.variantId, imageAspectRatio: view.ratio, quality: view.quality, size: view.size, count: positiveCount(view.count) || 1 };
    }
    if (mode === "video" && platformModel) {
        const view = selectVideoModelParameters(platformModel, {}, { repairInvalid: true });
        if (view.hasPublicConfig) return { model, videoVariantId: view.variantId, videoAspectRatio: view.ratio, videoMode: view.mode, vquality: view.resolution?.label || "", size: view.resolution?.size || "", seconds: view.duration, generateAudio: String(view.generateAudio) };
    }
    if (mode === "image") return { model, imageVariantId: "", imageAspectRatio: "", quality: defaultConfig.quality, size: defaultConfig.size, count: 1 };
    if (mode === "video") return { model, videoVariantId: "", videoAspectRatio: "", videoMode: defaultConfig.videoMode, vquality: defaultConfig.vquality, size: defaultConfig.size, seconds: defaultConfig.videoSeconds, generateAudio: defaultConfig.videoGenerateAudio };
    if (mode === "text") return { model, reasoningEffort: defaultConfig.reasoningEffort, textCount: 1 };
    return { model, audioVoice: defaultConfig.audioVoice, audioFormat: defaultConfig.audioFormat, audioSpeed: defaultConfig.audioSpeed, audioLane: "", audioCardId: "", audioMusicMode: defaultConfig.audioMusicMode, audioLyrics: "", audioSubtitleEnable: defaultConfig.audioSubtitleEnable, audioVoiceAction: "speech_synthesis", audioVoiceSourceMode: "library", audioVoiceSourceType: "", audioVoiceLibraryEntryId: "", audioVolume: "50", audioRate: "1", audioPitch: "1", audioLanguageHint: "zh" };
}

function normalizePreferences(value: unknown): CanvasGenerationPreferences {
    const input = value && typeof value === "object" ? value as Partial<CanvasGenerationPreferences> : {};
    return {
        remote: normalizeChannel(input.remote),
        local: normalizeChannel(input.local),
    };
}

function normalizeChannel(value: unknown): Partial<Record<CanvasGenerationMode, CanvasGenerationPreferenceScope>> {
    const input = value && typeof value === "object" ? value as Partial<Record<CanvasGenerationMode, unknown>> : {};
    return Object.fromEntries(preferenceModes.flatMap((mode): Array<[CanvasGenerationMode, CanvasGenerationPreferenceScope]> => {
        const scope = input[mode];
        if (!scope || typeof scope !== "object") return [];
        const models: Record<string, CanvasGenerationPreferenceSnapshot> = Object.fromEntries(Object.entries((scope as { models?: unknown }).models && typeof (scope as { models?: unknown }).models === "object" ? (scope as { models: Record<string, unknown> }).models : {}).flatMap(([model, snapshot]): Array<[string, CanvasGenerationPreferenceSnapshot]> => {
            const normalized = normalizeSnapshot(mode, snapshot);
            return normalized && normalized.model === model ? [[model, normalized]] : [];
        }));
        const lastModel = text((scope as { lastModel?: unknown }).lastModel);
        if (!lastModel || !models[lastModel]) return [];
        if (mode === "image") {
            const imageVersions: NonNullable<CanvasGenerationPreferenceScope['imageVersions']> = {};
            const raw = (scope as CanvasGenerationPreferenceScope).imageVersions;
            if (raw && typeof raw === 'object') for (const [model, versions] of Object.entries(raw)) {
                if (!versions || typeof versions !== 'object') continue;
                for (const [variant, entry] of Object.entries(versions)) {
                    if (!entry || typeof entry !== 'object' || !entry.formats) continue;
                    const formats: Record<string, CanvasGenerationPreferenceSnapshot> = {};
                    for (const [format, value] of Object.entries(entry.formats)) {
                        const snapshot = normalizeSnapshot('image', value);
                        if (snapshot?.model === model && (snapshot.imageVariantId || '') === variant && (snapshot.imageOutputFormat || 'png') === format && ['png', 'gif'].includes(format)) formats[format] = snapshot;
                    }
                    if (Object.keys(formats).length) (imageVersions[model] ||= {})[variant] = { lastFormat: formats[entry.lastFormat] ? entry.lastFormat : Object.keys(formats)[0], formats };
                }
            }
            for (const snapshot of Object.values(models)) {
                const variant = snapshot.imageVariantId || '';
                if (!imageVersions[snapshot.model]?.[variant]) Object.assign(imageVersions, rememberImageFormat(imageVersions, snapshot));
            }
            return [[mode, { lastModel, models, imageVersions }]];
        }
        if (mode !== "video") return [[mode, { lastModel, models }]];
        const rawVersions = (scope as { videoVersions?: unknown }).videoVersions;
        const videoVersions = normalizeVideoVersions(rawVersions, models);
        return [[mode, { lastModel, models, ...(Object.keys(videoVersions).length ? { videoVersions } : {}) }]];
    }));
}

function normalizeVideoVersions(value: unknown, models: Record<string, CanvasGenerationPreferenceSnapshot>) {
    const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const versions: Record<string, Record<string, CanvasGenerationPreferenceSnapshot>> = {};
    for (const [model, rawModelVersions] of Object.entries(input)) {
        if (!rawModelVersions || typeof rawModelVersions !== "object") continue;
        for (const [variant, rawSnapshot] of Object.entries(rawModelVersions as Record<string, unknown>)) {
            const snapshot = normalizeSnapshot("video", rawSnapshot);
            if (!snapshot || snapshot.model !== model || snapshot.videoVariantId !== variant) continue;
            (versions[model] ||= {})[variant] = snapshot;
        }
    }
    // Old persisted data was model-only. It remains readable as the version it
    // actually recorded, without inventing a preference for other versions.
    for (const [model, snapshot] of Object.entries(models)) {
        if (snapshot.videoVariantId && !versions[model]?.[snapshot.videoVariantId]) (versions[model] ||= {})[snapshot.videoVariantId] = snapshot;
    }
    return versions;
}

function videoVariantSnapshot(scope: CanvasGenerationPreferenceScope | undefined, model: string, variant: string) {
    const versioned = scope?.videoVersions?.[model]?.[variant];
    if (versioned) return versioned;
    const legacy = scope?.models?.[model];
    return legacy?.videoVariantId === variant ? legacy : undefined;
}

function normalizeSnapshot(mode: CanvasGenerationMode, value: unknown): CanvasGenerationPreferenceSnapshot | null {
    const input = value && typeof value === "object" ? value as Partial<CanvasGenerationPreferenceSnapshot> : {};
    const model = text(input.model);
    if (!model) return null;
    if (mode === "image") return { ...imageFormatFields(input), model, imageVariantId: text(input.imageVariantId), imageAspectRatio: text(input.imageAspectRatio), quality: text(input.quality), size: text(input.size), count: positiveCount(input.count) || 1 };
    if (mode === "video") return { model, videoVariantId: text(input.videoVariantId), videoAspectRatio: text(input.videoAspectRatio), videoMode: text(input.videoMode), vquality: text(input.vquality), size: text(input.size), seconds: text(input.seconds), generateAudio: text(input.generateAudio) || "true" };
    if (mode === "text") return { model, reasoningEffort: reasoningEfforts.has(input.reasoningEffort || "auto") ? input.reasoningEffort || "auto" : "auto", textCount: positiveCount(input.textCount) || 1 };
    return { model, audioVoice: text(input.audioVoice), audioFormat: text(input.audioFormat), audioSpeed: text(input.audioSpeed), audioLane: text(input.audioLane), audioCardId: text(input.audioCardId), audioMusicMode: text(input.audioMusicMode), audioLyrics: String(input.audioLyrics || ""), audioSubtitleEnable: text(input.audioSubtitleEnable) || "true", audioVoiceAction: text(input.audioVoiceAction) === "voice_design" ? "voice_design" : "speech_synthesis", audioVoiceSourceMode: text(input.audioVoiceSourceMode) === "sample" ? "sample" : "library", audioVoiceSourceType: text(input.audioVoiceSourceType), audioVoiceLibraryEntryId: text(input.audioVoiceLibraryEntryId), audioVolume: text(input.audioVolume) || "50", audioRate: text(input.audioRate) || "1", audioPitch: text(input.audioPitch) || "1", audioLanguageHint: text(input.audioLanguageHint) || "zh" };
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

function positiveCount(value: unknown) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : 0;
}

function imageFormatFields(input: Pick<CanvasGenerationPreferenceSnapshot, "imageOutputFormat" | "imageGifFrameCount" | "imageGifFrameDurationMs" | "optionImageGifQuality" | "imageGifComplexity" | "imageComplexity" | "background">) {
    return Object.fromEntries(['imageOutputFormat', 'imageGifFrameCount', 'imageGifFrameDurationMs', 'optionImageGifQuality', 'imageGifComplexity', 'imageComplexity', 'background'].flatMap(key => {
        const value = input[key as keyof typeof input];
        return typeof value === 'string' && value ? [[key, value]] : [];
    }));
}
function rememberImageFormat(versions: CanvasGenerationPreferenceScope['imageVersions'], snapshot: CanvasGenerationPreferenceSnapshot) {
    const variant = snapshot.imageVariantId || '', format = snapshot.imageOutputFormat === 'gif' ? 'gif' : 'png';
    return { ...versions, [snapshot.model]: { ...versions?.[snapshot.model], [variant]: {
        lastFormat: format, formats: { ...versions?.[snapshot.model]?.[variant]?.formats, [format]: snapshot },
    } } };
}
export function canvasGenerationImageSelectionPatch(preferences: CanvasGenerationPreferences, channel: CanvasGenerationPreferenceChannel, model: string, variant: string, format: string | undefined, platformModel?: PlatformModelParameters): Partial<CanvasNodeMetadata> | null {
    const scope = preferences[channel]?.image;
    const version = scope?.imageVersions?.[model]?.[variant];
    const selectedFormat = format || version?.lastFormat || 'png';
    const legacy = scope?.models?.[model];
    const saved = version?.formats[selectedFormat] || (legacy?.imageVariantId === variant && (legacy.imageOutputFormat || 'png') === selectedFormat ? legacy : undefined);
    const base = saved || { model, imageVariantId: variant };
    const view = selectImageModelParameters(platformModel, { ...base, imageVariantId: variant, imageOutputFormat: selectedFormat, count: saved?.count ? String(saved.count) : undefined }, true);
    if (!view.isValid) return null;
    return canvasGenerationSnapshotPatch('image', {
        ...base, model, imageVariantId: variant, imageOutputFormat: view.outputFormat,
        imageComplexity: view.outputFormat === 'png' ? view.complexity : undefined,
        background: view.backgroundControl?.enabled ? view.background : undefined,
        ...(view.outputFormat === 'gif' ? { optionImageGifQuality: view.quality, imageGifFrameCount: view.gifFrameCount, imageGifFrameDurationMs: view.gifFrameDurationMs, imageGifComplexity: view.gifComplexity, count: Number(view.count) }
            : { ...(view.complexityControl?.enabled ? { imageComplexity: view.complexity } : {}), ...(view.backgroundControl?.enabled ? { background: view.background } : {}), size: view.size, imageAspectRatio: view.ratio, quality: view.quality, count: Number(view.count) }),
    });
}
