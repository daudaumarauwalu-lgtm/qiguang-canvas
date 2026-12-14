import localforage from "localforage";

import "@/lib/localforage-storage";
import { createAtomicLocalStore } from "@/lib/atomic-local-store";
import { emptyAssetSyncState, type AssetSyncState } from "./account-asset-sync-state";

const PREFIX = "infinite-canvas:account_asset_sync:";
const store = createAtomicLocalStore({
    name: () => String(localforage.config("name") || "infinite-canvas"),
    storeName: () => String(localforage.config("storeName") || "app_state"),
    initialize: () => localforage.ready(),
});

export async function readAccountAssetSyncState(accountId: string) {
    return parse(await store.getItem<unknown>(key(accountId)));
}

export async function updateAccountAssetSyncState(accountId: string, update: (current: AssetSyncState) => AssetSyncState) {
    return store.updateItem<string>(key(accountId), (current) => JSON.stringify(update(parse(current))));
}

function parse(value: unknown): AssetSyncState {
    if (value === null || value === undefined) return emptyAssetSyncState();
    const parsed = typeof value === "string" ? JSON.parse(value) as unknown : value;
    if (!parsed || typeof parsed !== "object" || (parsed as { version?: unknown }).version !== 1) throw new Error("资产同步记录已损坏");
    const records = (parsed as { records?: unknown }).records;
    if (!records || typeof records !== "object" || Array.isArray(records)) throw new Error("资产同步记录已损坏");
    return parsed as AssetSyncState;
}

function key(accountId: string) { return `${PREFIX}${encodeURIComponent(accountId)}`; }
