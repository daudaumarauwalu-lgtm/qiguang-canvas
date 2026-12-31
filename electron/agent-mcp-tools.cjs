const fs = require("node:fs");
const path = require("node:path");

function readAppVersion() {
    try {
        return fs.readFileSync(path.resolve(__dirname, "..", "VERSION"), "utf8").trim() || "1.0.0";
    } catch {
        return "1.0.0";
    }
}

const AGENT_SERVER_INFO = {
    name: "qiguang-canvas",
    title: "栖光画境本地画布 MCP",
    version: readAppVersion().replace(/^v/i, ""),
};

const AGENT_INSTRUCTIONS = [
    "你已连接到运行在用户本地电脑上的「栖光画境」无限画布桌面软件（纯本地执行，无任何云端账号依赖或积分扣费）。",
    "1. 查看现状：如果用户让你基于当前打开的画布继续创作，先调用 canvas_get_state；如果用户说“把我选中的这几张/这个...”，先调用 canvas_get_selection 读取鼠标当前选中的节点及上下游关系。",
    "2. 查看模型：触发任何生图、生视频、音频或文本生成前，先调用 list_models 查看本地配置单里已开启且可用（ready: true）的模型标识（格式为 渠道ID::模型名）；如果尚未配置或缺少 API Key，直接友好告知用户在软件右上角「设置 → 模型与渠道」填写即可，不要虚构模型名。",
    "   - 视频模型会在 list_models 中返回 videoCapabilities（含 modes、supportsVideoEdit、resolutions、videoEditResolutions、supportsAdaptiveRatio、videoEditLocksAdaptiveRatio、videoEditLocksAdaptiveResolution、supportsAudio）。只有 supportsVideoEdit 为 true 的模型才可传 videoMode: \"video_edit\"（同时必须通过 referenceNodeIds 传入参考视频节点），且分辨率应从 videoEditResolutions 中选择；仅当 supportsAdaptiveRatio 为 true 时可传 aspectRatio: \"adaptive\"。",
    "3. 编排与自动排版：需要一次创建多张卡片、参考连线或分镜工作流时，优先使用 canvas_create_workflow；系统会自动遵循“同级节点竖向排一列、下游节点自动向右推进、参考连线自动对齐且绝不重叠”的规则。需要整理既有乱序画布时，调用 canvas_auto_layout。",
    "4. 导入本地素材：当用户提供本机图片/视频/音频文件路径时，调用 canvas_import_local_media 将素材放上画布并获取真实节点 ID，再将节点 ID 传入 referenceNodeIds 或连线。",
    "5. 发起生成与读取成品：可调用 canvas_generate_image / canvas_generate_video / canvas_generate_audio / canvas_generate_text（或通用 canvas_generate）；若需要等出图/视频轮询结束再拿结果，可传 waitForCompletion: true 或随后用 generation_get_status 查询进度，完成后用 canvas_get_node_media 导出成品原文件到本地目录或查看图片。",
].join("\n");

const MUTATING_TOOL_NAMES = new Set([
    "canvas_create_project",
    "canvas_open_project",
    "canvas_import_local_media",
    "canvas_create_text_nodes",
    "canvas_create_workflow",
    "canvas_connect_nodes",
    "canvas_disconnect_nodes",
    "canvas_update_nodes",
    "canvas_delete_nodes",
    "canvas_auto_layout",
    "canvas_generate",
    "canvas_generate_image",
    "canvas_generate_video",
    "canvas_generate_audio",
    "canvas_generate_text",
    "canvas_get_node_media",
    "canvas_apply_ops",
]);

const GENERATION_TOOL_NAMES = new Set([
    "canvas_generate",
    "canvas_generate_image",
    "canvas_generate_video",
    "canvas_generate_audio",
    "canvas_generate_text",
]);

function isToolRequiringConfirmation(name, args, executionMode) {
    if (executionMode === "auto") return false;
    if (executionMode === "confirm_all_writes") {
        return MUTATING_TOOL_NAMES.has(name);
    }
    if (executionMode === "confirm_generation") {
        if (GENERATION_TOOL_NAMES.has(name)) return true;
        if (name === "canvas_create_workflow" && Array.isArray(args?.nodes)) {
            return args.nodes.some((n) => Boolean(n && n.autoRun));
        }
        if (name === "canvas_apply_ops" && Array.isArray(args?.ops)) {
            return args.ops.some((op) => op && op.type === "run_generation");
        }
    }
    return false;
}

function normalizeVideoResToken(raw) {
    const lower = String(raw || "").trim().toLowerCase();
    if (!lower) return "";
    if (lower === "adaptive" || lower === "自适应") return "adaptive";
    if (lower === "4k" || lower === "2160" || lower === "2160p") return "4k";
    if (lower === "auto") return "";
    const stripped = lower.replace(/p$/i, "");
    return /^\d+$/.test(stripped) && Number(stripped) > 0 ? stripped : "";
}

function inferModelVideoCapabilities(model) {
    const rawName = String(model?.name || "").trim().toLowerCase();
    const explicit = model?.videoCapabilities && typeof model.videoCapabilities === "object" ? model.videoCapabilities : null;
    const desc = String(model?.description || "");
    const resOrder = { "480": 0, "720": 1, "1080": 2, "4k": 3 };
    const priceKeys = model?.pricing?.resolutionPrices && typeof model.pricing.resolutionPrices === "object"
        ? [...new Set(Object.keys(model.pricing.resolutionPrices).map(normalizeVideoResToken).filter(Boolean))]
              .sort((a, b) => (resOrder[a] ?? 99) - (resOrder[b] ?? 99))
        : [];

    let resolutions = ["480", "720", "1080", "4k"];
    let supportsAdaptiveRatio = true;
    let supportsVideoEdit = false;
    let videoEditResolutions = [];
    let videoEditLocksAdaptiveRatio = false;
    let videoEditLocksAdaptiveResolution = false;
    let supportsAudio = true;

    if (
        rawName === "seedance2.5-a" ||
        rawName === "seedance2.0-a" ||
        rawName === "seedance-2.5" ||
        rawName === "seedance-2.5-pack" ||
        rawName === "seedance-2.0" ||
        rawName === "seedance-2.0-pack"
    ) {
        resolutions = ["480", "720", "1080", "4k"];
        supportsAdaptiveRatio = true;
        supportsVideoEdit = true;
        videoEditResolutions = ["480", "720"];
        videoEditLocksAdaptiveRatio = true;
    } else if (
        rawName === "seedance2.5-flash-a" ||
        rawName === "seedance-2.5-flash" ||
        rawName === "seedance-2.5-flash-pack"
    ) {
        resolutions = ["480", "720"];
        supportsAdaptiveRatio = false;
        supportsVideoEdit = true;
        videoEditResolutions = ["480", "720"];
        videoEditLocksAdaptiveRatio = false;
    } else if (
        rawName === "seedance2.0-fast-a" ||
        rawName === "seedance2.0-mini-a" ||
        rawName === "seedance-2.0-fast" ||
        rawName === "seedance-2.0-fast-pack" ||
        rawName === "seedance-2.0-mini"
    ) {
        resolutions = ["480", "720"];
        supportsAdaptiveRatio = false;
        supportsVideoEdit = true;
        videoEditResolutions = ["480", "720"];
        videoEditLocksAdaptiveRatio = false;
    } else if (rawName === "muse-video-2.0" || rawName === "muse-video-2.0-edit" || rawName === "muse-video-2.0-extend" || rawName === "muse") {
        resolutions = ["720"];
        supportsAdaptiveRatio = false;
        supportsVideoEdit = true;
        videoEditResolutions = ["720"];
        videoEditLocksAdaptiveRatio = false;
        supportsAudio = false;
    } else if (rawName.startsWith("happywan")) {
        resolutions = ["480", "720", "1080"];
        supportsAdaptiveRatio = false;
        supportsVideoEdit = false;
    } else if (rawName === "kling-4.5-1080") {
        resolutions = ["1080"];
        supportsAudio = false;
    } else if (rawName === "kling-4.5-480" || rawName === "kling-4.5-preview") {
        resolutions = ["480"];
        supportsAudio = false;
    } else if (rawName.startsWith("kling-4.5")) {
        resolutions = priceKeys.length ? priceKeys : ["480", "1080"];
        supportsAudio = false;
    } else if (/(?:video[-_]?edit|\bvace\b|\baleph\b|kling[-_]?o1)/i.test(rawName)) {
        resolutions = priceKeys.length ? priceKeys : ["480", "720", "1080"];
        supportsVideoEdit = true;
        videoEditResolutions = [...resolutions];
        videoEditLocksAdaptiveRatio = true;
    } else if (priceKeys.length) {
        resolutions = priceKeys;
    }

    if (explicit?.supportsVideoEdit === undefined && !supportsVideoEdit && desc) {
        if (/(?:视频编辑|video\s*edit)/i.test(desc) && !/(?:不支持视频编辑|不含视频编辑)/i.test(desc)) {
            supportsVideoEdit = true;
            videoEditLocksAdaptiveRatio = supportsAdaptiveRatio;
        }
    }
    if (desc && /(?:1080p\s*\/\s*4k|1080p|4k).*不支持.*(?:编辑|延长)/i.test(desc) && !explicit?.videoEditResolutions) {
        const filtered = resolutions.filter((r) => r === "480" || r === "720");
        if (filtered.length) videoEditResolutions = filtered;
    }

    if (explicit) {
        if (Array.isArray(explicit.resolutions) && explicit.resolutions.length) {
            const parsed = [...new Set(explicit.resolutions.map(normalizeVideoResToken).filter(Boolean))];
            if (parsed.length) resolutions = parsed;
        }
        if (typeof explicit.supportsAdaptiveRatio === "boolean") supportsAdaptiveRatio = explicit.supportsAdaptiveRatio;
        if (typeof explicit.supportsVideoEdit === "boolean") supportsVideoEdit = explicit.supportsVideoEdit;
        if (Array.isArray(explicit.videoEditResolutions) && explicit.videoEditResolutions.length) {
            const parsed = [...new Set(explicit.videoEditResolutions.map(normalizeVideoResToken).filter(Boolean))];
            if (parsed.length) videoEditResolutions = parsed;
        }
        if (typeof explicit.videoEditLocksAdaptiveRatio === "boolean") videoEditLocksAdaptiveRatio = explicit.videoEditLocksAdaptiveRatio;
        if (typeof explicit.videoEditLocksAdaptiveResolution === "boolean") videoEditLocksAdaptiveResolution = explicit.videoEditLocksAdaptiveResolution;
        if (typeof explicit.supportsAudio === "boolean") supportsAudio = explicit.supportsAudio;
        if (Array.isArray(explicit.modes) && explicit.modes.includes("video_edit")) supportsVideoEdit = true;
    }

    if (supportsVideoEdit && !videoEditResolutions.length) {
        videoEditResolutions = videoEditLocksAdaptiveResolution ? ["adaptive"] : [...resolutions];
    }
    if (explicit?.videoEditLocksAdaptiveRatio === undefined && !supportsAdaptiveRatio) {
        videoEditLocksAdaptiveRatio = false;
    }

    const modes = Array.isArray(explicit?.modes) && explicit.modes.length
        ? explicit.modes.filter((item) => item === "frames" || item === "reference" || item === "video_edit")
        : supportsVideoEdit
          ? ["frames", "reference", "video_edit"]
          : ["frames", "reference"];

    return {
        modes: supportsVideoEdit ? modes : modes.filter((m) => m !== "video_edit"),
        supportsVideoEdit,
        resolutions,
        ...(supportsVideoEdit ? { videoEditResolutions } : {}),
        supportsAdaptiveRatio,
        videoEditLocksAdaptiveRatio,
        videoEditLocksAdaptiveResolution,
        supportsAudio,
    };
}

function scrubModelsManifest(manifest, defaultModels = {}) {
    const channels = Array.isArray(manifest?.channels) ? manifest.channels : [];
    const safeChannels = channels.map((ch) => {
        const enabled = ch.enabled !== false;
        const hasBaseUrl = Boolean(String(ch.baseUrl || "").trim());
        const hasApiKey = Boolean(String(ch.apiKey || "").trim());
        const ready = enabled && hasBaseUrl && hasApiKey;
        const models = Array.isArray(ch.models)
            ? ch.models
                  .filter((m) => m && m.selected !== false)
                  .map((m) => {
                      const key = String(m.id || m.name || "").trim();
                      const capability = m.capability || "text";
                      return {
                          id: `${ch.id}::${key}`,
                          modelName: m.name,
                          displayName: m.displayName || m.name,
                          capability,
                          protocol: m.protocol || ch.apiFormat || "openai",
                          ...(m.group ? { group: m.group } : {}),
                          ...(m.modelFamily ? { modelFamily: m.modelFamily } : {}),
                          ...(capability === "video" ? { videoCapabilities: inferModelVideoCapabilities(m) } : {}),
                          ready,
                      };
                  })
            : [];
        return {
            id: ch.id,
            name: ch.name,
            description: ch.description || "",
            enabled,
            ready,
            hasBaseUrl,
            hasApiKey,
            apiFormat: ch.apiFormat || "openai",
            models,
        };
    });

    const flatModels = safeChannels.flatMap((ch) =>
        ch.enabled
            ? ch.models.map((m) => ({
                  ...m,
                  channelId: ch.id,
                  channelName: ch.name,
              }))
            : [],
    );

    return {
        defaultModels: {
            imageModel: defaultModels.imageModel || manifest?.defaultModels?.imageModel || "",
            videoModel: defaultModels.videoModel || manifest?.defaultModels?.videoModel || "",
            textModel: defaultModels.textModel || manifest?.defaultModels?.textModel || "",
            audioModel: defaultModels.audioModel || manifest?.defaultModels?.audioModel || "",
        },
        channels: safeChannels,
        models: flatModels,
    };
}

function generationParamsSchema(fixedMode) {
    return {
        type: "object",
        properties: {
            projectId: { type: "string", description: "可选，目标画布 ID；不填则直接操作当前打开的画布（无打开画布时自动新建）。" },
            ...(fixedMode
                ? {}
                : {
                      mode: {
                          type: "string",
                          enum: ["image", "video", "audio", "text"],
                          description: "生成类型：image / video / audio / text。",
                      },
                  }),
            prompt: { type: "string", description: "生成提示词或内容要求。若指定 nodeId 且该节点已有提示词，可省略以沿用节点原提示词。" },
            title: { type: "string", description: "可选，新节点的标题。" },
            nodeId: { type: "string", description: "可选，直接触发某个已有节点生成；不填则自动新建并连接生成节点。" },
            referenceNodeIds: {
                type: "array",
                items: { type: "string" },
                description: "可选，作为参考图/参考视频/参考音频/参考文字的上游节点 ID 列表，系统会自动排版并连线。",
            },
            model: { type: "string", description: "可选，指定 list_models 返回的模型 id（例如 channelId::modelName），不填使用软件当前默认模型。" },
            size: { type: "string", description: "可选，画面尺寸或比例，例如 1:1、16:9、9:16、4:3、3:4、1280x720。" },
            aspectRatio: { type: "string", description: "可选，画面比例（如 16:9、9:16、1:1，或 adaptive 自适应；视频仅在模型 videoCapabilities.supportsAdaptiveRatio 为 true 时支持 adaptive）。" },
            quality: { type: "string", description: "可选，图片清晰度/质量参数（如 auto、high、medium、1K、2K、4K）。" },
            count: { type: "integer", minimum: 1, maximum: 15, description: "可选，单次生成张数（1-15）。" },
            seconds: { type: "string", description: "可选，视频时长秒数（如 5、6、10）。" },
            vquality: { type: "string", description: "可选，视频分辨率档位（如 480、720、1080、4k 或 adaptive，需在模型的 videoCapabilities.resolutions / videoEditResolutions 内）。" },
            videoMode: { type: "string", enum: ["frames", "reference", "video_edit"], description: "可选，视频模式：frames（首尾帧）、reference（全能参考）或 video_edit（视频编辑，仅限 list_models 返回 videoCapabilities.supportsVideoEdit 为 true 的模型，且需通过 referenceNodeIds 传入参考视频）。" },
            generateAudio: { type: "boolean", description: "可选，视频是否同步生成音频。" },
            audioVoice: { type: "string", description: "可选，音频合成音色名称。" },
            waitForCompletion: { type: "boolean", description: "可选，是否等待模型生图或异步视频轮询完成后再返回（默认 false，立即返回提交结果与节点 ID）。" },
            timeoutSeconds: { type: "integer", minimum: 5, maximum: 600, description: "当 waitForCompletion 为 true 时的最长等待秒数，默认 120 秒。" },
            x: { type: "number", description: "可选，手动指定节点横坐标；不填则自动排版。" },
            y: { type: "number", description: "可选，手动指定节点纵坐标；不填则自动排版。" },
        },
        additionalProperties: true,
    };
}

const AGENT_TOOLS = [
    {
        name: "list_models",
        title: "查看本地可用模型与渠道状态",
        description: "读取软件中已配置的所有模型渠道、启用的图片/视频/对话/音频模型列表以及当前默认选中模型（已自动脱敏，绝不含 API Key）。",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_list_projects",
        title: "列出本地画布项目",
        description: "获取本地保存的所有无限画布项目列表（包含项目 ID、标题、节点数、连线数和更新时间）。",
        inputSchema: {
            type: "object",
            properties: {
                keyword: { type: "string", description: "按标题关键词筛选" },
                page: { type: "integer", minimum: 1 },
                pageSize: { type: "integer", minimum: 1, maximum: 100 },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_create_project",
        title: "新建并打开画布项目",
        description: "创建一个新的本地画布项目并自动切换到该画布，返回新项目 ID 与空画布状态。",
        inputSchema: {
            type: "object",
            properties: {
                title: { type: "string", description: "画布标题，不填则使用默认未命名标题" },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
        name: "canvas_open_project",
        title: "打开指定画布项目",
        description: "切换到指定的本地画布项目并返回其当前画布状态。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string", minLength: 1, description: "目标画布项目 ID" },
            },
            required: ["projectId"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_get_state",
        title: "读取画布全部节点与连线",
        description: "读取当前打开的画布（或指定 projectId）的完整结构，包括所有节点 ID、类型、位置尺寸、文字/提示词内容、参考连线和视口信息。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string", description: "可选，不填则读取当前已打开的画布" },
                includeDetails: { type: "boolean", description: "是否返回更完整的长文本与详细元数据，默认 false（自动摘要防超长）" },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_get_selection",
        title: "读取鼠标当前选中的节点",
        description: "读取用户在当前画布中框选/点击选中的节点列表，以及与选中节点直接相连的上游参考节点和下游输出节点。",
        inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_import_local_media",
        title: "导入本地图片/视频/音频到画布",
        description: "把电脑本地文件（filePath）或图片 dataUrl/链接导入当前画布中成为真实节点，自动按媒体比例设定卡片大小并自动排版、连线。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                items: {
                    type: "array",
                    minItems: 1,
                    items: {
                        type: "object",
                        properties: {
                            filePath: { type: "string", description: "电脑上的本地文件绝对路径，如 D:\\素材\\主角.png" },
                            url: { type: "string", description: "可选，在线 URL 或 data:image/... 数据" },
                            kind: { type: "string", enum: ["image", "video", "audio"], description: "可选，不填则按文件类型自动识别" },
                            title: { type: "string" },
                            sourceNodeIds: { type: "array", items: { type: "string" }, description: "可选，将此素材置于这些上游节点右侧并连线" },
                            x: { type: "number" },
                            y: { type: "number" },
                        },
                        additionalProperties: false,
                    },
                },
            },
            required: ["items"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
        name: "canvas_create_text_nodes",
        title: "批量创建文本/剧本卡片",
        description: "在画布上创建一张或多张文本卡片（如剧本、分镜拆解、提示词草稿），支持自动同列排布和连接上游节点。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                items: {
                    type: "array",
                    minItems: 1,
                    items: {
                        type: "object",
                        properties: {
                            id: { type: "string" },
                            title: { type: "string" },
                            text: { type: "string" },
                            sourceNodeIds: { type: "array", items: { type: "string" } },
                            width: { type: "number" },
                            height: { type: "number" },
                            x: { type: "number" },
                            y: { type: "number" },
                        },
                        required: ["text"],
                        additionalProperties: false,
                    },
                },
                gap: { type: "number", description: "卡片间距，不填则读取用户画布设置" },
            },
            required: ["items"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    {
        name: "canvas_create_workflow",
        title: "按自动排版规则创建整套节点工作流",
        description: "一次创建多个节点并自动连接它们之间的参考关系（如：角色设定 -> 多分镜提示词 -> 图片/视频节点），内置「同级同列不重叠、下游向右推进、自动连线」排版算法，并可选直接触发生成。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                gap: { type: "number", description: "节点排版间距，默认读取用户设置" },
                nodes: {
                    type: "array",
                    minItems: 1,
                    items: {
                        type: "object",
                        properties: {
                            key: { type: "string", description: "本批次内的唯一逻辑标识（供下游节点 fromKeys 或 edges 引用）" },
                            id: { type: "string", description: "可选，指定节点 ID" },
                            nodeType: { type: "string", enum: ["text", "image", "video", "audio"], description: "节点卡片类型，默认 text" },
                            title: { type: "string" },
                            text: { type: "string", description: "文本卡片正文字段" },
                            prompt: { type: "string", description: "生成提示词内容" },
                            generationMode: { type: "string", enum: ["text", "image", "video", "audio"] },
                            model: { type: "string" },
                            aspectRatio: { type: "string", description: "可选，画面比例（如 16:9、9:16、1:1 或 adaptive）" },
                            size: { type: "string" },
                            quality: { type: "string" },
                            count: { type: "integer", minimum: 1, maximum: 15 },
                            seconds: { type: "string" },
                            vquality: { type: "string" },
                            videoMode: { type: "string", enum: ["frames", "reference", "video_edit"], description: "可选，frames（首尾帧）/ reference（全能参考）/ video_edit（视频编辑，仅支持视频编辑的模型可用）" },
                            generateAudio: { type: "boolean" },
                            fromKeys: { type: "array", items: { type: "string" }, description: "本工作流内上游节点的 key 列表" },
                            referenceNodeIds: { type: "array", items: { type: "string" }, description: "画布上已有节点 ID 作为上游参考" },
                            autoRun: { type: "boolean", description: "是否在建好后立刻执行该节点的生成" },
                            width: { type: "number" },
                            height: { type: "number" },
                        },
                        required: ["key"],
                        additionalProperties: true,
                    },
                },
                edges: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            from: { type: "string", description: "起点节点的 key 或已有 nodeId" },
                            to: { type: "string", description: "终点节点的 key 或已有 nodeId" },
                        },
                        required: ["from", "to"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["nodes"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    {
        name: "canvas_connect_nodes",
        title: "连接画布节点",
        description: "在画布现有节点之间批量建立有向参考连线。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                connections: {
                    type: "array",
                    minItems: 1,
                    items: {
                        type: "object",
                        properties: {
                            fromNodeId: { type: "string" },
                            toNodeId: { type: "string" },
                        },
                        required: ["fromNodeId", "toNodeId"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["connections"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_disconnect_nodes",
        title: "断开节点连线",
        description: "按连线 ID、起止节点对或全部清空的方式断开画布上的连线。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                connectionIds: { type: "array", items: { type: "string" } },
                pairs: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: { fromNodeId: { type: "string" }, toNodeId: { type: "string" } },
                        required: ["fromNodeId", "toNodeId"],
                    },
                },
                all: { type: "boolean" },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_update_nodes",
        title: "修改节点内容、尺寸或位置",
        description: "批量更新一个或多个画布节点的标题、正文、提示词、生成参数、位置坐标或宽高。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                items: {
                    type: "array",
                    minItems: 1,
                    items: {
                        type: "object",
                        properties: {
                            id: { type: "string" },
                            title: { type: "string" },
                            text: { type: "string" },
                            prompt: { type: "string" },
                            x: { type: "number" },
                            y: { type: "number" },
                            width: { type: "number" },
                            height: { type: "number" },
                            metadata: { type: "object", additionalProperties: true },
                        },
                        required: ["id"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["items"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_delete_nodes",
        title: "删除画布节点",
        description: "从画布删除指定节点（会自动同步清理相连的连线）。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                ids: { type: "array", minItems: 1, items: { type: "string" } },
            },
            required: ["ids"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_auto_layout",
        title: "一键自动整理排版画布",
        description: "按节点之间的上下游连线关系自动重新排布整个画布（或指定 nodeIds 子集），分列对齐、消灭重叠并保持连线清晰。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                nodeIds: { type: "array", items: { type: "string" }, description: "可选，只重排这些节点；不填则重排整张画布。" },
                horizontalGap: { type: "number", description: "列与列之间的横向间距，默认 72" },
                verticalGap: { type: "number", description: "同列上下卡片之间的纵向间距，默认读取设置" },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_generate",
        title: "在画布上调用模型生成内容",
        description: "在画布上使用用户配置好的本地模型渠道执行图片、视频、音频或对话文本生成；支持引用上游参考节点、自动排版连线，并可等待完成。",
        inputSchema: generationParamsSchema(false),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    {
        name: "canvas_generate_image",
        title: "画布生成图片",
        description: "在画布上新建并执行图片生成节点（支持 referenceNodeIds 垫图/多图参考与自动排版）。",
        inputSchema: generationParamsSchema(true),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    {
        name: "canvas_generate_video",
        title: "画布生成视频",
        description: "在画布上新建并执行视频生成节点（支持图片节点参考、异步轮询进度并写回画布）。",
        inputSchema: generationParamsSchema(true),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    {
        name: "canvas_generate_audio",
        title: "画布生成音频/配音",
        description: "在画布上新建并执行语音合成或音频生成节点。",
        inputSchema: generationParamsSchema(true),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    {
        name: "canvas_generate_text",
        title: "画布生成文本/反推提示词",
        description: "在画布上调用对话/识图模型生成文案、分镜脚本或图片反推提示词。",
        inputSchema: generationParamsSchema(true),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    {
        name: "generation_get_status",
        title: "查询画布节点生成状态",
        description: "查询当前画布中节点（尤其是异步视频或批量生图任务）是否正在运行、已成功或失败原因。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                nodeIds: { type: "array", items: { type: "string" }, description: "可选，筛选特定节点 ID" },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_get_node_media",
        title: "导出或读取画布节点成品原件",
        description: "读取画布上图片、视频或音频节点的真实原文件并保存一份到本地磁盘目录，返回本机文件路径（localFilePath）；如开启 includeBase64Image，同时直接回传图片给 Agent 预览。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                nodeId: { type: "string", description: "目标图片、视频或音频节点 ID" },
                outputDir: { type: "string", description: "可选，保存文件到的本机目录；不填默认保存到软件数据目录的 agent-exports 文件夹。" },
                includeBase64Image: { type: "boolean", description: "图片节点是否同时以 MCP 图片内容块回传（默认 true，超大图片仅保存文件）。" },
            },
            required: ["nodeId"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
        name: "canvas_apply_ops",
        title: "底层批量原子操作画布",
        description: "兼容底层批量画布指令列表（add_node / update_node / delete_node / connect_nodes / delete_connections / select_nodes / set_viewport / run_generation）。",
        inputSchema: {
            type: "object",
            properties: {
                projectId: { type: "string" },
                ops: { type: "array", items: { type: "object", additionalProperties: true } },
            },
            required: ["ops"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
];

module.exports = {
    AGENT_INSTRUCTIONS,
    AGENT_SERVER_INFO,
    AGENT_TOOLS,
    GENERATION_TOOL_NAMES,
    MUTATING_TOOL_NAMES,
    isToolRequiringConfirmation,
    scrubModelsManifest,
};
