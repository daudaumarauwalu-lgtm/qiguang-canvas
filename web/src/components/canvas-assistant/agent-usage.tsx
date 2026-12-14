import { SettingsHelp } from "@/components/settings-help";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useUserStore } from "@/stores/use-user-store";
import { readAgentUsage, type AgentUsage as Usage } from "@/services/api/platform-assistant-agent";
import { agentUsageSeries } from "./agent-usage-data";
import styles from "./agent-settings.module.css";
export function AgentUsage() {
    const accountId = useUserStore((state) => state.user?.id);
    const [data, setData] = useState<Usage>(),
        [error, setError] = useState(""),
        [retry, setRetry] = useState(0);
    const [scope, setScope] = useState<"total" | "agent">("agent"),
        [view, setView] = useState<"daily" | "weekly" | "cumulative">("daily");
    useEffect(() => {
        let current = true;
        setData(undefined);
        setError("");
        if (accountId)
            void readAgentUsage(accountId, retry > 0).then(
                (value) => {
                    if (current) setData(value);
                },
                (e) => {
                    if (current) setError(e.message);
                },
            );
        return () => {
            current = false;
        };
    }, [accountId, retry]);
    const series = useMemo(() => (data ? agentUsageSeries(data, scope) : undefined), [data, scope]);
    if (!accountId) return <p>请登录后查看用量。</p>;
    if (error)
        return (
            <p role="alert">
                {error} <button onClick={() => setRetry((value) => value + 1)}>重新读取</button>
            </p>
        );
    if (!data || data.accountId !== accountId || !series)
        return (
            <div className={styles.skeleton} aria-label="正在汇总最近十二个月用量">
                <i />
                <i />
                <i />
            </div>
        );
    const summary = [
        [series.total, "总消耗积分"],
        [series.peak, "单日峰值"],
        [Number(series.weeklyAverage.toFixed(1)), "周均消耗积分"],
        [series.active, "活跃天数"],
        [series.longest, "最长连续活跃天数"],
    ] as const;
    const months = [...new Set(series.days.map((day) => day.day.slice(0, 7)))];
    const min = Math.min(0, ...series.days.map((day) => day.sum)),
        max = Math.max(1, ...series.days.map((day) => day.sum));
    const baseline = 150 - ((0 - min) / (max - min)) * 140;
    const points = series.days.map((day, index) => `${(index * 1000) / Math.max(1, series.days.length - 1)},${150 - ((day.sum - min) / (max - min)) * 140}`).join(" ");
    return (
        <div className={styles.usage} data-canvas-shortcuts-ignore>
            <div className={styles.heading}>
                <h2>积分用量<SettingsHelp text="按北京时间统计已结算消费，已关联退款计回原消费日期；旧记录中无法关联的退款按退款日抵扣，负数表示当日净退回积分。Agent 用量包含有来源记录的对话、搜索、检查和生成，是总用量的一部分；历史未标记记录仅计入总用量。" /></h2>
                <p className={styles.hint}>
                    {data.start} 至 {data.end} · 最近十二个月
                </p>
            </div>
            <div className={styles.switches}>
                {(["total", "agent"] as const).map((value) => (
                    <button key={value} aria-pressed={scope === value} onClick={() => setScope(value)}>
                        {value === "total" ? "总用量" : "Agent 用量"}
                    </button>
                ))}
            </div>
            <div className={styles.stats}>
                {summary.map(([value, label]) => (
                    <div key={label}>
                        <strong>{value.toLocaleString()}</strong>
                        <span>{label}</span>
                    </div>
                ))}
            </div>
            <div className={styles.chart}>
                <div className={styles.chartHeader}>
                    <strong>积分活动</strong>
                    <div className={styles.switches}>
                        {(["daily", "weekly", "cumulative"] as const).map((value, index) => (
                            <button key={value} aria-pressed={view === value} onClick={() => setView(value)}>
                                {["每日", "每周", "累计"][index]}
                            </button>
                        ))}
                    </div>
                </div>
                {view === "daily" && (
                    <div className={styles.grid}>
                        {Array.from({ length: series.offset }, (_, i) => (
                            <span key={`blank-${i}`} />
                        ))}
                        {series.days.map((day) => (
                            <div
                                key={day.day}
                                tabIndex={0}
                                className={styles.cell}
                                title={`${day.day}：${day.value.toLocaleString()} 积分`}
                                aria-label={`${day.day}：${day.value} 积分`}
                                style={{ "--level": day.value ? Math.max(0.2, Math.abs(day.value) / Math.max(1, series.peak)) : 0 } as CSSProperties}
                            />
                        ))}
                    </div>
                )}
                {view === "weekly" && (
                    <div className={styles.weekly}>
                        {series.weeks.map((week) => (
                            <div
                                key={week.day}
                                tabIndex={0}
                                className={styles.bar}
                                style={{ height: `${(100 * Math.abs(week.value)) / Math.max(1, ...series.weeks.map((w) => Math.abs(w.value)))}%` }}
                                title={`${week.day} 至 ${week.end}：${week.value.toLocaleString()} 积分`}
                            />
                        ))}
                    </div>
                )}
                {view === "cumulative" && (
                    <svg className={styles.line} viewBox="0 0 1000 160" preserveAspectRatio="none" role="img" aria-label={`累计 ${series.total} 积分`}>
                        <polygon points={`0,${baseline} ${points} 1000,${baseline}`} fill="#38bdf833" />
                        <polyline points={points} stroke="#38bdf8" strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke" />
                        {series.days.map((day, index) => (
                            <rect key={day.day} x={(index * 1000) / series.days.length} y="0" width={1000 / series.days.length} height="160" fill="transparent">
                                <title>
                                    {day.day}：当日 {day.value}，累计 {day.sum} 积分
                                </title>
                            </rect>
                        ))}
                    </svg>
                )}
                <div className={styles.months}>
                    {months.map((month) => (
                        <span key={month}>{Number(month.slice(5))}月</span>
                    ))}
                </div>
            </div>

        </div>
    );
}
