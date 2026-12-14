import { validateCanvasCloudSyncLedger } from './canvas-cloud-sync-ledger-codec';

self.onmessage = ({ data }: MessageEvent<{ id: number; value: unknown; userId: string; localProjectId: string }>) => {
    try {
        validateCanvasCloudSyncLedger(data.value, data.userId, data.localProjectId);
        self.postMessage({ id: data.id, validated: true });
    }
    catch (error) {
        const failure = error as Error & { code?: string; field?: string; reason?: string };
        self.postMessage({ id: data.id, error: { message: failure.message, code: failure.code, field: failure.field, reason: failure.reason } });
    }
};
