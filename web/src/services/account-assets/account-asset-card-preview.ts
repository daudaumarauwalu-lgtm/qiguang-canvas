import type { Asset } from "@/stores/use-asset-store";
import { accountAssetContentPath } from "@/services/api/account-assets";

export function accountAssetCardPreviewSource(asset: Asset, scope: string) {
    if (asset.kind !== "image" && asset.kind !== "video") return null;
    const localFallback = asset.kind === "image" ? asset.data.dataUrl || asset.coverUrl : asset.data.url || asset.coverUrl;
    return {
        // Cloud assets have an immutable account identity; local upload keys
        // must not replace it when another tab refreshes the shared record.
        ...(scope === "local" ? { storageKey: asset.data.storageKey } : {}),
        previewKey: `account-asset:${asset.id}`,
        fallback: scope === "local" ? localFallback : accountAssetContentPath(asset.id),
        kind: asset.kind,
        scope,
    } as const;
}
