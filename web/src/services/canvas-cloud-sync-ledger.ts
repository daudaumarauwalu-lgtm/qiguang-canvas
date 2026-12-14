import { canvasDatabaseName } from "#canvas-database-scope";
import localforage from "localforage";
import { mayUseCanvasPagePersistence } from "./canvas-page-persistence";
import { timeCanvasSave } from "./canvas-save-timing";

import { decodeCanvasLedgerResponsive } from "./canvas-cloud-sync-ledger-decoder";
import type { CanvasCloudSyncLedger } from "@/types/canvas-cloud-sync";

type LedgerStorage = {
    getItem<T>(key: string): Promise<T | null>;
    setItem<T>(key: string, value: T): Promise<T | void>;
};

export type CanvasCloudSyncLedgerRepository = {
    get(userId: string, localProjectId: string): Promise<CanvasCloudSyncLedger | null>;
    put(ledger: CanvasCloudSyncLedger): Promise<void>;
};

export const canvasCloudSyncStorage = localforage.createInstance({ name: canvasDatabaseName(), storeName: "canvas_cloud_sync_v1" });
// Only failed writes for a mounted, confirmed cloud editor enter this map.
// Normal reads still go to IndexedDB, preserving cross-tab coordination.
type PendingLedger = { value: CanvasCloudSyncLedger; checkpoint: string };
const pageLedgers = new Map<string, PendingLedger>();

export function canvasCloudSyncLedgerKey(userId: string, localProjectId: string) {
    return `v1:${canvasCloudSyncIdentityKey(userId, localProjectId)}`;
}

export function canvasCloudSyncIdentityKey(userId: string, localProjectId: string) {
    return `${encodeURIComponent(userId)}:${encodeURIComponent(localProjectId)}`;
}

/** Opening and conflict observation share the same cross-tab adoption boundary. */
export function canvasCloudProjectOpenLockName(userId: string, cloudProjectId: string) {
    return `infinite-canvas:canvas-cloud-open:${encodeURIComponent(userId)}:${encodeURIComponent(cloudProjectId)}`;
}

export function createCanvasCloudSyncLedgerRepository(storage: LedgerStorage = canvasCloudSyncStorage, allowPage = mayUseCanvasPagePersistence): CanvasCloudSyncLedgerRepository {
    const pending = storage === canvasCloudSyncStorage ? pageLedgers : new Map<string, PendingLedger>();
    // The coordinator holds its existing cross-tab ledger lock around get/put.
    const checkpoint = async (key: string) => JSON.stringify(await storage.getItem(key));
    const assertCurrent = async (key: string, memory: PendingLedger) => {
        const value = memory.value;
        if (!allowPage(value.localProjectId, value.userId, value.cloudProjectId) || (await checkpoint(key)) !== memory.checkpoint || !allowPage(value.localProjectId, value.userId, value.cloudProjectId)) {
            throw Object.assign(new Error("本页同步状态已失效，请重新打开云端画布"), { code: "LEDGER_PAGE_STALE" });
        }
    };
    return {
        async get(userId, localProjectId) {
            const key = canvasCloudSyncLedgerKey(userId, localProjectId);
            const memory = pending.get(key);
            if (memory) {
                await assertCurrent(key, memory);
                const decoded = await timeCanvasSave(localProjectId, "ledger-decode", () => decodeCanvasLedgerResponsive(memory.value, userId, localProjectId));
                await assertCurrent(key, memory);
                return decoded;
            }
            const value = await timeCanvasSave(localProjectId, "ledger-storage", () => storage.getItem<CanvasCloudSyncLedger>(key));
            if (!value) return null;
            if (value.userId !== userId || value.localProjectId !== localProjectId) throw ledgerIdentityMismatch();
            return timeCanvasSave(localProjectId, "ledger-decode", () => decodeCanvasLedgerResponsive(value, userId, localProjectId));
        },
        async put(value) {
            const decoded = await decodeCanvasLedgerResponsive(value, value.userId, value.localProjectId);
            const key = canvasCloudSyncLedgerKey(decoded.userId, decoded.localProjectId);
            const memory = pending.get(key);
            if (memory) await assertCurrent(key, memory);
            try {
                await storage.setItem(key, decoded);
                pending.delete(key);
            } catch (error) {
                // Never send a new create without a durable creation identity.
                if (!decoded.cloudProjectId || !decoded.confirmedRevision || !allowPage(decoded.localProjectId, decoded.userId, decoded.cloudProjectId)) throw error;
                const previous = memory?.checkpoint ?? (await checkpoint(key));
                if (!allowPage(decoded.localProjectId, decoded.userId, decoded.cloudProjectId)) throw error;
                pending.set(key, { value: structuredClone(decoded), checkpoint: previous });
            }
        },
    };
}

function ledgerIdentityMismatch() {
    return Object.assign(new Error("云同步账本身份不匹配"), { code: "LEDGER_IDENTITY_MISMATCH" });
}
