import { useEffect, useState } from "react";
import type { AssistantExecution, AssistantProgress } from "@/lib/assistant-execution";
import styles from "./assistant.module.css";
const labels = { director: "准备导演执行", handbook: "查询目标模型能力", search: "搜索外部资料" };
function duration(ms: number) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
}

export function AssistantExecutionDetails({ execution, progress }: { execution?: AssistantExecution; progress?: AssistantProgress }) {
    const [now, setNow] = useState(Date.now),
        [expanded, setExpanded] = useState(Boolean(progress));
    const writing = progress?.phase === "writing" || progress?.phase === "settling";
    useEffect(() => {
        if (writing || execution) setExpanded(false);
    }, [writing, execution]);
    useEffect(() => {
        if (!progress || execution) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [Boolean(progress), execution]);
    const value = execution || progress;
    if (!value) return null;
    const end = execution?.finishedAt || now;
    const phase = progress ? { accepted: "正在接收请求", analyzing: "正在分析", writing: "正在撰写回答", settling: "正在结算积分", recovering: "正在查询原回答" }[progress.phase] : "分析与执行已结束";
    return (
        <details data-assistant-execution className={styles.execution} open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
            <summary>
                {execution ? "分析与执行" : progress?.slow ? "模型响应较慢，仍在等待结果" : phase} · 用时 {duration(end - value.startedAt)}
            </summary>
            <div className={styles.executionSteps}>
                <p>{execution ? "分析与执行已结束" : phase}</p>
                {value.steps.map((step, index) => (
                    <p key={index}>
                        {labels[step.kind]} · {step.status === "running" ? "进行中" : step.status === "completed" ? "已完成" : "未完成"}
                        {step.finishedAt !== undefined ? ` · ${duration(step.finishedAt - step.startedAt)}` : ""}
                    </p>
                ))}
            </div>
        </details>
    );
}
