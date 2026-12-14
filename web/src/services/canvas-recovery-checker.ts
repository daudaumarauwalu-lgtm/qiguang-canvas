import { readCanvasRecoveryCopies, removeConfirmedCanvasRecoveryCopies, retireAuthorizedCanvasRecoveryCopies, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import { getCanvasProject, getCanvasRecoveryEvidence } from "./api/canvas-projects";
import { cleanupConfirmedCanvasRecoveryCopies } from "./canvas-cloud-save-receipt";
import { canvasSaveContentFingerprint } from "./canvas-save-content";
import { readRecoveryCheckRecords, writeRecoveryCheckRecords, RECOVERY_CHANNEL, RECOVERY_CHECK_EVENT, type RecoveryCheckRecords, type RecoveryCheckReason } from "./canvas-cloud-recovery-storage";
import { publishRecoveryActivity, RECOVERY_ACTIVITY_EVENT, type RecoveryActivity } from './canvas-cloud-recovery-storage';

export const RECOVERY_CHECK_INTERVAL = 24 * 60 * 60 * 1000;
const RECOVERY_CHECK_VERSION = 8;
// Allow the save/adoption transaction to settle and coalesce bursts. Serial
// project checks deliberately use only one background request lane.
const SETTLE_DELAY = 2_000;
// Match the existing storage-error retry budget; stable differences stay daily.
const UNAVAILABLE_RETRY_DELAY = 60_000;
const MAX_REVISION_CONFLICT_RETRIES = 1;
const checkInterval = (last: RecoveryCheckRecords[string] | undefined) => last?.reason === "unavailable" ? UNAVAILABLE_RETRY_DELAY : RECOVERY_CHECK_INTERVAL;

export function recoveryCheckDue(last: RecoveryCheckRecords[string] | undefined, fingerprint: string, now: number) {
    return !last || last.ruleVersion !== RECOVERY_CHECK_VERSION || last.fingerprint !== fingerprint || now - last.checkedAt >= checkInterval(last) || last.checkedAt > now;
}

/** One app lifecycle, not a route effect. All network reads originate exclusively
 * from recovery-copy project IDs; this service never opens or saves a canvas. */
export function startCanvasRecoveryChecker() {
    let stopped = false, running = false, rerun = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    let accountId: string | undefined;
    let retryUnavailable = false;
    let copiesChanged = true;
    const requested = new Map<string, string>();
    let channel: BroadcastChannel | undefined;
    try { if (typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel(RECOVERY_CHANNEL); }
    catch { /* Due checks and same-page events still work in restricted browsers. */ }
    const currentAccount = () => {
        const account = useUserStore.getState();
        return account.sessionStatus === "authenticated" ? account.user?.id : undefined;
    };
    const schedule = (delay = SETTLE_DELAY) => {
        if (stopped) return;
        if (running) { rerun = true; return; }
        clearTimeout(timer);
        timer = setTimeout(() => void run(), Math.max(SETTLE_DELAY, delay));
    };
    const run = async () => {
        timer = undefined;
        if (stopped || running || !accountId || !useCanvasStore.getState().hydrated || !navigator.onLine || document.visibilityState === "hidden") return;
        // Without Web Locks we cannot coordinate safe cleanup across pages.
        if (!navigator.locks) return;
        running = true;
        const userId = accountId, epoch = generation;
        const active = () => !stopped && generation === epoch && currentAccount() === userId;
        let nextDelay: number | undefined;
        const projectsRequested = new Map(requested);
        requested.clear();
        const retryFailed = retryUnavailable;
        retryUnavailable = false;
        const inspectAllCopies = copiesChanged;
        copiesChanged = false;
        try {
            await navigator.locks.request(`canvas-recovery-check:${userId}`, async () => {
                if (!active()) return;
                await retireAuthorizedCanvasRecoveryCopies(userId, active);
                if (!active()) return;
                const copies = await readCanvasRecoveryCopies(userId);
                const previous = await readRecoveryCheckRecords(userId) || {};
                const records: RecoveryCheckRecords = {};
                const groups = new Map<string, typeof copies>();
                const now = Date.now();
                for (const copy of copies) {
                    // User-deleted drafts remain available for explicit download/import.
                    if (copy.reason === "deleted-project-draft") continue;
                    const last = previous[copy.id];
                    const cloudId = copy.project.cloud?.cloudProjectId;
                    // A targeted receipt must not repeatedly stringify/hash unrelated
                    // canvases. Daily due checks still discover all changed copies.
                    if (!inspectAllCopies && projectsRequested.size && last?.ruleVersion === RECOVERY_CHECK_VERSION && cloudId && !projectsRequested.has(cloudId)
                        && now - last.checkedAt < checkInterval(last) && last.checkedAt <= now && !(retryFailed && last.reason === "unavailable")) {
                        records[copy.id] = last; continue;
                    }
                    const fingerprint = await canvasSaveContentFingerprint(JSON.stringify(copy));
                    if (last?.fingerprint === fingerprint) records[copy.id] = last;
                    if (!recoveryCheckDue(last, fingerprint, now) && !(retryFailed && last?.reason === "unavailable") && !(cloudId && projectsRequested.has(cloudId) && last?.signal !== projectsRequested.get(cloudId))) continue;
                    records[copy.id] = { fingerprint, checkedAt: now, ruleVersion: RECOVERY_CHECK_VERSION, reason: cloudId ? "unavailable" : "local-only", signal: cloudId ? projectsRequested.get(cloudId) ?? last?.signal : undefined };
                    if (cloudId) groups.set(cloudId, [...groups.get(cloudId) || [], copy]);
                }
                for (const [cloudId, selected] of groups) {
                    if (!active() || !navigator.onLine) return;
                    publishRecoveryActivity({ userId, cloudProjectId: cloudId, activity: 'running' });
                    try {
                        for (let attempt = 0; ; attempt += 1) {
                            try {
                                let saved = await getCanvasProject(cloudId);
                                if (!active()) return;
                                // Only missing evidence is requested, in bounded batches.
                                // This background-only overlay is never saved as canvas data.
                                const missing = new Set<string>();
                                const currentNodes = new Set(saved.document.nodes.map(node => node.id));
                                for (const copy of selected) {
                                    for (const path of Object.keys(copy.project.editOrder?.fields || {})) if (!saved.document.editOrder?.fields[path]) missing.add(path);
                                    for (const node of copy.project.nodes) if (!currentNodes.has(node.id)) {
                                        const path = `document.nodes{id=${JSON.stringify(node.id)}}`;
                                        if (!saved.document.editOrder?.fields[path]) missing.add(path);
                                    }
                                }
                                const paths = [...missing], archived = {};
                                let deleted = false;
                                for (let offset = 0; offset < paths.length; offset += 2000) {
                                    const evidence = await getCanvasRecoveryEvidence(cloudId, saved.revision, paths.slice(offset, offset + 2000));
                                    if (!active()) return;
                                    if (evidence.deleted) { deleted = true; break; }
                                    Object.assign(archived, evidence.editOrder.fields);
                                }
                                if (deleted) {
                                    await removeConfirmedCanvasRecoveryCopies(selected, userId, cloudId, active, 'cloud-project-deleted');
                                    for (const copy of selected) records[copy.id].reason = 'confirmed';
                                    break;
                                }
                                if (Object.keys(archived).length) saved = { ...saved, document: { ...saved.document,
                                    editOrder: { version: 1, fields: { ...archived, ...saved.document.editOrder?.fields } } } };
                                const results = await cleanupConfirmedCanvasRecoveryCopies(userId, saved, undefined, selected, active);
                                for (const copy of selected) records[copy.id].reason = results[copy.id] || "unavailable";
                                break;
                            } catch (error) {
                                if ((error as { status?: number })?.status === 409 && attempt < MAX_REVISION_CONFLICT_RETRIES && active() && navigator.onLine) {
                                    continue;
                                }
                                throw error;
                            }
                        }
                    } catch (error) {
                        const status = (error as { status?: number })?.status;
                        let reason: RecoveryCheckReason = status === 404 || status === 410 ? "missing" : status === 401 || status === 403 ? "access" : "unavailable";
                        if (reason === "missing" && active()) {
                            try {
                                const deleted = (await getCanvasRecoveryEvidence(cloudId, null, [])).deleted;
                                if (!active()) return;
                                if (deleted) {
                                    await removeConfirmedCanvasRecoveryCopies(selected, userId, cloudId, active, 'cloud-project-deleted');
                                    reason = "confirmed";
                                }
                            } catch (evidenceError) {
                                const evidenceStatus = (evidenceError as { status?: number })?.status;
                                reason = evidenceStatus === 404 ? "missing" : evidenceStatus === 401 || evidenceStatus === 403 ? "access" : "unavailable";
                            }
                        }
                        if (!active()) return;
                        for (const copy of selected) records[copy.id].reason = reason;
                    } finally { publishRecoveryActivity({ userId, cloudProjectId: cloudId, activity: 'finished' }); }
                }
                if (!active()) return;
                const remaining = (await readCanvasRecoveryCopies(userId)).filter(copy => copy.reason !== "deleted-project-draft");
                const remainingIds = new Set(remaining.map(copy => copy.id));
                for (const id of Object.keys(records)) if (!remainingIds.has(id)) delete records[id];
                // Persist only after the check, under the cross-page worker lock.
                await writeRecoveryCheckRecords(userId, records);
                if (!active()) return;
                window.dispatchEvent(new Event("canvas-recovery-checks-changed"));
                channel?.postMessage({ checksChanged: true });
                if (remaining.length) nextDelay = Math.min(...remaining.map(copy => Math.max(SETTLE_DELAY,
                    (records[copy.id]?.checkedAt || 0) + checkInterval(records[copy.id]) - Date.now())));
            });
        } catch {
            // A storage error is not proof of coverage. Retry local discovery later.
            if (active()) for (const cloudProjectId of projectsRequested.keys()) publishRecoveryActivity({ userId, cloudProjectId, activity: 'failed' });
            nextDelay = UNAVAILABLE_RETRY_DELAY;
        } finally {
            running = false;
            if (rerun) { rerun = false; schedule(); }
            else if (nextDelay !== undefined && active()) schedule(nextDelay);
        }
    };
    const wake = () => schedule();
    const changed = () => { copiesChanged = true; schedule(); };
    const online = () => { retryUnavailable = true; schedule(); };
    const request = (detail?: { userId?: string; cloudProjectId?: string; signal?: string; checksChanged?: boolean; copiesChanged?: boolean; activity?: RecoveryActivity['activity'] }) => {
        if (detail?.activity) {
            if (detail.userId === accountId) window.dispatchEvent(new CustomEvent(RECOVERY_ACTIVITY_EVENT, { detail }));
            return;
        }
        if (detail?.checksChanged) {
            window.dispatchEvent(new Event("canvas-recovery-checks-changed"));
            return;
        }
        if (detail?.userId && detail.userId !== accountId) return;
        if (detail?.copiesChanged) copiesChanged = true;
        if (detail?.cloudProjectId && detail.signal) requested.set(detail.cloudProjectId, detail.signal);
        schedule();
    };
    const eventRequest = (event: Event) => request((event as CustomEvent).detail);
    if (channel) channel.onmessage = event => request(event.data);
    const accountChanged = () => {
        const next = currentAccount();
        if (next === accountId) return;
        accountId = next; generation++; requested.clear(); retryUnavailable = false; copiesChanged = true; clearTimeout(timer);
        if (next) schedule();
    };
    const unsubscribeUser = useUserStore.subscribe(accountChanged);
    const unsubscribeCanvas = useCanvasStore.subscribe((state, previous) => {
        if (state.hydrated && !previous.hydrated) schedule();
        if (state.projects === previous.projects) return;
        const previousCloud = new Map(previous.projects.map(project => [project.id, project.cloud]));
        // A completed original can unblock a copy even without another document PUT.
        for (const project of state.projects) {
            const cloud = project.cloud;
            if (!cloud?.cloudProjectId || cloud.userId !== accountId) continue;
            const old = previousCloud.get(project.id);
            if (old && (old.pendingMediaCount || 0) > (cloud.pendingMediaCount || 0)) {
                const signal = `media:${cloud.revision}:${crypto.randomUUID()}`;
                requested.set(cloud.cloudProjectId, signal);
                channel?.postMessage({ userId: accountId, cloudProjectId: cloud.cloudProjectId, signal });
                schedule();
            }
        }
    });
    window.addEventListener(RECOVERY_CHECK_EVENT, eventRequest);
    window.addEventListener("canvas-recovery-copies-changed", changed);
    window.addEventListener("online", online);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    accountChanged();
    return () => {
        stopped = true; generation++; clearTimeout(timer); channel?.close();
        unsubscribeUser(); unsubscribeCanvas();
        window.removeEventListener(RECOVERY_CHECK_EVENT, eventRequest);
        window.removeEventListener("canvas-recovery-copies-changed", changed);
        window.removeEventListener("online", online);
        window.removeEventListener("focus", wake);
        document.removeEventListener("visibilitychange", wake);
    };
}
