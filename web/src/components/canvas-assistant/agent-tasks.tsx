import { AgentVersions } from "./agent-versions";
import { useEffect, useState, type ReactNode } from "react";
import { Button, InputNumber, Tag } from "antd";
import { Loader2, ChevronRight } from "lucide-react";
import type { AssistantMessage } from "./assistant-messages";
import styles from "./assistant.module.css";
import type { Step, Task, useAgentTasks } from "./use-agent-tasks";
const statuses: Record<string, string> = {
    draft: "准备生成",
    waiting: "等待确认",
    ready: "等待执行",
    submitting: "正在提交",
    running: "生成中",
    checking: "检查中",
    completed: "已完成",
    failed: "生成失败",
    blocked: "素材或参数不匹配",
    paused: "已暂停",
    cancelled: "已取消",
    unknown: "原任务待核对",
};
const names: Record<string, string> = { size: "分辨率", resolution: "清晰度", aspectRatio: "画面比例", count: "数量", duration: "时长", quality: "质量", generateAudio: "生成声音", mode: "模式", modelVariantId: "版本" };
export function AgentTasks({ controller, readOnly, messages, onFocus, renderConversation }: { controller: ReturnType<typeof useAgentTasks>; readOnly: boolean; messages: AssistantMessage[]; onFocus: (nodeId: string) => void; renderConversation?: (cards: ReadonlyMap<string, ReactNode>) => ReactNode }) {
    const {tasks,error,working,act,retry}=controller;
    const visible = tasks.filter((task) => task.steps.length);
    const cards = new Map<string, ReactNode[]>(), unanchored: ReactNode[] = [];
    for (const task of visible) {
        const finished = ["completed", "stopped"].includes(task.status);
        const anchor = [...messages].reverse().find(message => message.id === `${task.id}_group` || task.steps.some(step => message.id.startsWith(`${step.id}_done_`)))
            || messages.find(message => message.id === task.id || message.id === `${task.id}_reply`)
            || messages.find(message => message.id === task.messageId);
        const card = (
                <details key={task.id} open={!finished} data-agent-tasks className={`rounded-xl border p-3 space-y-3 my-3 ${styles.taskDisclosure} ${styles.taskPanel}`}>
                    <summary>
                        <ChevronRight size={14} className="shrink-0" aria-hidden="true" />
                        <strong className={styles.taskTitle}>{task.title || "生成任务"}</strong>
                        <span className="text-xs opacity-65">
                            已用 {task.spent.toLocaleString()} 积分
                        </span>
                    </summary>
                    {task.steps.map((step, index) => (
                        <details key={step.id} open={index === 0} data-agent-step={step.id} className={`rounded-lg p-3 text-sm space-y-2 ${styles.taskDisclosure} ${styles.taskStep}`}>
                            <summary>
                                <ChevronRight size={14} className="shrink-0" aria-hidden="true" />
                                <span className={styles.taskTitle}>
                                    {step.title}
                                </span>
                                <span className="text-xs opacity-75 whitespace-nowrap">{step.attempt && ['draft','ready','submitting','running','checking'].includes(step.status) ? `第 ${step.attempt} 次改进中` : `已改进 ${step.attempt} 次`}</span>
                                {step.canFocus ? <button type="button" aria-label={`${statuses[step.status]}：${step.title}，定位画布节点`} title="点击定位画布节点" className="cursor-pointer rounded px-2 py-1 text-xs text-sky-600 bg-sky-500/10" onClick={event=>{event.preventDefault();event.stopPropagation();onFocus(step.nodeId);}}>{statuses[step.status]}</button> : <Tag>{statuses[step.status] || step.status}</Tag>}
                            </summary>
                            <AgentVersions step={step} adoption={controller.adoption?.nodeId === step.nodeId ? controller.adoption : undefined} disabled={readOnly || !!working || !!controller.adoption && controller.adoption.nodeId !== step.nodeId} onAdopt={generationTaskId => void act({ action: 'adopt', taskId: task.id, stepId: step.id, generationTaskId })} />
                            {!!step.referenceVersions?.length && <p className="text-xs opacity-75">参考图片：{step.referenceVersions.map(ref => `${ref.title} · 第 ${ref.version} 版`).join('、')}</p>}
                            {!step.quote && step.prompt && <p className="whitespace-pre-wrap max-h-48 overflow-y-auto text-sm">{step.prompt}</p>}
                            {step.status === "draft" && task.status === "active" && <p className="text-xs opacity-65">{task.steps.slice(0, index).some(prior => !["completed", "cancelled"].includes(prior.status)) ? "等待前序步骤完成。" : "正在核对模型与费用，准备好后即可确认生成。"}</p>}
                            {step.quote && (
                                <details open={step.status === "waiting"}>
                                    <summary className="cursor-pointer text-xs opacity-75">
                                        {step.quote.selection.displayName} · 本次生成 {step.quote.totalCredits} 积分
                                    </summary>
                                    <div className="mt-2 space-y-2">
                                        <p>{step.quote.selection.callCardLabel || step.quote.selection.providerVersion}</p>
                                        <p className="text-xs">
                                            {Object.entries(displayParameters(step.kind, step.quote.parameters))
                                                .filter(([key]) => key !== "modelVariantId")
                                                .map(([key, value]) => `${names[key] || key}：${typeof value === "boolean" ? (value ? "开启" : "关闭") : value}`)
                                                .join(" · ")}
                                        </p>
                                        <p className="whitespace-pre-wrap max-h-48 overflow-y-auto">{step.quote.prompt}</p>
                                        {!!step.quote.references.length && (
                                            <p className="text-xs opacity-65">
                                                参考素材：{step.quote.references.map((ref) => (ref.imageId ? messages.flatMap((m) => m.images || []).find((image) => image.id === ref.imageId)?.name || "对话附件" : `前置步骤 ${ref.stepKey}`)).join("、")}
                                            </p>
                                        )}
                                    </div>
                                </details>
                            )}
                            {step.error && (
                                <p role="status" className="text-amber-600">
                                    {step.error}
                                </p>
                            )}
                            {step.status === "unknown" && !readOnly && (
                                <Button size="small" disabled={!!working} onClick={() => void act({ action: "reconcile", taskId: task.id, stepId: step.id })}>
                                    查询原任务
                                </Button>
                            )}
                            {step.status === "paused" && step.canRetain && !readOnly && (
                                <Button size="small" disabled={!!working} onClick={() => void act({ action: "retain", taskId: task.id, stepId: step.id })}>
                                    使用已生成结果，结束检查
                                </Button>
                            )}
                            {step.status === "blocked" && <p className="text-xs opacity-65">本步未提交生成。请更换符合要求的参考素材或模型后，重新发送生成要求。</p>}
                            {step.status === "waiting" && (
                                <Button
                                    size="small"
                                    type="primary"
                                    disabled={readOnly || !!working || task.status !== "active"}
                                    loading={working === step.id}
                                    onClick={() => void act({ action: "approve", taskId: task.id, stepId: step.id, quoteHash: step.quoteHash })}
                                >
                                    确认，生成{step.kind === "image" ? "图片" : "视频"}
                                </Button>
                            )}
                        </details>
                    ))}
                    {!["completed", "stopped"].includes(task.status) && !readOnly && (
                        <div className="flex flex-wrap gap-2 items-center text-xs">
                            {task.steps.some(step => step.status === "paused") && !task.steps.some(step => ["blocked", "unknown"].includes(step.status)) && (
                                <Button size="small" disabled={!!working} onClick={() => void act({ action: "continue", taskId: task.id })}>
                                    继续此任务
                                </Button>
                            )}
                            <details className="w-full text-xs">
                                <summary className="cursor-pointer opacity-65">任务用量与预算</summary>
                                <p className="my-2">任务累计已用 {task.spent.toLocaleString()} 积分{task.reserved ? `，执行中预留 ${task.reserved} 积分` : ""}。本任务预算上限 {task.budget.toLocaleString()} 积分，包含对话和生成，不是单次生成价格。</p>
                                {!task.steps.some(step => ["blocked", "unknown"].includes(step.status)) && <TaskBudget task={task} disabled={!!working} onSave={(budget) => void act({ action: "budget", taskId: task.id, budget })} />}
                            </details>
                        </div>
                    )}
                </details>
        );
        if (anchor && renderConversation) cards.set(anchor.id, [...(cards.get(anchor.id) || []), card]);
        else if (!finished || !renderConversation) unanchored.push(card);
    }
    return <>
        {renderConversation?.(cards)}
        <div className="space-y-3">
            {unanchored}
            {error && (
                <p role="alert" className="text-xs">
                    {error}{" "}
                    <button className="underline" onClick={retry}>
                        重新读取
                    </button>
                </p>
            )}
            {working && (
                <span className="sr-only" aria-live="polite">
                    <Loader2 />
                    正在更新任务
                </span>
            )}
        </div>
    </>;
}
// Legacy square sizes encode a quality tier on ratio-aware image models; they
// are not a promise that the final 16:9 image will be 1024 by 1024 pixels.
function displayParameters(kind: Step['kind'], parameters: Record<string, unknown>) {
    const tiers: Record<string, string> = { '1024x1024': '1K', '2048x2048': '2K', '4096x4096': '4K', '3840x3840': '4K' };
    return kind === 'image' && tiers[String(parameters.size)]
        ? { ...parameters, size: tiers[String(parameters.size)] } : parameters;
}
function TaskBudget({ task, disabled, onSave }: { task: Task; disabled: boolean; onSave: (value: number) => void }) {
    const [value, setValue] = useState(task.budget);
    useEffect(() => setValue(task.budget), [task.budget]);
    return (
        <>
            <InputNumber
                size="small"
                aria-label="本次任务积分上限"
                min={1}
                max={2147483647}
                precision={0}
                value={value}
                onChange={(v) => {
                    if (v !== null) setValue(v);
                }}
            />
            <Button size="small" disabled={disabled} onClick={() => onSave(value)}>
                保存预算
            </Button>
        </>
    );
}
