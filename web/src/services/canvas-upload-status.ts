import type { CanvasNodeData } from "@/types/canvas";
import { isCanvasLocalImageKey } from "@/lib/canvas/canvas-local-image-result";
import { parseCanvasCloudMediaStorageKey } from "./canvas-cloud-media-identity";
import type { CanvasCloudSyncLedger, CanvasCloudSyncBlockedReason } from "@/types/canvas-cloud-sync";

export type CanvasUploadStatus = { localKey: string; percent?: number; phase?: "uploading" | "confirming" | "checking"; error?: CanvasCloudSyncBlockedReason; saveError?: CanvasCloudSyncBlockedReason };
export type CanvasUploadRow = CanvasUploadStatus & { name: string; kind: string; complete: boolean; previewKey?: string; fallback?: string };
export function canvasUploadStatusText(status: CanvasUploadStatus & { complete?: boolean }) {
    if (status.complete) return "已完成";
    if (status.error) return "上传失败";
    if (status.saveError) return status.saveError === "OUTCOME_UNKNOWN" || status.saveError === "REMOTE_TEMPORARY"
        ? "画布保存等待重试" : "画布保存待处理";
    return `${canvasUploadPercent(status)}%`;
}
/** Overall milestones, not a timer: only durable completion reaches 100. */
export function canvasUploadPercent(status: CanvasUploadStatus & { complete?: boolean }) {
    if (status.complete) return 100;
    if (status.phase === "confirming") return 98;
    if (status.phase === "checking") return 95;
    if (status.percent === undefined) return 0;
    return Math.min(94, 5 + Math.floor(Math.max(0, status.percent) * .89));
}
const rows = new Map<string, Map<string, CanvasUploadRow>>();
const rowSnapshots = new Map<string, readonly CanvasUploadRow[]>();
const rowListeners = new Map<string, Set<() => void>>();
const emptyRows: readonly CanvasUploadRow[] = [];
const completed = new Map<string, Set<string>>();
// A settled transfer remains settled when its old result leaves the document.
// A changed original/receipt needs confirmation; a save queue alone does not.
const settledTransfers = new Map<string, Map<string, string>>();
export function isCanvasUploadComplete(scope: string, key: string) { return completed.get(scope)?.has(key) === true; }
export function readCanvasUploadRows(scope: string) { return rowSnapshots.get(scope) || emptyRows; }
export function subscribeCanvasUploadRows(scope: string, listener: () => void) {
    const set = rowListeners.get(scope) || new Set(); set.add(listener); rowListeners.set(scope, set);
    return () => { set.delete(listener); if (!set.size) rowListeners.delete(scope); };
}
function publishRows(scope: string) {
    rowSnapshots.set(scope, [...(rows.get(scope)?.values() || [])]);
    rowListeners.get(scope)?.forEach(listener => listener());
}
export function dismissCanvasUploadRows(scope: string) {
    rows.delete(scope); rowSnapshots.delete(scope); rowListeners.get(scope)?.forEach(listener => listener());
}
export function publishCanvasUploadProgress(identity: { userId: string; localProjectId: string }, key: string, percent: number) {
    const scope = `${identity.userId}:${identity.localProjectId}`;
    const current = readCanvasUploadStatus(scope, key);
    if (!current || !Number.isFinite(percent)) return;
    publish(scope, key, { ...current, error: undefined, percent: Math.max(0, Math.min(100, Math.floor(percent))) });
}
function completeUpload(scope: string, key: string) {
    const set = completed.get(scope) || new Set<string>(); set.add(key); completed.set(scope, set);
    const row = rows.get(scope)?.get(key);
    if (row && !row.complete) { rows.get(scope)!.set(key, { ...row, percent: 100, error: undefined, saveError: undefined, complete: true }); publishRows(scope); }
    publish(scope, key);
}
const entries = new Map<string, CanvasUploadStatus>();
const listeners = new Map<string, Set<() => void>>();
// Prepared nodes can render before the durable transfer plan is emitted. These
// display-only keys bridge that interval; the ledger remains the authority.
const awaiting = new Map<string, Set<string>>();
const confirmed = new Map<string, Set<string>>();
export function primeCanvasUploadNodes(scope: string, nodes: CanvasNodeData[]) {
    if (scope.startsWith("local:")) return; // Local-only canvases have no server acknowledgment.
    const pending = awaiting.get(scope) || new Set<string>();
    for (const node of nodes) {
        const key = node.metadata?.storageKey;
        if (!key || isCanvasLocalImageKey(key) || !["image", "video", "audio"].includes(node.type)) continue;
        const cloud = parseCanvasCloudMediaStorageKey(key);
        if (confirmed.get(scope)?.has(key) || (cloud && confirmed.get(scope)?.has(cloud.mediaId))) continue;
        const list = rows.get(scope) || new Map<string, CanvasUploadRow>();
        list.set(key, { ...readCanvasUploadStatus(scope, key), localKey: key, name: node.title || "素材", kind: node.type, complete: false, previewKey: node.metadata?.generationHistoryRecordId, fallback: node.metadata?.content }); rows.set(scope, list);
        completed.get(scope)?.delete(key);
        if (!readCanvasUploadStatus(scope, key)) publish(scope, key, { localKey: key });
        pending.add(key);
    }
    awaiting.set(scope, pending);
    publishRows(scope);
}
export function clearCanvasUploadPrimes(scope: string) {
    for (const key of awaiting.get(scope) || []) publish(scope, key);
    awaiting.delete(scope);
    completed.delete(scope);
    settledTransfers.delete(scope);
    dismissCanvasUploadRows(scope);
}
const scopeKeys = new Map<string, Set<string>>();
const keyFor = (scope: string, key: string) => JSON.stringify([scope, key]);
export function publishCanvasLocalImageFailure(scope: string, key: string, failed: boolean) {
    if (isCanvasLocalImageKey(key)) publish(scope, key, failed ? { localKey: key, error: "MEDIA_UNREADABLE" } : undefined);
}
export function readCanvasUploadStatus(scope: string, key: string) { return entries.get(keyFor(scope, key)); }
export function subscribeCanvasUploadStatus(scope: string, key: string, listener: () => void) {
    const id = keyFor(scope, key), set = listeners.get(id) || new Set();
    set.add(listener); listeners.set(id, set);
    return () => { set.delete(listener); if (!set.size) listeners.delete(id); };
}
function publish(scope: string, key: string, value?: CanvasUploadStatus) {
    const id = keyFor(scope, key);
    if (value) {
        completed.get(scope)?.delete(key);
        const previous = entries.get(id);
        // A retry starts a new attempt; don't show the failed attempt's 100%.
        value = { ...value, percent: value.percent ?? (previous?.error && !value.error ? undefined : previous?.percent) };
        const row = rows.get(scope)?.get(key);
        if (row && (row.percent !== value.percent || row.error !== value.error || row.saveError !== value.saveError || row.phase !== value.phase || row.complete)) {
            rows.get(scope)!.set(key, { ...row, ...value, complete: false }); publishRows(scope);
        }
    }
    if (JSON.stringify(entries.get(id)) === JSON.stringify(value)) return;
    if (value) entries.set(id, value); else entries.delete(id);
    listeners.get(id)?.forEach(listener => listener());
}
/** View state derived from the existing durable ledger; never persisted or put
 * in document history. Only subscribers for the changed source are notified. */
export function publishCanvasUploadLedger(ledger: CanvasCloudSyncLedger) {
    const scope = `${ledger.userId}:${ledger.localProjectId}`, keys = new Set<string>();
    // The acknowledged document owns reference confirmation, not the current
    // whole-canvas sync state. Build once per ledger event, never per progress tick.
    const confirmedMedia = new Set<string>();
    for (const node of ledger.confirmedDocument?.nodes || []) {
        if ("mediaId" in node.data && node.data.mediaId) confirmedMedia.add(node.data.mediaId);
        if (node.type === "image") for (const slot of node.data.images || []) confirmedMedia.add(slot.mediaId);
    }
    for (const binding of Object.values(ledger.mediaBindings || {})) {
        if (binding.mediaId && confirmedMedia.has(binding.mediaId)) confirmedMedia.add(binding.localKey);
    }
    confirmed.set(scope, confirmedMedia);
    const pending = awaiting.get(scope);
    for (const key of pending || []) {
        const cloud = parseCanvasCloudMediaStorageKey(key);
        if (confirmedMedia.has(key) || (cloud && confirmedMedia.has(cloud.mediaId))) {
            pending!.delete(key); completeUpload(scope, key);
        } else {
            keys.add(key);
            publish(scope, key, { localKey: key, saveError: ledger.blockedReason });
        }
    }
    for (const transfer of Object.values(ledger.mediaTransfers || {})) {
        if (transfer.plan.generationTask) continue;
        pending?.delete(transfer.plan.localKey);
        const complete = transfer.plan.importSource ? Boolean(transfer.cloudMediaId) : Boolean(transfer.physicalMediaId && transfer.checkedQueueId === transfer.requestedQueueId);
        const referenceConfirmed = confirmedMedia.has(transfer.cloudMediaId || `upload:${transfer.plan.uploadId}`)
            || Boolean(transfer.physicalMediaId && confirmedMedia.has(transfer.physicalMediaId));
        const receipt = JSON.stringify([transfer.plan.uploadId, transfer.cloudMediaId, transfer.physicalMediaId, transfer.plan.identity, transfer.fingerprint]);
        const settled = settledTransfers.get(scope) || new Map<string, string>();
        settledTransfers.set(scope, settled);
        if (!transfer.error && (complete && (referenceConfirmed || ledger.state === "synced") || settled.get(transfer.plan.localKey) === receipt)) {
            settled.set(transfer.plan.localKey, receipt);
            keys.delete(transfer.plan.localKey); completeUpload(scope, transfer.plan.localKey); continue;
        }
        const key = transfer.plan.localKey; keys.add(key);
        publish(scope, key, { localKey: key, phase: complete ? "confirming" : transfer.physicalMediaId ? "checking" : "uploading", error: transfer.error, saveError: ledger.blockedReason });
    }
    for (const key of scopeKeys.get(scope) || []) if (!keys.has(key)) publish(scope, key);
    scopeKeys.set(scope, keys);
}
