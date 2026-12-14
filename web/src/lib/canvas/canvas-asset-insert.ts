import type { Asset } from "@/stores/use-asset-store";
import type { GenerationHistoryRecord } from "@/types/generation-history";
import { resolveImageUrl } from "@/services/image-storage";
import { resolveMediaUrl } from "@/services/file-storage";
import { canvasAccountAssetStorageKey, canvasMediaImportSource } from "@/services/canvas-cloud-media-identity";

type CanvasMediaInsertPayload = {
    kind: "image" | "video" | "audio";
    title: string;
    storageKey?: string;
    generationHistoryRecordId?: string;
    fallbackUrl: string;
    naturalWidth?: number;
    naturalHeight?: number;
    bytes: number;
    mimeType: string;
    durationMs?: number;
};

export type CanvasInsertPayload = CanvasMediaInsertPayload | { kind: "text"; title: string; content: string };
export type ResolvedCanvasInsertResource = CanvasMediaInsertPayload & { url: string } | Extract<CanvasInsertPayload, { kind: "text" }>;

export function claimCanvasInsert(pending: { current: boolean }) {
    if (pending.current) return false;
    pending.current = true;
    return true;
}

export function releaseCanvasInsert(pending: { current: boolean }) {
    pending.current = false;
}

export function toCanvasInsertPayload(source: Asset | GenerationHistoryRecord): CanvasInsertPayload {
    if (source.kind === "text") return { kind: "text", title: source.title, content: "data" in source ? source.data.content : source.text || "" };
    if ("data" in source) {
        const fallbackUrl = source.kind === "image" ? source.data.dataUrl || source.coverUrl : source.data.url || source.coverUrl;
        // Canvas identity is derived at the insertion boundary, not written back
        // into the shared asset snapshot that older open tabs also reconcile.
        const importSource = canvasMediaImportSource(source.data.storageKey, fallbackUrl);
        return {
            kind: source.kind,
            title: source.title,
            storageKey: importSource?.kind === "asset" ? canvasAccountAssetStorageKey(source.kind, importSource.assetId) : source.data.storageKey,
            fallbackUrl,
            naturalWidth: source.data.width,
            naturalHeight: source.data.height,
            bytes: source.data.bytes,
            mimeType: source.data.mimeType,
            ...(source.kind === "audio" ? { durationMs: source.data.durationMs } : {}),
        };
    }
    return {
        kind: source.kind,
        title: source.title,
        storageKey: source.storageKey,
        generationHistoryRecordId: source.id,
        fallbackUrl: source.fallbackUrl || "",
        naturalWidth: source.width,
        naturalHeight: source.height,
        bytes: source.bytes || 0,
        mimeType: source.mimeType || (source.kind === "audio" ? "audio/mpeg" : source.kind === "video" ? "video/mp4" : "image/png"),
        durationMs: source.durationMs,
    };
}

export async function resolveCanvasInsertResource(payload: CanvasInsertPayload): Promise<ResolvedCanvasInsertResource> {
    if (payload.kind === "text") return payload;
    const url = payload.kind === "image"
        ? await resolveImageUrl(payload.storageKey, payload.fallbackUrl)
        : await resolveMediaUrl(payload.storageKey, payload.fallbackUrl);
    if (!url) throw new Error("资源文件不可用，无法插入画布");
    return { ...payload, url };
}
