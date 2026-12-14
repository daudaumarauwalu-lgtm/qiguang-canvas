import { createAtomicLocalStore } from "@/lib/atomic-local-store";
import { canvasCloudSyncStorage as storage } from "@/services/canvas-cloud-sync-ledger";

const atomic = createAtomicLocalStore({
    name: () => String(storage.config("name")),
    storeName: () => String(storage.config("storeName")),
    initialize: () => storage.ready(),
});

// Recovery metadata shares the existing database, outside document/ledger keys.
export const canvasHistoryRecoveryStorage = {
    getItem: <T>(key: string) => atomic.getItem<T>(`history-recovery:${key}`),
    setItem: <T>(key: string, value: T) => atomic.updateItem<T>(`history-recovery:${key}`, () => value),
    updateItem: <T>(key: string, update: (current: T | null) => T) => atomic.updateItem(`history-recovery:${key}`, update),
};

export type RecoveryCheckReason = "confirmed" | "local-chat" | "content" | "edit-order" | "media" | "media-missing" | "invalid-document" | "unavailable" | "access" | "missing" | "trashed" | "local-only";
export type RecoveryCheckRecord = { fingerprint: string; checkedAt: number; reason: RecoveryCheckReason; signal?: string; ruleVersion?: number };
export type RecoveryCheckRecords = Record<string, RecoveryCheckRecord>;
export const RECOVERY_CHECK_EVENT = "canvas-recovery-check-requested";
export const RECOVERY_CHANNEL = "canvas-recovery-check-v1";
export const RECOVERY_ACTIVITY_EVENT = 'canvas-recovery-activity';
export type RecoveryActivity = { userId: string; cloudProjectId: string; activity: 'queued' | 'running' | 'offline' | 'unsupported' | 'failed' | 'finished' };
export function publishRecoveryActivity(detail: RecoveryActivity) {
    window.dispatchEvent(new CustomEvent(RECOVERY_ACTIVITY_EVENT, { detail }));
    try { const channel = new BroadcastChannel(RECOVERY_CHANNEL); channel.postMessage(detail); channel.close(); }
    catch { /* Same-page feedback still works without BroadcastChannel. */ }
}

export function requestCanvasRecoveryCheck(userId: string, cloudProjectId: string, signal: string) {
    if (typeof window === "undefined") return;
    if (signal.startsWith('manual:')) publishRecoveryActivity({ userId, cloudProjectId, activity: !navigator.onLine ? 'offline' : !navigator.locks ? 'unsupported' : 'queued' });
    const detail = { userId, cloudProjectId, signal };
    window.dispatchEvent(new CustomEvent(RECOVERY_CHECK_EVENT, { detail }));
    if (typeof BroadcastChannel !== "undefined") {
        try {
            const channel = new BroadcastChannel(RECOVERY_CHANNEL);
            channel.postMessage(detail);
            channel.close();
        } catch { /* Optional cross-page wakeup must not fail an acknowledged save. */ }
    }
}
export const readRecoveryCheckRecords = (userId: string) => canvasHistoryRecoveryStorage.getItem<RecoveryCheckRecords>(`copies:${userId}`);
export const writeRecoveryCheckRecords = (userId: string, records: RecoveryCheckRecords) => canvasHistoryRecoveryStorage.setItem(`copies:${userId}`, records);
export const recoveryCheckMessage: Record<RecoveryCheckReason, string> = {
    confirmed: "已核对，正在确认本机记录可安全移除",
    "local-chat": "含有仅保存在这份副本中的聊天内容，已保留",
    content: "尚未找到完整覆盖这份修改的云端版本，已保留",
    "edit-order": "这份修改含有离线时未校准的编辑记录，无法确定与另一设备的先后顺序，已保留；重新联网不会改写原编辑时间",
    media: "旧副本中的部分素材尚未对应到已确认的云端原件，已保留",
    "media-missing": "云端原件暂不可用，已保留",
    "invalid-document": "这份副本的内容格式暂时无法核对，已保留",
    unavailable: "本次未能完成核对，稍后自动重试",
    access: "当前账号暂时无法核对这份云端内容，恢复访问后可重新核对",
    missing: "未找到当前账号可核对的云端画布，已保留",
    trashed: "云端画布已在回收站，恢复后可继续核对；本机副本暂时保留",
    "local-only": "没有可核对的云端画布，已保留",
};
