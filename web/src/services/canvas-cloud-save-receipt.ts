import { confirmedMediaAliases, normalizeMediaAliases, resolveMediaAlias } from "./canvas-cloud-media-aliases";
import { canvasRecoveryDeletedNodePaths, canvasRecoveryPropertiesSettled } from "@/lib/canvas/canvas-cloud-property-update";
import { canvasEditItemPath, canvasEditStampAt, compareCanvasEditStamps } from "@/lib/canvas/canvas-edit-order";
import { projectCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-document";
import { readCanvasRecoveryCopies, readCanvasCanonicalState, removeConfirmedCanvasRecoveryCopies, type CanvasRecoveryCopy } from "@/stores/canvas/use-canvas-store";
import { createCanvasCloudSyncLedgerRepository } from "./canvas-cloud-sync-ledger";
import { requestCanvasRecoveryCheck, type RecoveryCheckReason } from "./canvas-cloud-recovery-storage";
import { isCanvasProjectMediaAvailable } from "./api/canvas-project-media";
import { listCanvasProjectSnapshots, getCanvasProjectSnapshot } from "./api/canvas-project-snapshots";
import { useUserStore } from "@/stores/use-user-store";
import { canvasSaveContentFingerprint } from "./canvas-save-content";
import { canvasRecoverySharedText } from '@/lib/canvas/canvas-recovery-shared-text';
import { createRecoveryMediaCheck } from './canvas-recovery-media';
import type { CanvasCloudDocument, CanvasCloudLocalSnapshot, CanvasCloudProject } from "@/types/canvas-cloud";
import type { CanvasCloudSyncLedger } from "@/types/canvas-cloud-sync";

export type CanvasCloudSaveReceiptDetail = {
    localProjectId: string; userId: string; cloudProjectId: string;
    saved: Pick<CanvasCloudProject, "id" | "name" | "revision" | "document" | "archivedDraftRevision">;
    source: CanvasCloudLocalSnapshot; mediaComplete: boolean;
};

/** Hash matches the server's already-normalized name/document revision. */
export async function canvasDraftRevision(name: string, document: CanvasCloudDocument) {
    return canvasSaveContentFingerprint(stable({ name: name.trim(), document }));
}
function stable(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).filter(key => object[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stable(object[key])}`).join(",")}}`;
}
export function sameCanvasCloudBody(left: CanvasCloudDocument, right: CanvasCloudDocument) {
    const body = ({ editOrder: _order, ...document }: CanvasCloudDocument) => {
        const { viewport: _viewport, recentEditedNodeIds: _recent, ...canvas } = document.canvas;
        return stable({ ...document, canvas });
    };
    return body(left) === body(right);
}

/** One receipt reconciles only the exact submitted local body. New typing,
 * account changes and unfinished original uploads prevent replacing/cleaning it.
 * No retry queue or independent sync state is owned here. */
export async function acceptCanvasCloudSaveReceipt(localProjectId: string, userId: string, saved: Pick<CanvasCloudProject, "id" | "name" | "revision" | "document" | "archivedDraftRevision">,
    source: CanvasCloudLocalSnapshot, ledger: CanvasCloudSyncLedger) {
    const isCurrent = () => {
        const account = useUserStore.getState();
        return account.sessionStatus === "authenticated" && account.user?.id === userId;
    };
    if (!isCurrent()) return;
    const bindings = receiptMediaBindings(ledger);
    const projection = projectCanvasCloudDocument(source, { mediaIdsByLocalKey: bindings, preservedCloudProjectId: saved.id });
    if (!projection.document) return;
    const submitted = ledger.active?.kind === "save" ? ledger.active.document : projection.document;
    const submittedName = ledger.active?.kind === "save" ? ledger.active.name : source.title;
    const archived = saved.archivedDraftRevision === await canvasDraftRevision(submittedName, submitted);
    const covered = Boolean(ledger.active?.kind === "save" && ledger.active.update) || archived || (submittedName.trim() === saved.name && sameCanvasCloudBody(submitted, saved.document));
    if (!covered || !isCurrent()) return;
    const changed = !sameCanvasCloudBody(projection.document, saved.document) || source.title.trim() !== saved.name;
    const mediaComplete = !Object.values(ledger.mediaTransfers || {}).some(transfer => !transfer.physicalMediaId || transfer.checkedQueueId !== transfer.requestedQueueId);
    if (changed && typeof window !== "undefined") {
        // The mounted document applies newer fields in place. A save receipt is
        // not an access boundary and must not cancel a pending generation.
        setTimeout(() => window.dispatchEvent(new CustomEvent<CanvasCloudSaveReceiptDetail>("canvas-cloud-merged", { detail: { localProjectId, userId, cloudProjectId: saved.id, saved, source, mediaComplete } })), 0);
    }
    if (isCurrent()) requestCanvasRecoveryCheck(userId, saved.id, `save:${saved.revision}`);
}

/** Coverage is independent of the currently open editor and unrelated uploads.
 * This function is called only by the account worker; reads are shared per cloud
 * project and the storage owner rechecks the exact copy before removing it. */
export async function cleanupConfirmedCanvasRecoveryCopies(userId: string,
    saved: Pick<CanvasCloudProject, "id" | "name" | "revision" | "document" | "archivedDraftRevision">,
    ledger?: CanvasCloudSyncLedger,
    selected?: readonly CanvasRecoveryCopy[],
    active: () => boolean = () => true) {
    const isCurrent = () => {
        const account = useUserStore.getState();
        return active() && account.sessionStatus === "authenticated" && account.user?.id === userId;
    };
    const results: Record<string, RecoveryCheckReason> = {};
    if (!isCurrent()) return results;
    const copies = selected ?? await readCanvasRecoveryCopies(userId);
    const canonical = await readCanvasCanonicalState();
    const confirmed: CanvasRecoveryCopy[] = [];
    const available = new Map<string, Promise<boolean>>();
    const ledgers = new Map<string, Promise<CanvasCloudSyncLedger | null>>();
    let history: ReturnType<typeof listCanvasProjectSnapshots> | undefined;
    const historyDocuments = new Map<string, ReturnType<typeof getCanvasProjectSnapshot>>();
    const checkMedia = createRecoveryMediaCheck(saved.id, saved.revision);
    for (const copy of copies) {
        if (!isCurrent()) break;
        if (copy.project.cloud?.userId !== userId || copy.project.cloud.cloudProjectId !== saved.id) continue;
        try {
            const local = canonical.projects.find(project => project.id === copy.project.id && project.cloud?.userId === userId && project.cloud.cloudProjectId === saved.id);
            // Non-empty local-only conversations require a durable independent copy.
            if ((copy.project.chatSessions.length || copy.project.activeChatId) && (!local
                || stable(copy.project.chatSessions) !== stable(local.chatSessions) || copy.project.activeChatId !== local.activeChatId)) {
                results[copy.id] = "local-chat"; continue;
            }
            let receipt = ledger?.localProjectId === copy.project.id && ledger.userId === userId && ledger.cloudProjectId === saved.id ? ledger : undefined;
            if (!receipt) {
                if (!ledgers.has(copy.project.id)) ledgers.set(copy.project.id, createCanvasCloudSyncLedgerRepository().get(userId, copy.project.id));
                const stored = await ledgers.get(copy.project.id);
                if (stored?.cloudProjectId === saved.id) receipt = stored;
            }
            // A proven later node deletion makes its former original irrelevant.
            // Apply that evidence before projection can reject missing old media.
            // Keep editOrder so any unrelated/newer edits still need confirmation.
            const deleted = canvasRecoveryDeletedNodePaths(copy.project, saved.document);
            const relatedEdges = copy.project.connections.filter(edge => deleted.has(canvasEditItemPath('nodes', edge.fromNodeId)) || deleted.has(canvasEditItemPath('nodes', edge.toNodeId)));
            // The server drops incident edges with a node. Do not discard a
            // separately newer/unordered offline edge as part of that decision.
            if (relatedEdges.some(edge => {
                const stamp = canvasEditStampAt(copy.project.editOrder, canvasEditItemPath('edges', edge.id));
                return stamp && ![edge.fromNodeId, edge.toNodeId].some(id => {
                    const path = canvasEditItemPath('nodes', id), removal = saved.document.editOrder?.fields[path];
                    return deleted.has(path) && removal && compareCanvasEditStamps(removal, stamp) === 1;
                });
            })) { results[copy.id] = 'content'; continue; }
            const removedEdges = new Set(relatedEdges.map(edge => edge.id));
            const removedEdgePaths = new Set(relatedEdges.map(edge => canvasEditItemPath('edges', edge.id)));
            const source = deleted.size ? { ...copy.project,
                nodes: copy.project.nodes.filter(node => !deleted.has(canvasEditItemPath('nodes', node.id))),
                connections: copy.project.connections.filter(edge => !removedEdges.has(edge.id)),
                ...(copy.project.editOrder ? { editOrder: { ...copy.project.editOrder, fields: Object.fromEntries(Object.entries(copy.project.editOrder.fields).filter(([path]) => !removedEdgePaths.has(path))) } } : {}),
            } : copy.project;
            const bindings = receipt ? receiptMediaBindings(receipt, true) : {};
            const media = await checkMedia(source, saved.document, bindings);
            if (!isCurrent()) break;
            const projection = projectCanvasCloudDocument(media.source, {
                mediaIdsByLocalKey: bindings, preservedCloudProjectId: saved.id,
            });
            const projected = projection.document;
            if (!projected) {
                results[copy.id] = projection.diagnostics.every(item => item.code === "MEDIA_BINDING_REQUIRED" || item.code === "INVALID_MEDIA_ID") ? "media" : "invalid-document";
                continue;
            }
            const revision = await canvasDraftRevision(copy.project.title, projected);
            // Exact matches remain compatible with old records; newer properties need
            // explicit per-field evidence below, never just a newer project date.
            const aliases = receipt ? confirmedMediaAliases(receipt) : new Map<string, string>();
            for (const [from, to] of media.aliases) aliases.set(from, to);
            const shared = canvasRecoverySharedText({ name: copy.project.title.trim(), document: projected }, saved.document,
                new Set(copy.project.nodes.filter(node => deleted.has(canvasEditItemPath('nodes', node.id))).map(node => node.id)));
            if (shared.pending) { results[copy.id] = 'content'; continue; }
            let covered = (copy.project.title.trim() === saved.name && (sameCanvasCloudBody(projected, saved.document)
                    || (aliases.size > 0 && sameCanvasCloudBody(normalizeMediaAliases(projected, aliases), normalizeMediaAliases(saved.document, aliases))))
                    && stable(projected.editOrder ?? null) === stable(saved.document.editOrder ?? null))
                || saved.archivedDraftRevision === revision;
            const settledByCurrentProperties = canvasRecoveryPropertiesSettled(
                { name: copy.project.title.trim(), document: normalizeMediaAliases(projected, aliases) },
                { name: saved.name, document: normalizeMediaAliases(saved.document, aliases) }, { sharedTextPaths: shared.paths });
            covered ||= settledByCurrentProperties;
            // A recovery copy keeps its exact acknowledged baseline before the
            // mutable sync ledger advances. The version label alone is not proof.
            const base = copy.acknowledgedBase;
            if (!covered && base?.userId === userId && base.projectId === saved.id
                && base.revision === copy.project.cloud?.revision
                && await canvasDraftRevision(base.name, base.document) === base.revision) {
                covered = canvasRecoveryPropertiesSettled(
                    { name: copy.project.title.trim(), document: normalizeMediaAliases(projected, aliases) },
                    { name: saved.name, document: normalizeMediaAliases(saved.document, aliases) },
                    { sharedTextPaths: shared.paths, base: { name: base.name, document: normalizeMediaAliases(base.document, aliases) } });
            }
            if (!covered && isCurrent()) {
                history ||= listCanvasProjectSnapshots(saved.id);
                // The copy's acknowledged revision is a lookup key, not proof
                // that local edits match. Verify its actual shared content and
                // edit identities; old private view fields are not user work.
                const points = (await history).filter(point => point.revision === revision || point.revision === copy.project.cloud?.revision);
                for (const point of points) {
                    if (!isCurrent()) break;
                    let read = historyDocuments.get(point.id);
                    if (!read) { read = getCanvasProjectSnapshot(saved.id, point.id); historyDocuments.set(point.id, read); }
                    const original = await read;
                    if (original.revision !== point.revision
                        || await canvasDraftRevision(original.name, original.document) !== point.revision) continue;
                    const normalized = normalizeMediaAliases(projected, aliases);
                    const historical = normalizeMediaAliases(original.document, aliases);
                    covered = canvasRecoveryPropertiesSettled({ name: copy.project.title.trim(), document: normalized },
                        { name: saved.name, document: normalizeMediaAliases(saved.document, aliases) },
                        { sharedTextPaths: shared.paths, base: { name: original.name, document: historical } })
                        || original.revision === revision;
                    if (covered) break;
                }
            }
            if (!covered) {
                results[copy.id] = Object.values(copy.project.editOrder?.fields || {}).some(stamp => !stamp.calibrated) ? "edit-order" : "content";
                continue;
            }
            let ready = true;
            const currentMedia = new Set(cloudMediaIds(normalizeMediaAliases(saved.document, aliases)));
            // A superseded original is no longer needed. Unrelated new uploads
            // must not block a settled old copy either.
            const requiredMedia = cloudMediaIds(normalizeMediaAliases(projected, aliases)).filter(id => currentMedia.has(id));
            for (const id of requiredMedia) {
                if (!isCurrent()) { ready = false; break; }
                let check = available.get(id);
                if (!check) { check = isCanvasProjectMediaAvailable(saved.id, id); available.set(id, check); }
                if (!await check) { ready = false; break; }
            }
            results[copy.id] = ready ? "confirmed" : "media-missing";
            if (ready) confirmed.push(copy);
        } catch (error) {
            const status = (error as { status?: number })?.status;
            if (status === 409) throw error;
            results[copy.id] = status === 401 || status === 403 ? "access" : "unavailable";
        }
    }
    if (isCurrent()) await removeConfirmedCanvasRecoveryCopies(confirmed, userId, saved.id, isCurrent);
    return results;
}

function receiptMediaBindings(ledger: CanvasCloudSyncLedger, confirmedOnly = false) {
    const bindings = Object.fromEntries([
        ...Object.values(ledger.mediaBindings).flatMap(binding => binding.mediaId ? [[binding.localKey, binding.mediaId] as const] : []),
        ...Object.values(ledger.mediaTransfers || {}).filter(transfer => !confirmedOnly || (transfer.physicalMediaId && transfer.checkedQueueId === transfer.requestedQueueId)).map(transfer => [transfer.plan.localKey, transfer.cloudMediaId || `upload:${transfer.plan.uploadId}`] as const),
    ]);
    if (!confirmedOnly) return bindings;
    const aliases = confirmedMediaAliases(ledger);
    // Old immutable originals can leave the active document while a recovery
    // copy still references them. Ambiguous identities are never guessed.
    const candidates = new Map<string, Set<string>>();
    const pendingKeys = new Set(Object.values(ledger.mediaTransfers || {}).filter(transfer => !transfer.physicalMediaId
        || transfer.checkedQueueId !== transfer.requestedQueueId).map(transfer => transfer.plan.localKey));
    for (const key of pendingKeys) delete bindings[key];
    for (const transfer of Object.values(ledger.mediaTransfers || {})) {
        if (pendingKeys.has(transfer.plan.localKey)) continue;
        const key = transfer.plan.localKey, ids = candidates.get(key) || new Set<string>();
        ids.add(resolveMediaAlias(transfer.cloudMediaId || `upload:${transfer.plan.uploadId}`, aliases));
        candidates.set(key, ids);
    }
    for (const binding of Object.values(ledger.retiredMediaBindings || {})) {
        if (!binding.mediaId || !binding.fingerprint || pendingKeys.has(binding.localKey)) continue;
        const ids = candidates.get(binding.localKey) || new Set<string>();
        ids.add(resolveMediaAlias(binding.mediaId, aliases)); candidates.set(binding.localKey, ids);
    }
    for (const [key, ids] of candidates) {
        if (bindings[key]) ids.add(resolveMediaAlias(bindings[key], aliases));
        if (ids.size === 1) bindings[key] = [...ids][0];
        else delete bindings[key];
    }
    return bindings;
}


function cloudMediaIds(document: CanvasCloudDocument) {
    const ids = new Set<string>();
    for (const node of document.nodes) {
        const data = node.data;
        if ('mediaId' in data && data.mediaId) ids.add(data.mediaId);
        if ('sourceMediaId' in data && data.sourceMediaId) ids.add(data.sourceMediaId);
        if ('images' in data) for (const slot of data.images || []) ids.add(slot.mediaId);
        if ('referenceMediaIds' in data) for (const id of data.referenceMediaIds || []) ids.add(id);
    }
    return [...ids];
}
