import { decodeCanvasCloudSyncLedger } from './canvas-cloud-sync-ledger-codec';
import type { CanvasCloudSyncLedger } from '@/types/canvas-cloud-sync';

type Reply = { id: number; validated?: true; error?: { message: string; code?: string; field?: string; reason?: string } };
let worker: Worker | undefined;
let unavailable = false;
let sequence = 0;
const pending = new Map<number, { resolve: () => void; reject: (error: Error) => void; fallback: () => void }>();

/** One page-owned worker runs the existing pure validator. It owns no storage,
 * save queue or account state; cross-tab locks stay around the caller's read/write.
 * Unsupported/failed worker transport falls back to the same strict decoder. */
export async function decodeCanvasLedgerResponsive(value: unknown, userId: string, localProjectId: string): Promise<CanvasCloudSyncLedger> {
    if (unavailable || typeof Worker === 'undefined') return decodeCanvasCloudSyncLedger(value, userId, localProjectId);
    if (!worker) {
        try {
            worker = new Worker(new URL('./canvas-cloud-sync-ledger.worker.ts', import.meta.url), { type: 'module' });
            worker.onmessage = ({ data }: MessageEvent<Reply>) => {
                const request = pending.get(data.id);
                if (!request) return;
                pending.delete(data.id);
                if (data.error) request.reject(Object.assign(new Error(data.error.message), data.error));
                else if (data.validated === true) request.resolve();
                else request.reject(new Error('同步记录校验未完成'));
            };
            worker.onerror = worker.onmessageerror = () => {
                worker?.terminate(); worker = undefined; unavailable = true;
                const requests = [...pending.values()]; pending.clear();
                requests.forEach(request => request.fallback());
            };
        } catch { unavailable = true; return decodeCanvasCloudSyncLedger(value, userId, localProjectId); }
    }
    // Pin one private snapshot for both success and fallback. The worker validates
    // an exact transport copy; returning its acknowledgement avoids cloning and
    // sending the whole ledger back a second time. No values are cached or reused
    // between reads, and the caller cannot change this snapshot while it waits.
    const snapshot = structuredClone(value);
    return new Promise((resolve, reject) => {
        const id = ++sequence;
        const fallback = () => { try { resolve(decodeCanvasCloudSyncLedger(snapshot, userId, localProjectId)); } catch (error) { reject(error); } };
        pending.set(id, { resolve: () => resolve(snapshot as CanvasCloudSyncLedger), reject, fallback });
        try { worker!.postMessage({ id, value: snapshot, userId, localProjectId }); }
        catch (error) { pending.delete(id); reject(error); }
    });
}
