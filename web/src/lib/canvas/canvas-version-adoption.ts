import type { CanvasNodeData, CanvasNodeMetadata } from '@/types/canvas';
import { canvasCloudMediaContentPathForStorageKey, canvasCloudMediaStorageKey, parseCanvasCloudMediaStorageKey } from '@/services/canvas-cloud-media-identity';
export function localAgentVersion(node: CanvasNodeData | undefined, taskId: string) {
    if (!node || !['image', 'video'].includes(node.type)) return { present: false, selected: false };
    const data = node.metadata || {};
    const matches = (item: Pick<CanvasNodeMetadata, 'storageKey' | 'generationHistoryRecordId'>) => {
        const mediaId = parseCanvasCloudMediaStorageKey(item.storageKey)?.mediaId.replace(/^file:(task:)/, '$1');
        return mediaId?.startsWith('task:') ? mediaId === `task:${taskId}:0` : item.generationHistoryRecordId === `light:${taskId}:0`;
    };
    const cards = data.generationCards || [];
    if (data.deletedImageResults?.some(item => item.taskId === taskId && item.resultOrdinal === 0)
        || cards.some(card => card.taskId === taskId && data.deletedGenerationCardIds?.includes(card.id))) return { present: false, selected: false };
    const top = matches(data);
    const primary = data.images?.find(image => image.id === data.primaryImageId);
    const selectedCard = cards.find(card => card.id === data.selectedGenerationCardId);
    const present = top || (node.type === 'image' ? data.images?.some(matches) : cards.some(card => card.taskId === taskId && card.status === 'success')) || false;
    const selected = present && top && (!primary || matches(primary))
        && (!data.selectedGenerationCardId || selectedCard?.taskId === taskId && selectedCard.status === 'success');
    return { present, selected: !!selected };
}

export type VersionAdoption = { nodeId: string; taskId: string; status: 'saving' | 'failed'; error?: string };
const selection = (node: CanvasNodeData) => JSON.stringify([node.metadata?.storageKey, node.metadata?.primaryImageId, node.metadata?.selectedGenerationCardId]);

/** Change only the carrier's result binding, never its layout, prompt or history. */
export function bindCanvasVersion(node: CanvasNodeData, taskId: string): CanvasNodeData {
    if (!localAgentVersion(node, taskId).present) throw new Error('此版本已从画布移除，请先恢复结果');
    if (node.metadata?.generationCards?.some(card => card.status === 'loading')) throw new Error('节点正在生成，请完成后再采用版本');
    const recordId = `light:${taskId}:0`;
    const image = node.metadata?.images?.find(item => {
        const id = parseCanvasCloudMediaStorageKey(item.storageKey)?.mediaId.replace(/^file:(task:)/, '$1');
        return id?.startsWith('task:') ? id === `task:${taskId}:0` : item.generationHistoryRecordId === recordId;
    });
    const source = parseCanvasCloudMediaStorageKey(node.metadata?.storageKey);
    const storageKey = image?.storageKey || (source ? canvasCloudMediaStorageKey(node.type === 'video' ? 'video' : 'image', source.projectId, `task:${taskId}:0`) : undefined);
    if (!storageKey) throw new Error('此版本缺少画布素材引用，请重新打开画布后再试');
    return { ...node, metadata: { ...node.metadata,
        storageKey, content: canvasCloudMediaContentPathForStorageKey(storageKey) || image?.content,
        ...(image ? { naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, bytes: image.bytes, mimeType: image.mimeType } : {}),
        primaryImageId: image?.id, selectedGenerationCardId: undefined, generationHistoryRecordId: recordId,
        latestGeneratedPrimaryTaskId: undefined, cloudRestoreWarning: undefined,
    } };
}

/** Page-scoped optimistic display. Pending bindings never enter autosave/undo.
 * Only a successful existing adoption transaction commits to the document. */
export function createCanvasVersionAdoption(input: {
    read: () => CanvasNodeData[];
    commit: (nodeId: string, update: (node: CanvasNodeData) => CanvasNodeData) => void;
    active: () => boolean;
}) {
    let pending: VersionAdoption | undefined;
    let base = '';
    const listeners = new Set<() => void>();
    const publish = () => listeners.forEach(listener => listener());
    const project = (node: CanvasNodeData) => {
        if (!pending || node.id !== pending.nodeId || selection(node) !== base || node.metadata?.generationCards?.some(card => card.status === 'loading') || !localAgentVersion(node, pending.taskId).present) return node;
        return bindCanvasVersion(node, pending.taskId);
    };
    return {
        getSnapshot: () => pending,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        project,
        reconcile() {
            if (pending?.status !== 'failed') return;
            const current = input.read().find(node => node.id === pending!.nodeId);
            if (!current || !localAgentVersion(current, pending.taskId).present || (selection(current) !== base && !localAgentVersion(current, pending.taskId).selected)) {
                pending = undefined; publish();
            }
        },
        blocked: () => pending?.status === 'failed' ? '采用状态尚未确认，请在任务卡重试后再生成' : pending ? '正在保存采用版本，请完成后再生成' : undefined,
        async adopt(nodeId: string, taskId: string, submit: () => Promise<unknown>) {
            if (!input.active()) throw new Error('画布编辑位置已改变');
            if (pending?.status === 'saving') throw new Error('正在保存采用版本，请稍候');
            if (pending && (pending.nodeId !== nodeId || pending.taskId !== taskId)) throw new Error('上一次采用状态尚未确认，请先重试原版本');
            const node = input.read().find(item => item.id === nodeId);
            if (!node) throw new Error('节点已从画布移除');
            bindCanvasVersion(node, taskId); // Validate before exposing a preview.
            base = selection(node);
            const operation: VersionAdoption = { nodeId, taskId, status: 'saving' };
            pending = operation; publish();
            try {
                await submit();
                if (!input.active()) return;
                const current = input.read().find(item => item.id === nodeId);
                if (!current || !localAgentVersion(current, taskId).present) throw new Error('此版本已从画布移除，未恢复已删除结果');
                if (selection(current) !== base && !localAgentVersion(current, taskId).selected) throw new Error('你已切换节点结果，请重新确认要采用的版本');
                input.commit(nodeId, latest => bindCanvasVersion(latest, taskId));
                pending = undefined; publish();
            } catch (error) {
                if (input.active()) {
                    const current = input.read().find(item => item.id === nodeId);
                    pending = current && localAgentVersion(current, taskId).present && (selection(current) === base || localAgentVersion(current, taskId).selected)
                        ? { ...operation, status: 'failed', error: error instanceof Error ? error.message : '采用状态保存失败，请重试' } : undefined;
                    publish();
                }
                throw error;
            } finally {
                if (!input.active()) { pending = undefined; publish(); }
            }
        },
    };
}
