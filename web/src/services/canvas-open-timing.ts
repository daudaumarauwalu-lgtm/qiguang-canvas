import type { CanvasDiagnosticInput } from "./canvas-change-diagnostics";
import type { CanvasStorageObservation } from "@/stores/canvas/use-canvas-store";

type CanvasStorageMeasurement = CanvasStorageObservation & { count: number };
export type CanvasOpenStart = { at: number; timeOrigin: number; source: "list"; storage?: CanvasStorageMeasurement[] };
export type CanvasOpenMilestone = "route_ready" | "local_ready" | "account_ready" | "editor_owned" | "document_ready" | "editable";

/** At most twelve aggregates. Stage timings overlap; lock hold includes read/parse. */
export function createCanvasOpenStorageTiming(initial: CanvasStorageMeasurement[] = []) {
    const samples = new Map<string, CanvasStorageMeasurement>();
    const observe = (sample: CanvasStorageObservation, count = 1) => {
        if (!/^(store|lookup|open_check)_(read|parse|lock_wait|lock_hold)$/.test(sample.stage)
            || !Number.isFinite(sample.durationMs) || sample.durationMs < 0 || !Number.isSafeInteger(count) || count < 1) return;
        const previous = samples.get(sample.stage);
        samples.set(sample.stage, { stage: sample.stage, durationMs: Math.min(86_400_000, (previous?.durationMs || 0) + sample.durationMs), count: Math.min(1_000_000, (previous?.count || 0) + count) });
    };
    for (const sample of initial.slice(0, 12)) observe(sample, sample.count);
    return { observe, snapshot: () => [...samples.values()].map(sample => ({ ...sample, durationMs: Math.round(sample.durationMs) })) };
}

/** Milestones are elapsed time since entry, not independent intervals to add up. */
export function createCanvasOpenTiming(options: {
    start: number;
    source: "list" | "reload" | "direct" | "navigation";
    scope: string;
    now: () => number;
    report: (input: CanvasDiagnosticInput) => unknown;
    storage?: CanvasStorageMeasurement[];
    onFinish?: () => void;
}) {
    const milestones = new Map<CanvasOpenMilestone, number>();
    let finished = false;
    let background = false;
    let identity: { localProjectId: string; projectId: string; ownerId: string } | undefined;
    const elapsed = () => Math.max(0, Math.round(options.now() - options.start));
    const storage = createCanvasOpenStorageTiming(options.storage);
    return {
        observeStorage(sample: CanvasStorageObservation) { if (!finished) storage.observe(sample); },
        bind(value: NonNullable<typeof identity>) {
            // An observation belongs to its first cloud identity, never a later account.
            if (!identity) identity = value;
        },
        mark(stage: CanvasOpenMilestone) {
            if (!finished && !milestones.has(stage)) milestones.set(stage, elapsed());
        },
        hidden() { background = true; },
        finish(result: "READY" | "LEFT_BEFORE_READY") {
            if (finished) return;
            finished = true;
            try { options.onFinish?.(); } catch { /* Observers cannot affect readiness. */ }
            if (!identity) return; // Anonymous/unresolved projects have no cloud log target.
            const rows = [...milestones, ["total", elapsed()] as const];
            for (const [stage, durationMs] of rows) {
                try {
                    // Fire-and-forget through the existing bounded diagnostic queue.
                    // No logging promise participates in the editor's readiness.
                    void Promise.resolve(options.report({
                        ...identity, category: "display", event: "canvas_open_timing",
                        stage, durationMs, scope: options.scope, sourceKind: options.source,
                        code: background ? `${result}_BACKGROUND` : result,
                        outcome: result === "READY" ? "completed" : "failed",
                    })).catch(() => undefined);
                } catch { /* Observation must never interrupt editing. */ }
            }
            for (const sample of storage.snapshot()) {
                try {
                    void Promise.resolve(options.report({ ...identity, ...sample, category: "display", event: "canvas_open_storage",
                        scope: options.scope, sourceKind: options.source, outcome: result === "READY" ? "completed" : "failed" })).catch(() => undefined);
                } catch { /* Observation must never interrupt editing. */ }
            }
        },
    };
}

export function canvasOpenStart(options: {
    intent?: CanvasOpenStart;
    pushed: boolean;
    firstDocument: boolean;
    navigationType?: string;
    timeOrigin: number;
    now: number;
}): { start: number; source: "list" | "reload" | "direct" | "navigation"; storage?: CanvasStorageMeasurement[] } {
    const intent = options.intent;
    // History state survives reload/back; only a fresh same-document push can use it.
    if (options.pushed && intent?.source === "list" && intent.timeOrigin === options.timeOrigin
        && Number.isFinite(intent.at) && intent.at >= 0 && intent.at <= options.now) {
        return { start: intent.at, source: "list", storage: intent.storage };
    }
    if (options.firstDocument) return { start: 0, source: options.navigationType === "reload" ? "reload" : "direct" };
    return { start: options.now, source: "navigation" };
}
