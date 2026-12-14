import { cloudWorkspaceOwner } from "#canvas-database-scope";
import { useUserStore } from "@/stores/use-user-store";
import { requestCanvasEditorSession, type CanvasEditorAction, type CanvasEditorDecision } from "@/services/api/canvas-editor";
import type { CanvasEditorTiming } from "@/types/canvas-change-records";

type Decision = CanvasEditorDecision;
export type EditorStatus = Decision["state"] | "checking" | "offline" | "error";
export type EditorFailureReason = "network" | "server" | "account" | "access" | "expired";
export type EditorSnapshot = { state: EditorStatus; ownerId?: string; deadline: number; reason?: EditorFailureReason; permissionRecoveryToken?: string };
type Action = CanvasEditorAction;
type EditorCheckDiagnostic = { action: Action; startedAt: number; durationMs: number; remainingMs: number; before: EditorStatus; after: EditorStatus; reason?: EditorFailureReason; editorTiming?: CanvasEditorTiming };
type EditorConnectionDiagnostic = EditorCheckDiagnostic & { outcome: "failed" | "completed"; slow?: boolean; code?: string; status?: number; readStage?: string };
type Runtime = {
    request: (action: Action, id: string, expectedOwnerId?: string) => Promise<Decision>;
    online: () => boolean;
    now: () => number;
    later: (callback: () => void, ms: number) => number;
    cancel: (timer: number) => void;
    id: string;
    permissionRecoveryInstanceId?: string;
    onChange?: () => void;
};

function classifyFailure(error: unknown, online: boolean): { reason: EditorFailureReason; transient: boolean; revoked: boolean } {
    const failure = error && typeof error === "object" ? error as { status?: unknown; code?: unknown } : {};
    if (failure.status === 401) return { reason: "account", transient: false, revoked: true };
    if (failure.status === 403 || failure.status === 404 || failure.code === "CANVAS_EDITOR_LOST") return { reason: "access", transient: false, revoked: true };
    if (!online) return { reason: "network", transient: true, revoked: false };
    if (failure.status === 200 && ["PLATFORM_RESPONSE_TIMEOUT", "PLATFORM_RESPONSE_ABORTED", "PLATFORM_RESPONSE_INTERRUPTED"].includes(String(failure.code)))
        return { reason: "network", transient: true, revoked: false };
    if (typeof failure.status === "number" && failure.status >= 500) return { reason: "server", transient: true, revoked: false };
    if (failure.status === undefined) return { reason: "network", transient: true, revoked: false };
    return { reason: "server", transient: false, revoked: false };
}

// One controller per account/cloud canvas in this page. The server is the
// authority; timers only renew an existing session, never take over silently.
export function createCanvasEditorSession(runtime: Runtime) {
    let snapshot: EditorSnapshot = { state: "checking", deadline: 0 };
    // Bounded, page-local timings for support/performance checks. No document,
    // account or media data; no persistence, network or render subscription.
    const diagnostics: EditorCheckDiagnostic[] = [];
    const diagnosticListeners = new Set<(entry: EditorConnectionDiagnostic) => void>();
    let reportedFailure: string | undefined, failureReportedAt = 0;
    let previousStarted: number | undefined, slowReportedAt = -Infinity;
    const permissionRecoveryInstanceId = runtime.permissionRecoveryInstanceId || crypto.randomUUID();
    let permissionRecoveryGeneration = 0;
    let permissionRecoveryToken: string | undefined;
    const listeners = new Set<() => void>();
    let timer: number | undefined;
    let timerAt = 0;
    let pending: Promise<void> | undefined;
    let pendingAction: Action | undefined;
    let pendingEpoch = 0;
    let takeoverDeadline = 0;
    let prepareHandover: (() => Promise<void>) | undefined;
    let retained = 0, writes = 0, yielding = false, stopped = false, pageSuspended = false, pageEpoch = 0, revoked = false, hasOwned = false, contentReady = false, localContentReady = false;
    // Only continuity of an already accepted, mounted document. This grants
    // no cloud permission and survives reconnect until content is reconciled.
    let localRecovery = false;
    const publish = (next: EditorSnapshot) => {
        // After access pauses, the mounted canvas must re-accept its content
        // before queued cloud writes can resume. Handover still needs to save.
        if (next.state !== "owned" && next.state !== "yielding") contentReady = false;
        if (["held", "lost", "released", "waiting", "yielding"].includes(next.state) || next.reason === "account" || next.reason === "access") {
            localContentReady = false;
            localRecovery = false;
        }
        const changed = snapshot.state !== next.state;
        snapshot = next;
        listeners.forEach((listener) => listener());
        if (changed) runtime.onChange?.();
    };
    const cancelTimer = () => { if (timer !== undefined) runtime.cancel(timer); timer = undefined; timerAt = 0; };
    const verifyExpired = (scheduledAt?: number) => {
        localRecovery = localContentReady && hasOwned && !revoked;
        publish({ ...snapshot, state: "checking", reason: "expired" });
        void check("renew", undefined, scheduledAt);
    };
    const schedule = () => {
        if (stopped || (revoked && snapshot.state !== "waiting") || (!retained && !writes) || ["held", "lost", "released"].includes(snapshot.state)) { cancelTimer(); return; }
        if (snapshot.state === "waiting" && takeoverDeadline && runtime.now() >= takeoverDeadline) {
            cancelTimer();
            publish({ ...snapshot, state: "error", reason: "server" });
            return;
        }
        const delay = snapshot.state === "waiting" ? 1000
            : snapshot.state === "owned" ? Math.max(0, Math.min(5000, snapshot.deadline - runtime.now()))
              : 5000;
        // Saving can request scheduling many times during a gesture. Never let
        // those writes debounce an already scheduled renewal until lease expiry.
        const nextAt = runtime.now() + delay;
        if (timer !== undefined && timerAt <= nextAt) return;
        cancelTimer();
        timerAt = nextAt;
        timer = runtime.later(() => {
            timer = undefined;
            timerAt = 0;
            if (stopped || pageSuspended) return;
            if (snapshot.state === "owned" && snapshot.deadline <= runtime.now()) {
                verifyExpired(nextAt);
                return;
            }
            void check(snapshot.state === "waiting" ? "open" : "renew", undefined, nextAt);
        }, delay);
    };
    const isWritable = () => ["owned", "yielding"].includes(snapshot.state) && runtime.online() && snapshot.deadline > runtime.now();
    async function handover() {
        if (yielding) return;
        yielding = true;
        try {
            await prepareHandover?.();
            await check("renew"); // the requesting page may have canceled while saving
            if (snapshot.state === "yielding") await check("release");
        } catch {
            // The page has persisted its input locally. Do not announce a clean
            // handover when cloud saving failed; the server lease will expire.
        } finally { yielding = false; }
    }
    async function check(action: Action, expectedOwnerId?: string, scheduledAt?: number): Promise<void> {
        if (pending) {
            const active = pending;
            const mustFollow = action === "takeover" || action === "release" || pendingAction === "release" || pendingEpoch !== pageEpoch
                || (action === "open" && pendingAction === "renew" && revoked);
            await active;
            if (!mustFollow) return;
            if (pending) return pending;
            return check(action, expectedOwnerId);
        }
        if (pageSuspended) return;
        if (action === "release" && !yielding && (retained || writes)) return;
        if (action !== "release" && !runtime.online()) { localRecovery = localContentReady && hasOwned && !revoked; publish({ ...snapshot, state: "offline", reason: "network" }); schedule(); return; }
        const started = runtime.now();
        const schedulingTiming: CanvasEditorTiming = {
            ...(scheduledAt === undefined ? {} : { timerDelayMs: Math.max(0, started - scheduledAt) }),
            ...(previousStarted === undefined ? {} : { intervalMs: Math.max(0, started - previousStarted) }),
        };
        let editorTiming = schedulingTiming;
        previousStarted = started;
        const before = snapshot.state;
        const remainingMs = Math.max(0, snapshot.deadline - started);
        let hadValidPermission = snapshot.state === "owned" && !revoked && snapshot.deadline > started;
        // Every renewal entry point must pause a lease that already expired,
        // including foreground/online retries that run before the timer fires.
        if (action === "renew" && snapshot.state === "owned" && snapshot.deadline <= started) {
            localRecovery = localContentReady && hasOwned && !revoked;
            publish({ ...snapshot, state: "checking", reason: "expired" });
        }
        const requestEpoch = pageEpoch;
        pendingAction = action;
        pendingEpoch = requestEpoch;
        let failureDetails: Pick<EditorConnectionDiagnostic, "code" | "status" | "readStage"> | undefined;
        const request = (async () => {
            try {
                let result = await runtime.request(action, runtime.id, expectedOwnerId);
                editorTiming = { ...schedulingTiming, ...result.editorTiming };
                if (pageSuspended || requestEpoch !== pageEpoch) return;
                // Shared membership may have been pruned during an outage. An
                // ordinary v2 open rejoins without taking anyone else's lease;
                // a legacy exclusive holder still returns held. Reconcile the
                // retained document before allowing any queued writes again.
                if (action === "renew" && result.state === "lost" && hasOwned && !revoked && !yielding && !stopped) {
                    hadValidPermission = false;
                    localRecovery = localContentReady;
                    publish({ ...snapshot, state: "checking", reason: "expired" });
                    result = await runtime.request("open", runtime.id);
                    editorTiming = { ...schedulingTiming, ...result.editorTiming };
                }
                // A release is still allowed to finish at the server, but a new
                // editor mount or page restoration advances pageEpoch before its
                // own verification. Old receipts therefore cannot render state
                // for the current mount, while the server lease keeps this page
                // identity unchanged.
                if (pageSuspended || requestEpoch !== pageEpoch) return;
                if (result.state === "owned") {
                    hasOwned = true;
                    if (!hadValidPermission) permissionRecoveryToken = `${runtime.id}:${permissionRecoveryInstanceId}:${++permissionRecoveryGeneration}`;
                    revoked = false;
                }
                if (result.state === "lost" || (hasOwned && result.state === "held")) revoked = true;
                if (result.state === "released" && yielding) revoked = true;
                // A yielding page has deliberately handed its lease to a waiting
                // editor. Represent the released receipt as lost so it cannot be
                // mistaken for this page's ordinary route cleanup.
                publish({ state: result.state === "released" && yielding ? "lost" : result.state, ownerId: result.ownerId, deadline: started + result.validForMs, ...(result.state === "owned" && permissionRecoveryToken ? { permissionRecoveryToken } : {}) });
            } catch (error) {
                if (pageSuspended || requestEpoch !== pageEpoch) return;
                const raw = error && typeof error === "object" ? error as { code?: string; status?: number; name?: string; readStage?: string; editorTiming?: CanvasEditorTiming } : {};
                editorTiming = { ...schedulingTiming, ...raw.editorTiming };
                const status = Number.isInteger(raw.status) && raw.status! >= 100 && raw.status! <= 599 ? raw.status : undefined;
                const code = ["PLATFORM_RESPONSE_TIMEOUT", "PLATFORM_RESPONSE_ABORTED", "PLATFORM_RESPONSE_INTERRUPTED", "PLATFORM_RESPONSE_INVALID", "CANVAS_EDITOR_LOST"].includes(raw.code || "")
                    ? raw.code : status ? `HTTP_${status}` : raw.name === "TimeoutError" ? "REQUEST_TIMEOUT" : raw.name === "AbortError" ? "REQUEST_ABORTED" : "NETWORK_ERROR";
                failureDetails = { code, status, ...(["headers", "response_json"].includes(raw.readStage || "") ? { readStage: raw.readStage } : {}) };
                const failure = classifyFailure(error, runtime.online());
                if (failure.revoked) revoked = true;
                localRecovery = failure.transient && localContentReady && hasOwned && !revoked;
                if (failure.transient && snapshot.state === "owned" && snapshot.deadline > runtime.now()) {
                    publish({ ...snapshot, reason: failure.reason });
                    return;
                }
                const expired = failure.transient && snapshot.state === "owned" && snapshot.deadline <= runtime.now();
                publish({ ...snapshot, state: runtime.online() ? "error" : "offline", reason: expired ? "expired" : failure.reason });
            }
        })();
        let current: Promise<void>;
        current = request.finally(() => {
            const entry = { action, startedAt: started, durationMs: runtime.now() - started, remainingMs, before, after: snapshot.state, reason: snapshot.reason, editorTiming };
            diagnostics.push(entry);
            if (diagnostics.length > 32) diagnostics.shift();
            if (!pageSuspended && requestEpoch === pageEpoch) {
                const failureKey = failureDetails && `${snapshot.state}:${snapshot.reason}:${failureDetails.code}`;
                // One failure transition and its recovery; a persistent identical
                // failure has at most one reminder/minute, never a write per poll.
                const reportFailure = failureKey && (failureKey !== reportedFailure || runtime.now() - failureReportedAt >= 60_000);
                const recovered = !failureDetails && snapshot.state === "owned" && reportedFailure;
                // A successful slow check can explain a gap without producing an
                // error. One report/minute; healthy five-second polls stay local.
                const slow = !failureDetails && !recovered && (entry.durationMs >= 1000 || (editorTiming.timerDelayMs || 0) >= 1000) && runtime.now() - slowReportedAt >= 60_000;
                if (reportFailure || recovered || slow) {
                    if (reportFailure || recovered) { reportedFailure = reportFailure ? failureKey : undefined; failureReportedAt = runtime.now(); }
                    if (slow) slowReportedAt = runtime.now();
                    const detail: EditorConnectionDiagnostic = { ...entry, ...failureDetails, ...(slow ? { slow: true } : {}), outcome: reportFailure ? "failed" : "completed" };
                    for (const listener of diagnosticListeners) {
                        try { listener({ ...detail }); } catch { /* Diagnostics never decide editing permission. */ }
                    }
                }
            }
            if (pending === current) {
                pending = undefined;
                pendingAction = undefined;
                schedule();
            }
        });
        pending = current;
        await current;
        if (snapshot.state === "yielding") void handover();
    }
    return {
        getDiagnostics: () => diagnostics.map(item => ({ ...item })),
        subscribeDiagnostics: (listener: (entry: EditorConnectionDiagnostic) => void) => { diagnosticListeners.add(listener); return () => { diagnosticListeners.delete(listener); }; },
        getSnapshot: () => snapshot,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        retain() {
            const beginsEditorMount = retained === 0;
            stopped = false;
            retained++;
            contentReady = false;
            if (beginsEditorMount) { localContentReady = false; localRecovery = false; }
            if (beginsEditorMount) {
                pageEpoch++;
                // `released` only says that this page previously cleaned up. It
                // is not evidence that another editor owns the canvas. Publish
                // checking before requesting so the boundary never offers an
                // unnecessary takeover during a list -> editor remount.
                if (!pageSuspended) publish({ ...snapshot, state: "checking" });
            }
            // A new mount (including after account revalidation) must join
            // again. Renew cannot restore a removed shared member. Ordinary
            // open still leaves a legacy exclusive holder untouched.
            void check("open");
            return () => {
                retained--;
                if (!retained && !writes) {
                    stopped = true;
                    cancelTimer();
                    if (!pageSuspended) void check("release");
                }
            };
        },
        registerHandover(callback: () => Promise<void>) { prepareHandover = callback; return () => { if (prepareHandover === callback) prepareHandover = undefined; }; },
        // Match the server's 60s handover request lifetime. This bounds the
        // wait, not permission: only an owned server receipt clears revoked.
        takeover: () => { contentReady = false; takeoverDeadline = runtime.now() + 60_000; return check("takeover", snapshot.ownerId); },
        retry: () => check(revoked || ["waiting", "lost"].includes(snapshot.state) ? "open" : hasOwned ? "renew" : "open"),
        denyAccess(status: 401 | 403 | 404) {
            // An older renewal receipt cannot undo a newer authoritative denial
            // from the content check. Only a subsequent explicit open can.
            pageEpoch++;
            revoked = true;
            publish({ ...snapshot, state: "error", reason: status === 401 ? "account" : "access" });
            cancelTimer();
        },
        maySync: () => !revoked && (!retained || (contentReady && isWritable())),
        hasInput: () => contentReady && snapshot.state === "owned" && isWritable(),
        // Only the mounted, previously accepted document may keep taking local
        // edits during transient outages, including online request timeouts.
        // Rejoining the server does not clear this until content is reconciled.
        hasLocalInput: () => !revoked && !pageSuspended && localContentReady && hasOwned
            && ((snapshot.state === "owned" && contentReady && isWritable())
                || localRecovery),
        setContentReady() {
            const changed = !contentReady || localRecovery;
            contentReady = true; localContentReady = true; localRecovery = false;
            if (changed) publish({ ...snapshot });
            runtime.onChange?.();
        },
        pageHide() {
            localRecovery = false;
            pageSuspended = true;
            pageEpoch += 1;
            stopped = true;
            cancelTimer();
            if (hasOwned && !["lost", "released", "held", "waiting"].includes(snapshot.state)) publish({ ...snapshot, state: "checking" });
        },
        pageShow() {
            if (!pageSuspended) return;
            pageSuspended = false;
            if (!retained && !writes) return;
            stopped = false;
            if (snapshot.state === "waiting") void check("open");
            else if (hasOwned) { publish({ ...snapshot, state: "checking" }); void check("renew"); }
            else if (["checking", "waiting", "offline", "error"].includes(snapshot.state)) void check("open");
        },
        interruptOffline() { localRecovery = localContentReady && hasOwned && !revoked; publish({ ...snapshot, state: "offline", reason: "network" }); cancelTimer(); },
        checkInput() {
            if (snapshot.state === "owned" && isWritable()) return true;
            if (snapshot.state === "owned") verifyExpired();
            return false;
        },
        async write<T>(operation: (sessionId: string) => Promise<T>): Promise<T> {
            writes++; stopped = false;
            try {
                if (revoked || (retained && (!contentReady || ["lost", "released", "held", "waiting"].includes(snapshot.state)))) throw Object.assign(new Error("请先确认画布编辑位置"), { code: "CANVAS_EDITOR_LOST", status: 409 });
                if (retained && snapshot.state === "owned" && snapshot.deadline <= runtime.now()) {
                    verifyExpired();
                    throw Object.assign(new Error("请先确认画布编辑位置"), { code: "CANVAS_EDITOR_LOST", status: 409 });
                }
                if (!isWritable()) await check(retained ? "renew" : "open");
                if (!isWritable()) throw Object.assign(new Error("请先确认画布编辑位置"), { code: "CANVAS_EDITOR_LOST", status: 409 });
                schedule();
                return await operation(runtime.id);
            } finally {
                writes--;
                if (!writes && !retained) { cancelTimer(); if (!pageSuspended) await check("release"); }
            }
        },
    };
}

type Client = ReturnType<typeof createCanvasEditorSession>;
const clients = new Map<string, Client>();
const editorChanges = new Set<() => void>();
export function subscribeCanvasEditorChanges(listener: () => void) { editorChanges.add(listener); return () => { editorChanges.delete(listener); }; }

// Refresh keeps this page's identity. A duplicated tab can copy sessionStorage,
// so an exclusive browser lock makes it choose a different identity. Server
// leases remain authoritative across browsers and devices.
function pageIdentity(key: string): Promise<string> {
    const storageKey = cloudWorkspaceOwner() ? `canvas-cloud-editor-page:${key}` : `canvas-editor-page:${key}`;
    return new Promise((resolve) => {
        const hold = (id: string) => {
            if (!navigator.locks) { resolve(crypto.randomUUID()); return; }
            void navigator.locks.request(`canvas-editor-identity:${id}`, { ifAvailable: true }, async (lock) => {
                if (!lock) { hold(crypto.randomUUID()); return; }
                sessionStorage.setItem(storageKey, id);
                resolve(id);
                await new Promise<void>(() => undefined); // released when this document ends
            }).catch(() => resolve(crypto.randomUUID()));
        };
        try { hold(sessionStorage.getItem(storageKey) || crypto.randomUUID()); }
        catch { resolve(crypto.randomUUID()); }
    });
}
export function canvasEditorSession(projectId: string, userId: string): Client {
    const key = JSON.stringify([userId, projectId]);
    let client = clients.get(key);
    if (!client) {
        const identity = pageIdentity(key);
        let sessionId = "";
        client = createCanvasEditorSession({
            get id() { return sessionId; }, now: Date.now, online: () => navigator.onLine,
            permissionRecoveryInstanceId: crypto.randomUUID(),
            onChange: () => editorChanges.forEach((listener) => listener()),
            later: (fn, ms) => window.setTimeout(fn, ms), cancel: (timer) => window.clearTimeout(timer),
            request: async (action, _id, expectedOwnerId) => {
                const preparing = performance.now();
                let localWaitMs: number | undefined;
                try {
                    sessionId = await identity;
                    // A timed-out account check retains its owner. Reuse its single
                    // flight on the existing renewal cadence; no second timer or
                    // account request on healthy renewals or pointer operations.
                    let current = useUserStore.getState();
                    if (action !== "release" && current.sessionStatus === "unavailable" && current.user?.id === userId) {
                        await current.hydrateSession();
                        current = useUserStore.getState();
                    }
                    if (current.sessionStatus === "blocked" || current.user?.id && current.user.id !== userId)
                        throw Object.assign(Error("session changed"), { status: 403 });
                    if (current.sessionStatus === "anonymous" || current.sessionStatus === "stale") throw Object.assign(Error("session ended"), { status: 401 });
                    if (current.sessionStatus !== "authenticated" || current.user?.id !== userId) throw Error("session unavailable");
                    localWaitMs = Math.max(0, performance.now() - preparing);
                    const result = await requestCanvasEditorSession(projectId, { action, id: sessionId, ...(expectedOwnerId ? { expectedOwnerId } : {}) });
                    return { ...result, editorTiming: { ...result.editorTiming, localWaitMs } };
                } catch (error) {
                    if (error && typeof error === "object") {
                        const detail = error as { editorTiming?: CanvasEditorTiming };
                        detail.editorTiming = { ...detail.editorTiming, localWaitMs: localWaitMs ?? Math.max(0, performance.now() - preparing) };
                    }
                    throw error;
                }
            },
        });
        clients.set(key, client);
        window.addEventListener("pagehide", () => client?.pageHide());
        window.addEventListener("pageshow", () => client?.pageShow());
    }
    return client;
}

export function maySyncCanvasInThisPage(projectId: string | undefined, userId: string) {
    return !projectId || clients.get(JSON.stringify([userId, projectId]))?.maySync() !== false;
}

export function withCanvasEditorSession<T>(projectId: string, operation: (sessionId: string) => Promise<T>) {
    const { user, sessionStatus } = useUserStore.getState();
    if (sessionStatus !== "authenticated" || !user?.id) return Promise.reject(new Error("请先登录"));
    return canvasEditorSession(projectId, user.id).write(operation);
}
