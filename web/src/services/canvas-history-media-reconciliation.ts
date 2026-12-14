import { canvasNodeHistoryMediaOutputs } from "@/lib/canvas/canvas-generation-history-association";
import { canvasCloudMediaRetentionIdentities, parseCanvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { getCanvasGenerationRecord } from "@/services/api/canvas-generation-results";
import { createCanvasCloudSyncLedgerRepository } from "@/services/canvas-cloud-sync-ledger";
import { generationHistoryService } from "@/services/generation-history";
import type { CanvasGenerationHistoryCloudSyncInput } from "@/services/canvas-generation-history-cloud-sync";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import type { CanvasCloudSyncLedger } from "@/types/canvas-cloud-sync";

type MediaPlan = { record: GenerationHistoryRecord; storageKey: string; mediaId: string };
type Dependencies = {
    readLedger?: () => Promise<CanvasCloudSyncLedger | null>;
    readRecord?: typeof getCanvasGenerationRecord;
    confirm?: typeof generationHistoryService.confirmMediaIdentity;
};

// A delivery receipt is not the durable local alias. Read only when the runner
// encounters a completed receipt for an output that still appears unresolved.
export function isCanvasHistoryMediaConfirmed(plan: MediaPlan) {
    return generationHistoryService.isMediaIdentityConfirmed(plan.record, plan.storageKey);
}

// Plans are derived from current nodes, not a second persistent recovery list.
export function planCanvasHistoryMediaReconciliation(input: CanvasGenerationHistoryCloudSyncInput): MediaPlan[] {
    const records = new Map(input.records.map(record => [record.id, record]));
    const planned = new Map<string, MediaPlan>();
    for (const node of input.nodes) {
        if (!node.metadata || node.type === "text") continue;
        for (const output of canvasNodeHistoryMediaOutputs(node)) {
            const record = records.get(output.generationHistoryRecordId || "");
            const key = output.storageKey;
            const media = parseCanvasCloudMediaStorageKey(key);
            if (!record || !key || !media || media.projectId !== input.cloudProjectId || media.mediaKind !== record.kind || node.type !== record.kind
                || record.contentIdentity === key || record.verifiedMediaKeys?.includes(key)) continue;
            planned.set(JSON.stringify([record.id, key]), { record, storageKey: key, mediaId: media.mediaId });
        }
    }
    return [...planned.values()];
}

/** Only media identity transitions should wake reconciliation; moving or editing
 * a node must not restart cloud history work. */
export function canvasHistoryMediaReconciliationSignature(input: CanvasGenerationHistoryCloudSyncInput): string {
    return JSON.stringify(planCanvasHistoryMediaReconciliation(input).map(plan => [plan.record.id, plan.storageKey]));
}

// Called through the shared bounded delivery owner, including generation preflight.
// Normal cloud saves already retain a verified upload mapping. Legacy gaps use
// the server's read-only verification; browsers never download/hash the video.
export async function reconcileCanvasHistoryMedia(input: CanvasGenerationHistoryCloudSyncInput, plan: MediaPlan, dependencies: Dependencies = {}) {
    const current = () => !input.signal?.aborted && input.isIdentityCurrent?.() !== false;
    if (!current()) return;
    const ledger = await (dependencies.readLedger || (() => createCanvasCloudSyncLedgerRepository().get(input.accountId, input.localProjectId)))();
    if (!current()) return;
    const originalIdentities = canvasCloudMediaRetentionIdentities(plan.record.contentIdentity)
        .filter(identity => plan.record.kind === "video" || !identity.startsWith("lightTask:"));
    const known = ledger?.userId === input.accountId && ledger.localProjectId === input.localProjectId && ledger.cloudProjectId === input.cloudProjectId
        && [...Object.values(ledger.mediaBindings), ...Object.values(ledger.retiredMediaBindings || {})].some(binding =>
            binding.mediaId === plan.mediaId && binding.mediaKind === plan.record.kind && Boolean(binding.fingerprint)
            && (binding.localKey === plan.record.storageKey || (binding.sourceIdentityComplete === true
                && originalIdentities.some(identity => binding.sourceIdentities?.includes(identity)))));
    if (!known) {
        const remote = await (dependencies.readRecord || getCanvasGenerationRecord)(input.cloudProjectId, plan.record.id, input.signal, plan.mediaId);
        if (!current()) return;
        if (remote.id !== plan.record.id || remote.kind !== plan.record.kind || remote.verifiedMediaId !== plan.mediaId || remote.detachedAt
            || (plan.record.resultIdentity && remote.resultIdentity !== plan.record.resultIdentity)
            || (plan.record.migrationIdentity && remote.migrationIdentity !== plan.record.migrationIdentity)) {
            throw Object.assign(new Error("原素材身份尚未确认，已保留原素材"), { code: "CLOUD_HISTORY_IDENTITY_CONFLICT" });
        }
    }
    if (!current()) return;
    const confirmed = await (dependencies.confirm || generationHistoryService.confirmMediaIdentity)(plan.record, plan.storageKey, current);
    if (!confirmed && current()) throw Object.assign(new Error("历史记录在核验期间已变化"), { code: "HISTORY_LOCAL_WRITE_FAILED" });
}
