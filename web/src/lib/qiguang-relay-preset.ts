import type { ChannelModel, ChannelModelPricing, ChannelVideoCapabilities, ChannelVideoMode, ModelCapability, ModelChannel } from "@/lib/channel-config-manifest";
import { clampVideoSeconds, videoSecondsRangeForModel } from "@/lib/media-size";

export const QIGUANG_CHANNEL_ID = "qiguang-official";
export const QIGUANG_RELAY_NAME = "栖光中转站";
export const QIGUANG_RELAY_BASE_URL = "https://qiguanghuajing.org";
export const QIGUANG_RELAY_MODELS_URL = "https://qiguanghuajing.org/channels#qg-models";
export const QIGUANG_PRICING_API_PATH = "/api/pricing";
export const QIGUANG_DEFAULT_TIMEOUT_MS = 660000;
export const QIGUANG_RECHARGE_WECHAT = "thlwjylh02";

export function isQiguangOfficialChannel(channel?: Partial<ModelChannel> | null, baseUrl?: string): boolean {
    if (channel?.id === QIGUANG_CHANNEL_ID) return true;
    const targetUrl = String(baseUrl || channel?.baseUrl || "").trim();
    return /(?:^|\/\/)(?:www\.)?qiguanghuajing\.org(?:\/|:|$)/i.test(targetUrl);
}

export type QiguangGroupInfo = {
    name: string;
    label: string;
    ratio?: number;
};

export type QiguangVendorInfo = {
    id?: number;
    name?: string;
    description?: string;
    icon?: string;
};

export type QiguangPricingModelItem = {
    model_name?: string;
    display_name?: string;
    description?: string;
    tags?: string;
    owner_by?: string;
    vendor_id?: number;
    enable_groups?: string[];
    supported_endpoint_types?: string[];
    media_kind?: string;
    quota_type?: number;
    model_price?: number;
    model_ratio?: number;
    billing_mode?: string;
    resolution_prices?: Record<string, number>;
    default_resolution?: string;
    resolutions?: string[];
    default_seconds?: number;
    min_seconds?: number;
    max_seconds?: number;
    aspect_ratios?: string[];
    supports_references?: boolean;
    supports_video_references?: boolean;
    supports_video_edit?: boolean;
    supports_audio_control?: boolean;
    max_images?: number;
};

export type QiguangPricingResponse = {
    success?: boolean;
    pricing_version?: string;
    recharge_wechat?: string;
    auto_groups?: string[];
    usable_group?: Record<string, string>;
    group_ratio?: Record<string, number>;
    vendors?: QiguangVendorInfo[];
    data?: QiguangPricingModelItem[];
};

const LEGACY_FAKE_IDS = new Set([
    "gpt-image-1@official",
    "gpt-image-1@eco",
    "flux-kontext-pro@official",
    "flux-kontext-pro@fast",
    "seedream-3.0@eco",
    "imagen-4@promo",
    "sora-2@official",
    "sora-2@eco",
    "kling-v2-1@official",
    "kling-v2-1@fast",
    "veo-3@fast",
    "minimax-speech-02@official",
    "tts-1@eco",
    "suno-v4@promo",
    "gpt-4o-mini@eco",
    "gemini-2.5-pro@official",
    "claude-sonnet-4@fast",
    "deepseek-chat@promo",
]);

const LEGACY_FAKE_GROUPS = new Set(["官方稳定组", "高性价比组", "极速专线组", "特惠体验组"]);

/** Fallback snapshot matching https://qiguanghuajing.org/api/pricing when offline; live sync updates automatically. */
export const QIGUANG_INITIAL_MODELS: ChannelModel[] = [
    {
        id: "seedance-2.5@稳定",
        name: "seedance-2.5",
        displayName: "seedance-2.5",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.25元/秒，720p 0.47元/秒，1080p 0.81元/秒，4k 1.96元/秒。即梦旗舰版；4–30整数秒，支持参考图/视频/音频及首尾帧（1080p/4k不支持视频参考与编辑延长），失败自动全额退费。",
        pricing: { quotaType: 0, billingMode: "tiered_expr", resolutionPrices: { "480p": 0.25, "720p": 0.47, "1080p": 0.81, "4k": 1.96 }, groupRatio: 1 },
        videoCapabilities: { modes: ["frames", "reference", "video_edit"], supportsVideoEdit: true, resolutions: ["480", "720", "1080", "4k"], videoEditResolutions: ["480", "720"], supportsAdaptiveRatio: true, videoEditLocksAdaptiveRatio: true, supportsAudio: true },
        selected: false,
    },
    {
        id: "seedance-2.5-flash@稳定",
        name: "seedance-2.5-flash",
        displayName: "seedance-2.5-flash",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.19元/秒，720p 0.25元/秒。即梦极速版；4–30整数秒，支持480p/720p与视频编辑延长，失败自动全额退费。",
        pricing: { quotaType: 0, billingMode: "tiered_expr", resolutionPrices: { "480p": 0.19, "720p": 0.25 }, groupRatio: 1 },
        videoCapabilities: { modes: ["reference", "video_edit"], supportsVideoEdit: true, resolutions: ["480", "720"], videoEditResolutions: ["480", "720"], supportsAdaptiveRatio: false, videoEditLocksAdaptiveRatio: false, supportsAudio: true },
        selected: false,
    },
    {
        id: "seedance-2.0@稳定",
        name: "seedance-2.0",
        displayName: "seedance-2.0",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.19元/秒，720p 0.25元/秒，1080p 0.69元/秒，4k 1.62元/秒。即梦 2.0；4–15整数秒，支持480p至4k多清晰度，支持首尾帧与视频编辑延长，失败自动全额退费。",
        pricing: { quotaType: 0, billingMode: "tiered_expr", resolutionPrices: { "480p": 0.19, "720p": 0.25, "1080p": 0.69, "4k": 1.62 }, groupRatio: 1 },
        videoCapabilities: { modes: ["frames", "reference", "video_edit"], supportsVideoEdit: true, resolutions: ["480", "720", "1080", "4k"], videoEditResolutions: ["480", "720"], supportsAdaptiveRatio: true, videoEditLocksAdaptiveRatio: true, supportsAudio: true },
        selected: false,
    },
    {
        id: "seedance-2.0-fast@稳定",
        name: "seedance-2.0-fast",
        displayName: "seedance-2.0-fast",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.12元/秒，720p 0.19元/秒。即梦 2.0 快速版；4–15整数秒，适合快速试片与批量生产，失败自动全额退费。",
        pricing: { quotaType: 0, billingMode: "tiered_expr", resolutionPrices: { "480p": 0.12, "720p": 0.19 }, groupRatio: 1 },
        videoCapabilities: { modes: ["reference", "video_edit"], supportsVideoEdit: true, resolutions: ["480", "720"], videoEditResolutions: ["480", "720"], supportsAdaptiveRatio: false, videoEditLocksAdaptiveRatio: false, supportsAudio: true },
        selected: false,
    },
    {
        id: "seedance-2.0-mini@稳定",
        name: "seedance-2.0-mini",
        displayName: "seedance-2.0-mini",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.07元/秒，720p 0.13元/秒。即梦 2.0 轻量版；4–15整数秒，单价最低，失败自动全额退费。",
        pricing: { quotaType: 0, billingMode: "tiered_expr", resolutionPrices: { "480p": 0.07, "720p": 0.13 }, groupRatio: 1 },
        videoCapabilities: { modes: ["reference", "video_edit"], supportsVideoEdit: true, resolutions: ["480", "720"], videoEditResolutions: ["480", "720"], supportsAdaptiveRatio: false, videoEditLocksAdaptiveRatio: false, supportsAudio: true },
        selected: false,
    },
    {
        id: "happywan@稳定",
        name: "happywan",
        displayName: "happywan",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "万相",
        description: "栖光售价：480p 0.17元/秒，720p 0.3元/秒，1080p 0.58元/秒。4–45整数秒，支持参考视频与最多50张参考图、10条音频，按秒计费，失败自动全额退费。",
        pricing: { quotaType: 0, billingMode: "tiered_expr", resolutionPrices: { "480p": 0.17, "720p": 0.3, "1080p": 0.58 }, groupRatio: 1 },
        videoCapabilities: { modes: ["reference"], supportsVideoEdit: false, resolutions: ["480", "720", "1080"], supportsAdaptiveRatio: false, supportsAudio: true },
        selected: false,
    },
    {
        id: "happywan-pack@稳定",
        name: "happywan-pack",
        displayName: "happywan-pack",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "万相",
        description: "栖光售价：480p 3.9元/条，720p 8.87元/条，1080p 16.56元/条。4–45整数秒，按条固定收费（不乘时长），长视频极划算，失败自动全额退费。",
        pricing: { quotaType: 1, modelPrice: 3.9, resolutionPrices: { "480p": 3.9, "720p": 8.87, "1080p": 16.56 }, groupRatio: 1 },
        videoCapabilities: { modes: ["reference"], supportsVideoEdit: false, resolutions: ["480", "720", "1080"], supportsAdaptiveRatio: false, supportsAudio: true },
        selected: false,
    },
    {
        id: "seed-audio-1.5@稳定",
        name: "seed-audio-1.5",
        displayName: "seed-audio-1.5",
        capability: "audio",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：2.09元/次。Seed Audio 1.5；按次收费，支持文字生成、图片参考、音色参考、视频配音，失败自动退费。",
        pricing: { quotaType: 1, modelPrice: 2.09, groupRatio: 1 },
        selected: false,
    },
    {
        id: "gemini-3-pro-image-preview@稳定",
        name: "gemini-3-pro-image-preview",
        displayName: "gemini-3-pro-image-preview",
        capability: "image",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "Google",
        vendorIcon: "Google",
        description: "栖光售价：0.18元/次。Google Gemini 3 Pro 高画质生图与多图参考编辑，支持 1K/2K/4K 与中文字体渲染，已自动转换接口格式。",
        pricing: { quotaType: 1, modelPrice: 0.18, groupRatio: 1 },
        selected: false,
    },
    {
        id: "gpt-image-2@稳定",
        name: "gpt-image-2",
        displayName: "gpt-image-2",
        capability: "image",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "OpenAI",
        vendorIcon: "OpenAI",
        description: "栖光售价：0.07元/次。OpenAI GPT Image 2，支持文生图、局部重绘与透明背景。",
        pricing: { quotaType: 1, modelPrice: 0.07, groupRatio: 1 },
        selected: false,
    },
    {
        id: "gpt-image-2.5-flare@稳定",
        name: "gpt-image-2.5-flare",
        displayName: "gpt-image-2.5-flare",
        capability: "image",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "OpenAI",
        vendorIcon: "OpenAI",
        description: "栖光售价：0.1元/次。GPT Image 2.5 极速生图版，支持参考图、文字排版与多轮编辑。",
        pricing: { quotaType: 1, modelPrice: 0.1, groupRatio: 1 },
        selected: false,
    },
    {
        id: "gpt-image-2.5-sunburst@稳定",
        name: "gpt-image-2.5-sunburst",
        displayName: "gpt-image-2.5-sunburst",
        capability: "image",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "OpenAI",
        vendorIcon: "OpenAI",
        description: "栖光售价：0.1元/次。GPT Image 2.5 高精度商业设计与产品摄影精绘版。",
        pricing: { quotaType: 1, modelPrice: 0.1, groupRatio: 1 },
        selected: false,
    },
    {
        id: "gpt-image-2.6-flare@稳定",
        name: "gpt-image-2.6-flare",
        displayName: "gpt-image-2.6-flare",
        capability: "image",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "OpenAI",
        vendorIcon: "OpenAI",
        description: "栖光售价：0.15元/次。GPT Image 2.6 极速版，支持透明背景、SVG 与动态 GIF 输出。",
        pricing: { quotaType: 1, modelPrice: 0.15, groupRatio: 1 },
        selected: false,
    },
    {
        id: "gpt-image-2.6-sunburst@稳定",
        name: "gpt-image-2.6-sunburst",
        displayName: "gpt-image-2.6-sunburst",
        capability: "image",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "OpenAI",
        vendorIcon: "OpenAI",
        description: "栖光售价：0.15元/次。GPT Image 2.6 高细节一致版，擅长复杂文字排版、多轮编辑与商业摄影。",
        pricing: { quotaType: 1, modelPrice: 0.15, groupRatio: 1 },
        selected: false,
    },
    {
        id: "gemini-nano-banana-2.1@稳定",
        name: "gemini-nano-banana-2.1",
        displayName: "gemini-nano-banana-2.1",
        capability: "image",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "Google",
        vendorIcon: "Google",
        description: "栖光售价：0.24元/次。Nano Banana 2.1 多轮修图与扩图模型，网关已自动将标准生图请求转为对话出图格式。",
        pricing: { quotaType: 1, modelPrice: 0.24, groupRatio: 1 },
        selected: false,
    },
    {
        id: "doubao-seedream-5-0-pro-260628@稳定",
        name: "doubao-seedream-5-0-pro-260628",
        displayName: "doubao-seedream-5-0-pro-260628",
        capability: "image",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "豆包",
        vendorIcon: "Doubao",
        description: "栖光售价：0.77元/次。豆包 Seedream 5.0 Pro 高清旗舰生图，已自动转换像素尺寸规范与参考图格式。",
        pricing: { quotaType: 1, modelPrice: 0.77, groupRatio: 1 },
        selected: false,
    },
    {
        id: "midjourney@稳定",
        name: "midjourney",
        displayName: "midjourney",
        capability: "image",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "Midjourney",
        vendorIcon: "Midjourney",
        description: "栖光售价：0.66元/次。Midjourney 旗舰艺术出图，网关已自动将标准生图请求转为 /mj/submit/imagine 并轮询取图。",
        pricing: { quotaType: 1, modelPrice: 0.66, groupRatio: 1 },
        selected: false,
    },
];

function inferQiguangCapability(item: QiguangPricingModelItem): ModelCapability {
    const kind = String(item.media_kind || "").toLowerCase();
    if (kind === "image" || kind === "video" || kind === "audio" || kind === "text") return kind;

    const tags = String(item.tags || "").toLowerCase();
    if (tags.includes("视频")) return "video";
    if (tags.includes("音频") || tags.includes("语音") || tags.includes("音乐")) return "audio";
    if (tags.includes("图片") || tags.includes("图像") || tags.includes("绘画")) return "image";

    const endpoints = Array.isArray(item.supported_endpoint_types)
        ? item.supported_endpoint_types.join(",").toLowerCase()
        : "";
    if (endpoints.includes("video")) return "video";
    if (endpoints.includes("audio")) return "audio";
    if (endpoints.includes("image") || endpoints.includes("midjourney") || endpoints.includes("mj")) return "image";

    const name = String(item.model_name || "").toLowerCase();
    if (/(video|sora|veo|kling|wan|seedance|hailuo|vidu|runway|luma|jimeng)/.test(name)) return "video";
    if (/(audio|tts|speech|voice|music|sound)/.test(name)) return "audio";
    if (/(\bmidjourney\b|^mj[-_/\s@]|[-_/\s]mj[-_/\s@]|^mj$|\bniji[-_/\s@\d]|\bniji$|image|seedream|flux|dall|imagen|sdxl|kolors)/.test(name)) return "image";
    return "text";
}

export function parseQiguangPricingResponse(
    payload: QiguangPricingResponse,
    existingModels: readonly ChannelModel[] = [],
): {
    groups: QiguangGroupInfo[];
    models: ChannelModel[];
    pricingVersion: string;
    rechargeWechat: string;
} {
    const existingById = new Map<string, ChannelModel>();
    const existingByName = new Map<string, ChannelModel>();
    for (const m of existingModels) {
        if (m.id) existingById.set(m.id, m);
        existingByName.set(`${m.name}::${m.group || ""}`, m);
    }

    const ratioMap = payload?.group_ratio && typeof payload.group_ratio === "object" ? payload.group_ratio : {};
    const usableMap = payload?.usable_group && typeof payload.usable_group === "object" ? payload.usable_group : {};

    const groupNames: string[] = [];
    const seenGroups = new Set<string>();
    const addGroupName = (raw: unknown) => {
        const g = typeof raw === "string" ? raw.trim() : "";
        if (!g || seenGroups.has(g)) return;
        seenGroups.add(g);
        groupNames.push(g);
    };

    for (const key of Object.keys(usableMap)) addGroupName(key);
    for (const g of payload?.auto_groups || []) addGroupName(g);
    for (const item of payload?.data || []) {
        for (const g of item?.enable_groups || []) addGroupName(g);
    }
    if (!groupNames.length) addGroupName("默认");

    const groups: QiguangGroupInfo[] = groupNames.map((name) => {
        const ratio = typeof ratioMap[name] === "number" ? ratioMap[name] : undefined;
        const label = typeof usableMap[name] === "string" && usableMap[name].trim() ? usableMap[name].trim() : name;
        return { name, label, ratio };
    });

    const vendorIconById = new Map<number, string>();
    const vendorIconByName = new Map<string, string>();
    for (const vendor of payload?.vendors || []) {
        const icon = typeof vendor?.icon === "string" ? vendor.icon.trim() : "";
        if (!icon) continue;
        if (typeof vendor?.id === "number") vendorIconById.set(vendor.id, icon);
        if (typeof vendor?.name === "string" && vendor.name.trim()) {
            vendorIconByName.set(vendor.name.trim().toLowerCase(), icon);
        }
    }

    const models: ChannelModel[] = [];
    const seenModelIds = new Set<string>();
    for (const item of payload?.data || []) {
        const modelName = String(item?.model_name || "").trim();
        if (!modelName) continue;
        const capability = inferQiguangCapability(item);
        const ownerBy = item.owner_by ? String(item.owner_by).trim() : "";
        const vendorIcon = (typeof item.vendor_id === "number" ? vendorIconById.get(item.vendor_id) : undefined)
            || (ownerBy ? vendorIconByName.get(ownerBy.toLowerCase()) : undefined);
        const enableGroups = Array.isArray(item.enable_groups) && item.enable_groups.length
            ? item.enable_groups.map((g) => String(g || "").trim()).filter(Boolean)
            : [groupNames[0]];

        for (const group of enableGroups) {
            const id = `${modelName}@${group}`;
            if (seenModelIds.has(id)) continue;
            seenModelIds.add(id);
            const ratio = typeof ratioMap[group] === "number" ? ratioMap[group] : undefined;
            const prev = existingById.get(id) || existingByName.get(`${modelName}::${group}`);
            const endpointTypes = Array.isArray(item.supported_endpoint_types)
                ? item.supported_endpoint_types.map((t) => String(t || "").toLowerCase())
                : [];
            const usesMjProtocol = endpointTypes.includes("midjourney")
                || endpointTypes.includes("mj")
                || /^mj_(imagine|fast|relax|turbo)$/i.test(modelName);
            const pricing = extractItemPricing(item, ratio);
            const selected = prev?.selected ?? false;
            const selectionOrder =
                selected && typeof prev?.selectionOrder === "number" && Number.isFinite(prev.selectionOrder) && prev.selectionOrder > 0
                    ? Math.floor(prev.selectionOrder)
                    : undefined;
            const displayName = String(item?.display_name || "").trim() || modelName;
            const builtinMatch = QIGUANG_INITIAL_MODELS.find((m) => m.id === id || m.name === modelName);
            const liveCaps = capability === "video" ? extractLiveVideoCapabilities(item, modelName) : undefined;
            const videoCapabilities = liveCaps || prev?.videoCapabilities || builtinMatch?.videoCapabilities;
            models.push({
                id,
                name: modelName,
                displayName,
                capability,
                protocol: usesMjProtocol ? "midjourney" : "openai",
                group,
                ...(ratio !== undefined ? { groupTag: `x${ratio}` } : {}),
                ...(ownerBy ? { ownerBy } : {}),
                ...(vendorIcon ? { vendorIcon } : {}),
                ...(item.description ? { description: String(item.description).trim() } : {}),
                ...(pricing ? { pricing } : {}),
                ...(videoCapabilities ? { videoCapabilities } : {}),
                selected,
                ...(selectionOrder !== undefined ? { selectionOrder } : {}),
            });
        }
    }

    const rechargeWechat =
        typeof payload?.recharge_wechat === "string" && payload.recharge_wechat.trim()
            ? payload.recharge_wechat.trim()
            : QIGUANG_RECHARGE_WECHAT;

    return {
        groups,
        models,
        pricingVersion: String(payload?.pricing_version || ""),
        rechargeWechat,
    };
}

const QIGUANG_PRICING_CACHE_TTL_MS = 5 * 60 * 1000;
const qiguangPricingCache = new Map<string, { payload: QiguangPricingResponse; fetchedAt: number }>();
const qiguangPricingInFlight = new Map<string, Promise<QiguangPricingResponse>>();

export async function fetchQiguangPricingRaw(
    baseUrl: string,
    wrapProxy: (url: string) => string = (u) => u,
    options?: { force?: boolean },
): Promise<QiguangPricingResponse> {
    const cleanBase = (baseUrl || QIGUANG_RELAY_BASE_URL).trim().replace(/\/+$/, "");
    const cached = qiguangPricingCache.get(cleanBase);
    if (!options?.force && cached && Date.now() - cached.fetchedAt < QIGUANG_PRICING_CACHE_TTL_MS) {
        return cached.payload;
    }
    const existing = qiguangPricingInFlight.get(cleanBase);
    if (existing) return existing;

    const targetUrl = wrapProxy(`${cleanBase}${QIGUANG_PRICING_API_PATH}`);
    const requestPromise = (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error("QIGUANG_SQUARE_TIMEOUT")), 15000);
        try {
            const res = await fetch(targetUrl, {
                method: "GET",
                headers: { Accept: "application/json" },
                signal: controller.signal,
            });
            if (!res.ok) {
                throw new Error(`模型广场返回 HTTP ${res.status}`);
            }
            const json = (await res.json()) as QiguangPricingResponse;
            if (!json || !Array.isArray(json.data)) {
                throw new Error("模型广场返回格式异常");
            }
            qiguangPricingCache.set(cleanBase, { payload: json, fetchedAt: Date.now() });
            return json;
        } finally {
            clearTimeout(timer);
            qiguangPricingInFlight.delete(cleanBase);
        }
    })();

    qiguangPricingInFlight.set(cleanBase, requestPromise);
    return requestPromise;
}

export async function fetchQiguangModelSquare(
    baseUrl: string,
    existingModels: readonly ChannelModel[] | (() => readonly ChannelModel[]) = [],
    wrapProxy: (url: string) => string = (u) => u,
    options?: { force?: boolean },
) {
    const json = await fetchQiguangPricingRaw(baseUrl, wrapProxy, options);
    const liveExisting = typeof existingModels === "function" ? existingModels() : existingModels;
    return parseQiguangPricingResponse(json, liveExisting);
}

export function createBuiltinQiguangChannel(existingApiKey = ""): ModelChannel {
    return {
        id: QIGUANG_CHANNEL_ID,
        name: QIGUANG_RELAY_NAME,
        description: "软件内置「栖光中转站」模型广场：填写密钥后，按分组勾选需要使用的模型即可同步到画布节点下拉框。",
        builtIn: true,
        enabled: true,
        baseUrl: QIGUANG_RELAY_BASE_URL,
        apiKey: existingApiKey,
        apiFormat: "openai",
        timeoutMs: QIGUANG_DEFAULT_TIMEOUT_MS,
        models: QIGUANG_INITIAL_MODELS.map((m) => ({ ...m })),
    };
}

/** Detect old placeholder or demo channels so existing local configs migrate cleanly to real Qiguang models. */
export function isLegacyPlaceholderQiguangChannel(channel: Partial<ModelChannel> | undefined): boolean {
    if (!channel || channel.id !== QIGUANG_CHANNEL_ID) return false;
    const models = Array.isArray(channel.models) ? channel.models : [];
    if (models.length === 0) return true;
    const hasOldPlaceholder =
        models.length <= 3 &&
        models.every((m) => !m.group && (String(m.displayName || "").includes("待接入") || channel.name?.includes("筹备中")));
    const hasDemoFakeModels = models.some(
        (m) => (m.id && LEGACY_FAKE_IDS.has(m.id)) || (m.group && LEGACY_FAKE_GROUPS.has(m.group)),
    );
    return hasOldPlaceholder || hasDemoFakeModels;
}

function extractLiveVideoCapabilities(item: QiguangPricingModelItem, modelName: string): ChannelVideoCapabilities | undefined {
    const hasLive =
        (Array.isArray(item.resolutions) && item.resolutions.length > 0) ||
        Array.isArray(item.aspect_ratios) ||
        typeof item.supports_video_edit === "boolean" ||
        typeof item.supports_audio_control === "boolean" ||
        typeof item.supports_references === "boolean" ||
        typeof item.supports_video_references === "boolean" ||
        (typeof item.min_seconds === "number" && item.min_seconds > 0) ||
        (typeof item.max_seconds === "number" && item.max_seconds > 0);
    if (!hasLive) return undefined;

    const mLow = modelName.trim().toLowerCase();
    const caps: ChannelVideoCapabilities = {};
    if (Array.isArray(item.resolutions) && item.resolutions.length > 0) {
        const mapped = item.resolutions
            .map((r) => String(r || "").trim().toLowerCase().replace(/p$/i, ""))
            .filter(Boolean);
        if (mapped.length > 0) caps.resolutions = [...new Set(mapped)];
    }
    if (Array.isArray(item.aspect_ratios) && item.aspect_ratios.length > 0) {
        const ars = [...new Set(item.aspect_ratios.map((a) => String(a || "").trim().toLowerCase()).filter(Boolean))];
        if (ars.length > 0) {
            caps.aspectRatios = ars;
            caps.supportsAdaptiveRatio = ars.includes("adaptive") || ars.includes("auto");
        }
    }
    if (typeof item.min_seconds === "number" && Number.isFinite(item.min_seconds) && item.min_seconds > 0) {
        caps.minSeconds = Math.floor(item.min_seconds);
    }
    if (typeof item.max_seconds === "number" && Number.isFinite(item.max_seconds) && item.max_seconds > 0) {
        caps.maxSeconds = Math.floor(item.max_seconds);
    }
    if (typeof item.supports_video_references === "boolean") {
        caps.supportsVideoReferences = item.supports_video_references;
    }
    if (typeof item.supports_audio_control === "boolean") {
        caps.supportsAudio = item.supports_audio_control;
    }
    if (typeof item.supports_video_edit === "boolean") {
        caps.supportsVideoEdit = item.supports_video_edit;
        if (item.supports_video_edit) {
            const editRes = (caps.resolutions || []).filter((r) => r === "480" || r === "720");
            if (editRes.length > 0) caps.videoEditResolutions = editRes;
            caps.videoEditLocksAdaptiveRatio = Boolean(caps.supportsAdaptiveRatio);
        }
    }
    if (typeof item.max_images === "number" && Number.isFinite(item.max_images) && item.max_images > 0) {
        caps.maxImages = Math.floor(item.max_images);
    }
    if (mLow.startsWith("kling-4.5")) {
        caps.supportsAudio = false;
        caps.supportsVideoEdit = false;
        const limitTwoImages =
            mLow === "kling-4.5-pack" ||
            mLow.includes("preview") ||
            mLow === "kling-4.5-1080" ||
            mLow === "kling-4.5-480" ||
            (caps.maxImages !== undefined && caps.maxImages <= 2);
        const modes: ChannelVideoMode[] = limitTwoImages ? ["frames"] : ["frames", "reference"];
        if (limitTwoImages) caps.maxImages = 2;
        caps.modes = modes;
    } else if (mLow === "muse-video-2.0" || mLow === "muse-video-2.0-edit" || mLow === "muse-video-2.0-extend" || mLow === "muse") {
        caps.supportsAudio = false;
        caps.supportsAdaptiveRatio = false;
        caps.supportsVideoEdit = true;
        caps.videoEditResolutions = ["720"];
        caps.videoEditLocksAdaptiveRatio = false;
        caps.modes = ["frames", "reference", "video_edit"];
    } else if (mLow.startsWith("happywan")) {
        caps.modes = ["reference"];
        caps.supportsVideoEdit = false;
    } else if (caps.supportsVideoEdit) {
        const nonFrame =
            mLow === "seedance-2.5-flash" ||
            mLow === "seedance-2.5-flash-pack" ||
            mLow === "seedance-2.0-fast" ||
            mLow === "seedance-2.0-fast-pack" ||
            mLow === "seedance-2.0-mini" ||
            mLow === "seedance2.5-flash-a" ||
            mLow === "seedance2.0-fast-a" ||
            mLow === "seedance2.0-mini-a";
        caps.modes = nonFrame ? ["reference", "video_edit"] : ["frames", "reference", "video_edit"];
    }
    return caps;
}

function extractItemPricing(item: QiguangPricingModelItem, groupRatio?: number): ChannelModelPricing | undefined {
    const pricing: ChannelModelPricing = {};
    if (typeof item.quota_type === "number" && Number.isFinite(item.quota_type)) {
        pricing.quotaType = item.quota_type;
    }
    if (typeof item.billing_mode === "string" && item.billing_mode.trim()) {
        pricing.billingMode = item.billing_mode.trim();
    }
    if (typeof item.model_price === "number" && Number.isFinite(item.model_price) && item.model_price > 0) {
        pricing.modelPrice = item.model_price;
    }
    if (item.resolution_prices && typeof item.resolution_prices === "object" && !Array.isArray(item.resolution_prices)) {
        const resPrices: Record<string, number> = {};
        for (const [key, val] of Object.entries(item.resolution_prices)) {
            const normalizedKey = String(key || "").trim().toLowerCase();
            if (normalizedKey && typeof val === "number" && Number.isFinite(val) && val > 0) {
                resPrices[normalizedKey] = val;
            }
        }
        if (Object.keys(resPrices).length > 0) {
            pricing.resolutionPrices = resPrices;
        }
    }
    if (typeof groupRatio === "number" && Number.isFinite(groupRatio) && groupRatio > 0) {
        pricing.groupRatio = groupRatio;
    }
    return Object.keys(pricing).length > 0 ? pricing : undefined;
}

export function formatQiguangPrice(amount: number, currencySymbol = "¥"): string {
    const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
    return `${currencySymbol}${safe.toFixed(2)}`;
}

export function normalizeQiguangResolutionKey(vquality?: string): string {
    const raw = String(vquality || "").trim().toLowerCase();
    if (!raw || raw === "auto" || raw === "medium" || raw === "high" || raw === "720" || raw === "720p") return "720p";
    if (raw === "4k" || raw === "2160" || raw === "2160p") return "4k";
    if (raw === "1080" || raw === "1080p") return "1080p";
    if (raw === "low" || raw === "480" || raw === "480p") return "480p";
    if (/^\d+$/.test(raw)) return `${raw}p`;
    return raw;
}

export function parseFallbackPricingFromDescription(description?: string, groupTag?: string): ChannelModelPricing | undefined {
    const desc = String(description || "");
    const tagMatch = String(groupTag || "").match(/x\s*([0-9]+(?:\.[0-9]+)?)/i);
    const groupRatio = tagMatch ? Number(tagMatch[1]) : 1;
    const validRatio = Number.isFinite(groupRatio) && groupRatio > 0 ? groupRatio : 1;

    const perSecondMatches = Array.from(desc.matchAll(/(\d{3,4}p|4k)\s*([0-9]+(?:\.[0-9]+)?)\s*元\s*\/\s*秒/gi));
    if (perSecondMatches.length > 0) {
        const resolutionPrices: Record<string, number> = {};
        for (const m of perSecondMatches) {
            const key = m[1].toLowerCase();
            const val = Number(m[2]);
            if (Number.isFinite(val) && val > 0) resolutionPrices[key] = val;
        }
        if (Object.keys(resolutionPrices).length > 0) {
            return { quotaType: 0, billingMode: "tiered_expr", resolutionPrices, groupRatio: validRatio };
        }
    }

    const perVideoMatches = Array.from(desc.matchAll(/(\d{3,4}p|4k)\s*([0-9]+(?:\.[0-9]+)?)\s*元\s*\/\s*条/gi));
    if (perVideoMatches.length > 0) {
        const resolutionPrices: Record<string, number> = {};
        for (const m of perVideoMatches) {
            const key = m[1].toLowerCase();
            const val = Number(m[2]);
            if (Number.isFinite(val) && val > 0) resolutionPrices[key] = val;
        }
        if (Object.keys(resolutionPrices).length > 0) {
            return { quotaType: 1, resolutionPrices, groupRatio: validRatio };
        }
    }

    const perCallMatch = desc.match(/([0-9]+(?:\.[0-9]+)?)\s*元\s*\/\s*次/i);
    if (perCallMatch) {
        const val = Number(perCallMatch[1]);
        if (Number.isFinite(val) && val > 0) {
            return { quotaType: 1, modelPrice: val, groupRatio: validRatio };
        }
    }

    return undefined;
}

export function estimateQiguangModelPrice(
    model: ChannelModel,
    params: {
        mode: "image" | "video" | "audio" | "text";
        count?: number | string;
        vquality?: string;
        videoSeconds?: number | string;
        currencySymbol?: string;
    },
): { amount: number; perResultAmount: number; resultCount: number; currencySymbol: string } | null {
    if (params.mode === "text") return null;

    const fallbackBuiltin = QIGUANG_INITIAL_MODELS.find(
        (m) => (model.id && m.id === model.id) || m.name === model.name,
    );
    const pricing =
        model.pricing ||
        fallbackBuiltin?.pricing ||
        parseFallbackPricingFromDescription(model.description, model.groupTag);
    if (!pricing) return null;

    const ratio = pricing.groupRatio && pricing.groupRatio > 0 ? pricing.groupRatio : 1;
    const currencySymbol = params.currencySymbol || "¥";

    if (params.mode === "video") {
        const resPrices = pricing.resolutionPrices;
        if (resPrices && Object.keys(resPrices).length > 0) {
            const normalizedKey = normalizeQiguangResolutionKey(params.vquality);
            // Match actual submission clamp: e.g. happywan clamps 4k -> 1080p when 4k isn't supported.
            const resolvedKey =
                normalizedKey in resPrices
                    ? normalizedKey
                    : normalizedKey === "4k" && "1080p" in resPrices
                      ? "1080p"
                      : "720p" in resPrices
                        ? "720p"
                        : Object.keys(resPrices)[0];
            const unitPrice = resPrices[resolvedKey];
            if (!Number.isFinite(unitPrice) || unitPrice <= 0) return null;

            const isPerSecond = pricing.billingMode === "tiered_expr" || pricing.quotaType === 0;
            if (isPerSecond) {
                const range = videoSecondsRangeForModel(model.name);
                const seconds = Number(clampVideoSeconds(String(params.videoSeconds || "6"), range.max));
                const amount = Math.round(unitPrice * seconds * ratio * 10000) / 10000;
                return { amount, perResultAmount: amount, resultCount: 1, currencySymbol };
            }
            const amount = Math.round(unitPrice * ratio * 10000) / 10000;
            return { amount, perResultAmount: amount, resultCount: 1, currencySymbol };
        }
        if (pricing.modelPrice && pricing.modelPrice > 0) {
            const amount = Math.round(pricing.modelPrice * ratio * 10000) / 10000;
            return { amount, perResultAmount: amount, resultCount: 1, currencySymbol };
        }
        return null;
    }

    if (params.mode === "image") {
        if (pricing.modelPrice && pricing.modelPrice > 0) {
            const resultCount = Math.max(1, Math.floor(Number(params.count) || 1));
            const perResultAmount = Math.round(pricing.modelPrice * ratio * 10000) / 10000;
            const amount = Math.round(perResultAmount * resultCount * 10000) / 10000;
            return { amount, perResultAmount, resultCount, currencySymbol };
        }
        return null;
    }

    if (params.mode === "audio") {
        if (pricing.modelPrice && pricing.modelPrice > 0) {
            const amount = Math.round(pricing.modelPrice * ratio * 10000) / 10000;
            return { amount, perResultAmount: amount, resultCount: 1, currencySymbol };
        }
        return null;
    }

    return null;
}
