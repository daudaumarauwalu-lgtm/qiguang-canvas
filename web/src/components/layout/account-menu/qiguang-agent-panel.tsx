import { App, Modal, theme as antdTheme } from "antd";
import { Bot, Check, ChevronDown, Cloud, Copy, Globe2, Laptop, ShieldCheck, SquareTerminal, Wrench } from "lucide-react";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import copyText from "copy-to-clipboard";

import { buildQiguangAgentHandoff, buildQiguangInstallCommands, buildQiguangMcpHandoff, type QiguangAgentPlatform } from "./qiguang-agent-guidance";

type AgentKind = "gpt" | "custom";
type ConnectionMode = "plugin" | "cli";

export function QiguangAgentPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { message } = App.useApp();
    const { token } = antdTheme.useToken();
    const [agent, setAgent] = useState<AgentKind>("gpt");
    const [mode, setMode] = useState<ConnectionMode>("plugin");
    const [platform, setPlatform] = useState<QiguangAgentPlatform>("windows");
    const [copied, setCopied] = useState<"mcp-guide" | QiguangAgentPlatform | null>(null);
    const [manualCopy, setManualCopy] = useState<string | null>(null);
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    const commands = useMemo(() => buildQiguangInstallCommands(origin), [origin]);
    const handoffs = useMemo(() => ({ windows: buildQiguangAgentHandoff("windows", commands.windows), macos: buildQiguangAgentHandoff("macos", commands.macos) }), [commands]);

    const selectAgent = (next: AgentKind) => {
        setAgent(next);
        setMode(next === "custom" ? "cli" : "plugin");
    };

    const copy = async (value: string, target: "mcp-guide" | QiguangAgentPlatform) => {
        try {
            if (!await copyText(value)) throw new Error("Clipboard unavailable");
            setManualCopy(null);
            setCopied(target);
            window.setTimeout(() => setCopied((current) => (current === target ? null : current)), 1800);
        } catch {
            setCopied(null);
            setManualCopy(value);
            message.error("自动复制未完成，已展开完整内容，请手动复制");
        }
    };

    const surface = { borderColor: token.colorBorderSecondary, background: token.colorFillQuaternary };
    return (
        <Modal centered width={900} open={open} footer={null} destroyOnHidden={false} title={<span className="sr-only">让你的 Agent 直接使用栖光画境</span>} onCancel={onClose} styles={{ body: { padding: 0 } }}>
            <section aria-labelledby="qiguang-agent-panel-title" className="overflow-hidden rounded-xl" style={{ "--agent-fill": token.colorFillQuaternary, "--agent-selected": token.colorFillSecondary, "--agent-border": token.colorBorderSecondary, "--agent-text": token.colorText, "--agent-muted": token.colorTextSecondary, "--agent-primary": token.colorPrimary, "--agent-primary-hover": token.colorPrimaryHover, "--agent-primary-text": token.colorTextLightSolid } as CSSProperties}>
                <header className="border-b px-5 py-5 sm:px-7" style={{ borderColor: token.colorBorderSecondary, background: token.colorBgElevated }}>
                    <div className="flex items-center gap-3 text-sm font-semibold">
                        <span className="grid size-10 place-items-center">
                            <span aria-hidden="true" className="size-9 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />
                        </span>
                        <span>
                            栖光画境 <span className="mx-2 opacity-30">/</span> Agent 接入
                        </span>
                    </div>
                    <h2 id="qiguang-agent-panel-title" className="mt-4 text-balance text-2xl font-bold tracking-tight sm:text-3xl">
                        让你的 Agent 直接使用栖光画境
                    </h2>
                    <p className="mt-2 max-w-2xl text-sm leading-6 opacity-65">先选择 Agent，再按推荐方式连接。不会编程也没关系，安装、自检和授权都有清楚提示。</p>
                </header>

                <div className="max-h-[min(72vh,720px)] overflow-y-auto px-5 py-5 sm:px-7">
                    <div className="grid gap-3 sm:grid-cols-2" role="tablist" aria-label="选择 Agent">
                        <AgentButton selected={agent === "gpt"} title="GPT" description="ChatGPT 与 Codex" icon={<span aria-hidden="true" className="size-6 bg-current" style={{ mask: "url(/icons/openai.svg) center / contain no-repeat" }} />} onClick={() => selectAgent("gpt")} />
                        <AgentButton selected={agent === "custom"} title="自定义 Agent" description="任何能操作终端的 Agent" icon={<Bot className="size-4" />} onClick={() => selectAgent("custom")} />
                    </div>

                    {agent === "gpt" && (
                        <div className="mt-4 inline-flex rounded-xl border p-1" role="tablist" aria-label="选择 GPT 连接方式" style={surface}>
                            <ModeButton selected={mode === "plugin"} onClick={() => setMode("plugin")}>
                                <Cloud className="size-4" />
                                Plugin <span className="text-[10px] font-normal opacity-60">推荐</span>
                            </ModeButton>
                            <ModeButton selected={mode === "cli"} onClick={() => setMode("cli")}>
                                <SquareTerminal className="size-4" />
                                CLI
                            </ModeButton>
                        </div>
                    )}
                    {manualCopy !== null && (
                        <div role="status" className="mt-4 rounded-xl border border-[var(--agent-border)] p-4">
                            <label htmlFor="agent-manual-copy" className="block text-sm font-semibold">自动复制未完成，请复制下方完整内容</label>
                            <textarea id="agent-manual-copy" readOnly value={manualCopy} onFocus={(event) => event.currentTarget.select()} className="mt-2 min-h-48 w-full select-text rounded-lg border border-[var(--agent-border)] bg-[var(--agent-fill)] p-3 text-sm leading-6" />
                            <p className="mt-2 text-xs opacity-65">点击文本框全选后，按 Ctrl+C（Mac 按 ⌘C）；手机可长按复制。</p>
                        </div>
                    )}

                    {agent === "gpt" && mode === "plugin" ? (
                        <PluginPanel origin={origin} guideCopied={copied === "mcp-guide"} copyGuide={() => void copy(buildQiguangMcpHandoff(origin), "mcp-guide")} />
                    ) : (
                        <CliPanel platform={platform} setPlatform={setPlatform} commands={commands} handoffs={handoffs} copied={copied} copy={(target) => void copy(handoffs[target], target)} />
                    )}
                </div>
            </section>
        </Modal>
    );
}

function AgentButton({ selected, title, description, icon, onClick }: { selected: boolean; title: string; description: string; icon: ReactNode; onClick: () => void }) {
    return (
        <button
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={onClick}
            className={`grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-2xl border px-4 py-3 text-left transition ${selected ? "border-[var(--agent-text)] bg-[var(--agent-selected)]" : "border-[var(--agent-border)] hover:bg-[var(--agent-fill)]"}`}
        >
            <span className="grid size-9 place-items-center">{icon}</span>
            <span className="min-w-0">
                <strong className="block text-sm">{title}</strong>
                <small className="block truncate text-xs opacity-55">{description}</small>
            </span>
            <Check className={`size-4 transition-opacity ${selected ? "opacity-100" : "opacity-0"}`} />
        </button>
    );
}

function ModeButton({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={onClick}
            className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition ${selected ? "bg-[var(--agent-selected)]" : "opacity-55 hover:opacity-90"}`}
        >
            {children}
        </button>
    );
}

function PluginPanel({ origin, guideCopied, copyGuide }: { origin: string; guideCopied: boolean; copyGuide: () => void }) {
    const mcpUrl = `${origin}/mcp`;
    return (
        <div className="mt-5 py-1" role="tabpanel">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--agent-muted)]">
                <Globe2 className="size-4" />
                远程连接 · 无需安装
            </div>
            <h3 className="mt-2 text-xl font-bold">连接 ChatGPT 或 Codex 后直接创作</h3>
            <p className="mt-1 text-sm leading-6 opacity-65">有本机操作能力的 Codex 可以帮你配置连接，你完成登录与授权即可。ChatGPT 等客户端若不能自动配置，需要在其 MCP 或连接器设置中添加地址。</p>

            <div className="mt-4 grid gap-2 sm:grid-cols-3" aria-label="Plugin 接入流程">
                <FlowStep number="1" title="交给 AI 接入" text="检查并配置连接" />
                <FlowStep number="2" title="授权账号" text="网页确认一次" />
                <FlowStep number="3" title="验证可用" text="先查询模型，再创作" />
            </div>

            <div className="mt-4 rounded-2xl border border-[var(--agent-border)] bg-[var(--agent-fill)] p-4">
                <div className="text-xs font-semibold">栖光 MCP 地址</div>
                <code className="mt-2 block overflow-x-auto rounded-lg bg-[var(--agent-fill)] px-3 py-2 text-xs">{mcpUrl}</code>
                <p className="mt-2 text-xs leading-5 opacity-60">下方按钮一次复制 MCP 地址和完整接入说明，直接发送给 AI 即可。把地址发进聊天不等于已经连接。功能是否可用取决于客户端和账号设置。</p>
                <button type="button" onClick={copyGuide} style={{ color: "var(--agent-primary-text)" }} className="mt-3 mr-3 inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--agent-primary)] px-4 py-2 text-sm font-semibold transition-colors hover:bg-[var(--agent-primary-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--agent-primary)]">
                    {guideCopied ? <Check className="size-4" /> : <Copy className="size-4" />}
                    {guideCopied ? "已复制接入说明" : "复制MCP地址及说明"}
                </button>
                <a href={`${origin}/mcp/help`} target="_blank" rel="noopener noreferrer" className="mt-3 block text-xs underline">查看公开接入说明</a>
                <details className="mt-3 text-xs"><summary className="cursor-pointer">查看可手动复制的接入说明</summary><pre className="mt-2 whitespace-pre-wrap break-words font-sans leading-5">{buildQiguangMcpHandoff(origin)}</pre></details>
            </div>
            <SafetyFooter>Plugin 与 CLI 使用独立授权；同一账号最多同时运行 10 个生成任务。</SafetyFooter>
        </div>
    );
}

function FlowStep({ number, title, text }: { number: string; title: string; text: string }) {
    return (
        <div className="grid grid-cols-[28px_1fr] items-center gap-x-2 rounded-xl bg-[var(--agent-fill)] p-3">
            <span className="row-span-2 grid size-7 place-items-center rounded-lg bg-[var(--agent-selected)] text-xs font-bold text-[var(--agent-muted)]">{number}</span>
            <strong className="text-xs">{title}</strong>
            <small className="text-[11px] opacity-50">{text}</small>
        </div>
    );
}

function CliPanel({
    platform,
    setPlatform,
    commands,
    handoffs,
    copied,
    copy,
}: {
    platform: QiguangAgentPlatform;
    setPlatform: (value: QiguangAgentPlatform) => void;
    commands: Record<QiguangAgentPlatform, string>;
    handoffs: Record<QiguangAgentPlatform, string>;
    copied: "mcp-guide" | QiguangAgentPlatform | null;
    copy: (target: QiguangAgentPlatform) => void;
}) {
    return (
        <div className="mt-5 py-1" role="tabpanel">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--agent-muted)]">
                <Laptop className="size-4" />
                本机连接 · 适合自定义 Agent
            </div>
            <h3 className="mt-2 text-xl font-bold">复制给 Agent，安装和自检由它完成</h3>
            <p className="mt-1 text-sm leading-6 opacity-65">选择电脑系统后，把完整指令发给能操作这台电脑终端的 Agent。它会自动安装、自检并发起授权；你只需要在网页确认一次。</p>
            <div className="mt-4 inline-flex rounded-xl border border-[var(--agent-border)] p-1" role="tablist" aria-label="选择电脑系统">
                {(["windows", "macos"] as const).map((item) => (
                    <button key={item} type="button" role="tab" aria-selected={platform === item} onClick={() => setPlatform(item)} className={`rounded-lg px-4 py-2 text-xs font-semibold ${platform === item ? "bg-[var(--agent-selected)]" : "opacity-55"}`}>
                        {item === "windows" ? "Windows" : "macOS"}
                    </button>
                ))}
            </div>
            <div className="mt-3 flex flex-col gap-3 rounded-2xl border border-[var(--agent-border)] bg-[var(--agent-fill)] p-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                    <strong className="block text-sm">完整接入指令已准备好</strong>
                    <span className="text-xs opacity-55">包含安装、自检、网页授权和完成确认</span>
                </div>
                <button type="button" onClick={() => copy(platform)} style={{ color: "var(--agent-primary-text)" }} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-[var(--agent-primary)] px-4 py-2 text-sm font-semibold transition-colors hover:bg-[var(--agent-primary-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--agent-primary)]">
                    {copied === platform ? <Check className="size-4" /> : <Copy className="size-4" />}
                    {copied === platform ? "已复制给 Agent" : "复制给 Agent"}
                </button>
            </div>
            <div className="mt-3 flex gap-3 rounded-xl bg-[var(--agent-fill)] p-3">
                <ShieldCheck className="mt-0.5 size-5 shrink-0 text-[var(--agent-muted)]" />
                <div>
                    <strong className="text-xs">你只需做一件事</strong>
                    <p className="mt-0.5 text-xs leading-5 opacity-55">Agent 打开栖光授权网页后，确认允许访问。终端里的安装、自检和复查都由 Agent 完成。</p>
                </div>
            </div>
            <details className="group mt-3 rounded-xl border border-[var(--agent-border)] p-3">
                <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-semibold">
                    <span className="flex items-center gap-2">
                        <Wrench className="size-4 text-[var(--agent-muted)]" />
                        遇到问题？查看手动排查命令
                    </span>
                    <ChevronDown className="size-4 transition group-open:rotate-180" />
                </summary>
                <div className="mt-3 grid gap-2">
                    <GuideRow label="当前系统安装" command={commands[platform]} />
                    <GuideRow label="运行自检" command="qiguang doctor --json" />
                    <GuideRow label="检查授权" command="qiguang auth status --json" />
                    <GuideRow label="查看低价模型" command="qiguang models list --type image --json" />
                    <GuideRow label="创建独立项目" command={'qiguang projects create --name "产品图测试" --json'} />
                    <GuideRow label="生成图片" command={'qiguang generate image --project <项目ID> --model <模型ID> --prompt "一艘蓝色纸船" --json'} />
                    <p className="text-xs leading-5 opacity-55">
                        视频和音频只需把 <code>image</code> 换成 <code>video</code> 或 <code>audio</code>。每次创作都用 <code>--project</code> 明确指定画布项目。
                    </p>
                </div>
            </details>
            <SafetyFooter>单次批量任务最多并发 10 个生成；长期设备凭据由系统安全存储。</SafetyFooter>
        </div>
    );
}

function GuideRow({ label, command }: { label: string; command: string }) {
    return (
        <div className="grid gap-1 rounded-lg bg-[var(--agent-fill)] px-3 py-2 text-xs sm:grid-cols-[110px_1fr]">
            <span className="font-medium opacity-65">{label}</span>
            <code className="overflow-x-auto">{command}</code>
        </div>
    );
}

function SafetyFooter({ children }: { children: ReactNode }) {
    return (
        <footer className="mt-4 flex items-start gap-2 border-t border-[var(--agent-border)] pt-3 text-xs leading-5 opacity-55">
            <ShieldCheck className="mt-0.5 size-4 shrink-0" />
            {children}
        </footer>
    );
}
