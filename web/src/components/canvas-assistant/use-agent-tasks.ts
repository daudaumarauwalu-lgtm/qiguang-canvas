import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { agentCanvasSnapshot, tasksOnCanvas, localAgentVersion, type AgentCanvas } from './agent-canvas-versions';
import { readGenerationTaskList, updateGenerationTask, invalidateAgentUsage } from "@/services/api/platform-assistant-agent";
import { useUserStore } from "@/stores/use-user-store";
export type Step = {
    id: string;
    title: string;
    kind: "image" | "video";
    status: string;
    attempt: number;
    nodeId: string;
    error?: string;
    canRetain?: boolean;
    canFocus?: boolean;
    prompt?: string;
    spent?: number;
    settling?: boolean;
    adoptedTaskId?: string | null;
    usedBy?: string[];
    referenceVersions?: { stepKey: string; title: string; taskId: string; version: number }[];
    versions?: { attempt: number; taskId: string; prompt?: string; reason?: string; adjustment?: string; checkReason?: string; inspected?: boolean; needsImprovement?: boolean; spent: number; settling: boolean; available: boolean; removed?: boolean; adopted: boolean }[];
    quoteHash?: string;
    quote?: { totalCredits: number; selection: { displayName: string; callCardLabel?: string; providerVersion?: string }; prompt: string; parameters: Record<string, unknown>; references: { imageId?: string; stepKey?: string }[] };
};
export type Task = { id: string; messageId?: string; title: string; status: string; runStatus?: string; pausedCheckpoint?: boolean; budget: number; spent: number; reserved: number; credits?: { dialogue: number; models: number }; creditsFinal?: boolean; steps: Step[] };
export function useAgentTasks({ projectId, threadId, open, busy, activityKey, readOnly, canvas }: { projectId?: string; threadId?: string; open: boolean; busy: boolean; activityKey?: string; readOnly: boolean; canvas?: AgentCanvas }) {
    const accountId = useUserStore((state) => state.user?.id);
    const [tasks, setTasks] = useState<Task[]>([]),
        [error, setError] = useState(""),
        [working, setWorking] = useState(""),
        [retry, setRetry] = useState(0);
    const pausing = useRef(false);
    const latest = useRef(tasks);
    latest.current = tasks;
    useSyncExternalStore(useCallback(listener => open && canvas ? canvas.subscribe(listener) : () => {}, [open, canvas]),
        useCallback(() => canvas ? agentCanvasSnapshot(tasks, canvas.read()) + JSON.stringify(canvas.adoption()) : '', [tasks, canvas]));
    const epoch = useRef(0);
    useEffect(() => {
        epoch.current++;
        setTasks([]);
        setWorking("");
    }, [projectId, threadId, accountId]);
    const url = projectId ? `/api/canvas-assistant/projects/${encodeURIComponent(projectId)}/generation` : "";
    const refresh = useCallback(
        async (signal?: AbortSignal) => {
            const result = await readGenerationTaskList<Task>(url, threadId || "", signal);
            if (useUserStore.getState().user?.id !== accountId) throw new Error("登录账号已改变");
            return result.tasks;
        },
        [url, threadId, accountId],
    );
    useEffect(() => {
        setError("");
        if (!open || !url || !threadId) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        async function poll() {
            try {
                const next = await refresh(controller.signal);
                if (controller.signal.aborted) return;
                if (latest.current.some((task) => next.find((t) => t.id === task.id)?.spent !== task.spent)) invalidateAgentUsage();
                setTasks(next);
                setError("");
                if (
                    busy ||
                    next.some(
                        (task) =>
                            (task.status === "active" && ["queued", "running"].includes(task.runStatus || "")) ||
                            task.steps.some(
                                (step, index) =>
                                    ["submitting", "running", "checking"].includes(step.status) ||
                                    (task.status === "active" && ["draft", "ready"].includes(step.status) && task.steps.slice(0, index).every((prior) => ["completed", "cancelled"].includes(prior.status))),
                            ),
                    )
                )
                    timer = setTimeout(() => void poll(), 2500);
            } catch (e) {
                if (!controller.signal.aborted) {
                    setError(e instanceof Error ? e.message : "任务状态读取失败");
                    // A transient network failure must not freeze the task card until completion.
                    timer = setTimeout(() => void poll(), 5000);
                }
            }
        }
        void poll();
        return () => {
            controller.abort();
            if (timer) clearTimeout(timer);
        };
    }, [url, threadId, open, busy, activityKey, retry, refresh]);
    async function act(body: Record<string, unknown>) {
        const controlOnly = body.action === 'pause' || body.action === 'stop';
        if (readOnly || (working && !controlOnly) || (controlOnly && pausing.current)) return;
        const trackWorking = !controlOnly || !working;
        if (controlOnly) pausing.current = true;
        if (!['adopt', 'pause', 'stop'].includes(String(body.action)) && canvas?.blocked()) { setError(canvas.blocked()!); return; }
        const current = epoch.current;
        if (trackWorking) setWorking(String(body.stepId || body.taskId));
        setError("");
        try {
            if (body.action === 'adopt' && canvas) {
                const step = latest.current.flatMap(task => task.steps).find(step => step.id === body.stepId);
                if (!step || !localAgentVersion(canvas.read().find(node => node.id === step.nodeId), String(body.generationTaskId)).present)
                    throw new Error('此版本已从画布移除，请先恢复结果');
                await canvas.adopt(step.nodeId, String(body.generationTaskId), () => updateGenerationTask(url, body, AbortSignal.timeout(30_000)));
                if (current === epoch.current) setTasks(previous => previous.map(task => ({ ...task, steps: task.steps.map(item => item.id === step.id
                    ? { ...item, adoptedTaskId: String(body.generationTaskId), versions: item.versions?.map(version => ({ ...version, adopted: version.taskId === body.generationTaskId })) } : item) })));
            } else await updateGenerationTask(url, body);
            if (current === epoch.current) setRetry((value) => value + 1);
        } catch (e) {
            if (current === epoch.current) setError(e instanceof Error ? e.message : "任务操作失败");
        } finally {
            if (controlOnly) pausing.current = false;
            if (trackWorking && current === epoch.current) setWorking("");
        }
    }
    async function pauseRunning() {
        const current=epoch.current;
        if(readOnly)return;
        try {
            const next = await refresh();
            if(current!==epoch.current)return;
            const task = next.find(item => item.status === "active" && ["queued", "running"].includes(item.runStatus || ""));
            if (task) await act({action:"pause", taskId:task.id});
            else setRetry(value => value + 1);
        } catch (e) { if(current===epoch.current)setError(e instanceof Error ? e.message : "任务状态读取失败"); }
    }
    return { tasks: canvas ? tasksOnCanvas(tasks, canvas.read()) : tasks, adoption: canvas?.adoption(), error, working, act, pauseRunning, retry: () => setRetry((value) => value + 1) };
}

// Derive the one composer action from persisted task state and the draft.
export function taskComposerAction(task: Task | undefined, hasDraft: boolean): "stop" | "resume" | "send" {
    if (!task || ["completed", "stopped"].includes(task.status)) return "send";
    if (task.steps.some((step) => ["blocked", "failed"].includes(step.status))) return "send";
    const interrupted = task.status === "paused" || task.pausedCheckpoint || task.steps.some((step) => ["paused", "unknown", "blocked", "failed"].includes(step.status));
    if (interrupted) return hasDraft ? "send" : "resume";
    if (["queued", "running"].includes(task.runStatus || "") || task.steps.some((step) => ["draft", "ready", "submitting", "running", "checking"].includes(step.status))) return "stop";
    return "send";
}
