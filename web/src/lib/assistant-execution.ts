export type AssistantStepKind = "director" | "handbook" | "search";
export type AssistantExecution = { startedAt: number; finishedAt: number; analysisFinishedAt?: number; steps: { kind: AssistantStepKind; startedAt: number; finishedAt?: number; status: "running" | "completed" | "failed" }[] };
export type AssistantPublicEvent =
    | { type: 'wait'; slow: boolean }
    | { type: "phase"; phase: "accepted" | "analyzing" | "writing" | "settling"; at: number }
    | { type: "step"; kind: AssistantStepKind; status: "running" | "completed" | "failed"; at: number }
    | { type: "text"; text: string }
    | { type: "reset" };
export type AssistantProgress = { slow?: boolean; startedAt: number; phase: "accepted" | "analyzing" | "writing" | "settling" | "recovering"; text: string; steps: AssistantExecution["steps"] };
const timestamp = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000;
export function isAssistantExecution(v: unknown): v is AssistantExecution {
    if (!v || typeof v !== "object") return false;
    const x = v as AssistantExecution;
    return (
        timestamp(x.startedAt) &&
        timestamp(x.finishedAt) &&
        x.finishedAt >= x.startedAt &&
        (x.analysisFinishedAt === undefined || timestamp(x.analysisFinishedAt)) &&
        Array.isArray(x.steps) &&
        x.steps.every((s) => s && ["director", "handbook", "search"].includes(s.kind) && ["running", "completed", "failed"].includes(s.status) && timestamp(s.startedAt) && (s.finishedAt === undefined || timestamp(s.finishedAt)))
    );
}
export function applyAssistantProgress(current: AssistantProgress, event: AssistantPublicEvent): AssistantProgress {
    if (event.type === 'wait') return { ...current, slow: event.slow };
    if (event.type === "text") return { ...current, text: current.text + event.text };
    if (event.type === "reset") return { ...current, text: "" };
    if (event.type === "phase") return { ...current, phase: event.phase, ...(event.phase === "accepted" ? { startedAt: event.at } : {}) };
    const steps = current.steps.map((s) => ({ ...s }));
    if (event.status === "running") steps.push({ kind: event.kind, status: event.status, startedAt: event.at });
    else {
        const step = [...steps].reverse().find((s) => s.kind === event.kind && s.status === "running");
        if (step) {
            step.status = event.status;
            step.finishedAt = event.at;
        }
    }
    return { ...current, steps };
}
