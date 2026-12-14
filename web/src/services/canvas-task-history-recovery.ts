import { canvasHistoryRecoveryStorage } from "@/services/canvas-cloud-recovery-storage";
import { runCanvasHistoryDelivery } from "@/services/canvas-history-sync-runner";
import { createCanvasHistoryRecoveryBudget } from "@/services/canvas-history-recovery-budget";

type Delivery = (signal: AbortSignal) => Promise<void>;
const running = new Map<string, Promise<void>>();

export function requireCanvasHistoryRecord<T>(record: T | null): T {
    if (record === null) throw Object.assign(new Error("本机历史保存失败"), { code: "HISTORY_LOCAL_WRITE_FAILED" });
    return record;
}

function waitUntil(at: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, Math.max(0, at - Date.now()));
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
    });
}

// Status observation owns only GETs. Normal pending responses do not spend the
// delivery budget. Keep the terminal response through delivery retries, even if
// the server removes that task from its next continuity summary.
export function recoverCanvasTaskHistory(key: string, signal: AbortSignal, observationWindowMs: number, observe: (signal: AbortSignal) => Promise<Delivery | null>, completed = false, permissionRecoveryToken?: string) {
    const active = running.get(key);
    if (active) return active;
    const execute = async () => {
        const budget = createCanvasHistoryRecoveryBudget();
        let delivered = await budget.read(key);
        if (delivered?.state === "done") return;
        const observationKey = `${key}:observation`;
        let enteredCompleted = false;
        let reopenDelivery = false;
        const state = await canvasHistoryRecoveryStorage.updateItem<{ startedAt: number; nextAt: number; completed?: boolean; deliveryReopened?: boolean }>(observationKey,
            previous => {
                let next = previous || { startedAt: Date.now(), nextAt: Date.now() };
                if (completed && !previous?.completed) {
                    enteredCompleted = true;
                    next = { ...next, startedAt: Date.now(), nextAt: Date.now(), completed: true };
                }
                if (completed && delivered?.state === "exhausted" && !next.deliveryReopened) {
                    reopenDelivery = true;
                    next = { ...next, startedAt: Date.now(), nextAt: Date.now(), completed: true, deliveryReopened: true };
                }
                return next;
            });
        if (reopenDelivery) {
            await canvasHistoryRecoveryStorage.setItem(key, null);
            delivered = null;
        }
        if (delivered && ["blocked", "exhausted"].includes(delivered.state)) throw Object.assign(new Error("历史恢复已暂停"), { code: delivered.code });
        if (enteredCompleted || reopenDelivery) await canvasHistoryRecoveryStorage.setItem(`${observationKey}:read`, null);
        let delivery: Delivery | null = null;
        let nextAt = state.nextAt;
        while (!signal.aborted && Date.now() - state.startedAt < observationWindowMs) {
            await waitUntil(nextAt, signal);
            if (Date.now() - state.startedAt >= observationWindowMs) return;
            if (typeof document !== "undefined" && (document.visibilityState !== "visible" || !navigator.onLine)) {
                await waitUntil(Date.now() + 15_000, signal);
                continue;
            }
            // Only a successful status read resets transport failures. Reloads,
            // visibility changes and continuity refreshes retain the same key.
            const readKey = `${observationKey}:read`;
            const retryAt = await runCanvasHistoryDelivery(readKey, signal, async readSignal => { delivery = await observe(readSignal); }, { permissionRecoveryToken });
            if (retryAt !== undefined) { await waitUntil(retryAt, signal); continue; }
            if (delivery) break;
            nextAt = Date.now() + 15_000;
            await canvasHistoryRecoveryStorage.setItem(observationKey, { ...state, nextAt });
            await canvasHistoryRecoveryStorage.setItem(readKey, null);
        }
        if (!delivery || signal.aborted) return;
        for (;;) {
            if (typeof document !== "undefined" && (document.visibilityState !== "visible" || !navigator.onLine)) {
                await waitUntil(Date.now() + 15_000, signal);
                continue;
            }
            const retryAt = await runCanvasHistoryDelivery(key, signal, delivery, { permissionRecoveryToken });
            if (retryAt === undefined || signal.aborted) return;
            await waitUntil(retryAt, signal);
        }
    };
    const operation = execute().finally(() => running.delete(key));
    running.set(key, operation);
    return operation;
}
