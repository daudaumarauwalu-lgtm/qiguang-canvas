import { getMediaBlob } from "@/services/file-storage";
import { getImageBlob } from "@/services/image-storage";
import type { Asset } from "@/stores/use-asset-store";

export async function readAccountAssetUploadBlob(asset: Asset, signal?: AbortSignal, requireOriginal = false) {
    if (asset.kind === "text") return null;
    if (asset.data.storageKey) {
        const stored = asset.kind === "image"
            ? await getImageBlob(asset.data.storageKey)
            : await getMediaBlob(asset.data.storageKey);
        if (stored && (!requireOriginal || matchesOriginalSize(asset, stored))) return stored;
    }
    const url = asset.kind === "image"
        ? asset.data.dataUrl || (requireOriginal ? "" : asset.coverUrl)
        : asset.data.url || (requireOriginal ? "" : asset.coverUrl);
    if (!url) return null;
    const response = await fetch(url, { credentials: "include", signal });
    if (!response.ok) return null;
    const blob = await response.blob();
    return !requireOriginal || matchesOriginalSize(asset, blob) ? blob : null;
}

function matchesOriginalSize(asset: Exclude<Asset, { kind: "text" }>, blob: Blob) {
    return !Number.isSafeInteger(asset.data.bytes) || asset.data.bytes <= 0 || asset.data.bytes === blob.size;
}
