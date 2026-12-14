import { canvasHistoryRecoveryStorage } from "@/services/canvas-cloud-recovery-storage";

type Attempt = { checkedAt?: number; attempts: number; startedAt: number; nextAt: number; state: "running" | "retry" | "blocked" | "exhausted" | "done"; code?: string; pausedAt?: number; policyVersion?: string; permissionRecoveryToken?: string; legacyStrandedRecovered?: boolean; claimVersion?: number };
type Storage = { getItem<T>(key: string): Promise<T | null>; setItem<T>(key: string, value: T): Promise<unknown>; updateItem<T>(key: string, update: (current: T | null) => T): Promise<T> };
type ClaimOptions = { inspectBlocked?: boolean; policyVersion?: string; revalidateBlockedCodes?: readonly string[]; permissionRecoveryToken?: string; revalidatePermissionCodes?: readonly string[]; resumeLegacyStranded?: boolean; manual?: boolean };
const delays = [5_000, 15_000, 30_000];
export const CANVAS_HISTORY_RECOVERY_WINDOW_MS = 120_000;

export function canRetryCanvasHistoryFailure(code: string) {
    // A read-only verification that finds no cloud registration is not a
    // permanent failure: the ordinary pass can still register the record inside
    // this same bounded budget. Blocking the key here would strand that
    // registration until someone cleared local storage by hand.
    return ["CANVAS_MEDIA_UPLOAD_IN_PROGRESS", "CANVAS_MEDIA_GONE", "CANVAS_GENERATION_MEDIA_UNAVAILABLE", "REMOTE_REQUEST_FAILED", "HISTORY_REQUEST_TIMEOUT", "HISTORY_INSPECTION_TIMEOUT", "HISTORY_LOCAL_WRITE_FAILED", "CANVAS_GENERATION_HISTORY_REPAIR_PENDING", "CANVAS_GENERATION_RESULT_INTERNAL", "HISTORY_REGISTRATION_REQUIRED", "HTTP_408", "HTTP_429", "HTTP_500", "HTTP_502", "HTTP_503", "HTTP_504"].includes(code);
}

export function canvasHistoryFailureCode(error: unknown) {
    if (error && typeof error === "object") {
        const value = error as { code?: unknown; status?: unknown; name?: unknown };
        // HTTP transport failures may carry a provider-specific code. Their status
        // remains the reliable retry signal; deterministic 4xx retain the safe code.
        if (typeof value.status === "number" && [401, 408, 429, 500, 502, 503, 504].includes(value.status)) return `HTTP_${value.status}`;
        if (value.name === "MediaInspectionTimeoutError") return "HISTORY_INSPECTION_TIMEOUT";
        if (value.name === "MediaInspectionUnavailableError") return "HISTORY_INSPECTION_UNAVAILABLE";
        if (typeof value.code === "string") return /^[A-Z][A-Z0-9_]{0,79}$/.test(value.code) ? value.code : "HISTORY_RECOVERY_INTERNAL";
        if (typeof value.status === "number") return `HTTP_${value.status}`;
        if (value.name === "TypeError") return "REMOTE_REQUEST_FAILED";
    }
    return "HISTORY_RECOVERY_INTERNAL";
}

// Callers serialize an identity's operations. Reserve before I/O so a reload cannot reset it.
export function createCanvasHistoryRecoveryBudget(storage: Storage = canvasHistoryRecoveryStorage, now = Date.now) {
    const read = async (key: string): Promise<Attempt | null> => {
        const value = await storage.getItem<Attempt>(key);
        if (!value) return null;
        if (!Number.isSafeInteger(value.attempts) || value.attempts < 1 || value.attempts > 4 || !Number.isFinite(value.startedAt) || !Number.isFinite(value.nextAt) || !["running", "retry", "blocked", "exhausted", "done"].includes(value.state) || (value.policyVersion !== undefined && (typeof value.policyVersion !== "string" || !value.policyVersion)) || (value.permissionRecoveryToken !== undefined && (typeof value.permissionRecoveryToken !== "string" || !value.permissionRecoveryToken)) || (value.legacyStrandedRecovered !== undefined && typeof value.legacyStrandedRecovered !== "boolean") || (value.claimVersion !== undefined && (!Number.isSafeInteger(value.claimVersion) || value.claimVersion < 1))) throw new Error("历史恢复状态无效，请检查本机存储");
        if (value.pausedAt !== undefined && (!Number.isFinite(value.pausedAt) || value.pausedAt < value.startedAt || value.state !== "running")) throw new Error("历史恢复暂停状态无效，请检查本机存储");
        return value;
    };
    return {
        read,
        async reopenUnconfirmedCompletion(key: string, claimVersion?: number) {
            await storage.updateItem<Attempt | null>(key, previous => {
                if (!previous || previous.state !== "done" || previous.claimVersion !== claimVersion) return previous;
                // Completion can outlive its local confirmation (for example an
                // older tab writes back an old index). Preserve attempts: repeated
                // loss cannot create unlimited network verification cycles.
                return { ...previous, state: previous.attempts >= 4 ? "exhausted" : "retry",
                    startedAt: now(), nextAt: now(), checkedAt: now(), code: "HISTORY_LOCAL_WRITE_FAILED" };
            });
        },
        async pause(key: string, pausedAt = now(), claimVersion?: number) {
            await storage.updateItem<Attempt | null>(key, previous => {
                if (!previous || previous.state !== "running" || previous.pausedAt !== undefined || (claimVersion !== undefined && previous.claimVersion !== claimVersion)) return previous;
                const at = Math.max(previous.startedAt, Math.min(pausedAt, now()));
                if (at - previous.startedAt >= CANVAS_HISTORY_RECOVERY_WINDOW_MS) return { ...previous, state: "exhausted", code: previous.code || "HISTORY_REQUEST_TIMEOUT" };
                return { ...previous, pausedAt: at };
            });
        },
        async claim(key: string, options: ClaimOptions = {}) {
            let known = await read(key);
            // Older interrupted claims could exhaust without recording a cause.
            // Repair only that residue; keep recovery explicit and bounded.
            if (known?.state === "exhausted" && known.code === undefined) {
                await storage.updateItem<Attempt | null>(key, previous => previous?.state === "exhausted" && previous.code === undefined
                    ? { ...previous, code: "HISTORY_REQUEST_TIMEOUT" } : previous);
                known = await read(key);
            }
            // Older versions classified a temporary upload claim, or a read-only
            // verification that only found the registration missing, as
            // permanent. Only those impossible-under-current-policy blocks get a
            // fresh cycle: subsequent failures become retry/exhausted, so reload
            // cannot refill them.
            const resumeBlocked = known?.state === "blocked"
                && (known.code === "CANVAS_MEDIA_UPLOAD_IN_PROGRESS" || known.code === "HISTORY_REGISTRATION_REQUIRED");
            const inspectBlocked = known?.state === "blocked" && options.manual === true && options.inspectBlocked === true;
            const canRestartManually = (known?.state === "exhausted" || (known?.state === "blocked" && known.code === "HISTORY_INSPECTION_UNAVAILABLE"))
                && options.manual === true
                && (canRetryCanvasHistoryFailure(known.code || "") || known.code === "HISTORY_INSPECTION_UNAVAILABLE")
                && (known.code === "HISTORY_INSPECTION_UNAVAILABLE" || now() >= known.nextAt);
            const canRestartPermissionManually = known?.state === "blocked"
                && known.attempts >= 4
                && options.manual === true
                && options.permissionRecoveryToken !== undefined
                && known.permissionRecoveryToken !== options.permissionRecoveryToken
                && options.revalidatePermissionCodes?.includes(known.code || "") === true;
            const canRevalidate = known?.state === "blocked"
                && known.policyVersion !== options.policyVersion
                && options.policyVersion !== undefined
                && options.revalidateBlockedCodes?.includes(known.code || "") === true;
            const canRevalidatePermission = known?.state === "blocked"
                && known.attempts < 4
                && options.permissionRecoveryToken !== undefined
                && known.permissionRecoveryToken !== options.permissionRecoveryToken
                && options.revalidatePermissionCodes?.includes(known.code || "") === true;
            if (known && !resumeBlocked && !inspectBlocked && !canRevalidate && !canRevalidatePermission && !canRestartManually && !canRestartPermissionManually
                && (["blocked", "exhausted", "done"].includes(known.state) || (known.pausedAt === undefined && now() < known.nextAt && now() - known.startedAt < CANVAS_HISTORY_RECOVERY_WINDOW_MS))) return false;
            let claimed = false;
            await storage.updateItem<Attempt>(key, previous => {
                if (previous) {
                    const resumeBlocked = previous.state === "blocked"
                        && (previous.code === "CANVAS_MEDIA_UPLOAD_IN_PROGRESS" || previous.code === "HISTORY_REGISTRATION_REQUIRED");
                    const inspect = previous.state === "blocked" && options.manual === true && options.inspectBlocked === true;
                    const restartManually = (previous.state === "exhausted" || (previous.state === "blocked" && previous.code === "HISTORY_INSPECTION_UNAVAILABLE"))
                        && options.manual === true
                        && (canRetryCanvasHistoryFailure(previous.code || "") || previous.code === "HISTORY_INSPECTION_UNAVAILABLE")
                        && (previous.code === "HISTORY_INSPECTION_UNAVAILABLE" || now() >= previous.nextAt);
                    const restartPermissionManually = previous.state === "blocked"
                        && previous.attempts >= 4
                        && options.manual === true
                        && options.permissionRecoveryToken !== undefined
                        && previous.permissionRecoveryToken !== options.permissionRecoveryToken
                        && options.revalidatePermissionCodes?.includes(previous.code || "") === true;
                    const revalidate = previous.state === "blocked"
                        && previous.policyVersion !== options.policyVersion
                        && options.policyVersion !== undefined
                        && options.revalidateBlockedCodes?.includes(previous.code || "") === true;
                    const revalidatePermission = previous.state === "blocked"
                        && previous.attempts < 4
                        && options.permissionRecoveryToken !== undefined
                        && previous.permissionRecoveryToken !== options.permissionRecoveryToken
                        && options.revalidatePermissionCodes?.includes(previous.code || "") === true;
                    const resumeLegacyStranded = previous.state === "running"
                        && previous.pausedAt === undefined
                        && previous.code === undefined
                        && previous.attempts < 4
                        && previous.legacyStrandedRecovered !== true
                        && options.resumeLegacyStranded === true
                        && now() - previous.startedAt >= CANVAS_HISTORY_RECOVERY_WINDOW_MS;
                    if (resumeLegacyStranded) {
                        claimed = true;
                        return {
                            ...previous,
                            attempts: previous.attempts + 1,
                            startedAt: now(),
                            nextAt: now() + 30_000,
                            state: "running",
                            legacyStrandedRecovered: true,
                            claimVersion: (previous.claimVersion || previous.attempts) + 1,
                            ...(options.permissionRecoveryToken ? { permissionRecoveryToken: options.permissionRecoveryToken } : {}),
                        };
                    }
                    if (revalidatePermission) {
                        claimed = true;
                        return {
                            attempts: previous.attempts + 1,
                            startedAt: now(),
                            nextAt: now() + 30_000,
                            state: "running",
                            claimVersion: (previous.claimVersion || previous.attempts) + 1,
                            ...(previous.policyVersion ? { policyVersion: previous.policyVersion } : {}),
                            permissionRecoveryToken: options.permissionRecoveryToken!,
                            ...(previous.legacyStrandedRecovered ? { legacyStrandedRecovered: true } : {}),
                        };
                    }
                    if (resumeBlocked || inspect || restartManually || restartPermissionManually || revalidate) previous = {
                        attempts: 1,
                        startedAt: now(),
                        nextAt: now() + 30_000,
                        state: "running",
                        claimVersion: (previous.claimVersion || previous.attempts) + 1,
                        ...(options.policyVersion ? { policyVersion: options.policyVersion } : previous.policyVersion ? { policyVersion: previous.policyVersion } : {}),
                        ...(options.permissionRecoveryToken ? { permissionRecoveryToken: options.permissionRecoveryToken } : previous.permissionRecoveryToken ? { permissionRecoveryToken: previous.permissionRecoveryToken } : {}),
                        ...(previous.legacyStrandedRecovered ? { legacyStrandedRecovered: true } : {}),
                    };
                    if (["blocked", "exhausted", "done"].includes(previous.state)) return previous;
                    if (resumeBlocked || inspect || restartManually || restartPermissionManually || revalidate) {
                        claimed = true;
                        return previous;
                    }
                    if (previous.pausedAt !== undefined) {
                        // Explicit cancellation excludes time away, not work
                        // already spent. Resuming continues the same attempt;
                        // a new claim version still fences its late result.
                        const { pausedAt, ...active } = previous;
                        previous = { ...active, startedAt: active.startedAt + Math.max(0, now() - pausedAt), nextAt: now() };
                        claimed = true;
                        return {
                            ...previous,
                            state: "running",
                            nextAt: now() + 30_000,
                            claimVersion: (previous.claimVersion || previous.attempts) + 1,
                            ...(options.permissionRecoveryToken ? { permissionRecoveryToken: options.permissionRecoveryToken } : {}),
                        };
                    }
                    if (previous.attempts >= 4 || now() - previous.startedAt >= CANVAS_HISTORY_RECOVERY_WINDOW_MS) return { ...previous, state: "exhausted", code: previous.code || "HISTORY_REQUEST_TIMEOUT" };
                    if (now() < previous.nextAt) return previous;
                }
                claimed = true;
                return { attempts: (previous?.attempts || 0) + 1, startedAt: previous?.startedAt ?? now(), nextAt: now() + 30_000, state: "running", claimVersion: (previous?.claimVersion || previous?.attempts || 0) + 1, ...(options.policyVersion ? { policyVersion: options.policyVersion } : previous?.policyVersion ? { policyVersion: previous.policyVersion } : {}), ...(options.permissionRecoveryToken ? { permissionRecoveryToken: options.permissionRecoveryToken } : previous?.permissionRecoveryToken ? { permissionRecoveryToken: previous.permissionRecoveryToken } : {}), ...(previous?.legacyStrandedRecovered ? { legacyStrandedRecovered: true } : {}) };
            });
            return claimed;
        },
        async fail(key: string, code: string, claimVersion?: number) {
            await storage.updateItem<Attempt | null>(key, previous => {
                if (!previous || (claimVersion !== undefined && previous.claimVersion !== claimVersion)) return previous;
                const exhausted = previous.attempts >= 4 || now() - previous.startedAt >= CANVAS_HISTORY_RECOVERY_WINDOW_MS;
                return { ...previous, checkedAt: now(), code, state: !canRetryCanvasHistoryFailure(code) ? "blocked" : exhausted ? "exhausted" : "retry", nextAt: Math.min(previous.startedAt + CANVAS_HISTORY_RECOVERY_WINDOW_MS, now() + (delays[previous.attempts - 1] ?? 0)) };
            });
        },
        async succeed(key: string, claimVersion?: number) {
            await storage.updateItem<Attempt | null>(key, previous => previous && (claimVersion === undefined || previous.claimVersion === claimVersion) ? { ...previous, state: "done", code: undefined } : previous);
        },
    };
}
