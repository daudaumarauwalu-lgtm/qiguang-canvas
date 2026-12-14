import { decodeCanvasChangeOperations, mergeCanvasChangeOperations } from "@/types/canvas-change-records";
import type {
    CanvasChangeContext,
    CanvasChangeDelta,
    CanvasChangeDiagnosticReport,
    CanvasChangeEdgeRef,
    CanvasChangeNodeRef,
    CanvasChangeRecord,
    CanvasChangeRecordKind,
    CanvasChangeRecordPage,
    CanvasChangeRecordQuery,
    CanvasChangeSource,
} from "@/types/canvas-change-records";
import {
    canvasChangeDiagnosticSources,
    canvasChangeOutcomes,
    canvasChangeQueryLimit,
    canvasChangeReportIdLengthLimit,
    canvasChangeReportIdLimit,
    canvasChangeSourceLimit,
    canvasChangeSources,
    sanitizeCanvasDiagnostic,
} from "@/types/canvas-change-records";
import { boundedRequestSignal } from "./bounded-request-signal";
import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";

const CANVAS_PROJECTS_PATH = "/api/v1/canvas-projects";
const MAX_REPORT_BYTES = 256 * 1024;
const encoder = new TextEncoder();
/** 词表只有一处定义：types/canvas-change-records.ts。 */
const CHANGE_SOURCES = new Set<string>(canvasChangeSources);
const RECORD_KEYS = ["id", "sequence", "kind", "createdAt", "observedAt", "baseRevision", "revision", "editorSessionId", "context", "delta", "source", "outcome", "addedNodeIds", "removedNodeIds", "diagnostic"] as const;
/** 浏览器报告才有的可选字段；其余字段每条记录都必须存在。 */
const OPTIONAL_RECORD_KEYS = new Set<string>(["observedAt", "addedNodeIds", "removedNodeIds", "diagnostic"]);
const REQUIRED_RECORD_KEYS = RECORD_KEYS.filter((key) => !OPTIONAL_RECORD_KEYS.has(key));
const REVISION = /^[a-f0-9]{64}$/u;

/** 只读查询：服务器保存事务实际记录的变更，按 sequence 倒序分页。 */
export async function listCanvasProjectChanges(projectId: string, query: CanvasChangeRecordQuery = {}, signal?: AbortSignal): Promise<CanvasChangeRecordPage> {
    const response = await fetch(`${projectPath(projectId)}/changes${queryString(query)}`, { method: "GET", credentials: "include", signal: boundedRequestSignal(signal, 30_000) });
    const payload = await readPlatformJson<unknown>(response);
    if (response.status !== 200) throw platformResponseInvalid(response.status);
    try {
        const envelope = strictRecord(payload, ["records", "nextCursor"]);
        if (!Array.isArray(envelope.records)) throw new Error("Invalid change records");
        return { records: envelope.records.map(decodeRecord), nextCursor: envelope.nextCursor === null ? null : decimal(envelope.nextCursor) };
    } catch {
        throw platformResponseInvalid(response.status);
    }
}

/**
 * 浏览器诊断上报：只自报本机观察到的事实。同 eventId 同内容幂等，异内容由服务器裁决。
 * 这里只做结构收敛，使请求始终满足契约上限；超出上限的可选编号会被丢弃而不是改动事实。
 */
export async function reportCanvasProjectChange(projectId: string, report: CanvasChangeDiagnosticReport, signal?: AbortSignal) {
    const body = reportBody(report);
    const response = await fetch(`${projectPath(projectId)}/changes`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: boundedRequestSignal(signal, 30_000),
    });
    // 成功响应体不是契约的一部分；失败时读取结构化错误（状态、code）交给上层判定。
    if (!response.ok) await readPlatformJson<unknown>(response);
}

function reportBody(report: CanvasChangeDiagnosticReport) {
    if (typeof report.eventId !== "string" || !report.eventId || Array.from(report.eventId).length > canvasChangeReportIdLengthLimit) {
        throw Object.assign(new Error("本机诊断缺少可用的事件编号"), { code: "CANVAS_CHANGE_REPORT_INVALID" });
    }
    if (!canvasChangeDiagnosticSources.includes(report.source) || !canvasChangeOutcomes.includes(report.outcome)) {
        throw Object.assign(new Error("本机诊断的事件类型无效"), { code: "CANVAS_CHANGE_REPORT_INVALID" });
    }
    const body: Record<string, unknown> = { eventId: report.eventId, source: report.source, outcome: report.outcome };
    const diagnostic = sanitizeCanvasDiagnostic(report.diagnostic);
    if (diagnostic) body.diagnostic = diagnostic;
    if (report.source === "diagnostic" && !diagnostic) throw Object.assign(new Error("诊断字段无效"), { code: "CANVAS_CHANGE_REPORT_INVALID" });
    // 观察时间由报告方固定；格式不可用时省略而不是改写发生时刻。
    const observedAt = timestamp(report.observedAt);
    if (observedAt) body.observedAt = observedAt;
    const baseRevision = revisionValue(report.baseRevision);
    if (baseRevision) body.baseRevision = baseRevision;
    const revision = revisionValue(report.revision);
    if (revision) body.revision = revision;
    const context = canvasChangeContextBody(report.context);
    if (context) body.context = context;
    const addedNodeIds = nodeIdList(report.addedNodeIds);
    const removedNodeIds = nodeIdList(report.removedNodeIds);
    if (addedNodeIds) body.addedNodeIds = addedNodeIds;
    if (removedNodeIds) body.removedNodeIds = removedNodeIds;
    // 契约整体上限 256KiB，按 UTF-8 实际字节判断（中文等多字节字符不能按字符数估算）。
    if (reportByteLength(body) > MAX_REPORT_BYTES) {
        if (body.addedNodeIds === undefined && body.removedNodeIds === undefined) throw reportTooLarge();
        delete body.addedNodeIds;
        delete body.removedNodeIds;
        // 裁掉可选编号就不再是完整报告；没有 context 可标注时明确拒绝，而不是伪装完整。
        if (!body.context) throw reportTooLarge();
        body.context = { ...(body.context as Record<string, unknown>), complete: false };
        if (reportByteLength(body) > MAX_REPORT_BYTES) throw reportTooLarge();
    }
    return body;
}

function reportByteLength(body: Record<string, unknown>) {
    return encoder.encode(JSON.stringify(body)).byteLength;
}

/** 明确失败：本条自报太大，不能以不完整内容冒充事实；上层会保留并标记为暂缓。 */
function reportTooLarge() {
    return Object.assign(new Error("本机诊断超出上报上限，未能发送"), { status: 413, code: "CANVAS_CHANGE_REPORT_TOO_LARGE" });
}

/** PUT 保存请求携带的来源批次；不可用的身份直接省略，绝不发送半份来源。 */
function canvasChangeContextBody(value?: CanvasChangeContext) {
    if (!value || typeof value.batchId !== "string" || !value.batchId || Array.from(value.batchId).length > canvasChangeReportIdLengthLimit) return undefined;
    const sources = Array.from(new Set((Array.isArray(value.sources) ? value.sources : []).filter((source): source is CanvasChangeSource => typeof source === "string" && CHANGE_SOURCES.has(source)))).slice(0, canvasChangeSourceLimit);
    if (!sources.length) return undefined;
    const evidence = mergeCanvasChangeOperations([], value.operations);
    return { batchId: value.batchId, sources, ...evidence, complete: value.complete === true && evidence.complete };
}

function nodeIdList(value?: string[]) {
    if (!Array.isArray(value)) return undefined;
    return value.filter((id) => typeof id === "string" && id.length > 0 && Array.from(id).length <= canvasChangeReportIdLengthLimit).slice(0, canvasChangeReportIdLimit);
}

function revisionValue(value?: string) {
    return typeof value === "string" && REVISION.test(value) ? value : undefined;
}

function queryString(query: CanvasChangeRecordQuery) {
    const parameters = new URLSearchParams();
    const nodeId = boundedText(query.nodeId, canvasChangeReportIdLengthLimit);
    if (nodeId) parameters.set("nodeId", nodeId);
    const before = query.before === undefined ? undefined : decimal(query.before);
    if (before) parameters.set("before", before);
    const limit = typeof query.limit === "number" && Number.isSafeInteger(query.limit) ? Math.min(Math.max(query.limit, 1), canvasChangeQueryLimit) : undefined;
    if (limit !== undefined) parameters.set("limit", String(limit));
    const from = timestamp(query.from);
    if (from) parameters.set("from", from);
    const to = timestamp(query.to);
    if (to) parameters.set("to", to);
    const value = parameters.toString();
    return value ? `?${value}` : "";
}

function decodeRecord(value: unknown): CanvasChangeRecord {
    const raw = strictRecord(value, RECORD_KEYS, REQUIRED_RECORD_KEYS);
    const kind = raw.kind;
    if (kind !== "saved" && kind !== "client") throw new Error("Invalid change kind");
    const record: CanvasChangeRecord = {
        id: identifier(raw.id),
        sequence: decimal(raw.sequence) as string,
        kind: kind as CanvasChangeRecordKind,
        createdAt: timestamp(raw.createdAt) as string,
        baseRevision: raw.baseRevision === null ? null : revision(raw.baseRevision),
        revision: raw.revision === null ? null : revision(raw.revision),
        editorSessionId: raw.editorSessionId === null ? null : identifier(raw.editorSessionId),
        context: raw.context === null ? null : decodeContext(raw.context),
        delta: raw.delta === null ? null : decodeDelta(raw.delta),
        source: raw.source === null ? null : boundedText(raw.source, 64) as string,
        outcome: raw.outcome === null ? null : boundedText(raw.outcome, 64) as string,
    };
    if (raw.addedNodeIds !== undefined) record.addedNodeIds = decodeNodeIds(raw.addedNodeIds);
    if (raw.diagnostic !== undefined) {
        record.diagnostic = raw.diagnostic === null ? null : sanitizeCanvasDiagnostic(raw.diagnostic);
        if (record.diagnostic === undefined) throw new Error("Invalid diagnostic");
    }
    if (raw.removedNodeIds !== undefined) record.removedNodeIds = decodeNodeIds(raw.removedNodeIds);
    if (raw.observedAt !== undefined) record.observedAt = raw.observedAt === null ? null : timestamp(raw.observedAt) as string;
    if (record.observedAt === undefined && "observedAt" in raw) throw new Error("Invalid observation time");
    if (record.kind === "saved" && !record.delta) throw new Error("A saved record must describe its delta");
    if (record.kind === "client" && !record.source) throw new Error("A browser report must name its source");
    return record;
}

function decodeContext(value: unknown): CanvasChangeContext {
    const raw = strictRecord(value, ["batchId", "sources", "complete", "operations"], ["batchId", "sources", "complete"]);
    if (!Array.isArray(raw.sources) || raw.sources.length > canvasChangeSourceLimit) throw new Error("Invalid change sources");
    const sources = raw.sources.map((source) => boundedText(source, 64));
    if (new Set(sources).size !== sources.length || sources.some((source) => !CHANGE_SOURCES.has(source as string))) throw new Error("Unknown change source");
    if (typeof raw.complete !== "boolean") throw new Error("Invalid change completeness");
    return { batchId: identifier(raw.batchId), sources: sources as CanvasChangeSource[], complete: raw.complete, ...(raw.operations !== undefined ? { operations: decodeCanvasChangeOperations(raw.operations) } : {}) };
}

function decodeDelta(value: unknown): CanvasChangeDelta {
    const raw = strictRecord(value, ["addedNodes", "removedNodes", "addedEdges", "removedEdges", "modifiedNodes"], ["addedNodes", "removedNodes", "addedEdges", "removedEdges"]);
    return {
        ...(raw.modifiedNodes !== undefined ? { modifiedNodes: decodeModifiedNodes(raw.modifiedNodes) } : {}),
        addedNodes: decodeNodes(raw.addedNodes),
        removedNodes: decodeNodes(raw.removedNodes),
        addedEdges: decodeEdges(raw.addedEdges),
        removedEdges: decodeEdges(raw.removedEdges),
    };
}

function decodeModifiedNodes(value: unknown) {
    if (!Array.isArray(value) || value.length > canvasChangeReportIdLimit) throw new Error("Invalid modified nodes");
    return value.map((item) => {
        const raw = strictRecord(item, ["id", "type", "fields"]);
        if (!Array.isArray(raw.fields) || raw.fields.length > 64) throw new Error("Invalid modified fields");
        const fields = raw.fields.map((field) => {
            if (typeof field !== "string" || !/^[A-Za-z][A-Za-z0-9_.]{0,63}$/u.test(field)) throw new Error("Invalid modified field");
            return field;
        });
        return { id: identifier(raw.id), type: boundedText(raw.type, 64) as string, fields };
    });
}

function decodeNodes(value: unknown): CanvasChangeNodeRef[] {
    if (!Array.isArray(value) || value.length > canvasChangeReportIdLimit) throw new Error("Invalid node delta");
    return value.map((item) => {
        const raw = strictRecord(item, ["id", "type", "mediaIds"]);
        return { id: identifier(raw.id), type: boundedText(raw.type, 64) as string, mediaIds: decodeNodeIds(raw.mediaIds) };
    });
}

function decodeEdges(value: unknown): CanvasChangeEdgeRef[] {
    if (!Array.isArray(value) || value.length > canvasChangeReportIdLimit) throw new Error("Invalid edge delta");
    return value.map((item) => {
        const raw = strictRecord(item, ["id", "fromNodeId", "toNodeId"]);
        return { id: identifier(raw.id), fromNodeId: identifier(raw.fromNodeId), toNodeId: identifier(raw.toNodeId) };
    });
}

function decodeNodeIds(value: unknown) {
    if (!Array.isArray(value) || value.length > canvasChangeReportIdLimit) throw new Error("Invalid node ids");
    return value.map((id) => identifier(id));
}

function strictRecord(value: unknown, keys: readonly string[], required: readonly string[] = keys): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.prototype.toString.call(value) !== "[object Object]") throw new Error("Expected object");
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some((key) => !keys.includes(key))) throw new Error("Unexpected fields");
    if (required.some((key) => !(key in record))) throw new Error("Missing fields");
    return record;
}

function identifier(value: unknown) {
    const text = boundedText(value, canvasChangeReportIdLengthLimit);
    if (!text) throw new Error("Invalid identifier");
    return text;
}

function revision(value: unknown) {
    if (typeof value !== "string" || !REVISION.test(value)) throw new Error("Invalid revision");
    return value;
}

function decimal(value: unknown) {
    if (typeof value !== "string" || !/^\d{1,20}$/u.test(value)) throw new Error("Invalid decimal identity");
    return value;
}

function timestamp(value: unknown) {
    if (typeof value !== "string") return undefined;
    const parsed = new Date(value);
    return Number.isNaN(parsed.valueOf()) || parsed.toISOString() !== value ? undefined : value;
}

function boundedText(value: unknown, length: number) {
    return typeof value === "string" && value.length > 0 && Array.from(value).length <= length && !/[\s\u0000-\u001f\u007f]/u.test(value) ? value : undefined;
}

function projectPath(projectId: string) {
    return `${CANVAS_PROJECTS_PATH}/${encodeURIComponent(projectId)}`;
}
