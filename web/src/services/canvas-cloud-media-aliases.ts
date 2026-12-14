import type { CanvasCloudDocument } from "@/types/canvas-cloud";
import type { CanvasCloudSyncLedger } from "@/types/canvas-cloud-sync";
import { parseCanvasCloudMediaStorageKey } from "./canvas-cloud-media-identity";

/** Reuse durable receipts only; do not infer identity from arbitrary URLs, file
 * names, dimensions or a successful document PUT. This is comparison-only. */
export function confirmedMediaAliases(ledger: CanvasCloudSyncLedger, includeRestored = false) {
    const candidates = new Map<string, Set<string>>();
    const restoredFacts: Array<{ id: string; kind: string; fingerprint: string }> = [];
    const add = (alias: string, id: string, restored = false) => {
        if ((!alias.startsWith("upload:") && !restored) || id.startsWith("upload:")) return;
        const ids = candidates.get(alias) || new Set<string>();
        ids.add(id); candidates.set(alias, ids);
    };
    for (const binding of [...Object.values(ledger.mediaBindings), ...Object.values(ledger.retiredMediaBindings || {})]) {
        if (binding.uploadId && binding.mediaId && binding.fingerprint) add(`upload:${binding.uploadId}`, binding.mediaId);
        // Restoration receives the source alias and immutable file ID together
        // in the account-authorized manifest. Its new uploadId is unrelated to
        // the original alias; the exact project content identity preserves it.
        // Use this only for open comparison, not recovery-copy cleanup.
        const identity = includeRestored && parseCanvasCloudMediaStorageKey(binding.localKey);
        if (!identity || identity.projectId !== ledger.cloudProjectId || identity.mediaKind !== binding.mediaKind
            || identity.mediaId !== binding.mediaId || !binding.mediaId?.startsWith("file:")
            || binding.sourceIdentityComplete !== true || !/^[a-f0-9]{64}$/.test(binding.fingerprint || "")) continue;
        restoredFacts.push({ id: binding.mediaId, kind: binding.mediaKind, fingerprint: binding.fingerprint });
        const prefix = `cloudContentPath:/api/v1/canvas-projects/${encodeURIComponent(identity.projectId)}/media/`;
        for (const source of binding.sourceIdentities || []) {
            if (!source.startsWith(prefix)) continue;
            try {
                const alias = decodeURIComponent(source.slice(prefix.length));
                // An authorized restore can also resolve task/legacy aliases.
                // Keep the exact same-project manifest evidence; never infer a
                // task's file from its ID or enable this for recovery cleanup.
                if (source === prefix + encodeURIComponent(alias)
                    && parseCanvasCloudMediaStorageKey(`${binding.mediaKind}:cloud-media:${encodeURIComponent(identity.projectId)}:${encodeURIComponent(alias)}`)) {
                    add(alias, binding.mediaId, true);
                    restoredFacts.push({ id: alias, kind: binding.mediaKind, fingerprint: binding.fingerprint });
                }
            } catch { /* Unrecognized legacy evidence stays on the recovery path. */ }
        }
    }
    for (const transfer of Object.values(ledger.mediaTransfers || {})) {
        if (!transfer.physicalMediaId || !transfer.fingerprint || transfer.checkedQueueId !== transfer.requestedQueueId) continue;
        add(`upload:${transfer.plan.uploadId}`, transfer.physicalMediaId);
        if (transfer.cloudMediaId) add(transfer.cloudMediaId, transfer.physicalMediaId);
    }
    const aliases = new Map([...candidates].flatMap(([alias, ids]) => ids.size === 1 ? [[alias, [...ids][0]] as const] : []));
    // A verified SHA256 receipt proves identical bytes even when an original
    // was both uploaded and imported from a generation result. Require kind
    // and a complete queue verification; local keys alone are not identity.
    const identities = new Map<string, Set<string>>();
    // Historical transfer receipts may name the old physical media row, while
    // an authorized restore names its shared file. Resolve both through their
    // verified bytes; do not let the old row overwrite a complete file receipt.
    for (const fact of restoredFacts) {
        const facts = identities.get(fact.id) || new Set<string>();
        facts.add(`${fact.kind}:${fact.fingerprint}`); identities.set(fact.id, facts);
    }
    for (const transfer of Object.values(ledger.mediaTransfers || {})) {
        if (!transfer.physicalMediaId || transfer.checkedQueueId !== transfer.requestedQueueId
            || !/^[a-f0-9]{64}$/.test(transfer.fingerprint || '') || !transfer.plan.mediaKind) continue;
        for (const id of [transfer.physicalMediaId, transfer.cloudMediaId, `upload:${transfer.plan.uploadId}`]) {
            if (!id) continue;
            const facts = identities.get(id) || new Set<string>();
            facts.add(`${transfer.plan.mediaKind}:${transfer.fingerprint}`); identities.set(id, facts);
        }
    }
    const groups = new Map<string, string[]>();
    for (const [id, facts] of identities) {
        if (facts.size !== 1) { aliases.delete(id); continue; }
        const key = [...facts][0], ids = groups.get(key) || [];
        ids.push(id); groups.set(key, ids);
    }
    for (const ids of groups.values()) {
        const canonical = (includeRestored ? ids.filter(id => id.startsWith('file:')).sort()[0] : undefined)
            || ids.filter(id => !id.startsWith('upload:')).sort()[0];
        if (canonical) for (const id of ids) aliases.set(id, canonical);
    }
    // Two distinct file receipts for one alias are ambiguous even when their
    // byte hashes coincide. Leave the original recovery guard in charge.
    for (const [alias, ids] of includeRestored ? candidates : []) {
        if ([...ids].filter(id => id.startsWith('file:')).length > 1) aliases.delete(alias);
    }
    return aliases;
}

export function resolveMediaAlias(id: string, aliases: Map<string, string>) {
    const visited = new Set<string>();
    while (aliases.has(id) && aliases.get(id) !== id) {
        if (visited.has(id)) return [...visited].sort()[0];
        visited.add(id); id = aliases.get(id)!;
    }
    return id;
}

export function normalizeMediaAliases(document: CanvasCloudDocument, aliases: Map<string, string>) {
    if (!aliases.size) return document;
    const result = structuredClone(document);
    const resolve = (id: string) => resolveMediaAlias(id, aliases);
    for (const node of result.nodes) {
        const data = node.data;
        if ('mediaId' in data && data.mediaId) data.mediaId = resolve(data.mediaId);
        if ('sourceMediaId' in data && data.sourceMediaId) data.sourceMediaId = resolve(data.sourceMediaId);
        if ('retainedMedia' in data) for (const slot of data.retainedMedia || []) slot.mediaId = resolve(slot.mediaId);
        if ('images' in data) for (const slot of data.images || []) slot.mediaId = resolve(slot.mediaId);
        if ('referenceMediaIds' in data) data.referenceMediaIds = data.referenceMediaIds?.map(resolve);
    }
    return result;
}

