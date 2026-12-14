import { decodeCanvasChangeOperations } from "@/types/canvas-change-records";
import { decodeCanvasEditOrder } from "@/lib/canvas/canvas-edit-order";
import { decodeCanvasPropertyUpdate } from "@/lib/canvas/canvas-cloud-property-update";
import { decodeCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-codec";
import { isCanvasCloudUploadId } from "@/lib/canvas/canvas-cloud-upload-id";
import { canvasChangeSources } from "@/types/canvas-change-records";
import { canvasCloudSyncBlockedReasons, type CanvasCloudActiveIntent, type CanvasCloudQueuedSnapshot, type CanvasCloudSyncLedger } from "@/types/canvas-cloud-sync";

const STATES = new Set(["local", "pending", "syncing", "synced", "conflict", "blocked"]);
const BLOCKED_REASONS = new Set<string>(canvasCloudSyncBlockedReasons);
const MEDIA_KINDS = new Set(["image", "video", "audio"]);
/** 来源词表与 HTTP 契约共用一处定义。 */
const CHANGE_SOURCES = new Set<string>(canvasChangeSources);
const TOP_LEVEL_KEYS = new Set([
    "version",
    "userId",
    "localProjectId",
    "clientCreateId",
    "state",
    "cloudProjectId",
    "confirmedRevision",
    "confirmedName",
    "archivedDraftRevision",
    "blockedReason",
    "remoteRevision",
    "mediaBindings",
    "retiredMediaBindings",
    "active",
    "workingSnapshot",
    "latestQueuedSnapshot",
    "mediaTransfers",
    "confirmedDocument",
    "projectedDocument",
    "savedSnapshot",
]);

export function decodeCanvasCloudSyncLedger(value: unknown, expectedUserId: string, expectedLocalProjectId: string): CanvasCloudSyncLedger {
    validateCanvasCloudSyncLedger(value, expectedUserId, expectedLocalProjectId);
    return structuredClone(value);
}

/** The worker checks its transport-owned copy; callers that need ownership use decode. */
export function validateCanvasCloudSyncLedger(value: unknown, expectedUserId: string, expectedLocalProjectId: string): asserts value is CanvasCloudSyncLedger {
    const ledger = record(value);
    exactKeys(ledger, TOP_LEVEL_KEYS);
    if (ledger.version !== 1) invalid("sync.version");
    if (ledger.userId !== expectedUserId) invalid("sync.userId", "IDENTITY_MISMATCH");
    if (ledger.localProjectId !== expectedLocalProjectId) invalid("sync.localProjectId", "IDENTITY_MISMATCH");
    identifier(ledger.userId, "sync.userId");
    identifier(ledger.localProjectId, "sync.localProjectId");
    identifier(ledger.clientCreateId, "sync.clientCreateId");
    if (!STATES.has(String(ledger.state))) invalid("sync.state");
    optionalIdentifier(ledger.cloudProjectId, "sync.cloudProjectId");
    optionalRevision(ledger.confirmedRevision, "sync.confirmedRevision");
    optionalRevision(ledger.archivedDraftRevision, "sync.archivedDraftRevision");
    if (ledger.confirmedName !== undefined && (typeof ledger.confirmedName !== "string" || !ledger.confirmedName.trim() || Array.from(ledger.confirmedName).length > 200)) invalid("sync.confirmedName");
    optionalRevision(ledger.remoteRevision, "sync.remoteRevision");
    if (ledger.blockedReason !== undefined && !BLOCKED_REASONS.has(String(ledger.blockedReason))) invalid("sync.blockedReason");
    validateField("sync.mediaBindings", () => decodeMediaBindings(ledger.mediaBindings));
    if (ledger.retiredMediaBindings !== undefined) validateField("sync.retiredMediaBindings", () => decodeRetiredMediaBindings(ledger.retiredMediaBindings));
    if (ledger.active !== undefined) validateField("sync.active", () => decodeActive(ledger.active, ledger));
    if (ledger.workingSnapshot !== undefined) validateField("sync.workingSnapshot", () => decodeQueued(ledger.workingSnapshot));
    if (ledger.latestQueuedSnapshot !== undefined) validateField("sync.latestQueuedSnapshot", () => decodeQueued(ledger.latestQueuedSnapshot));
    if (ledger.savedSnapshot !== undefined) validateField("sync.savedSnapshot", () => decodeQueued(ledger.savedSnapshot));
    if (ledger.confirmedDocument !== undefined) validateField("sync.confirmedDocument", () => decodeCanvasCloudDocument(ledger.confirmedDocument));
    if (ledger.projectedDocument !== undefined) validateField("sync.projectedDocument", () => decodeCanvasCloudDocument(ledger.projectedDocument));
    if (ledger.mediaTransfers !== undefined) validateField("sync.mediaTransfers", () => decodeMediaTransfers(ledger.mediaTransfers));
    if ((ledger.cloudProjectId === undefined) !== (ledger.confirmedRevision === undefined)) invalid("sync.confirmedRevision", "STATE_INVARIANT");
    validateField("sync.state", () => validateStateInvariants(ledger));
}

function validateStateInvariants(ledger: Record<string, unknown>) {
    const state = ledger.state;
    const active = ledger.active as CanvasCloudActiveIntent | undefined;
    const hasCloud = ledger.cloudProjectId !== undefined;
    const hasWorking = ledger.workingSnapshot !== undefined;
    const hasQueued = ledger.latestQueuedSnapshot !== undefined;
    const hasRetiredMedia = ledger.retiredMediaBindings !== undefined && Object.keys(record(ledger.retiredMediaBindings)).length > 0;
    if (state !== "blocked" && ledger.blockedReason !== undefined) invalid("sync.state", "STATE_INVARIANT");
    if (state === "blocked" && ledger.blockedReason === undefined) invalid("sync.state", "STATE_INVARIANT");
    if (state !== "conflict" && ledger.remoteRevision !== undefined) invalid("sync.state", "STATE_INVARIANT");
    if (state === "local" && (hasCloud || active || hasWorking || hasQueued)) invalid("sync.state", "STATE_INVARIANT");
    if (hasRetiredMedia && !hasCloud) invalid("sync.state", "STATE_INVARIANT");
    if (state === "pending" && !hasQueued) invalid("sync.state", "STATE_INVARIANT");
    if (state === "syncing" && !hasWorking) invalid("sync.state", "STATE_INVARIANT");
    if (state === "synced" && (!hasCloud || active || hasWorking || hasQueued)) invalid("sync.state", "STATE_INVARIANT");
    if (state === "conflict" && (!hasCloud || active || !hasWorking)) invalid("sync.state", "STATE_INVARIANT");
    if (active && !hasWorking) invalid("sync.state", "STATE_INVARIANT");
    if (hasWorking && !hasCloud && active?.kind !== "create") invalid("sync.state", "STATE_INVARIANT");
}

function decodeMediaBindings(value: unknown) {
    const bindings = record(value);
    for (const [key, rawBinding] of Object.entries(bindings)) {
        const binding = record(rawBinding);
        exactKeys(binding, new Set(["localKey", "fingerprint", "mediaKind", "contentType", "uploadId", "mediaId", "sourceIdentities", "sourceIdentityComplete"]));
        if (binding.localKey !== key || typeof binding.fingerprint !== "string" || !binding.fingerprint || !MEDIA_KINDS.has(String(binding.mediaKind))) invalid();
        identifier(binding.uploadId, "sync.mediaBindings.uploadId");
        optionalIdentifier(binding.mediaId);
        if (typeof binding.contentType !== "string" || !binding.contentType) invalid();
        decodeSourceIdentities(binding);
    }
}

function decodeRetiredMediaBindings(value: unknown) {
    const bindings = record(value);
    for (const [mediaId, rawBinding] of Object.entries(bindings)) {
        const binding = record(rawBinding);
        exactKeys(binding, new Set(["localKey", "fingerprint", "mediaKind", "contentType", "uploadId", "mediaId", "reclaimable", "sourceIdentities", "sourceIdentityComplete"]));
        if (binding.mediaId !== mediaId || typeof binding.localKey !== "string" || !binding.localKey || typeof binding.fingerprint !== "string" || !binding.fingerprint
            || !MEDIA_KINDS.has(String(binding.mediaKind)) || typeof binding.reclaimable !== "boolean") invalid();
        identifier(binding.uploadId, "sync.mediaBindings.uploadId");
        identifier(binding.mediaId);
        if (typeof binding.contentType !== "string" || !binding.contentType) invalid();
        decodeSourceIdentities(binding);
    }
}

function decodeSourceIdentities(binding: Record<string, unknown>) {
    if (binding.sourceIdentities !== undefined && (!Array.isArray(binding.sourceIdentities) || !binding.sourceIdentities.every((value) => typeof value === "string" && value.length > 0 && value.length <= 4096))) invalid();
    if (binding.sourceIdentityComplete !== undefined && typeof binding.sourceIdentityComplete !== "boolean") invalid();
    if ((binding.sourceIdentities !== undefined || binding.sourceIdentityComplete !== undefined) && (!Array.isArray(binding.sourceIdentities) || typeof binding.sourceIdentityComplete !== "boolean")) invalid();
}

function decodeActive(value: unknown, ledger: Record<string, unknown>) {
    const active = record(value);
    if (active.kind === "create") {
        exactKeys(active, new Set(["kind", "clientCreateId", "name", "document"]));
        if (active.clientCreateId !== ledger.clientCreateId || ledger.cloudProjectId !== undefined) invalid();
        projectName(active.name);
        decodeCanvasCloudDocument(active.document);
        return;
    }
    if (active.kind === "upload") {
        exactKeys(active, new Set(["kind", "localKey", "fingerprint", "uploadId", "mediaKind", "contentType"]));
        if (!ledger.cloudProjectId || !ledger.confirmedRevision) invalid();
        const binding = record(record(ledger.mediaBindings)[String(active.localKey)]);
        if (binding.localKey !== active.localKey || binding.fingerprint !== active.fingerprint || binding.uploadId !== active.uploadId || binding.mediaKind !== active.mediaKind || binding.contentType !== active.contentType) invalid();
        return;
    }
    if (active.kind === "save") {
        exactKeys(active, new Set(["kind", "baseRevision", "name", "document", "changeContext", "merge", "localDocument", "update"]));
        if (!ledger.cloudProjectId || active.baseRevision !== ledger.confirmedRevision) invalid();
        projectName(active.name);
        revision(active.baseRevision, "sync.active.baseRevision");
        decodeCanvasCloudDocument(active.document);
        if (active.merge !== undefined && active.merge !== true) invalid();
        if (active.localDocument !== undefined) decodeCanvasCloudDocument(active.localDocument);
        if (active.update !== undefined) validateField("sync.active.update", () => decodeCanvasPropertyUpdate(active.update));
        if (active.changeContext !== undefined) validateField("sync.changeContext", () => decodeChangeContext(active.changeContext));
        return;
    }
    invalid();
}

function decodeMediaTransfers(value: unknown) {
    for (const [identity, raw] of Object.entries(record(value))) {
        const transfer = record(raw);
        exactKeys(transfer, new Set(["plan", "requestedQueueId", "checkedQueueId", "fingerprint", "physicalMediaId", "cloudMediaId", "error"]));
        identifier(transfer.requestedQueueId, "sync.mediaTransfers.requestedQueueId");
        optionalIdentifier(transfer.checkedQueueId);
        optionalIdentifier(transfer.physicalMediaId);
        optionalIdentifier(transfer.cloudMediaId);
        optionalRevision(transfer.fingerprint);
        if (transfer.error !== undefined && !BLOCKED_REASONS.has(String(transfer.error))) invalid();
        const plan = record(transfer.plan);
        exactKeys(plan, new Set(["identity", "localKey", "uploadId", "mediaKind", "storageKey", "content", "contentType", "generationTask", "importSource", "requiresVerification", "nodeId"]));
        if (plan.importSource !== undefined) {
            const source = record(plan.importSource);
            if (source.kind === "asset") { exactKeys(source, new Set(["kind", "assetId"])); identifier(source.assetId); }
            else if (source.kind === "canvas") { exactKeys(source, new Set(["kind", "projectId", "mediaId"])); identifier(source.projectId); identifier(source.mediaId); }
            else if (source.kind === "transfer") { exactKeys(source, new Set(["kind", "token"])); if (typeof source.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(source.token)) invalid(); }
            else invalid();
        }
        identifier(plan.nodeId, "sync.mediaTransfers.plan.nodeId");
        if (plan.identity !== identity || !identity || typeof plan.localKey !== "string" || !plan.localKey || !MEDIA_KINDS.has(String(plan.mediaKind))) invalid();
        if (!isCanvasCloudUploadId(plan.uploadId)) invalid("sync.mediaTransfers.plan.uploadId");
        for (const key of ["storageKey", "content", "contentType"]) if (plan[key] !== undefined && typeof plan[key] !== "string") invalid();
        if (plan.requiresVerification !== undefined && typeof plan.requiresVerification !== "boolean") invalid();
        if (plan.generationTask !== undefined) {
            const task = record(plan.generationTask);
            exactKeys(task, new Set(["recordId", "taskId", "ordinal"]));
            identifier(task.recordId); identifier(task.taskId);
            if (!Number.isSafeInteger(task.ordinal) || (task.ordinal as number) < 0) invalid();
        }
    }
}

function decodeQueued(value: unknown): CanvasCloudQueuedSnapshot {
    const queued = record(value);
    exactKeys(queued, new Set(["queueId", "snapshot", "changeContext", "sourceContentFingerprint"]));
    if (queued.sourceContentFingerprint !== undefined && (typeof queued.sourceContentFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(queued.sourceContentFingerprint))) invalid();
    identifier(queued.queueId, "sync.snapshot.queueId");
    const snapshot = record(queued.snapshot);
    if (snapshot.editOrder !== undefined) validateField("sync.snapshot.editOrder", () => decodeCanvasEditOrder(snapshot.editOrder));
    if (typeof snapshot.title !== "string") invalid("sync.snapshot.title", "INVALID_TYPE");
    if (!["dots", "lines", "blank"].includes(String(snapshot.backgroundMode))) invalid("sync.snapshot.backgroundMode");
    if (typeof snapshot.showImageInfo !== "boolean") invalid("sync.snapshot.showImageInfo", "INVALID_TYPE");
    const viewport = validateField("sync.snapshot.viewport", () => record(snapshot.viewport));
    if (![viewport.x, viewport.y, viewport.k].every((number) => typeof number === "number" && Number.isFinite(number))) invalid("sync.snapshot.viewport");
    if (!Array.isArray(snapshot.nodes) || !snapshot.nodes.every(isLocalNode)) invalid("sync.snapshot.nodes");
    if (!Array.isArray(snapshot.connections) || !snapshot.connections.every(isLocalConnection)) invalid("sync.snapshot.connections");
    if (queued.changeContext !== undefined) validateField("sync.changeContext", () => decodeChangeContext(queued.changeContext));
    return queued as CanvasCloudQueuedSnapshot;
}

/** The stored change origin vocabulary mirrors the HTTP contract; it never enters the document. */
function decodeChangeContext(value: unknown) {
    const context = record(value);
    exactKeys(context, new Set(["batchId", "sources", "complete", "operations"]));
    if (context.operations !== undefined) decodeCanvasChangeOperations(context.operations);
    identifier(context.batchId);
    if (!Array.isArray(context.sources) || !context.sources.length || context.sources.length > 16 || typeof context.complete !== "boolean") invalid();
    // 先要求确实是字符串再查词表：String(["delete"]) 也会通过，但持久数据仍是数组。
    if (context.sources.some((source) => typeof source !== "string" || !CHANGE_SOURCES.has(source))) invalid();
    if (new Set(context.sources).size !== context.sources.length) invalid();
}

function isLocalNode(value: unknown) {
    if (!isRecord(value)) return false;
    if (typeof value.id !== "string" || typeof value.type !== "string" || typeof value.title !== "string" || !isRecord(value.position)) return false;
    if (![value.position.x, value.position.y, value.width, value.height].every((number) => typeof number === "number" && Number.isFinite(number))) return false;
    if (value.metadata !== undefined && !isRecord(value.metadata)) return false;
    const metadata = value.metadata as Record<string, unknown> | undefined;
    if (metadata?.references !== undefined && (!Array.isArray(metadata.references) || !metadata.references.every((item) => typeof item === "string"))) return false;
    if (metadata?.images !== undefined && (!Array.isArray(metadata.images) || !metadata.images.every(isRecord))) return false;
    return true;
}

function isLocalConnection(value: unknown) {
    return isRecord(value) && typeof value.id === "string" && typeof value.fromNodeId === "string" && typeof value.toNodeId === "string";
}

function projectName(value: unknown) {
    if (typeof value !== "string" || value !== value.trim() || !value || Array.from(value).length > 200) invalid();
}

function identifier(value: unknown, field = "sync.record") {
    if (typeof value !== "string" || !value || Array.from(value).length > 128 || /\s/u.test(value) || /^(?:data:|blob:|https?:)/iu.test(value)) invalid(field, "INVALID_IDENTIFIER");
}

function optionalIdentifier(value: unknown, field = "sync.record") {
    if (value !== undefined) identifier(value, field);
}

function revision(value: unknown, field = "sync.record") {
    if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) invalid(field, "INVALID_REVISION");
}

function optionalRevision(value: unknown, field = "sync.record") {
    if (value !== undefined) revision(value, field);
}

function exactKeys(value: Record<string, unknown>, allowed: Set<string>) {
    if (Object.keys(value).some((key) => !allowed.has(key))) invalid("sync.record", "UNKNOWN_FIELD");
}

function record(value: unknown): Record<string, unknown> {
    if (!isRecord(value)) invalid("sync.record", "INVALID_TYPE");
    return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.prototype.toString.call(value) === "[object Object]");
}

/** Only fixed schema paths escape; rejected values and unknown property names stay local. */
function validateField<T>(field: string, read: () => T): T {
    try { return read(); }
    catch (error) {
        if (error && typeof error === "object" && "code" in error && (error.code === "LEDGER_INVALID" || error.code === "CANVAS_FIELD_UNSUPPORTED")) {
            const failure = error as { field?: string };
            if (!failure.field || failure.field === "sync.record") failure.field = field;
        }
        throw error;
    }
}

function invalid(field = "sync.record", reason = "INVALID_VALUE"): never {
    throw Object.assign(new Error("云同步账本格式无效"), { code: "LEDGER_INVALID", field, reason });
}
