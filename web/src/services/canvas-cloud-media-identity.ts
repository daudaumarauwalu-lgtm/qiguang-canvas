import { canvasProjectMediaContentPath, normalizeCanvasProjectMediaContentPath } from "@/services/api/canvas-project-media";

const GENERATED_PATH = /^\/generated\/([A-Za-z0-9._%~-]+)$/u;
const TASK_CONTENT_PATH = /^\/api\/v1\/(?:videos|images|audios)\/([^/?#]+)\/content$/u;
const CLOUD_MEDIA_STORAGE_KEY = /^(image|video|audio):cloud-media:([^:]+):([^:]+)$/u;
const UNRESOLVED_CLOUD_MEDIA_REFERENCE = /^cloud-media-ref:([^:]+):([^:]+)$/u;

export type CanvasCloudMediaStorageIdentity = { mediaKind: "image" | "video" | "audio"; projectId: string; mediaId: string };
export type CanvasUnresolvedCloudMediaReference = { projectId: string; mediaId: string };

export type CanvasMediaImportSource =
    | { kind: "asset"; assetId: string }
    | { kind: "canvas"; projectId: string; mediaId: string }
    | { kind: "transfer"; token: string };

export function canvasAccountAssetStorageKey(kind: CanvasCloudMediaStorageIdentity["mediaKind"], assetId: string) {
    return `${kind}:account-asset:${encodeURIComponent(assetId)}`;
}

/** Stable sources bypass browser original-byte recovery. Paths are legacy input only. */
export function canvasMediaImportSource(storageKey?: string, content?: string): CanvasMediaImportSource | undefined {
    const transfer = /^(?:image|video|audio):transfer:([A-Za-z0-9_-]{43})$/u.exec(storageKey || "");
    if (transfer) return { kind: "transfer", token: transfer[1] };
    const cloud = parseCanvasCloudMediaStorageKey(storageKey);
    if (cloud) return { kind: "canvas", projectId: cloud.projectId, mediaId: cloud.mediaId };
    const asset = /^(?:image|video|audio):account-asset:([^:]+)$/u.exec(storageKey || "");
    const legacy = !storageKey || /^(?:image|video|audio):upload:/u.test(storageKey)
        ? /^\/api\/v1\/assets\/([^/?#]+)\/content$/u.exec(content || "") : null;
    const assetId = safeDecodedIdentifier(asset?.[1] || legacy?.[1] || "");
    return assetId ? { kind: "asset", assetId } : undefined;
}

export function canvasCloudMediaStorageKey(mediaKind: CanvasCloudMediaStorageIdentity["mediaKind"], projectId: string, mediaId: string) {
    return `${mediaKind}:cloud-media:${encodeURIComponent(projectId)}:${encodeURIComponent(mediaId)}`;
}

export function canvasUnresolvedCloudMediaReference(projectId: string, mediaId: string) {
    return `cloud-media-ref:${encodeURIComponent(projectId)}:${encodeURIComponent(mediaId)}`;
}

export function parseCanvasUnresolvedCloudMediaReference(value: unknown): CanvasUnresolvedCloudMediaReference | null {
    const match = typeof value === "string" ? UNRESOLVED_CLOUD_MEDIA_REFERENCE.exec(value) : null;
    if (!match) return null;
    const projectId = safeDecodedIdentifier(match[1]);
    const mediaId = safeDecodedIdentifier(match[2]);
    return projectId && mediaId ? { projectId, mediaId } : null;
}

export function parseCanvasCloudMediaStorageKey(value: unknown): CanvasCloudMediaStorageIdentity | null {
    const match = typeof value === "string" ? CLOUD_MEDIA_STORAGE_KEY.exec(value) : null;
    if (!match) return null;
    const projectId = safeDecodedIdentifier(match[2]);
    const mediaId = safeDecodedIdentifier(match[3]);
    return projectId && mediaId ? { mediaKind: match[1] as CanvasCloudMediaStorageIdentity["mediaKind"], projectId, mediaId } : null;
}

/**
 * Restored canvases retain this key even when this browser has no IndexedDB
 * copy.  It is intentionally a pure conversion: callers decide whether a
 * user action is allowed to fetch the returned private URL.
 */
export function canvasCloudMediaContentPathForStorageKey(storageKey: unknown) {
    const identity = parseCanvasCloudMediaStorageKey(storageKey);
    return identity ? canvasSharedFileContentPath(identity.mediaId) || canvasProjectMediaContentPath(identity.projectId, identity.mediaId) : null;
}

/** Published aliases must name the exact immutable file and result ordinal. */
export function isCanvasCloudMediaContentPath(storageKey: unknown, content: string) {
    const identity = parseCanvasCloudMediaStorageKey(storageKey);
    return Boolean(identity && (content === canvasCloudMediaContentPathForStorageKey(storageKey)
        || (canvasSharedFileContentPath(identity.mediaId)
            && content === canvasProjectMediaContentPath(identity.projectId, identity.mediaId))
        || isRegisteredTaskContentPath(identity, content)));
}

function isRegisteredTaskContentPath(identity: CanvasCloudMediaStorageIdentity, content: string) {
    const task = /^file:task:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(0|[1-9]\d*)$/u.exec(identity.mediaId);
    if (!task || !Number.isSafeInteger(Number(task[2]))) return false;
    const route = identity.mediaKind === "image" ? "images" : identity.mediaKind === "video" ? "videos" : "audios";
    const path = `/api/v1/${route}/${task[1]}/content`;
    return identity.mediaKind === "image"
        ? content === `${path}?index=${task[2]}` || (task[2] === "0" && content === path)
        : task[2] === "0" && content === path;
}

export function canvasCloudMediaRetentionIdentities(value: unknown, platformApiOrigin = currentPlatformOrigin()): string[] {
    const reference = typeof value === "string" ? value.trim() : "";
    if (!reference) return [];
    const unresolved = parseCanvasUnresolvedCloudMediaReference(reference);
    if (unresolved) return [`cloudContentPath:${canvasProjectMediaContentPath(unresolved.projectId, unresolved.mediaId)}`];
    if (/^(?:image|video|audio|file|video-reference|audio-reference):[^\s]+$/i.test(reference)) return [`storageKey:${reference}`];
    if (/^lightTask:[^\s\u0000-\u001f\u007f]{1,128}$/u.test(reference)) return [reference];
    const privatePath = normalizeCanvasProjectMediaContentPath(reference);
    if (privatePath) return [`cloudContentPath:${privatePath}`];

    const platformUrl = parseTrustedPlatformUrl(reference, platformApiOrigin);
    if (platformUrl) {
        const filePath = /^\/api\/v1\/media-files\/([^/?#]+)\/content$/u.exec(platformUrl.pathname);
        const sharedId = filePath && safeDecodedIdentifier(filePath[1]);
        if (sharedId && !platformUrl.search && !platformUrl.hash && canvasSharedFileContentPath(sharedId)) return [`sharedFile:${sharedId}`];
        const generatedPath = normalizePlatformGeneratedPublicUrl(platformUrl.pathname);
        if (generatedPath && !platformUrl.search && !platformUrl.hash) return [`generatedPath:${generatedPath}`];
        const task = TASK_CONTENT_PATH.exec(platformUrl.pathname);
        const taskQueryAllowed = platformUrl.pathname.startsWith("/api/v1/images/") && /^\?index=(?:0|[1-9]\d*)$/u.test(platformUrl.search)
            && Number.isSafeInteger(Number(platformUrl.search.slice(7)));
        if (task && !platformUrl.hash && (!platformUrl.search || taskQueryAllowed)) {
            const taskId = safeDecodedIdentifier(task[1]);
            return taskId ? [`lightTask:${taskId}`] : [];
        }
        if (["/api/v1/images/content", "/api/media/derivative"].includes(platformUrl.pathname) && !platformUrl.hash) {
            const source = platformUrl.searchParams.get("source");
            return source ? canvasCloudMediaRetentionIdentities(source, platformApiOrigin) : [];
        }
    }
    return /^https?:\/\//i.test(reference) ? [`fallbackUrl:${reference}`] : [];
}

export function canvasCloudMediaRetentionIdentity(value: unknown, platformApiOrigin?: string) {
    return canvasCloudMediaRetentionIdentities(value, platformApiOrigin)[0] || null;
}

export function normalizePlatformGeneratedPublicUrl(value: unknown) {
    const reference = typeof value === "string" ? value.trim() : "";
    const match = GENERATED_PATH.exec(reference);
    if (!match) return null;
    const filename = safeDecodedIdentifier(match[1]);
    if (!filename || filename === "." || filename === ".." || !/^[A-Za-z0-9._~-]+$/u.test(filename)) return null;
    return `/generated/${filename}`;
}

function parseTrustedPlatformUrl(reference: string, platformApiOrigin: string | undefined) {
    try {
        if (reference.startsWith("/")) return new URL(reference, platformApiOrigin || "http://platform.invalid");
        const parsed = new URL(reference);
        return platformApiOrigin && parsed.origin === new URL(platformApiOrigin).origin ? parsed : null;
    } catch {
        return null;
    }
}

function currentPlatformOrigin() {
    return typeof window === "undefined" ? undefined : window.location.origin;
}

function safeDecodedIdentifier(value: string) {
    try {
        const decoded = decodeURIComponent(value);
        return decoded && Array.from(decoded).length <= 128 && !/[\/\\\s\u0000-\u001f\u007f]/u.test(decoded) ? decoded : null;
    } catch {
        return null;
    }
}

/** A file ID locates bytes; the server still requires the signed-in account grant. */
export function canvasSharedFileContentPath(mediaId: string) {
    return /^file:[A-Za-z0-9][A-Za-z0-9._~:-]*$/u.test(mediaId) && mediaId.length <= 128
        ? `/api/v1/media-files/${encodeURIComponent(mediaId)}/content` : null;
}
