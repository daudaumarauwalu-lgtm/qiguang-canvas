import { readPlatformJson } from './platform-http-error';
export async function requestCanvasSpacing(accountId: string, update?: { gap: number; initialize?: boolean }) {
    const response = await fetch('/api/v1/canvas-preferences', {
        credentials: 'include',
        ...(update ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId, nodeArrangementGap: update.gap, initialize: update.initialize === true }) } : {}),
    });
    const data = await readPlatformJson<{ accountId: string; nodeArrangementGap: number | null }>(response);
    if (data.accountId !== accountId || (data.nodeArrangementGap !== null && (!Number.isInteger(data.nodeArrangementGap) || data.nodeArrangementGap < 0 || data.nodeArrangementGap > 128 || data.nodeArrangementGap % 4 !== 0))) throw new Error('画布设置响应无效');
    return data.nodeArrangementGap;
}
