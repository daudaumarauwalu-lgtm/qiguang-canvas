import { useMemo, useRef, useState } from "react";
import { App, Button, Empty, Input, InputNumber, Modal, Select, Space, Switch, Tabs, Tag, Tooltip } from "antd";
import copy from "copy-to-clipboard";
import { saveAs } from "file-saver";
import {
    CheckCircle2,
    ClipboardPaste,
    Copy,
    Download,
    Eye,
    FolderOpen,
    Pencil,
    Plus,
    RefreshCw,
    Search,
    Sparkles,
    Trash2,
    Upload,
    Wifi,
    XCircle,
} from "lucide-react";
import { nanoid } from "nanoid";

import { AI_CHANNEL_ADAPTER_PROMPT_TEMPLATE } from "@/lib/ai-channel-adapter-prompt";

import {
    exportDesensitizedManifest,
    mergeImportedManifest,
    type ApiCallFormat,
    type ChannelModel,
    type ChannelModelProtocol,
    type CustomModelTemplate,
    type ModelCapability,
    type ModelChannel,
} from "@/lib/channel-config-manifest";
import { ModelBrandIcon } from "@/components/model-brand-icon";
import { ModelSelectionOrderBox } from "@/components/settings/model-selection-order-box";
import { QiguangRelayPanel } from "@/components/settings/qiguang-relay-panel";
import { QIGUANG_CHANNEL_ID } from "@/lib/qiguang-relay-preset";
import {
    channelModelKey,
    compactChannelSelectionOrders,
    createModelChannel,
    encodeChannelModel,
    getModelSelectionOrderMap,
    guessCapability,
    isModelSelectedForCanvas,
    setChannelModelsSelection,
    toggleChannelModelSelection,
    useConfigStore,
} from "@/stores/use-config-store";
import type { DesktopChannelTestResult } from "@/types/desktop";

const SYNC_IMAGE_TEMPLATE_PRESET: CustomModelTemplate = {
    mode: "sync",
    submit: {
        method: "POST",
        url: "/v1/images/generations",
        body: {
            model: "{{model}}",
            prompt: "{{prompt}}",
            size: "{{size}}",
            n: "{{count}}",
        },
        omitEmptyFields: [],
    },
    extract: {
        resultUrlsPath: ["data[].url", "images[].url", "url"],
        base64Path: ["data[].b64_json"],
        errorPath: ["error.message", "message", "msg"],
    },
};

const ASYNC_VIDEO_TEMPLATE_PRESET: CustomModelTemplate = {
    mode: "async",
    submit: {
        method: "POST",
        url: "/v1/videos/generations",
        body: {
            model: "{{model}}",
            prompt: "{{prompt}}",
            duration: "{{seconds}}",
            aspect_ratio: "{{ratio}}",
            generate_audio: "{{generateAudio}}",
            image_url: "{{firstImage}}",
        },
        omitEmptyFields: ["image_url"],
    },
    extract: {
        taskIdPath: ["data.task_id", "task_id", "id"],
        errorPath: ["error.message", "message", "msg"],
    },
    poll: {
        method: "GET",
        url: "/v1/tasks/{{taskId}}",
        intervalMs: 3000,
        timeoutMs: 600000,
        statusPath: ["data.task_status", "data.status", "status"],
        successValues: ["succeeded", "succeed", "completed", "success", "done"],
        failedValues: ["failed", "fail", "error", "cancelled"],
        resultUrlPath: ["data.task_result.videos[0].url", "data.video_url", "video_url", "output.url"],
        errorPath: ["data.task_status_msg", "fail_reason", "error.message", "message"],
    },
};

type CapabilityFilter = "all" | ModelCapability;

const CAPABILITY_TABS: Array<{ key: CapabilityFilter; label: string }> = [
    { key: "all", label: "全部" },
    { key: "image", label: "图片" },
    { key: "video", label: "视频" },
    { key: "audio", label: "音频" },
    { key: "text", label: "对话/识图" },
];

const CAPABILITY_LABEL: Record<ModelCapability, { text: string; color: string }> = {
    image: { text: "图片", color: "blue" },
    video: { text: "视频", color: "purple" },
    text: { text: "对话/识图", color: "cyan" },
    audio: { text: "音频", color: "orange" },
};

function defaultChannelNameFromUrl(baseUrl: string): string {
    try {
        const host = new URL(baseUrl.trim()).hostname.replace(/^www\./i, "");
        return host || "第三方中转站";
    } catch {
        return "第三方中转站";
    }
}

const TEMPLATE_VARIABLES = [
    { key: "{{prompt}}", desc: "提示词" },
    { key: "{{model}}", desc: "模型名" },
    { key: "{{size}}", desc: "尺寸(如1024x1024)" },
    { key: "{{ratio}}", desc: "比例(如16:9)" },
    { key: "{{count}}", desc: "张数" },
    { key: "{{seconds}}", desc: "视频秒数" },
    { key: "{{resolution}}", desc: "清晰度(如720p)" },
    { key: "{{videoMode}}", desc: "视频模式(frames/reference/video_edit)" },
    { key: "{{generateAudio}}", desc: "生成音频(true/false)" },
    { key: "{{sound}}", desc: "可灵声音(on/off)" },
    { key: "{{firstImage}}", desc: "首张参考图" },
    { key: "{{images}}", desc: "参考图数组" },
    { key: "{{taskId}}", desc: "任务号(轮询用)" },
];

async function copyTextToClipboard(text: string): Promise<boolean> {
    try {
        if (window.desktopApi?.writeClipboardText) {
            const res = await window.desktopApi.writeClipboardText(text);
            if (res?.ok) return true;
        }
    } catch {
        // Fall back to navigator/copy-to-clipboard
    }
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // Fall back to copy-to-clipboard
    }
    return copy(text);
}

async function testChannelInBrowserOrDesktop(channel: ModelChannel): Promise<DesktopChannelTestResult> {
    if (window.desktopApi?.isDesktop) {
        return window.desktopApi.testChannelConnection(channel);
    }
    const base = channel.baseUrl.trim().replace(/\/+$/, "");
    if (!base) {
        return { ok: false, status: 0, latencyMs: 0, message: "请先填写接口地址（Base URL）", models: [] };
    }
    const startedAt = Date.now();
    try {
        const res = await fetch(`${base.toLowerCase().endsWith("/v1") ? base : `${base}/v1`}/models`, {
            headers: channel.apiKey ? { Authorization: `Bearer ${channel.apiKey}` } : undefined,
        });
        const latencyMs = Date.now() - startedAt;
        if (!res.ok) {
            return { ok: false, status: res.status, latencyMs, message: `连接返回 HTTP ${res.status}`, models: [] };
        }
        const data = (await res.json()) as { data?: Array<{ id?: string }> };
        const models = Array.isArray(data?.data) ? data.data.map((item) => item?.id || "").filter(Boolean) : [];
        return { ok: true, status: res.status, latencyMs, message: `连接成功（${latencyMs}ms）`, models };
    } catch (error) {
        return {
            ok: false,
            status: 0,
            latencyMs: Date.now() - startedAt,
            message: error instanceof Error ? error.message : "无法连接到中转站",
            models: [],
        };
    }
}

export function ModelChannelSettingsPanel() {
    const { message, modal } = App.useApp();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const config = useConfigStore((state) => state.config);
    const updateSettings = useConfigStore((state) => state.updateSettings);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const applyChannelsManifest = useConfigStore((state) => state.applyChannelsManifest);

    const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
    const [loadingModelsChannelId, setLoadingModelsChannelId] = useState<string | null>(null);
    const [testResults, setTestResults] = useState<Record<string, DesktopChannelTestResult>>({});
    const [activeSection, setActiveSection] = useState<"qiguang" | "custom">("qiguang");
    const [quickForm, setQuickForm] = useState<{
        name: string;
        baseUrl: string;
        apiKey: string;
        apiFormat: ApiCallFormat;
        submitting: boolean;
    }>({
        name: "",
        baseUrl: "",
        apiKey: "",
        apiFormat: "openai",
        submitting: false,
    });
    const [channelFilters, setChannelFilters] = useState<
        Record<string, { capability: CapabilityFilter; search: string; onlySelected: boolean }>
    >({});

    // Channel header editor modal state
    const [headerModalChannelId, setHeaderModalChannelId] = useState<string | null>(null);
    const [headerDraft, setHeaderDraft] = useState<Array<{ key: string; value: string }>>([]);
    const [promptPreviewOpen, setPromptPreviewOpen] = useState(false);
    const [pasteModalOpen, setPasteModalOpen] = useState(false);
    const [pasteImportText, setPasteImportText] = useState("");

    // Model add/edit modal state
    const [modelEditor, setModelEditor] = useState<{
        channelId: string;
        editingIndex: number | null;
        name: string;
        displayName: string;
        capability: ModelCapability;
        protocol: ChannelModelProtocol;
        useCustomTemplate: boolean;
        templateJson: string;
    } | null>(null);

    const selectionOrderMap = useMemo(() => getModelSelectionOrderMap(config.channels), [config.channels]);

    const getChannelFilter = (channelId: string) =>
        channelFilters[channelId] || { capability: "all" as CapabilityFilter, search: "", onlySelected: false };

    const patchChannelFilter = (
        channelId: string,
        patch: Partial<{ capability: CapabilityFilter; search: string; onlySelected: boolean }>,
    ) => {
        setChannelFilters((prev) => ({
            ...prev,
            [channelId]: { ...(prev[channelId] || { capability: "all", search: "", onlySelected: false }), ...patch },
        }));
    };

    const updateChannel = (channelId: string, patch: Partial<ModelChannel>) => {
        const next = config.channels.map((ch) => (ch.id === channelId ? { ...ch, ...patch } : ch));
        updateConfig("channels", next);
    };

    const addNewChannel = () => {
        const fresh = createModelChannel({
            id: `channel-${nanoid(6)}`,
            name: `第三方中转站 ${config.channels.filter((ch) => ch.id !== QIGUANG_CHANNEL_ID).length + 1}`,
            baseUrl: "",
            apiKey: "",
            apiFormat: "openai",
            timeoutMs: 120000,
            models: [],
        });
        updateConfig("channels", [...config.channels, fresh]);
        message.success("已新增渠道，请在下方填写请求地址和 API Key 后点击「读取全部模型」");
    };

    const handleQuickCreateAndFetch = async () => {
        const baseUrl = quickForm.baseUrl.trim();
        if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
            message.warning("请先填写 http:// 或 https:// 开头的请求地址（Base URL）");
            return;
        }
        const channelId = `channel-${nanoid(6)}`;
        const fresh = createModelChannel({
            id: channelId,
            name: quickForm.name.trim() || defaultChannelNameFromUrl(baseUrl),
            baseUrl,
            apiKey: quickForm.apiKey.trim(),
            apiFormat: quickForm.apiFormat,
            timeoutMs: 120000,
            models: [],
        });
        const currentChannels = useConfigStore.getState().config.channels;
        updateConfig("channels", [...currentChannels, fresh]);
        setQuickForm({ name: "", baseUrl: "", apiKey: "", apiFormat: "openai", submitting: true });
        setLoadingModelsChannelId(channelId);
        try {
            const res = await testChannelInBrowserOrDesktop(fresh);
            setTestResults((prev) => ({ ...prev, [channelId]: res }));
            if (res.ok && res.models.length > 0) {
                const additions: ChannelModel[] = res.models.map((name) => ({
                    name,
                    capability: guessCapability(name),
                    protocol: fresh.apiFormat === "gemini" ? "gemini" : "openai",
                    selected: false,
                }));
                const latestChannels = useConfigStore.getState().config.channels;
                updateConfig(
                    "channels",
                    latestChannels.map((ch) => (ch.id === channelId ? { ...ch, models: additions } : ch)),
                );
                message.success(`渠道已添加，并读取到 ${additions.length} 个模型，请勾选需要使用的模型`);
            } else if (res.ok) {
                message.success("渠道已添加并连通（暂未返回模型列表，可手动添加模型）");
            } else {
                message.warning(`渠道已保存，但读取模型未成功：${res.message}`);
            }
        } finally {
            setLoadingModelsChannelId(null);
            setQuickForm((prev) => ({ ...prev, submitting: false }));
        }
    };

    const removeChannel = (channel: ModelChannel) => {
        if (config.channels.length <= 1) {
            message.warning("至少需要保留 1 个渠道");
            return;
        }
        modal.confirm({
            title: `删除渠道「${channel.name}」？`,
            content: "删除后该渠道下的模型配置与密钥将从本地移除。",
            okText: "确认删除",
            okButtonProps: { danger: true },
            cancelText: "取消",
            onOk: () => {
                const liveChannels = useConfigStore.getState().config.channels;
                updateConfig(
                    "channels",
                    liveChannels.filter((ch) => ch.id !== channel.id),
                );
                message.success("渠道已删除");
            },
        });
    };

    const applyImportedText = (rawText: string, _options?: { fromAiPaste?: boolean }): boolean => {
        try {
            const liveConfig = useConfigStore.getState().config;
            const liveUpdateSettings = useConfigStore.getState().updateSettings;
            const { manifest, stats } = mergeImportedManifest(
                {
                    channels: liveConfig.channels,
                    updateSettings: liveUpdateSettings,
                    defaultModels: {
                        imageModel: liveConfig.imageModel,
                        videoModel: liveConfig.videoModel,
                        textModel: liveConfig.textModel,
                        audioModel: liveConfig.audioModel,
                    },
                },
                rawText,
                // Always enforce script stripping and built-in Qiguang channel protection
                // for both .json file imports and AI-pasted manifests.
                {
                    stripScripts: true,
                    protectChannelIds: [QIGUANG_CHANNEL_ID],
                },
            );
            applyChannelsManifest(manifest, true);
            const guardNotes: string[] = [];
            if ((stats.renamedProtectedChannels || 0) > 0) {
                guardNotes.push("已自动隔离为独立第三方渠道，未改动内置栖光中转站");
            }
            if ((stats.strippedScripts || 0) > 0) {
                guardNotes.push("已自动忽略不安全的脚本字段");
            }
            const extraText = guardNotes.length ? `（${guardNotes.join("；")}）` : "";
            message.success(
                `导入成功！新增 ${stats.addedChannels} 个渠道、更新 ${stats.updatedChannels} 个渠道、新增/更新 ${stats.addedModels + stats.updatedModels} 个模型；已安全保留你原有的 ${stats.preservedApiKeys} 个 API Key 和 ${stats.preservedPrivateChannels} 个私人渠道。${extraText}`,
                6,
            );
            return true;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "配置单导入失败，请检查文件格式");
            return false;
        }
    };

    const handleCopyAdapterPrompt = async () => {
        const copied = await copyTextToClipboard(AI_CHANNEL_ADAPTER_PROMPT_TEMPLATE);
        if (copied) {
            message.success("已复制 AI 配置口令！在末尾填入中转站文档链接（或粘贴文档内容）发给你的 AI 即可", 5);
        } else {
            message.warning("自动复制失败，请点击「预览口令」手动全选复制");
        }
    };

    const handleConfirmPasteImport = () => {
        const trimmed = pasteImportText.trim();
        if (!trimmed) {
            message.warning("请先粘贴 AI 生成的配置单文本或 JSON 内容");
            return;
        }
        const ok = applyImportedText(trimmed, { fromAiPaste: true });
        if (ok) {
            setPasteModalOpen(false);
            setPasteImportText("");
        }
    };

    const handleImportConfig = async () => {
        if (window.desktopApi?.isDesktop) {
            const picked = await window.desktopApi.importConfigDialog();
            if (picked.canceled) return;
            applyImportedText(picked.content);
            return;
        }
        fileInputRef.current?.click();
    };

    const handleExportConfig = async () => {
        const sanitized = exportDesensitizedManifest(config.channels, {
            name: "栖光画境分享配置单（已自动清空密钥）",
            updateSettings,
            defaultModels: {
                imageModel: config.imageModel,
                videoModel: config.videoModel,
                textModel: config.textModel,
                audioModel: config.audioModel,
            },
        });
        const content = JSON.stringify(sanitized, null, 2) + "\n";
        if (window.desktopApi?.isDesktop) {
            const saved = await window.desktopApi.exportConfigDialog(content, "栖光画境-渠道配置单（不含密钥）.json");
            if (!saved.canceled) {
                message.success("配置单已导出！软件已自动清空全部 API Key，可放心分享到群里。");
            }
            return;
        }
        saveAs(new Blob([content], { type: "application/json;charset=utf-8" }), "栖光画境-渠道配置单（不含密钥）.json");
        message.success("配置单已导出！已自动清空全部 API Key。");
    };

    const handleLoadChannelModels = async (channel: ModelChannel) => {
        setLoadingModelsChannelId(channel.id);
        try {
            const res = await testChannelInBrowserOrDesktop(channel);
            setTestResults((prev) => ({ ...prev, [channel.id]: res }));
            if (!res.ok) {
                message.warning(res.message);
                return;
            }
            if (!res.models.length) {
                message.info("接口已连通，但未返回模型列表，可点击「添加模型」手动录入");
                return;
            }
            const existingNames = new Set(channel.models.map((m) => m.name));
            const additions: ChannelModel[] = res.models
                .filter((name) => !existingNames.has(name))
                .map((name) => ({
                    name,
                    capability: guessCapability(name),
                    protocol: channel.apiFormat === "gemini" ? "gemini" : "openai",
                    selected: false,
                }));
            if (!additions.length) {
                message.success(`已刷新（共 ${channel.models.length} 个模型，均已在列表中）`);
                return;
            }
            const latestChannels = useConfigStore.getState().config.channels;
            updateConfig(
                "channels",
                latestChannels.map((ch) =>
                    ch.id === channel.id ? { ...ch, models: [...ch.models, ...additions] } : ch,
                ),
            );
            message.success(`已读取并补充 ${additions.length} 个模型，请勾选需要同步到画布的模型`);
        } finally {
            setLoadingModelsChannelId(null);
        }
    };

    const handleTestChannel = async (channel: ModelChannel) => {
        setTestingChannelId(channel.id);
        try {
            const res = await testChannelInBrowserOrDesktop(channel);
            setTestResults((prev) => ({ ...prev, [channel.id]: res }));
            if (res.ok) message.success(res.message);
            else message.warning(res.message);
        } finally {
            setTestingChannelId(null);
        }
    };

    const importDiscoveredModels = (channel: ModelChannel, discovered: string[]) => {
        const existingNames = new Set(channel.models.map((m) => m.name));
        const additions: ChannelModel[] = discovered
            .filter((name) => !existingNames.has(name))
            .map((name) => ({
                name,
                capability: guessCapability(name),
                protocol: channel.apiFormat === "gemini" ? "gemini" : "openai",
                selected: false,
            }));
        if (!additions.length) {
            message.info("识别到的模型已经都在列表里了");
            return;
        }
        updateChannel(channel.id, { models: [...channel.models, ...additions] });
        message.success(`已从接口导入 ${additions.length} 个新模型`);
    };

    const toggleCustomModelSelection = (channelId: string, modelKey: string) => {
        const currentChannels = useConfigStore.getState().config.channels;
        updateConfig("channels", toggleChannelModelSelection(currentChannels, channelId, modelKey));
    };

    const toggleAllFilteredModels = (channelId: string, matchingKeys: Set<string>, selectAll: boolean) => {
        if (!matchingKeys.size) return;
        const currentChannels = useConfigStore.getState().config.channels;
        updateConfig(
            "channels",
            setChannelModelsSelection(
                currentChannels,
                channelId,
                (item) => matchingKeys.has(channelModelKey(item)),
                selectAll,
            ),
        );
        message.success(selectAll ? `已全选当前筛选的 ${matchingKeys.size} 个模型` : `已取消勾选当前筛选的 ${matchingKeys.size} 个模型`);
    };

    const openHeaderEditor = (channel: ModelChannel) => {
        const entries = Object.entries(channel.headers || {}).map(([key, value]) => ({ key, value }));
        setHeaderDraft(entries.length ? entries : [{ key: "", value: "" }]);
        setHeaderModalChannelId(channel.id);
    };

    const saveHeaderEditor = () => {
        if (!headerModalChannelId) return;
        const headers: Record<string, string> = {};
        for (const row of headerDraft) {
            const k = row.key.trim();
            if (k) headers[k] = row.value;
        }
        updateChannel(headerModalChannelId, { headers });
        setHeaderModalChannelId(null);
        message.success("自定义请求头已保存");
    };

    const openAddModel = (channel: ModelChannel) => {
        const defaultProtocol: ChannelModelProtocol =
            channel.apiFormat === "gemini"
                ? "gemini"
                : channel.apiFormat === "midjourney"
                    ? "midjourney"
                    : channel.apiFormat === "custom"
                        ? "custom"
                        : "openai";
        setModelEditor({
            channelId: channel.id,
            editingIndex: null,
            name: "",
            displayName: "",
            capability: "image",
            protocol: defaultProtocol,
            useCustomTemplate: channel.apiFormat === "custom",
            templateJson: JSON.stringify(SYNC_IMAGE_TEMPLATE_PRESET, null, 2),
        });
    };

    const openEditModel = (channel: ModelChannel, index: number) => {
        const target = channel.models[index];
        if (!target) return;
        const resolvedProtocol: ChannelModelProtocol =
            target.protocol
            || (target.template
                ? "custom"
                : channel.apiFormat === "gemini"
                    ? "gemini"
                    : channel.apiFormat === "midjourney"
                        ? "midjourney"
                        : channel.apiFormat === "custom"
                            ? "custom"
                            : "openai");
        setModelEditor({
            channelId: channel.id,
            editingIndex: index,
            name: target.name,
            displayName: target.displayName || "",
            capability: target.capability,
            protocol: resolvedProtocol,
            useCustomTemplate: Boolean(target.template) || resolvedProtocol === "custom",
            templateJson: JSON.stringify(
                target.template || (target.capability === "video" ? ASYNC_VIDEO_TEMPLATE_PRESET : SYNC_IMAGE_TEMPLATE_PRESET),
                null,
                2,
            ),
        });
    };

    const saveModelEditor = () => {
        if (!modelEditor) return;
        const name = modelEditor.name.trim();
        if (!name) {
            message.error("请填写模型调用名称（如 gpt-image-1 或 kling-v1-6）");
            return;
        }
        const channel = config.channels.find((ch) => ch.id === modelEditor.channelId);
        if (!channel) return;

        let parsedTemplate: CustomModelTemplate | undefined;
        if (modelEditor.useCustomTemplate) {
            try {
                parsedTemplate = JSON.parse(modelEditor.templateJson) as CustomModelTemplate;
                if (!parsedTemplate || typeof parsedTemplate !== "object" || !parsedTemplate.submit?.url) {
                    message.error("自定义模板必须包含 submit.url 请求路径");
                    return;
                }
            } catch {
                message.error("自定义模板 JSON 格式有误，请检查括号或逗号");
                return;
            }
        }

        const prevModel =
            modelEditor.editingIndex !== null && modelEditor.editingIndex >= 0
                ? channel.models[modelEditor.editingIndex]
                : undefined;

        const nextModel: ChannelModel = {
            ...(prevModel?.id ? { id: prevModel.id } : {}),
            name,
            ...(modelEditor.displayName.trim() ? { displayName: modelEditor.displayName.trim() } : {}),
            capability: modelEditor.capability,
            protocol: modelEditor.useCustomTemplate ? "custom" : modelEditor.protocol,
            ...(prevModel?.group ? { group: prevModel.group } : {}),
            ...(prevModel?.groupTag ? { groupTag: prevModel.groupTag } : {}),
            ...(prevModel?.modelFamily ? { modelFamily: prevModel.modelFamily } : {}),
            ...(prevModel?.ownerBy ? { ownerBy: prevModel.ownerBy } : {}),
            ...(prevModel?.vendorIcon ? { vendorIcon: prevModel.vendorIcon } : {}),
            ...(prevModel?.description ? { description: prevModel.description } : {}),
            selected: prevModel ? isModelSelectedForCanvas(prevModel) : true,
            ...(prevModel?.selectionOrder !== undefined && (!prevModel || isModelSelectedForCanvas(prevModel))
                ? { selectionOrder: prevModel.selectionOrder }
                : {}),
            ...(prevModel?.pricing ? { pricing: prevModel.pricing } : {}),
            ...(parsedTemplate ? { template: parsedTemplate } : {}),
            ...(prevModel?.script ? { script: prevModel.script } : {}),
        };

        const nextModels = [...channel.models];
        if (modelEditor.editingIndex !== null && modelEditor.editingIndex >= 0) {
            nextModels[modelEditor.editingIndex] = nextModel;
        } else {
            let maxOrder = 0;
            for (const ch of config.channels) {
                for (const m of ch.models) {
                    if (isModelSelectedForCanvas(m) && typeof m.selectionOrder === "number" && m.selectionOrder > maxOrder) {
                        maxOrder = m.selectionOrder;
                    }
                }
            }
            nextModels.push({ ...nextModel, selected: true, selectionOrder: maxOrder + 1 });
        }
        const nextChannels = compactChannelSelectionOrders(
            config.channels.map((ch) => (ch.id === channel.id ? { ...ch, models: nextModels } : ch)),
        );
        updateConfig("channels", nextChannels);
        setModelEditor(null);
        message.success("模型配置已保存");
    };

    const removeModel = (channelId: string, index: number) => {
        const currentChannels = useConfigStore.getState().config.channels;
        const nextChannels = compactChannelSelectionOrders(
            currentChannels.map((ch) =>
                ch.id === channelId ? { ...ch, models: ch.models.filter((_, idx) => idx !== index) } : ch,
            ),
        );
        updateConfig("channels", nextChannels);
    };

    const customChannels = useMemo(
        () => config.channels.filter((ch) => ch.id !== QIGUANG_CHANNEL_ID),
        [config.channels],
    );

    const customChannelsSection = (
        <div className="space-y-4">
            <div className="rounded-xl border border-blue-500/25 bg-blue-500/5 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <Sparkles className="size-4 shrink-0 text-blue-500" />
                        <span className="text-sm font-semibold">不会配第三方中转站？一键复制提示词让 AI 帮你生成配置单</span>
                    </div>
                    <Space size="small" className="shrink-0">
                        <Button
                            size="small"
                            type="primary"
                            icon={<Copy className="size-3.5" />}
                            onClick={() => void handleCopyAdapterPrompt()}
                        >
                            一键复制给 AI 的提示词
                        </Button>
                        <Button
                            size="small"
                            icon={<Eye className="size-3.5" />}
                            onClick={() => setPromptPreviewOpen(true)}
                        >
                            预览提示词
                        </Button>
                    </Space>
                </div>
                <ol className="list-decimal pl-5 space-y-1 text-xs opacity-80 leading-relaxed">
                    <li>点击右上角 <strong>「一键复制给 AI 的提示词」</strong>（不用自己写提示词）。</li>
                    <li>
                        把复制的提示词和你的中转站文档链接一起发给你的 AI / Agent（
                        <strong>重要：如果文档需要登录才能看，请先在浏览器里登录该文档网址</strong>
                        ，或直接复制文档正文发给 AI）。
                    </li>
                    <li>
                        AI 会结合两边格式自动做好转换并生成 <code className="rounded bg-current/10 px-1">.json</code> 配置单文件；点下方{" "}
                        <strong>「导入配置单 (JSON)」</strong> 或 <strong>「粘贴文本导入」</strong> 即可直接使用（绝不影响内置栖光中转站）。
                    </li>
                </ol>
            </div>

            <div className="flex flex-wrap items-center gap-2">
                <Button type="primary" icon={<Upload className="size-4" />} onClick={() => void handleImportConfig()}>
                    导入配置单 (JSON)
                </Button>
                <Button icon={<ClipboardPaste className="size-4" />} onClick={() => setPasteModalOpen(true)}>
                    粘贴文本导入
                </Button>
                <Button icon={<Download className="size-4" />} onClick={() => void handleExportConfig()}>
                    导出配置单（自动清空密钥）
                </Button>
                <Button icon={<Plus className="size-4" />} onClick={addNewChannel}>
                    新增渠道
                </Button>
                {window.desktopApi?.isDesktop && (
                    <Button icon={<FolderOpen className="size-4" />} onClick={() => void window.desktopApi?.openConfigDir()}>
                        打开配置文件位置
                    </Button>
                )}
            </div>

            <div className="space-y-3">
                {customChannels.length === 0 ? (
                    <div className="rounded-xl border border-current/15 p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <div className="text-sm font-semibold">连接第三方中转站（端口与密钥）</div>
                                <div className="text-xs opacity-70">
                                    和内置中转站一样：填好端口网址和密钥后点「读取全部模型」，下方就会列出所有模型供你按顺序勾选
                                </div>
                            </div>
                        </div>
                        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                            <div className="flex-1">
                                <div className="mb-1 text-xs opacity-70">端口 / 接口地址（Base URL）</div>
                                <Input
                                    value={quickForm.baseUrl}
                                    onChange={(e) => setQuickForm((prev) => ({ ...prev, baseUrl: e.target.value }))}
                                    placeholder="填入中转站端口/地址，如 https://你的中转站域名"
                                />
                            </div>
                            <div className="flex-1">
                                <div className="mb-1 text-xs opacity-70">API 密钥（仅保存在本地）</div>
                                <Input.Password
                                    value={quickForm.apiKey}
                                    onChange={(e) => setQuickForm((prev) => ({ ...prev, apiKey: e.target.value }))}
                                    placeholder="填入该中转站的 API 密钥（sk-...）"
                                    autoComplete="off"
                                />
                            </div>
                            <Button
                                type="primary"
                                icon={<RefreshCw className="size-3.5" />}
                                loading={quickForm.submitting}
                                onClick={() => void handleQuickCreateAndFetch()}
                            >
                                读取全部模型
                            </Button>
                        </div>
                        <div className="grid grid-cols-1 gap-3 border-t border-current/10 pt-2.5 sm:grid-cols-2">
                            <div>
                                <div className="mb-1 text-xs opacity-70">渠道名称（选填，默认按域名命名）</div>
                                <Input
                                    size="small"
                                    value={quickForm.name}
                                    onChange={(e) => setQuickForm((prev) => ({ ...prev, name: e.target.value }))}
                                    placeholder="如：我的主力中转站"
                                />
                            </div>
                            <div>
                                <div className="mb-1 text-xs opacity-70">接口协议类型</div>
                                <Select
                                    size="small"
                                    className="w-full"
                                    value={quickForm.apiFormat}
                                    onChange={(value: ApiCallFormat) => setQuickForm((prev) => ({ ...prev, apiFormat: value }))}
                                    options={[
                                        { value: "openai", label: "OpenAI 兼容（绝大多数中转站）" },
                                        { value: "gemini", label: "Google Gemini 官方格式" },
                                        { value: "midjourney", label: "Midjourney 异步协议 (/mj/submit/imagine)" },
                                        { value: "custom", label: "自定义中转站模板（支持异步轮询）" },
                                    ]}
                                />
                            </div>
                        </div>
                    </div>
                ) : null}

                {customChannels.map((channel) => {
                    const testState = testResults[channel.id];
                    const filter = getChannelFilter(channel.id);
                    const capabilityCounts: Record<CapabilityFilter, number> = {
                        all: channel.models.length,
                        image: 0,
                        video: 0,
                        audio: 0,
                        text: 0,
                    };
                    let selectedCount = 0;
                    for (const m of channel.models) {
                        capabilityCounts[m.capability] += 1;
                        if (isModelSelectedForCanvas(m)) selectedCount += 1;
                    }
                    const kw = filter.search.trim().toLowerCase();
                    const filteredModels = channel.models.filter((m) => {
                        if (filter.capability !== "all" && m.capability !== filter.capability) return false;
                        if (filter.onlySelected && !isModelSelectedForCanvas(m)) return false;
                        if (kw) {
                            const hay = [m.displayName, m.name, m.description].filter(Boolean).join(" ").toLowerCase();
                            if (!hay.includes(kw)) return false;
                        }
                        return true;
                    });
                    const filteredKeySet = new Set(filteredModels.map((m) => channelModelKey(m)));
                    return (
                        <div key={channel.id} className="rounded-xl border border-current/15 p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                    <Switch
                                        size="small"
                                        checked={channel.enabled !== false}
                                        onChange={(checked) => updateChannel(channel.id, { enabled: checked })}
                                    />
                                    <span className="text-sm font-semibold">{channel.name}</span>
                                    {channel.builtIn && <Tag color="gold">内置渠道</Tag>}
                                    <Tag>{channel.apiFormat === "gemini" ? "Gemini" : channel.apiFormat === "midjourney" ? "Midjourney" : channel.apiFormat === "custom" ? "自定义" : "OpenAI兼容"}</Tag>
                                    {channel.apiKey?.trim() ? <Tag color="green">已填密钥</Tag> : <Tag color="orange">待填 API Key</Tag>}
                                    <Tag color="default">已选 {selectedCount} / {channel.models.length}</Tag>
                                </div>
                                <Space size="small" wrap>
                                    <Button
                                        size="small"
                                        type="primary"
                                        icon={<RefreshCw className="size-3.5" />}
                                        loading={loadingModelsChannelId === channel.id}
                                        onClick={() => void handleLoadChannelModels(channel)}
                                    >
                                        读取全部模型
                                    </Button>
                                    <Button
                                        size="small"
                                        icon={<Wifi className="size-3.5" />}
                                        loading={testingChannelId === channel.id}
                                        onClick={() => void handleTestChannel(channel)}
                                    >
                                        测试连通性
                                    </Button>
                                    <Button size="small" onClick={() => openHeaderEditor(channel)}>
                                        请求头 ({Object.keys(channel.headers || {}).length})
                                    </Button>
                                    {!channel.builtIn && (
                                        <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={() => removeChannel(channel)} />
                                    )}
                                </Space>
                            </div>

                            {channel.description && <p className="text-xs opacity-70">{channel.description}</p>}

                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                    <div className="mb-1 text-xs opacity-70">端口 / 接口地址（Base URL）</div>
                                    <Input
                                        value={channel.baseUrl}
                                        onChange={(e) => updateChannel(channel.id, { baseUrl: e.target.value })}
                                        placeholder="https://你的中转站域名"
                                    />
                                </div>
                                <div>
                                    <div className="mb-1 text-xs opacity-70">API 密钥（仅保存在本地）</div>
                                    <Input.Password
                                        value={channel.apiKey}
                                        onChange={(e) => updateChannel(channel.id, { apiKey: e.target.value })}
                                        placeholder="sk-..."
                                        autoComplete="off"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <div>
                                    <div className="mb-1 text-xs opacity-70">渠道名称</div>
                                    <Input
                                        size="small"
                                        value={channel.name}
                                        onChange={(e) => updateChannel(channel.id, { name: e.target.value })}
                                        placeholder="如：我的主力中转站"
                                    />
                                </div>
                                <div>
                                    <div className="mb-1 text-xs opacity-70">接口协议类型</div>
                                    <Select
                                        size="small"
                                        className="w-full"
                                        value={channel.apiFormat}
                                        onChange={(value: ApiCallFormat) => updateChannel(channel.id, { apiFormat: value })}
                                        options={[
                                            { value: "openai", label: "OpenAI 兼容（绝大多数中转站）" },
                                            { value: "gemini", label: "Google Gemini 官方格式" },
                                            { value: "midjourney", label: "Midjourney 异步协议 (/mj/submit/imagine)" },
                                            { value: "custom", label: "自定义中转站模板（支持异步轮询）" },
                                        ]}
                                    />
                                </div>
                                <div>
                                    <div className="mb-1 text-xs opacity-70">单次请求超时（秒）</div>
                                    <InputNumber
                                        size="small"
                                        className="!w-full"
                                        min={5}
                                        max={900}
                                        value={Math.round((channel.timeoutMs || 120000) / 1000)}
                                        onChange={(sec) => updateChannel(channel.id, { timeoutMs: Math.max(5, Number(sec) || 120) * 1000 })}
                                    />
                                </div>
                            </div>

                            {testState && (
                                <div
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                                    style={{
                                        borderColor: testState.ok ? "rgba(34,197,94,0.4)" : "rgba(245,158,11,0.45)",
                                        background: testState.ok ? "rgba(34,197,94,0.08)" : "rgba(245,158,11,0.08)",
                                    }}
                                >
                                    <span className="flex items-center gap-1.5">
                                        {testState.ok ? <CheckCircle2 className="size-4 text-green-500" /> : <XCircle className="size-4 text-amber-500" />}
                                        {testState.message}
                                    </span>
                                    {testState.ok && testState.models.length > 0 && (
                                        <Button size="small" type="link" onClick={() => importDiscoveredModels(channel, testState.models)}>
                                            补充识别到的 {testState.models.length} 个模型
                                        </Button>
                                    )}
                                </div>
                            )}

                            <div className="rounded-xl border border-current/15 p-3 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {CAPABILITY_TABS.map((tab) => {
                                            const active = filter.capability === tab.key;
                                            return (
                                                <button
                                                    key={tab.key}
                                                    type="button"
                                                    onClick={() => patchChannelFilter(channel.id, { capability: tab.key })}
                                                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors cursor-pointer border ${
                                                        active
                                                            ? "bg-blue-500/15 border-blue-500/50 text-blue-600 dark:text-blue-400"
                                                            : "border-current/15 opacity-75 hover:opacity-100"
                                                    }`}
                                                >
                                                    {tab.label} ({capabilityCounts[tab.key]})
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <Input
                                            value={filter.search}
                                            onChange={(e) => patchChannelFilter(channel.id, { search: e.target.value })}
                                            placeholder="搜索模型名称..."
                                            prefix={<Search className="size-3.5 opacity-50" />}
                                            allowClear
                                            size="small"
                                            className="!w-40"
                                        />
                                        <Button
                                            size="small"
                                            type={filter.onlySelected ? "primary" : "default"}
                                            onClick={() => patchChannelFilter(channel.id, { onlySelected: !filter.onlySelected })}
                                        >
                                            只看已选 ({selectedCount})
                                        </Button>
                                        <Button
                                            size="small"
                                            disabled={filteredModels.length === 0}
                                            onClick={() => toggleAllFilteredModels(channel.id, filteredKeySet, true)}
                                        >
                                            全选当前
                                        </Button>
                                        <Button
                                            size="small"
                                            disabled={filteredModels.length === 0}
                                            onClick={() => toggleAllFilteredModels(channel.id, filteredKeySet, false)}
                                        >
                                            取消当前
                                        </Button>
                                        <Button
                                            size="small"
                                            icon={<Plus className="size-3.5" />}
                                            onClick={() => openAddModel(channel)}
                                        >
                                            添加模型
                                        </Button>
                                    </div>
                                </div>

                                {channel.models.length === 0 ? (
                                    <div className="py-6 text-center text-xs opacity-65">
                                        暂无模型，填好上方请求地址和 API Key 后点击「读取全部模型」，或点击「添加模型」手动配置。
                                    </div>
                                ) : filteredModels.length === 0 ? (
                                    <div className="py-6">
                                        <Empty description="当前筛选条件下没有匹配的模型" />
                                    </div>
                                ) : (
                                    <div className="space-y-2">
                                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                            {filteredModels.map((m) => {
                                                const originalIndex = channel.models.indexOf(m);
                                                const key = channelModelKey(m);
                                                const checked = isModelSelectedForCanvas(m);
                                                const order = checked ? selectionOrderMap.get(encodeChannelModel(channel.id, key)) : undefined;
                                                const capInfo = CAPABILITY_LABEL[m.capability] || { text: m.capability, color: "default" };
                                                return (
                                                    <div
                                                        key={`${channel.id}:${key}:${originalIndex}`}
                                                        onClick={() => toggleCustomModelSelection(channel.id, key)}
                                                        className={`flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer transition-colors ${
                                                            checked
                                                                ? "border-blue-500/60 bg-blue-500/10"
                                                                : "border-current/15 hover:border-current/30"
                                                        }`}
                                                    >
                                                        <ModelSelectionOrderBox checked={checked} order={order} />
                                                        <div className="min-w-0 flex-1">
                                                            <div className="flex flex-wrap items-center gap-1.5">
                                                                <ModelBrandIcon modelName={m.name} ownerBy={m.ownerBy} vendorIcon={m.vendorIcon} />
                                                                <span className="text-xs font-semibold break-all">{m.displayName || m.name}</span>
                                                                <Tag color={capInfo.color} className="!m-0 !text-[10px]">
                                                                    {capInfo.text}
                                                                </Tag>
                                                                {m.template && (
                                                                    <Tag color="geekblue" className="!m-0 !text-[10px]">
                                                                        {m.template.mode === "async" ? "自定义异步轮询" : "自定义请求体"}
                                                                    </Tag>
                                                                )}
                                                            </div>
                                                            {m.displayName && m.displayName !== m.name && (
                                                                <div className="mt-0.5 text-[11px] opacity-60 break-all">{m.name}</div>
                                                            )}
                                                            {m.description && (
                                                                <div className="mt-1 text-[11px] opacity-70 line-clamp-2">{m.description}</div>
                                                            )}
                                                        </div>
                                                        <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                                                            <Tooltip title="编辑模型 / 自定义请求体">
                                                                <Button
                                                                    size="small"
                                                                    type="text"
                                                                    icon={<Pencil className="size-3.5" />}
                                                                    onClick={() => openEditModel(channel, originalIndex)}
                                                                />
                                                            </Tooltip>
                                                            <Tooltip title="删除模型">
                                                                <Button
                                                                    size="small"
                                                                    type="text"
                                                                    danger
                                                                    icon={<Trash2 className="size-3.5" />}
                                                                    onClick={() => removeModel(channel.id, originalIndex)}
                                                                />
                                                            </Tooltip>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                        <div className="text-[11px] opacity-65">
                                            勾选后的模型会按数字顺序出现在画布节点下拉列表中；若同时启用了内置栖光模型，第三方模型默认排在内置模型下方。
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            <input
                ref={fileInputRef}
                type="file"
                accept=".json,.jsonc,application/json"
                className="hidden"
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    void file.text().then((text) => applyImportedText(text)).finally(() => {
                        if (fileInputRef.current) fileInputRef.current.value = "";
                    });
                }}
            />
        </div>
    );

    return (
        <div className="space-y-3">
            <Tabs
                activeKey={activeSection}
                onChange={(key) => setActiveSection(key as "qiguang" | "custom")}
                items={[
                    {
                        key: "qiguang",
                        label: "栖光中转站（内置）",
                        children: <QiguangRelayPanel />,
                    },
                    {
                        key: "custom",
                        label: `其他中转站与配置单 (${customChannels.length})`,
                        children: customChannelsSection,
                    },
                ]}
            />

            <Modal
                title="自定义请求头（可选）"
                open={Boolean(headerModalChannelId)}
                onCancel={() => setHeaderModalChannelId(null)}
                onOk={saveHeaderEditor}
                okText="保存"
                cancelText="取消"
                centered
            >
                <p className="mb-3 text-xs opacity-70">
                    如果某个中转站要求额外传递特定请求头（例如特殊版本标识或令牌头），可在此添加。导出配置单时会自动对密钥类请求头做脱敏清空。
                </p>
                <div className="space-y-2">
                    {headerDraft.map((row, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                            <Input
                                placeholder="Header 名称"
                                value={row.key}
                                onChange={(e) => {
                                    const next = [...headerDraft];
                                    next[idx] = { ...next[idx], key: e.target.value };
                                    setHeaderDraft(next);
                                }}
                            />
                            <Input
                                placeholder="值"
                                value={row.value}
                                onChange={(e) => {
                                    const next = [...headerDraft];
                                    next[idx] = { ...next[idx], value: e.target.value };
                                    setHeaderDraft(next);
                                }}
                            />
                            <Button
                                danger
                                icon={<Trash2 className="size-3.5" />}
                                onClick={() => setHeaderDraft(headerDraft.filter((_, i) => i !== idx))}
                            />
                        </div>
                    ))}
                    <Button size="small" icon={<Plus className="size-3.5" />} onClick={() => setHeaderDraft([...headerDraft, { key: "", value: "" }])}>
                        新增一行
                    </Button>
                </div>
            </Modal>

            <Modal
                title={modelEditor?.editingIndex !== null ? "编辑模型配置" : "添加模型"}
                open={Boolean(modelEditor)}
                onCancel={() => setModelEditor(null)}
                onOk={saveModelEditor}
                okText="保存模型"
                cancelText="取消"
                width={720}
                centered
            >
                {modelEditor && (
                    <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div>
                                <div className="mb-1 text-xs opacity-70">模型调用 ID（发给接口的 model 名）</div>
                                <Input
                                    value={modelEditor.name}
                                    onChange={(e) => setModelEditor({ ...modelEditor, name: e.target.value })}
                                    placeholder="如 kling-v1-6"
                                />
                            </div>
                            <div>
                                <div className="mb-1 text-xs opacity-70">界面显示名称（可选）</div>
                                <Input
                                    value={modelEditor.displayName}
                                    onChange={(e) => setModelEditor({ ...modelEditor, displayName: e.target.value })}
                                    placeholder="如 可灵 1.6 视频生成"
                                />
                            </div>
                            <div>
                                <div className="mb-1 text-xs opacity-70">模型用途</div>
                                <Select
                                    className="w-full"
                                    value={modelEditor.capability}
                                    onChange={(capability: ModelCapability) => setModelEditor({ ...modelEditor, capability })}
                                    options={[
                                        { value: "image", label: "图片生成/编辑" },
                                        { value: "video", label: "视频生成" },
                                        { value: "text", label: "文本对话/提示词反推" },
                                        { value: "audio", label: "语音合成" },
                                    ]}
                                />
                            </div>
                        </div>

                        {modelEditor.capability === "image" && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-current/15 px-3 py-2">
                                <div className="flex min-w-0 flex-1 items-center gap-2">
                                    <span className="shrink-0 text-xs opacity-70">调用协议</span>
                                    <Select
                                        size="small"
                                        className="min-w-[220px]"
                                        disabled={modelEditor.useCustomTemplate}
                                        value={modelEditor.useCustomTemplate ? "custom" : modelEditor.protocol}
                                        onChange={(protocol: ChannelModelProtocol) => setModelEditor({ ...modelEditor, protocol })}
                                        options={[
                                            { value: "openai", label: "跟随渠道（OpenAI / 通用生图）" },
                                            { value: "midjourney", label: "Midjourney 异步协议 (/mj/submit/imagine)" },
                                            { value: "gemini", label: "Google Gemini 格式" },
                                        ]}
                                    />
                                </div>
                                <Button
                                    size="small"
                                    onClick={() =>
                                        setModelEditor({
                                            ...modelEditor,
                                            name: modelEditor.name.trim() || "mj_imagine",
                                            displayName: modelEditor.displayName.trim() || "Midjourney 绘画 (直出4张单图)",
                                            capability: "image",
                                            protocol: "midjourney",
                                            useCustomTemplate: false,
                                        })
                                    }
                                >
                                    一键填入 Midjourney 预设
                                </Button>
                            </div>
                        )}

                        <div className="flex items-center justify-between rounded-lg border border-current/15 px-3 py-2">
                            <div>
                                <div className="text-sm font-medium">启用自定义请求体模板（适配非标准中转站）</div>
                                <div className="text-xs opacity-70">开启后可自由配置请求路径、请求体 JSON 和异步提交+轮询查进度规则</div>
                            </div>
                            <Switch
                                checked={modelEditor.useCustomTemplate}
                                onChange={(checked) => setModelEditor({ ...modelEditor, useCustomTemplate: checked })}
                            />
                        </div>

                        {modelEditor.useCustomTemplate && (
                            <div className="space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-xs font-medium">一键填入常用模板：</span>
                                    <Space size="small">
                                        <Button
                                            size="small"
                                            onClick={() =>
                                                setModelEditor({
                                                    ...modelEditor,
                                                    templateJson: JSON.stringify(SYNC_IMAGE_TEMPLATE_PRESET, null, 2),
                                                })
                                            }
                                        >
                                            同步生图模板示例
                                        </Button>
                                        <Button
                                            size="small"
                                            onClick={() =>
                                                setModelEditor({
                                                    ...modelEditor,
                                                    templateJson: JSON.stringify(ASYNC_VIDEO_TEMPLATE_PRESET, null, 2),
                                                })
                                            }
                                        >
                                            异步提交+轮询视频模板示例
                                        </Button>
                                    </Space>
                                </div>

                                <div className="flex flex-wrap gap-1.5">
                                    {TEMPLATE_VARIABLES.map((v) => (
                                        <Tooltip key={v.key} title={`点击复制变量：${v.desc}`}>
                                            <Tag
                                                className="cursor-pointer select-none"
                                                onClick={() => {
                                                    void navigator.clipboard?.writeText(v.key);
                                                    message.success(`已复制 ${v.key}`);
                                                }}
                                            >
                                                <Copy className="mr-1 inline size-3" />
                                                {v.key} ({v.desc})
                                            </Tag>
                                        </Tooltip>
                                    ))}
                                </div>

                                <Input.TextArea
                                    rows={12}
                                    value={modelEditor.templateJson}
                                    onChange={(e) => setModelEditor({ ...modelEditor, templateJson: e.target.value })}
                                    className="font-mono text-xs"
                                />
                            </div>
                        )}
                    </div>
                )}
            </Modal>

            <Modal
                title="粘贴配置单文本导入（支持直接粘贴 AI 回复）"
                open={pasteModalOpen}
                onCancel={() => setPasteModalOpen(false)}
                onOk={handleConfirmPasteImport}
                okText="识别并导入"
                cancelText="取消"
                width={720}
                centered
            >
                <div className="space-y-3">
                    <p className="text-xs opacity-75 leading-relaxed">
                        可以直接把你的 AI / Agent 回复的整段内容（包含文字说明和 <code className="rounded bg-current/10 px-1">```json</code> 代码块）完整粘贴到下面。软件会自动提取配置单、跳过脚本字段、保护「栖光中转站」不被修改，并完整保留你原有的 API Key。
                    </p>
                    <Input.TextArea
                        rows={12}
                        value={pasteImportText}
                        onChange={(e) => setPasteImportText(e.target.value)}
                        placeholder="把 AI 回复的配置单内容或 JSON 粘贴到这里..."
                        className="font-mono text-xs"
                    />
                </div>
            </Modal>

            <Modal
                title="AI 自动适配中转站口令模板"
                open={promptPreviewOpen}
                onCancel={() => setPromptPreviewOpen(false)}
                width={760}
                centered
                footer={[
                    <Button key="close" onClick={() => setPromptPreviewOpen(false)}>
                        关闭
                    </Button>,
                    <Button
                        key="copy"
                        type="primary"
                        icon={<Copy className="size-3.5" />}
                        onClick={() => void handleCopyAdapterPrompt()}
                    >
                        一键复制全部口令
                    </Button>,
                ]}
            >
                <div className="space-y-2.5">
                    <p className="text-xs opacity-75">
                        复制下方完整口令后，在最末尾填上第三方中转站的接口文档链接（或直接把文档内容粘贴在后面），发给你的 AI / Agent 即可生成可直接粘贴导入的配置单。
                    </p>
                    <Input.TextArea
                        rows={16}
                        readOnly
                        value={AI_CHANNEL_ADAPTER_PROMPT_TEMPLATE}
                        className="font-mono text-xs"
                    />
                </div>
            </Modal>
        </div>
    );
}
