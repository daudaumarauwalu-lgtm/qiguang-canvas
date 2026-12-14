import {
    isCanvasCloudMediaContentPath,
    canvasSharedFileContentPath,
    canvasMediaImportSource,
    type CanvasMediaImportSource,
    canvasCloudMediaRetentionIdentity,
    parseCanvasCloudMediaStorageKey,
    parseCanvasUnresolvedCloudMediaReference,
} from "@/services/canvas-cloud-media-identity";
import type { CanvasCloudLocalSnapshot, CanvasCloudMediaKind } from "@/types/canvas-cloud";
import type { CanvasCloudMediaLedgerBinding } from "@/types/canvas-cloud-sync";
import { randomId } from "@/lib/utils";
import { isCanvasCloudUploadId } from "./canvas-cloud-upload-id";

import {
    collectSourceRequests,
    prepareCanvasCloudMediaSourceRequest,
    type CanvasCloudMediaSourceRequest,
} from "./canvas-cloud-media-resolver";

export { resolvePlannedCanvasCloudMediaSource } from "./canvas-cloud-media-resolver";

export type CanvasCloudMediaGenerationTaskCandidate = {
    recordId: string;
    taskId: string;
    ordinal: number;
};

export type CanvasCloudMediaUploadPlan = {
    identity: string;
    localKey: string;
    uploadId: string;
    mediaKind: CanvasCloudMediaKind;
    storageKey?: string;
    content?: string;
    contentType?: string;
    generationTask?: CanvasCloudMediaGenerationTaskCandidate;
    importSource?: CanvasMediaImportSource;
    /** Legacy/unproven descriptors must read bytes once; verified immutable writes reuse their receipt. */
    requiresVerification: boolean;
    nodeId: string;
};

export type CanvasCloudMediaPlanOptions = {
    cloudProjectId?: string;
    plans?: Readonly<Record<string, CanvasCloudMediaUploadPlan>>;
    bindings?: Readonly<Record<string, CanvasCloudMediaLedgerBinding>>;
    makeId?: () => string;
};

export type CanvasCloudMediaPlan = {
    snapshot: CanvasCloudLocalSnapshot;
    mediaIdsByLocalKey: Record<string, string>;
    uploads: CanvasCloudMediaUploadPlan[];
};

const CONTENT_ADDRESSED_KEY = /^(image|video|audio):cloud:([a-f0-9]{64})$/u;
const LIGHT_RECORD_ID = /^light:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):(0|[1-9]\d*)$/iu;

export function planCanvasCloudMedia(
    snapshot: CanvasCloudLocalSnapshot,
    options: CanvasCloudMediaPlanOptions = {},
): CanvasCloudMediaPlan {
    const normalized = structuredClone(snapshot);
    const requests = collectSourceRequests(normalized);
    normalizeResultSources(requests);
    const plansByStorageKey = new Map<string, CanvasCloudMediaUploadPlan[]>();
    for (const plan of Object.values(options.plans || {})) {
        if (plan.storageKey) plansByStorageKey.set(plan.storageKey, [...(plansByStorageKey.get(plan.storageKey) || []), plan]);
    }
    // Blob URLs are disposable display handles, not a new file version.
    for (const request of requests) {
        if (sourceContentTypeConflict(request) || (request.content && !request.content.startsWith("blob:"))) continue;
        const verified = plansByStorageKey.get(request.storageKey || "")?.find(plan => !plan.requiresVerification
            && plan.storageKey === request.storageKey && plan.localKey === request.storageKey && plan.mediaKind === request.mediaKind);
        if (verified) { request.content = verified.content; request.contentType ||= verified.contentType; }
    }
    const ambiguousKeys = ambiguousStorageKeys(requests);
    const mediaIdsByLocalKey: Record<string, string> = {};
    const uploadsByIdentity = new Map<string, CanvasCloudMediaUploadPlan>();
    const uploadIdentitiesById = new Map<string, string>();

    for (const request of requests) {
        const preserved = preserveOwnedCloudMedia(request, options.cloudProjectId);
        if (preserved) {
            bindMediaId(mediaIdsByLocalKey, preserved.localKey, preserved.mediaId, request);
            request.assign(preserved.localKey);
            continue;
        }

        const sourceConflict = preparePlannedSourceRequest(request);
        const typeConflict = sourceContentTypeConflict(request);
        const retainedImport = Object.values(options.plans || {}).find(plan => plan.importSource
            && plan.localKey === request.storageKey && plan.mediaKind === request.mediaKind && plan.content === request.content);
        const candidateImport = canvasMediaImportSource(request.storageKey, request.content) || retainedImport?.importSource;
        const importSource = candidateImport?.kind === "canvas" && candidateImport.projectId === options.cloudProjectId
            ? undefined : candidateImport;
        if (importSource && !sourceConflict && !typeConflict) {
            const identity = `import:${JSON.stringify([request.mediaKind, importSource])}`;
            const previous = options.plans?.[identity];
            const uploadId = requireUploadId(previous?.uploadId || (options.makeId ?? defaultPlanId)());
            const upload = uploadsByIdentity.get(identity) || {
                identity, uploadId, localKey: previous?.localKey || request.storageKey || `${request.mediaKind}:upload:${uploadId}`,
                mediaKind: request.mediaKind, storageKey: request.storageKey, content: request.content,
                contentType: request.contentType, importSource, requiresVerification: false, nodeId: request.nodeId,
            };
            uploadsByIdentity.set(identity, upload);
            bindMediaId(mediaIdsByLocalKey, upload.localKey, `upload:${upload.uploadId}`, request);
            request.assign(upload.localKey);
            continue;
        }

        const previousPlans = plansByStorageKey.get(request.storageKey || "") || [];
        const verifiedAlias = !sourceConflict && !typeConflict && !ambiguousKeys.has(request.storageKey || "")
            ? previousPlans.find(plan => !plan.requiresVerification && plan.mediaKind === request.mediaKind
                && (!request.content || request.content === plan.content || (request.content.startsWith("blob:") && (!plan.content || plan.content.startsWith("blob:"))))
                && (!request.contentType || !plan.contentType || request.contentType === plan.contentType)) : undefined;
        let identity = verifiedAlias?.identity || plannedSourceIdentity(request);
        const contentAddressed = contentAddressedSource(request);
        const existingBinding = contentAddressed && request.storageKey
            ? options.bindings?.[request.storageKey]
            : undefined;
        const retainedSource = canvasCloudMediaRetentionIdentity(request.content);
        const changedContentSource = Boolean(contentAddressed && (existingBinding || previousPlans.length > 0) && request.content && !request.content.startsWith("blob:")
            && !previousPlans.some(plan => plan.content === request.content && plan.mediaKind === request.mediaKind)
            && !(retainedSource && !retainedSource.startsWith("lightTask:") && existingBinding?.sourceIdentities?.includes(retainedSource)));
        if (changedContentSource) identity = `changed-source:${JSON.stringify([request.mediaKind, request.storageKey, request.content, request.contentType])}`;
        if (!sourceConflict && !typeConflict && !changedContentSource && contentAddressed && existingBinding?.mediaId
            && existingBinding.localKey === request.storageKey
            && existingBinding.mediaKind === request.mediaKind
            && existingBinding.fingerprint === contentAddressed.fingerprint
            && existingBinding.sourceIdentityComplete) {
            bindMediaId(mediaIdsByLocalKey, request.storageKey!, existingBinding.mediaId, request);
            continue;
        }

        const changedDescriptor = changedContentSource || (previousPlans.length > 0 && !previousPlans.some(plan => plan.identity === identity));
        const bypassStoredSource = Boolean((changedDescriptor && request.content && !request.content.startsWith("blob:"))
            || (request.storageKey && ambiguousKeys.has(request.storageKey)));
        let upload = uploadsByIdentity.get(identity) || verifiedAlias
            || reusablePlan(options.plans?.[identity], identity, request, bypassStoredSource)
            || (!sourceConflict && !changedDescriptor
                ? reusableBindingPlan(request, identity, options.bindings?.[request.storageKey || ""])
                : undefined);
        if (sourceConflict && upload?.localKey === request.storageKey) upload = undefined;
        // An old binding is not evidence that two different sources are one file.
        // Keep the original request for its first owner and isolate the other source.
        const occupied = upload && uploadIdentitiesById.get(upload.uploadId);
        const isolate = sourceConflict || changedDescriptor || Boolean(occupied && occupied !== identity)
            || Boolean(request.storageKey && mediaIdsByLocalKey[request.storageKey]
                && mediaIdsByLocalKey[request.storageKey] !== `upload:${upload?.uploadId}`);
        // Isolation is from the original conflicting key, not from another
        // location of the same source. Replacing that plan would strand the
        // first location's alias when transfers are persisted by identity.
        if (isolate && occupied && occupied !== identity) upload = undefined;
        if (!upload) {
            const uploadId = requireUploadId((options.makeId ?? defaultPlanId)());
            const generationTask = generationTaskCandidate(request);
            upload = {
                identity,
                localKey: isolate || !request.storageKey
                    ? `${request.mediaKind}:upload:${uploadId}`
                    : request.storageKey,
                uploadId,
                mediaKind: request.mediaKind,
                ...(request.storageKey ? { storageKey: request.storageKey } : {}),
                ...(request.content ? { content: request.content } : {}),
                ...(request.contentType ? { contentType: request.contentType } : {}),
                ...(generationTask ? { generationTask } : {}),
                requiresVerification: typeConflict || !contentAddressed,
                nodeId: request.nodeId,
            };
        }
        if (typeConflict) upload = { ...upload, requiresVerification: true };
        if (changedDescriptor && request.content && !request.content.startsWith("blob:")) upload = { ...upload, storageKey: undefined, requiresVerification: true };
        // An ambiguous cache key cannot prove which descriptor owns its bytes.
        // Resolve each explicit source independently, preserving the node preview.
        if (!sourceConflict && request.storageKey && ambiguousKeys.has(request.storageKey)) {
            upload = { ...upload, storageKey: undefined, requiresVerification: true };
        }
        const previousIdentity = uploadIdentitiesById.get(upload.uploadId);
        if (previousIdentity && previousIdentity !== identity) throw mediaPlanConflict(request.nodeId, upload.localKey);
        uploadIdentitiesById.set(upload.uploadId, identity);
        uploadsByIdentity.set(identity, upload);

        const mediaId = `upload:${upload.uploadId}`;
        // One identity has one durable transfer entry. Normalize every matching
        // canvas location to that entry's local key so a persisted plan can
        // rebuild the complete document binding map without another tree walk.
        const localKey = upload.localKey;
        bindMediaId(mediaIdsByLocalKey, localKey, mediaId, request);
        request.assign(localKey);
    }

    return { snapshot: normalized, mediaIdsByLocalKey, uploads: Array.from(uploadsByIdentity.values()) };
}

function sourceContentTypeConflict(request: CanvasCloudMediaSourceRequest) {
    const kind = /^(image|video|audio)\//u.exec(request.contentType || "")?.[1];
    return Boolean(kind && kind !== request.mediaKind);
}

/** Repair only orphan aliases from legacy durable plans, using exact retained
 * descriptors. Never infer identity from a history ID or a neighbouring slot. */
export function recoverCanvasCloudMediaAliases(
    snapshot: CanvasCloudLocalSnapshot,
    plans: CanvasCloudMediaUploadPlan[],
    missingKeys: ReadonlySet<string>,
): CanvasCloudLocalSnapshot | null {
    if (!missingKeys.size || [...missingKeys].some(key => !/^(image|video|audio):upload:[A-Za-z0-9_-]+$/u.test(key))) return null;
    const recovered = structuredClone(snapshot);
    const matched = new Set<string>();
    for (const request of collectSourceRequests(recovered)) {
        if (!request.storageKey || !missingKeys.has(request.storageKey)) continue;
        if (!request.content) return null;
        const candidates = plans.filter(plan => plan.nodeId === request.nodeId && plan.mediaKind === request.mediaKind
            && plan.content === request.content && plan.contentType === request.contentType
            && plan.localKey !== request.storageKey && !missingKeys.has(plan.localKey));
        if (new Set(candidates.map(plan => plan.localKey)).size !== 1) return null;
        matched.add(request.storageKey);
        request.assign(candidates[0].localKey);
    }
    return matched.size === missingKeys.size ? recovered : null;
}

function preparePlannedSourceRequest(request: CanvasCloudMediaSourceRequest) {
    try {
        prepareCanvasCloudMediaSourceRequest(request);
        return false;
    } catch (error) {
        // A single conflicting descriptor still needs a durable pending alias.
        // Its background resolver repeats the strict check and records the
        // failure on that transfer without holding the document revision.
        if ((error as { code?: unknown } | null)?.code !== "MEDIA_UNREADABLE") throw error;
        return true;
    }
}

function preserveOwnedCloudMedia(request: CanvasCloudMediaSourceRequest, cloudProjectId?: string) {
    if (!cloudProjectId || !request.storageKey) return;
    const typed = parseCanvasCloudMediaStorageKey(request.storageKey);
    if (typed && (typed.projectId === cloudProjectId || canvasSharedFileContentPath(typed.mediaId))) {
        if (typed.mediaKind !== request.mediaKind || (request.content && !isCanvasCloudMediaContentPath(request.storageKey, request.content))) {
            // Keep the node structure saveable under a pending upload alias.
            // The planned resolver still rejects this exact mismatch before it
            // can read, upload, or silently substitute either source.
            return;
        }
        return { localKey: request.storageKey, mediaId: typed.mediaId };
    }
    const unresolved = request.unresolvedReference
        ? parseCanvasUnresolvedCloudMediaReference(request.storageKey)
        : null;
    return unresolved?.projectId === cloudProjectId
        ? { localKey: request.storageKey, mediaId: unresolved.mediaId }
        : undefined;
}

function contentAddressedSource(request: CanvasCloudMediaSourceRequest) {
    const match = request.storageKey ? CONTENT_ADDRESSED_KEY.exec(request.storageKey) : null;
    return match && match[1] === request.mediaKind ? { fingerprint: match[2] } : undefined;
}

function plannedSourceIdentity(request: CanvasCloudMediaSourceRequest) {
    const addressed = contentAddressedSource(request);
    if (addressed) return `content:${request.mediaKind}:${addressed.fingerprint}`;
    const result = localResultIdentity(request);
    if (result) return result;
    const retained = canvasCloudMediaRetentionIdentity(request.content);
    // Retention protects an entire task; upload identity must distinguish its results.
    if (retained?.startsWith("lightTask:")) {
        const direct = directTaskResult(request.content);
        if (direct) return `${request.mediaKind}:${retained}:result:${direct.ordinal}`;
        // A wrapper may refer to a derivative or a different result ordinal.
        return `wrapped:${JSON.stringify([request.mediaKind, request.content])}`;
    }
    if (retained && !retained.startsWith("fallbackUrl:")) return `${request.mediaKind}:${retained}`;
    return `mutable:${JSON.stringify([
        request.mediaKind,
        request.storageKey || null,
        request.content || null,
        request.contentType || null,
    ])}`;
}

function localResultIdentity(request: CanvasCloudMediaSourceRequest) {
    const task = generationTaskCandidate(request);
    // A history receipt alone cannot merge separately stored, unverified files.
    if (!task || !request.storageKey || parseCanvasCloudMediaStorageKey(request.storageKey)) return;
    const retained = canvasCloudMediaRetentionIdentity(request.content);
    if (retained && !retained.startsWith("lightTask:") && !retained.startsWith("fallbackUrl:")) return;
    if (retained?.startsWith("lightTask:")) {
        const direct = directTaskResult(request.content);
        if (!direct || retained !== `lightTask:${task.taskId}` || direct.ordinal !== task.ordinal) return;
    } else if (request.content && !request.content.startsWith("blob:")) return;
    return `local-result:${JSON.stringify([request.mediaKind, request.storageKey, task.taskId, task.ordinal])}`;
}

function directTaskResult(content?: string) {
    if (!content || !canvasCloudMediaRetentionIdentity(content)?.startsWith("lightTask:")) return;
    const url = new URL(content, "https://canvas.invalid");
    if (!/^\/api\/v1\/(?:images|videos|audios)\/[^/?#]+\/content$/u.test(url.pathname)) return;
    return { ordinal: Number(url.searchParams.get("index") || "0") };
}

function ambiguousStorageKeys(requests: CanvasCloudMediaSourceRequest[]) {
    const identities = new Map<string, Set<string>>();
    for (const request of requests) {
        if (!request.storageKey || parseCanvasCloudMediaStorageKey(request.storageKey)) continue;
        const values = identities.get(request.storageKey) || new Set<string>();
        values.add(plannedSourceIdentity(request));
        identities.set(request.storageKey, values);
    }
    return new Set([...identities].filter(([, values]) => values.size > 1).map(([key]) => key));
}

/** Normalize proven aliases for planning only; switching a displayed resource is a UI concern. */
function normalizeResultSources(requests: CanvasCloudMediaSourceRequest[]) {
    const groups = new Map<string, CanvasCloudMediaSourceRequest[]>();
    for (const request of requests) {
        const identity = localResultIdentity(request);
        if (identity) groups.set(identity, [...(groups.get(identity) || []), request]);
    }
    for (const group of groups.values()) {
        const source = group.find(item => canvasCloudMediaRetentionIdentity(item.content)?.startsWith("lightTask:"))
            || group.find(item => item.content) || group[0];
        const contentType = group.find(item => item.contentType)?.contentType;
        for (const request of group) {
            request.content = source.content;
            request.contentType = contentType;
        }
    }
}

function generationTaskCandidate(request: CanvasCloudMediaSourceRequest): CanvasCloudMediaGenerationTaskCandidate | undefined {
    const match = request.generationHistoryRecordId
        ? LIGHT_RECORD_ID.exec(request.generationHistoryRecordId)
        : null;
    if (!match) return;
    const ordinal = Number(match[2]);
    if (!Number.isSafeInteger(ordinal)) return;
    return { recordId: request.generationHistoryRecordId!, taskId: match[1], ordinal };
}

function reusablePlan(
    plan: CanvasCloudMediaUploadPlan | undefined,
    identity: string,
    request: CanvasCloudMediaSourceRequest,
    ambiguousCache = false,
) {
    if (!plan) return;
    if (plan.identity !== identity || plan.mediaKind !== request.mediaKind
        || plan.storageKey !== (ambiguousCache ? undefined : request.storageKey) || plan.content !== request.content
        || plan.contentType !== request.contentType) return;
    requireUploadId(plan.uploadId);
    return typeof plan.requiresVerification === "boolean"
        ? plan
        : { ...plan, requiresVerification: !contentAddressedSource(request) };
}

function reusableBindingPlan(
    request: CanvasCloudMediaSourceRequest,
    identity: string,
    binding: CanvasCloudMediaLedgerBinding | undefined,
): CanvasCloudMediaUploadPlan | undefined {
    if (!request.storageKey || !binding?.uploadId || binding.localKey !== request.storageKey
        || binding.mediaKind !== request.mediaKind) return;
    const uploadId = requireUploadId(binding.uploadId);
    const generationTask = generationTaskCandidate(request);
    return {
        identity,
        localKey: request.storageKey,
        uploadId,
        mediaKind: request.mediaKind,
        storageKey: request.storageKey,
        ...(request.content ? { content: request.content } : {}),
        ...(request.contentType ? { contentType: request.contentType } : {}),
        ...(generationTask ? { generationTask } : {}),
        requiresVerification: true,
        nodeId: request.nodeId,
    };
}

function bindMediaId(
    bindings: Record<string, string>,
    localKey: string,
    mediaId: string,
    request: CanvasCloudMediaSourceRequest,
) {
    if (!localKey || (bindings[localKey] && bindings[localKey] !== mediaId)) {
        throw mediaPlanConflict(request.nodeId, localKey);
    }
    bindings[localKey] = mediaId;
}

function requireUploadId(value: string) {
    if (!isCanvasCloudUploadId(value)) {
        throw Object.assign(new Error("画布媒体计划标识无效"), { code: "MEDIA_PLAN_ID_INVALID" });
    }
    return value;
}

function defaultPlanId() {
    return randomId();
}

function mediaPlanConflict(nodeId: string, localKey?: string) {
    return Object.assign(new Error("画布媒体计划冲突"), {
        code: "MEDIA_PLAN_CONFLICT",
        nodeId,
        ...(localKey ? { localKey } : {}),
    });
}
