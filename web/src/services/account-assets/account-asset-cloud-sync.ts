import { nanoid } from "nanoid";
import { create } from "zustand";

import { subscribeLocalDataInvalidation } from "@/lib/local-data-invalidation";
import {
    deleteAccountAsset, AccountAssetConflictError, listAllAccountAssets,
    putAccountAsset, remoteAccountAssetToLocal, uploadAccountAssetContent,
} from "@/services/api/account-assets";
import { PlatformHttpError } from "@/services/api/platform-http-error";
import { useUserStore } from "@/stores/use-user-store";
import {
    readAssetCanonicalState, setAssetAccountScope, useAssetStore,
} from "@/stores/use-asset-store";
import { readAccountAssetUploadBlob } from "./account-asset-media-source";
import { readAccountAssetSyncState, updateAccountAssetSyncState } from "./account-asset-sync-ledger";
import {
    applyRemoteAssetFacts, confirmAssetMutation, planLocalAssetChanges, rebaseAssetMutation, rejectAssetMutation,
    type AssetSyncState,
} from "./account-asset-sync-state";

type CloudSyncStatus = "idle" | "syncing" | "synced" | "waiting";
export const useAccountAssetCloudSyncStatus = create<{ status: CloudSyncStatus }>()(() => ({ status: "idle" }));

let activeAccountId: string | null = null;
let generation = 0;
let running = false;
let rerun = false;
let retryIndex = 0;
let retryTimer: number | undefined;
let controller: AbortController | undefined;
const retryDelays = [2_000, 5_000, 15_000, 30_000];

export function startAccountAssetCloudSync() {
    if (typeof window === "undefined") return () => undefined;
    const activate = () => void activateCurrentAccount();
    const unsubscribeUser = useUserStore.subscribe(activate);
    const unsubscribeAssets = subscribeLocalDataInvalidation((event) => {
        if (event.domain === "assets" && activeAccountId) schedule(0);
    });
    const wake = () => { retryIndex = 0; schedule(0); };
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    activate();
    return () => {
        unsubscribeUser(); unsubscribeAssets();
        window.removeEventListener("online", wake); window.removeEventListener("focus", wake);
        stopCurrent();
    };
}

async function activateCurrentAccount() {
    const session = useUserStore.getState();
    const nextAccount = session.user?.id || null;
    const canSync = session.sessionStatus === "authenticated" && Boolean(nextAccount);
    if (nextAccount !== activeAccountId) {
        stopCurrent();
        activeAccountId = nextAccount;
        const ownGeneration = ++generation;
        try { await setAssetAccountScope(nextAccount); }
        catch { useAccountAssetCloudSyncStatus.setState({ status: "waiting" }); return; }
        if (ownGeneration !== generation) return;
    }
    if (canSync) schedule(0);
    else useAccountAssetCloudSyncStatus.setState({ status: "idle" });
}

function schedule(delay: number) {
    if (!activeAccountId || useUserStore.getState().sessionStatus !== "authenticated") return;
    if (running) { rerun = true; return; }
    if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        void run(activeAccountId!, generation);
    }, delay);
}

async function run(accountId: string, runGeneration: number) {
    if (!isCurrent(accountId, runGeneration)) return;
    running = true;
    rerun = false;
    const runController = new AbortController();
    controller = runController;
    let retryDelay: number | undefined;
    useAccountAssetCloudSyncStatus.setState({ status: "syncing" });
    try {
        let local = await readAssetCanonicalState();
        let state = planLocalAssetChanges(await readAccountAssetSyncState(accountId), local.assets, nanoid);
        await replaceState(accountId, state);

        const remote = await listAllAccountAssets(runController.signal);
        if (!isCurrent(accountId, runGeneration)) return;
        const remoteFacts = remote.map((item) => item.deleted
            ? { id: item.id, version: item.version, deleted: true as const }
            : { id: item.id, version: item.version, deleted: false as const, asset: remoteAccountAssetToLocal(item) });
        const applied = applyRemoteAssetFacts(state, local.assets, remoteFacts);
        if (!sameAssetList(local.assets, applied.assets)) {
            await useAssetStore.getState().mergeAssetsPersisted(local.assets, applied.assets);
        }
        state = applied.state;
        await replaceState(accountId, state);

        local = await readAssetCanonicalState();
        state = planLocalAssetChanges(state, local.assets, nanoid);
        await replaceState(accountId, state);
        await pushPending(accountId, runGeneration, state, local.assets, runController.signal);
        retryIndex = 0;
        useAccountAssetCloudSyncStatus.setState({ status: "synced" });
    } catch (error) {
        if (!runController.signal.aborted && isCurrent(accountId, runGeneration)) {
            useAccountAssetCloudSyncStatus.setState({ status: "waiting" });
            retryDelay = retryDelays[Math.min(retryIndex++, retryDelays.length - 1)];
        }
    } finally {
        running = false;
        if (controller === runController) controller = undefined;
        // Schedule after clearing `running`; otherwise schedule() only sets rerun
        // and a failed request loops immediately without its retry delay.
        if (retryDelay !== undefined) schedule(retryDelay);
        else if (rerun && activeAccountId && useUserStore.getState().sessionStatus === "authenticated") schedule(0);
    }
}

async function pushPending(accountId: string, runGeneration: number, initial: AssetSyncState, assets: Awaited<ReturnType<typeof readAssetCanonicalState>>["assets"], signal: AbortSignal) {
    let state = initial;
    const localById = new Map(assets.map((asset) => [asset.id, asset]));
    const mediaUnavailable = new Set<string>();
    for (let attempts = 0; attempts < 200; attempts += 1) {
        if (!isCurrent(accountId, runGeneration)) return;
        const entry = Object.entries(state.records).find(
            ([id, record]) => record.pending && !(record.pending.kind === "upsert" && record.pending.rejectedCode) && !mediaUnavailable.has(id),
        );
        if (!entry) {
            if (mediaUnavailable.size) throw new Error("资产原文件暂时不可用");
            return;
        }
        const [assetId, record] = entry;
        const pending = record.pending!;
        let stage: "put" | "upload" | "delete" = pending.kind === "delete" ? "delete" : "put";
        try {
            let remote;
            if (pending.kind === "delete") {
                remote = await deleteAccountAsset(assetId, pending.baseVersion, pending.mutationId, signal);
            } else {
                const asset = localById.get(assetId);
                if (!asset) { state = planLocalAssetChanges(state, assets, nanoid); await replaceState(accountId, state); continue; }
                let original: Blob | null = null;
                try {
                    remote = await putAccountAsset(asset, pending.baseVersion, pending.mutationId, signal);
                } catch (error) {
                    if (error instanceof PlatformHttpError && (error.code === "ACCOUNT_ASSET_REQUEST_INVALID" || error.status === 400)) {
                        state = rejectAssetMutation(state, assetId, pending.mutationId, error.code || String(error.status || "INVALID"));
                        await replaceState(accountId, state);
                        continue;
                    }
                    if (!(error instanceof PlatformHttpError) || error.code !== "ACCOUNT_ASSET_MEDIA_INVALID" || pending.baseVersion !== null) throw error;
                    // The referenced cloud media is unavailable. Only create a new
                    // upload slot when the actual original is still readable here.
                    original = await readAccountAssetUploadBlob(asset, signal, true);
                    if (!original) throw error;
                    remote = await putAccountAsset(asset, pending.baseVersion, pending.mutationId, signal, { useLocalOriginal: true });
                }
                if (!remote.deleted && remote.media?.needsUpload) {
                    const blob = original || await readAccountAssetUploadBlob(asset, signal);
                    if (!blob) {
                        mediaUnavailable.add(assetId);
                        continue;
                    }
                    stage = "upload";
                    remote = await uploadAccountAssetContent(asset, blob, pending.uploadId, signal);
                }
            }
            state = confirmAssetMutation(state, assetId, pending.mutationId, remote.version);
            await replaceState(accountId, state);
        } catch (error) {
            if (stage === "upload" && isPermanentAssetContentRejection(error)) {
                state = rejectAssetMutation(state, assetId, pending.mutationId, error.code || String(error.status || "INVALID"));
                await replaceState(accountId, state);
                continue;
            }
            if (stage === "upload" && error instanceof PlatformHttpError && (error.code === "ACCOUNT_MEDIA_STORAGE_QUOTA_EXCEEDED" || error.status === 413)) {
                mediaUnavailable.add(assetId);
                continue;
            }
            if (error instanceof PlatformHttpError && error.code === "ACCOUNT_ASSET_MEDIA_INVALID") {
                // Keep the local mutation and let other assets in this queue sync.
                mediaUnavailable.add(assetId);
                continue;
            }
            if (!(error instanceof AccountAssetConflictError)) throw error;
            if (error.current.deleted) {
                const base = await readAssetCanonicalState();
                const applied = applyRemoteAssetFacts(state, base.assets, [{ id: assetId, version: error.current.version, deleted: true }]);
                await useAssetStore.getState().mergeAssetsPersisted(base.assets, applied.assets);
                state = applied.state;
            } else {
                state = rebaseAssetMutation(state, assetId, error.current.version, nanoid);
            }
            await replaceState(accountId, state);
        }
    }
    throw new Error("资产同步队列异常");
}

function isPermanentAssetContentRejection(error: unknown): error is PlatformHttpError {
    return error instanceof PlatformHttpError
        && (error.code === "ACCOUNT_ASSET_MEDIA_INVALID" || error.code === "ACCOUNT_ASSET_REQUEST_INVALID" || error.status === 422 || error.status === 400);
}

async function replaceState(accountId: string, state: AssetSyncState) {
    await updateAccountAssetSyncState(accountId, () => state);
}

function isCurrent(accountId: string, runGeneration: number) {
    const session = useUserStore.getState();
    return generation === runGeneration && activeAccountId === accountId
        && session.sessionStatus === "authenticated" && session.user?.id === accountId;
}

function stopCurrent() {
    generation += 1;
    controller?.abort();
    controller = undefined;
    rerun = false;
    if (retryTimer !== undefined && typeof window !== "undefined") window.clearTimeout(retryTimer);
    retryTimer = undefined;
}

function sameAssetList(left: unknown, right: unknown) {
    return JSON.stringify(left) === JSON.stringify(right);
}
