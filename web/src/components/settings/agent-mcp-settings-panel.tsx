import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, App, Button, Input, InputNumber, Radio, Space, Switch, Tabs, Tag } from "antd";
import { CheckCircle2, Copy, FolderOpen, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";

import type { AgentExecutionMode, DesktopAgentMcpStatus } from "@/types/desktop";

async function copyTextSafe(text: string) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const el = document.createElement("textarea");
        el.value = text;
        el.style.position = "fixed";
        el.style.left = "-9999px";
        document.body.appendChild(el);
        el.select();
        let ok = false;
        try {
            ok = document.execCommand("copy");
        } finally {
            document.body.removeChild(el);
        }
        return ok;
    }
}

export function AgentMcpSettingsPanel() {
    const { message } = App.useApp();
    const isDesktop = typeof window !== "undefined" && Boolean(window.desktopApi?.isDesktop);
    const [status, setStatus] = useState<DesktopAgentMcpStatus | null>(null);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [installingSkill, setInstallingSkill] = useState(false);
    const [portDraft, setPortDraft] = useState<number>(17371);
    const [installedPaths, setInstalledPaths] = useState<string[]>([]);

    const loadStatus = useCallback(async () => {
        if (!window.desktopApi?.isDesktop) return;
        setLoading(true);
        try {
            const next = await window.desktopApi.getAgentMcpStatus();
            if (next) {
                setStatus(next);
                setPortDraft(next.configuredPort || 17371);
            }
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadStatus();
    }, [loadStatus]);

    const updateSettings = async (patch: Parameters<NonNullable<typeof window.desktopApi>["updateAgentMcpSettings"]>[0]) => {
        if (!window.desktopApi?.isDesktop) return;
        setSaving(true);
        try {
            const next = await window.desktopApi.updateAgentMcpSettings(patch);
            if (next) {
                setStatus(next);
                setPortDraft(next.configuredPort || 17371);
            }
            message.success("Agent 接入设置已保存");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "保存失败");
        } finally {
            setSaving(false);
        }
    };

    const handleCopy = async (text: string, label: string) => {
        const ok = await copyTextSafe(text);
        if (ok) {
            message.success(`已复制${label}`);
        } else {
            message.warning("复制失败，请手动全选下方文本框内容复制");
        }
    };

    const handleInstallSkill = async () => {
        if (!window.desktopApi?.isDesktop) return;
        setInstallingSkill(true);
        try {
            const result = await window.desktopApi.installAgentSkill();
            if (result.ok) {
                setInstalledPaths(result.installedPaths);
                message.success("已将画布排版技能安装到本机 Agent 通用目录");
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "安装技能失败");
        } finally {
            setInstallingSkill(false);
        }
    };

    const mcpUrl = status?.mcpUrl || "http://127.0.0.1:17371/mcp";
    const helpUrl = status?.helpUrl || "http://127.0.0.1:17371/mcp/help";
    const stdioScript = status?.stdioScriptPath || "scripts/qiguang-mcp-stdio.mjs";
    const needToken = Boolean(status?.requireToken && status?.token);

    const snippets = useMemo(() => {
        const universalJson = JSON.stringify(
            {
                mcpServers: {
                    "qiguang-canvas": {
                        url: mcpUrl,
                        ...(needToken ? { headers: { Authorization: `Bearer ${status?.token}` } } : {}),
                    },
                },
            },
            null,
            2,
        );

        const cliCommands = [
            "# Claude Code 一键添加命令：",
            `claude mcp add --transport http qiguang-canvas ${mcpUrl}${needToken ? ` --header "Authorization: Bearer ${status?.token}"` : ""}`,
            "",
            "# Codex 写入 ~/.codex/config.toml 示例：",
            "[mcp_servers.qiguang-canvas]",
            `url = "${mcpUrl}"`,
            ...(needToken ? [`http_headers = { Authorization = "Bearer ${status?.token}" }`] : []),
        ].join("\n");

        const stdioJson = JSON.stringify(
            {
                mcpServers: {
                    "qiguang-canvas": {
                        command: "node",
                        args: [stdioScript, "--url", mcpUrl, ...(needToken ? ["--token", status?.token] : [])],
                    },
                },
            },
            null,
            2,
        );

        const plainAgentPrompt = `我本机打开着「栖光画境」画布软件，请连接画布 MCP 服务（地址：${mcpUrl} ；说明文档：${helpUrl}${
            needToken ? ` ；访问口令：${status?.token}` : ""
        }），先查看当前画布状态和可用模型，再按自动排版连线帮我创作。`;

        return { universalJson, cliCommands, stdioJson, plainAgentPrompt };
    }, [helpUrl, mcpUrl, needToken, status?.token, stdioScript]);

    if (!isDesktop) {
        return (
            <Alert
                type="info"
                showIcon
                message="当前处于浏览器预览模式"
                description="在「栖光画境」Windows 桌面软件里打开时，软件会自动在本机开启通用 MCP 服务，桌面上任何 AI Agent 都能直接连上画布进行连线、自动排版和出图。"
            />
        );
    }

    return (
        <div className="space-y-4">
            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold">本机通用 Agent 接口（MCP）</span>
                        {status?.running ? (
                            <Tag color="success" icon={<CheckCircle2 className="inline size-3 mr-1" />}>
                                运行中 · 仅本机可访问
                            </Tag>
                        ) : (
                            <Tag color="default">未开启</Tag>
                        )}
                    </div>
                    <Space>
                        <Button size="small" icon={<RefreshCw className="size-3.5" />} loading={loading} onClick={() => void loadStatus()}>
                            刷新状态
                        </Button>
                        <Switch
                            checked={status?.enabled ?? true}
                            loading={saving}
                            checkedChildren="已开启"
                            unCheckedChildren="已关闭"
                            onChange={(enabled) => void updateSettings({ enabled })}
                        />
                    </Space>
                </div>

                <p className="text-xs opacity-75">
                    只要「栖光画境」开着，桌面上的任意 AI Agent（如 Antigravity、Cursor、Claude Code、Codex、Trae、Cherry Studio 等）都可以通过下方地址直接读取画布、建卡片、自动排版连线，并用你配好的本地模型生图和生视频。你的 API Key 不会暴露给外部 Agent。
                </p>

                {status?.error && <Alert type="warning" showIcon message={status.error} />}

                {status?.running && (
                    <div className="rounded-lg bg-black/5 px-3 py-2 text-xs space-y-1 dark:bg-white/5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span>
                                <span className="opacity-60">标准 MCP 地址（推荐）：</span>
                                <code className="font-semibold select-all">{mcpUrl}</code>
                            </span>
                            <Button size="small" type="link" icon={<Copy className="size-3.5" />} onClick={() => void copyTextSafe(mcpUrl).then((ok) => ok && message.success("已复制 MCP 地址"))}>
                                复制地址
                            </Button>
                        </div>
                        <div>
                            <span className="opacity-60">老版 SSE 兼容地址：</span>
                            <code className="select-all">{status.sseUrl}</code>
                        </div>
                        <div>
                            <span className="opacity-60">普通接口与说明文档：</span>
                            <code className="select-all">{helpUrl}</code>
                        </div>
                    </div>
                )}
            </div>

            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="text-sm font-semibold">外部 Agent 操作时的确认方式</div>
                <Radio.Group
                    value={status?.executionMode || "auto"}
                    disabled={saving}
                    onChange={(e) => void updateSettings({ executionMode: e.target.value as AgentExecutionMode })}
                    className="flex flex-col gap-2"
                >
                    <Radio value="auto">
                        <span className="font-medium">全自动丝滑创作（默认推荐）</span>
                        <span className="block text-xs opacity-65 ml-6">一句话交给 Agent 后，它会自动建卡片、连线排版并按你的本地渠道开始生成，无需反复点确认。</span>
                    </Radio>
                    <Radio value="confirm_generation">
                        <span className="font-medium">建卡片与排版自动执行，调用模型生图/生视频前弹窗确认</span>
                        <span className="block text-xs opacity-65 ml-6">适合想节省中转站额度的情况，真正花钱调模型前软件会先问你一下。</span>
                    </Radio>
                    <Radio value="confirm_all_writes">
                        <span className="font-medium">每次修改画布或生成前都弹窗确认</span>
                        <span className="block text-xs opacity-65 ml-6">最谨慎模式，任何改动都必须由你点“允许执行”。</span>
                    </Radio>
                </Radio.Group>
            </div>

            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="text-sm font-semibold">一键复制配置到你的桌面 Agent</div>
                <Tabs
                    size="small"
                    items={[
                        {
                            key: "universal",
                            label: "通用 MCP 配置 (JSON)",
                            children: (
                                <div className="space-y-2">
                                    <div className="text-xs opacity-70">适用于 Cursor、Antigravity、Trae、Windsurf、Cherry Studio、Cline 等支持 HTTP MCP 的软件：</div>
                                    <Input.TextArea value={snippets.universalJson} readOnly rows={8} className="font-mono text-xs" />
                                    <Button icon={<Copy className="size-3.5" />} onClick={() => void handleCopy(snippets.universalJson, "通用 MCP 配置")}>
                                        一键复制这段 JSON
                                    </Button>
                                </div>
                            ),
                        },
                        {
                            key: "cli",
                            label: "Claude Code / Codex",
                            children: (
                                <div className="space-y-2">
                                    <div className="text-xs opacity-70">在终端里运行对应命令，或粘贴进 Codex 的配置文件里即可使用：</div>
                                    <Input.TextArea value={snippets.cliCommands} readOnly rows={7} className="font-mono text-xs" />
                                    <Button icon={<Copy className="size-3.5" />} onClick={() => void handleCopy(snippets.cliCommands, "命令行配置")}>
                                        复制接入命令
                                    </Button>
                                </div>
                            ),
                        },
                        {
                            key: "stdio",
                            label: "命令行兼容模式 (Stdio)",
                            children: (
                                <div className="space-y-2">
                                    <div className="text-xs opacity-70">极少数老版本客户端只支持“命令行启动”时（需要电脑装有 Node.js），粘贴下方配置：</div>
                                    <Input.TextArea value={snippets.stdioJson} readOnly rows={8} className="font-mono text-xs" />
                                    <Button icon={<Copy className="size-3.5" />} onClick={() => void handleCopy(snippets.stdioJson, "Stdio 兼容配置")}>
                                        复制兼容配置
                                    </Button>
                                </div>
                            ),
                        },
                        {
                            key: "prompt",
                            label: "发给任意 Agent 的提示词",
                            children: (
                                <div className="space-y-2">
                                    <div className="text-xs opacity-70">如果你在用其他不支持填配置文件的 AI 助手（只要它能读取本地接口），直接把下面这句话发给它就行：</div>
                                    <Input.TextArea value={snippets.plainAgentPrompt} readOnly rows={4} className="text-xs" />
                                    <Button icon={<Copy className="size-3.5" />} onClick={() => void handleCopy(snippets.plainAgentPrompt, "接入引导话术")}>
                                        复制这段话术
                                    </Button>
                                </div>
                            ),
                        },
                    ]}
                />
            </div>

            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="text-sm font-semibold">配套技能包（让 Agent 懂画布排版规矩）</div>
                <p className="text-xs opacity-75">
                    内置了一套「栖光画境画布创作与自动排版指南（SKILL.md）」，装到本机后，Agent 连上来就会自动遵守分列不重叠、自动连线、选区联动和导出原件等最佳实践。
                </p>
                <Space wrap>
                    <Button type="primary" icon={<Sparkles className="size-4" />} loading={installingSkill} onClick={() => void handleInstallSkill()}>
                        一键安装技能到本机 Agent
                    </Button>
                    <Button icon={<FolderOpen className="size-4" />} onClick={() => void window.desktopApi?.openAgentSkillDir()}>
                        打开技能说明文件夹
                    </Button>
                </Space>
                {installedPaths.length > 0 && (
                    <Alert
                        type="success"
                        showIcon
                        message="画布技能已安装成功"
                        description={`已写入以下本机目录：${installedPaths.join("；")}`}
                    />
                )}
            </div>

            <div className="rounded-xl border border-current/15 p-4 space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold">
                    <ShieldCheck className="size-4" />
                    <span>端口与本机访问安全选项</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                    <span>监听端口（仅限 127.0.0.1 本机回环地址，外网无法访问）</span>
                    <Space>
                        <InputNumber min={1024} max={65535} value={portDraft} onChange={(v) => setPortDraft(Number(v) || 17371)} />
                        <Button size="small" loading={saving} onClick={() => void updateSettings({ port: portDraft })}>
                            应用端口
                        </Button>
                    </Space>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div>
                        <div className="font-medium">开启访问口令校验（Bearer Token）</div>
                        <div className="opacity-65">本机个人电脑默认无需开启；如果你电脑上跑了不受信任的工具，开启后必须带口令才能连接画布。</div>
                    </div>
                    <Switch
                        size="small"
                        checked={Boolean(status?.requireToken)}
                        loading={saving}
                        onChange={(requireToken) => void updateSettings({ requireToken })}
                    />
                </div>
                {status?.requireToken && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="opacity-65">当前口令：</span>
                        <code className="rounded bg-black/5 px-2 py-0.5 select-all dark:bg-white/10">{status.token}</code>
                        <Button size="small" onClick={() => void updateSettings({ regenerateToken: true })}>
                            换一个新口令
                        </Button>
                    </div>
                )}
            </div>
        </div>
    );
}
