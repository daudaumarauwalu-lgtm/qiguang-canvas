import { useState } from "react";
import { Popover } from "antd";
import { BarChart3, Check, Hand, RotateCw, Settings } from "lucide-react";
import { useUserStore } from "@/stores/use-user-store";
import { useSettingsDialogStore } from "@/stores/use-settings-dialog-store";
import { AgentModelPicker } from "./agent-model-picker";
import { readAgentSettings, type GenerationPreferences } from "@/services/api/platform-assistant-agent";
export function AgentUsageButton() {
    return (
        <button type="button" className="llm-chat-history-toggle llm-chat-usage-toggle" title="用量面板" aria-label="用量面板" onClick={() => useSettingsDialogStore.getState().open({ category: "usage" })}>
            <BarChart3 size={16} />
        </button>
    );
}
export function AgentControls({ projectId, value, onChange, disabled }: { projectId?: string; value: GenerationPreferences; onChange: (value: GenerationPreferences) => void; disabled?: boolean }) {
    const accountId = useUserStore((state) => state.user?.id);
    const [open, setOpen] = useState(false),
        [loading, setLoading] = useState(false),
        [error, setError] = useState("");
    async function mode(next: "manual" | "auto") {
        if (loading) return;
        if (next === "manual") {
            onChange({ ...value, mode: next });
            setOpen(false);
            return;
        }
        if (!projectId || !accountId) {
            setError("请先等待项目同步到云端");
            return;
        }
        setLoading(true);
        setError("");
        try {
            const result = await readAgentSettings(accountId, projectId);
            setOpen(false);
            if (result.needsIntroduction) useSettingsDialogStore.getState().open({ category: "agent", projectId, onContinue: () => onChange({ ...value, mode: "auto" }) });
            else onChange({ ...value, mode: next });
        } catch (e) {
            setError(e instanceof Error ? e.message : "设置读取失败");
        } finally {
            setLoading(false);
        }
    }
    return (
        <>
            <Popover
                open={open}
                onOpenChange={setOpen}
                trigger="click"
                placement="topLeft"
                content={
                    <div className="w-80 space-y-1" data-canvas-shortcuts-ignore>
                        {(["manual", "auto"] as const).map((item, index) => (
                            <button key={item} type="button" disabled={loading} aria-pressed={value.mode === item} className={`flex w-full gap-3 rounded-xl p-3 text-left ${value.mode === item ? "bg-sky-500/10" : ""}`} onClick={() => void mode(item)}>
                                {index ? <RotateCw size={20} /> : <Hand size={20} />}
                                <span className="flex-1">
                                    <strong>{index ? "自动生成" : "手动确认"}</strong>
                                    <small className="mt-1 block opacity-60">{index ? "按本次积分上限规划并执行任务" : "每次生成前确认模型、参数、提示词和积分"}</small>
                                </span>
                                {value.mode === item && <Check size={16} />}
                            </button>
                        ))}
                        <button
                            className="flex items-center gap-2 p-3 text-xs"
                            onClick={() => {
                                setOpen(false);
                                useSettingsDialogStore.getState().open({ category: "agent", projectId });
                            }}
                        >
                            <Settings size={14} />
                            Agent 设置
                        </button>
                        {error && <p role="alert">{error}</p>}
                    </div>
                }
            >
                <button type="button" disabled={disabled || loading} aria-label={value.mode === "auto" ? "自动生成模式" : "手动确认模式"} title={value.mode === "auto" ? "自动生成" : "手动确认"}>
                    {value.mode === "auto" ? <RotateCw size={17} /> : <Hand size={17} />}
                </button>
            </Popover>
            <AgentModelPicker value={value} onChange={onChange} disabled={disabled} />
        </>
    );
}
