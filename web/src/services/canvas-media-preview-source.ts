import { createCanvasCloudSyncLedgerRepository } from "@/services/canvas-cloud-sync-ledger";
import { useUserStore } from "@/stores/use-user-store";
import { canvasCloudMediaContentPathForStorageKey } from "@/services/canvas-cloud-media-identity";
import type { CanvasCloudMediaLedgerBinding } from "@/types/canvas-cloud-sync";

export type CanvasPreviewTier = 320 | 1600;
export type CanvasPreviewVariant = "image-thumbnail" | "image-preview" | "video-poster" | "video-preview"
    | "image-320" | "image-1600" | "video-poster-320" | "video-poster-1600";
export type CanvasPreviewIdentity = { scope: string; projectIds?: readonly string[]; storageKey?: string; fallback?: string; kind: "image" | "video" | "audio" };
const canvasContentPath = /^\/api\/v1\/canvas-projects\/[^/?#]+\/media\/[^/?#]+$/u;
const sharedFileContentPath = /^\/api\/v1\/media-files\/[^/?#]+\/content$/u;
const accountAssetContentPath = /^\/api\/v1\/assets\/[^/?#]+\/content$/u;
const ownedVideoTaskContentPath = /^\/api\/v1\/videos\/[^/?#]+\/content$/u;
const ownedImageTaskContentPath = /^\/api\/v1\/images\/[^/?#]+\/content$/u;

// Display-only transport. Commands, history and saved documents keep the
// original owned task reference; the server decides whether it may redirect.
export function canvasTaskNativeDisplayPath(value: string | undefined) {
    const source = localPreviewSource(value);
    if (!source || source.startsWith("//")) return;
    const parsed = new URL(source, "http://canvas.invalid");
    if (!/^\/api\/v1\/(images|videos|audios)\/[^/?#]+\/content$/.test(parsed.pathname) || parsed.hash) return;
    if ([...parsed.searchParams.keys()].some(key => key !== "index" && key !== "revision")) return;
    parsed.searchParams.set("display", "native");
    return parsed.pathname + parsed.search;
}

// Completed task responses may contain an absolute URL. Only strip this
// browser's own origin; the existing path checks still reject query/hash or
// unrecognised endpoints, without rewriting signed supplier URLs.
function localPreviewSource(source: string | undefined) {
    if (!source || source.startsWith("/")) return source;
    if (typeof window === "undefined") return;
    try {
        const url = new URL(source);
        if (!/^https?:$/u.test(url.protocol) || url.origin !== window.location.origin || url.username || url.password) return;
        return url.pathname + url.search + url.hash;
    } catch { return; }
}

export function canvasHistoryPreviewProjectIds(canvasNodeIds: readonly string[] | undefined) {
    const ids = new Set<string>();
    for (const value of canvasNodeIds || []) {
        try {
            const parsed: unknown = JSON.parse(value);
            if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && parsed[0] && typeof parsed[1] === "string" && parsed[1]) ids.add(parsed[0]);
        } catch { /* Older records may have unrelated node identifiers. */ }
    }
    return [...ids];
}

function ownedImageResultSource(value: string | undefined) {
    if (!value?.startsWith("/api/v1/images/content?")) return;
    const parsed = new URL(value, "http://canvas.invalid");
    if (parsed.pathname !== "/api/v1/images/content" || parsed.hash || Array.from(parsed.searchParams.keys()).join() !== "source") return;
    return parsed.searchParams.get("source") || undefined;
}

export function canvasImageTaskContentPath(value: string | undefined) {
    const source = localPreviewSource(value);
    if (!source || source.startsWith("//")) return;
    const parsed = new URL(source, "http://canvas.invalid");
    if (!ownedImageTaskContentPath.test(parsed.pathname) || parsed.hash || !/^\?index=(?:0|[1-9]\d*)(?:&revision=[a-f0-9]{64})?$/u.test(parsed.search)) return;
    if (!Number.isSafeInteger(Number(parsed.searchParams.get("index")))) return;
    return parsed.pathname + parsed.search;
}

export function canvasTaskVideoContentPath(value: string | undefined) {
    const source = localPreviewSource(value);
    if (!source || source.startsWith("//")) return;
    const parsed = new URL(source, "http://canvas.invalid");
    return ownedVideoTaskContentPath.test(parsed.pathname) && !parsed.hash && /^(?:\?revision=[a-f0-9]{64})?$/.test(parsed.search) ? parsed.pathname + parsed.search : undefined;
}

export function canvasTaskPreviewDescriptorPath(content: string) {
    const image = canvasImageTaskContentPath(content);
    if (image) {
        const parsed = new URL(image, "http://canvas.invalid");
        return `/api/v1/media-results/${parsed.pathname.split("/")[4]}${parsed.search}`;
    }
    const video = canvasTaskVideoContentPath(content);
    if (video) return `/api/v1/media-results/${video.split("/")[4]}?index=0`;
}

export function isCanvasPendingUploadContent(value: string | undefined) {
    const source = localPreviewSource(value);
    if (!source || !canvasContentPath.test(source)) return false;
    try { return decodeURIComponent(source.split("/").at(-1) || "").startsWith("upload:"); }
    catch { return false; }
}

// Only immutable private cloud content paths carry this contract. Never guess
// a derivative path from a supplier URL or remove its signed query parameters.
export function canvasMediaPreviewPath(source: string | undefined, variant: CanvasPreviewVariant) {
    source = localPreviewSource(source);
    if (!source) return;
    const imageTask = canvasImageTaskContentPath(source);
    if (imageTask && (variant === "image-thumbnail" || variant === "image-preview" || variant === "image-320" || variant === "image-1600")) {
        const parsed = new URL(imageTask, "http://canvas.invalid");
        return `${parsed.pathname}/preview${parsed.search}&variant=${variant}`;
    }
    const ownedImageSource = ownedImageResultSource(source);
    if (ownedImageSource && (variant === "image-thumbnail" || variant === "image-preview" || variant === "image-320" || variant === "image-1600")) {
        return `/api/v1/images/content/preview?source=${encodeURIComponent(ownedImageSource)}&variant=${variant}`;
    }
    if (canvasContentPath.test(source) || sharedFileContentPath.test(source)) return `${source}/preview?variant=${variant}`;
    if (accountAssetContentPath.test(source)) {
        return `${source}/preview?variant=${variant}`;
    }
    if (canvasTaskVideoContentPath(source) && (variant === "video-poster" || variant === "video-preview" || variant === "video-poster-320" || variant === "video-poster-1600")) {
        const parsed = new URL(source, "http://canvas.invalid");
        return `${parsed.pathname}/preview?variant=${variant}${parsed.search ? `&${parsed.search.slice(1)}` : ""}`;
    }
}

export async function resolveCanvasPreviewContent(source: CanvasPreviewIdentity, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted();
    const restoredPath = canvasCloudMediaContentPathForStorageKey(source.storageKey);
    if (restoredPath) return restoredPath;
    const fallback = localPreviewSource(source.fallback);
    const imageTask = source.kind === "image" ? canvasImageTaskContentPath(fallback) : undefined;
    if (imageTask) return imageTask;
    if (fallback && (canvasContentPath.test(fallback) || sharedFileContentPath.test(fallback) || accountAssetContentPath.test(fallback)
        || canvasTaskVideoContentPath(fallback))) return fallback;
    // Old source-query addresses cannot prove ownership once their upstream
    // URL leaves the task store. Prefer a surviving local/cloud binding.
    const legacyImage = source.kind === "image" && ownedImageResultSource(fallback) ? fallback : undefined;
    const session = useUserStore.getState();
    const userId = session.sessionStatus === "authenticated" ? session.user?.id : undefined;
    const storageKey = source.storageKey;
    if (!userId || !storageKey) return storageKey ? undefined : legacyImage;
    const localProjectIds = source.scope === userId ? source.projectIds || []
        : source.scope.startsWith(`${userId}:`) ? [source.scope.slice(userId.length + 1)] : [];
    for (const localProjectId of localProjectIds) {
        if (!localProjectId) continue;
        const ledger = await createCanvasCloudSyncLedgerRepository().get(userId, localProjectId);
        signal?.throwIfAborted();
        const current = useUserStore.getState();
        if (current.sessionStatus !== "authenticated" || current.user?.id !== userId) return;
        const binding: CanvasCloudMediaLedgerBinding | undefined = ledger?.mediaBindings[storageKey];
        if (!ledger?.cloudProjectId || ledger.userId !== userId || ledger.localProjectId !== localProjectId
            || !binding?.mediaId || binding.localKey !== storageKey || binding.mediaKind !== source.kind || !binding.sourceIdentityComplete) continue;
        return `/api/v1/canvas-projects/${encodeURIComponent(ledger.cloudProjectId)}/media/${encodeURIComponent(binding.mediaId)}`;
    }
    return storageKey ? undefined : legacyImage;
}
