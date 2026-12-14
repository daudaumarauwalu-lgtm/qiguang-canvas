import { beginCanvasSaveTiming, timeCanvasSave } from "@/services/canvas-save-timing";
import { getMediaBlob, setMediaBlob } from "@/services/file-storage";
import { getImageBlob, setImageBlob } from "@/services/image-storage";
import { downloadPlatformImageContent } from "@/services/api/platform";
import {
    canvasCloudMediaRetentionIdentity,
    canvasCloudMediaContentPathForStorageKey,
    isCanvasCloudMediaContentPath,
    canvasSharedFileContentPath,
    parseCanvasCloudMediaStorageKey,
    parseCanvasUnresolvedCloudMediaReference,
} from "@/services/canvas-cloud-media-identity";
import type { CanvasCloudLocalSnapshot, CanvasCloudMediaKind } from "@/types/canvas-cloud";
import type { CanvasCloudMediaLedgerBinding } from "@/types/canvas-cloud-sync";
import type { CanvasCloudMediaUploadPlan } from "./canvas-cloud-media-plan";

export type ResolvedCanvasCloudMediaSource = {
    localKey: string;
    fingerprint: string;
    mediaKind: CanvasCloudMediaKind;
    contentType: string;
    blob?: Blob;
    sourceIdentities: string[];
    sourceIdentityComplete: boolean;
};

export type CanvasCloudMediaResolverDependencies = {
    getImageBlob: typeof getImageBlob;
    getMediaBlob: typeof getMediaBlob;
    setImageBlob: typeof setImageBlob;
    setMediaBlob: typeof setMediaBlob;
    fetchBlob: (url: string, mediaKind: CanvasCloudMediaKind, signal?: AbortSignal) => Promise<Blob>;
    digestBlob: (blob: Blob) => Promise<string>;
};

export type CanvasCloudMediaResolutionOptions = {
    signal?: AbortSignal;
    timingProjectId?: string;
    roundSources?: Map<string, ResolvedCanvasCloudMediaSource>;
    confirmedCloudProjectId?: string;
    confirmedBindings?: Record<string, CanvasCloudMediaLedgerBinding>;
};

const defaultDependencies: CanvasCloudMediaResolverDependencies = {
    getImageBlob,
    getMediaBlob,
    setImageBlob,
    setMediaBlob,
    fetchBlob: fetchCanvasCloudMediaBlob,
    digestBlob: async (blob) => {
        const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
        return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    },
};

async function fetchCanvasCloudMediaBlob(url: string, mediaKind: CanvasCloudMediaKind, signal?: AbortSignal) {
    try {
        const response = await fetch(url, { signal });
        if (!response.ok) throw Object.assign(new Error("媒体不可读取"), { status: response.status });
        return await response.blob();
    } catch (error) {
        if (signal?.aborted) throw error;
        if (mediaKind === "image" && /^https?:\/\//iu.test(url)) {
            try { return await downloadPlatformImageContent(url, signal); }
            catch (fallbackError) {
                // If the proxy only returned a generic failure, retain the concrete origin HTTP result.
                if (error && typeof error === "object" && "status" in error && !(fallbackError && typeof fallbackError === "object" && "status" in fallbackError)) throw error;
                throw fallbackError;
            }
        }
        throw error;
    }
}

export type CanvasCloudMediaSourceRequest = {
    nodeId: string;
    role?: "primary" | "image_slot" | "reference" | "source_video" | "retained_media";
    sourceIndex?: number;
    mediaKind: CanvasCloudMediaKind;
    storageKey?: string;
    content?: string;
    contentType?: string;
    generationHistoryRecordId?: string;
    unresolvedReference?: boolean;
    assign(localKey: string): void;
};

export type PlannedCanvasCloudMediaResolutionOptions = Pick<
    CanvasCloudMediaResolutionOptions,
    "signal" | "timingProjectId"
>;

export async function resolveCanvasCloudMedia(
    snapshot: CanvasCloudLocalSnapshot,
    dependencies: CanvasCloudMediaResolverDependencies = defaultDependencies,
    options: CanvasCloudMediaResolutionOptions = {},
) {
    if (options.signal) {
        const fetchBlob = dependencies.fetchBlob;
        dependencies = { ...dependencies, fetchBlob: (url, kind) => fetchBlob(url, kind, options.signal) };
    }
    const normalized = structuredClone(snapshot);
    const requests = collectSourceRequests(normalized);
    const sources = new Map<string, ResolvedCanvasCloudMediaSource>();
    const resolvedRequests = new Map<string, ResolvedCanvasCloudMediaSource>();
    for (const request of requests) {
        if (preservesOwnedCloudMedia(request, options)) continue;
        prepareCanvasCloudMediaSourceRequest(request);
        const requestKey = `${request.mediaKind}\u0000${request.storageKey || ""}\u0000${request.content || ""}`;
        const confirmedSource = confirmedRemoteSource(request, options);
        const roundSource = request.storageKey ? options.roundSources?.get(request.storageKey) : undefined;
        const reusableRoundSource = roundSource && roundSource.localKey === request.storageKey && roundSource.mediaKind === request.mediaKind
            && (roundSource.blob || (confirmedSource && roundSource.fingerprint === confirmedSource.fingerprint)) ? roundSource : undefined;
        const resolved = resolvedRequests.get(requestKey) || reusableRoundSource || confirmedSource || (await resolveSource(request, dependencies, options.signal, options.timingProjectId));
        resolvedRequests.set(requestKey, resolved);
        options.roundSources?.set(resolved.localKey, resolved);
        request.assign(resolved.localKey);
        const existing = sources.get(resolved.localKey);
        if (existing && (existing.fingerprint !== resolved.fingerprint || existing.mediaKind !== resolved.mediaKind)) {
            throw mediaUnreadable(request.nodeId, resolved.localKey, "same_key_conflict");
        }
        sources.set(resolved.localKey, existing ? {
            ...resolved,
            sourceIdentities: Array.from(new Set([...existing.sourceIdentities, ...resolved.sourceIdentities])),
            sourceIdentityComplete: existing.sourceIdentityComplete && resolved.sourceIdentityComplete,
        } : resolved);
    }
    return { snapshot: normalized, sources: Array.from(sources.values()) };
}

export async function resolvePlannedCanvasCloudMediaSource(
    descriptor: CanvasCloudMediaUploadPlan,
    dependencies: CanvasCloudMediaResolverDependencies = defaultDependencies,
    options: PlannedCanvasCloudMediaResolutionOptions = {},
) {
    const request: CanvasCloudMediaSourceRequest = {
        nodeId: descriptor.nodeId,
        mediaKind: descriptor.mediaKind,
        ...(descriptor.storageKey ? { storageKey: descriptor.storageKey } : {}),
        ...(descriptor.content ? { content: descriptor.content } : {}),
        ...(descriptor.contentType ? { contentType: descriptor.contentType } : {}),
        ...(descriptor.generationTask ? { generationHistoryRecordId: descriptor.generationTask.recordId } : {}),
        assign: () => undefined,
    };
    prepareCanvasCloudMediaSourceRequest(request);
    return resolveSource(request, dependencies, options.signal, options.timingProjectId);
}

function confirmedRemoteSource(request: CanvasCloudMediaSourceRequest, options: CanvasCloudMediaResolutionOptions): ResolvedCanvasCloudMediaSource | undefined {
    const key = request.storageKey;
    const projectId = options.confirmedCloudProjectId;
    if (!key || !projectId) return;
    const binding = options.confirmedBindings?.[key];
    if (!binding?.mediaId || binding.localKey !== key || binding.mediaKind !== request.mediaKind || !binding.sourceIdentityComplete) return;
    // Only our immutable cloud-reference namespace may skip reading local bytes.
    // Arbitrary local keys must still be hashed to detect replacement content.
    const expectedKey = `${binding.mediaKind}:cloud-media:${encodeURIComponent(projectId)}:${encodeURIComponent(binding.mediaId)}`;
    const path = `/api/v1/canvas-projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(binding.mediaId)}`;
    if (key === expectedKey && request.content && request.content !== path) {
        throw mediaUnreadable(request.nodeId, key, "cloud_binding_conflict");
    }
    if (key !== expectedKey || (request.content && request.content !== path) || !binding.sourceIdentities?.includes(`cloudContentPath:${path}`) || !/^[a-f0-9]{64}$/.test(binding.fingerprint)) return;
    return { localKey: key, fingerprint: binding.fingerprint, mediaKind: binding.mediaKind, contentType: binding.contentType, sourceIdentities: binding.sourceIdentities, sourceIdentityComplete: true };
}

export function collectSourceRequests(snapshot: CanvasCloudLocalSnapshot) {
    const requests: CanvasCloudMediaSourceRequest[] = [];
    const sourceBindings = collectSourceBindings(snapshot);
    for (const node of snapshot.nodes) {
        const metadata = node.metadata;
        if (!metadata) continue;
        const primaryMediaKind = primaryMediaKindForNodeType(node.type);
        if (primaryMediaKind) {
            if (metadata.storageKey || metadata.content) {
                requests.push({
                    nodeId: node.id,
                    role: "primary",
                    mediaKind: primaryMediaKind,
                    storageKey: metadata.storageKey,
                    content: metadata.content,
                    contentType: metadata.mimeType,
                    generationHistoryRecordId: metadata.generationHistoryRecordId,
                    assign: (key) => {
                        metadata.storageKey = key;
                    },
                });
            }
        }
        if (node.type === "video" && metadata.sourceVideoStorageKey) {
            requests.push({
                nodeId: node.id,
                role: "source_video",
                mediaKind: "video",
                storageKey: metadata.sourceVideoStorageKey,
                assign: (key) => {
                    metadata.sourceVideoStorageKey = key;
                },
            });
        }
        if (node.type === "image") {
            for (const [sourceIndex, slot] of (metadata.images || []).entries()) {
                if (!slot.storageKey && !slot.content) continue;
                requests.push({
                    nodeId: node.id,
                    role: "image_slot",
                    sourceIndex,
                    mediaKind: "image",
                    storageKey: slot.storageKey,
                    content: slot.content,
                    contentType: slot.mimeType,
                    generationHistoryRecordId: slot.generationHistoryRecordId,
                    assign: (key) => {
                        slot.storageKey = key;
                    },
                });
            }
        }
        if (primaryMediaKind) for (const [sourceIndex, output] of (metadata.retainedMedia || []).entries()) {
            requests.push({ nodeId: node.id, role: "retained_media", sourceIndex, mediaKind: primaryMediaKind,
                storageKey: output.storageKey, content: output.content, contentType: output.mimeType,
                generationHistoryRecordId: output.generationHistoryRecordId, assign: key => { output.storageKey = key; } });
        }
        metadata.references?.forEach((reference, index) => {
            const matched = sourceBindings.get(reference);
            const storageKey = matched?.storageKey || (!isUrl(reference) ? reference : undefined);
            requests.push({
                nodeId: node.id,
                role: "reference",
                sourceIndex: index,
                mediaKind: matched?.mediaKind || mediaKindForStorageKey(storageKey) || "image",
                storageKey,
                content: matched?.content || (isUrl(reference) ? reference : undefined),
                contentType: matched?.contentType,
                generationHistoryRecordId: matched?.generationHistoryRecordId,
                unresolvedReference: true,
                assign: (key) => {
                    metadata.references![index] = key;
                },
            });
        });
    }
    return requests;
}

function preservesOwnedCloudMedia(request: CanvasCloudMediaSourceRequest, options: CanvasCloudMediaResolutionOptions) {
    const projectId = options.confirmedCloudProjectId;
    if (!projectId) return false;
    const typed = parseCanvasCloudMediaStorageKey(request.storageKey);
    if (typed && (typed.projectId === projectId || canvasSharedFileContentPath(typed.mediaId))) {
        const path = canvasCloudMediaContentPathForStorageKey(request.storageKey);
        if (typed.mediaKind !== request.mediaKind || (request.content && request.content !== path)) {
            throw mediaUnreadable(request.nodeId, request.storageKey, "descriptor_mismatch");
        }
        // A confirmed binding carries the immutable fingerprint needed by the
        // normal cloud-save path. Descriptor failures have no binding and stay
        // as unresolved references without reading the original bytes.
        return !options.confirmedBindings?.[request.storageKey!];
    }
    const unresolved = request.unresolvedReference ? parseCanvasUnresolvedCloudMediaReference(request.storageKey) : null;
    return unresolved?.projectId === projectId;
}

type SourceBinding = {
    mediaKind: CanvasCloudMediaKind;
    storageKey?: string;
    content?: string;
    contentType?: string;
    generationHistoryRecordId?: string;
};

function collectSourceBindings(snapshot: CanvasCloudLocalSnapshot) {
    const bindings = new Map<string, SourceBinding>();
    for (const node of snapshot.nodes) {
        const metadata = node.metadata;
        if (!metadata) continue;
        const primaryMediaKind = primaryMediaKindForNodeType(node.type);
        if (primaryMediaKind && (metadata.content || metadata.storageKey)) {
            const binding = {
                mediaKind: primaryMediaKind,
                storageKey: metadata.storageKey,
                content: metadata.content,
                contentType: metadata.mimeType,
                generationHistoryRecordId: metadata.generationHistoryRecordId,
            };
            if (metadata.content) bindings.set(metadata.content, binding);
            if (metadata.storageKey) bindings.set(metadata.storageKey, binding);
        }
        if (node.type === "video" && metadata.sourceVideoStorageKey) {
            const binding = { mediaKind: "video" as const, storageKey: metadata.sourceVideoStorageKey };
            bindings.set(metadata.sourceVideoStorageKey, binding);
        }
        for (const image of metadata.images || []) {
            if (!image.content && !image.storageKey) continue;
            const binding = {
                mediaKind: "image" as const,
                storageKey: image.storageKey,
                content: image.content,
                contentType: image.mimeType,
                generationHistoryRecordId: image.generationHistoryRecordId,
            };
            if (image.content) bindings.set(image.content, binding);
            if (image.storageKey) bindings.set(image.storageKey, binding);
        }
    }
    return bindings;
}

function mediaKindForStorageKey(storageKey?: string): CanvasCloudMediaKind | undefined {
    if (storageKey?.startsWith("image:")) return "image";
    if (storageKey?.startsWith("video:")) return "video";
    if (storageKey?.startsWith("audio:")) return "audio";
    return undefined;
}

function primaryMediaKindForNodeType(type: CanvasCloudLocalSnapshot["nodes"][number]["type"]): CanvasCloudMediaKind | undefined {
    if (type === "panorama:viewer" || type === "scene-plan" || type === "image") return "image";
    if (type === "video") return "video";
    if (type === "audio") return "audio";
    return undefined;
}

export function prepareCanvasCloudMediaSourceRequest(request: CanvasCloudMediaSourceRequest) {
    const cloudPath = canvasCloudMediaContentPathForStorageKey(request.storageKey);
    if (!cloudPath) return request;
    if (mediaKindForStorageKey(request.storageKey) !== request.mediaKind
        || (request.content && !isCanvasCloudMediaContentPath(request.storageKey, request.content))) {
        throw mediaUnreadable(request.nodeId, request.storageKey, "descriptor_mismatch");
    }
    // Hydrated history may retain only the immutable key. Recover the
    // original URL, never replace an explicitly conflicting source.
    request.content ||= cloudPath;
    return request;
}

function sourceKindForContent(content?: string) {
    if (!content) return "content_absent";
    if (/^\/api\/v1\/canvas-projects\//.test(content)) return "cloud_media";
    if (/^\/api\/v1\//.test(content)) return "task_content";
    if (/^\/generated\//.test(content)) return "generated";
    if (/^https?:/i.test(content)) return "remote_url";
    return "local_url";
}

async function resolveSource(request: CanvasCloudMediaSourceRequest, dependencies: CanvasCloudMediaResolverDependencies, signal?: AbortSignal, timingProjectId?: string): Promise<ResolvedCanvasCloudMediaSource> {
    let blob: Blob | null = null;
    if (request.storageKey) blob = timingProjectId
        ? await timeCanvasSave(timingProjectId, "media-read", () => readStoredBlob(request.storageKey!, request.mediaKind, dependencies))
        : await readStoredBlob(request.storageKey, request.mediaKind, dependencies);
    // A missing local original is different from a present but invalid replacement.
    // This private fact may authorize legacy binding verification; it is never a wire diagnostic.
    const localSourceMissing = Boolean(request.storageKey) && blob === null;
    let derived = false;
    if (!blob && request.content && isUrl(request.content)) {
        try {
            blob = timingProjectId
                ? await timeCanvasSave(timingProjectId, "media-fetch", () => dependencies.fetchBlob(request.content!, request.mediaKind))
                : await dependencies.fetchBlob(request.content, request.mediaKind);
            derived = true;
        } catch (error) {
            const sourceKind = sourceKindForContent(request.content);
            const details = { readStage: "media_fetch", sourceKind, nodeId: request.nodeId };
            const failure = error as { status?: number; name?: string } | null;
            if (signal?.aborted || failure?.name === "AbortError") throw Object.assign(new Error("媒体读取已中断"), details, { code: "HISTORY_REQUEST_TIMEOUT" });
            if (failure?.status && Number.isInteger(failure.status) && failure.status >= 400 && failure.status <= 599) throw Object.assign(new Error("原件请求未完成"), details, { code: `HTTP_${failure.status}`, status: failure.status });
            if (failure?.name === "TypeError" && sourceKind !== "local_url") throw Object.assign(new Error("原件连接暂时中断"), details, { code: "REMOTE_REQUEST_FAILED" });
            throw Object.assign(mediaUnreadable(request.nodeId, request.storageKey), details, localSourceMissing ? { localSourceMissing: true } : {});
        }
    }
    if (!blob || blob.size === 0) throw Object.assign(
        mediaUnreadable(request.nodeId, request.storageKey, !blob ? "missing_local_original" : "empty_local_original"),
        !blob && localSourceMissing ? { localSourceMissing: true } : {},
    );
    const contentType = blob.type || request.contentType || "application/octet-stream";
    const endHash = timingProjectId ? beginCanvasSaveTiming(timingProjectId, "media-hash") : undefined;
    let fingerprint: string;
    try { fingerprint = await dependencies.digestBlob(blob); endHash?.("completed", { sources: 1, bytes: blob.size }); }
    catch (error) { endHash?.("failed"); throw error; }
    const localKey = derived || !request.storageKey ? derivedStorageKey(request.mediaKind, fingerprint) : request.storageKey;
    if (derived || !request.storageKey) await storeBlob(localKey, request.mediaKind, blob, dependencies);
    const sourceIdentity = derived && request.content ? canvasCloudMediaRetentionIdentity(request.content) : null;
    return {
        localKey,
        fingerprint,
        mediaKind: request.mediaKind,
        contentType,
        blob,
        sourceIdentities: sourceIdentity ? [sourceIdentity] : [],
        sourceIdentityComplete: !derived || Boolean(sourceIdentity),
    };
}

function readStoredBlob(localKey: string, kind: CanvasCloudMediaKind, dependencies: CanvasCloudMediaResolverDependencies) {
    return kind === "image" ? dependencies.getImageBlob(localKey) : dependencies.getMediaBlob(localKey);
}

async function storeBlob(localKey: string, kind: CanvasCloudMediaKind, blob: Blob, dependencies: CanvasCloudMediaResolverDependencies) {
    if (kind === "image") await dependencies.setImageBlob(localKey, blob);
    else await dependencies.setMediaBlob(localKey, blob);
}

function isUrl(value: string) {
    if (/^(?:data:|blob:|https?:)/iu.test(value) || /^\/api\/v1\/canvas-projects\/[^/]+\/media\/[^/?#]+$/.test(value)) return true;
    // Server history returns same-origin paths. Reuse the canonical media
    // identity check, while excluding network-path URLs and unrelated APIs.
    // The identity boundary below accepts only the image result's single,
    // nonnegative safe-integer index; video/generated URLs still forbid queries.
    if (!/^\/(?:api\/v1\/(?:videos|images|audios)\/[^/?#]+\/content(?:\?[^#]*)?|generated\/[^/?#]+)$/.test(value)) return false;
    const identity = canvasCloudMediaRetentionIdentity(value);
    return Boolean(identity?.startsWith("lightTask:") || identity?.startsWith("generatedPath:"));
}

function derivedStorageKey(kind: CanvasCloudMediaKind, fingerprint: string) {
    return kind === "image" ? `image:cloud:${fingerprint}` : `${kind}:cloud:${fingerprint}`;
}

/**
 * Rejection facts stay local. `localKey` is used only inside the sync ledger and
 * is never copied into `readStage`/`sourceKind`, which are fixed non-sensitive
 * labels. Each no-read rejection gets its own stage so the historical bare
 * `MEDIA_UNREADABLE` signature stays attributable to a single condition.
 */
function mediaUnreadable(nodeId: string, localKey?: string, rejection?: MediaUnreadableRejection) {
    return Object.assign(new Error("画布媒体无法读取"), {
        code: "MEDIA_UNREADABLE",
        nodeId,
        ...(localKey ? { localKey } : {}),
        ...(rejection ? { readStage: "media_resolve", sourceKind: rejection } : {}),
    });
}

type MediaUnreadableRejection =
    | "descriptor_mismatch"
    | "same_key_conflict"
    | "cloud_binding_conflict"
    | "missing_local_original"
    | "empty_local_original";
