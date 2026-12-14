import type { Asset } from "@/stores/use-asset-store";

export type AssetSyncPending =
    | { kind: "upsert"; mutationId: string; baseVersion: number | null; fingerprint: string; uploadId: string; rejectedCode?: string }
    | { kind: "delete"; mutationId: string; baseVersion: number };

export type AssetSyncRecord = {
    remoteVersion: number | null;
    acknowledgedFingerprint: string | null;
    deleted: boolean;
    pending?: AssetSyncPending;
};

export type AssetSyncState = { version: 1; records: Record<string, AssetSyncRecord> };
export type RemoteAssetFact =
    | { id: string; version: number; deleted: true }
    | { id: string; version: number; deleted: false; asset: Asset };

export function emptyAssetSyncState(): AssetSyncState {
    return { version: 1, records: {} };
}

export function assetSyncFingerprint(asset: Asset) {
    const media = asset.kind === "text" ? asset.data : {
        bytes: asset.data.bytes,
        mimeType: asset.data.mimeType,
        width: asset.data.width,
        height: asset.data.height,
        ...(asset.kind === "audio" ? { durationMs: asset.data.durationMs } : {}),
    };
    return stableJson({
        id: asset.id, kind: asset.kind, title: asset.title, tags: asset.tags,
        source: asset.source ?? null, note: asset.note ?? null,
        createdAt: asset.createdAt, updatedAt: asset.updatedAt,
        metadata: asset.metadata ?? {}, data: media,
    });
}

export function planLocalAssetChanges(state: AssetSyncState, assets: Asset[], createId: () => string): AssetSyncState {
    const next = cloneState(state);
    const localById = new Map(assets.map((asset) => [asset.id, asset]));
    for (const asset of assets) {
        const fingerprint = assetSyncFingerprint(asset);
        const current = next.records[asset.id] ?? {
            remoteVersion: null, acknowledgedFingerprint: null, deleted: false,
        };
        if (current.pending?.kind === "upsert" && current.pending.fingerprint === fingerprint) {
            next.records[asset.id] = current;
            continue;
        }
        if (!current.deleted && current.acknowledgedFingerprint === fingerprint && !current.pending) continue;
        const mutationId = createId();
        next.records[asset.id] = {
            ...current,
            deleted: false,
            pending: { kind: "upsert", mutationId, baseVersion: current.remoteVersion, fingerprint, uploadId: mutationId },
        };
    }
    for (const [assetId, current] of Object.entries(next.records)) {
        if (localById.has(assetId) || current.deleted || current.pending?.kind === "delete") continue;
        if (current.remoteVersion === null) {
            delete next.records[assetId];
            continue;
        }
        next.records[assetId] = {
            ...current,
            pending: { kind: "delete", mutationId: createId(), baseVersion: current.remoteVersion },
        };
    }
    return next;
}

export function confirmAssetMutation(state: AssetSyncState, assetId: string, mutationId: string, remoteVersion: number) {
    const next = cloneState(state);
    const current = next.records[assetId];
    if (!current || current.pending?.mutationId !== mutationId) return next;
    if (current.pending.kind === "delete") {
        next.records[assetId] = { remoteVersion, acknowledgedFingerprint: null, deleted: true };
    } else {
        next.records[assetId] = {
            remoteVersion,
            acknowledgedFingerprint: current.pending.fingerprint,
            deleted: false,
        };
    }
    return next;
}

export function rejectAssetMutation(state: AssetSyncState, assetId: string, mutationId: string, code: string) {
    const next = cloneState(state);
    const current = next.records[assetId];
    if (!current || current.pending?.kind !== "upsert" || current.pending.mutationId !== mutationId) return next;
    next.records[assetId] = {
        ...current,
        pending: { ...current.pending, rejectedCode: code },
    };
    return next;
}

export function rebaseAssetMutation(state: AssetSyncState, assetId: string, remoteVersion: number, createId: () => string) {
    const next = cloneState(state);
    const current = next.records[assetId];
    if (!current?.pending) return next;
    const mutationId = createId();
    next.records[assetId] = current.pending.kind === "delete"
        ? { ...current, remoteVersion, pending: { kind: "delete", mutationId, baseVersion: remoteVersion } }
        : { ...current, remoteVersion, pending: { ...current.pending, mutationId, uploadId: mutationId, baseVersion: remoteVersion } };
    return next;
}

export function applyRemoteAssetFacts(state: AssetSyncState, assets: Asset[], remote: RemoteAssetFact[]) {
    const next = cloneState(state);
    const merged = new Map(assets.map((asset) => [asset.id, asset]));
    for (const fact of remote) {
        const current = next.records[fact.id];
        if (fact.deleted) {
            merged.delete(fact.id);
            next.records[fact.id] = { remoteVersion: fact.version, acknowledgedFingerprint: null, deleted: true };
            continue;
        }
        if (current?.pending) {
            next.records[fact.id] = { ...current, remoteVersion: fact.version, deleted: false };
            continue;
        }
        // Once the server version is authoritative, keep its media identity as
        // one coherent value. Mixing a local storage key with a newer remote
        // URL can silently download or preview the wrong revision.
        const asset = fact.asset;
        merged.set(fact.id, asset);
        next.records[fact.id] = {
            remoteVersion: fact.version,
            acknowledgedFingerprint: assetSyncFingerprint(asset),
            deleted: false,
        };
    }
    return { state: next, assets: [...merged.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)) };
}

function cloneState(state: AssetSyncState): AssetSyncState {
    return { version: 1, records: Object.fromEntries(Object.entries(state.records).map(([id, record]) => [id, { ...record, ...(record.pending ? { pending: { ...record.pending } } : {}) }])) };
}

function stableJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.entries(value as Record<string, unknown>)
            .filter(([, item]) => item !== undefined)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
    }
    return JSON.stringify(value);
}
