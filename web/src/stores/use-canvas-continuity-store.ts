import { create } from "zustand";

import type { CloudCanvasGenerationContinuity, CloudCanvasGenerationRecord } from "@/lib/canvas/canvas-cloud-continuity";
import { getCanvasGenerationContinuity, getCanvasGenerationResults } from "@/services/api/canvas-generation-results";
import type { GenerationHistoryKind } from "@/types/generation-history";

export type CanvasContinuityLoadState = {
    status: "idle" | "loading" | "ready" | "error";
    hasLoaded: boolean;
    generation: number;
    projectRevision?: string;
    historyRepairPending: boolean;
    tasks: CloudCanvasGenerationContinuity["tasks"];
    history: CloudCanvasGenerationContinuity["history"];
    error?: string;
};
export type CanvasCloudNodeHistoryState = {
    status: "idle" | "loading" | "ready" | "error";
    hasLoaded: boolean;
    complete: boolean;
    historyRepairPending: boolean;
    refreshKey?: string;
    records: CloudCanvasGenerationRecord[];
    nextCursor?: string;
    error?: string;
};

type CanvasContinuityStore = {
    continuity: Record<string, CanvasContinuityLoadState>;
    nodeHistory: Record<string, CanvasCloudNodeHistoryState>;
    loadContinuity: (accountId: string, projectId: string, signal?: AbortSignal) => Promise<CanvasContinuityLoadState>;
    loadNodeHistory: (accountId: string, projectId: string, nodeId: string, options?: { append?: boolean; refresh?: boolean; refreshKey?: string; limit?: number; signal?: AbortSignal }) => Promise<CanvasCloudNodeHistoryState>;
};

type ContinuityRefreshDocument = {
    visibilityState: string;
    addEventListener(type: "visibilitychange", listener: () => void): void;
    removeEventListener(type: "visibilitychange", listener: () => void): void;
};
type ContinuityRefreshWindow = {
    addEventListener(type: "online", listener: () => void): void;
    removeEventListener(type: "online", listener: () => void): void;
};

export type CanvasContinuityRefreshOptions = {
    accountId: string;
    projectId: string;
    intervalMs?: number;
    document?: ContinuityRefreshDocument;
    window?: ContinuityRefreshWindow;
    loadContinuity?: (accountId: string, projectId: string) => Promise<unknown>;
    setTimeout?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
    clearTimeout?: (timer: ReturnType<typeof setTimeout>) => void;
};

export type CanvasContinuityRefreshStop = (() => void) & { refresh: () => void };

const continuityGenerations = new Map<string, number>();
const historyGenerations = new Map<string, number>();
const emptyContinuity = (): CanvasContinuityLoadState => ({ status: "idle", hasLoaded: false, generation: 0, historyRepairPending: false, tasks: [], history: [] });
const emptyNodeHistory = (): CanvasCloudNodeHistoryState => ({ status: "idle", hasLoaded: false, complete: false, historyRepairPending: false, records: [] });

export const useCanvasContinuityStore = create<CanvasContinuityStore>((set, get) => ({
    continuity: {},
    nodeHistory: {},
    loadContinuity: async (accountId, projectId, signal) => {
        const key = canvasContinuityKey(accountId, projectId);
        const generation = nextGeneration(continuityGenerations, key);
        set((state) => ({ continuity: { ...state.continuity, [key]: { ...(state.continuity[key] || emptyContinuity()), status: "loading", error: undefined } } }));
        try {
            const result = await getCanvasGenerationContinuity(projectId, signal);
            const ready: CanvasContinuityLoadState = { status: "ready", hasLoaded: true, generation: (get().continuity[key]?.generation || 0) + 1, ...result };
            if (continuityGenerations.get(key) === generation) set((state) => ({ continuity: { ...state.continuity, [key]: ready } }));
            return ready;
        } catch (error) {
            if (continuityGenerations.get(key) === generation) {
                const failed: CanvasContinuityLoadState = signal?.aborted
                    ? { ...(get().continuity[key] || emptyContinuity()), status: "idle", error: undefined }
                    : { ...(get().continuity[key] || emptyContinuity()), status: "error", error: error instanceof Error ? error.message : "云端任务核查失败" };
                set((state) => ({ continuity: { ...state.continuity, [key]: failed } }));
            }
            throw error;
        }
    },
    loadNodeHistory: async (accountId, projectId, nodeId, options = {}) => {
        const key = canvasCloudNodeHistoryKey(accountId, projectId, nodeId);
        const current = get().nodeHistory[key] || emptyNodeHistory();
        const refresh = options.refresh === true;
        const append = !refresh && options.append === true && Boolean(current.nextCursor);
        const generation = nextGeneration(historyGenerations, key);
        set((state) => ({ nodeHistory: { ...state.nodeHistory, [key]: { ...current, status: "loading", error: undefined } } }));
        try {
            const page = await getCanvasGenerationResults(projectId, { nodeId, limit: options.limit, ...(append ? { cursor: current.nextCursor } : {}), signal: options.signal });
            const ready: CanvasCloudNodeHistoryState = {
                status: "ready",
                hasLoaded: true,
                complete: !page.nextCursor,
                historyRepairPending: Boolean(page.historyRepairPending),
                ...(options.refreshKey ? { refreshKey: options.refreshKey } : current.refreshKey ? { refreshKey: current.refreshKey } : {}),
                records: append || (refresh && page.nextCursor) ? mergeCloudRecordPages(current.records, page.records) : page.records,
                ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
            };
            if (historyGenerations.get(key) === generation) set((state) => ({ nodeHistory: { ...state.nodeHistory, [key]: ready } }));
            return ready;
        } catch (error) {
            if (historyGenerations.get(key) === generation) {
                const failed: CanvasCloudNodeHistoryState = options.signal?.aborted ? { ...current, status: "idle", error: undefined } : { ...current, status: "error", error: error instanceof Error ? error.message : "云端生成记录读取失败" };
                set((state) => ({ nodeHistory: { ...state.nodeHistory, [key]: failed } }));
            }
            throw error;
        }
    },
}));

export function canvasContinuityKey(accountId: string, projectId: string) {
    return JSON.stringify([accountId, projectId]);
}
export function canvasCloudNodeHistoryKey(accountId: string, projectId: string, nodeId: string) {
    return JSON.stringify([accountId, projectId, nodeId]);
}
export function canvasCloudHistoryCount(state: CanvasContinuityLoadState | undefined, nodeId: string, kind: GenerationHistoryKind) {
    if (!state?.hasLoaded) return undefined;
    return state.history.find((item) => item.nodeId === nodeId && item.kind === kind)?.count || 0;
}

export function startCanvasContinuityRefresh(options: CanvasContinuityRefreshOptions): CanvasContinuityRefreshStop {
    const documentTarget = options.document || (typeof document === "undefined" ? undefined : document);
    if (!documentTarget) return Object.assign(() => undefined, { refresh: () => undefined });
    const windowTarget = options.window || (typeof window === "undefined" ? undefined : window);
    const intervalMs = Math.max(1000, options.intervalMs || 15_000);
    const load = options.loadContinuity || ((accountId: string, projectId: string) => useCanvasContinuityStore.getState().loadContinuity(accountId, projectId));
    const scheduleTimer = options.setTimeout || setTimeout;
    const clearTimer = options.clearTimeout || clearTimeout;
    let disposed = false;
    let running = false;
    let permissionRefused = false;
    let rerunReason: "explicit" | "visible" | "online" | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const clearScheduledRefresh = () => {
        if (timer === undefined) return;
        clearTimer(timer);
        timer = undefined;
    };
    const schedule = () => {
        clearScheduledRefresh();
        if (disposed || permissionRefused || documentTarget.visibilityState !== "visible") return;
        timer = scheduleTimer(() => {
            timer = undefined;
            requestRefresh("timer");
        }, intervalMs);
    };
    const requestRefresh = (reason: "timer" | "explicit" | "visible" | "online") => {
        if (disposed || documentTarget.visibilityState !== "visible") return;
        if (permissionRefused && reason !== "explicit" && reason !== "visible") return;
        if (reason === "explicit" || reason === "visible") permissionRefused = false;
        clearScheduledRefresh();
        if (running) {
            if (reason === "explicit" || reason === "visible" && rerunReason !== "explicit") rerunReason = reason;
            else if (reason === "online" && !rerunReason) rerunReason = reason;
            return;
        }
        running = true;
        let request: Promise<unknown>;
        try {
            request = load(options.accountId, options.projectId);
        } catch (error) {
            request = Promise.reject(error);
        }
        void Promise.resolve(request)
            .catch((error: unknown) => {
                const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
                if (status === 401 || status === 403) permissionRefused = true;
            })
            .finally(() => {
                running = false;
                if (rerunReason) {
                    const pending = rerunReason;
                    rerunReason = undefined;
                    requestRefresh(pending);
                    if (running) return;
                }
                schedule();
            });
    };
    const refresh = () => requestRefresh("explicit");
    const onVisibilityChange = () => {
        clearScheduledRefresh();
        if (documentTarget.visibilityState === "visible") requestRefresh("visible");
    };
    const onOnline = () => requestRefresh("online");

    documentTarget.addEventListener("visibilitychange", onVisibilityChange);
    windowTarget?.addEventListener("online", onOnline);
    requestRefresh("timer");
    return Object.assign(
        () => {
            disposed = true;
            clearScheduledRefresh();
            documentTarget.removeEventListener("visibilitychange", onVisibilityChange);
            windowTarget?.removeEventListener("online", onOnline);
        },
        { refresh },
    );
}
function nextGeneration(generations: Map<string, number>, key: string) {
    const value = (generations.get(key) || 0) + 1;
    generations.set(key, value);
    return value;
}
function mergeCloudRecordPages(first: readonly CloudCanvasGenerationRecord[], second: readonly CloudCanvasGenerationRecord[]) {
    const records = new Map(first.map((record) => [record.id, record]));
    second.forEach((record) => records.set(record.id, record));
    return [...records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
