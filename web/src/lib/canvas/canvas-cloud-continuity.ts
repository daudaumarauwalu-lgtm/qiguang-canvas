import { canvasGenerationKind } from "./canvas-generation-target-kind";
import type { GenerationHistoryKind, GenerationHistoryRecord } from "@/types/generation-history";

export type CloudCanvasTaskStatus = "processing" | "submission_unknown" | "queued" | "completed" | "failed";
export type CloudCanvasGenerationKind = "image" | "video" | "audio";

export type CloudCanvasTaskSummary = {
    id: string;
    nodeId: string;
    resultSlotId: string;
    kind: CloudCanvasGenerationKind;
    status: CloudCanvasTaskStatus;
    createdAt: string;
    stoppedAt?: string;
    canvasRevisionAtAdmission: string;
    targetWasPresent: boolean;
    target: CloudCanvasTaskTarget;
    resultCount: number;
    submissionClosed?: boolean;
    needsReview?: boolean;
    delivery?: "saving" | "review" | "registering" | "ready";
    errorCode?: "LIGHT_TASK_WAIT_REVIEW" | "LIGHT_TASK_RESULT_REVIEW";
    error?: string;
};

export type CloudCanvasTaskTarget = {
    type: CloudCanvasGenerationKind | "panorama:viewer";
    title: string;
    position: { x: number; y: number };
    size: { width: number; height: number };
};

export type CloudCanvasHistoryCount = { nodeId: string; kind: GenerationHistoryKind; count: number };
export type CloudCanvasGenerationContinuity = { projectRevision: string; historyRepairPending: boolean; tasks: CloudCanvasTaskSummary[]; history: CloudCanvasHistoryCount[] };

export type CloudCanvasGenerationRecord = {
    id: string;
    resultIdentity: string;
    migrationIdentity?: string;
    nodeId: string;
    kind: GenerationHistoryKind;
    origin: "ai" | "upload";
    source: string;
    title: string;
    prompt?: string;
    model?: string;
    createdAt: string;
    updatedAt: string;
    detachedAt: string | null;
    contentIdentity: string;
    canvasMediaId?: string;
    verifiedMediaId?: string;
    fallbackUrl?: string;
    text?: string;
    width?: number;
    height?: number;
    bytes?: number;
    mimeType?: string;
    durationMs?: number;
};

export type CloudCanvasGenerationRecordWrite = Omit<CloudCanvasGenerationRecord, "id" | "updatedAt" | "detachedAt" | "fallbackUrl" | "verifiedMediaId"> & { recordId: string; detachedAt?: string };
export type CloudCanvasLegacyTaskResultOutcome = {
    taskId: string;
    resultOrdinal: number;
    nodeId: string;
    status: "created" | "existing" | "rejected";
    record?: CloudCanvasGenerationRecord;
    code?: string;
};
export type CloudCanvasGenerationRecordsPage = { records: CloudCanvasGenerationRecord[]; nextCursor?: string; historyRepairPending: boolean; outcomes?: CloudCanvasLegacyTaskResultOutcome[] };

const generationKinds = new Set(["image", "video", "audio"]);
const historyKinds = new Set(["image", "video", "audio", "text"]);
const taskStatuses = new Set(["processing", "submission_unknown", "queued", "completed", "failed"]);
const origins = new Set(["ai", "upload"]);

export function decodeCanvasGenerationContinuity(value: unknown): CloudCanvasGenerationContinuity {
    const source = object(value);
    return {
        projectRevision: string(source.projectRevision),
        historyRepairPending: boolean(source.historyRepairPending),
        tasks: array(source.tasks).map(decodeTask),
        history: array(source.history).map((entry) => {
            const item = object(entry);
            return { nodeId: string(item.nodeId), kind: member(item.kind, historyKinds) as GenerationHistoryKind, count: nonNegativeInteger(item.count) };
        }),
    };
}

export function decodeCanvasGenerationRecordsPage(value: unknown): CloudCanvasGenerationRecordsPage {
    const source = object(value);
    return {
        records: array(source.records).map(decodeRecord),
        ...(source.nextCursor === undefined ? {} : { nextCursor: string(source.nextCursor) }),
        historyRepairPending: source.historyRepairPending === undefined ? false : boolean(source.historyRepairPending),
        ...(source.outcomes === undefined ? {} : { outcomes: array(source.outcomes).map(decodeLegacyTaskOutcome) }),
    };
}

function decodeLegacyTaskOutcome(value: unknown): CloudCanvasLegacyTaskResultOutcome {
    const item = object(value);
    const status = member(item.status, new Set(["created", "existing", "rejected"])) as CloudCanvasLegacyTaskResultOutcome["status"];
    const code = item.code === undefined ? undefined : string(item.code);
    if (status === "rejected" && !code) throw new Error("Rejected legacy task outcome requires a code");
    return {
        taskId: string(item.taskId),
        resultOrdinal: nonNegativeInteger(item.resultOrdinal),
        nodeId: string(item.nodeId),
        status,
        ...(item.record === undefined ? {} : { record: decodeRecord(item.record) }),
        ...(code ? { code } : {}),
    };
}

export function decodeCanvasGenerationRecordEnvelope(value: unknown): CloudCanvasGenerationRecord {
    const source = object(value);
    return decodeRecord(source.record);
}

export function cloudRecordToGenerationHistory(record: CloudCanvasGenerationRecord, localProjectId: string, nodeId = record.nodeId): GenerationHistoryRecord {
    return {
        id: record.id,
        resultIdentity: record.resultIdentity,
        ...(record.migrationIdentity ? { migrationIdentity: record.migrationIdentity } : {}),
        kind: record.kind,
        origin: record.origin,
        source: record.source,
        title: record.title,
        ...(record.prompt !== undefined ? { prompt: record.prompt } : {}),
        ...(record.model !== undefined ? { model: record.model } : {}),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        detachedAt: record.detachedAt,
        contentIdentity: record.contentIdentity,
        canvasNodeIds: [JSON.stringify([localProjectId, nodeId])],
        ...(record.fallbackUrl ? { fallbackUrl: record.fallbackUrl } : {}),
        ...(record.text !== undefined ? { text: record.text } : {}),
        ...optionalNumbers(record),
        ...(record.mimeType ? { mimeType: record.mimeType } : {}),
    };
}

export function mergeCanvasCloudHistory(local: readonly GenerationHistoryRecord[], cloud: readonly CloudCanvasGenerationRecord[], localProjectId: string, nodeId: string): GenerationHistoryRecord[] {
    return mergeCanvasCloudHistoryRecords(local, cloud, (record) => cloudRecordToGenerationHistory(record, localProjectId, nodeId));
}

export function mergeCanvasProjectCloudHistory(local: readonly GenerationHistoryRecord[], cloud: readonly CloudCanvasGenerationRecord[], localProjectId: string): GenerationHistoryRecord[] {
    return mergeCanvasCloudHistoryRecords(local, cloud, (record) => cloudRecordToGenerationHistory(record, localProjectId));
}

function mergeCanvasCloudHistoryRecords(
    local: readonly GenerationHistoryRecord[],
    cloud: readonly CloudCanvasGenerationRecord[],
    convert: (record: CloudCanvasGenerationRecord) => GenerationHistoryRecord,
): GenerationHistoryRecord[] {
    const merged: GenerationHistoryRecord[] = [];
    const identityIndex = new Map<string, number>();
    const addLocal = (record: GenerationHistoryRecord) => {
        const identities = stableRecordIdentities(record);
        const matches = [
            ...new Set(
                identities.flatMap((identity) => {
                    const index = identityIndex.get(identity);
                    return index === undefined ? [] : [index];
                }),
            ),
        ].sort((a, b) => a - b);
        if (!matches.length) {
            merged.push({ ...record });
            identities.forEach((identity) => identityIndex.set(identity, merged.length - 1));
            return;
        }
        const index = matches[0];
        const existing = merged[index];
        merged[index] = {
            ...existing,
            ...(!existing.storageKey && record.storageKey ? { storageKey: record.storageKey } : {}),
            fallbackUrl: existing.fallbackUrl || record.fallbackUrl,
            canvasNodeIds: [...new Set([...(existing.canvasNodeIds || []), ...(record.canvasNodeIds || [])])],
        };
        stableRecordIdentities(merged[index]).forEach((identity) => identityIndex.set(identity, index));
        for (const duplicateIndex of matches.slice(1).sort((a, b) => b - a)) {
            const duplicate = merged[duplicateIndex];
            if (!merged[index].storageKey && duplicate.storageKey) merged[index].storageKey = duplicate.storageKey;
            if (!merged[index].fallbackUrl && duplicate.fallbackUrl) merged[index].fallbackUrl = duplicate.fallbackUrl;
            merged.splice(duplicateIndex, 1);
            rebuildIdentityIndex(merged, identityIndex);
        }
    };
    local.forEach(addLocal);
    for (const remote of cloud) {
        const converted = convert(remote);
        const matches = [
            ...new Set(
                stableRecordIdentities(converted).flatMap((identity) => {
                    const index = identityIndex.get(identity);
                    return index === undefined ? [] : [index];
                }),
            ),
        ].sort((a, b) => a - b);
        if (!matches.length) {
            merged.push(converted);
            rebuildIdentityIndex(merged, identityIndex);
            continue;
        }
        const localMatches = matches.map((index) => merged[index]);
        const index = matches[0];
        const storageKey = localMatches.find((record) => record.storageKey)?.storageKey;
        const fallbackUrl = localMatches.find((record) => record.fallbackUrl)?.fallbackUrl;
        merged[index] = {
            ...converted,
            ...Object.fromEntries(["width", "height", "bytes", "durationMs"].flatMap(key => {
                const field = key as "width" | "height" | "bytes" | "durationMs";
                const value = converted[field] ?? localMatches.find(record => record[field] !== undefined)?.[field];
                return value === undefined ? [] : [[key, value]];
            })),
            ...(storageKey ? { storageKey } : {}),
            // Preserve the local storage key for recovery/download flows, while
            // the history preview uses the server-owned fallback after this
            // identity is proven. Old provider URLs can expire while cloud
            // media remains readable.
            fallbackUrl: converted.fallbackUrl || fallbackUrl,
            // Keep the server-owned node first. Project-level deletion needs the
            // canonical node even when a local alias has since been inserted on
            // another node.
            canvasNodeIds: [...new Set([...(converted.canvasNodeIds || []), ...localMatches.flatMap((record) => record.canvasNodeIds || [])])],
        };
        matches
            .slice(1)
            .sort((a, b) => b - a)
            .forEach((duplicateIndex) => merged.splice(duplicateIndex, 1));
        rebuildIdentityIndex(merged, identityIndex);
    }
    return merged.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function summarizeCanvasNodeHistoryCount(localCount: number, cloudCount: number | undefined) {
    if (cloudCount === undefined) return { count: localCount, exact: false, mayHaveMultiple: localCount >= 2 };
    const count = Math.max(localCount, cloudCount);
    const exact = localCount === 0 || cloudCount === 0;
    return { count, exact, mayHaveMultiple: count >= 2 };
}

export function shouldRefreshCanvasNodeHistory(_state: { status: "idle" | "loading" | "ready" | "error" } | undefined, lastRequestKey: string | undefined, currentRequestKey: string) {
    return lastRequestKey !== currentRequestKey;
}

export function resolveCanvasNodeHistorySummary(summary: ReturnType<typeof summarizeCanvasNodeHistoryCount>, exactCount: number | undefined) {
    return exactCount === undefined ? summary : { count: exactCount, exact: true, mayHaveMultiple: exactCount >= 2 };
}

function decodeTask(value: unknown): CloudCanvasTaskSummary {
    const item = object(value);
    const target = object(item.target);
    const position = object(target.position);
    const size = object(target.size);
    const kind = member(item.kind, generationKinds) as CloudCanvasGenerationKind;
    const targetType = target.type === "panorama:viewer" ? target.type : member(target.type, generationKinds) as CloudCanvasGenerationKind;
    if (canvasGenerationKind(targetType) !== kind) throw new Error("Mismatched task target kind");
    return {
        id: string(item.id),
        nodeId: string(item.nodeId),
        resultSlotId: string(item.resultSlotId),
        kind,
        status: member(item.status, taskStatuses) as CloudCanvasTaskStatus,
        createdAt: isoTimestamp(item.createdAt),
        ...(item.stoppedAt === undefined ? {} : { stoppedAt: isoTimestamp(item.stoppedAt) }),
        canvasRevisionAtAdmission: string(item.canvasRevisionAtAdmission),
        targetWasPresent: boolean(item.targetWasPresent),
        target: { type: targetType, title: textString(target.title), position: { x: finite(position.x), y: finite(position.y) }, size: { width: positive(size.width), height: positive(size.height) } },
        resultCount: nonNegativeInteger(item.resultCount),
        ...(item.submissionClosed === true ? { submissionClosed: true } : {}),
        ...(item.delivery === undefined ? {} : { delivery: member(item.delivery, new Set(["saving", "review", "registering", "ready"])) as CloudCanvasTaskSummary["delivery"] }),
        ...(item.needsReview === true ? { needsReview: true } : {}),
        ...(item.errorCode === undefined ? {} : { errorCode: reviewErrorCode(item.errorCode) }),
        ...(item.error === undefined ? {} : { error: textString(item.error) }),
    };
}

function reviewErrorCode(value: unknown): CloudCanvasTaskSummary["errorCode"] {
    const code = string(value);
    if (code !== "LIGHT_TASK_WAIT_REVIEW" && code !== "LIGHT_TASK_RESULT_REVIEW") throw new Error("Unexpected review error code");
    return code;
}

function decodeRecord(value: unknown): CloudCanvasGenerationRecord {
    const item = object(value);
    return {
        id: string(item.id),
        resultIdentity: string(item.resultIdentity),
        ...(item.migrationIdentity === undefined ? {} : { migrationIdentity: string(item.migrationIdentity) }),
        nodeId: string(item.nodeId),
        kind: member(item.kind, historyKinds) as GenerationHistoryKind,
        origin: member(item.origin, origins) as "ai" | "upload",
        source: string(item.source),
        title: textString(item.title),
        ...(item.prompt === undefined ? {} : { prompt: textString(item.prompt) }),
        ...(item.model === undefined ? {} : { model: textString(item.model) }),
        createdAt: string(item.createdAt),
        updatedAt: string(item.updatedAt),
        detachedAt: item.detachedAt === null ? null : string(item.detachedAt),
        contentIdentity: string(item.contentIdentity),
        ...(item.canvasMediaId === undefined ? {} : { canvasMediaId: string(item.canvasMediaId) }),
        ...(item.verifiedMediaId === undefined ? {} : { verifiedMediaId: string(item.verifiedMediaId) }),
        ...(item.fallbackUrl === undefined ? {} : { fallbackUrl: string(item.fallbackUrl) }),
        ...(item.text === undefined ? {} : { text: textString(item.text) }),
        ...optionalNumbers(item),
        ...(item.mimeType === undefined ? {} : { mimeType: string(item.mimeType) }),
    };
}

function stableRecordIdentities(record: Pick<GenerationHistoryRecord, "id" | "resultIdentity" | "migrationIdentity" | "contentIdentity">) {
    return [record.resultIdentity && `result:${record.resultIdentity}`, record.migrationIdentity && `migration:${record.migrationIdentity}`, `record:${record.id}`].filter((value): value is string => Boolean(value));
}
function rebuildIdentityIndex(records: readonly GenerationHistoryRecord[], index: Map<string, number>) {
    index.clear();
    records.forEach((record, recordIndex) => stableRecordIdentities(record).forEach((identity) => index.set(identity, recordIndex)));
}
function optionalNumbers(source: Record<string, unknown>) {
    return Object.fromEntries(["width", "height", "bytes", "durationMs"].flatMap((key) => (source[key] === undefined ? [] : [[key, nonNegativeFinite(source[key])]])));
}
function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected object");
    return value as Record<string, unknown>;
}
function array(value: unknown): unknown[] {
    if (!Array.isArray(value)) throw new Error("Expected array");
    return value;
}
function string(value: unknown): string {
    if (typeof value !== "string" || !value) throw new Error("Expected string");
    return value;
}
function isoTimestamp(value: unknown): string {
    const result = string(value);
    const parsed = new Date(result);
    if (Number.isNaN(parsed.valueOf()) || parsed.toISOString() !== result) throw new Error("Expected ISO timestamp");
    return result;
}
function textString(value: unknown): string {
    if (typeof value !== "string") throw new Error("Expected text");
    return value;
}
function boolean(value: unknown): boolean {
    if (typeof value !== "boolean") throw new Error("Expected boolean");
    return value;
}
function member(value: unknown, values: ReadonlySet<string>): string {
    const result = string(value);
    if (!values.has(result)) throw new Error("Unexpected value");
    return result;
}
function finite(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Expected finite number");
    return value;
}
function positive(value: unknown): number {
    const result = finite(value);
    if (result <= 0) throw new Error("Expected positive number");
    return result;
}
function nonNegativeFinite(value: unknown): number {
    const result = finite(value);
    if (result < 0) throw new Error("Expected non-negative number");
    return result;
}
function nonNegativeInteger(value: unknown): number {
    const result = nonNegativeFinite(value);
    if (!Number.isInteger(result)) throw new Error("Expected integer");
    return result;
}
