import { useMemo, useRef, useState } from "react";
import { Alert, App, Button, Collapse, Input, InputNumber, Modal, Select, Space, Switch, Tabs, Tag, Tooltip } from "antd";
import { saveAs } from "file-saver";
import {
    CheckCircle2,
    Copy,
    Download,
    FolderOpen,
    Pencil,
    Plus,
    Trash2,
    Upload,
    Wifi,
    XCircle,
} from "lucide-react";
import { nanoid } from "nanoid";

import {
    exportDesensitizedManifest,
    mergeImportedManifest,
    type ApiCallFormat,
    type ChannelModel,
    type CustomModelTemplate,
    type ModelCapability,
    type ModelChannel,
} from "@/lib/channel-config-manifest";
import { QiguangRelayPanel } from "@/components/settings/qiguang-relay-panel";
import { QIGUANG_CHANNEL_ID } from "@/lib/qiguang-relay-preset";
import {
    createModelChannel,
    guessCapability,
    modelOptionLabel,
    selectableModelsByCapability,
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

const CAPABILITY_LABEL: Record<ModelCapability, { text: string; color: string }> = {
    image: { text: "图片", color: "blue" },
    video: { text: "视频", color: "purple" },
    text: { text: "对话/识图", color: "cyan" },
    audio: { text: "音频", color: "orange" },
};

const TEMPLATE_VARIABLES = [
    { key: "{{prompt}}", desc: "提示词" },
    { key: "{{model}}", desc: "模型名" },
    { key: "{{size}}", desc: "尺寸(如1024x1024)" },
    { key: "{{ratio}}", desc: "比例(如16:9)" },
    { key: "{{count}}", desc: "张数" },
    { key: "{{seconds}}", desc: "视频秒数" },
    { key: "{{firstImage}}", desc: "首张参考图" },
    { key: "{{images}}", desc: "参考图数组" },
    { key: "{{taskId}}", desc: "任务号(轮询用)" },
];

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
    const [testResults, setTestResults] = useState<Record<string, DesktopChannelTestResult>>({});
    const [activeSection, setActiveSection] = useState<"qiguang" | "custom">("qiguang");

    // Channel header editor modal state
    const [headerModalChannelId, setHeaderModalChannelId] = useState<string | null>(null);
    const [headerDraft, setHeaderDraft] = useState<Array<{ key: string; value: string }>>([]);

    // Model add/edit modal state
    const [modelEditor, setModelEditor] = useState<{
        channelId: string;
        editingIndex: number | null;
        name: string;
        displayName: string;
        capability: ModelCapability;
        useCustomTemplate: boolean;
        templateJson: string;
    } | null>(null);

    const imageOptions = useMemo(() => selectableModelsByCapability(config, "image"), [config]);
    const videoOptions = useMemo(() => selectableModelsByCapability(config, "video"), [config]);
    const textOptions = useMemo(() => selectableModelsByCapability(config, "text"), [config]);
    const audioOptions = useMemo(() => selectableModelsByCapability(config, "audio"), [config]);

    const updateChannel = (channelId: string, patch: Partial<ModelChannel>) => {
        const next = config.channels.map((ch) => (ch.id === channelId ? { ...ch, ...patch } : ch));
        updateConfig("channels", next);
    };

    const addNewChannel = () => {
        const fresh = createModelChannel({
            id: `channel-${nanoid(6)}`,
            name: `新中转站渠道 ${config.channels.length + 1}`,
            baseUrl: "https://api.openai.com",
            apiKey: "",
            apiFormat: "openai",
            timeoutMs: 120000,
            models: [
                { name: "gpt-image-1", displayName: "GPT-Image-1", capability: "image", protocol: "openai" },
                { name: "gpt-4o-mini", displayName: "GPT-4o-Mini", capability: "text", protocol: "openai" },
            ],
        });
        updateConfig("channels", [...config.channels, fresh]);
        message.success("已新增渠道，请在下方填写地址和 API Key");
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
                updateConfig(
                    "channels",
                    config.channels.filter((ch) => ch.id !== channel.id),
                );
                message.success("渠道已删除");
            },
        });
    };

    const applyImportedText = (rawText: string) => {
        try {
            const { manifest, stats } = mergeImportedManifest(
                {
                    channels: config.channels,
                    updateSettings,
                    defaultModels: {
                        imageModel: config.imageModel,
                        videoModel: config.videoModel,
                        textModel: config.textModel,
                        audioModel: config.audioModel,
                    },
                },
                rawText,
            );
            applyChannelsManifest(manifest, true);
            message.success(
                `导入成功！新增 ${stats.addedChannels} 个渠道、更新 ${stats.updatedChannels} 个渠道、新增/更新 ${stats.addedModels + stats.updatedModels} 个模型；已安全保留你原有的 ${stats.preservedApiKeys} 个 API Key 和 ${stats.preservedPrivateChannels} 个私人渠道。`,
                6,
            );
        } catch (error) {
            message.error(error instanceof Error ? error.message : "配置单导入失败，请检查文件格式");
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
            }));
        if (!additions.length) {
            message.info("识别到的模型已经都在列表里了");
            return;
        }
        updateChannel(channel.id, { models: [...channel.models, ...additions] });
        message.success(`已从接口导入 ${additions.length} 个新模型`);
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
        setModelEditor({
            channelId: channel.id,
            editingIndex: null,
            name: "",
            displayName: "",
            capability: "image",
            useCustomTemplate: channel.apiFormat === "custom",
            templateJson: JSON.stringify(SYNC_IMAGE_TEMPLATE_PRESET, null, 2),
        });
    };

    const openEditModel = (channel: ModelChannel, index: number) => {
        const target = channel.models[index];
        if (!target) return;
        setModelEditor({
            channelId: channel.id,
            editingIndex: index,
            name: target.name,
            displayName: target.displayName || "",
            capability: target.capability,
            useCustomTemplate: Boolean(target.template) || target.protocol === "custom",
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

        const nextModel: ChannelModel = {
            name,
            ...(modelEditor.displayName.trim() ? { displayName: modelEditor.displayName.trim() } : {}),
            capability: modelEditor.capability,
            protocol: modelEditor.useCustomTemplate ? "custom" : channel.apiFormat === "gemini" ? "gemini" : "openai",
            ...(parsedTemplate ? { template: parsedTemplate } : {}),
        };

        const nextModels = [...channel.models];
        if (modelEditor.editingIndex !== null && modelEditor.editingIndex >= 0) {
            nextModels[modelEditor.editingIndex] = nextModel;
        } else {
            nextModels.push(nextModel);
        }
        updateChannel(channel.id, { models: nextModels });
        setModelEditor(null);
        message.success("模型配置已保存");
    };

    const removeModel = (channelId: string, index: number) => {
        const channel = config.channels.find((ch) => ch.id === channelId);
        if (!channel) return;
        updateChannel(
            channelId,
            { models: channel.models.filter((_, idx) => idx !== index) },
        );
    };

    const customChannels = useMemo(
        () => config.channels.filter((ch) => ch.id !== QIGUANG_CHANNEL_ID),
        [config.channels],
    );

    const customChannelsSection = (
        <div className="space-y-4">
            <Alert
                type="info"
                showIcon
                message="软件与模型配置单已完全分离"
                description="这里可以管理你自己的其他第三方中转站与 JSON 配置单；导入时会自动保留你原有的 API Key 和私人渠道，导出时自动清空所有密钥。"
            />

            <div className="flex flex-wrap items-center gap-2">
                <Button type="primary" icon={<Upload className="size-4" />} onClick={() => void handleImportConfig()}>
                    导入配置单 (JSON)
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

            <div className="grid grid-cols-1 gap-3 rounded-xl border border-current/15 p-3 sm:grid-cols-2">
                <div>
                    <div className="mb-1 text-xs opacity-70">默认生图模型</div>
                    <Select
                        className="w-full"
                        value={config.imageModel || undefined}
                        placeholder="请选择图片模型"
                        onChange={(val) => updateConfig("imageModel", val)}
                        options={imageOptions.map((val) => ({ value: val, label: modelOptionLabel(config, val) }))}
                    />
                </div>
                <div>
                    <div className="mb-1 text-xs opacity-70">默认视频模型</div>
                    <Select
                        className="w-full"
                        value={config.videoModel || undefined}
                        placeholder="请选择视频模型"
                        onChange={(val) => updateConfig("videoModel", val)}
                        options={videoOptions.map((val) => ({ value: val, label: modelOptionLabel(config, val) }))}
                    />
                </div>
                <div>
                    <div className="mb-1 text-xs opacity-70">默认对话/反推提示词模型</div>
                    <Select
                        className="w-full"
                        value={config.textModel || undefined}
                        placeholder="请选择文本模型"
                        onChange={(val) => updateConfig("textModel", val)}
                        options={textOptions.map((val) => ({ value: val, label: modelOptionLabel(config, val) }))}
                    />
                </div>
                <div>
                    <div className="mb-1 text-xs opacity-70">默认音频合成模型</div>
                    <Select
                        className="w-full"
                        value={config.audioModel || undefined}
                        placeholder="可选：请选择音频模型"
                        allowClear
                        onChange={(val) => updateConfig("audioModel", val || "")}
                        options={audioOptions.map((val) => ({ value: val, label: modelOptionLabel(config, val) }))}
                    />
                </div>
            </div>

            <div className="space-y-3">
                {customChannels.map((channel) => {
                    const testState = testResults[channel.id];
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
                                    <Tag>{channel.apiFormat === "gemini" ? "Gemini" : channel.apiFormat === "custom" ? "自定义" : "OpenAI兼容"}</Tag>
                                    {channel.apiKey?.trim() ? <Tag color="green">已填密钥</Tag> : <Tag color="orange">待填 API Key</Tag>}
                                </div>
                                <Space size="small">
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
                                    <div className="mb-1 text-xs opacity-70">渠道名称</div>
                                    <Input
                                        value={channel.name}
                                        onChange={(e) => updateChannel(channel.id, { name: e.target.value })}
                                        placeholder="如：我的主力中转站"
                                    />
                                </div>
                                <div>
                                    <div className="mb-1 text-xs opacity-70">接口协议类型</div>
                                    <Select
                                        className="w-full"
                                        value={channel.apiFormat}
                                        onChange={(value: ApiCallFormat) => updateChannel(channel.id, { apiFormat: value })}
                                        options={[
                                            { value: "openai", label: "OpenAI 兼容（绝大多数中转站）" },
                                            { value: "gemini", label: "Google Gemini 官方格式" },
                                            { value: "custom", label: "自定义中转站模板（支持异步轮询）" },
                                        ]}
                                    />
                                </div>
                                <div>
                                    <div className="mb-1 text-xs opacity-70">接口地址（Base URL）</div>
                                    <Input
                                        value={channel.baseUrl}
                                        onChange={(e) => updateChannel(channel.id, { baseUrl: e.target.value })}
                                        placeholder="https://你的中转站域名"
                                    />
                                </div>
                                <div>
                                    <div className="mb-1 text-xs opacity-70">API Key（仅保存在你自己的电脑上）</div>
                                    <Input.Password
                                        value={channel.apiKey}
                                        onChange={(e) => updateChannel(channel.id, { apiKey: e.target.value })}
                                        placeholder="sk-..."
                                        autoComplete="off"
                                    />
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-3 text-xs">
                                <span className="opacity-70">单次请求超时（秒）：</span>
                                <InputNumber
                                    size="small"
                                    min={5}
                                    max={900}
                                    value={Math.round((channel.timeoutMs || 120000) / 1000)}
                                    onChange={(sec) => updateChannel(channel.id, { timeoutMs: Math.max(5, Number(sec) || 120) * 1000 })}
                                />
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
                                            一键导入识别到的 {testState.models.length} 个模型
                                        </Button>
                                    )}
                                </div>
                            )}

                            <Collapse
                                ghost
                                size="small"
                                items={[
                                    {
                                        key: "models",
                                        label: (
                                            <span className="text-xs font-medium">
                                                模型列表（{channel.models.length} 个）
                                            </span>
                                        ),
                                        extra: (
                                            <Button
                                                size="small"
                                                type="link"
                                                icon={<Plus className="size-3.5" />}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    openAddModel(channel);
                                                }}
                                            >
                                                添加模型
                                            </Button>
                                        ),
                                        children: (
                                            <div className="space-y-2">
                                                {channel.models.length === 0 ? (
                                                    <div className="text-xs opacity-60">暂无模型，点击右上角「添加模型」或先点击「测试连通性」自动拉取。</div>
                                                ) : (
                                                    channel.models.map((m, idx) => (
                                                        <div
                                                            key={`${channel.id}:${m.name}:${idx}`}
                                                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-current/10 px-3 py-2 text-xs"
                                                        >
                                                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                                                                <Tag color={CAPABILITY_LABEL[m.capability]?.color || "default"}>
                                                                    {CAPABILITY_LABEL[m.capability]?.text || m.capability}
                                                                </Tag>
                                                                <span className="font-medium">{m.displayName || m.name}</span>
                                                                {m.displayName && m.displayName !== m.name && (
                                                                    <span className="opacity-60">({m.name})</span>
                                                                )}
                                                                {m.template && (
                                                                    <Tag color="geekblue">
                                                                        {m.template.mode === "async" ? "自定义异步轮询" : "自定义请求体"}
                                                                    </Tag>
                                                                )}
                                                            </div>
                                                            <Space size="small">
                                                                <Button
                                                                    size="small"
                                                                    type="text"
                                                                    icon={<Pencil className="size-3.5" />}
                                                                    onClick={() => openEditModel(channel, idx)}
                                                                >
                                                                    编辑
                                                                </Button>
                                                                <Button
                                                                    size="small"
                                                                    type="text"
                                                                    danger
                                                                    icon={<Trash2 className="size-3.5" />}
                                                                    onClick={() => removeModel(channel.id, idx)}
                                                                />
                                                            </Space>
                                                        </div>
                                                    ))
                                                )}
                                            </div>
                                        ),
                                    },
                                ]}
                            />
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
                    void file.text().then(applyImportedText).finally(() => {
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
        </div>
    );
}
