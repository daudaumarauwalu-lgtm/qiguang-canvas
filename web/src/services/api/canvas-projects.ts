import { timeCanvasSave } from "../canvas-save-timing";
import type { CanvasPropertyUpdate } from "@/lib/canvas/canvas-cloud-property-update";
import { decodeCanvasCloudProjectEnvelope, decodeCanvasCloudProjectList, decodeCanvasCloudProjectSummaryEnvelope } from "@/lib/canvas/canvas-cloud-codec";
import { mergeCanvasChangeOperations, type CanvasChangeContext, type CanvasChangeSource } from "@/types/canvas-change-records";
import type { CanvasCloudDocument, CanvasCloudTrashProject } from "@/types/canvas-cloud";
import { decodeCanvasCloudTrashList } from "@/lib/canvas/canvas-cloud-codec";
import { withCanvasEditorSession } from "@/services/canvas-editor-session";
import { boundedRequestSignal } from "./bounded-request-signal";
import { calibrateCanvasEditClock, canvasEditRequestStarted, observeCanvasEditOrder } from "../canvas-edit-clock";
import { PlatformHttpError, platformResponseInvalid, readPlatformJson } from "./platform-http-error";
import { decodeCanvasEditOrder } from "@/lib/canvas/canvas-edit-order";
import { fetchCanvasOpenRead, type CanvasOpenReadOptions } from "./canvas-open-read";

const CANVAS_PROJECTS_PATH = "/api/v1/canvas-projects";

export type CreateCanvasProjectInput = { clientCreateId: string; name: string; document: CanvasCloudDocument };
export type SaveCanvasProjectInput = { baseRevision: string; name: string; document: CanvasCloudDocument; changeContext?: CanvasChangeContext; merge?: true; update?: CanvasPropertyUpdate };

export async function listCanvasProjects(signal?: AbortSignal) {
    const response = await fetch(`${CANVAS_PROJECTS_PATH}?includeRecent=1`, { method: "GET", credentials: "include", signal: boundedReadSignal(signal), cache: "no-store" });
    const payload = await readPlatformJson<unknown>(response);
    if (response.status !== 200) throw platformResponseInvalid(response.status);
    try {
        return decodeCanvasCloudProjectList(payload);
    } catch {
        throw platformResponseInvalid(response.status);
    }
}

export async function createCanvasProject(input: CreateCanvasProjectInput) {
    return requestProject(CANVAS_PROJECTS_PATH, "POST", { clientCreateId: input.clientCreateId, name: input.name, document: input.document });
}

export async function getCanvasProject(projectId: string, signal?: AbortSignal, options: { includeMedia?: boolean } & CanvasOpenReadOptions = {}) {
    let started = canvasEditRequestStarted();
    const path = projectPath(projectId) + (options.includeMedia ? "?includeMedia=1" : "");
    // Clock calibration measures the successful exchange, never prior failures/backoff.
    const response = options.retryRead ? await fetchCanvasOpenRead(path, signal, options.onReadRetry, () => { started = canvasEditRequestStarted(); })
        : await fetch(path, { method: "GET", credentials: "include", signal: boundedReadSignal(signal) });
    return readProjectResponse(response, projectId, started);
}

/** Owner-checked revision metadata, without downloading the canvas or its media manifest. */
export async function getCanvasProjectSummary(projectId: string, signal?: AbortSignal, options: CanvasOpenReadOptions = {}) {
    const path = `${projectPath(projectId)}?summary=1`;
    const response = options.retryRead ? await fetchCanvasOpenRead(path, signal, options.onReadRetry)
        : await fetch(path, { method: "GET", credentials: "include", signal: boundedReadSignal(signal), cache: "no-store" });
    const payload = await readPlatformJson<unknown>(response);
    if (response.status !== 200) throw platformResponseInvalid(response.status);
    try {
        const summary = decodeCanvasCloudProjectSummaryEnvelope(payload);
        if (summary.id !== projectId) throw new Error("Unexpected canvas project id");
        return summary;
    } catch { throw platformResponseInvalid(response.status); }
}

export async function listCanvasTrashProjects(signal?: AbortSignal): Promise<CanvasCloudTrashProject[]> {
    const response = await fetch(`${CANVAS_PROJECTS_PATH}/trash`, { credentials: "include", signal: boundedReadSignal(signal) });
    const payload = await readPlatformJson<unknown>(response); if (response.status !== 200) throw platformResponseInvalid(response.status); return decodeCanvasCloudTrashList(payload);
}

/** Background recovery only; reads durable evidence outside expiring previews. */
export async function getCanvasRecoveryEvidence(projectId: string, revision: string | null, paths: string[], mediaIds?: string[]) {
    const response = await fetch(`${projectPath(projectId)}/recovery`, jsonRequest("POST", { revision, paths, ...(mediaIds ? { mediaIds } : {}) }));
    const payload = await readPlatformJson<{ id: string; revision: string; deleted: boolean; editOrder: unknown; mediaIdentities?: Array<{ id: string; kind: 'image' | 'video' | 'audio'; identity: string }> }>(response);
    if (response.status !== 200 || payload.id !== projectId || typeof payload.deleted !== "boolean"
        || !/^[a-f0-9]{64}$/.test(payload.revision) || (!payload.deleted && payload.revision !== revision)) throw platformResponseInvalid(response.status);
    if (payload.mediaIdentities !== undefined && (!Array.isArray(payload.mediaIdentities)
        || payload.mediaIdentities.some(item => !item || !mediaIds?.includes(item.id) || !['image', 'video', 'audio'].includes(item.kind) || !/^[a-f0-9]{64}$/.test(item.identity)))) throw platformResponseInvalid(response.status);
    try { return { ...payload, editOrder: decodeCanvasEditOrder(payload.editOrder) }; }
    catch { throw platformResponseInvalid(response.status); }
}

export async function deleteCanvasProject(projectId: string, baseRevision: string) { return requestAction(projectPath(projectId), "DELETE", { baseRevision }); }
export async function renameCanvasProject(projectId: string, baseRevision: string, name: string) {
    const response = await fetch(`${projectPath(projectId)}?action=rename`, jsonRequest("PATCH", { baseRevision, name }));
    const payload = await readPlatformJson<unknown>(response);
    if (!response.ok) throw platformResponseInvalid(response.status);
    return decodeCanvasCloudProjectSummaryEnvelope(payload);
}
export async function restoreCanvasProject(projectId: string) { return requestAction(`${projectPath(projectId)}?action=restore`, "PATCH"); }
export async function purgeCanvasProject(projectId: string) { return requestAction(`${projectPath(projectId)}?action=purge`, "PATCH"); }

export async function saveCanvasProject(projectId: string, input: SaveCanvasProjectInput, timingProjectId?: string) {
    return withCanvasEditorSession(projectId, async (sessionId) => {
        const body: Record<string, unknown> = input.update ? { baseRevision: input.baseRevision, update: input.update }
            : { baseRevision: input.baseRevision, name: input.name, document: input.document };
        const changeContext = changeContextBody(input.changeContext);
        // Optional and additive: an older caller's request body stays byte for byte the same.
        if (changeContext) body.changeContext = changeContext;
        if (!input.update && input.merge === true) body.merge = true;
        const request = jsonRequest("PUT", body);
        request.headers = { ...request.headers, "X-Canvas-Editor-Session": sessionId };
        const send = async () => {
            const started = canvasEditRequestStarted();
            return readProjectResponse(await fetch(projectPath(projectId), request), projectId, started, request.signal);
        };
        return timingProjectId ? timeCanvasSave(timingProjectId, "save-request", send) : send();
    });
}

/** Bounded structural sanitation at the wire boundary; the vocabulary itself is the contract's. */
function changeContextBody(value?: CanvasChangeContext) {
    if (!value || typeof value.batchId !== "string" || !value.batchId || Array.from(value.batchId).length > 128) return undefined;
    const sources = Array.from(new Set((Array.isArray(value.sources) ? value.sources : []).filter((source): source is CanvasChangeSource => typeof source === "string" && source.length > 0))).slice(0, 16);
    if (!sources.length) return undefined;
    const evidence = mergeCanvasChangeOperations([], value.operations);
    return { batchId: value.batchId, sources, ...evidence, complete: value.complete === true && evidence.complete };
}

function requestProject(path: string, method: "POST" | "PUT", body: CreateCanvasProjectInput | SaveCanvasProjectInput, expectedProjectId?: string) {
    const started = canvasEditRequestStarted();
    return fetch(path, jsonRequest(method, body)).then((response) => readProjectResponse(response, expectedProjectId, started));
}

export function markCanvasProjectOpened(projectId: string) {
    return requestAction(`${projectPath(projectId)}?action=opened`, "PATCH", {});
}

async function requestAction(path: string, method: "DELETE" | "PATCH", body?: unknown) { const response = await fetch(path, { method, credentials: "include", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined, signal: boundedRequestSignal(undefined, 30_000) }); await readPlatformJson<unknown>(response); if (!response.ok) throw platformResponseInvalid(response.status); }

function jsonRequest(method: "POST" | "PUT" | "PATCH", body: unknown): RequestInit {
    return { method, credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: boundedRequestSignal(undefined, 30_000) };
}

function projectPath(projectId: string) {
    return `${CANVAS_PROJECTS_PATH}/${encodeURIComponent(projectId)}`;
}

function boundedReadSignal(signal?: AbortSignal) {
    return boundedRequestSignal(signal, 30_000);
}

async function readProjectResponse(response: Response, expectedProjectId: string | undefined, started: number, signal?: AbortSignal | null) {
    const payload = await readPlatformJson<unknown>(response, signal);
    if (response.status !== 200) throw platformResponseInvalid(response.status);
    let readStage = "project_envelope";
    try {
        const project = decodeCanvasCloudProjectEnvelope(payload);
        readStage = "project_identity";
        if (expectedProjectId !== undefined && project.id !== expectedProjectId) throw new Error("Unexpected canvas project id");
        readStage = "edit_clock";
        calibrateCanvasEditClock(response, started);
        readStage = "edit_order";
        observeCanvasEditOrder(project.document.schemaVersion === 2 ? project.document.editOrder : undefined);
        return project;
    } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "CANVAS_FIELD_UNSUPPORTED") {
            throw new PlatformHttpError("当前页面无法读取新版画布字段", { status: response.status, code: "PLATFORM_RESPONSE_INVALID", readStage, saveDiagnostic: { stage: "document", code: error.code } });
        }
        throw platformResponseInvalid(response.status, readStage);
    }
}
