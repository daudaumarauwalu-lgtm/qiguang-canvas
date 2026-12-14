import {
    decodeCanvasGenerationContinuity,
    decodeCanvasGenerationRecordEnvelope,
    decodeCanvasGenerationRecordsPage,
    type CloudCanvasGenerationContinuity,
    type CloudCanvasGenerationRecord,
    type CloudCanvasGenerationRecordWrite,
    type CloudCanvasGenerationRecordsPage,
    type CloudCanvasLegacyTaskResultOutcome,
} from "@/lib/canvas/canvas-cloud-continuity";
import { withCanvasEditorSession } from "@/services/canvas-editor-session";
import { boundedRequestSignal } from "./bounded-request-signal";
import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";

export async function getCanvasGenerationContinuity(projectId: string, signal?: AbortSignal): Promise<CloudCanvasGenerationContinuity> {
    const response = await fetch(`${projectPath(projectId)}/continuity`, { credentials: "include", signal: boundedRequestSignal(signal, 30_000) });
    return decodeResponse(response, decodeCanvasGenerationContinuity);
}

export async function getCanvasGenerationResults(projectId: string, input: { nodeId?: string; limit?: number; cursor?: string; signal?: AbortSignal }): Promise<CloudCanvasGenerationRecordsPage> {
    const query = new URLSearchParams({ limit: String(Math.max(1, Math.min(50, Math.trunc(input.limit || 20)))) });
    if (input.nodeId) query.set("nodeId", input.nodeId);
    if (input.cursor) query.set("cursor", input.cursor);
    const response = await fetch(`${projectPath(projectId)}/generation-results?${query}`, { credentials: "include", signal: boundedRequestSignal(input.signal, 30_000) });
    return decodeResponse(response, decodeCanvasGenerationRecordsPage);
}

export async function getCanvasGenerationRecord(projectId: string, recordId: string, signal?: AbortSignal, mediaId?: string): Promise<CloudCanvasGenerationRecord> {
    const query = mediaId ? `?${new URLSearchParams({ mediaId })}` : "";
    const response = await fetch(`${projectPath(projectId)}/generation-results/${encodeURIComponent(recordId)}${query}`, { credentials: "include", signal: boundedRequestSignal(signal, 30_000) });
    return decodeResponse(response, decodeCanvasGenerationRecordEnvelope);
}

export async function writeCanvasGenerationResults(projectId: string, records: readonly CloudCanvasGenerationRecordWrite[], signal?: AbortSignal): Promise<CloudCanvasGenerationRecord[]> {
    return withCanvasEditorSession(projectId, async (sessionId) => {
        const response = await fetch(`${projectPath(projectId)}/generation-results`, { ...jsonRequest("POST", { records }, sessionId), signal });
        return (await decodeResponse(response, decodeCanvasGenerationRecordsPage)).records;
    });
}

export type CanvasLegacyTaskResultAssociation = { taskId: string; resultOrdinal: number; nodeId: string };
export type CanvasLegacyTaskResultsAssociationResponse = { records: CloudCanvasGenerationRecord[]; outcomes: CloudCanvasLegacyTaskResultOutcome[] };

export async function associateCanvasLegacyTaskResults(projectId: string, legacyTaskResults: readonly CanvasLegacyTaskResultAssociation[], signal?: AbortSignal): Promise<CanvasLegacyTaskResultsAssociationResponse> {
    return withCanvasEditorSession(projectId, async (sessionId) => {
        const response = await fetch(`${projectPath(projectId)}/generation-results`, { ...jsonRequest("POST", { legacyTaskResults }, sessionId), signal });
        const payload = await decodeResponse(response, decodeCanvasGenerationRecordsPage);
        return { records: payload.records, outcomes: payload.outcomes || [] };
    });
}

export async function updateCanvasGenerationResult(projectId: string, recordId: string, action: "attach" | "detach" | "delete" | "restore"): Promise<CloudCanvasGenerationRecord> {
    return withCanvasEditorSession(projectId, async (sessionId) => {
        const response = await fetch(`${projectPath(projectId)}/generation-results/${encodeURIComponent(recordId)}`, jsonRequest("PATCH", { action }, sessionId));
        return decodeResponse(response, decodeCanvasGenerationRecordEnvelope);
    });
}

function projectPath(projectId: string) {
    return `/api/v1/canvas-projects/${encodeURIComponent(projectId)}`;
}

export type CanvasHistoryDeleteIdentity = { id: string; resultIdentity?: string; migrationIdentity?: string };
export type CanvasHistoryDeleteOutcome = { id: string; status: "deleted" | "absent" | "conflict" };

export async function deleteCanvasGenerationResults(projectId: string, nodeId: string, records: readonly CanvasHistoryDeleteIdentity[], signal?: AbortSignal): Promise<CanvasHistoryDeleteOutcome[]> {
    return withCanvasEditorSession(projectId, async sessionId => {
        const response = await fetch(`${projectPath(projectId)}/generation-results`, { ...jsonRequest("PATCH", { action: "delete", nodeId, records }, sessionId), signal });
        return decodeResponse(response, value => {
            const outcomes = (value as { outcomes?: unknown })?.outcomes;
            if (!Array.isArray(outcomes) || outcomes.length !== records.length) throw new Error("Invalid outcomes");
            const seen = new Set<string>();
            const expected = new Set(records.map(record => record.id));
            return outcomes.map(item => {
                if (!item || typeof item.id !== "string" || !expected.has(item.id) || seen.has(item.id) || !["deleted", "absent", "conflict"].includes(item.status)) throw new Error("Invalid outcome");
                seen.add(item.id);
                return { id: item.id, status: item.status };
            });
        });
    });
}

function jsonRequest(method: "POST" | "PATCH", body: unknown, sessionId: string): RequestInit {
    return {
        method,
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-Canvas-Editor-Session": sessionId },
        body: JSON.stringify(body),
    };
}

async function decodeResponse<T>(response: Response, decode: (value: unknown) => T): Promise<T> {
    const payload = await readPlatformJson<unknown>(response);
    if (!response.ok) throw platformResponseInvalid(response.status);
    try {
        return decode(payload);
    } catch {
        throw platformResponseInvalid(response.status);
    }
}
