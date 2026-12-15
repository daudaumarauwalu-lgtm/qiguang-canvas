import { useMemo, useState } from "react";
import { Alert, App, Button, Checkbox, Empty, Input, Segmented, Select, Space, Tag } from "antd";
import { Check, ExternalLink, RefreshCw, Search, Sparkles } from "lucide-react";

import type { ChannelModel, ModelCapability, ModelChannel } from "@/lib/channel-config-manifest";
import {
    createBuiltinQiguangChannel,
    QIGUANG_CHANNEL_ID,
    QIGUANG_GROUP_META,
    QIGUANG_RELAY_MODELS_URL,
} from "@/lib/qiguang-relay-preset";
import {
    channelModelKey,
    isModelSelectedForCanvas,
    modelOptionLabel,
    selectableModelsByCapability,
    useConfigStore,
} from "@/stores/use-config-store";

type CapabilityFilter = "all" | ModelCapability;
type ViewMode = "by-model" | "by-group";

const CAPABILITY_TABS: Array<{ key: CapabilityFilter; label: string; color?: string }> = [
    { key: "all", label: "全部" },
    { key: "image", label: "图片", color: "blue" },
    { key: "video", label: "视频", color: "purple" },
    { key: "audio", label: "音频", color: "orange" },
    { key: "text", label: "对话/识图", color: "cyan" },
];

const CAPABILITY_BADGE: Record<ModelCapability, { text: string; color: string }> = {
    image: { text: "图片", color: "blue" },
    video: { text: "视频", color: "purple" },
    audio: { text: "音频", color: "orange" },
    text: { text: "对话/识图", color: "cyan" },
};

function openExternalPage(url: string) {
    if (window.desktopApi?.isDesktop) {
        void window.desktopApi.openExternalUrl(url);
        return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
}

export function QiguangRelayPanel() {
    const { message } = App.useApp();
    const config = useConfigStore((state) => state.config);
    const updateConfig = useConfigStore((state) => state.updateConfig);

    const [capability, setCapability] = useState<CapabilityFilter>("all");
    const [groupFilter, setGroupFilter] = useState<string>("all");
    const [viewMode, setViewMode] = useState<ViewMode>("by-model");
    const [onlySelected, setOnlySelected] = useState(false);
    const [search, setSearch] = useState("");
    const [showSelectedTags, setShowSelectedTags] = useState(false);
    const [syncing, setSyncing] = useState(false);

    const channel = useMemo<ModelChannel>(() => {
        const found = config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID);
        return found || createBuiltinQiguangChannel("");
    }, [config.channels]);

    const commitChannelPatch = (patch: Partial<ModelChannel>) => {
        const exists = config.channels.some((ch) => ch.id === QIGUANG_CHANNEL_ID);
        const nextChannels = exists
            ? config.channels.map((ch) => (ch.id === QIGUANG_CHANNEL_ID ? { ...ch, ...patch } : ch))
            : [{ ...channel, ...patch }, ...config.channels];
        updateConfig("channels", nextChannels);
    };

    const toggleModelSelection = (modelKey: string, nextSelected?: boolean) => {
        const nextModels = channel.models.map((item) => {
            if (channelModelKey(item) !== modelKey) return item;
            const current = isModelSelectedForCanvas(item);
            return { ...item, selected: nextSelected !== undefined ? nextSelected : !current };
        });
        commitChannelPatch({ models: nextModels });
    };

    const toggleGroupSelection = (groupName: string, selectAll: boolean) => {
        const nextModels = channel.models.map((item) => {
            if ((item.group || "默认分组") !== groupName) return item;
            if (capability !== "all" && item.capability !== capability) return item;
            return { ...item, selected: selectAll };
        });
        commitChannelPatch({ models: nextModels });
        message.success(selectAll ? `已全选「${groupName}」当前分类模型` : `已取消勾选「${groupName}」当前分类模型`);
    };

    const handlePreviewRefresh = async () => {
        setSyncing(true);
        await new Promise((r) => setTimeout(r, 350));
        setSyncing(false);
        if (!channel.apiKey.trim()) {
            message.info("当前为演示目录模式：你可以先直接勾选任意模型体验效果，后续接通后端后再填密钥实时拉取。");
            return;
        }
        message.success("已刷新内置示范模型目录（后续接通中转站后端接口后，将按你的密钥实时同步最新分组与价格）。");
    };

    const allGroups = useMemo(() => {
        const seen = new Set<string>();
        const list: string[] = [];
        for (const m of channel.models) {
            const g = m.group || "默认分组";
            if (!seen.has(g)) {
                seen.add(g);
                list.push(g);
            }
        }
        return list;
    }, [channel.models]);

    const capabilityCounts = useMemo(() => {
        const counts: Record<CapabilityFilter, number> = { all: channel.models.length, image: 0, video: 0, audio: 0, text: 0 };
        for (const m of channel.models) {
            counts[m.capability] += 1;
        }
        return counts;
    }, [channel.models]);

    const selectedModels = useMemo(
        () => channel.models.filter((m) => isModelSelectedForCanvas(m)),
        [channel.models],
    );

    const selectedByCap = useMemo(() => {
        const counts: Record<ModelCapability, number> = { image: 0, video: 0, audio: 0, text: 0 };
        for (const m of selectedModels) counts[m.capability] += 1;
        return counts;
    }, [selectedModels]);

    const filteredModels = useMemo(() => {
        const kw = search.trim().toLowerCase();
        return channel.models.filter((m) => {
            if (capability !== "all" && m.capability !== capability) return false;
            const g = m.group || "默认分组";
            if (groupFilter !== "all" && g !== groupFilter) return false;
            if (onlySelected && !isModelSelectedForCanvas(m)) return false;
            if (kw) {
                const hay = [m.displayName, m.modelFamily, m.name, m.group, m.groupTag, m.description]
                    .filter(Boolean)
                    .join(" ")
                    .toLowerCase();
                if (!hay.includes(kw)) return false;
            }
            return true;
        });
    }, [capability, channel.models, groupFilter, onlySelected, search]);

    const aggregatedFamilies = useMemo(() => {
        const map = new Map<
            string,
            {
                family: string;
                capability: ModelCapability;
                description: string;
                variants: ChannelModel[];
            }
        >();
        for (const m of filteredModels) {
            const family = m.modelFamily || m.displayName || m.name;
            const mapKey = `${m.capability}::${family}`;
            const existing = map.get(mapKey);
            if (!existing) {
                map.set(mapKey, {
                    family,
                    capability: m.capability,
                    description: m.description || "",
                    variants: [m],
                });
            } else {
                existing.variants.push(m);
                if (!existing.description && m.description) existing.description = m.description;
            }
        }
        return Array.from(map.values());
    }, [filteredModels]);

    const groupedSections = useMemo(() => {
        const map = new Map<string, ChannelModel[]>();
        for (const m of filteredModels) {
            const g = m.group || "默认分组";
            const arr = map.get(g) || [];
            arr.push(m);
            map.set(g, arr);
        }
        return Array.from(map.entries());
    }, [filteredModels]);

    const imageOptions = useMemo(() => selectableModelsByCapability(config, "image"), [config]);
    const videoOptions = useMemo(() => selectableModelsByCapability(config, "video"), [config]);
    const textOptions = useMemo(() => selectableModelsByCapability(config, "text"), [config]);
    const audioOptions = useMemo(() => selectableModelsByCapability(config, "audio"), [config]);

    return (
        <div className="space-y-4">
            {/* 顶部栖光中转站密钥区 */}
            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <Sparkles className="size-4 text-blue-500" />
                        <span className="text-sm font-semibold">栖光中转站（内置官方渠道）</span>
                        <Tag color="blue">qiguanghuajing.org</Tag>
                        <Tag color="gold">页面原型预览 · 后端待接入</Tag>
                    </div>
                    <Button
                        size="small"
                        icon={<ExternalLink className="size-3.5" />}
                        onClick={() => openExternalPage(QIGUANG_RELAY_MODELS_URL)}
                    >
                        去中转站查看价格/获取密钥
                    </Button>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <div className="flex-1">
                        <Input.Password
                            value={channel.apiKey}
                            onChange={(e) => commitChannelPatch({ apiKey: e.target.value })}
                            placeholder="填入你在 qiguanghuajing.org 创建的 API 密钥（sk-...）"
                            allowClear
                        />
                    </div>
                    <Button
                        type="primary"
                        icon={<RefreshCw className="size-3.5" />}
                        loading={syncing}
                        onClick={() => void handlePreviewRefresh()}
                    >
                        拉取 / 刷新模型
                    </Button>
                </div>

                <div className="text-xs opacity-70">
                    使用方式：同一种模型（例如 Sora 2、GPT-Image-1）可能会上多条不同分组渠道，只需在下方点选你要用的那一条或多条，
                    <strong className="font-medium opacity-95">勾选上的模型才会出现在画布节点的下拉选择框里</strong>，不常用的模型可保持不选以保持画布列表清爽。
                </div>
            </div>

            {/* 筛选与视图切换栏 */}
            <div className="rounded-xl border border-current/15 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                        {CAPABILITY_TABS.map((tab) => {
                            const active = capability === tab.key;
                            return (
                                <button
                                    key={tab.key}
                                    type="button"
                                    onClick={() => setCapability(tab.key)}
                                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer border ${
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

                    <div className="flex flex-wrap items-center gap-2">
                        <Input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="搜索模型名或分组..."
                            prefix={<Search className="size-3.5 opacity-50" />}
                            allowClear
                            className="!w-48"
                            size="small"
                        />
                        <Button
                            size="small"
                            type={onlySelected ? "primary" : "default"}
                            onClick={() => setOnlySelected((v) => !v)}
                        >
                            只看已选 ({selectedModels.length})
                        </Button>
                    </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-current/10 pt-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs opacity-60 mr-1">分组筛选：</span>
                        <button
                            type="button"
                            onClick={() => setGroupFilter("all")}
                            className={`rounded-md px-2.5 py-1 text-xs cursor-pointer border ${
                                groupFilter === "all"
                                    ? "bg-current/10 border-current/30 font-medium"
                                    : "border-transparent opacity-70 hover:opacity-100"
                            }`}
                        >
                            全部分组
                        </button>
                        {allGroups.map((g) => {
                            const meta = QIGUANG_GROUP_META[g];
                            const active = groupFilter === g;
                            return (
                                <button
                                    key={g}
                                    type="button"
                                    onClick={() => setGroupFilter(active ? "all" : g)}
                                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs cursor-pointer border ${
                                        active
                                            ? "bg-current/10 border-current/30 font-medium"
                                            : "border-transparent opacity-75 hover:opacity-100"
                                    }`}
                                >
                                    <span className={`size-2 rounded-full ${meta?.dotClass || "bg-slate-400"}`} />
                                    <span>{g}</span>
                                </button>
                            );
                        })}
                    </div>

                    <Segmented
                        size="small"
                        value={viewMode}
                        onChange={(val) => setViewMode(val as ViewMode)}
                        options={[
                            { label: "按模型聚合（推荐）", value: "by-model" },
                            { label: "按分组展开", value: "by-group" },
                        ]}
                    />
                </div>
            </div>

            {/* 模型列表区 */}
            {filteredModels.length === 0 ? (
                <div className="rounded-xl border border-current/15 py-10">
                    <Empty description="当前筛选条件下没有匹配的模型，可清空搜索词或切换筛选" />
                </div>
            ) : viewMode === "by-model" ? (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {aggregatedFamilies.map((item) => {
                        const capBadge = CAPABILITY_BADGE[item.capability];
                        const activeCount = item.variants.filter(isModelSelectedForCanvas).length;
                        return (
                            <div
                                key={`${item.capability}::${item.family}`}
                                className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                                    activeCount > 0 ? "border-blue-500/40 bg-blue-500/[0.03]" : "border-current/15"
                                }`}
                            >
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="text-sm font-semibold">{item.family}</span>
                                            <Tag color={capBadge.color} className="!m-0">
                                                {capBadge.text}
                                            </Tag>
                                        </div>
                                        {item.description && (
                                            <div className="mt-1 text-xs opacity-70 line-clamp-2">{item.description}</div>
                                        )}
                                    </div>
                                    {activeCount > 0 && (
                                        <Tag color="success" className="!m-0 shrink-0">
                                            已启用 {activeCount} 路
                                        </Tag>
                                    )}
                                </div>

                                <div className="space-y-1.5 pt-1">
                                    <div className="text-[11px] opacity-60">点击勾选要加入画布的渠道线路：</div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {item.variants.map((variant) => {
                                            const key = channelModelKey(variant);
                                            const checked = isModelSelectedForCanvas(variant);
                                            const gName = variant.group || "默认分组";
                                            const meta = QIGUANG_GROUP_META[gName];
                                            return (
                                                <button
                                                    key={key}
                                                    type="button"
                                                    onClick={() => toggleModelSelection(key)}
                                                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-all cursor-pointer ${
                                                        checked
                                                            ? "border-blue-500 bg-blue-500/15 font-medium text-blue-600 dark:text-blue-300 shadow-xs"
                                                            : "border-current/15 opacity-75 hover:opacity-100 hover:border-current/30"
                                                    }`}
                                                >
                                                    <span
                                                        className={`flex size-4 items-center justify-center rounded border ${
                                                            checked
                                                                ? "border-blue-500 bg-blue-500 text-white"
                                                                : "border-current/30"
                                                        }`}
                                                    >
                                                        {checked && <Check className="size-3" />}
                                                    </span>
                                                    <span className={`size-2 rounded-full ${meta?.dotClass || "bg-slate-400"}`} />
                                                    <span>{gName}</span>
                                                    {variant.groupTag && (
                                                        <span className="text-[11px] opacity-70">· {variant.groupTag}</span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            ) : (
                <div className="space-y-3">
                    {groupedSections.map(([groupName, models]) => {
                        const meta = QIGUANG_GROUP_META[groupName];
                        const selectedInGroup = models.filter(isModelSelectedForCanvas).length;
                        return (
                            <div key={groupName} className="rounded-xl border border-current/15 p-3.5 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className={`size-2.5 rounded-full ${meta?.dotClass || "bg-slate-400"}`} />
                                        <span className="text-sm font-semibold">{groupName}</span>
                                        <span className="text-xs opacity-65">
                                            已选 {selectedInGroup} / {models.length}
                                        </span>
                                        {meta?.desc && <span className="text-xs opacity-60 hidden sm:inline">· {meta.desc}</span>}
                                    </div>
                                    <Space size="small">
                                        <Button size="small" onClick={() => toggleGroupSelection(groupName, true)}>
                                            全选本组
                                        </Button>
                                        <Button size="small" onClick={() => toggleGroupSelection(groupName, false)}>
                                            取消本组
                                        </Button>
                                    </Space>
                                </div>

                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    {models.map((m) => {
                                        const key = channelModelKey(m);
                                        const checked = isModelSelectedForCanvas(m);
                                        const badge = CAPABILITY_BADGE[m.capability];
                                        return (
                                            <div
                                                key={key}
                                                onClick={() => toggleModelSelection(key)}
                                                className={`flex items-start gap-2.5 rounded-lg border p-2.5 cursor-pointer transition-colors ${
                                                    checked
                                                        ? "border-blue-500/60 bg-blue-500/10"
                                                        : "border-current/15 hover:border-current/30"
                                                }`}
                                            >
                                                <Checkbox checked={checked} className="mt-0.5 pointer-events-none" />
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <span className="text-xs font-semibold">{m.displayName || m.name}</span>
                                                        <Tag color={badge.color} className="!m-0 !text-[10px]">
                                                            {badge.text}
                                                        </Tag>
                                                        {m.groupTag && (
                                                            <span className="text-[11px] opacity-65">{m.groupTag}</span>
                                                        )}
                                                    </div>
                                                    {m.description && (
                                                        <div className="mt-0.5 text-[11px] opacity-65 truncate">{m.description}</div>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* 底部已选汇总与默认画布模型快捷配置 */}
            <div className="rounded-xl border border-current/15 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs">
                        <span className="font-semibold">已加入画布节点下拉框：</span>
                        <span className="opacity-80">
                            共 {selectedModels.length} 个（图片 {selectedByCap.image} · 视频 {selectedByCap.video} · 音频 {selectedByCap.audio} · 对话 {selectedByCap.text}）
                        </span>
                    </div>
                    <Button size="small" type="link" onClick={() => setShowSelectedTags((v) => !v)}>
                        {showSelectedTags ? "收起已选清单" : "查看/快速移除已选"}
                    </Button>
                </div>

                {showSelectedTags && (
                    <div className="flex flex-wrap gap-1.5 rounded-lg bg-black/5 p-2.5 dark:bg-white/5">
                        {selectedModels.length === 0 ? (
                            <span className="text-xs opacity-60">暂未勾选任何模型，请在上方点击模型进行勾选。</span>
                        ) : (
                            selectedModels.map((m) => {
                                const key = channelModelKey(m);
                                return (
                                    <Tag
                                        key={key}
                                        closable
                                        color={CAPABILITY_BADGE[m.capability].color}
                                        onClose={(e) => {
                                            e.preventDefault();
                                            toggleModelSelection(key, false);
                                        }}
                                    >
                                        {m.displayName || m.name}（{m.group || "默认"}）
                                    </Tag>
                                );
                            })
                        )}
                    </div>
                )}

                {selectedModels.length === 0 && (
                    <Alert
                        type="warning"
                        showIcon
                        message="尚未勾选任何模型"
                        description="若完全不勾选模型，画布节点里的模型下拉框将为空。请在上方至少勾选一个常用模型。"
                    />
                )}

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                        <div className="mb-1 text-[11px] opacity-65">默认生图模型</div>
                        <Select
                            size="small"
                            className="w-full"
                            value={config.imageModel || undefined}
                            placeholder="请选择图片模型"
                            onChange={(val) => updateConfig("imageModel", val)}
                            options={imageOptions.map((val) => ({ value: val, label: modelOptionLabel(config, val) }))}
                        />
                    </div>
                    <div>
                        <div className="mb-1 text-[11px] opacity-65">默认视频模型</div>
                        <Select
                            size="small"
                            className="w-full"
                            value={config.videoModel || undefined}
                            placeholder="请选择视频模型"
                            onChange={(val) => updateConfig("videoModel", val)}
                            options={videoOptions.map((val) => ({ value: val, label: modelOptionLabel(config, val) }))}
                        />
                    </div>
                    <div>
                        <div className="mb-1 text-[11px] opacity-65">默认对话/反推模型</div>
                        <Select
                            size="small"
                            className="w-full"
                            value={config.textModel || undefined}
                            placeholder="请选择对话模型"
                            onChange={(val) => updateConfig("textModel", val)}
                            options={textOptions.map((val) => ({ value: val, label: modelOptionLabel(config, val) }))}
                        />
                    </div>
                    <div>
                        <div className="mb-1 text-[11px] opacity-65">默认音频合成模型</div>
                        <Select
                            size="small"
                            className="w-full"
                            value={config.audioModel || undefined}
                            placeholder="可选：请选择音频模型"
                            allowClear
                            onChange={(val) => updateConfig("audioModel", val || "")}
                            options={audioOptions.map((val) => ({ value: val, label: modelOptionLabel(config, val) }))}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
}
