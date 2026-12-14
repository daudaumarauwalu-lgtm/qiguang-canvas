import { canvasDatabaseName } from "#canvas-database-scope";
import localforage from "localforage";

import { createAtomicLocalStore } from "@/lib/atomic-local-store";
import { randomId } from "@/lib/utils";
import { reportCanvasProjectChange } from "@/services/api/canvas-project-changes";
import { clearCanvasChangeContext, peekCanvasChangeContext } from "@/services/canvas-project-persistence";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import {
    canvasChangeDiagnosticEntryLimit,
    sanitizeCanvasDiagnostic,
    type CanvasDiagnostic,
    type CanvasChangeContext,
    type CanvasChangeDiagnosticReport,
    type CanvasChangeDiagnosticSource,
    type CanvasChangeOutcome,
} from "@/types/canvas-change-records";

export type CanvasChangeDiagnosticStatus = { pending: number; blocked: number; dropped: number };

export type CanvasChangeDiagnosticStorage = {
    getItem<T>(key: string): Promise<T | null>;
    updateItem<T>(key: string, update: (current: T | null) => T): Promise<T>;
};

export type CanvasChangeDiagnosticInput = {
    /** 云端项目编号：上报路径用它，本地项目编号不能替代。 */
    projectId: string;
    /** 本地项目编号：只用于读取本机待保存来源批次。 */
    localProjectId?: string;
    /** 观察这条事实时的账号身份；补报时不再按当前会话重新解析。 */
    ownerId?: string;
    source: CanvasChangeDiagnosticSource;
    outcome: CanvasChangeOutcome;
    observedAt?: string;
    baseRevision?: string;
    revision?: string;
    addedNodeIds?: readonly string[];
    removedNodeIds?: readonly string[];
    context?: CanvasChangeContext;
    diagnostic?: CanvasDiagnostic;
};

export type CanvasChangeAdoptionInput = {
    /** 云端项目编号：上报路径用它。 */
    projectId: string;
    localProjectId?: string;
    /** 接纳开始时的账号身份，中途切号也不改归属。 */
    ownerId?: string;
    outcome: CanvasChangeOutcome;
    baseRevision?: string;
    revision?: string;
    beforeNodeIds: readonly string[];
    /** 接纳完成时才知道实际差异；开始与失败不猜增删编号。 */
    afterNodeIds?: readonly string[];
};

export type CanvasChangeDiagnosticsDependencies = {
    storage: CanvasChangeDiagnosticStorage;
    report: (projectId: string, report: CanvasChangeDiagnosticReport) => Promise<void>;
    accountId: () => string | undefined;
    /** 按本地项目编号读取待保存来源批次；上报路径使用云端项目编号。 */
    readContext?: (localProjectId: string) => CanvasChangeContext | undefined;
    makeId: () => string;
    now?: () => number;
};

type StoredReport = { userId: string; projectId: string; report: CanvasChangeDiagnosticReport; attempts: number; sealed?: boolean; nextAt?: number; paused?: boolean; pauseStatus?: number };
type StoredState = { entries: StoredReport[]; dropped: number; authPaused?: boolean; loss?: { count: number; projectId: string } };

const STORAGE_PREFIX = "canvas-change-diagnostics:v1:";
/** 每次补报最多发送的条数，避免一次联网把积压全部重放。 */
const DELIVERY_ROUND_LIMIT = 20;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const COALESCE_MS = 30_000;

/** 只有确定未落地的保存结果才自报为失败；OUTCOME_UNKNOWN 等未知结果不做结论。 */
const DEFINITE_SAVE_FAILURES = new Set<string>([
    "REMOTE_REQUEST_FAILED",
    "REQUEST_TOO_LARGE",
    "CANVAS_INCOMPATIBLE",
    "MEDIA_UNREADABLE",
    "MEDIA_CONTENT_INVALID",
    "MEDIA_UPLOAD_TOO_LARGE",
    "MEDIA_PROJECT_QUOTA_EXCEEDED",
    "ACCOUNT_STORAGE_QUOTA_EXCEEDED",
    "REMOTE_INVALID",
    "AUTH_REQUIRED",
    "AUTH_BLOCKED",
    "EDITOR_REQUIRED",
]);

export function canvasSaveFailureSource(summary: { state?: string; blockedReason?: string; mediaOnlyFailure?: true }): CanvasChangeDiagnosticSource | undefined {
    if (summary.state === "conflict") return "save_conflict";
    if (summary.state === "blocked" && !summary.mediaOnlyFailure && summary.blockedReason && DEFINITE_SAVE_FAILURES.has(summary.blockedReason)) return "save_failed";
    return undefined;
}

/**
 * 有界、持久、只自报事实的本机诊断缓存。它不拥有保存队列，也不触发任何业务保存或任务重发：
 * 唯一网络出口是 /changes；临时失败按原身份退避补报，权限失败等待已有页面唤醒。
 */
export function createCanvasChangeDiagnostics(dependencies: CanvasChangeDiagnosticsDependencies) {
    const states = new Map<string, string>();
    let flushing: Promise<{ delivered: number; failed: number; skipped: number }> | undefined;
    let scheduled = false;
    let deliveryTimer: ReturnType<typeof setTimeout> | undefined;
    let reportArrivedDuringDelivery = false;
    const volatileDropped = new Map<string, number>();
    const volatileProject = new Map<string, string>();
    const now = dependencies.now || Date.now;
    const prune = (state: StoredState): StoredState => {
        const entries = state.entries.filter(entry => !entry.report.observedAt || now() - Date.parse(entry.report.observedAt) < RETENTION_MS);
        const removed = state.entries.filter(entry => !entries.includes(entry));
        return noteLoss({ ...state, entries }, removed.length, removed[0]?.projectId);
    };
    function noteLoss(state: StoredState, count: number, projectId?: string): StoredState {
        if (!count || !projectId) return state;
        return { ...state, dropped: state.dropped + count, loss: { count: (state.loss?.count || 0) + count, projectId: state.loss?.projectId || projectId } };
    }
    /** Cache writes stay ordered with each other and with the delivery that reads them. */
    let writes: Promise<unknown> = Promise.resolve();

    const storageKey = () => {
        const accountId = dependencies.accountId();
        return accountId ? `${STORAGE_PREFIX}${accountId}` : undefined;
    };

    function write<T>(task: () => Promise<T>): Promise<T> {
        const next = writes.then(task, task);
        writes = next.catch(() => undefined);
        return next;
    }

    function update(key: string | undefined, mutate: (state: StoredState) => StoredState) {
        return write(async () => {
            if (!key) return undefined;
            return dependencies.storage.updateItem<StoredState>(key, (current) => mutate(prune(current || { entries: [], dropped: 0 })));
        });
    }

    function report(input: CanvasChangeDiagnosticInput) {
        const eventId = dependencies.makeId();
        const report: CanvasChangeDiagnosticReport = {
            eventId,
            source: input.source,
            outcome: input.outcome,
            // 优先保留生产者记录的发生时间；缓冲、重试及服务器收到时间不改写它。
            observedAt: input.observedAt || new Date(now()).toISOString(),
            ...(input.diagnostic ? { diagnostic: sanitizeCanvasDiagnostic(input.diagnostic) } : {}),
            ...(input.baseRevision ? { baseRevision: input.baseRevision } : {}),
            ...(input.revision ? { revision: input.revision } : {}),
            ...(input.addedNodeIds?.length ? { addedNodeIds: [...input.addedNodeIds] } : {}),
            ...(input.removedNodeIds?.length ? { removedNodeIds: [...input.removedNodeIds] } : {}),
            ...(() => {
                const context = input.context || (input.localProjectId ? dependencies.readContext?.(input.localProjectId) : undefined);
                return context ? { context } : {};
            })(),
        };
        // 账号与云端项目编号在报告这一刻固定：补报时不再按当前会话重新解析身份。
        const accountId = input.ownerId || dependencies.accountId();
        if (!accountId) return eventId;
        const key = `${STORAGE_PREFIX}${accountId}`;
        // 缓存写入不能影响业务结果；本机存储不可用时只放弃这条自报。
        void update(key, (state) => {
            // Only unsent payloads may coalesce: after the first delivery attempt the
            // server might have accepted this eventId, so its content is immutable.
            const signature = (item: CanvasChangeDiagnosticReport) => JSON.stringify({ ...item, eventId: undefined, observedAt: undefined, diagnostic: item.diagnostic ? { ...item.diagnostic, count: undefined, lastObservedAt: undefined } : undefined });
            const duplicate = report.diagnostic && state.entries.find(entry => entry.projectId === input.projectId && !entry.sealed && entry.attempts === 0 && now() - Date.parse(entry.report.observedAt || "") < COALESCE_MS && signature(entry.report) === signature(report));
            if (duplicate?.report.diagnostic) {
                duplicate.report.diagnostic.count = Math.min(1_000_000, (duplicate.report.diagnostic.count || 1) + (report.diagnostic?.count || 1));
                duplicate.report.diagnostic.lastObservedAt = report.observedAt;
                return state;
            }
            const entries = [...state.entries, { userId: accountId, projectId: input.projectId, report, attempts: 0 }];
            let next = state;
            while (entries.length > canvasChangeDiagnosticEntryLimit) {
                // Preserve summary identities too: a previously accepted summary must
                // not be recreated with a new eventId and counted twice after receipt loss.
                // An outage can fill the cache with routine lifecycle reports. Keep
                // the failure that explains it before retaining more normal traffic.
                const routine = entries.findIndex(entry => entry.report.outcome !== "failed" && entry.report.diagnostic?.event !== "diagnostic_loss");
                const candidate = routine >= 0 ? routine : entries.findIndex(entry => entry.report.diagnostic?.event !== "diagnostic_loss");
                const [removed] = entries.splice(candidate < 0 ? entries.length - 1 : candidate, 1);
                next = noteLoss(next, 1, removed.projectId);
            }
            return { ...next, entries };
        }).catch(() => { volatileDropped.set(accountId, (volatileDropped.get(accountId) || 0) + 1); volatileProject.set(accountId, input.projectId); });
        schedule(input.source === "diagnostic" ? 1000 : 0);
        return eventId;
    }

    function reportAdoption(input: CanvasChangeAdoptionInput) {
        const before = new Set(input.beforeNodeIds);
        const after = input.afterNodeIds ? new Set(input.afterNodeIds) : undefined;
        return report({
            projectId: input.projectId,
            localProjectId: input.localProjectId,
            ownerId: input.ownerId,
            source: "cloud_adoption",
            outcome: input.outcome,
            baseRevision: input.baseRevision,
            revision: input.revision,
            // 差异只在接纳这一刻计算一次，不扫描画布也不做逐帧比较。
            ...(input.afterNodeIds && after ? {
                addedNodeIds: input.afterNodeIds.filter((id) => !before.has(id)),
                removedNodeIds: input.beforeNodeIds.filter((id) => !after.has(id)),
            } : {}),
        });
    }

    async function readPruned(key: string) {
        const state = await dependencies.storage.getItem<StoredState>(key);
        return state && prune(state).entries.length !== state.entries.length ? update(key, current => current) : state;
    }

    /** 已有触发（联网、回到页面、面板查询）调用即可补报，无需新增轮询。 */
    function flush(resumePaused: boolean | "auth" = false) {
        if (deliveryTimer !== undefined) { clearTimeout(deliveryTimer); deliveryTimer = undefined; scheduled = false; }
        if (flushing) return flushing;
        // 补报失败只代表这次没送达；本机存储或网络错误绝不能变成未处理的 Promise。
        flushing = deliver(resumePaused)
            .catch(() => ({ delivered: 0, failed: 0, skipped: 0 }))
            .finally(() => {
                flushing = undefined;
                // New events can request an earlier round; each existing failure still
                // respects its persisted nextAt, including after a reload.
                if (reportArrivedDuringDelivery) {
                    reportArrivedDuringDelivery = false;
                    schedule(1000);
                }
            });
        return flushing;
    }

    async function deliver(resumePaused: boolean | "auth") {
        // A report enqueues its cache write before scheduling delivery; wait for it so the
        // round never misses an entry that was just self-reported.
        await writes;
        if (typeof navigator !== "undefined" && navigator.onLine === false) return { delivered: 0, failed: 0, skipped: 0 };
        const accountId = dependencies.accountId();
        const key = accountId ? `${STORAGE_PREFIX}${accountId}` : undefined;
        if (!key) return { delivered: 0, failed: 0, skipped: 0 };
        const volatileCount = volatileDropped.get(accountId!) || 0;
        if (volatileCount) {
            await update(key, current => noteLoss(current, volatileCount, volatileProject.get(accountId!)));
            volatileDropped.set(accountId!, Math.max(0, (volatileDropped.get(accountId!) || 0) - volatileCount));
        }
        let state = await readPruned(key);
        if (state?.authPaused && !resumePaused) return { delivered: 0, failed: 0, skipped: state.entries.length };
        if (state?.authPaused && resumePaused) state = await update(key, current => ({ ...current, authPaused: false }));
        if (state?.loss && state.entries.length < canvasChangeDiagnosticEntryLimit) {
            // The summary shares the existing queue and idempotency protocol. Its scope
            // is explicitly account-wide; the project is only the authorized delivery path.
            state = await update(key, current => {
                if (!current.loss || current.entries.length >= canvasChangeDiagnosticEntryLimit) return current;
                const count = Math.min(1_000_000, current.loss.count);
                const entry: StoredReport = { userId: accountId!, projectId: current.loss.projectId, attempts: 0, report: {
                    eventId: dependencies.makeId(), source: "diagnostic", outcome: "failed", observedAt: new Date(now()).toISOString(),
                    diagnostic: { category: "runtime", event: "diagnostic_loss", stage: "cached_reports", scope: "account", count },
                } };
                return { ...current, loss: current.loss.count > count ? { ...current.loss, count: current.loss.count - count } : undefined, entries: [...current.entries, entry] };
            });
        }
        const entries = state?.entries || [];
        let delivered = 0;
        let failed = 0;
        let skipped = 0;
        for (const entry of entries) {
            // 一轮里成功与失败一起计入上限；失败也要消耗预算，否则一次积压会发出上百个请求。
            if (delivered + failed >= DELIVERY_ROUND_LIMIT) break;
            // A page wake can recover a session, but cannot fix a rejected report.
            // Old paused entries without a status remain available for explicit retry.
            const resumeEntry = resumePaused === true || (resumePaused === "auth" && (entry.pauseStatus === 401 || entry.pauseStatus === 403));
            if ((entry.paused && !resumeEntry) || (entry.nextAt || 0) > now()) { skipped += 1; continue; }
            // 身份切换后不再用当前会话补报上一个账号/上一份身份的事实。
            if (dependencies.accountId() !== accountId || entry.userId !== accountId) break;
            try {
                // Seal and read the latest coalesced value in the same transaction.
                const sealedState = await update(key, current => ({ ...current, entries: current.entries.map(item => item.report.eventId === entry.report.eventId ? { ...item, sealed: true } : item) }));
                const sealed = sealedState?.entries.find(item => item.report.eventId === entry.report.eventId);
                if (!sealed || dependencies.accountId() !== accountId) continue;
                await dependencies.report(sealed.projectId, sealed.report);
                delivered += 1;
                await update(key, (current) => ({ ...current, entries: current.entries.filter((item) => item.report.eventId !== entry.report.eventId) }));
            } catch (error) {
                failed += 1;
                const status = errorStatus(error);
                const paused = status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
                const attempts = entry.attempts + 1;
                const delay = [5000, 15000, 30000][attempts - 1] || 120000;
                await update(key, (current) => ({ ...current, authPaused: status === 401 || status === 403 || current.authPaused, entries: current.entries.map((item) => (item.report.eventId === entry.report.eventId ? { ...item, attempts, paused, pauseStatus: paused ? status : undefined, nextAt: paused ? undefined : now() + delay } : item)) }));
                // 没有状态码说明请求根本没到服务器（离线等），本轮停止，保留次数留给下次触发。
                if (status === undefined || status === 401 || status === 403) break;
            }
        }
        const remaining = await readPruned(key);
        // A pending loss counter is not runnable work while every cache slot is
        // occupied. In particular, permanent 404s must not create a 1-second spin.
        const canEnqueueLoss = remaining?.loss && remaining.entries.length < canvasChangeDiagnosticEntryLimit;
        const nextAt = remaining?.authPaused ? Infinity : remaining?.entries.filter(entry => !entry.paused).reduce((earliest, entry) => Math.min(earliest, entry.nextAt || now() + 1000), canEnqueueLoss ? now() + 1000 : Infinity);
        if (nextAt !== undefined && Number.isFinite(nextAt)) {
            deliveryTimer = setTimeout(() => { deliveryTimer = undefined; void flush(); }, Math.max(1000, nextAt - now()));
            // Browser timers have no unref; local no-network tests must not be held open.
            (deliveryTimer as unknown as { unref?: () => void }).unref?.();
        }
        return { delivered, failed, skipped };
    }

    async function readStatus(): Promise<CanvasChangeDiagnosticStatus> {
        await writes;
        const key = storageKey();
        if (!key) return { pending: 0, blocked: 0, dropped: 0 };
        const state = await readPruned(key);
        const entries = state?.entries || [];
        const blocked = state?.authPaused ? entries.length : entries.filter((entry) => entry.paused).length;
        return { pending: entries.length - blocked, blocked, dropped: (state?.dropped || 0) + (volatileDropped.get(dependencies.accountId() || "") || 0) };
    }

    /** 云端状态只在变化时自报一次，避免同一次失败被反复上报。 */
    function watchSaveStates(projects: readonly { id: string; cloud?: { userId: string; state: string; blockedReason?: string; revision?: string; remoteRevision?: string; cloudProjectId?: string; mediaOnlyFailure?: true } }[], userId: string | undefined) {
        if (!userId) return;
        for (const project of projects) {
            const cloud = project.cloud;
            if (!cloud || cloud.userId !== userId) continue;
            const previous = states.get(project.id);
            const current = cloud.mediaOnlyFailure ? "media_only_failure" : cloud.state;
            states.set(project.id, current);
            // 打开页面时已经存在的状态由它发生时的自报负责，这里只报告本页观察到的变化。
            if (previous === undefined || previous === current) continue;
            const source = canvasSaveFailureSource(cloud);
            if (!source) continue;
            // 上报路径必须用云端项目编号；本地项目编号只用于读取本机来源批次。
            if (!cloud.cloudProjectId) continue;
            report({
                projectId: cloud.cloudProjectId,
                localProjectId: project.id,
                ownerId: userId,
                source,
                outcome: "failed",
                baseRevision: cloud.revision,
                revision: source === "save_conflict" ? cloud.remoteRevision : undefined,
            });
        }
    }

    function schedule(delayMs = 0) {
        if (flushing) { reportArrivedDuringDelivery = true; return; }
        if (scheduled) return;
        if (deliveryTimer !== undefined) { clearTimeout(deliveryTimer); deliveryTimer = undefined; }
        scheduled = true;
        const send = () => {
            scheduled = false;
            deliveryTimer = undefined;
            void flush();
        };
        // One fixed window per burst, never reset by incoming events; this is not
        // polling and cannot postpone delivery indefinitely during active editing.
        if (delayMs) deliveryTimer = setTimeout(send, delayMs);
        else queueMicrotask(send);
    }

    function start() {
        if (typeof window === "undefined" || typeof document === "undefined") return () => undefined;
        const wake = () => { void flush("auth"); };
        const visible = () => { if (document.visibilityState === "visible") wake(); };
        window.addEventListener("online", wake);
        window.addEventListener("focus", wake);
        document.addEventListener("visibilitychange", visible);
        wake();
        return () => {
            if (deliveryTimer !== undefined) { clearTimeout(deliveryTimer); deliveryTimer = undefined; }
            window.removeEventListener("online", wake);
            window.removeEventListener("focus", wake);
            document.removeEventListener("visibilitychange", visible);
        };
    }

    return { report, reportAdoption, flush, readStatus, watchSaveStates, start };
}

function errorStatus(error: unknown) {
    return error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : undefined;
}

const canvasChangeDiagnosticStore = localforage.createInstance({ name: canvasDatabaseName(), storeName: "canvas_change_diagnostics_v1" });
const atomicDiagnosticStorage = createAtomicLocalStore({
    name: () => String(canvasChangeDiagnosticStore.config("name")),
    storeName: () => String(canvasChangeDiagnosticStore.config("storeName")),
    initialize: () => canvasChangeDiagnosticStore.ready(),
});

/** 独立于云同步账本与撤消栈的本机诊断存储。 */
export const canvasChangeDiagnosticStorage: CanvasChangeDiagnosticStorage = {
    getItem: <T>(key: string) => atomicDiagnosticStorage.getItem<T>(key),
    updateItem: <T>(key: string, update: (current: T | null) => T) => atomicDiagnosticStorage.updateItem<T>(key, update),
};

export const canvasChangeDiagnostics = createCanvasChangeDiagnostics({
    storage: canvasChangeDiagnosticStorage,
    accountId: () => {
        const { sessionStatus, user } = useUserStore.getState();
        return sessionStatus === "authenticated" ? user?.id : undefined;
    },
    readContext: (projectId) => peekCanvasChangeContext(projectId),
    report: (projectId, report) => reportCanvasProjectChange(projectId, report),
    makeId: () => randomId(),
});

export function reportCanvasChangeDiagnostic(input: CanvasChangeDiagnosticInput) {
    return canvasChangeDiagnostics.report(input);
}

export type CanvasDiagnosticInput = CanvasDiagnostic & {
    localProjectId?: string;
    projectId?: string;
    ownerId?: string;
    revision?: string;
    outcome?: CanvasChangeOutcome;
    observedAt?: string;
    context?: CanvasChangeContext;
};

let diagnosticSession: { ownerId: string; id: string } | undefined;
function diagnosticBuildId() {
    const version = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
    // The executing Vite bundle hash identifies this frontend, including old open
    // tabs after a release. Only its safe basename leaves the browser, never a URL.
    const script = typeof document !== "undefined" ? document.querySelector<HTMLScriptElement>('script[type="module"][src]') : null;
    const bundle = script?.getAttribute("src")?.match(/(?:^|\/)assets\/(index-[A-Za-z0-9_-]+)\.js(?:\?.*)?$/u)?.[1];
    return bundle ? `${version}:${bundle}` : version;
}

/** Safe producer entry: resolve the original project/account now, never at delivery. */
export function reportCanvasDiagnostic(input: CanvasDiagnosticInput) {
    try {
        const { sessionStatus, user } = useUserStore.getState();
        // A timed-out check retains the previously confirmed owner. Queue its
        // failure locally under that owner; delivery still requires authentication.
        if ((sessionStatus !== "authenticated" && sessionStatus !== "unavailable") || !user?.id) return;
        const cloud = input.localProjectId ? useCanvasStore.getState().projects.find(project => project.id === input.localProjectId)?.cloud : undefined;
        const ownerId = input.ownerId || cloud?.userId;
        const projectId = input.projectId || cloud?.cloudProjectId;
        if (!projectId || ownerId !== user.id || (cloud && (cloud.userId !== ownerId || cloud.cloudProjectId !== projectId))) return;
        if (!diagnosticSession || diagnosticSession.ownerId !== ownerId) diagnosticSession = { ownerId, id: randomId() };
        const diagnostic = sanitizeCanvasDiagnostic({ ...input, sessionId: input.sessionId || diagnosticSession.id, buildId: input.buildId || diagnosticBuildId() });
        if (!diagnostic) return;
        return canvasChangeDiagnostics.report({ projectId, ownerId, localProjectId: input.localProjectId, source: "diagnostic", outcome: input.outcome || "completed", context: input.context, observedAt: input.observedAt, revision: input.revision, diagnostic });
    } catch {
        // Observability cannot fail the business operation it is observing.
        return undefined;
    }
}

/** Error text and stack are deliberately never read; unknown errors still leave a fact. */
export function canvasDiagnosticErrorCode(error: unknown): string {
    if (!error || typeof error !== "object") return "UNKNOWN_ERROR";
    const value = error as { code?: unknown; name?: unknown };
    if (typeof value.code === "string" && ["HISTORY_SOURCE_CHANGED", "HISTORY_IDENTITY_PENDING", "HISTORY_IDENTITY_CONFLICT", "CLOUD_HISTORY_IDENTITY_CONFLICT", "HISTORY_OUTPUT_INVALID", "HISTORY_INDEX_INVALID", "HISTORY_VERSION_UNSUPPORTED"].includes(value.code)) return value.code;
    if ((error as { saveDiagnostic?: { code?: string } }).saveDiagnostic?.code === "CANVAS_FIELD_UNSUPPORTED") return "CANVAS_FIELD_UNSUPPORTED";
    const codes = new Set([...DEFINITE_SAVE_FAILURES, "OUTCOME_UNKNOWN", "REMOTE_TEMPORARY", "CANVAS_EDITOR_LOST", "CANVAS_MERGE_CONFLICT", "CANVAS_MEDIA_INVALID", "CANVAS_MEDIA_REFERENCED", "HISTORY_REQUEST_TIMEOUT", "PLATFORM_RESPONSE_INVALID", "CANVAS_LOCAL_SAVE_CONFLICT", "CANVAS_CLOUD_ADOPTION_REQUIRED", "REFERENCE_PREPARATION_NETWORK", "REFERENCE_PREPARATION_HTTP", "REFERENCE_PREPARATION_INVALID", "REFERENCE_PREPARATION_MISSING", "REFERENCE_PREPARATION_TIMEOUT", "LIGHT_REFERENCE_UNAVAILABLE", "LIGHT_REFERENCE_INPUT_INVALID"]);
    if (typeof value.code === "string" && codes.has(value.code)) return value.code;
    if (["CANVAS_FIELD_UNSUPPORTED", "PLATFORM_RESPONSE_TIMEOUT", "PLATFORM_RESPONSE_ABORTED", "PLATFORM_RESPONSE_INTERRUPTED"].includes(String(value.code))) return value.code as string;
    if (typeof value.code === "string" && ["CANVAS_ORIGINAL_NETWORK", "CANVAS_ORIGINAL_HTTP", "CANVAS_ORIGINAL_INVALID", "CANVAS_ORIGINAL_MISSING", "PLATFORM_GENERATION_PREPARATION_TIMEOUT"].includes(value.code)) return value.code;
    const status = errorStatus(error);
    if (status !== undefined && Number.isInteger(status) && status >= 400 && status <= 599) return `HTTP_${status}`;
    const names: Record<string, string> = { AbortError: "ABORTED", TimeoutError: "TIMEOUT", QuotaExceededError: "LOCAL_STORAGE_QUOTA", TypeError: "TYPE_ERROR", RangeError: "RANGE_ERROR", ReferenceError: "REFERENCE_ERROR", SyntaxError: "SYNTAX_ERROR", SecurityError: "SECURITY_ERROR" };
    return typeof value.name === "string" ? names[value.name] || "UNKNOWN_ERROR" : "UNKNOWN_ERROR";
}

/** Preserve only the bounded transport facts provided by the read boundary. */
export function canvasDiagnosticErrorDetails(error: unknown): Partial<CanvasDiagnostic> {
    const raw = error && typeof error === "object" ? error as Record<string, unknown> : {};
    const code = canvasDiagnosticErrorCode(error);
    // count belongs to repeated diagnostic events; image quantity uses the
    // existing field/actual/unit contract so coalescing cannot change it.
    const imageQuantity = code.startsWith("REFERENCE_PREPARATION_") && typeof raw.count === "number" && Number.isSafeInteger(raw.count) && raw.count >= 0 && raw.count <= 1_000_000
        ? { field: "images", actual: raw.count, unit: "items" } : {};
    const safe = sanitizeCanvasDiagnostic({ category: "media", event: "read_failed", code, status: raw.status, readStage: raw.readStage, sourceKind: raw.sourceKind, nodeId: raw.nodeId, ...imageQuantity,
        ...(code === "LIGHT_REFERENCE_UNAVAILABLE" || code === "LIGHT_REFERENCE_INPUT_INVALID" ? { errorId: raw.requestId, readStage: "server", sourceKind: "cloud" } : {}),
        scope: raw.scope === "ledger_read" || raw.scope === "ledger_write" ? raw.scope : undefined });
    if (!safe) return {};
    const { category: _category, event: _event, ...details } = safe;
    return details;
}

export function reportCanvasCloudAdoption(input: CanvasChangeAdoptionInput) {
    const eventId = canvasChangeDiagnostics.reportAdoption(input);
    // 接纳成功后，被覆盖的本机编辑不再属于这个画布：只结束它未确认的来源批次，
    // 不动文档、不动队列。失败时保留来源，交给下一次保存。
    if (input.outcome === "completed" && input.localProjectId) clearCanvasChangeContext(input.localProjectId);
    return eventId;
}

export function flushCanvasChangeDiagnostics() {
    return canvasChangeDiagnostics.flush(true);
}

/** 面板用：待补报、暂缓与超出上限未保留的条数，明确本机报告是否完整。 */
export function readCanvasChangeDiagnosticStatus() {
    return canvasChangeDiagnostics.readStatus();
}

/** 页面已有唤醒点恢复暂停的补报；临时失败沿原缓存的持久退避继续。 */
export function startCanvasChangeDiagnosticDelivery() {
    return canvasChangeDiagnostics.start();
}

/** 观察云保存状态变化，把本页真实发生的保存失败/版本冲突作为浏览器事实补报。 */
export function startCanvasSaveDiagnosticReporting() {
    const publish = () => {
        const { sessionStatus, user } = useUserStore.getState();
        canvasChangeDiagnostics.watchSaveStates(useCanvasStore.getState().projects, sessionStatus === "authenticated" ? user?.id : undefined);
    };
    publish();
    return useCanvasStore.subscribe(publish);
}
