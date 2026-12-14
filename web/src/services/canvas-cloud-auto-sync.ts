import type { CanvasCloudSummary, CanvasCloudSyncBlockedReason } from "@/types/canvas-cloud-sync";

export type CanvasCloudRetryCandidate = CanvasCloudSummary & { localProjectId: string; snapshotVersion: string };
export type CanvasCloudRetryBudget = { attempts: number; startedAt: number; nextAt?: number };
type RetryEntry = { candidate: CanvasCloudRetryCandidate; attempts: number; due: number; startedAt?: number };
type RetryRuntime = {
    readCandidates: () => CanvasCloudRetryCandidate[];
    retry: (candidate: CanvasCloudRetryCandidate) => Promise<unknown>;
    isOnline: () => boolean;
    now: () => number;
    random: () => number;
    setTimer: (run: () => void, milliseconds: number) => number;
    clearTimer: (timer: number) => void;
    readBudget?: (candidate: CanvasCloudRetryCandidate) => Promise<CanvasCloudRetryBudget | null | undefined>;
    writeBudget?: (candidate: CanvasCloudRetryCandidate, budget: CanvasCloudRetryBudget) => Promise<unknown>;
};

// Retry a failed save with the original 5/15/30 second backoff, then keep retrying every
// two minutes for as long as the candidate stays safe. Only pending saves are tracked;
// the existing durable ledger and coordinator still own payloads and request IDs.
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000];
const LOW_FREQUENCY_RETRY_DELAY_MS = 120_000;
/**
 * Blocked reasons that may still be retried automatically: an unknown write outcome (the
 * request may have landed) and a temporary remote or transport failure. Every other
 * reason, including REMOTE_REQUEST_FAILED, is never retried without a new user signal.
 */
const TRANSIENT_BLOCKED_REASONS = new Set<CanvasCloudSyncBlockedReason>(["OUTCOME_UNKNOWN", "REMOTE_TEMPORARY"]);

export function canvasCloudRetryBudgetKey(candidate: CanvasCloudRetryCandidate) {
    return JSON.stringify([candidate.userId, candidate.localProjectId, candidate.cloudProjectId || "", candidate.revision || "", candidate.snapshotVersion]);
}

export function createCanvasCloudAutoSync(runtime: RetryRuntime) {
    const entries = new Map<string, RetryEntry>();
    let timer: number | undefined;
    let running = false;
    let stopped = false;
    const key = canvasCloudRetryBudgetKey;
    const delay = (attempts: number) => (attempts >= RETRY_DELAYS_MS.length ? LOW_FREQUENCY_RETRY_DELAY_MS : RETRY_DELAYS_MS[attempts]) * (1 + runtime.random() * 0.15);
    // A pass that sent no request waits one full interval before re-reading the durable
    // budget, so unreadable or rejected budget storage can never spin at zero delay.
    const defer = (entry: RetryEntry) => { entry.due = runtime.now() + delay(entry.attempts); };
    const eligible = (candidate: CanvasCloudRetryCandidate) => candidate.state === "pending" || candidate.state === "syncing"
        || (candidate.state === "blocked" && candidate.blockedReason !== undefined && TRANSIENT_BLOCKED_REASONS.has(candidate.blockedReason));

    function refresh(immediate = false) {
        if (stopped) return;
        const candidates = runtime.readCandidates().filter(eligible);
        const currentKeys = new Set(candidates.map(key));
        for (const id of entries.keys()) if (!currentKeys.has(id)) entries.delete(id);
        for (const candidate of candidates) {
            const id = key(candidate);
            const entry = entries.get(id);
            if (entry) {
                entry.candidate = candidate;
            } else {
                entries.set(id, { candidate, attempts: 0, due: runtime.now() + (immediate ? 0 : delay(0)) });
            }
        }
        schedule();
    }

    function schedule() {
        if (timer !== undefined) runtime.clearTimer(timer);
        timer = undefined;
        if (stopped || running || !runtime.isOnline() || !entries.size) return;
        const due = Math.min(...Array.from(entries.values(), (entry) => entry.due));
        if (!Number.isFinite(due)) return;
        timer = runtime.setTimer(() => { timer = undefined; void run(); }, Math.max(0, due - runtime.now()));
    }

    /**
     * Persists one reserved interval for a record that carries no usable nextAt. The
     * reservation must become durable: waiting only in memory re-reads the same record on
     * every pass and would never retry. The stored shape only accepts an increased attempt
     * count, so the reservation counts as one attempt although it sends no request, and a
     * rejected write keeps the previous count.
     */
    async function reserveNextInterval(entry: RetryEntry, startedAt: number) {
        entry.startedAt = startedAt;
        entry.attempts += 1;
        const nextAt = runtime.now() + delay(entry.attempts);
        const accepted = await runtime.writeBudget?.(entry.candidate, { attempts: entry.attempts, startedAt, nextAt });
        if (accepted === false) { entry.attempts -= 1; defer(entry); return false; }
        entry.due = nextAt;
        return false;
    }

    /**
     * Applies the durable budget. The rate limit lives in storage, so a reload, a focus
     * event or a reconnect cannot refill the first attempts or forget how many already
     * happened. Returns false while the recorded next attempt is still ahead, or when a
     * durable interval had to be reserved first.
     */
    async function applyDurableBudget(entry: RetryEntry, saved: CanvasCloudRetryBudget, now: number) {
        const usable = Number.isSafeInteger(saved.attempts) && saved.attempts >= 0 && Number.isFinite(saved.startedAt);
        if (!usable) {
            // Damaged budget data: reserve one low frequency interval instead of replaying a
            // burst, and let that reservation replace the damaged record.
            entry.attempts = Math.max(entry.attempts, RETRY_DELAYS_MS.length);
            return runtime.writeBudget ? reserveNextInterval(entry, now) : true;
        }
        entry.attempts = Math.max(entry.attempts, saved.attempts);
        entry.startedAt = saved.startedAt;
        const nextAt = saved.nextAt;
        if (nextAt !== undefined && Number.isFinite(nextAt)) {
            if (nextAt <= now) return true;
            entry.due = nextAt;
            return false;
        }
        // A record written before the rate limit existed carries no nextAt: reserve one
        // durable interval now, so the following pass can actually retry.
        if (entry.attempts > 0) return runtime.writeBudget ? reserveNextInterval(entry, saved.startedAt) : true;
        return true;
    }

    async function run() {
        if (stopped || running || !runtime.isOnline()) return;
        // Re-read after the timer: logout, local conflicts and deletion can all
        // invalidate a scheduled candidate without another timer being necessary.
        refresh();
        if (timer !== undefined) runtime.clearTimer(timer);
        timer = undefined;
        const entry = Array.from(entries.values()).find((item) => item.due <= runtime.now());
        if (!entry) { schedule(); return; }
        running = true;
        let attempted = false;
        let deferred = false;
        try {
            const saved = await runtime.readBudget?.(entry.candidate);
            if (saved && !(await applyDurableBudget(entry, saved, runtime.now()))) return;
            if (stopped || !runtime.isOnline() || !runtime.readCandidates().some(candidate => key(candidate) === key(entry.candidate) && eligible(candidate))) return;
            entry.startedAt ??= runtime.now();
            entry.attempts += 1;
            const accepted = await runtime.writeBudget?.(entry.candidate, { attempts: entry.attempts, startedAt: entry.startedAt, nextAt: runtime.now() + delay(entry.attempts) });
            // A rejected write means another page owns a newer budget for this snapshot;
            // re-read it later instead of sending this page's request.
            if (accepted === false) { entry.attempts -= 1; deferred = true; return; }
            attempted = true;
            await runtime.retry(entry.candidate);
        } catch {
            // An unreadable or rejected budget, or a failed candidate read, must not stop
            // this snapshot permanently: keep the attempt count and re-read it after one
            // interval. The local-save owner exposes disk/conflict failures, so a failed
            // attempt must not erase that state or become an unhandled rejection.
            deferred = true;
        } finally {
            running = false;
            if ((attempted || deferred) && entries.get(key(entry.candidate)) === entry) defer(entry);
            refresh();
        }
    }

    return {
        refresh: () => refresh(),
        wake: () => refresh(true),
        stop: () => {
            stopped = true;
            if (timer !== undefined) runtime.clearTimer(timer);
            timer = undefined;
            entries.clear();
        },
    };
}
