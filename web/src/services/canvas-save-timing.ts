// Observation only: never owns document state, requests, locks or save receipts.
export type CanvasSaveTimingStage = "ledger-storage" | "ledger-decode" | "local-queue" | "local-lock" | "local-read" | "local-merge" | "local-serialize" | "local-write" | "ledger-read" | "canonical-lock" | "canonical-read" | "canonical-submit" | "startup-check" | "copy-total" | "copy-read" | "copy-cache" | "clipboard-write" | "import-prepare" | "queue-write" | "save-call" | "manual-save" | "leave" | "commit-edit" | "local-save" | "existing-runner" | "runner-lock" | "drain" | "media-prepare" | "media-read" | "media-fetch" | "media-hash" | "create-request" | "upload-request" | "save-request" | "cloud-confirm";
type Outcome = "completed" | "failed" | "unconfirmed" | "cancelled";
const failureValues = ["local-write", "project-unavailable", "cloud-conflict", "editor-required", "auth", "session-unavailable", "canvas-incompatible", "media", "quota", "request-too-large", "remote-invalid", "outcome-unknown", "remote-temporary", "remote-request-failed", "cloud-unconfirmed", "navigation"] as const;
export type CanvasSaveTimingFailure = (typeof failureValues)[number];
const recoveryReasons = new Set(["ACCOUNT_CHANGED", "LEDGER_MISSING", "LEDGER_PROJECT_MISMATCH", "LEDGER_REVISION_MISMATCH", "LEDGER_NOT_SYNCED", "LEDGER_PENDING_WORK", "LEDGER_RECEIPT_MISSING", "LEDGER_DOCUMENT_MISMATCH", "LEDGER_PENDING_MEDIA", "LEDGER_SNAPSHOT_MISMATCH", "STARTUP_INELIGIBLE", "LOCAL_IDENTITY_MISSING", "LOCAL_PENDING_MEDIA", "LOCAL_FAILED_MEDIA", "LOCAL_PENDING_WRITE", "LOCAL_SNAPSHOT_MISMATCH", "LOCAL_STATE_CHANGED", "CHECK_FAILED"]);
const recoveryFields = new Set(["document", "document.schemaVersion", "document.editOrder", "document.sharedText", "document.canvas", "document.nodes", "document.edges"]);
type Details = { sources?: number; bytes?: number; failure?: CanvasSaveTimingFailure; reason?: string; field?: string };
type Entry = { id: number; canvas: number; stage: CanvasSaveTimingStage; startMs: number; durationMs?: number; outcome?: Outcome; sources?: number; bytes?: number; failure?: CanvasSaveTimingFailure };
const LIMIT = 200;
const ACTIVE_LIMIT = 64;
let enabled = false;
let epoch = 0;
let sequence = 0;
let generation = 0;
let dropped = 0;
const canvases = new Map<string, number>();
const active = new Map<number, Entry>();
const completed: Entry[] = [];
const failures = new Set<CanvasSaveTimingFailure>(failureValues);
const noop = (_outcome?: Outcome, _details?: Details) => {};
function now() { try { return performance.now(); } catch { return 0; } }
const round = (n: number) => Math.round(Math.max(0, n) * 100) / 100;

export function isCanvasSaveTimingEnabled() { return enabled; }
export function clearCanvasSaveTiming() {
    generation++;
    epoch = now();
    sequence = 0;
    dropped = 0;
    canvases.clear(); active.clear(); completed.length = 0;
}
export function setCanvasSaveTimingEnabled(value: boolean) {
    if (value === enabled) return;
    if (value) clearCanvasSaveTiming();
    else {
        const at = now();
        for (const entry of active.values()) append({ ...entry, durationMs: round(at - epoch - entry.startMs), outcome: "cancelled" });
        active.clear(); generation++;
    }
    enabled = value;
}
/** Account changes discard diagnostics; they never affect saving. */
export function resetCanvasSaveTiming() { enabled = false; clearCanvasSaveTiming(); }
function append(entry: Entry) {
    if (completed.length === LIMIT) { completed.shift(); dropped++; }
    completed.push(entry);
}
export function beginCanvasSaveTiming(projectId: string | undefined, stage: CanvasSaveTimingStage) {
    if (!enabled) return noop;
    // Background ledger reads are already covered by startup/canonical stages.
    // Keep their volume from evicting the manual save we are investigating.
    if (stage.startsWith("ledger-") && ![...active.values()].some(entry => entry.canvas === canvases.get(projectId!) && (entry.stage === "manual-save" || entry.stage === "leave"))) return noop;
    if (active.size >= ACTIVE_LIMIT || (projectId !== undefined && !canvases.has(projectId) && canvases.size >= ACTIVE_LIMIT)) { dropped++; return noop; }
    if (projectId !== undefined && !canvases.has(projectId)) canvases.set(projectId, canvases.size + 1);
    const at = now();
    const token = generation;
    const entry: Entry = { id: ++sequence, canvas: projectId === undefined ? 0 : canvases.get(projectId)!, stage, startMs: round(at - epoch) };
    active.set(entry.id, entry);
    return (outcome: Outcome = "completed", details?: Details) => {
        if (token !== generation || !active.delete(entry.id)) return;
        const result: Entry = { ...entry, durationMs: round(now() - at), outcome };
        // Explicit allowlists: no raw errors, identifiers, URLs or content.
        for (const key of ["sources", "bytes"] as const) {
            const value = details?.[key];
            if (typeof value === "number" && Number.isFinite(value) && value >= 0) result[key] = value;
        }
        if (details?.failure && failures.has(details.failure)) result.failure = details.failure;
        if (details?.reason && recoveryReasons.has(details.reason)) Object.assign(result, { reason: details.reason });
        if (details?.field && recoveryFields.has(details.field)) Object.assign(result, { field: details.field });
        append(result);
    };
}
export function timeCanvasSave<T>(projectId: string | undefined, stage: CanvasSaveTimingStage, run: () => Promise<T>): Promise<T> {
    if (!enabled) return run(); // Same promise and no clock/read/scan while disabled.
    const end = beginCanvasSaveTiming(projectId, stage);
    try { return run().then(value => { end(); return value; }, error => { end("failed"); throw error; }); }
    catch (error) { end("failed"); throw error; }
}
export function readCanvasSaveTiming() {
    return {
        schemaVersion: 1, enabled, dropped, completedLimit: LIMIT, activeLimit: ACTIVE_LIMIT,
        note: "时间为开启后的毫秒。canvas=0表示全项目本机写入，不能归属某一画布。save-call包含编辑权确认/续期；只有save-request表示文档请求已开始。同画布编号表示同一画布；区间会重叠，不能相加。completed仅指该步骤返回，不等于云端保存成功。existing-runner包含已有任务的剩余处理，不是纯锁等待。请求耗时含网络及客户端响应处理，不是服务器独占耗时。开启前已开始的步骤可能没有记录。离开结束于允许导航，不包含列表渲染。刷新页面会清空。",
        entries: [...completed, ...active.values()].sort((a, b) => a.id - b.id).map(entry => ({ ...entry })),
    };
}
