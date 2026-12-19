import { canvasGenerationKind } from "./canvas-generation-target-kind";
import type { CanvasGenerationCard, CanvasNodeData, CanvasNodeImage, CanvasNodeMetadata } from "@/types/canvas";
import type { CanvasTaskObservationIdentity, CanvasTaskObservationPhase } from "./canvas-node-observation";
import type { GenerationProgressObservation } from "@/services/api/generation-progress";

export type CanvasGenerationTaskFacts = { id: string; status: string; createdAt?: string; stoppedAt?: string; resultCount?: number; submissionClosed?: boolean; needsReview?: boolean; delivery?: "saving" | "review" | "registering" | "ready"; error?: string };

/** A completed batch disappears only when every result of that exact task is in history. */
export function canvasGenerationCardHasHistoryResults(node: CanvasNodeData, card: CanvasGenerationCard, records: readonly { id: string }[], task?: CanvasGenerationTaskFacts) {
    if (!card.taskId) return false;
    if (isCanvasGenerationCardHistoryRecoveryPending(node, card)) return records.some(record => record.id.startsWith(`light:${card.taskId}:`));
    if (!['loading', 'paused'].includes(card.status) || task?.id !== card.taskId || task.status !== 'completed'
        || !Number.isSafeInteger(task.resultCount) || !task.resultCount || task.resultCount < 1 || task.resultCount > records.length) return false;
    const ids = new Set(records.map(record => record.id));
    return Array.from({ length: task.resultCount }, (_, ordinal) => `light:${card.taskId}:${ordinal}`).every(id => ids.has(id));
}

export function canvasGenerationCardHistoryPresentation(card: CanvasGenerationCard, recoveryPending: boolean, task?: CanvasGenerationTaskFacts) {
    const completed = card.taskId && task?.id === card.taskId && task.status === 'completed';
    if (card.failureStage === 'saving') return { label: '视频保存失败', detail: card.error || '结果保存未完成，请查看保存状态' };
    if (completed && (card.status === 'loading' || card.status === 'paused')) return { label: '结果已生成', detail: '正在接收并整理结果' };
    if (card.status === 'loading') return { label: '生成中', detail: '任务仍在后台继续运行' };
    if (card.status === 'paused') return { label: '等待恢复', detail: card.error || '任务仍在保留，恢复后会继续显示' };
    return recoveryPending ? { label: '结果已生成', detail: '结果已生成，历史记录待恢复' }
        : { label: '生成失败', detail: card.error || '生成失败，请稍后再试' };
}

/** Select an existing task fact for the status surface, never a global subscription. */
export function canvasNodeStatusTaskId(node: CanvasNodeData) {
    return selectedCanvasGenerationCardView(node)?.card.taskId
        || (canvasGenerationKind(node.type) === "image" ? node.metadata?.imageTaskId : node.type === "video" ? node.metadata?.videoTaskId : node.type === "audio" ? node.metadata?.audioTaskId : undefined);
}

/** A historical video card may display its own receipt, but cannot query the node's newer run. */
export function canvasVideoReviewOwnsSelection(node: CanvasNodeData) {
    if (node.type !== "video" || !node.metadata?.selectedGenerationCardId) return true;
    const card = node.metadata.generationCards?.find(item => item.id === node.metadata?.selectedGenerationCardId
        && item.kind === "video" && !node.metadata?.deletedGenerationCardIds?.includes(item.id));
    return Boolean(card && canvasGenerationCardOwnsNodeTask(node, card));
}

/** Derive wording from existing task and billing facts; a refund alone never proves unknown acceptance. */
export function canvasVideoReviewPresentation(node: CanvasNodeData, task?: CanvasGenerationTaskFacts) {
    const taskId = canvasNodeStatusTaskId(node);
    if (!taskId || task?.id !== taskId || task.status !== "submission_unknown") {
        return { title: "查询已暂停", detail: node.metadata?.errorDetails || "原任务已保留，可核对平台是否已有处理结果。" };
    }
    const billing = node.metadata?.generationBilling?.[taskId];
    const refunded = billing?.status === "settled" && billing.consumedCredits === 0
        && billing.refundedCredits === billing.reservedCredits && billing.refundedCredits > 0;
    return {
        title: "提交未确认",
        detail: `本次提交未收到模型确认。${refunded ? `已退回 ${billing.refundedCredits} 积分。` : ""}核对仅查看平台是否已有处理结果。`,
    };
}

function isClosedUnrecoverableTaskFact(task?: CanvasGenerationTaskFacts) {
    if (!task || task.submissionClosed !== true || task.delivery === "review") return false;
    return task.status === "submission_unknown"
        || ((task.status === "processing" || task.status === "queued") && task.needsReview === true);
}

export function canvasNodeLoadingLabel(node: CanvasNodeData, task?: CanvasGenerationTaskFacts, recovering = false) {
    const taskId = canvasNodeStatusTaskId(node);
    const card = node.metadata?.generationCards?.find(item => item.taskId === taskId && !node.metadata?.deletedGenerationCardIds?.includes(item.id));
    if (taskId && task?.id === taskId && (card
        ? canvasGenerationStatusTiming(card, true, 0, undefined, task).completed
        : task.status === "completed")) return "结果已生成，正在恢复";
    if (taskId && task?.id === taskId && isClosedUnrecoverableTaskFact(task)) return "生成失败";
    if (taskId && task?.id === taskId && task.status === "submission_unknown") return "提交未确认";
    if (taskId && task?.id === taskId && task.status === "failed") return "生成失败";
    return recovering ? "连接恢复中" : "生成中";
}

/** Presentation only: an interrupted query and a completed server task are different facts. */
export function canvasGenerationStatusTiming(card: CanvasGenerationCard, observing: boolean, now: number, progress?: GenerationProgressObservation, task?: CanvasGenerationTaskFacts) {
    const sample = !card.taskId || !progress?.taskId || progress.taskId === card.taskId ? progress : undefined;
    const remote = card.taskId && task?.id === card.taskId ? task : undefined;
    // The project receipt can arrive while the initial synchronous POST is still open.
    // Its public "processing" includes submission and does not prove provider acceptance.
    const awaitingReceipt = !sample || ["preparing", "confirming", "submitting"].includes(sample.stage);
    const closedUnrecoverable = isClosedUnrecoverableTaskFact(remote);
    const reviewPending = !closedUnrecoverable && Boolean(remote?.needsReview || remote?.delivery === "review");
    let runtime = sample;
    if (remote && awaitingReceipt && !reviewPending && !closedUnrecoverable && card.status === "loading") {
        const stage = remote.delivery === "saving" || remote.delivery === "registering" ? "delivering"
            : remote.status === "processing" ? "platform-processing" : remote.status === "queued" ? "accepted" : undefined;
        if (stage) runtime = { stage, taskId: remote.id, createdAt: remote.createdAt };
    }
    // A stale progress sample cannot restart a task already stopped by the
    // matching server receipt. These are display facts, never billing writes.
    const terminal = remote && ["completed", "submission_unknown", "failed"].includes(remote.status) ? remote.status : runtime?.taskStatus;
    const completed = terminal === "completed";
    const unconfirmed = terminal === "submission_unknown" && !closedUnrecoverable;
    const failed = terminal === "failed" || closedUnrecoverable;
    const stopped = unconfirmed || failed || reviewPending;
    const observationPaused = !stopped && card.status === "loading" && !observing;
    const running = !stopped && card.status === "loading" && observing;
    const paused = unconfirmed || (!failed && (reviewPending || card.status === "paused" || observationPaused));
    // A cloud-created card can arrive before its browser observer attaches.
    // No stopped time/error means we are connecting, not that the user paused.
    const connecting = !stopped && !observing && !!card.taskId && !card.error && !card.finishedAt
        && (card.status === "loading" || card.status === "paused");
    const parsedStart = Date.parse(runtime?.createdAt || remote?.createdAt || "");
    const startedAt = Number.isFinite(parsedStart) ? parsedStart : card.startedAt;
    const parsedStop = Date.parse((stopped ? remote?.stoppedAt || runtime?.stoppedAt : runtime?.stoppedAt || (remote?.status === "completed" ? remote.stoppedAt : undefined)) || "");
    // finishedAt can be an earlier local pause/failure. It never proves server completion.
    const endedAt = completed || stopped ? (Number.isFinite(parsedStop) && parsedStop >= startedAt ? parsedStop : undefined)
        : running ? now : card.finishedAt;
    return {
        runtime, running, paused, observationPaused, connecting, completed, unconfirmed, failed,
        delivering: running && (completed || runtime?.stage === "delivering" || runtime?.stage === "ready"),
        elapsedMs: endedAt === undefined ? undefined : Math.max(0, endedAt - startedAt),
        elapsedLabel: completed ? "生成用时" : stopped ? "本次已等待" : paused ? "暂停前已等待" : "已等待",
    };
}

export type CanvasGenerationProgress = GenerationProgressObservation;
export function canvasGenerationProgress(value: CanvasGenerationProgress, kind?: CanvasGenerationCard["kind"]) {
    const labels = { preparing: kind === "audio" ? "正在准备声音样本" : "正在准备参考素材", confirming: "正在确认生成位置", submitting: "正在发送请求至服务器", "platform-processing": "平台正在处理", accepted: "已送达服务器，排队生成中", processing: "服务器已接收，正在生成中", delivering: "结果已生成，正在下载保存", ready: "已完成准备显示" };
    const real = typeof value.progress === "number" && Number.isFinite(value.progress) && value.progress >= 0 && value.progress <= 100;
    const stages = { preparing: 0, confirming: 0, submitting: 0, "platform-processing": 0, accepted: 10, processing: 20, delivering: 99, ready: 100 };
    const label = value.stage === "preparing" && value.referenceTotal
        ? `${labels.preparing}（${value.referenceCompleted || 0}/${value.referenceTotal}）${value.retryingReference ? `，正在重试第${value.retryingReference}份` : ""}` : labels[value.stage];
    return { percent: value.stage === "ready" ? 100 : real ? Math.min(99, Math.floor(value.progress!)) : stages[value.stage], label, estimated: !real && value.stage !== "ready" };
}
/** Current video task only; historical failures must not stop a newer task. */
export function canvasVideoTaskSaveFailed(node: CanvasNodeData) {
    if (node.type !== "video") return false;
    const metadata = node.metadata;
    return Boolean(metadata?.generationCards?.some(card => card.kind === "video" && card.failureStage === "saving"
        && !metadata.deletedGenerationCardIds?.includes(card.id)
        && (metadata.videoTaskId ? card.taskId === metadata.videoTaskId : card.id === metadata.selectedGenerationCardId)));
}

export function selectedCanvasGenerationCard(node: CanvasNodeData) {
    return node.metadata?.generationCards?.find((card) => card.id === node.metadata?.selectedGenerationCardId && card.status !== "success");
}

/** Shared selection intent for image binding and its terminal observation. */
export function canvasImageTaskOwnsPrimarySelection(metadata: CanvasNodeMetadata, taskId: string) {
    if (!metadata.selectedGenerationCardId) return metadata.latestGeneratedPrimaryTaskId === taskId;
    return Boolean(metadata.generationCards?.some(item => item.id === metadata.selectedGenerationCardId
        && item.kind === "image" && item.taskId === taskId && !metadata.deletedGenerationCardIds?.includes(item.id)));
}

export type CanvasGenerationCardView = {
    card: CanvasGenerationCard;
    failedImages: CanvasNodeImage[];
    displayFailedImage?: CanvasNodeImage;
    recoveryImage?: CanvasNodeImage;
    historyRecoveryPending: boolean;
    selectable: boolean;
    retryMode: "query-original" | "regenerate";
};

/** Derive the selected task's surface/history state without rewriting persisted task facts. */
export function resolveCanvasGenerationCardView(node: CanvasNodeData, card: CanvasGenerationCard): CanvasGenerationCardView {
    const ownedImages = card.kind === "image" ? canvasGenerationCardImages(node, card) : [];
    const failedImages = ownedImages
        .filter((image) => image.status === "error")
        .slice()
        .sort((left, right) => (left.generationResultOrdinal ?? Number.MAX_SAFE_INTEGER) - (right.generationResultOrdinal ?? Number.MAX_SAFE_INTEGER));
    const terminalSlotFailure = card.status === "success" ? failedImages[0] : undefined;
    const recoveryImage = card.status === "success" && !card.resultIds?.length
        ? ownedImages.find((image) => image.status === "success" && Boolean(image.storageKey || image.content) && !image.generationHistoryRecordId)
        : undefined;
    const mediaRecoveryPending = (card.kind === "video" || card.kind === "audio")
        && card.status === "success"
        && !card.resultIds?.length
        && node.metadata?.selectedGenerationCardId === card.id
        && Boolean(node.metadata.content || node.metadata.storageKey);
    const historyRecoveryPending = Boolean(recoveryImage || mediaRecoveryPending);
    // Only the card that owns the node's current run/task may speak for the node's
    // settled status; a historical card must never inherit a newer run's reason.
    const ownsNodeStatus = canvasGenerationCardOwnsNodeTask(node, card);
    // Batch failures are recorded on their result slot before (and sometimes
    // without) the node-level reason, and failed slots are not part of the cloud
    // document. The card text must therefore also resolve from the slot it owns.
    const failureText = terminalSlotFailure?.errorDetails || card.error
        || failedImages[0]?.errorDetails
        || (ownsNodeStatus ? node.metadata?.errorDetails : undefined);
    // A card can outlive its run without a terminal observation of its own: an
    // interrupted page or a blocked original-task recovery settles the node while the
    // card keeps its last "loading" value. Presenting the settled error is what keeps
    // the overlay from hiding the reason behind a permanent 0% spinner.
    const staleLoadingFailure = card.status === "loading" && ownsNodeStatus && node.metadata?.status === "error";
    // A restored success card can keep its own failed result's reason after the cloud
    // document dropped that failed slot; it is the same failure surface as a local one.
    const recordedSlotFailure = card.status === "success" && Boolean(card.error);
    const displayCard = terminalSlotFailure || staleLoadingFailure || recordedSlotFailure
        ? { ...card, status: "error" as const, error: failureText || "生成失败，请稍后再试" }
        : !card.error && failureText && (card.status === "error" || card.status === "paused")
          ? { ...card, error: failureText }
          : card;
    return {
        card: displayCard,
        failedImages,
        displayFailedImage: terminalSlotFailure,
        recoveryImage,
        historyRecoveryPending,
        selectable: displayCard.status !== "success" || historyRecoveryPending,
        retryMode: card.taskId && [node.metadata?.imageTaskId, node.metadata?.videoTaskId, node.metadata?.audioTaskId].includes(card.taskId) ? "query-original" : "regenerate",
    };
}

/** A successful panorama card can still be waiting for its own pixels to be displayed. */
export function selectedCanvasPanoramaResultCard(node: CanvasNodeData) {
    const metadata = node.metadata;
    const resultId = metadata?.generationHistoryRecordId;
    if (node.type !== "panorama:viewer" || !metadata?.selectedGenerationCardId || !resultId) return;
    return metadata.generationCards?.find(card => card.id === metadata.selectedGenerationCardId && card.kind === "image" && card.status === "success"
        && (card.taskId ? resultId === `light:${card.taskId}:0` : card.resultIds?.includes(resultId)));
}

export function selectedCanvasGenerationCardView(node: CanvasNodeData) {
    const card = node.metadata?.generationCards?.find((item) => item.id === node.metadata?.selectedGenerationCardId);
    if (!card) return undefined;
    const view = resolveCanvasGenerationCardView(node, card);
    return view.selectable ? view : undefined;
}

export function isCanvasGenerationCardHistoryRecoveryPending(node: CanvasNodeData, card: CanvasGenerationCard) {
    return resolveCanvasGenerationCardView(node, card).historyRecoveryPending;
}

/** Whether this card is the run/task whose status the node currently reports. */
export function canvasGenerationCardOwnsNodeTask(node: CanvasNodeData, card: CanvasGenerationCard) {
    const metadata = node.metadata;
    if (!metadata) return false;
    if (card.id === metadata.generationRunId) return true;
    if (card.taskId && (metadata.imageTaskId === card.taskId || metadata.videoTaskId === card.taskId || metadata.audioTaskId === card.taskId)) return true;
    // A known, different identity never falls through to a selection/time heuristic.
    if (metadata.generationRunId || metadata.imageTaskId || metadata.videoTaskId || metadata.audioTaskId) return false;
    // A cloud document carries no node run/task identity (canvas-cloud-schema.ts),
    // only the cards and the node's explicit selection. With nothing to compare, the
    // selected card is that surface unless a newer card exists to own the status.
    return metadata.selectedGenerationCardId === card.id && !metadata.generationCards?.some((item) => item.id !== card.id && item.startedAt > card.startedAt);
}

/** Imported assets have no generation history. Only generation-owned slots
 * can be waiting for a history receipt. */
export function canvasUnrecordedImageResults(node: CanvasNodeData) {
    const owned = new Set((node.metadata?.generationCards ?? []).flatMap(card => canvasGenerationCardImages(node, card)));
    return (node.metadata?.images ?? []).filter(image => (image.generationTaskId || owned.has(image))
        && image.status === "success" && (image.storageKey || image.content) && !image.generationHistoryRecordId);
}

function canvasGenerationCardImages(node: CanvasNodeData, card: CanvasGenerationCard) {
    const metadata = node.metadata;
    const deleted = new Set((metadata?.deletedImageResults || []).map((item) => `${item.taskId}\u0000${item.resultOrdinal}`));
    return (metadata?.images || []).filter((image) => {
        if (image.generationTaskId && Number.isInteger(image.generationResultOrdinal) && deleted.has(`${image.generationTaskId}\u0000${image.generationResultOrdinal}`)) return false;
        if (card.taskId) return image.generationTaskId === card.taskId;
        return card.id === metadata?.generationRunId && !image.generationTaskId;
    });
}
export function canvasGenerationCardOwnsImageTask(card: CanvasGenerationCard | undefined, metadata: CanvasNodeMetadata | undefined, taskId: string | undefined) {
    if (!card || !taskId) return false;
    // Recovery can keep the original card id while opening a fresh run.
    if (card.taskId) return card.taskId === taskId;
    return card.id === metadata?.generationRunId && metadata?.imageTaskId === taskId;
}
const MEDIA_FIELDS = ["content", "storageKey", "naturalWidth", "naturalHeight", "bytes", "mimeType", "durationMs", "primaryImageId", "generationHistoryRecordId", "freeResize"] as const;
const LEGACY_INTERRUPTED_PREPARATION_ERROR = "参考素材准备已中断，请重新生成。";

export function isCanvasGenerationHistoryCard(card: CanvasGenerationCard) {
    return !isOwnerlessPreparationCard(card);
}
/** Presentation of an existing observation; never submits or queries a task. */
export function observeCanvasGenerationCard(
    before: CanvasNodeData,
    requested: CanvasNodeData,
    identity: CanvasTaskObservationIdentity,
    phase: CanvasTaskObservationPhase,
    now = Date.now(),
    facts?: { startedAt?: number; stoppedAt?: number; failureStage?: "saving" },
): CanvasNodeData {
    if ((identity.kind !== "image" && identity.kind !== "video" && identity.kind !== "audio") || canvasGenerationKind(before.type) !== identity.kind) return requested;
    const previous = before.metadata || {};
    const next = requested.metadata || {};
    const observedTaskId = identity.taskId || next.audioTaskId || next.videoTaskId || next.imageTaskId;
    const existing = previous.generationCards?.find((card) => card.id === identity.runId || Boolean(observedTaskId && card.taskId === observedTaskId));
    const taskId = observedTaskId || existing?.taskId;
    const id = existing?.id || identity.runId;
    if (previous.deletedGenerationCardIds?.includes(id))
        return { ...requested, metadata: { ...next, generationCards: previous.generationCards, selectedGenerationCardId: previous.selectedGenerationCardId, deletedGenerationCardIds: previous.deletedGenerationCardIds } };
    const unresolved = Boolean(next.audioTaskId || next.videoTaskId || next.imageTaskId || next.taskReviewRequired);
    const loadingSlots = identity.kind === "image" && next.images?.some((slot) => slot.status === "loading");
    const hasDeliveredMedia = Boolean(
        identity.resultId ||
        (next.content && next.content !== previous.content) ||
        (next.storageKey && next.storageKey !== previous.storageKey) ||
        (identity.slotId && next.images?.some((slot) => slot.id === identity.slotId && slot.status === "success" && (slot.content || slot.storageKey))),
    );
    const failed = phase === "failed" || (phase === "completed" && !hasDeliveredMedia && Boolean(next.errorDetails) && !identity.resultId && !existing?.resultIds?.length && next.generationHistoryRecordId === previous.generationHistoryRecordId);
    const recheckingPausedVideo = identity.kind === "video" && phase === "started" && existing?.status === "paused" && existing.taskId === taskId && next.status === "error" && Boolean(next.videoTaskId);
    const saveFailed = identity.kind === "video" && facts?.failureStage === "saving";
    const status: CanvasGenerationCard["status"] = saveFailed ? "error" : next.taskReviewRequired || recheckingPausedVideo ? "paused" : failed ? (unresolved ? "paused" : "error") : phase === "completed" && !loadingSlots ? "success" : "loading";
    const observedStartedAt = typeof facts?.startedAt === "number" && Number.isFinite(facts.startedAt) && facts.startedAt >= 0 ? facts.startedAt : undefined;
    const startedAt = observedStartedAt ?? existing?.startedAt ?? now;
    const observedStoppedAt = typeof facts?.stoppedAt === "number" && Number.isFinite(facts.stoppedAt) && facts.stoppedAt >= startedAt ? facts.stoppedAt : undefined;
    const finishedAt = observedStoppedAt ?? existing?.finishedAt ?? (status === "success" || status === "error" ? now : undefined);
    const resultIds = Array.from(
        new Set([
            ...(existing?.resultIds || []),
            ...(identity.resultId ? [identity.resultId] : []),
            ...(phase === "completed" && !failed && next.generationHistoryRecordId && next.generationHistoryRecordId !== previous.generationHistoryRecordId ? [next.generationHistoryRecordId] : []),
        ]),
    );
    const card: CanvasGenerationCard = {
        id,
        kind: identity.kind,
        taskId: taskId || existing?.taskId,
        status,
        startedAt,
        finishedAt,
        ...(saveFailed ? { failureStage: "saving" as const } : {}),
        error: status === "error" || status === "paused"
            ? next.errorDetails || observedSlotFailureText(next, identity, taskId)
            // A failed result can survive a terminal success (a partial batch, or a
            // rerun that kept the old image). Failed result slots are not part of the
            // cloud document, so the card keeps its own slot reason for later restores.
            : status === "success"
              ? observedSlotFailureText(next, identity, taskId)
              : undefined,
        resultIds: resultIds.length ? resultIds : undefined,
    };
    const metadata: CanvasNodeMetadata = {
        ...next,
        deletedGenerationCardIds: phase === "started" && !existing ? undefined : previous.deletedGenerationCardIds,
        generationCards: [
            ...(previous.generationCards || []).filter((item) => item.id !== id
                && !(phase === "started" && isOwnerlessPreparationCard(item))
                && !(phase === "started" && !existing && item.status === "success" && item.resultIds?.length)),
            card,
        ],
        selectedGenerationCardId: !existing && (phase === "started" || phase === "failed") ? id : previous.selectedGenerationCardId,
    };
    // Older cloud documents can lose the selection while retaining a pending
    // task over a missing primary. Only an actual query of that exact task may
    // select it again; a readable or explicitly chosen old result stays selected.
    if ((phase === "started" || phase === "progress") && identity.kind === "image" && identity.taskId && existing?.taskId === taskId
        && previous.status === "error" && previous.cloudRestoreWarning && !previous.selectedGenerationCardId) {
        metadata.selectedGenerationCardId = id;
    }
    // If history persistence failed, keep the only local result reachable. The
    // history UI exposes recovery and the next submission waits for registration.
    if (status === "success" && !resultIds.length && (next.content || next.storageKey)) metadata.selectedGenerationCardId = id;
    // A normally persisted background delivery preserves the selected preview.
    const recoveringImagePrimary = identity.kind === "image" && taskId && canvasImageTaskOwnsPrimarySelection(previous, taskId);
    if (existing && previous.selectedGenerationCardId !== id && !recoveringImagePrimary && phase === "completed" && resultIds.length > 0) {
        for (const field of MEDIA_FIELDS) Object.assign(metadata, { [field]: previous[field] });
        return { ...requested, position: before.position, width: before.width, height: before.height, metadata };
    }
    return { ...requested, metadata };
}

export function discardCanvasGenerationPreparationCard(before: CanvasNodeData, requested: CanvasNodeData, runId: string) {
    const card = before.metadata?.generationCards?.find((item) => item.id === runId);
    if (!card || !isOwnerlessPreparationCard(card)) return requested;
    const generationCards = (before.metadata?.generationCards || []).filter((item) => item.id !== runId);
    const resetsCurrentPreparation = requested === before
        && before.metadata?.generationRunId === runId
        && !before.metadata.videoTaskId
        && !before.metadata.audioTaskId
        && !before.metadata.imageTaskId;
    const settledStatus: CanvasNodeMetadata["status"] = requested.metadata?.content || requested.metadata?.storageKey
        ? "success"
        : generationCards.some((item) => isCanvasGenerationHistoryCard(item) && item.status === "error")
          ? "error"
          : "idle";
    return {
        ...requested,
        metadata: {
            ...requested.metadata,
            ...(resetsCurrentPreparation
                ? {
                      status: settledStatus,
                      generationRunId: undefined,
                      ...(settledStatus === "error" ? {} : { errorDetails: undefined }),
                  }
                : {}),
            generationCards,
            selectedGenerationCardId: before.metadata?.selectedGenerationCardId === runId ? undefined : before.metadata?.selectedGenerationCardId,
            deletedGenerationCardIds: before.metadata?.deletedGenerationCardIds,
        },
    };
}
export function deleteCanvasGenerationCard(node: CanvasNodeData, id: string): CanvasNodeData {
    const card = node.metadata?.generationCards?.find((item) => item.id === id);
    if (!card || resolveCanvasGenerationCardView(node, card).card.status !== "error") return node;
    const metadata = node.metadata!;
    const releaseVideoTask = card.failureStage === "saving" && card.taskId === metadata.videoTaskId;
    return {
        ...node,
        metadata: {
            ...metadata,
            ...(releaseVideoTask ? { videoTaskId: undefined, taskReviewRequired: undefined } : {}),
            status: metadata.selectedGenerationCardId === id && (!metadata.videoTaskId || releaseVideoTask) && !metadata.imageTaskId && !metadata.audioTaskId ? (metadata.content || metadata.storageKey ? "success" : "idle") : metadata.status,
            generationCards: metadata.generationCards!.filter((card) => card.id !== id),
            selectedGenerationCardId: metadata.selectedGenerationCardId === id ? undefined : metadata.selectedGenerationCardId,
            deletedGenerationCardIds: [...new Set([...(metadata.deletedGenerationCardIds || []), id])],
            errorDetails: metadata.selectedGenerationCardId === id ? undefined : metadata.errorDetails,
        },
    };
}

/** Resolve persisted terminal receipts and ownerless preparation on page reentry. */
export function settleRestoredCanvasGeneration(node: CanvasNodeData): CanvasNodeData {
    const cards = node.metadata?.generationCards;
    const metadata = node.metadata;
    const completed = cards?.find(card => card.id === metadata?.generationRunId && card.status === "success" && metadata.generationHistoryRecordId && card.resultIds?.includes(metadata.generationHistoryRecordId));
    const settledNode = metadata?.status === "loading" && !metadata.videoTaskId && !metadata.imageTaskId && !metadata.audioTaskId && completed && (metadata.content || metadata.storageKey)
        ? { ...node, metadata: { ...metadata, status: "success" as const } }
        : node;
    const resumedNode = settleRestoredTaskIdentity(settledNode);
    const resumedCards = resumedNode.metadata?.generationCards;
    const retainedCards = resumedCards?.filter((card) => !isOwnerlessPreparationCard(card));
    if (!resumedCards || retainedCards?.length === resumedCards.length) return resumedNode;
    return {
        ...resumedNode,
        metadata: {
            ...resumedNode.metadata,
            generationCards: retainedCards,
            selectedGenerationCardId: retainedCards?.some((card) => card.id === metadata?.selectedGenerationCardId)
                ? metadata?.selectedGenerationCardId
                : undefined,
        },
    };
}

/**
 * A cloud document persists the selected card (its id, taskId, kind and status) but not
 * the node's own image/video task identity. Without that identity the
 * restored surface counts on a run no request owns and no recovery path can reach. Restore
 * the task identity from the selected card so the existing GET-only
 * recovery can query the original task, and pause that card so the surface waits for the
 * original task instead of spinning. This never submits a request, never reads the server
 * task list, never invents a failure for a task the list does not mention, and never
 * replaces an identity the node already reports.
 */
function settleRestoredTaskIdentity(node: CanvasNodeData): CanvasNodeData {
    const metadata = node.metadata;
    const cards = metadata?.generationCards;
    if (!metadata || !cards?.length || metadata.taskReviewRequired) return node;
    // A node that still reports its own run or a settled failure is local truth: a missing
    // task id there was released deliberately, not lost while the cloud document replaced
    // the node. Only a cloud reconstruction leaves the card as the sole carrier.
    if (metadata.generationRunId || metadata.status === "error") return node;
    if (metadata.imageTaskId || metadata.videoTaskId || metadata.audioTaskId) return node;
    const kind = canvasGenerationKind(node.type);
    if (!kind) return node;
    const card = cards.find((item) => item.id === metadata.selectedGenerationCardId);
    const taskId = card?.taskId?.trim();
    // `loading` is the interrupted surface; `paused` is the same unresolved task whose
    // earlier settle was already persisted, so a later reentry must still recover it.
    if (!card || card.kind !== kind || (card.status !== "loading" && card.status !== "paused") || !taskId) return node;
    if (metadata.deletedGenerationCardIds?.includes(card.id)) return node;
    return {
        ...node,
        metadata: {
            ...metadata,
            status: "loading",
            ...(kind === "image"
                ? { imageTaskId: taskId }
                // The cloud document drops the original provider too, so the identity is
                // only reachable through the platform task read that owns this request id.
                : kind === "audio" ? { audioTaskId: taskId } : { videoTaskId: taskId, videoTaskProvider: "platform" as const }),
            generationCards: card.status === "paused" ? cards : cards.map((item) => (item.id === card.id ? { ...item, status: "paused" as const } : item)),
        },
    };
}

function isOwnerlessPreparationCard(card: CanvasGenerationCard) {
    // Older duplicates inherited the source review flag before any task existed.
    // Keep paused cards with an identity, result or explicit review reason intact.
    return !card.taskId && !card.resultIds?.length
        && (card.status === "loading" || (card.status === "paused" && !card.error)
            || (card.status === "error" && card.error === LEGACY_INTERRUPTED_PREPARATION_ERROR));
}
/** The batch records a failed result on its slot before the node-level close-out. */
function observedSlotFailureText(next: CanvasNodeMetadata, identity: CanvasTaskObservationIdentity, taskId: string | undefined) {
    const slots = next.images;
    if (!slots?.length) return undefined;
    const observed = identity.slotId ? slots.find((image) => image.id === identity.slotId) : undefined;
    // A repaired or reused slot can carry an older error text; only a failed slot may
    // speak for this run.
    if (observed?.status === "error" && observed.errorDetails) return observed.errorDetails;
    if (!taskId) return undefined;
    return slots.find((image) => image.status === "error" && image.generationTaskId === taskId)?.errorDetails;
}
/** Resolve receipts already present in the existing history store at an action boundary. */
export function withCanvasGenerationHistoryReceipts(node: CanvasNodeData, records: readonly { id: string }[]): CanvasNodeData {
    let changed = false;
    const cards = node.metadata?.generationCards?.map(card => {
        if (card.status !== "success" || card.resultIds?.length || !card.taskId) return card;
        const resultIds = records.filter(record => record.id.startsWith(`light:${card.taskId}:`)).map(record => record.id);
        if (!resultIds.length) return card;
        changed = true;
        return { ...card, resultIds };
    });
    return changed ? { ...node, metadata: { ...node.metadata, generationCards: cards } } : node;
}
