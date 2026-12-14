import { parseGenerationBilling, type GenerationBilling } from "./platform-generation-billing";

export class PlatformHttpError extends Error {
    readonly status?: number;
    readonly code?: string;
    readonly id?: string;
    readonly taskId?: string;
    readonly taskStatus?: string;
    readonly createdAt?: string;
    readonly stoppedAt?: string;
    /** Whether the rejected generation response still carried a usable media result. */
    readonly hasGenerationResult: boolean;
    readonly billing?: GenerationBilling;
    /** A response supplied an id/taskId, but it was unusable. Keep this negative evidence. */
    readonly hasInvalidTaskIdentity: boolean;
    readonly currentRevision?: string;
    readonly usedBytes?: number;
    readonly limitBytes?: number;
    readonly saveDiagnostic?: unknown;
    readonly requestId?: string;
    readonly taskCreated?: boolean;
    readonly submissionClosed?: boolean;
    /** Keep receipt evidence even when malformed fields cannot be parsed. */
    readonly hasTaskEvidence: boolean;
    readonly readStage?: string;

    constructor(message: string, options: { status?: number; code?: string; id?: string; taskId?: string; taskStatus?: string; createdAt?: string; stoppedAt?: string; hasGenerationResult?: boolean; billing?: GenerationBilling; hasInvalidTaskIdentity?: boolean; currentRevision?: string; usedBytes?: number; limitBytes?: number; saveDiagnostic?: unknown; requestId?: string; taskCreated?: boolean; submissionClosed?: boolean; hasTaskEvidence?: boolean; readStage?: string } = {}) {
        super(message);
        this.name = "PlatformHttpError";
        this.status = options.status;
        this.code = options.code;
        this.id = options.id;
        this.taskId = options.taskId;
        this.taskStatus = options.taskStatus;
        this.createdAt = options.createdAt;
        this.stoppedAt = options.stoppedAt;
        this.hasGenerationResult = options.hasGenerationResult === true;
        this.billing = options.billing;
        this.hasInvalidTaskIdentity = options.hasInvalidTaskIdentity === true;
        this.currentRevision = options.currentRevision;
        this.usedBytes = options.usedBytes;
        this.limitBytes = options.limitBytes;
        this.saveDiagnostic = options.saveDiagnostic;
        this.requestId = options.requestId;
        this.taskCreated = options.taskCreated;
        this.submissionClosed = options.submissionClosed;
        this.hasTaskEvidence = options.hasTaskEvidence === true;
        this.readStage = options.readStage;
    }
}

export const PLATFORM_SESSION_UNAUTHORIZED_EVENT = "platform-session-unauthorized";

type PlatformErrorPayload = { error?: unknown; code?: unknown; id?: unknown; taskId?: unknown; status?: unknown; createdAt?: unknown; stoppedAt?: unknown; data?: unknown; billing?: unknown; currentRevision?: unknown; usedBytes?: unknown; limitBytes?: unknown; diagnostics?: unknown; requestId?: unknown; taskCreated?: unknown; submissionClosed?: unknown };

export function platformErrorMessage(value: unknown, fallback: string) {
    if (typeof value === "string" && value.trim()) return value;
    if (!value || typeof value !== "object") return fallback;
    const error = (value as PlatformErrorPayload).error;
    if (typeof error === "string" && error.trim()) return error;
    return error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string" ? (error as { message: string }).message : fallback;
}

export function platformRequestError(value: unknown, fallback: string, status?: number, notifyUnauthorized = true) {
    const payload = value && typeof value === "object" ? value as PlatformErrorPayload : {};
    const error = new PlatformHttpError(platformErrorMessage(value, fallback), {
        status,
        code: typeof payload.code === "string" ? payload.code : undefined,
        id: typeof payload.id === "string" ? payload.id : undefined,
        taskId: typeof payload.taskId === "string" ? payload.taskId : undefined,
        taskStatus: typeof payload.status === "string" ? payload.status : undefined,
        createdAt: canonicalTimestamp(payload.createdAt),
        stoppedAt: canonicalTimestamp(payload.stoppedAt),
        hasGenerationResult: hasPlatformGenerationResult(payload.data),
        billing: parseGenerationBilling(payload.billing),
        hasInvalidTaskIdentity: hasInvalidTaskIdentity(payload),
        currentRevision: typeof payload.currentRevision === "string" ? payload.currentRevision : undefined,
        usedBytes: nonNegativeSafeInteger(payload.usedBytes),
        limitBytes: nonNegativeSafeInteger(payload.limitBytes),
        saveDiagnostic: Array.isArray(payload.diagnostics) ? payload.diagnostics[0] : undefined,
        requestId: typeof payload.requestId === "string" ? payload.requestId : undefined,
        taskCreated: typeof payload.taskCreated === "boolean" ? payload.taskCreated : undefined,
        submissionClosed: payload.submissionClosed === true ? true : undefined,
        hasTaskEvidence: [payload.id, payload.taskId, payload.status, payload.billing].some(value => value !== undefined),
    });
    if (notifyUnauthorized && status === 401 && typeof window !== "undefined") window.dispatchEvent(new Event(PLATFORM_SESSION_UNAUTHORIZED_EVENT));
    return error;
}

function hasInvalidTaskIdentity(payload: PlatformErrorPayload) {
    return [payload.id, payload.taskId].some((value) => value !== undefined && (typeof value !== "string" || !value.trim()));
}

export function hasPlatformGenerationResult(data: unknown) {
    return Array.isArray(data) && data.some((item) => item && typeof item === "object" && [
        (item as { url?: unknown }).url,
        (item as { b64_json?: unknown }).b64_json,
    ].some((value) => typeof value === "string" && value.trim().length > 0));
}

function nonNegativeSafeInteger(value: unknown) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function canonicalTimestamp(value: unknown) {
    if (typeof value !== "string") return undefined;
    const parsed = new Date(value);
    return Number.isNaN(parsed.valueOf()) || parsed.toISOString() !== value ? undefined : value;
}

export async function readPlatformJson<T>(response: Response, signal?: AbortSignal | null): Promise<T> {
    let payload: PlatformErrorPayload | null;
    try { payload = await response.json(); }
    catch (error) {
        // Do not let a missing body hide a known denial, conflict or server status.
        if (!response.ok) throw platformRequestError(null, "平台请求失败", response.status);
        const name = error && typeof error === "object" && "name" in error ? error.name : undefined;
        const timedOut = name === "TimeoutError" || (name === "AbortError" && signal?.reason?.name === "TimeoutError");
        const code = timedOut ? "PLATFORM_RESPONSE_TIMEOUT" : name === "AbortError" ? "PLATFORM_RESPONSE_ABORTED"
            : name === "TypeError" ? "PLATFORM_RESPONSE_INTERRUPTED" : undefined;
        if (code) throw new PlatformHttpError(timedOut ? "读取平台响应超时，请重试连接" : "读取平台响应时连接中断，请重试连接", {
            status: response.status, code, readStage: "response_json",
        });
        throw platformResponseInvalid(response.status, "response_json");
    }
    if (response.ok) {
        if (payload === null) throw platformResponseInvalid(response.status, "response_json");
        return payload as T;
    }
    throw platformRequestError(payload, "平台请求失败", response.status);
}

export function platformResponseInvalid(status: number, readStage?: string) {
    return new PlatformHttpError("平台响应格式无效", { status, code: "PLATFORM_RESPONSE_INVALID", readStage });
}
