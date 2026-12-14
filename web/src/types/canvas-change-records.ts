/**
 * 节点变更记录的接口类型。契约见 docs/development/2026-09-17-node-change-records.md。
 * 服务器事实 kind=saved 与浏览器自报 kind=client 永不同名混用。
 */
import type { CanvasValidationDetails } from "./canvas-cloud";

export const canvasValidationFields = [
    "document", "schemaVersion", "canvas", "nodes",
    "node", "node.type", "node.data", "edges",
    "media", "composerDocument", "promptDocument", "prompt",
    "composerContent", "generationPrompt", "errorDetails", "generationCards",
    "deletedGenerationCardIds", "deletedImageResults", "referenceMediaIds", "retainedMedia", "images",
    "texts", "content", "title", "count",
    "textCount", "generationMode", "generationType", "reasoningEffort",
    "groupId", "groupColor", "freeResize", "panoramaView", "scenePlan", "scenePlanOutputId",
    "primaryImageId", "primaryTextId", "selectedGenerationCardId", "model",
    "size", "quality", "sync.active", "sync.active.baseRevision",
    "sync.active.update", "sync.archivedDraftRevision", "sync.blockedReason", "sync.changeContext",
    "sync.clientCreateId", "sync.cloudProjectId", "sync.confirmedDocument", "sync.confirmedName",
    "sync.confirmedRevision", "sync.latestQueuedSnapshot", "sync.localProjectId", "sync.mediaBindings",
    "sync.mediaBindings.uploadId", "sync.mediaTransfers", "sync.mediaTransfers.plan.nodeId", "sync.mediaTransfers.plan.uploadId",
    "sync.mediaTransfers.requestedQueueId", "sync.projectedDocument", "sync.record", "sync.remoteRevision",
    "sync.retiredMediaBindings", "sync.savedSnapshot", "sync.snapshot.backgroundMode", "sync.snapshot.connections",
    "sync.snapshot.editOrder", "sync.snapshot.nodes", "sync.snapshot.queueId", "sync.snapshot.showImageInfo",
    "sync.snapshot.title", "sync.snapshot.viewport", "sync.state", "sync.userId",
    "sync.version", "sync.workingSnapshot",
] as const;
export const canvasValidationReasons = ["INVALID_TYPE", "INVALID_VALUE", "UNKNOWN_FIELD", "DUPLICATE_ID", "TEXT_BYTES_EXCEEDED", "DOCUMENT_BYTES_EXCEEDED", "COLLECTION_LIMIT_EXCEEDED", "IDENTITY_MISMATCH", "STATE_INVARIANT", "INVALID_IDENTIFIER", "INVALID_REVISION", "TRANSACTION_CONFLICT", "DATABASE_UNAVAILABLE", "DATABASE_CONSTRAINT", "DATABASE_QUERY_FAILED"] as const;

/** Only schema-owned names and counts cross the diagnostics boundary. */
export function sanitizeCanvasValidationDetails(value: unknown): CanvasValidationDetails {
    const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const result: CanvasValidationDetails = {};
    if (canvasValidationFields.includes(raw.field as typeof canvasValidationFields[number])) result.field = raw.field as string;
    if (canvasValidationReasons.includes(raw.reason as typeof canvasValidationReasons[number])) result.reason = raw.reason as CanvasValidationDetails["reason"];
    for (const key of ["actual", "limit"] as const) if (typeof raw[key] === "number" && Number.isSafeInteger(raw[key]) && raw[key] >= 0) result[key] = raw[key];
    if (raw.unit === "bytes" || raw.unit === "items" || raw.unit === "characters") result.unit = raw.unit;
    return result;
}

/** 本地编辑到云保存的来源词表；HTTP 契约固定，增删都需要同步后端。 */
export const canvasChangeSources = [
    "edit",
    "delete", // Observed reduction; only operations can name an explicit deleting actor.
    "connect",
    "undo",
    "redo",
    "restore",
    "task_result",
    "history_link",
    "cloud_adoption",
    "unknown",
] as const;

export type CanvasChangeSource = (typeof canvasChangeSources)[number];

/** 浏览器诊断自报事件，不代替服务器保存事实。 */
export const canvasChangeDiagnosticSources = ["cloud_adoption", "save_failed", "save_conflict", "diagnostic"] as const;

export type CanvasChangeDiagnosticSource = (typeof canvasChangeDiagnosticSources)[number];

export const canvasChangeOutcomes = ["started", "completed", "failed"] as const;

export type CanvasChangeOutcome = (typeof canvasChangeOutcomes)[number];

export const canvasDiagnosticCategories = ["operation", "sync", "generation", "media", "display", "runtime"] as const;
export type CanvasBindingEvidence = {
    role?: "primary" | "image_slot" | "reference" | "source_video" | "retained_media";
    sourceIndex?: number;
    keyKind?: "none" | "pending" | "cloud" | "content_addressed" | "local";
    contentKind?: "none" | "blob" | "data" | "task_url" | "cloud_url" | "other";
    planSourceKeyKind?: CanvasBindingEvidence["keyKind"];
    sameKeyLocations?: number;
    sameContentLocations?: number;
    matchingPlans?: number;
    keyBound?: boolean;
    planKeyMatches?: boolean;
    descriptorConflict?: boolean;
};

/** Fixed categories and equality facts only; never media keys or content. */
export function sanitizeCanvasBindingEvidence(value: unknown): CanvasBindingEvidence | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    const enums = {
        role: ["primary", "image_slot", "reference", "source_video", "retained_media"],
        keyKind: ["none", "pending", "cloud", "content_addressed", "local"],
        planSourceKeyKind: ["none", "pending", "cloud", "content_addressed", "local"],
        contentKind: ["none", "blob", "data", "task_url", "cloud_url", "other"],
    };
    for (const [key, values] of Object.entries(enums)) if (typeof raw[key] === "string" && values.includes(raw[key])) result[key] = raw[key];
    for (const key of ["sourceIndex", "sameKeyLocations", "sameContentLocations", "matchingPlans"]) {
        const count = raw[key];
        if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0 && count <= 1_000_000) result[key] = count;
    }
    for (const key of ["keyBound", "planKeyMatches", "descriptorConflict"]) if (typeof raw[key] === "boolean") result[key] = raw[key];
    return Object.keys(result).length ? result as CanvasBindingEvidence : undefined;
}
export const canvasEditorTimingNumbers = ["timerDelayMs", "intervalMs", "localWaitMs", "fetchMs", "headersMs", "bodyMs", "preSendMs", "dnsMs", "connectMs", "tlsMs", "ttfbMs", "downloadMs", "serverMs", "authMs", "bodyReadMs", "admissionMs", "rowMs", "initializeMs", "writeMs", "transactionMs"] as const;
export type CanvasEditorTiming = Partial<Record<typeof canvasEditorTimingNumbers[number], number>> & {
    requestId?: string; protocol?: "http/1.1" | "h2" | "h3"; visibility?: "visible" | "hidden"; resourceFound?: boolean;
};
export function sanitizeCanvasEditorTiming(value: unknown): CanvasEditorTiming | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>, result: CanvasEditorTiming = {};
    for (const key of canvasEditorTimingNumbers) if (typeof raw[key] === "number" && Number.isFinite(raw[key]) && raw[key] >= 0 && raw[key] <= 604_800_000) result[key] = Math.round(raw[key]);
    if (typeof raw.requestId === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(raw.requestId)) result.requestId = raw.requestId;
    if (["http/1.1", "h2", "h3"].includes(raw.protocol as string)) result.protocol = raw.protocol as CanvasEditorTiming["protocol"];
    if (raw.visibility === "visible" || raw.visibility === "hidden") result.visibility = raw.visibility;
    if (typeof raw.resourceFound === "boolean") result.resourceFound = raw.resourceFound;
    return Object.keys(result).length ? result : undefined;
}
export type CanvasDiagnostic = CanvasValidationDetails & {
    category: (typeof canvasDiagnosticCategories)[number];
    event: string;
    stage?: string;
    code?: string;
    nodeId?: string;
    taskId?: string;
    mediaId?: string;
    queueId?: string;
    sessionId?: string;
    buildId?: string;
    durationMs?: number;
    status?: number;
    count?: number;
    sourceKind?: string;
    readStage?: string;
    scope?: string;
    errorId?: string;
    locationId?: string;
    mediaSourceId?: string;
    line?: number;
    column?: number;
    lastObservedAt?: string;
    viewportBefore?: { x: number; y: number; k: number };
    viewportAfter?: { x: number; y: number; k: number };
    lastInputAgeMs?: number;
    interactionActive?: boolean;
    bindingEvidence?: CanvasBindingEvidence;
    editorTiming?: CanvasEditorTiming;
};

/** Shared wire boundary: never copy free-form errors, URLs, prompts or arbitrary fields. */
export function sanitizeCanvasDiagnostic(value: unknown): CanvasDiagnostic | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const raw = value as Record<string, unknown>;
    const token = (input: unknown) => typeof input === "string" && /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u.test(input);
    if (!canvasDiagnosticCategories.includes(raw.category as CanvasDiagnostic["category"]) || !token(raw.event)) return undefined;
    const result: CanvasDiagnostic = { category: raw.category as CanvasDiagnostic["category"], event: raw.event as string, ...sanitizeCanvasValidationDetails(raw) };
    if (typeof raw.lastObservedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw.lastObservedAt)) {
        const date = new Date(raw.lastObservedAt);
        if (Number.isFinite(date.valueOf()) && date.toISOString() === raw.lastObservedAt) result.lastObservedAt = raw.lastObservedAt;
    }
    for (const key of ["stage", "code", "sourceKind", "readStage", "scope"] as const) if (token(raw[key])) result[key] = raw[key] as string;
    for (const key of ["nodeId", "taskId", "mediaId", "queueId", "sessionId", "buildId", "errorId", "locationId", "mediaSourceId"] as const) {
        if (typeof raw[key] === "string" && /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/u.test(raw[key])) result[key] = raw[key];
    }
    for (const key of ["durationMs", "status", "count", "line", "column"] as const) {
        const number = raw[key];
        if (typeof number === "number" && Number.isSafeInteger(number) && number >= 0 && number <= (key === "status" ? 599 : key === "count" ? 1_000_000 : 604_800_000)) result[key] = number;
    }
    for (const key of ["viewportBefore", "viewportAfter"] as const) {
        const view = raw[key] as Record<string, unknown> | undefined;
        if (view && typeof view === "object" && !Array.isArray(view)
            && [view.x, view.y, view.k].every(number => typeof number === "number" && Number.isFinite(number))
            && Math.abs(view.x as number) <= Number.MAX_SAFE_INTEGER && Math.abs(view.y as number) <= Number.MAX_SAFE_INTEGER
            && (view.k as number) > 0 && (view.k as number) <= 3) {
            result[key] = { x: view.x as number, y: view.y as number, k: view.k as number };
        }
    }
    if (typeof raw.lastInputAgeMs === "number" && Number.isSafeInteger(raw.lastInputAgeMs) && raw.lastInputAgeMs >= 0 && raw.lastInputAgeMs <= 604_800_000) result.lastInputAgeMs = raw.lastInputAgeMs;
    if (typeof raw.interactionActive === "boolean") result.interactionActive = raw.interactionActive;
    const bindingEvidence = sanitizeCanvasBindingEvidence(raw.bindingEvidence);
    if (bindingEvidence) result.bindingEvidence = bindingEvidence;
    const editorTiming = sanitizeCanvasEditorTiming(raw.editorTiming);
    if (editorTiming) result.editorTiming = editorTiming;
    return result;
}

/** 随本地保存/队列/请求身份保留的轻量来源批次，不进入画布文档也不参与内容哈希。 */
export type CanvasChangeContext = {
    batchId: string;
    sources: CanvasChangeSource[];
    complete: boolean;
    operations?: CanvasChangeOperation[];
};

export type CanvasChangeNodeRef = { id: string; type: string; mediaIds: string[] };
export type CanvasChangeEdgeRef = { id: string; fromNodeId: string; toNodeId: string };

export type CanvasChangeDelta = {
    modifiedNodes?: { id: string; type: string; fields: string[] }[];
    addedNodes: CanvasChangeNodeRef[];
    removedNodes: CanvasChangeNodeRef[];
    addedEdges: CanvasChangeEdgeRef[];
    removedEdges: CanvasChangeEdgeRef[];
};

export type CanvasChangeRecordKind = "saved" | "client";

export type CanvasChangeRecord = {
    id: string;
    sequence: string;
    kind: CanvasChangeRecordKind;
    /** 记录时间：服务器确认行是服务器时间，浏览器报告行是服务端收到时间。 */
    createdAt: string;
    /** 浏览器报告可选：本机观察到该事实的时间，补传后仍表示发生时刻。 */
    observedAt?: string | null;
    baseRevision: string | null;
    revision: string | null;
    editorSessionId: string | null;
    context: CanvasChangeContext | null;
    delta: CanvasChangeDelta | null;
    source: string | null;
    outcome: string | null;
    addedNodeIds?: string[];
    removedNodeIds?: string[];
    diagnostic?: CanvasDiagnostic | null;
};

export type CanvasChangeRecordPage = { records: CanvasChangeRecord[]; nextCursor: string | null };

export type CanvasChangeRecordQuery = {
    nodeId?: string;
    before?: string;
    limit?: number;
    from?: string;
    to?: string;
};

/** POST /changes 的请求体；只自报事实，不含完整画布、错误堆栈或提示词。 */
export type CanvasChangeDiagnosticReport = {
    eventId: string;
    source: CanvasChangeDiagnosticSource;
    outcome: CanvasChangeOutcome;
    /** 本机观察时间；补传时保持原观察时刻，服务器收到时间不能替代它。 */
    observedAt?: string;
    baseRevision?: string;
    revision?: string;
    addedNodeIds?: string[];
    removedNodeIds?: string[];
    context?: CanvasChangeContext;
    diagnostic?: CanvasDiagnostic;
};

export const canvasChangeSourceLimit = 16;
export const canvasChangeReportIdLimit = 5000;
export const canvasChangeReportIdLengthLimit = 128;
export const canvasChangeQueryLimit = 100;
export const canvasChangeDiagnosticEntryLimit = 100;


/** Explicit command evidence only; never used to apply or suppress document edits. */
export type CanvasChangeTarget = {
    kind: "node" | "edge" | "image" | "generation_card";
    id: string;
    nodeId?: string;
    taskId?: string;
    resultOrdinal?: number;
};
export type CanvasChangeOperation = {
    eventId: string;
    actor: "user" | "agent" | "undo" | "redo";
    action: "remove" | "restore";
    targets: CanvasChangeTarget[];
};
export const canvasChangeOperationLimit = 100;
export const canvasChangeTargetLimit = 5000;

/** Shared browser wire/storage boundary. Only identity fields leave the editor. */
export function decodeCanvasChangeOperations(value: unknown): CanvasChangeOperation[] {
    const fail = (): never => { throw new Error("Invalid canvas operation evidence"); };
    const object = (input: unknown, keys: string[]) => {
        if (!input || typeof input !== "object" || Array.isArray(input)) return fail();
        const raw = input as Record<string, unknown>;
        if (Object.keys(raw).some(key => !keys.includes(key))) fail();
        return raw;
    };
    const id = (input: unknown): string => typeof input === "string" && input.length > 0 && Array.from(input).length <= 128 && !/[\u0000-\u001f\u007f]/u.test(input) ? input : fail();
    if (!Array.isArray(value) || value.length > canvasChangeOperationLimit) return fail();
    const events = new Set<string>();
    let count = 0;
    return value.map(entry => {
        const raw = object(entry, ["eventId", "actor", "action", "targets"]);
        const eventId = id(raw.eventId);
        if (!/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/u.test(eventId)) fail();
        if (events.has(eventId)) fail();
        events.add(eventId);
        if (!["user", "agent", "undo", "redo"].includes(raw.actor as string) || !["remove", "restore"].includes(raw.action as string)) fail();
        if (!Array.isArray(raw.targets) || !raw.targets.length) return fail();
        count += raw.targets.length;
        if (count > canvasChangeTargetLimit) fail();
        const seen = new Set<string>();
        const targets = raw.targets.map(input => {
            const target = object(input, ["kind", "id", "nodeId", "taskId", "resultOrdinal"]);
            if (!["node", "edge", "image", "generation_card"].includes(target.kind as string)) fail();
            const result: CanvasChangeTarget = { kind: target.kind as CanvasChangeTarget["kind"], id: id(target.id) };
            for (const key of ["nodeId", "taskId"] as const) if (target[key] !== undefined) result[key] = id(target[key]);
            if ((result.kind === "image" || result.kind === "generation_card") && !result.nodeId) fail();
            if (target.resultOrdinal !== undefined) {
                if (typeof target.resultOrdinal !== "number" || !Number.isSafeInteger(target.resultOrdinal) || target.resultOrdinal < 0) fail();
                result.resultOrdinal = target.resultOrdinal as number;
            }
            return result;
        }).filter(target => {
            const key = JSON.stringify(target);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        return { eventId, actor: raw.actor as CanvasChangeOperation["actor"], action: raw.action as CanvasChangeOperation["action"], targets };
    });
}

/** Preserve ordered evidence within the existing batch; truncation is always explicit. */
export function mergeCanvasChangeOperations(previous: readonly CanvasChangeOperation[] = [], next: readonly CanvasChangeOperation[] = []) {
    if (!Array.isArray(previous) || !Array.isArray(next)) return { complete: false };
    const operations: CanvasChangeOperation[] = [];
    const events = new Map<string, string>();
    let complete = true;
    let count = 0;
    for (const operation of [...previous, ...next]) {
        let accepted: CanvasChangeOperation;
        try { accepted = decodeCanvasChangeOperations([operation])[0]; }
        catch { complete = false; continue; }
        const encoded = JSON.stringify(accepted);
        const existing = events.get(accepted.eventId);
        if (existing !== undefined) { if (existing !== encoded) complete = false; continue; }
        if (operations.length >= canvasChangeOperationLimit || count + accepted.targets.length > canvasChangeTargetLimit) { complete = false; continue; }
        events.set(accepted.eventId, encoded);
        count += accepted.targets.length;
        operations.push(accepted);
    }
    // Leave room for existing batch/source fields inside the server 256 KiB limit.
    // Oversized evidence never blocks document saving.
    if (new TextEncoder().encode(JSON.stringify(operations)).byteLength > 250 * 1024) return { complete: false };
    return { ...(operations.length ? { operations } : {}), complete };
}
