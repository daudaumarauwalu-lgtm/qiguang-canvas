import { canvasGenerationKind } from "./canvas-generation-target-kind";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasCloudSummary } from "@/types/canvas-cloud-sync";
import type { CloudCanvasTaskSummary } from "./canvas-cloud-continuity";

export type PlatformCanvasGenerationTargetDraft = Readonly<{
    version: 1;
    projectId: string;
    nodeId: string;
    baseRevision: string;
    settingsSourceNodeId?: string;
    supportedOptions?: readonly string[];
    node: Readonly<{
        type: "image" | "video" | "audio" | "panorama:viewer";
        title: string;
        position: Readonly<{ x: number; y: number }>;
        size: Readonly<{ width: number; height: number }>;
    }>;
}>;

type CloudTargetProject = {
    id: string;
    cloud?: Pick<CanvasCloudSummary, "cloudProjectId" | "revision">;
};

export function buildCanvasGenerationTarget(
    project: CloudTargetProject | null | undefined,
    node: CanvasNodeData | null | undefined,
    kind: "image" | "video" | "audio",
): PlatformCanvasGenerationTargetDraft | undefined {
    const projectId = project?.cloud?.cloudProjectId;
    const baseRevision = project?.cloud?.revision;
    if (!projectId || !baseRevision || !node || canvasGenerationKind(node.type) !== kind) return undefined;
    return {
        version: 1,
        projectId,
        nodeId: node.id,
        baseRevision,
        node: {
            type: node.type === "panorama:viewer" ? "panorama:viewer" : kind,
            title: node.title,
            position: { x: node.position.x, y: node.position.y },
            size: { width: node.width, height: node.height },
        },
    };
}

export type CanvasCloudTaskRecoveryPlan =
    | { action: "ignore" }
    | { action: "query-history"; task: CloudCanvasTaskSummary }
    | { action: "pause-review"; task: CloudCanvasTaskSummary }
    | { action: "settle-failed"; task: CloudCanvasTaskSummary }
    | { action: "resume"; task: CloudCanvasTaskSummary }
    | { action: "seed-and-resume"; task: CloudCanvasTaskSummary; node: CanvasNodeData };

function isClosedUnrecoverableTask(task: CloudCanvasTaskSummary) {
    if (task.submissionClosed !== true || task.delivery === "review") return false;
    return task.status === "submission_unknown"
        || ((task.status === "processing" || task.status === "queued") && task.needsReview === true);
}

export function planCanvasCloudTaskRecovery(
    task: CloudCanvasTaskSummary,
    node: CanvasNodeData | undefined,
    confirmedRevision: string | undefined,
    locallyDeleted: boolean,
    liveLocalDelivery = false,
): CanvasCloudTaskRecoveryPlan {
    if (liveLocalDelivery) return { action: "ignore" };
    // The server-owned summary authorizes recovery; a presentation snapshot only
    // identifies which already displayed card needs that existing GET path.
    const pendingCard = node?.type === task.target.type && !locallyDeleted && node.metadata?.generationCards?.find(card => card.taskId === task.id && (card.status === "loading" || card.status === "paused" || card.failureStage === "saving") && !node.metadata?.deletedGenerationCardIds?.includes(card.id));
    const currentTaskId = task.kind === "image" ? node?.metadata?.imageTaskId : task.kind === "audio" ? node?.metadata?.audioTaskId : node?.metadata?.videoTaskId;
    if (task.status === "failed" || isClosedUnrecoverableTask(task)) {
        if (!node || node.type !== task.target.type || locallyDeleted || (currentTaskId && currentTaskId !== task.id)) return { action: "ignore" };
        return currentTaskId === task.id || Boolean(pendingCard) || (Boolean(node.metadata?.taskReviewRequired) && !currentTaskId)
            ? { action: "settle-failed", task }
            : { action: "ignore" };
    }
    // Unknown acceptance has no confirmed provider task to keep polling. A
    // refunded query clears local identity; resuming the cloud row would attach
    // it again and repeatedly announce the same refund.
    const reviewRequired = task.status === "submission_unknown" || task.needsReview || task.delivery === "review";
    if (pendingCard) return { action: reviewRequired ? "pause-review" : "resume", task };
    if (task.delivery === "review" && currentTaskId !== task.id) return { action: "ignore" };
    if (reviewRequired) {
        const hasNoTaskIdentity = !node?.metadata?.imageTaskId && !node?.metadata?.videoTaskId && !node?.metadata?.audioTaskId;
        return node && node.type === task.target.type && !locallyDeleted
            && (currentTaskId === task.id || (hasNoTaskIdentity && !node.metadata?.content && !node.metadata?.storageKey))
            ? { action: "pause-review", task }
            : { action: "ignore" };
    }
    if (task.status === "completed") {
        // A completed task owns durable history even when the node was later
        // replaced or removed. It must never seed or overwrite that node.
        if (node && (node.type !== task.target.type || (task.kind === "image" ? node.metadata?.imageTaskId : task.kind === "audio" ? node.metadata?.audioTaskId : node.metadata?.videoTaskId) !== task.id || node.metadata?.content || node.metadata?.storageKey)) return { action: "query-history", task };
        if (node) return { action: "resume", task };
        if (locallyDeleted) return { action: "query-history", task };
        if (task.targetWasPresent || !confirmedRevision || task.canvasRevisionAtAdmission !== confirmedRevision) return { action: "ignore" };
        return { action: "seed-and-resume", task, node: cloudTaskSeedNode(task) };
    }
    if (node) {
        if (node.type !== task.target.type) return { action: "ignore" };
        if (node.metadata?.content || node.metadata?.storageKey) return { action: "query-history", task };
        const otherTask = task.kind === "image" ? node.metadata?.imageTaskId : task.kind === "audio" ? node.metadata?.audioTaskId : node.metadata?.videoTaskId;
        if (otherTask && otherTask !== task.id) return { action: "ignore" };
        return { action: "resume", task };
    }
    if (locallyDeleted || task.targetWasPresent || !confirmedRevision || task.canvasRevisionAtAdmission !== confirmedRevision) return { action: "ignore" };
    return { action: "seed-and-resume", task, node: cloudTaskSeedNode(task) };
}

/** Recover a query target after settlement releases the active ID, never a new task. */
export function canvasVideoReviewTask(node: CanvasNodeData, latestTask: CloudCanvasTaskSummary | undefined): CloudCanvasTaskSummary | undefined {
    const metadata = node.metadata;
    if (node.type !== "video" || !metadata?.taskReviewRequired || metadata.videoTaskId
        || latestTask?.nodeId !== node.id || latestTask.kind !== "video") return undefined;
    const cards = metadata.generationCards?.filter(card => card.kind === "video" && card.status === "paused"
        && !metadata.deletedGenerationCardIds?.includes(card.id)) || [];
    const card = metadata.selectedGenerationCardId
        ? cards.find(card => card.id === metadata.selectedGenerationCardId)
        : cards.length === 1 ? cards[0] : undefined;
    return card?.taskId === latestTask.id ? latestTask : undefined;
}

/**
 * Recover an image query target after a confirmed submission_unknown refund
 * cleared the local identity, never a new task. The cloud continuity summary
 * carries the platform task number that survives the refund; a retained paused
 * card proves the original request still owns this slot, so the manual query can
 * re-read that task by GET instead of dead-ending or re-submitting.
 */
export function canvasImageReviewTask(node: CanvasNodeData, latestTask: CloudCanvasTaskSummary | undefined): CloudCanvasTaskSummary | undefined {
    const metadata = node.metadata;
    if (canvasGenerationKind(node.type) !== "image" || !metadata?.taskReviewRequired || metadata.imageTaskId
        || latestTask?.nodeId !== node.id || latestTask.kind !== "image" || latestTask.target.type !== node.type) return undefined;
    const cards = metadata.generationCards?.filter(card => card.kind === "image" && (card.status === "paused" || card.status === "loading")
        && !metadata.deletedGenerationCardIds?.includes(card.id)) || [];
    const card = metadata.selectedGenerationCardId
        ? cards.find(card => card.id === metadata.selectedGenerationCardId)
        : cards.length === 1 ? cards[0] : undefined;
    return card?.taskId === latestTask.id ? latestTask : undefined;
}

export function settleCanvasCloudTaskFailure(node: CanvasNodeData, task: CloudCanvasTaskSummary): CanvasNodeData {
    const closedUnrecoverable = isClosedUnrecoverableTask(task);
    if (node.id !== task.nodeId || node.type !== task.target.type || (task.status !== "failed" && !closedUnrecoverable)) return node;
    const errorDetails = task.error || (closedUnrecoverable
        ? (task.status === "submission_unknown" ? "本次请求未收到模型确认，积分已退回，请稍后重新生成" : "原任务未能取得上游任务编号，积分已退回，请稍后重新生成")
        : "生成失败，请修改提示词或素材后重新生成。");
    const retainedImage = task.kind === "image" && Boolean(node.metadata?.content || node.metadata?.storageKey);
    return {
        ...node,
        metadata: {
            ...node.metadata,
            status: retainedImage ? "success" : "error",
            errorDetails,
            taskReviewRequired: undefined,
            ...(task.kind === "image"
                ? {
                    imageTaskId: node.metadata?.imageTaskId === task.id ? undefined : node.metadata?.imageTaskId,
                    latestGeneratedPrimaryTaskId: node.metadata?.latestGeneratedPrimaryTaskId === task.id ? undefined : node.metadata?.latestGeneratedPrimaryTaskId,
                    imageTaskRecoveryBlocked: undefined,
                    images: node.metadata?.images?.map((image) => image.generationTaskId === task.id
                        ? { ...image, status: "error" as const, errorDetails }
                        : image),
                }
                : task.kind === "audio" ? { audioTaskId: node.metadata?.audioTaskId === task.id ? undefined : node.metadata?.audioTaskId } : { videoTaskId: node.metadata?.videoTaskId === task.id ? undefined : node.metadata?.videoTaskId }),
        },
    };
}

function cloudTaskSeedNode(task: CloudCanvasTaskSummary): CanvasNodeData {
    return {
        id: task.nodeId,
        type: task.target.type,
        title: task.target.title,
        position: { ...task.target.position },
        width: task.target.size.width,
        height: task.target.size.height,
        metadata: task.kind === "image"
            ? { status: "loading", imageTaskId: task.id, count: Math.max(1, task.resultCount) }
            : task.kind === "audio" ? { status: "loading", audioTaskId: task.id } : { status: "loading", videoTaskId: task.id, videoTaskProvider: "platform" },
    };
}
