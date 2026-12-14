import type { AgentUsage } from "@/services/api/platform-assistant-agent";
export function agentUsageSeries(data: AgentUsage, scope: "total" | "agent") {
    const values = new Map(data.days.map((day) => [day.day, day[scope]]));
    const days: { day: string; value: number; sum: number }[] = [];
    let total = 0,
        peak = 0,
        active = 0,
        streak = 0,
        longest = 0;
    for (let date = new Date(`${data.start}T00:00:00Z`); date.toISOString().slice(0, 10) <= data.end; date.setUTCDate(date.getUTCDate() + 1)) {
        const day = date.toISOString().slice(0, 10),
            value = values.get(day) || 0;
        total += value;
        peak = Math.max(peak, value);
        if (value > 0) {
            active++;
            streak++;
            longest = Math.max(longest, streak);
        } else streak = 0;
        days.push({ day, value, sum: total });
    }
    const offset = (new Date(`${data.start}T00:00:00Z`).getUTCDay() + 6) % 7;
    const weeks: { day: string; end: string; value: number }[] = [];
    days.forEach((day, index) => {
        const i = Math.floor((index + offset) / 7);
        weeks[i] ??= { day: day.day, end: day.day, value: 0 };
        weeks[i].value += day.value;
        weeks[i].end = day.day;
    });
    return { days, weeks, offset, total, peak, active, longest, weeklyAverage: total / (days.length / 7) };
}
