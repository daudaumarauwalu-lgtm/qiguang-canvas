import type { ChannelModel, ModelCapability, ModelChannel } from "@/lib/channel-config-manifest";

export const QIGUANG_CHANNEL_ID = "qiguang-official";
export const QIGUANG_RELAY_NAME = "栖光中转站";
export const QIGUANG_RELAY_BASE_URL = "https://qiguanghuajing.org";
export const QIGUANG_RELAY_MODELS_URL = "https://qiguanghuajing.org/channels#qg-models";
export const QIGUANG_PRICING_API_PATH = "/api/pricing";

export type QiguangGroupInfo = {
    name: string;
    label: string;
    ratio?: number;
};

export type QiguangPricingModelItem = {
    model_name?: string;
    description?: string;
    tags?: string;
    owner_by?: string;
    enable_groups?: string[];
    supported_endpoint_types?: string[];
    media_kind?: string;
};

export type QiguangPricingResponse = {
    success?: boolean;
    pricing_version?: string;
    auto_groups?: string[];
    usable_group?: Record<string, string>;
    group_ratio?: Record<string, number>;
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
        id: "seedance2.5-A@稳定",
        name: "seedance2.5-A",
        displayName: "seedance2.5-A",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.25元/秒，720p 0.47元/秒，1080p 0.81元/秒，4k 1.96元/秒。即梦 Drama A 系列旗舰版；4–30整数秒，支持参考图/视频/音频及首尾帧（1080p/4k不支持视频参考与编辑延长），失败自动全额退费。",
        selected: false,
    },
    {
        id: "seedance2.5-flash-A@稳定",
        name: "seedance2.5-flash-A",
        displayName: "seedance2.5-flash-A",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.19元/秒，720p 0.25元/秒。即梦 Drama A 系列极速版；4–30整数秒，支持480p/720p与视频编辑延长，失败自动全额退费。",
        selected: false,
    },
    {
        id: "seedance2.0-A@稳定",
        name: "seedance2.0-A",
        displayName: "seedance2.0-A",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.19元/秒，720p 0.25元/秒，1080p 0.69元/秒，4k 1.62元/秒。即梦 Drama 2.0 A 系列；4–15整数秒，支持480p至4k多清晰度，支持首尾帧与视频编辑延长，失败自动全额退费。",
        selected: false,
    },
    {
        id: "seedance2.0-fast-A@稳定",
        name: "seedance2.0-fast-A",
        displayName: "seedance2.0-fast-A",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.12元/秒，720p 0.19元/秒。即梦 Drama 2.0 快速版；4–15整数秒，适合快速试片与批量生产，失败自动全额退费。",
        selected: false,
    },
    {
        id: "seedance2.0-mini-A@稳定",
        name: "seedance2.0-mini-A",
        displayName: "seedance2.0-mini-A",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "即梦",
        description: "栖光售价：480p 0.07元/秒，720p 0.13元/秒。即梦 Drama 2.0 轻量版；4–15整数秒，单价最低，失败自动全额退费。",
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
        selected: false,
    },
    {
        id: "happywan-nv@稳定",
        name: "happywan-nv",
        displayName: "happywan-nv",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "万相",
        description: "栖光售价：480p 0.12元/秒，720p 0.22元/秒，1080p 0.4元/秒。4–45整数秒，不支持参考视频，支持最多50张参考图、10条音频，按秒计费，失败自动全额退费。",
        selected: false,
    },
    {
        id: "happywan-fixed-nv@稳定",
        name: "happywan-fixed-nv",
        displayName: "happywan-fixed-nv",
        capability: "video",
        protocol: "openai",
        group: "稳定",
        groupTag: "x1",
        ownerBy: "万相",
        description: "栖光售价：480p 3.9元/条，720p 8.87元/条，1080p 16.56元/条。4–45整数秒，按条固定收费（不乘时长），长视频极划算，失败自动全额退费。",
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
    if (endpoints.includes("image")) return "image";

    const name = String(item.model_name || "").toLowerCase();
    if (/(video|sora|veo|kling|wan|seedance|hailuo|vidu|runway|luma)/.test(name)) return "video";
    if (/(audio|tts|speech|voice|music|sound)/.test(name)) return "audio";
    if (/(image|seedream|flux|dall|imagen|sdxl|midjourney|kolors)/.test(name)) return "image";
    return "text";
}

export function parseQiguangPricingResponse(
    payload: QiguangPricingResponse,
    existingModels: readonly ChannelModel[] = [],
): {
    groups: QiguangGroupInfo[];
    models: ChannelModel[];
    pricingVersion: string;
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

    const models: ChannelModel[] = [];
    const seenModelIds = new Set<string>();
    for (const item of payload?.data || []) {
        const modelName = String(item?.model_name || "").trim();
        if (!modelName) continue;
        const capability = inferQiguangCapability(item);
        const enableGroups = Array.isArray(item.enable_groups) && item.enable_groups.length
            ? item.enable_groups.map((g) => String(g || "").trim()).filter(Boolean)
            : [groupNames[0]];

        for (const group of enableGroups) {
            const id = `${modelName}@${group}`;
            if (seenModelIds.has(id)) continue;
            seenModelIds.add(id);
            const ratio = typeof ratioMap[group] === "number" ? ratioMap[group] : undefined;
            const prev = existingById.get(id) || existingByName.get(`${modelName}::${group}`);
            models.push({
                id,
                name: modelName,
                displayName: modelName,
                capability,
                protocol: "openai",
                group,
                ...(ratio !== undefined ? { groupTag: `x${ratio}` } : {}),
                ...(item.owner_by ? { ownerBy: String(item.owner_by).trim() } : {}),
                ...(item.description ? { description: String(item.description).trim() } : {}),
                selected: prev?.selected ?? false,
            });
        }
    }

    return {
        groups,
        models,
        pricingVersion: String(payload?.pricing_version || ""),
    };
}

export async function fetchQiguangModelSquare(
    baseUrl: string,
    existingModels: readonly ChannelModel[] = [],
    wrapProxy: (url: string) => string = (u) => u,
) {
    const cleanBase = (baseUrl || QIGUANG_RELAY_BASE_URL).trim().replace(/\/+$/, "");
    const targetUrl = wrapProxy(`${cleanBase}${QIGUANG_PRICING_API_PATH}`);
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
        return parseQiguangPricingResponse(json, existingModels);
    } finally {
        clearTimeout(timer);
    }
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
        timeoutMs: 120000,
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
