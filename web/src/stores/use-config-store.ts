import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { normalizeImageCount } from "@/lib/platform-model-parameters";
import {
    createBuiltinQiguangChannel,
    isLegacyPlaceholderQiguangChannel,
    isQiguangOfficialChannel,
    QIGUANG_CHANNEL_ID,
    QIGUANG_DEFAULT_TIMEOUT_MS,
} from "@/lib/qiguang-relay-preset";
import {
    normalizeModelPricing,
    type ApiCallFormat,
    type ChannelConfigManifest,
    type ChannelModel,
    type ChannelModelPricing,
    type CustomModelTemplate,
    type ModelCapability,
    type ModelChannel,
    type UpdateSettings,
} from "@/lib/channel-config-manifest";

export type { ApiCallFormat, ChannelConfigManifest, ChannelModel, ChannelModelPricing, CustomModelTemplate, ModelCapability, ModelChannel, UpdateSettings };
export type ReasoningEffort = "auto" | "low" | "medium" | "high" | "xhigh";

export type AiConfig = {
    channelMode: "remote" | "local";
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    channels: ModelChannel[];
    model: string;
    imageModel: string;
    videoModel: string;
    imageVariantId: string;
    imageOutputFormat?: string;
    imageGifFrameCount?: string;
    imageGifFrameDurationMs?: string;
    optionImageGifQuality?: string;
    imageGifComplexity?: string;
    imageComplexity?: string;

    videoVariantId: string;
    imageAspectRatio: string;
    videoAspectRatio: string;
    textModel: string;
    audioModel: string;
    audioVoice: string;
    audioFormat: string;
    audioSpeed: string;
    audioInstructions: string;
    audioLane: string;
    audioCardId: string;
    audioMusicMode: string;
    audioLyrics: string;
    audioSubtitleEnable: string;
    audioVoiceAction: string;
    audioVoiceSourceMode: string;
    audioVoiceSourceType: string;
    audioVoiceLibraryEntryId: string;
    audioCloneSampleAssetId: string;
    audioVolume: string;
    audioRate: string;
    audioPitch: string;
    audioLanguageHint: string;
    audioCloneConsentConfirmed: string;
    videoSeconds: string;
    vquality: string;
    videoGenerateAudio: string;
    videoWatermark: string;
    videoMode: string;
    systemPrompt: string;
    reasoningEffort: ReasoningEffort;
    models: string[];
    quality: string;
    size: string;
    background: string;
    count: string;
    canvasImageCount: string;
    midjourneyPersonalization?: string;
    midjourneyStylize?: number;
    midjourneyWeird?: number;
    midjourneyChaos?: number;
    midjourneyImageWeight?: number;
    proxyEnabled: boolean;
    proxyUrl: string;
};

export type WebdavSyncConfig = {
    url: string;
    username: string;
    password: string;
    directory: string;
    lastSyncedAt: string;
};

export const CONFIG_STORE_KEY = "infinite-canvas:ai_config_store";
const CHANNEL_MODEL_SEPARATOR = "::";
const OPENAI_BASE_URL = "https://api.openai.com";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
export const LOCAL_PROXY_PACKAGE = "@basketikun/canvas-proxy";
export const DEFAULT_LOCAL_PROXY_URL = "http://127.0.0.1:23210";

function desktopRuntimeInfo() {
    if (typeof window === "undefined" || !window.desktopApi?.isDesktop) return null;
    try {
        return window.desktopApi.getRuntimeInfo();
    } catch {
        return null;
    }
}

function initialDesktopManifest(): ChannelConfigManifest | null {
    return desktopRuntimeInfo()?.initialChannelsConfig || null;
}

const builtinFallbackChannels: ModelChannel[] = [createBuiltinQiguangChannel("")];

export const defaultConfig: AiConfig = {
    channelMode: "local",
    baseUrl: OPENAI_BASE_URL,
    apiKey: "",
    apiFormat: "openai",
    channels: initialDesktopManifest()?.channels || builtinFallbackChannels,
    model: "",
    imageModel: initialDesktopManifest()?.defaultModels?.imageModel || "",
    videoModel: initialDesktopManifest()?.defaultModels?.videoModel || "",
    imageVariantId: "",
    videoVariantId: "",
    imageAspectRatio: "",
    videoAspectRatio: "",
    textModel: initialDesktopManifest()?.defaultModels?.textModel || "",
    audioModel: initialDesktopManifest()?.defaultModels?.audioModel || "",
    audioVoice: "alloy",
    audioFormat: "mp3",
    audioSpeed: "1",
    audioInstructions: "",
    audioLane: "",
    audioCardId: "",
    audioMusicMode: "adaptive",
    audioLyrics: "",
    audioSubtitleEnable: "true",
    audioVoiceAction: "speech_synthesis",
    audioVoiceSourceMode: "library",
    audioVoiceSourceType: "",
    audioVoiceLibraryEntryId: "",
    audioCloneSampleAssetId: "",
    audioVolume: "50",
    audioRate: "1",
    audioPitch: "1",
    audioLanguageHint: "zh",
    audioCloneConsentConfirmed: "false",
    videoSeconds: "6",
    vquality: "720",
    videoGenerateAudio: "true",
    videoWatermark: "false",
    videoMode: "frames",
    systemPrompt: "",
    reasoningEffort: "auto",
    models: [],
    quality: "auto",
    size: "1:1",
    background: "",
    count: "1",
    canvasImageCount: "1",
    proxyEnabled: Boolean(desktopRuntimeInfo()?.proxyBaseUrl),
    proxyUrl: desktopRuntimeInfo()?.proxyBaseUrl || DEFAULT_LOCAL_PROXY_URL,
};

export const defaultWebdavSyncConfig: WebdavSyncConfig = {
    url: "",
    username: "",
    password: "",
    directory: "infinite-canvas",
    lastSyncedAt: "",
};

type ConfigStore = {
    config: AiConfig;
    webdav: WebdavSyncConfig;
    updateSettings: UpdateSettings;
    updateConfig: <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => void;
    applyChannelsManifest: (manifest: ChannelConfigManifest, persistToDisk?: boolean) => void;
    updateUpdateSettings: (patch: Partial<UpdateSettings>) => void;
    isAiConfigReady: (config: AiConfig, model: string, capability: ModelCapability) => boolean;
};

const VIDEO_KEYWORDS = ["video", "sora", "veo", "kling", "wan", "seedance", "hailuo", "vidu", "runway", "luma", "jimeng"];
const AUDIO_KEYWORDS = ["audio", "tts", "speech", "voice", "music", "sound"];
const IMAGE_KEYWORDS = ["seedream", "gpt-image", "image", "dall-e", "dalle", "imagen", "flux", "sdxl", "stable-diffusion", "midjourney", "kolors", "wanx"];

export function boolConfig(value: string, fallback: boolean) {
    return value ? value === "true" : fallback;
}

/** Best-effort default capability for a freshly fetched model name; user can override in the channel editor. */
export function guessCapability(name: string): ModelCapability {
    const value = name.toLowerCase();
    if (VIDEO_KEYWORDS.some((keyword) => value.includes(keyword))) return "video";
    if (AUDIO_KEYWORDS.some((keyword) => value.includes(keyword))) return "audio";
    if (IMAGE_KEYWORDS.some((keyword) => value.includes(keyword)) || /(\bmidjourney\b|^mj[-_/\s@]|[-_/\s]mj[-_/\s@]|^mj$|\bniji[-_/\s@\d]|\bniji$)/i.test(value)) return "image";
    return "text";
}

export function channelModelKey(model: Pick<ChannelModel, "id" | "name">) {
    return model.id?.trim() || model.name.trim();
}

export function isModelSelectedForCanvas(model: Pick<ChannelModel, "selected">) {
    return model.selected !== false;
}

export function findChannelModel(config: AiConfig, value: string): { channel: ModelChannel; model: ChannelModel } | null {
    const decoded = decodeChannelModel(value);
    const target = decoded?.model || value;
    const channel = decoded
        ? config.channels.find((item) => item.id === decoded.channelId)
        : config.channels.find((item) => item.models.some((model) => channelModelKey(model) === target || model.name === target));
    const model =
        channel?.models.find((item) => channelModelKey(item) === target) ||
        channel?.models.find((item) => item.name === target);
    return channel && model ? { channel, model } : null;
}

export function modelCapabilityOf(config: AiConfig, value: string): ModelCapability | undefined {
    return findChannelModel(config, value)?.model.capability;
}

export function modelMatchesCapability(config: AiConfig, value: string, capability?: ModelCapability) {
    if (!capability) return true;
    return modelCapabilityOf(config, value) === capability;
}

export function resolveModelForCapability(config: AiConfig, currentModel: string | undefined, capability: ModelCapability) {
    const defaultModel =
        capability === "image"
            ? config.imageModel
            : capability === "video"
              ? config.videoModel
              : capability === "audio"
                ? config.audioModel
                : config.textModel;
    const available = selectableModelsByCapability(config, capability);
    if (currentModel && modelMatchesCapability(config, currentModel, capability) && (!available.length || available.includes(currentModel))) {
        return currentModel;
    }
    if (defaultModel && modelMatchesCapability(config, defaultModel, capability) && (!available.length || available.includes(defaultModel))) {
        return defaultModel;
    }
    return available[0] || defaultModel || "";
}

function channelOrderTier(channel: Pick<ModelChannel, "id">): number {
    return channel.id === QIGUANG_CHANNEL_ID ? 0 : 1;
}

function sortedSelectedModelOptions(
    channels: readonly ModelChannel[],
    options?: { capability?: ModelCapability; enabledOnly?: boolean },
): Array<{ option: string; tier: number; order: number; channelIdx: number; modelIdx: number }> {
    const items: Array<{ option: string; tier: number; order: number; channelIdx: number; modelIdx: number }> = [];
    channels.forEach((channel, channelIdx) => {
        if (options?.enabledOnly && channel.enabled === false) return;
        const tier = channelOrderTier(channel);
        channel.models.forEach((model, modelIdx) => {
            if (!isModelSelectedForCanvas(model)) return;
            if (options?.capability && model.capability !== options.capability) return;
            items.push({
                option: encodeChannelModel(channel.id, channelModelKey(model)),
                tier,
                order:
                    typeof model.selectionOrder === "number" && Number.isFinite(model.selectionOrder) && model.selectionOrder > 0
                        ? Math.floor(model.selectionOrder)
                        : Number.POSITIVE_INFINITY,
                channelIdx,
                modelIdx,
            });
        });
    });
    items.sort((a, b) => a.tier - b.tier || a.order - b.order || a.channelIdx - b.channelIdx || a.modelIdx - b.modelIdx);
    return items;
}

export function selectableModelsByCapability(config: AiConfig, capability?: ModelCapability) {
    return uniqueModelOptions(
        sortedSelectedModelOptions(config.channels, { capability, enabledOnly: true }).map((item) => item.option),
    );
}

export function getModelSelectionOrderMap(channels: readonly ModelChannel[]): Map<string, number> {
    const selected = sortedSelectedModelOptions(channels);
    const orderMap = new Map<string, number>();
    selected.forEach((item, index) => {
        orderMap.set(item.option, index + 1);
    });
    return orderMap;
}

export function compactChannelSelectionOrders(channels: ModelChannel[]): ModelChannel[] {
    const orderMap = getModelSelectionOrderMap(channels);
    return channels.map((channel) => ({
        ...channel,
        models: channel.models.map((model) => {
            if (!isModelSelectedForCanvas(model)) {
                if (model.selectionOrder === undefined) return model;
                const rest = { ...model };
                delete rest.selectionOrder;
                return rest;
            }
            const rank = orderMap.get(encodeChannelModel(channel.id, channelModelKey(model)));
            return rank !== undefined ? { ...model, selectionOrder: rank } : model;
        }),
    }));
}

export function toggleChannelModelSelection(
    channels: ModelChannel[],
    channelId: string,
    modelKey: string,
    nextSelected?: boolean,
): ModelChannel[] {
    const compacted = compactChannelSelectionOrders(channels);
    let maxOrder = 0;
    for (const ch of compacted) {
        for (const m of ch.models) {
            if (isModelSelectedForCanvas(m) && typeof m.selectionOrder === "number" && m.selectionOrder > maxOrder) {
                maxOrder = m.selectionOrder;
            }
        }
    }
    const updated = compacted.map((ch) => {
        if (ch.id !== channelId) return ch;
        return {
            ...ch,
            models: ch.models.map((m) => {
                if (channelModelKey(m) !== modelKey) return m;
                const current = isModelSelectedForCanvas(m);
                const targetSelected = nextSelected !== undefined ? nextSelected : !current;
                if (targetSelected) {
                    return { ...m, selected: true, selectionOrder: current && m.selectionOrder ? m.selectionOrder : maxOrder + 1 };
                }
                const rest = { ...m, selected: false };
                delete rest.selectionOrder;
                return rest;
            }),
        };
    });
    return compactChannelSelectionOrders(updated);
}

export function setChannelModelsSelection(
    channels: ModelChannel[],
    channelId: string,
    matcher: (model: ChannelModel) => boolean,
    selectAll: boolean,
): ModelChannel[] {
    const compacted = compactChannelSelectionOrders(channels);
    let nextOrder = 0;
    for (const ch of compacted) {
        for (const m of ch.models) {
            if (isModelSelectedForCanvas(m) && typeof m.selectionOrder === "number" && m.selectionOrder > nextOrder) {
                nextOrder = m.selectionOrder;
            }
        }
    }
    const updated = compacted.map((ch) => {
        if (ch.id !== channelId) return ch;
        return {
            ...ch,
            models: ch.models.map((m) => {
                if (!matcher(m)) return m;
                if (selectAll) {
                    if (isModelSelectedForCanvas(m) && m.selectionOrder) return m;
                    nextOrder += 1;
                    return { ...m, selected: true, selectionOrder: nextOrder };
                }
                const rest = { ...m, selected: false };
                delete rest.selectionOrder;
                return rest;
            }),
        };
    });
    return compactChannelSelectionOrders(updated);
}

/** The user script (if any) attached to a model; empty string means use the system default call. */
export function resolveModelScript(config: AiConfig, value: string) {
    return findChannelModel(config, value)?.model.script?.trim() || "";
}

export function resolveModelTemplate(config: AiConfig, value: string): CustomModelTemplate | undefined {
    const entry = findChannelModel(config, value);
    if (!entry) return undefined;
    if (entry.model.template && (entry.model.protocol === "custom" || entry.channel.apiFormat === "custom" || !entry.model.protocol)) {
        return entry.model.template;
    }
    return undefined;
}

export function generationConfigProblem(config: AiConfig, model: string, _capability: ModelCapability) {
    const targetModel = model.trim();
    if (!targetModel) {
        return "请在画面右上角配置模型中添加模型";
    }
    const decoded = decodeChannelModel(targetModel);
    if (decoded && !config.channels.some((item) => item.id === decoded.channelId)) {
        return "当前模型所属渠道已被删除，请在节点下拉框重新选择可用模型";
    }
    const entry = findChannelModel(config, targetModel);
    if (entry && !isModelSelectedForCanvas(entry.model)) {
        return `模型「${entry.model.displayName || entry.model.name}」已在设置中取消勾选，请重新勾选或切换其他模型`;
    }
    const channel = entry?.channel || resolveModelChannel(config, targetModel);
    if (channel.enabled === false) {
        return `渠道「${channel.name}」已停用，请在「设置 → 模型与渠道」中开启或切换其他模型`;
    }
    if (!channel.baseUrl.trim()) {
        return `渠道「${channel.name}」尚未填写接口地址（Base URL）`;
    }
    if (!channel.apiKey.trim()) {
        return `请先在右上角「设置 → 模型与渠道」中为「${channel.name}」填写 API Key`;
    }
    return "";
}

function isAiConfigReady(config: AiConfig, model: string, capability: ModelCapability) {
    return !generationConfigProblem(config, model, capability);
}

function buildManifestFromStore(config: AiConfig, updateSettings: UpdateSettings): ChannelConfigManifest {
    return {
        schemaVersion: 1,
        name: "栖光画境本地渠道配置单",
        updateSettings,
        defaultModels: {
            imageModel: config.imageModel,
            videoModel: config.videoModel,
            textModel: config.textModel,
            audioModel: config.audioModel,
        },
        channels: config.channels,
    };
}

function persistManifestToDesktopDisk(config: AiConfig, updateSettings: UpdateSettings) {
    const api = typeof window !== "undefined" ? window.desktopApi : undefined;
    if (!api?.isDesktop) return;
    void api.writeChannelsConfig(buildManifestFromStore(config, updateSettings)).catch((error) => {
        console.warn("Failed to persist channels-config.json", error);
    });
}

function firstAvailableModel(channels: ModelChannel[], capability: ModelCapability): string {
    return sortedSelectedModelOptions(channels, { capability, enabledOnly: true })[0]?.option || "";
}

function resolveDefaultModelSelection(current: string | undefined, incoming: string | undefined, channels: ModelChannel[], capability: ModelCapability): string {
    const available = new Set(
        channels
            .filter((ch) => ch.enabled !== false)
            .flatMap((ch) =>
                ch.models
                    .filter((m) => isModelSelectedForCanvas(m) && m.capability === capability)
                    .map((m) => encodeChannelModel(ch.id, channelModelKey(m))),
            ),
    );
    if (current && available.has(current)) return current;
    if (incoming && available.has(incoming)) return incoming;
    return firstAvailableModel(channels, capability);
}

const startupManifest = initialDesktopManifest();

export const useConfigStore = create<ConfigStore>()(
    persist(
        (set, get) => ({
            config: mergePersistedAiConfig(
                startupManifest
                    ? {
                          channels: startupManifest.channels,
                          imageModel: startupManifest.defaultModels?.imageModel || defaultConfig.imageModel,
                          videoModel: startupManifest.defaultModels?.videoModel || defaultConfig.videoModel,
                          textModel: startupManifest.defaultModels?.textModel || defaultConfig.textModel,
                          audioModel: startupManifest.defaultModels?.audioModel || defaultConfig.audioModel,
                      }
                    : defaultConfig,
            ),
            webdav: defaultWebdavSyncConfig,
            updateSettings: startupManifest?.updateSettings || {},
            updateConfig: (key, value) => {
                set((state) => {
                    const nextRaw = {
                        ...state.config,
                        [key]: value,
                    };
                    const nextConfig =
                        key === "channels" || key === "imageModel" || key === "videoModel" || key === "textModel" || key === "audioModel"
                            ? mergePersistedAiConfig(nextRaw)
                            : nextRaw;
                    if (key === "channels" || key === "imageModel" || key === "videoModel" || key === "textModel" || key === "audioModel") {
                        persistManifestToDesktopDisk(nextConfig, state.updateSettings);
                    }
                    return { config: nextConfig };
                });
            },
            applyChannelsManifest: (manifest, persistToDisk = true) => {
                set((state) => {
                    const normalizedChannels = compactChannelSelectionOrders(
                        normalizeChannels({ ...state.config, channels: manifest.channels }),
                    );
                    const nextUpdateSettings = manifest.updateSettings ? { ...state.updateSettings, ...manifest.updateSettings } : state.updateSettings;
                    const nextConfig = mergePersistedAiConfig({
                        ...state.config,
                        channels: normalizedChannels,
                        imageModel: resolveDefaultModelSelection(state.config.imageModel, manifest.defaultModels?.imageModel, normalizedChannels, "image"),
                        videoModel: resolveDefaultModelSelection(state.config.videoModel, manifest.defaultModels?.videoModel, normalizedChannels, "video"),
                        textModel: resolveDefaultModelSelection(state.config.textModel, manifest.defaultModels?.textModel, normalizedChannels, "text"),
                        audioModel: resolveDefaultModelSelection(state.config.audioModel, manifest.defaultModels?.audioModel, normalizedChannels, "audio"),
                    });
                    if (persistToDisk) {
                        persistManifestToDesktopDisk(nextConfig, nextUpdateSettings);
                    }
                    return { config: nextConfig, updateSettings: nextUpdateSettings };
                });
            },
            updateUpdateSettings: (patch) => {
                set((state) => {
                    const nextUpdateSettings = { ...state.updateSettings, ...patch };
                    persistManifestToDesktopDisk(state.config, nextUpdateSettings);
                    return { updateSettings: nextUpdateSettings };
                });
            },
            isAiConfigReady: (config, model, capability) => isAiConfigReady(config, model, capability),
        }),
        {
            name: CONFIG_STORE_KEY,
            partialize: (state) => ({ config: state.config, webdav: state.webdav, updateSettings: state.updateSettings }),
            merge: (persisted, current) => {
                const persistedState = (persisted || {}) as Partial<ConfigStore>;
                const persistedConfig = (persistedState.config || {}) as Partial<AiConfig>;
                const persistedWebdav = (persistedState.webdav || {}) as Partial<WebdavSyncConfig>;
                const desktopManifest = initialDesktopManifest();
                const mergedChannels =
                    desktopManifest && Array.isArray(desktopManifest.channels) && desktopManifest.channels.length
                        ? desktopManifest.channels
                        : persistedConfig.channels;
                return {
                    ...current,
                    webdav: { ...defaultWebdavSyncConfig, ...persistedWebdav },
                    updateSettings: { ...(persistedState.updateSettings || {}), ...(desktopManifest?.updateSettings || {}) },
                    config: mergePersistedAiConfig({
                        ...(desktopManifest?.defaultModels || {}),
                        ...persistedConfig,
                        ...(desktopManifest?.defaultModels?.imageModel && !persistedConfig.imageModel ? { imageModel: desktopManifest.defaultModels.imageModel } : {}),
                        ...(desktopManifest?.defaultModels?.videoModel && !persistedConfig.videoModel ? { videoModel: desktopManifest.defaultModels.videoModel } : {}),
                        ...(desktopManifest?.defaultModels?.textModel && !persistedConfig.textModel ? { textModel: desktopManifest.defaultModels.textModel } : {}),
                        ...(desktopManifest?.defaultModels?.audioModel && !persistedConfig.audioModel ? { audioModel: desktopManifest.defaultModels.audioModel } : {}),
                        channels: mergedChannels,
                    }),
                };
            },
        },
    ),
);

export function mergePersistedAiConfig(persistedConfig: Partial<AiConfig>): AiConfig {
    const config = { ...defaultConfig, ...persistedConfig };
    if (!Array.isArray(persistedConfig.channels)) {
        config.channels = initialDesktopManifest()?.channels || builtinFallbackChannels;
    }
    const channels = normalizeChannels(config);
    const models = modelOptionsFromChannels(channels);
    const runtime = desktopRuntimeInfo();
    return {
        ...config,
        channelMode: "local",
        apiFormat: normalizeApiFormat(config.apiFormat),
        channels,
        models,
        imageModel: normalizeModelOptionValue(config.imageModel || config.model, channels) || firstAvailableModel(channels, "image"),
        videoModel: normalizeModelOptionValue(config.videoModel, channels) || firstAvailableModel(channels, "video"),
        imageVariantId: config.imageVariantId || "",
        videoVariantId: config.videoVariantId || "",
        imageAspectRatio: config.imageAspectRatio || "",
        videoAspectRatio: config.videoAspectRatio || "",
        textModel: normalizeModelOptionValue(config.textModel || config.model, channels) || firstAvailableModel(channels, "text"),
        audioModel: normalizeModelOptionValue(config.audioModel || defaultConfig.audioModel, channels) || firstAvailableModel(channels, "audio"),
        audioVoice: config.audioVoice || defaultConfig.audioVoice,
        audioFormat: config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: config.audioInstructions || "",
        audioLane: config.audioLane || "",
        audioCardId: config.audioCardId || "",
        audioMusicMode: config.audioMusicMode || "adaptive",
        audioLyrics: config.audioLyrics || "",
        audioSubtitleEnable: config.audioSubtitleEnable === "false" ? "false" : "true",
        audioVoiceAction: config.audioVoiceAction === "voice_design" ? "voice_design" : "speech_synthesis",
        audioVoiceSourceMode: config.audioVoiceSourceMode === "sample" ? "sample" : "library",
        audioVoiceSourceType: config.audioVoiceSourceType || "",
        audioVoiceLibraryEntryId: config.audioVoiceLibraryEntryId || "",
        audioCloneSampleAssetId: config.audioCloneSampleAssetId || "",
        audioVolume: config.audioVolume || "50",
        audioRate: config.audioRate || "1",
        audioPitch: config.audioPitch || "1",
        audioLanguageHint: config.audioLanguageHint || "zh",
        audioCloneConsentConfirmed: "false",
        reasoningEffort: config.reasoningEffort || "auto",
        videoSeconds: config.videoSeconds || "6",
        vquality: config.vquality || "720",
        videoGenerateAudio: config.videoGenerateAudio || "true",
        videoWatermark: config.videoWatermark || "false",
        videoMode: config.videoMode === "reference" ? "reference" : "frames",
        canvasImageCount: String(normalizeImageCount(config.canvasImageCount)),
        proxyEnabled: runtime?.proxyBaseUrl ? true : Boolean(config.proxyEnabled),
        proxyUrl: runtime?.proxyBaseUrl || config.proxyUrl || DEFAULT_LOCAL_PROXY_URL,
    };
}

export function useEffectiveConfig() {
    const config = useConfigStore((state) => state.config);
    return useMemo(() => config, [config]);
}

/** Normalize a mixed list of raw model names or model objects into deduped ChannelModel entries. */
export function normalizeChannelModels(models: Array<string | ChannelModel> | undefined): ChannelModel[] {
    const seen = new Set<string>();
    const result: ChannelModel[] = [];
    for (const item of models || []) {
        const name = (typeof item === "string" ? item : item?.name || "").trim();
        if (!name) continue;
        const id = typeof item === "string" ? undefined : item.id?.trim() || undefined;
        const dedupeKey = id || name;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        const capability = typeof item === "string" ? guessCapability(name) : item.capability || guessCapability(name);
        const script = typeof item === "string" ? undefined : item.script?.trim() || undefined;
        const displayName = typeof item === "string" ? undefined : item.displayName?.trim() || undefined;
        const group = typeof item === "string" ? undefined : item.group?.trim() || undefined;
        const groupTag = typeof item === "string" ? undefined : item.groupTag?.trim() || undefined;
        const modelFamily = typeof item === "string" ? undefined : item.modelFamily?.trim() || undefined;
        const ownerBy = typeof item === "string" ? undefined : item.ownerBy?.trim() || undefined;
        const vendorIcon = typeof item === "string" ? undefined : item.vendorIcon?.trim() || undefined;
        const description = typeof item === "string" ? undefined : item.description?.trim() || undefined;
        const selected = typeof item === "string" ? undefined : typeof item.selected === "boolean" ? item.selected : undefined;
        const selectionOrder =
            typeof item !== "string" &&
            selected !== false &&
            typeof item.selectionOrder === "number" &&
            Number.isFinite(item.selectionOrder) &&
            item.selectionOrder > 0
                ? Math.floor(item.selectionOrder)
                : undefined;
        const pricing = typeof item === "string" ? undefined : normalizeModelPricing(item.pricing);
        const protocol =
            typeof item === "string"
                ? undefined
                : item.protocol === "openai" || item.protocol === "gemini" || item.protocol === "midjourney" || item.protocol === "custom"
                  ? item.protocol
                  : item.template
                    ? "custom"
                    : undefined;
        const template = typeof item === "string" ? undefined : item.template;
        result.push({
            ...(id ? { id } : {}),
            name,
            ...(displayName ? { displayName } : {}),
            capability,
            ...(protocol ? { protocol } : {}),
            ...(group ? { group } : {}),
            ...(groupTag ? { groupTag } : {}),
            ...(modelFamily ? { modelFamily } : {}),
            ...(ownerBy ? { ownerBy } : {}),
            ...(vendorIcon ? { vendorIcon } : {}),
            ...(description ? { description } : {}),
            ...(selected !== undefined ? { selected } : {}),
            ...(selectionOrder !== undefined ? { selectionOrder } : {}),
            ...(pricing ? { pricing } : {}),
            ...(template ? { template } : {}),
            ...(script ? { script } : {}),
        });
    }
    return result;
}

export function createModelChannel(channel?: Partial<ModelChannel>): ModelChannel {
    const apiFormat = normalizeApiFormat(channel?.apiFormat);
    return {
        id: channel?.id?.trim() || nanoid(),
        name: channel?.name?.trim() || i18n.t("config.channels.newName"),
        ...(channel?.description ? { description: channel.description } : {}),
        ...(channel?.builtIn ? { builtIn: true } : {}),
        enabled: channel?.enabled !== false,
        baseUrl: channel?.baseUrl?.trim() || defaultBaseUrlForApiFormat(apiFormat),
        apiKey: channel?.apiKey || "",
        apiFormat,
        ...(channel?.headers && Object.keys(channel.headers).length ? { headers: { ...channel.headers } } : {}),
        timeoutMs: typeof channel?.timeoutMs === "number" && channel.timeoutMs > 0 ? channel.timeoutMs : 120000,
        ...(channel?.testEndpoint ? { testEndpoint: channel.testEndpoint } : {}),
        models: normalizeChannelModels(channel?.models),
    };
}

export function encodeChannelModel(channelId: string, model: string) {
    return `${channelId}${CHANNEL_MODEL_SEPARATOR}${model.trim()}`;
}

export function isChannelModelValue(value: string) {
    return value.includes(CHANNEL_MODEL_SEPARATOR);
}

export function decodeChannelModel(value: string) {
    const index = value.indexOf(CHANNEL_MODEL_SEPARATOR);
    if (index < 0) return null;
    return { channelId: value.slice(0, index), model: value.slice(index + CHANNEL_MODEL_SEPARATOR.length) };
}

export function modelOptionName(value: string) {
    return decodeChannelModel(value)?.model || value;
}

export function modelOptionLabel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    if (!decoded) return value;
    const channel = config.channels.find((item) => item.id === decoded.channelId);
    const model =
        channel?.models.find((item) => channelModelKey(item) === decoded.model) ||
        channel?.models.find((item) => item.name === decoded.model);
    const display = model?.displayName || model?.name || decoded.model;
    if (model?.group) {
        return channel?.id === QIGUANG_CHANNEL_ID ? `${display} [${model.group}]` : `${display}（${model.group} · ${channel?.name || ""}）`;
    }
    return channel ? `${display}（${channel.name}）` : display;
}

export function modelOptionsFromChannels(channels: ModelChannel[]) {
    return uniqueModelOptions(
        sortedSelectedModelOptions(channels, { enabledOnly: true }).map((item) => item.option),
    );
}

export function normalizeModelOptionValue(value: string | undefined, channels: ModelChannel[]) {
    const model = (value || "").trim();
    if (!model) return "";
    const decoded = decodeChannelModel(model);
    if (decoded) {
        const channel = channels.find((item) => item.id === decoded.channelId && item.enabled !== false);
        const matched =
            channel?.models.find((item) => isModelSelectedForCanvas(item) && (channelModelKey(item) === decoded.model || item.name === decoded.model));
        return channel && matched ? encodeChannelModel(channel.id, channelModelKey(matched)) : "";
    }
    const channel = channels.find((item) => item.enabled !== false && item.models.some((entry) => isModelSelectedForCanvas(entry) && (channelModelKey(entry) === model || entry.name === model)));
    const matched = channel?.models.find((item) => isModelSelectedForCanvas(item) && (channelModelKey(item) === model || item.name === model));
    return channel && matched ? encodeChannelModel(channel.id, channelModelKey(matched)) : "";
}

export function resolveModelChannel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    const model = decoded?.model || value;
    const matched = decoded
        ? config.channels.find((channel) => channel.id === decoded.channelId)
        : config.channels.find((channel) => channel.models.some((item) => channelModelKey(item) === model || item.name === model));
    return (
        matched ||
        config.channels[0] ||
        createModelChannel({
            id: "default",
            name: i18n.t("config.channels.defaultName"),
            baseUrl: config.baseUrl,
            apiKey: config.apiKey,
            apiFormat: config.apiFormat,
            models: config.models.map(modelOptionName).map((name) => ({ name, capability: guessCapability(name) })),
        })
    );
}

export function resolveModelRequestConfig(config: AiConfig, value: string) {
    const entry = findChannelModel(config, value);
    const channel = entry?.channel || resolveModelChannel(config, value);
    const modelProtocol = entry?.model.protocol;
    const effectiveFormat =
        modelProtocol === "openai" || modelProtocol === "gemini" || modelProtocol === "midjourney" || modelProtocol === "custom"
            ? modelProtocol
            : channel.apiFormat;
    return {
        ...config,
        channelMode: "local" as AiConfig["channelMode"],
        model: entry?.model.name || modelOptionName(value || config.model),
        baseUrl: channel.baseUrl,
        apiKey: channel.apiKey,
        apiFormat: effectiveFormat,
    };
}

export function buildChannelRequestHeaders(channel?: Partial<ModelChannel>): Record<string, string> {
    const out: Record<string, string> = {};
    if (channel?.timeoutMs && Number.isFinite(channel.timeoutMs)) {
        out["x-qiguang-timeout-ms"] = String(Math.max(1000, Math.round(channel.timeoutMs)));
    }
    const cleanHeaders: Record<string, string> = {};
    if (channel?.headers && Object.keys(channel.headers).length) {
        for (const [k, v] of Object.entries(channel.headers)) {
            if (k.trim() && v !== undefined && v !== null && String(v).trim() !== "") {
                cleanHeaders[k.trim()] = String(v);
            }
        }
    }
    if (isQiguangOfficialChannel(channel, channel?.baseUrl)) {
        const hasClientHeader = Object.keys(cleanHeaders).some((k) => k.toLowerCase() === "x-qiguang-client");
        if (!hasClientHeader) {
            cleanHeaders["X-Qiguang-Client"] = "qiguang-canvas";
        }
    }
    if (Object.keys(cleanHeaders).length) {
        if (typeof window !== "undefined" && window.desktopApi?.isDesktop) {
            try {
                const bytes = new TextEncoder().encode(JSON.stringify(cleanHeaders));
                let binary = "";
                for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
                out["x-qiguang-extra-headers"] = btoa(binary);
            } catch {
                Object.assign(out, cleanHeaders);
            }
        } else {
            Object.assign(out, cleanHeaders);
        }
    }
    return out;
}

function normalizeChannels(config: AiConfig) {
    const persistedChannels = Array.isArray(config.channels) ? config.channels : [];
    const channels = persistedChannels
        .filter((channel) => {
            // Drop untouched old placeholder custom-openai-relay so nodes cleanly start empty until user adds/selects models.
            if (
                channel?.id === "custom-openai-relay" &&
                channel.baseUrl === "https://api.openai.com" &&
                !String(channel.apiKey || "").trim()
            ) {
                return false;
            }
            return true;
        })
        .map((channel, index) => {
            if (isLegacyPlaceholderQiguangChannel(channel)) {
                return createBuiltinQiguangChannel(channel.apiKey || "");
            }
            const nextTimeoutMs =
                channel?.id === QIGUANG_CHANNEL_ID && (!channel.timeoutMs || channel.timeoutMs === 120000)
                    ? QIGUANG_DEFAULT_TIMEOUT_MS
                    : channel.timeoutMs;
            return createModelChannel({
                ...channel,
                timeoutMs: nextTimeoutMs,
                id: channel.id || (index === 0 ? "default" : `channel-${index + 1}`),
                name: channel.name || (index === 0 ? i18n.t("config.channels.defaultName") : i18n.t("config.channels.indexedName", { index: index + 1 })),
                models: normalizeChannelModels(channel.models),
            });
        });
    if (!channels.length) {
        channels.push(createBuiltinQiguangChannel(config.apiKey || ""));
    }
    return channels;
}

export function defaultBaseUrlForApiFormat(apiFormat: ApiCallFormat) {
    if (apiFormat === "gemini") return GEMINI_BASE_URL;
    return OPENAI_BASE_URL;
}

function normalizeApiFormat(apiFormat: unknown): ApiCallFormat {
    if (apiFormat === "gemini" || apiFormat === "midjourney" || apiFormat === "custom") return apiFormat;
    return "openai";
}

function uniqueModelOptions(models: string[]) {
    return Array.from(new Set((models || []).map((model) => model.trim()).filter(Boolean)));
}

export function buildApiUrl(baseUrl: string, path: string) {
    const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    const apiBaseUrl = lowerBaseUrl.endsWith("/v1") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`;
    return withLocalProxy(`${apiBaseUrl}${path}`);
}

export function normalizeLocalProxyUrl(value: string) {
    const trimmed = value.trim().replace(/\/+$/, "");
    if (!trimmed) return "";
    return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/** Prefix an outgoing request with the desktop/local forwarding proxy so requests never hit CORS. */
export function withLocalProxy(url: string) {
    if (!/^https?:\/\//i.test(url)) return url;
    const runtimeProxy = desktopRuntimeInfo()?.proxyBaseUrl;
    if (runtimeProxy) {
        const base = normalizeLocalProxyUrl(runtimeProxy);
        if (base && !url.startsWith(`${base}/`)) return `${base}/${url}`;
    }
    const { proxyEnabled, proxyUrl } = useConfigStore.getState().config;
    if (!proxyEnabled) return url;
    const base = normalizeLocalProxyUrl(proxyUrl);
    if (!base || url.startsWith(`${base}/`)) return url;
    return `${base}/${url}`;
}
