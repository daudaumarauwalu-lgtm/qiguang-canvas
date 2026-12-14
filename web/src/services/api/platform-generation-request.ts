import { parseGenerationBilling } from "./platform-generation-billing";

export type PlatformGenerationClientContext = {
    canvasId?: string;
    nodeId?: string;
};

export type PlatformCanvasGenerationTarget = Readonly<{
    version: 1;
    projectId: string;
    nodeId: string;
    resultSlotId: string;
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

export type PlatformCanvasGenerationTargetDraft = Omit<PlatformCanvasGenerationTarget, "resultSlotId">;

/** A creation attempt that definitively ended before a task was admitted. */
export type PlatformGenerationRejection = Readonly<{ requestId: string; message: string }>;

export type PlatformGenerationIdentityOptions = {
    signal?: AbortSignal;
    /** Bounds local identity persistence and target confirmation, never an admitted task. */
    preparationTimeoutMs?: number;
    clientContext?: PlatformGenerationClientContext;
    canvasTarget?: PlatformCanvasGenerationTargetDraft;
    prepareCanvasTarget?: (signal: AbortSignal) => Promise<PlatformCanvasGenerationTargetDraft | undefined>;
    onTaskId?: (id: string | undefined, rejection?: PlatformGenerationRejection) => void | Promise<void>;
};

export type PlatformGenerationIdentity = {
    requestId: string;
    clientContext?: PlatformGenerationClientContext;
    canvasTarget?: PlatformCanvasGenerationTarget;
};
const confirmedSubmissionUnknownRefund = Symbol("confirmedSubmissionUnknownRefund");
// Same one-minute waiting budget as a platform read. Preparation has no provider
// task yet; reaching this deadline must not look like a failed/charged generation.
const PREPARATION_TIMEOUT_MS = 60_000;

export async function withPlatformGenerationIdentity<T>(
    options: PlatformGenerationIdentityOptions | undefined,
    submit: (identity: PlatformGenerationIdentity) => Promise<T>,
) {
    const requestId = globalThis.crypto.randomUUID();
    const originalTarget = options?.canvasTarget ? snapshotCanvasTarget(options.canvasTarget, requestId) : undefined;
    const target = await prepareGenerationIdentity(options, requestId);
    const canvasTarget = options?.prepareCanvasTarget ? (target ? snapshotCanvasTarget(target, requestId) : undefined) : originalTarget;
    options?.signal?.throwIfAborted();
    try {
        return await submit({
            requestId,
            ...(options?.clientContext ? { clientContext: options.clientContext } : {}),
            ...(canvasTarget ? { canvasTarget } : {}),
        });
    } catch (error) {
        if (isClearPreSubmissionRejection(error, requestId)) {
            if (isConfirmedPlatformSubmissionUnknownRefund(error, requestId)) markSubmissionUnknownRefund(error);
            if (isCreationRejectedBeforeTask(error, requestId)) await clearRejectedIdentity(options, requestId, error);
            else {
                try { await options?.onTaskId?.(undefined); }
                catch { /* The persistence owner reports save failure; preserve the generation error. */ }
            }
        }
        throw error;
    }
}

async function prepareGenerationIdentity(options: PlatformGenerationIdentityOptions | undefined, requestId: string) {
    options?.signal?.throwIfAborted();
    const controller = new AbortController();
    let stage = "local_write";
    const abort = () => controller.abort(options?.signal?.reason);
    options?.signal?.addEventListener("abort", abort, { once: true });
    const configured = options?.preparationTimeoutMs;
    const timer = setTimeout(() => controller.abort(Object.assign(
        new Error("生成准备等待超时，尚未提交生成；编辑已保留，请检查画布同步状态后重试"),
        { code: "PLATFORM_GENERATION_PREPARATION_TIMEOUT", stage },
    )), configured && Number.isFinite(configured) && configured > 0 ? configured : PREPARATION_TIMEOUT_MS);
    let rejectWait!: () => void;
    const stopped = new Promise<never>((_, reject) => {
        rejectWait = () => reject(controller.signal.reason);
        controller.signal.addEventListener("abort", rejectWait, { once: true });
    });
    try {
        return await Promise.race([stopped, (async () => {
            await options?.onTaskId?.(requestId);
            controller.signal.throwIfAborted();
            stage = "canvas_target";
            const target = options?.prepareCanvasTarget
                ? await options.prepareCanvasTarget(controller.signal) : options?.canvasTarget;
            controller.signal.throwIfAborted();
            return target;
        })()]);
    } catch (error) {
        // This boundary has never called submit. Finish only the matching unsent
        // attempt through its existing owner. A blocked cleanup write must not
        // hold the UI; it can finish on the original save queue later.
        const cleanup = clearRejectedIdentity(options, requestId, error);
        if (!controller.signal.aborted) await Promise.race([cleanup, stopped.catch(() => undefined)]);
        throw error;
    } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener("abort", abort);
        controller.signal.removeEventListener("abort", rejectWait);
    }
}

async function clearRejectedIdentity(options: PlatformGenerationIdentityOptions | undefined, requestId: string, error: unknown) {
    const message = error && typeof error === "object" && "message" in error && typeof error.message === "string"
        ? error.message : "本次生成未能提交，请稍后重试";
    try { await options?.onTaskId?.(undefined, { requestId, message }); }
    catch { /* The persistence owner reports save failure; never replace the original rejection. */ }
}

function snapshotCanvasTarget(target: PlatformCanvasGenerationTargetDraft, resultSlotId: string): PlatformCanvasGenerationTarget {
    const position = Object.freeze({ x: target.node.position.x, y: target.node.position.y });
    const size = Object.freeze({ width: target.node.size.width, height: target.node.size.height });
    const node = Object.freeze({ type: target.node.type, title: target.node.title, position, size });
    return Object.freeze({
        version: 1,
        projectId: target.projectId,
        nodeId: target.nodeId,
        resultSlotId,
        baseRevision: target.baseRevision,
        ...(target.settingsSourceNodeId ? { settingsSourceNodeId: target.settingsSourceNodeId } : {}),
        ...(target.supportedOptions?.length ? { supportedOptions: Object.freeze([...target.supportedOptions]) } : {}),
        node,
    });
}

export async function throwIfPlatformSubmissionUnknown(payload: { id?: unknown; taskId?: unknown; status?: string; code?: string; billing?: unknown; error?: unknown; createdAt?: unknown; stoppedAt?: unknown; submissionClosed?: unknown }, expectedTaskId?: string, options?: PlatformGenerationIdentityOptions) {
    if (payload.status?.toLowerCase() !== "submission_unknown" && payload.code !== "LIGHT_SUBMISSION_UNKNOWN") return;
    const message =
        typeof payload.error === "string"
            ? payload.error
            : payload.error && typeof payload.error === "object" && typeof (payload.error as { message?: unknown }).message === "string"
              ? (payload.error as { message: string }).message
              : "原任务提交状态仍在核查中，请稍后查询原任务";
    const error = Object.assign(new Error(message), {
        code: "LIGHT_SUBMISSION_UNKNOWN",
        id: payload.id,
        taskId: payload.taskId,
        taskStatus: payload.status,
        billing: payload.billing,
        ...(payload.submissionClosed === true ? { submissionClosed: true } : {}),
        ...platformGenerationTiming(payload),
    });
    if (expectedTaskId && isConfirmedPlatformSubmissionUnknownRefund(error, expectedTaskId)) {
        markSubmissionUnknownRefund(error);
        await options?.onTaskId?.(undefined);
    }
    throw error;
}

export function isPlatformSubmissionUnknownRefunded(error: unknown) {
    return Boolean(error && typeof error === "object" && (error as { [confirmedSubmissionUnknownRefund]?: unknown })[confirmedSubmissionUnknownRefund]);
}

export function platformSubmissionUnknownRefundMessage(error: unknown) {
    const reserved = error && typeof error === "object" ? (error as { billing?: { reservedCredits?: unknown } }).billing?.reservedCredits : undefined;
    const closed = Boolean(error && typeof error === "object" && (error as { submissionClosed?: unknown }).submissionClosed === true);
    const notice = closed
        ? (typeof reserved === "number" && reserved > 0 ? "本次请求未收到模型确认，积分已退回，请稍后重新生成" : "本次请求未收到模型确认，本次未扣积分，请稍后重新生成")
        : (typeof reserved === "number" && reserved > 0 ? "本次请求没有收到模型确认，积分已退回" : "本次请求没有收到模型确认，本次未扣积分");
    const message = error instanceof Error ? error.message : error && typeof error === "object" ? (error as { message?: unknown }).message : undefined;
    if (!closed && isSubmissionUnknownRefundNotice(message)) return message as string;
    if (closed && typeof message === "string" && /(?:^|；)本次请求未收到模型确认，(?:积分已退回|本次未扣积分)，请稍后重新生成$/u.test(message.trim())) return message;
    const prefix = "原任务提交状态仍在核查中，请稍后查询原任务；";
    const reason = typeof message === "string" && message.startsWith(prefix) ? message.slice(prefix.length).trim() : "";
    return reason ? `${reason}；${notice}` : notice;
}

export function isSubmissionUnknownRefundNotice(message: unknown) {
    return typeof message === "string" && /(?:^|；)本次请求没有收到模型确认，(?:积分已退回|本次未扣积分)$/u.test(message.trim());
}

export function markSubmissionUnknownRefund(error: unknown) {
    if (!error || typeof error !== "object") return;
    const marked = error as { [confirmedSubmissionUnknownRefund]?: boolean; message?: unknown };
    marked[confirmedSubmissionUnknownRefund] = true;
    marked.message = platformSubmissionUnknownRefundMessage(error);
}

export function assertPlatformGenerationIdentity(payload: { id?: string }, requestId: string) {
    if (payload.id === requestId) return;
    throw Object.assign(new Error("平台返回的任务编号与本次请求不一致，请保留当前编号并核查任务。"), {
        code: "PLATFORM_TASK_ID_MISMATCH",
    });
}

export function platformTaskReviewRequired(
    payload: { id?: unknown; taskId?: unknown; status?: unknown; billing?: unknown; submissionClosed?: unknown; needsReview?: unknown; errorCode?: unknown; error?: unknown; createdAt?: unknown; stoppedAt?: unknown },
    expectedTaskId: string,
): Error | null {
    if (payload.needsReview !== true) return null;
    const code = payload.errorCode === "LIGHT_TASK_RESULT_REVIEW" ? "LIGHT_TASK_RESULT_REVIEW" : "LIGHT_TASK_WAIT_REVIEW";
    const closed = payload.submissionClosed === true
        && hasMatchingPlatformTaskIdentity(payload, expectedTaskId)
        && hasFullZeroChargeSettledBilling(payload.billing);
    if (closed) {
        const billing = parseGenerationBilling(payload.billing);
        const fallback = billing && billing.refundedCredits > 0
            ? "原任务未能取得上游任务编号，积分已退回，请稍后重新生成"
            : "原任务未能取得上游任务编号，本次未扣积分，请稍后重新生成";
        const message = typeof payload.error === "string" && payload.error.trim() ? payload.error : fallback;
        return Object.assign(new Error(message), {
            code,
            id: payload.id,
            taskId: expectedTaskId,
            taskStatus: payload.status,
            billing: payload.billing,
            submissionClosed: true,
            ...platformGenerationTiming(payload),
        });
    }
    const message = typeof payload.error === "string"
        ? payload.error
        : "任务暂时需要人工核查，请稍后查询原任务或联系管理员。";
    return Object.assign(new Error(message), { code, taskId: expectedTaskId, needsReview: true, ...platformGenerationTiming(payload) });
}

export function platformGenerationTiming(value: unknown): { startedAt?: number; stoppedAt?: number } {
    if (!value || typeof value !== "object") return {};
    const source = value as { createdAt?: unknown; startedAt?: unknown; stoppedAt?: unknown };
    const startedAt = taskTime(source.startedAt ?? source.createdAt);
    const stoppedAt = taskTime(source.stoppedAt);
    return {
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(stoppedAt === undefined ? {} : { stoppedAt }),
    };
}

export function isPlatformTaskReviewRequired(error: unknown) {
    return Boolean(error && typeof error === "object" && (error as { needsReview?: unknown }).needsReview === true);
}

export function isConfirmedPlatformTaskFailure(error: unknown, expectedTaskId: string) {
    if (!error || typeof error !== "object") return false;
    const platformError = error as { id?: unknown; taskId?: unknown; taskStatus?: unknown; hasGenerationResult?: unknown };
    if (platformError.taskStatus !== "failed" || platformError.hasGenerationResult !== false) return false;
    const identities = [platformError.id, platformError.taskId].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    return identities.length > 0 && identities.every((identity) => identity === expectedTaskId);
}

export function hasMatchingPlatformTaskIdentity(payload: { id?: unknown; taskId?: unknown }, expectedTaskId: string) {
    const suppliedIdentities = [payload.id, payload.taskId];
    if (suppliedIdentities.some((value) => value !== undefined && (typeof value !== "string" || !value.trim()))) return false;
    const identities = suppliedIdentities.filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    return identities.length > 0 && identities.every((identity) => identity === expectedTaskId);
}

function hasFullZeroChargeSettledBilling(billingValue: unknown) {
    const billing = parseGenerationBilling(billingValue);
    return billing?.status === "settled"
        && billing.consumedCredits === 0
        && billing.refundedCredits === billing.reservedCredits;
}

export function isConfirmedPlatformSubmissionUnknownRefund(error: unknown, expectedTaskId: string) {
    if (!error || typeof error !== "object") return false;
    const platformError = error as { id?: unknown; taskId?: unknown; taskStatus?: unknown; status?: unknown; billing?: unknown; hasInvalidTaskIdentity?: unknown };
    if (platformError.taskStatus !== "submission_unknown" && platformError.status !== "submission_unknown") return false;
    if (platformError.hasInvalidTaskIdentity === true) return false;
    if (!hasMatchingPlatformTaskIdentity(platformError, expectedTaskId)) return false;
    return hasFullZeroChargeSettledBilling(platformError.billing);
}

export function isClosedPlatformSubmissionUnknown(error: unknown, expectedTaskId: string) {
    return isConfirmedPlatformSubmissionUnknownRefund(error, expectedTaskId)
        && (error as { submissionClosed?: unknown }).submissionClosed === true;
}

export function isClosedPlatformUnrecoverableTask(error: unknown, expectedTaskId: string) {
    if (isClosedPlatformSubmissionUnknown(error, expectedTaskId)) return true;
    if (!error || typeof error !== "object") return false;
    const candidate = error as { id?: unknown; taskId?: unknown; billing?: unknown; submissionClosed?: unknown; hasInvalidTaskIdentity?: unknown };
    return candidate.submissionClosed === true
        && candidate.hasInvalidTaskIdentity !== true
        && hasMatchingPlatformTaskIdentity(candidate, expectedTaskId)
        && hasFullZeroChargeSettledBilling(candidate.billing);
}

function isClearPreSubmissionRejection(error: unknown, requestId: string) {
    if (!error || typeof error !== "object") return false;
    if (isConfirmedPlatformTaskFailure(error, requestId)) return true;
    if (isConfirmedPlatformSubmissionUnknownRefund(error, requestId)) return true;
    return isCreationRejectedBeforeTask(error, requestId);
}

function isCreationRejectedBeforeTask(error: unknown, requestId: string) {
    if (!error || typeof error !== "object") return false;
    const receipt = error as { code?: unknown; requestId?: unknown; taskCreated?: unknown; id?: unknown; taskId?: unknown; taskStatus?: unknown; billing?: unknown; hasGenerationResult?: unknown; hasInvalidTaskIdentity?: unknown; hasTaskEvidence?: unknown };
    if (receipt.id !== undefined || receipt.taskId !== undefined || receipt.taskStatus !== undefined
        || receipt.billing !== undefined || receipt.hasGenerationResult === true
        || receipt.hasInvalidTaskIdentity === true || receipt.hasTaskEvidence === true) return false;
    if (receipt.taskCreated === false) return receipt.requestId === requestId;
    // Older servers have these explicit pre-admission codes. An ordinary HTTP 4xx
    // or missing taskId is not proof that an accepted task can be discarded.
    return receipt.taskCreated === undefined && (receipt.requestId === undefined || receipt.requestId === requestId)
        && ["LIGHT_REQUEST_ID_REQUIRED", "CANVAS_GENERATION_TARGET_INVALID", "CANVAS_GENERATION_TARGET_REJECTED", "LIGHT_REFERENCE_INPUT_INVALID", "LIGHT_REFERENCE_UNAVAILABLE"].includes(String(receipt.code));
}

function taskTime(value: unknown) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
    if (typeof value !== "string") return undefined;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

export function platformGenerationFailureStage(error: unknown): "saving" | undefined {
    return error && typeof error === "object" && "failureStage" in error && error.failureStage === "saving" ? "saving" : undefined;
}
