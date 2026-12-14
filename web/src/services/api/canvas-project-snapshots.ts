import { decodeCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-codec";
import type { CanvasCloudDocument } from "@/types/canvas-cloud";
import { boundedRequestSignal } from "./bounded-request-signal";
import { platformResponseInvalid, readPlatformJson } from "./platform-http-error";

const CANVAS_PROJECTS_PATH = "/api/v1/canvas-projects";
// Recent 50 versions plus seven days of hourly recovery points.
const MAX_SNAPSHOTS = 50 + 7 * 24 + 1;

export type CanvasProjectSnapshotSummary = {
    id: string;
    revision: string;
    name: string;
    nodeCount: number;
    edgeCount: number;
    createdAt: string;
};

export type CanvasProjectSnapshot = CanvasProjectSnapshotSummary & {
    document: CanvasCloudDocument;
};

export async function listCanvasProjectSnapshots(projectId: string, signal?: AbortSignal): Promise<CanvasProjectSnapshotSummary[]> {
    const response = await fetch(`${projectPath(projectId)}/snapshots?includeRecoveryPoints=1`, request(signal));
    const payload = await readPlatformJson<unknown>(response);
    if (response.status !== 200) throw platformResponseInvalid(response.status);
    try {
        const envelope = strictRecord(payload, ["snapshots"]);
        if (!Array.isArray(envelope.snapshots) || envelope.snapshots.length > MAX_SNAPSHOTS) throw new Error("Invalid snapshot list");
        return envelope.snapshots.map(decodeSummary);
    } catch {
        throw platformResponseInvalid(response.status);
    }
}

export async function getCanvasProjectSnapshot(projectId: string, snapshotId: string, signal?: AbortSignal): Promise<CanvasProjectSnapshot> {
    const response = await fetch(`${projectPath(projectId)}/snapshots/${encodeURIComponent(snapshotId)}`, request(signal));
    const payload = await readPlatformJson<unknown>(response);
    if (response.status !== 200) throw platformResponseInvalid(response.status);
    try {
        const envelope = strictRecord(payload, ["snapshot"]);
        const raw = strictRecord(envelope.snapshot, ["id", "revision", "name", "nodeCount", "edgeCount", "createdAt", "document"]);
        const summary = decodeSummary({ id: raw.id, revision: raw.revision, name: raw.name, nodeCount: raw.nodeCount, edgeCount: raw.edgeCount, createdAt: raw.createdAt });
        if (summary.id !== snapshotId) throw new Error("Unexpected snapshot id");
        const document = decodeCanvasCloudDocument(raw.document);
        if (summary.nodeCount !== document.nodes.length || summary.edgeCount !== document.edges.length) throw new Error("Snapshot counts do not match document");
        return { ...summary, document };
    } catch {
        throw platformResponseInvalid(response.status);
    }
}

function request(signal?: AbortSignal): RequestInit {
    return { method: "GET", credentials: "include", signal: boundedRequestSignal(signal, 30_000) };
}

function projectPath(projectId: string) {
    return `${CANVAS_PROJECTS_PATH}/${encodeURIComponent(projectId)}`;
}

function decodeSummary(value: unknown): CanvasProjectSnapshotSummary {
    const raw = strictRecord(value, ["id", "revision", "name", "nodeCount", "edgeCount", "createdAt"]);
    if (!boundedIdentifier(raw.id) || typeof raw.revision !== "string" || !/^[a-f0-9]{64}$/u.test(raw.revision)) throw new Error("Invalid snapshot identity");
    if (typeof raw.name !== "string" || !raw.name.trim() || Array.from(raw.name).length > 200) throw new Error("Invalid snapshot name");
    if (!nonNegativeInteger(raw.nodeCount) || !nonNegativeInteger(raw.edgeCount) || !canonicalTimestamp(raw.createdAt)) throw new Error("Invalid snapshot summary");
    return { id: raw.id, revision: raw.revision, name: raw.name, nodeCount: raw.nodeCount, edgeCount: raw.edgeCount, createdAt: raw.createdAt };
}

function strictRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.prototype.toString.call(value) !== "[object Object]") throw new Error("Expected object");
    const record = value as Record<string, unknown>;
    const actual = Object.keys(record);
    if (actual.length !== keys.length || keys.some((key) => !(key in record))) throw new Error("Unexpected fields");
    return record;
}

function boundedIdentifier(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && Array.from(value).length <= 128 && !/[\\/\s\u0000-\u001f\u007f]/u.test(value);
}

function nonNegativeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function canonicalTimestamp(value: unknown): value is string {
    if (typeof value !== "string") return false;
    const parsed = new Date(value);
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value;
}
