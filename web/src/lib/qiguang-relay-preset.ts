import type { ChannelModel, ModelChannel } from "@/lib/channel-config-manifest";

export const QIGUANG_CHANNEL_ID = "qiguang-official";
export const QIGUANG_RELAY_NAME = "栖光中转站";
export const QIGUANG_RELAY_BASE_URL = "https://qiguanghuajing.org";
export const QIGUANG_RELAY_MODELS_URL = "https://qiguanghuajing.org/channels#qg-models";

export const QIGUANG_GROUP_META: Record<string, { color: string; dotClass: string; desc: string }> = {
    官方稳定组: { color: "blue", dotClass: "bg-blue-500", desc: "官方直连通道，高并发、高成功率" },
    高性价比组: { color: "green", dotClass: "bg-emerald-500", desc: "精选低价倍率渠道，日常出图省 30%～50%" },
    极速专线组: { color: "purple", dotClass: "bg-violet-500", desc: "低延迟高吞吐专线，适合连续分镜生成" },
    特惠体验组: { color: "orange", dotClass: "bg-amber-500", desc: "限时优惠或轻量体验线路，适合草稿试跑" },
};

export const QIGUANG_DEMO_MODELS: ChannelModel[] = [
    // 图片模型
    {
        id: "gpt-image-1@official",
        name: "gpt-image-1",
        displayName: "GPT-Image-1",
        modelFamily: "GPT-Image-1",
        capability: "image",
        protocol: "openai",
        group: "官方稳定组",
        groupTag: "官方原线 · 高精度",
        description: "通用高质量文生图与局部改图，人物文字还原度稳。",
        selected: true,
    },
    {
        id: "gpt-image-1@eco",
        name: "gpt-image-1",
        displayName: "GPT-Image-1",
        modelFamily: "GPT-Image-1",
        capability: "image",
        protocol: "openai",
        group: "高性价比组",
        groupTag: "省40%",
        description: "同款图像能力，低倍率特惠通道。",
        selected: false,
    },
    {
        id: "flux-kontext-pro@official",
        name: "flux-kontext-pro",
        displayName: "Flux Kontext Pro",
        modelFamily: "Flux Kontext Pro",
        capability: "image",
        protocol: "openai",
        group: "官方稳定组",
        groupTag: "一致性强",
        description: "擅长角色多角度一致与参考图重绘。",
        selected: true,
    },
    {
        id: "flux-kontext-pro@fast",
        name: "flux-kontext-pro",
        displayName: "Flux Kontext Pro",
        modelFamily: "Flux Kontext Pro",
        capability: "image",
        protocol: "openai",
        group: "极速专线组",
        groupTag: "极速出图",
        description: "高速并发通道，分镜连出等待更短。",
        selected: false,
    },
    {
        id: "seedream-3.0@eco",
        name: "seedream-3.0",
        displayName: "即梦 Seedream 3.0",
        modelFamily: "即梦 Seedream 3.0",
        capability: "image",
        protocol: "openai",
        group: "高性价比组",
        groupTag: "中文海报优选",
        description: "国产中文汉字排版与写实商业海报表现极佳。",
        selected: false,
    },
    {
        id: "imagen-4@promo",
        name: "imagen-4",
        displayName: "Google Imagen 4",
        modelFamily: "Google Imagen 4",
        capability: "image",
        protocol: "openai",
        group: "特惠体验组",
        groupTag: "体验特惠",
        description: "质感摄影与光影色彩自然。",
        selected: false,
    },

    // 视频模型
    {
        id: "sora-2@official",
        name: "sora-2",
        displayName: "Sora 2",
        modelFamily: "Sora 2",
        capability: "video",
        protocol: "openai",
        group: "官方稳定组",
        groupTag: "音画同步",
        description: "支持长镜头与自然声画生成，物理规律真实。",
        selected: true,
    },
    {
        id: "sora-2@eco",
        name: "sora-2",
        displayName: "Sora 2",
        modelFamily: "Sora 2",
        capability: "video",
        protocol: "openai",
        group: "高性价比组",
        groupTag: "省50%",
        description: "Sora 2 优惠逆向/中转渠道，适合分镜试跑与批量出片。",
        selected: false,
    },
    {
        id: "kling-v2-1@official",
        name: "kling-v2-1",
        displayName: "可灵 Kling 2.1",
        modelFamily: "可灵 Kling 2.1",
        capability: "video",
        protocol: "openai",
        group: "官方稳定组",
        groupTag: "人物动作稳",
        description: "国产东方人物动作自然流畅，支持首尾帧控制。",
        selected: false,
    },
    {
        id: "kling-v2-1@fast",
        name: "kling-v2-1",
        displayName: "可灵 Kling 2.1",
        modelFamily: "可灵 Kling 2.1",
        capability: "video",
        protocol: "openai",
        group: "极速专线组",
        groupTag: "队列免排队",
        description: "独享加速队列，缩短异步视频等待时间。",
        selected: false,
    },
    {
        id: "veo-3@fast",
        name: "veo-3",
        displayName: "Google Veo 3",
        modelFamily: "Google Veo 3",
        capability: "video",
        protocol: "openai",
        group: "极速专线组",
        groupTag: "电影运镜",
        description: "电影级光线质感与镜头语言控制。",
        selected: false,
    },

    // 音频模型
    {
        id: "minimax-speech-02@official",
        name: "minimax-speech-02",
        displayName: "MiniMax 语音合成 2.0",
        modelFamily: "MiniMax 语音合成 2.0",
        capability: "audio",
        protocol: "openai",
        group: "官方稳定组",
        groupTag: "拟真中文配音",
        description: "自然情感中文配音与旁白表现出色。",
        selected: true,
    },
    {
        id: "tts-1@eco",
        name: "tts-1",
        displayName: "OpenAI TTS-1",
        modelFamily: "OpenAI TTS-1",
        capability: "audio",
        protocol: "openai",
        group: "高性价比组",
        groupTag: "多语种轻量",
        description: "通用快速语音合成，成本极低。",
        selected: false,
    },
    {
        id: "suno-v4@promo",
        name: "suno-v4",
        displayName: "Suno v4 配乐生成",
        modelFamily: "Suno v4 配乐生成",
        capability: "audio",
        protocol: "openai",
        group: "特惠体验组",
        groupTag: "BGM / 歌曲",
        description: "一键生成视频配乐、音效和带人声歌曲。",
        selected: false,
    },

    // 对话 / 识图模型
    {
        id: "gpt-4o-mini@eco",
        name: "gpt-4o-mini",
        displayName: "GPT-4o-Mini",
        modelFamily: "GPT-4o-Mini",
        capability: "text",
        protocol: "openai",
        group: "高性价比组",
        groupTag: "日常识图/提示词",
        description: "性价比极高，适合反推提示词与扩展分镜文案。",
        selected: true,
    },
    {
        id: "gemini-2.5-pro@official",
        name: "gemini-2.5-pro",
        displayName: "Gemini 2.5 Pro",
        modelFamily: "Gemini 2.5 Pro",
        capability: "text",
        protocol: "openai",
        group: "官方稳定组",
        groupTag: "多模态强推理",
        description: "看图理解细节与长剧情拆解能力极强。",
        selected: false,
    },
    {
        id: "claude-sonnet-4@fast",
        name: "claude-sonnet-4",
        displayName: "Claude Sonnet 4",
        modelFamily: "Claude Sonnet 4",
        capability: "text",
        protocol: "openai",
        group: "极速专线组",
        groupTag: "文风细腻",
        description: "适合分镜剧本润色、导演提示词编写。",
        selected: false,
    },
    {
        id: "deepseek-chat@promo",
        name: "deepseek-chat",
        displayName: "DeepSeek V3",
        modelFamily: "DeepSeek V3",
        capability: "text",
        protocol: "openai",
        group: "特惠体验组",
        groupTag: "超低成本",
        description: "中文创意策划与结构化文案扩展性价比之选。",
        selected: false,
    },
];

export function createBuiltinQiguangChannel(existingApiKey = ""): ModelChannel {
    return {
        id: QIGUANG_CHANNEL_ID,
        name: QIGUANG_RELAY_NAME,
        description: "软件内置「栖光中转站」专属渠道：填写密钥后，在下方勾选你需要用到的渠道模型即可同步到画布节点下拉框。",
        builtIn: true,
        enabled: true,
        baseUrl: QIGUANG_RELAY_BASE_URL,
        apiKey: existingApiKey,
        apiFormat: "openai",
        timeoutMs: 120000,
        models: QIGUANG_DEMO_MODELS.map((m) => ({ ...m })),
    };
}

/** Detect old 3-item placeholder channel from v1.0.0 so existing local configs auto-upgrade smoothly. */
export function isLegacyPlaceholderQiguangChannel(channel: Partial<ModelChannel> | undefined): boolean {
    if (!channel || channel.id !== QIGUANG_CHANNEL_ID) return false;
    const models = Array.isArray(channel.models) ? channel.models : [];
    if (models.length === 0) return true;
    return (
        models.length <= 3 &&
        models.every((m) => !m.group && (String(m.displayName || "").includes("待接入") || channel.name?.includes("筹备中")))
    );
}
