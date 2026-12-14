import { canRetryCanvasHistoryFailure, createCanvasHistoryRecoveryBudget, canvasHistoryFailureCode } from "@/services/canvas-history-recovery-budget";
import { isCanvasHistoryMediaConfirmed, planCanvasHistoryMediaReconciliation, reconcileCanvasHistoryMedia } from "@/services/canvas-history-media-reconciliation";
import { canvasCloudMediaContentPathForStorageKey, parseCanvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { createCanvasGenerationHistorySyncRunScope, planRecords, syncCanvasGenerationHistoryToCloud, type CanvasGenerationHistoryCloudSyncInput, type CanvasGenerationHistoryCloudSyncResult } from "@/services/canvas-generation-history-cloud-sync";

export type CanvasHistorySyncResult = CanvasGenerationHistoryCloudSyncResult & { verifyOnly?: boolean; nextRetryAt?: number; canRetryManually?: boolean; paused?: boolean; runFailureCode?: string };
export type CanvasHistorySyncRunOptions = { verifyOnly?: boolean; manual?: boolean; permissionRecoveryToken?: string; shouldPause?: () => boolean };
const running = new Map<string, Promise<CanvasHistorySyncResult>>();
const deliveries = new Map<string, Promise<number | undefined>>();
const HISTORY_RECOVERY_POLICY_VERSION = "history-stale-media-v7";
const CLOUD_ORIGINAL_POLICY_VERSION = "history-cloud-original-v8";
const LIGHT_CARD_ALIAS_POLICY_VERSION = "history-light-card-alias-v2";
const LIGHT_IMAGE_MEDIA_POLICY_VERSION = "light-image-media-equivalence-v2";
const LIGHT_VIDEO_MEDIA_POLICY_VERSION = "light-video-media-equivalence-v1";
const LIGHT_MEDIA_RECORD_ID = /^light:[^:]+:\d+$/u;
const LIGHT_MEDIA_REVALIDATED_BLOCK_CODES = ["CLOUD_HISTORY_IDENTITY_CONFLICT"] as const;
const REVALIDATED_BLOCK_CODES = ["CLOUD_HISTORY_IDENTITY_CONFLICT", "CANVAS_GENERATION_RESULT_INTERNAL", "HTTP_500"] as const;
const PERMISSION_REVALIDATED_BLOCK_CODES = ["HTTP_401", "CANVAS_EDITOR_LOST", "AUTH_REQUIRED", "AUTH_SESSION_INVALID"] as const;

export function runCanvasHistoryDelivery(key: string, signal: AbortSignal | undefined, deliver: (signal: AbortSignal) => Promise<void>, options: Pick<CanvasHistorySyncRunOptions, "permissionRecoveryToken" | "manual" | "shouldPause" | "verifyOnly"> & { isIdentityCurrent?: () => boolean; policyVersion?: string; revalidateBlockedCodes?: readonly string[] } = {}): Promise<number | undefined> {
    const active = deliveries.get(key);
    if (active) return active;
    const execute = async () => {
        const budget = createCanvasHistoryRecoveryBudget();
        const inactive = () => signal?.aborted || options.isIdentityCurrent?.() === false || options.shouldPause?.();
        if (inactive()) return;
        if (!await budget.claim(key, { inspectBlocked: options.verifyOnly, manual: options.manual, policyVersion: options.policyVersion, revalidateBlockedCodes: options.revalidateBlockedCodes, permissionRecoveryToken: options.permissionRecoveryToken, revalidatePermissionCodes: PERMISSION_REVALIDATED_BLOCK_CODES, resumeLegacyStranded: true })) {
            const previous = await budget.read(key);
            if (previous && ["blocked", "exhausted"].includes(previous.state)) throw Object.assign(new Error("历史恢复已暂停"), { code: previous.code || "HISTORY_RECOVERY_EXHAUSTED" });
            return previous && ["running", "retry"].includes(previous.state) ? previous.nextAt : undefined;
        }
        const attempt = await budget.read(key);
        const controller = new AbortController();
        let cancelledAt: number | undefined;
        const abort = () => { cancelledAt ??= Date.now(); controller.abort(); };
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
        const timer = setTimeout(abort, Math.max(0, Math.min(30_000, (attempt?.startedAt ?? Date.now()) + 120_000 - Date.now())));
        try {
            if (controller.signal.aborted || inactive()) {
                if (inactive()) await budget.pause(key, cancelledAt, attempt?.claimVersion);
                return;
            }
            await deliver(controller.signal);
            if (inactive()) {
                await budget.pause(key, cancelledAt, attempt?.claimVersion);
                return;
            }
            if (controller.signal.aborted) throw Object.assign(new Error("历史检查超时"), { code: "HISTORY_REQUEST_TIMEOUT" });
            await budget.succeed(key, attempt?.claimVersion);
        } catch (error) {
            if (inactive()) {
                await budget.pause(key, cancelledAt, attempt?.claimVersion);
                return;
            }
            await budget.fail(key, controller.signal.aborted ? "HISTORY_REQUEST_TIMEOUT" : canvasHistoryFailureCode(error), attempt?.claimVersion);
            const previous = await budget.read(key);
            if (previous?.state === "retry") return previous.nextAt;
            throw error;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
        }
    };
    const operation = execute().finally(() => deliveries.delete(key));
    deliveries.set(key, operation);
    return operation;
}

export function canvasHistorySyncRunFailure(error: unknown): CanvasHistorySyncResult {
    return { status: "partial", retryable: false, attempted: 0, registered: 0, skippedLight: 0, failed: [], runFailureCode: canvasHistoryFailureCode(error) };
}

export function canvasHistorySyncMessage(result: CanvasHistorySyncResult | null) {
    if (result?.paused) return "历史同步已暂停，返回页面并恢复网络后继续检查；已停止的记录保留原状态。";
    const codes = new Set([...(result?.failed.map(failure => failure.code) || []), result?.runFailureCode]);
    if (codes.has("CANVAS_GENERATION_RESULT_CONFLICT") || codes.has("CLOUD_HISTORY_IDENTITY_CONFLICT")) return "部分历史的归属不一致，已停止自动重试。请保留本机内容并联系管理员检查。";
    if (codes.has("CANVAS_GENERATION_RESULT_NOT_FOUND")) return "云端找不到对应的原任务或节点，已暂停补同步。请保留本机内容并联系管理员核查。";
    if (codes.has("HTTP_404")) return "云端找不到对应的历史记录或原件，已暂停补同步。请保留现有内容并联系管理员核查。";
    if (codes.has("MEDIA_UNREADABLE") || codes.has("HISTORY_CONTENT_UNAVAILABLE")) return "部分历史的原文件在本机也无法读取，请保留现有内容并检查原文件。";
    if (codes.has("CANVAS_EDITOR_LOST") || codes.has("HTTP_401") || codes.has("HTTP_403")) return "登录或画布编辑权限需要重新确认，已暂停同步。";
    if (codes.has("HISTORY_INSPECTION_UNAVAILABLE")) return "文件检查组件暂时不可用，已暂停自动重试；可手动重试，仍失败时保留本机内容并提供诊断信息。";
    if (codes.has("HISTORY_INSPECTION_TIMEOUT")) return "文件检查超时，原内容保留；可在重试结束后手动重试。";
    if (result?.runFailureCode) return "本轮历史检查未完成，请保留本机内容并提供诊断信息。";
    if (result?.retryable && [...codes].some(code => code && canRetryCanvasHistoryFailure(code))) return "暂时无法完成历史同步，正在有限重试；继续编辑不受影响。";
    return "部分历史同步未完成，自动重试已停止。请保留本机内容并联系管理员检查。";
}

export function runCanvasHistorySync(input: CanvasGenerationHistoryCloudSyncInput, options: CanvasHistorySyncRunOptions = {}): Promise<CanvasHistorySyncResult> {
    const identity = JSON.stringify([input.accountId, input.localProjectId, input.cloudProjectId]);
    const existing = running.get(identity);
    if (existing) return existing;
    const execute = () => run(input, identity, options);
    const operation = Promise.resolve(typeof navigator !== "undefined" && navigator.locks
        ? navigator.locks.request(`canvas-history:${identity}`, execute) : execute()).then(result => result).finally(() => running.delete(identity));
    running.set(identity, operation);
    return operation;
}

async function run(input: CanvasGenerationHistoryCloudSyncInput, identity: string, options: CanvasHistorySyncRunOptions): Promise<CanvasHistorySyncResult> {
    const budget = createCanvasHistoryRecoveryBudget();
    const stopped = () => input.signal?.aborted || input.isIdentityCurrent?.() === false;
    if (stopped()) return { status: "stopped", retryable: false, attempted: 0, registered: 0, skippedLight: 0, failed: [] };
    const plans = planRecords(input, Date.now());
    const keys = new Map<string, string>();
    const policyVersions = new Map<string, string>();
    const revalidationCodes = new Map<string, readonly string[]>();
    for (const { record, canonicalLightAliasIds } of plans) {
        const originalKey = JSON.stringify([identity, "register", record.id]);
        const previousRecoveryKey = JSON.stringify([identity, "register-cloud-original-v1", record.id]);
        const previousRecovery = await budget.read(previousRecoveryKey);
        const cloudOriginal = record.storageKey?.startsWith(`${record.kind}:cloud-media:`) && canvasCloudMediaContentPathForStorageKey(record.storageKey);
        const cloudIdentity = parseCanvasCloudMediaStorageKey(record.storageKey);
        const directCloudOriginal = !canonicalLightAliasIds?.length && cloudIdentity?.projectId === input.cloudProjectId && cloudIdentity.mediaKind === record.kind;
        // Reuse the latest historical key if a previous release already created
        // one. New policy upgrades are recorded inside that same budget value;
        // they never mint another version-key namespace.
        keys.set(record.id, previousRecovery ? previousRecoveryKey : originalKey);
        policyVersions.set(record.id, canonicalLightAliasIds?.length ? LIGHT_CARD_ALIAS_POLICY_VERSION : directCloudOriginal ? CLOUD_ORIGINAL_POLICY_VERSION : HISTORY_RECOVERY_POLICY_VERSION);
        revalidationCodes.set(record.id, cloudOriginal || canonicalLightAliasIds?.length
            ? [...REVALIDATED_BLOCK_CODES, ...(directCloudOriginal ? ["HISTORY_RECOVERY_INTERNAL"] : []), "MEDIA_UNREADABLE", "HISTORY_CONTENT_UNAVAILABLE", "CANVAS_GENERATION_RESULT_NOT_FOUND", "CANVAS_GENERATION_MEDIA_UNAVAILABLE", "CANVAS_MEDIA_GONE", "HTTP_404"]
            : REVALIDATED_BLOCK_CODES);
    }
    const keyFor = (recordId: string) => keys.get(recordId)!;
    const syncScope = createCanvasGenerationHistorySyncRunScope();
    let attempted = 0;
    let registered = 0;
    let skippedLight = 0;
    let interruptedRetryAt: number | undefined;
    let paused = false;
    for (const { record } of plans) {
        if (stopped()) return { status: "stopped", retryable: false, attempted, registered, skippedLight, failed: [] };
        if (options.shouldPause?.()) { paused = true; break; }
        const key = keyFor(record.id);
        const verifyOnly = options.verifyOnly === true;
        if (!await budget.claim(key, { inspectBlocked: verifyOnly, policyVersion: policyVersions.get(record.id), revalidateBlockedCodes: revalidationCodes.get(record.id), permissionRecoveryToken: options.permissionRecoveryToken, revalidatePermissionCodes: PERMISSION_REVALIDATED_BLOCK_CODES, manual: options.manual })) continue;
        const attempt = await budget.read(key);
        if (options.shouldPause?.()) {
            await budget.pause(key, Date.now(), attempt?.claimVersion);
            paused = true;
            break;
        }
        const controller = new AbortController();
        const abort = () => controller.abort();
        let cancelledAt: number | undefined;
        const cancel = () => { cancelledAt ??= Date.now(); abort(); };
        input.signal?.addEventListener("abort", cancel, { once: true });
        if (input.signal?.aborted) cancel();
        const deadline = Math.min(Date.now() + 30_000, (attempt?.startedAt ?? Date.now()) + 120_000);
        const timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
        let result: CanvasGenerationHistoryCloudSyncResult;
        let interrupted = false;
        try {
            result = await syncCanvasGenerationHistoryToCloud({ ...input, verifyOnly, records: [record], signal: controller.signal }, syncScope);
            if (result.status === "stopped" && !stopped()) {
                interrupted = !controller.signal.aborted;
                const code = result.failed.find(failure => failure.recordId === record.id)?.code
                    || (controller.signal.aborted ? "HISTORY_REQUEST_TIMEOUT" : "HISTORY_RECOVERY_INTERRUPTED");
                result = { ...result, status: "partial", failed: [{ recordId: record.id, code }] };
            }
        } catch (error) {
            result = { status: "partial", retryable: false, attempted: 1, registered: 0, skippedLight: 0, failed: [{ recordId: record.id, code: controller.signal.aborted ? "HISTORY_REQUEST_TIMEOUT" : canvasHistoryFailureCode(error) }] };
        } finally {
            clearTimeout(timer);
            input.signal?.removeEventListener("abort", cancel);
        }
        if (stopped() || result.status === "stopped") {
            const stoppedCode = result.failed.find(failure => failure.recordId === record.id)?.code;
            if (stoppedCode && (PERMISSION_REVALIDATED_BLOCK_CODES as readonly string[]).includes(stoppedCode)) {
                await budget.fail(key, stoppedCode, attempt?.claimVersion);
            } else {
                await budget.pause(key, cancelledAt, attempt?.claimVersion);
            }
            return { ...result, status: "stopped" };
        }
        attempted += result.attempted;
        registered += result.registered;
        skippedLight += result.skippedLight;
        const code = result.failed.find(failure => failure.recordId === record.id)?.code;
        if (code) await budget.fail(key, code, attempt?.claimVersion);
        else await budget.succeed(key, attempt?.claimVersion);
        if (interrupted) {
            interruptedRetryAt = Date.now() + 5_000;
            break;
        }
    }
    const mediaFailures: CanvasGenerationHistoryCloudSyncResult["failed"] = [];
    let mediaRetryAt: number | undefined;
    let mediaCanRetryManually = false;
    for (const plan of planCanvasHistoryMediaReconciliation(input)) {
        if (stopped()) break;
        if (options.shouldPause?.()) { paused = true; break; }
        // A legacy task may need its cloud record linked first. A temporary
        // registration failure must not turn a premature lookup 404 permanent.
        const registrationKey = keys.get(plan.record.id);
        if (!registrationKey || (await budget.read(registrationKey))?.state !== "done") continue;
        const key = JSON.stringify([identity, "media-identity", plan.record.id, plan.record.contentIdentity, plan.storageKey]);
        try {
            const retryAt = await verifyMediaPlan(input, plan, options, key);
            if (options.shouldPause?.()) { paused = true; break; }
            if (retryAt !== undefined) {
                mediaRetryAt = Math.min(mediaRetryAt ?? Infinity, retryAt);
                mediaFailures.push({ recordId: plan.record.id, code: (await budget.read(key))?.code || "HISTORY_REQUEST_TIMEOUT", stage: "media" });
            }
        } catch (error) {
            mediaFailures.push({ recordId: plan.record.id, code: canvasHistoryFailureCode(error), stage: "media", checkedAt: Date.now() });
        }
        const attempt = await budget.read(key);
        if (attempt?.state === "exhausted" && canRetryCanvasHistoryFailure(attempt.code || "")) mediaCanRetryManually = true;
    }
    if (stopped()) return { status: "stopped", retryable: false, attempted, registered, skippedLight, failed: [] };
    const failed = [...mediaFailures];
    let nextRetryAt = mediaRetryAt === undefined ? interruptedRetryAt : Math.min(mediaRetryAt, interruptedRetryAt ?? Infinity);
    let canRetryManually = mediaCanRetryManually;
    for (const { record } of plans) {
        const attempt = await budget.read(keyFor(record.id));
        if (!attempt || attempt.state === "done" || (attempt.pausedAt !== undefined && !attempt.code)) continue;
        failed.push({ recordId: record.id, code: attempt.code || "HISTORY_RECOVERY_INTERRUPTED", stage: "registration", checkedAt: attempt.checkedAt });
        if (["retry", "running"].includes(attempt.state)) nextRetryAt = Math.min(nextRetryAt ?? Infinity, attempt.nextAt);
        if (attempt.state === "blocked" && attempt.code === "HISTORY_INSPECTION_UNAVAILABLE") canRetryManually = true;
        if (attempt.state === "exhausted" && canRetryCanvasHistoryFailure(attempt.code || "")) canRetryManually = true;
        if (attempt.state === "blocked" && attempt.attempts >= 4 && options.permissionRecoveryToken
            && attempt.permissionRecoveryToken !== options.permissionRecoveryToken
            && (PERMISSION_REVALIDATED_BLOCK_CODES as readonly string[]).includes(attempt.code || "")) canRetryManually = true;
    }
    return { ...(options.verifyOnly ? { verifyOnly: true } : {}), attempted, registered, skippedLight, failed, status: paused || failed.length || interruptedRetryAt !== undefined ? "partial" : "synced", retryable: !paused && nextRetryAt !== undefined, nextRetryAt: paused ? undefined : nextRetryAt, ...(paused ? { paused: true } : {}), ...(canRetryManually ? { canRetryManually: true } : {}) };
}

// Foreground and background share the same delivery key, deduplication and
// durable attempt budget. Neither can reset a blocked identity by clicking.
async function verifyMediaPlan(input: CanvasGenerationHistoryCloudSyncInput, plan: ReturnType<typeof planCanvasHistoryMediaReconciliation>[number], options: CanvasHistorySyncRunOptions, key: string, registrationMayBePending = false) {
    const budget = createCanvasHistoryRecoveryBudget();
    const completed = await budget.read(key);
    const checkConfirmation = async () => {
        try { return await isCanvasHistoryMediaConfirmed(plan); }
        catch (cause) { throw Object.assign(new Error("本机历史核对结果暂时无法读取", { cause }), { code: "HISTORY_LOCAL_WRITE_FAILED" }); }
    };
    let confirmationReadError: unknown;
    if (completed?.state === "done") {
        try { if (await checkConfirmation()) return; }
        catch (error) { confirmationReadError = error; }
        if (input.signal?.aborted || input.isIdentityCurrent?.() === false) return;
        await budget.reopenUnconfirmedCompletion(key, completed.claimVersion);
    }
    // Image and video Light histories carry independent media-equivalence
    // policies: upgrading one kind must never reopen the other, and
    // non-Light or other-kind records keep no recovery policy at all.
    const policyVersion = plan.record.kind === "image" ? LIGHT_IMAGE_MEDIA_POLICY_VERSION : plan.record.kind === "video" ? LIGHT_VIDEO_MEDIA_POLICY_VERSION : undefined;
    const lightMediaPolicy = policyVersion && LIGHT_MEDIA_RECORD_ID.test(plan.record.id)
        ? { policyVersion, revalidateBlockedCodes: LIGHT_MEDIA_REVALIDATED_BLOCK_CODES }
        : {};
    return runCanvasHistoryDelivery(key, input.signal, async signal => {
        // Account for a failed probe inside the existing bounded attempt,
        // and avoid another request if confirmation arrived meanwhile.
        if (confirmationReadError) throw confirmationReadError;
        if ((completed?.state === "done" || completed?.code === "HISTORY_LOCAL_WRITE_FAILED") && await checkConfirmation()) return;
        try {
            await reconcileCanvasHistoryMedia({ ...input, signal }, plan);
        } catch (error) {
            // A preflight may precede background registration. Do not permanently
            // poison the shared media budget with that temporary missing receipt.
            if (registrationMayBePending && ["CANVAS_GENERATION_RESULT_NOT_FOUND", "HTTP_404"].includes(canvasHistoryFailureCode(error)))
                throw Object.assign(new Error("原图历史尚待云端登记"), { code: "HISTORY_REGISTRATION_REQUIRED" });
            throw error;
        }
    }, { ...options, ...lightMediaPolicy, isIdentityCurrent: input.isIdentityCurrent });
}

/** Read-only identity verification for ONE node after local preservation failed.
 * Missing registration remains background work; never upload from this path. */
export async function verifyCanvasNodeHistoryMedia(input: CanvasGenerationHistoryCloudSyncInput, options: CanvasHistorySyncRunOptions = {}) {
    const identity = JSON.stringify([input.accountId, input.localProjectId, input.cloudProjectId]);
    for (const plan of planCanvasHistoryMediaReconciliation(input)) {
        if (input.signal?.aborted || input.isIdentityCurrent?.() === false || options.shouldPause?.()) return;
        // Local confirmation is authoritative, not the caller's display snapshot.
        if (await isCanvasHistoryMediaConfirmed(plan)) continue;
        const key = JSON.stringify([identity, "media-identity", plan.record.id, plan.record.contentIdentity, plan.storageKey]);
        await verifyMediaPlan(input, plan, options, key, true);
        if (input.signal?.aborted || input.isIdentityCurrent?.() === false) return;
        if (!await isCanvasHistoryMediaConfirmed(plan)) throw Object.assign(new Error("原素材还在核对中"), { code: "HISTORY_IDENTITY_PENDING" });
    }
}
