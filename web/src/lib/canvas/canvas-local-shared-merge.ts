import { canvasGenerationKind } from "./canvas-generation-target-kind";
import type { CanvasProject } from '@/stores/canvas/use-canvas-store';
import { canvasEditItemPath, createCanvasEditStampLookup, compareCanvasEditStamps } from './canvas-edit-order';
import { createCanvasCloudReceiptReconciler, planCanvasCloudReceiptPatch } from './canvas-cloud-receipt-patch';
import { createCanvasSharedTextDocument, mergeCanvasSharedTextStates } from './canvas-shared-text-document';

/** Reuses the cloud property contract while holding the existing IndexedDB
 * persistence lock. Legacy/unbound projects keep their recovery-copy guard. */
export function mergeCanvasLocalSharedProject(current: CanvasProject, incoming: CanvasProject): CanvasProject | null {
    if (!current.sharedText || !incoming.sharedText || !current.cloud?.cloudProjectId
        || current.cloud.cloudProjectId !== incoming.cloud?.cloudProjectId || current.cloud.userId !== incoming.cloud.userId
        || !current.editOrder || !incoming.editOrder) return null;
    const currentStamp = createCanvasEditStampLookup(current.editOrder);
    for (const [path, stamp] of Object.entries(incoming.editOrder.fields)) {
        const saved = currentStamp(path);
        if (saved && compareCanvasEditStamps(stamp, saved) === undefined) return null;
    }
    const paths = planCanvasCloudReceiptPatch(current.editOrder, incoming);
    const reconcile = createCanvasCloudReceiptReconciler(paths, { canvas: { backgroundMode: incoming.backgroundMode, showImageInfo: incoming.showImageInfo ?? false,
        recentEditedNodeIds: incoming.recentEditedNodeIds ?? [], viewport: incoming.viewport ?? { x: 0, y: 0, k: 1 } } }, incoming);
    const merged = { ...current, ...reconcile({ ...current, activeChatId: current.activeChatId ?? null, showImageInfo: current.showImageInfo ?? false }),
        editOrder: { version: 1 as const, fields: { ...current.editOrder.fields, ...Object.fromEntries(paths.map(path => [path, incoming.editOrder!.fields[path]])) } },
        sharedText: mergeCanvasSharedTextStates(current.sharedText, incoming.sharedText),
        updatedAt: incoming.updatedAt > current.updatedAt ? incoming.updatedAt : current.updatedAt };
    // Task receipts deliberately carry no new user-edit timestamp. The local
    // canonical snapshot is also the cloud save source, so equal-stamp terminal
    // facts must survive this merge. Never change card membership or selection.
    const incomingStamp = createCanvasEditStampLookup(incoming.editOrder);
    const incomingNodes = new Map(incoming.nodes.map(node => [node.id, node]));
    merged.nodes = merged.nodes.map(node => {
        const source = incomingNodes.get(node.id);
        if (!source || source.type !== node.type || !node.metadata?.generationCards?.length) return node;
        const path = `${canvasEditItemPath('nodes', node.id)}.data.generationCards`;
        const saved = currentStamp(path), received = incomingStamp(path);
        const equalEvidence = Boolean(saved && received && compareCanvasEditStamps(received, saved) === 0);
        // Legacy cloud cards can predate property stamps. Without stamps,
        // only matching existing terminal facts may carry local runtime below.
        if (!equalEvidence && (saved || received)) return node;
        const receipts = new Map(source.metadata?.generationCards?.map(card => [card.id, card]));
        let changed = false;
        const generationCards = node.metadata.generationCards.map(card => {
            const receipt = receipts.get(card.id);
            if (!equalEvidence || !receipt?.taskId || receipt.taskId !== card.taskId || receipt.kind !== card.kind
                || (card.status !== 'loading' && card.status !== 'paused')
                || (receipt.status !== 'success' && receipt.status !== 'error')
                || node.metadata?.deletedGenerationCardIds?.includes(card.id)) return card;
            changed = true;
            return receipt;
        });
        let next = changed ? { ...node, metadata: { ...node.metadata, generationCards } } : node;
        // A cloud reconstruction has cards but no local run identity. Preserve
        // the matching terminal observation too, otherwise the canonical save
        // source can never acknowledge the still-mounted page's exact content.
        // Only an identical selected terminal card can authorize this adoption;
        // a stale page must not resume a task or overwrite a different run.
        const local = source.metadata;
        // Cloud continuity uses the task id as run id; an existing card keeps
        // its original card id. Both identities must resolve to the same card.
        const card = generationCards.find(card => card.id === local?.selectedGenerationCardId
            && (card.id === local?.generationRunId || card.taskId === local?.generationRunId));
        const receipt = card && receipts.get(card.id);
        const taskKey = card?.kind === 'video' ? 'videoTaskId' : card?.kind === 'image' ? 'imageTaskId' : 'audioTaskId';
        if (card?.taskId && canvasGenerationKind(node.type) === card.kind && receipt?.taskId === card.taskId && receipt.kind === card.kind
            && (card.status === 'success' || card.status === 'error') && receipt.status === card.status
            && local?.status === card.status && local.selectedGenerationCardId === card.id
            && next.metadata?.selectedGenerationCardId === card.id
            && !next.metadata.deletedGenerationCardIds?.includes(card.id)
            && (!next.metadata.generationRunId || next.metadata.generationRunId === card.id || next.metadata.generationRunId === card.taskId)
            && ['videoTaskId', 'imageTaskId', 'audioTaskId'].every(key => {
                const savedTask = next.metadata?.[key as typeof taskKey];
                const localTask = local[key as typeof taskKey];
                return key === taskKey ? (!savedTask || savedTask === card.taskId) && (!localTask || localTask === card.taskId) : !savedTask && !localTask;
            })) {
            const observation = { status: local.status, generationRunId: local.generationRunId,
                [taskKey]: local[taskKey], ...(card.kind === 'video' ? { videoTaskProvider: local.videoTaskProvider } : {}) };
            if (Object.entries(observation).some(([key, value]) => next.metadata?.[key as keyof typeof next.metadata] !== value)) {
                next = { ...next, metadata: { ...next.metadata, ...observation } };
            }
        }
        return next;
    });
    // Both trusted local snapshots already project this exact text state.
    // Position/viewport saves do not need to decode and walk all shared fields.
    if (current.sharedText.state === incoming.sharedText.state) return merged;
    const text = createCanvasSharedTextDocument(merged.sharedText);
    try { return { ...text.project(merged), title: text.title() || merged.title }; }
    finally { text.destroy(); }
}
