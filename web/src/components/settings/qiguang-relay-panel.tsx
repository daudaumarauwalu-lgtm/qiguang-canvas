import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Empty, Input, Space, Tag, Tooltip } from "antd";
import copy from "copy-to-clipboard";
import { ExternalLink, RefreshCw, Search, Sparkles } from "lucide-react";

import type { ChannelModel, ModelCapability, ModelChannel } from "@/lib/channel-config-manifest";
import {
    createBuiltinQiguangChannel,
    fetchQiguangModelSquare,
    QIGUANG_CHANNEL_ID,
    QIGUANG_RELAY_MODELS_URL,
} from "@/lib/qiguang-relay-preset";
import { useQiguangBalanceStore } from "@/stores/use-qiguang-balance-store";
import { ModelBrandIcon } from "@/components/model-brand-icon";
import { ModelSelectionOrderBox } from "@/components/settings/model-selection-order-box";
import {
    channelModelKey,
    encodeChannelModel,
    getModelSelectionOrderMap,
    isModelSelectedForCanvas,
    setChannelModelsSelection,
    toggleChannelModelSelection,
    useConfigStore,
    withLocalProxy,
} from "@/stores/use-config-store";

type CapabilityFilter = "all" | ModelCapability;

const CAPABILITY_TABS: Array<{ key: CapabilityFilter; label: string }> = [
    { key: "all", label: "全部" },
    { key: "image", label: "图片" },
    { key: "video", label: "视频" },
    { key: "audio", label: "音频" },
    { key: "text", label: "对话/识图" },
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
    const [onlySelected, setOnlySelected] = useState(false);
    const [search, setSearch] = useState("");
    const [syncing, setSyncing] = useState(false);
    const [syncHint, setSyncHint] = useState<string>("");
    const autoSyncedRef = useRef(false);

    const channel = useMemo<ModelChannel>(() => {
        const found = config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID);
        return found || createBuiltinQiguangChannel("");
    }, [config.channels]);

    const commitChannelPatch = useCallback(
        (patch: Partial<ModelChannel>) => {
            const currentChannels = useConfigStore.getState().config.channels;
            const exists = currentChannels.some((ch) => ch.id === QIGUANG_CHANNEL_ID);
            const nextChannels = exists
                ? currentChannels.map((ch) => (ch.id === QIGUANG_CHANNEL_ID ? { ...ch, ...patch } : ch))
                : [{ ...channel, ...patch }, ...currentChannels];
            updateConfig("channels", nextChannels);
        },
        [channel, updateConfig],
    );

    const syncModelSquare = useCallback(
        async (manual: boolean) => {
            setSyncing(true);
            try {
                const latestChannel =
                    useConfigStore.getState().config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID) || channel;
                const result = await fetchQiguangModelSquare(
                    latestChannel.baseUrl,
                    () => useConfigStore.getState().config.channels.find((ch) => ch.id === QIGUANG_CHANNEL_ID)?.models || latestChannel.models,
                    withLocalProxy,
                    { force: manual },
                );
                useQiguangBalanceStore.getState().setRechargeWechat(result.rechargeWechat);
                commitChannelPatch({ models: result.models });
                setSyncHint(`已同步 · 共 ${result.models.length} 个模型`);
                if (manual) {
                    message.success(`已从栖光模型广场同步最新 ${result.groups.length} 个分组、${result.models.length} 个模型`);
                }
            } catch (error) {
                const detail = error instanceof Error ? error.message : "暂时无法连接模型广场";
                setSyncHint("离线缓存");
                if (manual) {
                    message.warning(`同步失败：${detail}（已保留本地列表）`);
                }
            } finally {
                setSyncing(false);
            }
        },
        [channel, commitChannelPatch, message],
    );

    useEffect(() => {
        if (autoSyncedRef.current) return;
        autoSyncedRef.current = true;
        void syncModelSquare(false);
    }, [syncModelSquare]);

    const selectionOrderMap = useMemo(() => getModelSelectionOrderMap(config.channels), [config.channels]);
    const rechargeWechat = useQiguangBalanceStore((state) => state.rechargeWechat);

    const handleCopyWechat = useCallback(async () => {
        let copied = false;
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(rechargeWechat);
                copied = true;
            }
        } catch {
            copied = false;
        }
        if (!copied) {
            copied = await copy(rechargeWechat);
        }
        if (copied) {
            message.success(`已复制微信号：${rechargeWechat}`);
        } else {
            message.warning(`请手动复制微信号：${rechargeWechat}`);
        }
    }, [message, rechargeWechat]);

    const toggleModelSelection = (modelKey: string, nextSelected?: boolean) => {
        const currentChannels = useConfigStore.getState().config.channels;
        const exists = currentChannels.some((ch) => ch.id === QIGUANG_CHANNEL_ID);
        const baseChannels = exists ? currentChannels : [channel, ...currentChannels];
        updateConfig("channels", toggleChannelModelSelection(baseChannels, QIGUANG_CHANNEL_ID, modelKey, nextSelected));
    };

    const toggleGroupSelection = (groupName: string, selectAll: boolean) => {
        const currentChannels = useConfigStore.getState().config.channels;
        const exists = currentChannels.some((ch) => ch.id === QIGUANG_CHANNEL_ID);
        const baseChannels = exists ? currentChannels : [channel, ...currentChannels];
        updateConfig(
            "channels",
            setChannelModelsSelection(
                baseChannels,
                QIGUANG_CHANNEL_ID,
                (item) => (item.group || "默认") === groupName && (capability === "all" || item.capability === capability),
                selectAll,
            ),
        );
        message.success(selectAll ? `已全选「${groupName}」当前分类模型` : `已取消勾选「${groupName}」当前分类模型`);
    };

    const allGroups = useMemo(() => {
        const map = new Map<string, { name: string; ratioTag?: string }>();
        for (const m of channel.models) {
            const name = m.group || "默认";
            if (!map.has(name)) {
                map.set(name, { name, ratioTag: m.groupTag });
            } else if (!map.get(name)!.ratioTag && m.groupTag) {
                map.get(name)!.ratioTag = m.groupTag;
            }
        }
        return Array.from(map.values());
    }, [channel.models]);

    const capabilityCounts = useMemo(() => {
        const counts: Record<CapabilityFilter, number> = { all: channel.models.length, image: 0, video: 0, audio: 0, text: 0 };
        for (const m of channel.models) {
            counts[m.capability] += 1;
        }
        return counts;
    }, [channel.models]);

    const selectedCount = useMemo(
        () => channel.models.filter((m) => isModelSelectedForCanvas(m)).length,
        [channel.models],
    );

    const filteredModels = useMemo(() => {
        const kw = search.trim().toLowerCase();
        return channel.models.filter((m) => {
            if (capability !== "all" && m.capability !== capability) return false;
            const g = m.group || "默认";
            if (groupFilter !== "all" && g !== groupFilter) return false;
            if (onlySelected && !isModelSelectedForCanvas(m)) return false;
            if (kw) {
                const hay = [m.displayName, m.name, m.group, m.groupTag, m.ownerBy, m.description]
                    .filter(Boolean)
                    .join(" ")
                    .toLowerCase();
                if (!hay.includes(kw)) return false;
            }
            return true;
        });
    }, [capability, channel.models, groupFilter, onlySelected, search]);

    const groupedSections = useMemo(() => {
        const map = new Map<string, { groupName: string; ratioTag?: string; models: ChannelModel[] }>();
        for (const m of filteredModels) {
            const g = m.group || "默认";
            const existing = map.get(g);
            if (!existing) {
                map.set(g, { groupName: g, ratioTag: m.groupTag, models: [m] });
            } else {
                existing.models.push(m);
                if (!existing.ratioTag && m.groupTag) existing.ratioTag = m.groupTag;
            }
        }
        return Array.from(map.values());
    }, [filteredModels]);

    return (
        <div className="space-y-4">
            {/* 顶部密钥区 */}
            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <Sparkles className="size-4 text-blue-500" />
                        <span className="text-sm font-semibold">栖光中转站</span>
                        <Tag color="blue">qiguanghuajing.org</Tag>
                        {syncHint && <Tag color="default">{syncHint}</Tag>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <Button
                            size="small"
                            icon={<ExternalLink className="size-3.5" />}
                            onClick={() => openExternalPage(QIGUANG_RELAY_MODELS_URL)}
                        >
                            去中转站获取密钥
                        </Button>
                        <span className="inline-flex items-center text-xs whitespace-nowrap">
                            <span className="opacity-75">充值联系V：</span>
                            <Tooltip title="点击复制微信号">
                                <button
                                    type="button"
                                    onClick={() => void handleCopyWechat()}
                                    className="cursor-pointer font-medium text-blue-500 transition-colors hover:text-blue-400 hover:underline dark:text-blue-400 dark:hover:text-blue-300"
                                >
                                    {rechargeWechat}
                                </button>
                            </Tooltip>
                        </span>
                    </div>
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
                        onClick={() => void syncModelSquare(true)}
                    >
                        刷新模型广场
                    </Button>
                </div>
            </div>

            {/* 分类与分组筛选栏 */}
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
                            placeholder="搜索模型名称或分组..."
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
                            只看已选 ({selectedCount})
                        </Button>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 border-t border-current/10 pt-2.5">
                    <span className="text-xs opacity-60 mr-1">分组：</span>
                    <button
                        type="button"
                        onClick={() => setGroupFilter("all")}
                        className={`rounded-md px-2.5 py-1 text-xs cursor-pointer border ${
                            groupFilter === "all"
                                ? "bg-current/10 border-current/30 font-medium"
                                : "border-transparent opacity-70 hover:opacity-100"
                        }`}
                    >
                        所有分组
                    </button>
                    {allGroups.map((g) => {
                        const active = groupFilter === g.name;
                        return (
                            <button
                                key={g.name}
                                type="button"
                                onClick={() => setGroupFilter(active ? "all" : g.name)}
                                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs cursor-pointer border ${
                                    active
                                        ? "bg-current/10 border-current/30 font-medium"
                                        : "border-transparent opacity-75 hover:opacity-100"
                                }`}
                            >
                                <span>{g.name}</span>
                                {g.ratioTag && (
                                    <span className="rounded bg-current/10 px-1.5 py-0.2 text-[10px] opacity-75">
                                        {g.ratioTag}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* 按分组展示的模型列表 */}
            {groupedSections.length === 0 ? (
                <div className="rounded-xl border border-current/15 py-10">
                    <Empty description="当前筛选条件下没有匹配的模型，可清空搜索或切换筛选" />
                </div>
            ) : (
                <div className="space-y-3">
                    {groupedSections.map(({ groupName, ratioTag, models }) => {
                        const selectedInGroup = models.filter(isModelSelectedForCanvas).length;
                        return (
                            <div key={groupName} className="rounded-xl border border-current/15 p-3.5 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-semibold">{groupName}</span>
                                        {ratioTag && (
                                            <Tag className="!m-0 !text-[11px]">{ratioTag}</Tag>
                                        )}
                                        <span className="text-xs opacity-65">
                                            已选 {selectedInGroup} / {models.length}
                                        </span>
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
                                        const order = checked ? selectionOrderMap.get(encodeChannelModel(QIGUANG_CHANNEL_ID, key)) : undefined;
                                        const badge = CAPABILITY_BADGE[m.capability];
                                        return (
                                            <div
                                                key={key}
                                                onClick={() => toggleModelSelection(key)}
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
                                                        <span className="text-xs font-semibold">{m.displayName || m.name}</span>
                                                        <Tag color={badge.color} className="!m-0 !text-[10px]">
                                                            {badge.text}
                                                        </Tag>
                                                        {m.ownerBy && (
                                                            <Tag className="!m-0 !text-[10px]">{m.ownerBy}</Tag>
                                                        )}
                                                    </div>
                                                    {m.description && (
                                                        <Tooltip title={m.description} placement="top">
                                                            <div className="mt-1 text-[11px] opacity-70 line-clamp-2">
                                                                {m.description}
                                                            </div>
                                                        </Tooltip>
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
        </div>
    );
}
