import { memo, useEffect, useRef, useState } from "react";
import { FileText, Image as ImageIcon, Music2, Video } from "lucide-react";

import { accountAssetCardPreviewSource } from "@/services/account-assets/account-asset-card-preview";
import { accountAssetContentPath } from "@/services/api/account-assets";
import { canvasMediaPreviewPath } from "@/services/canvas-media-preview-source";
import type { Asset } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";
import { useCanvasMediaPreview } from "@/components/canvas/use-canvas-media-preview";
import { acquireMediaDisplayUrl } from "@/services/file-storage";

type LoadingPolicy = "near-viewport" | "mounted";
const PRELOAD_MARGIN = "480px 0px";

export const AccountAssetCardCover = memo(function AccountAssetCardCover({
    asset,
    loading = "near-viewport",
    alt = "",
    imageClassName = "size-full object-cover transition duration-300 group-hover:scale-[1.04]",
}: {
    asset: Asset;
    loading?: LoadingPolicy;
    alt?: string;
    imageClassName?: string;
}) {
    if (asset.kind === "text") {
        return <div className="size-full overflow-hidden whitespace-pre-wrap break-words p-2.5 text-[11px] leading-snug opacity-80">{asset.data.content}</div>;
    }
    if (asset.kind === "audio") return <AssetPlaceholder kind="audio" />;
    return <LazyAssetMediaCover asset={asset} loading={loading} alt={alt} imageClassName={imageClassName} />;
});

function LazyAssetMediaCover({ asset, loading, alt, imageClassName }: {
    asset: Extract<Asset, { kind: "image" | "video" }>;
    loading: LoadingPolicy;
    alt: string;
    imageClassName: string;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const [shouldLoad, setShouldLoad] = useState(loading === "mounted");
    useEffect(() => {
        if (loading === "mounted") {
            setShouldLoad(true);
            return;
        }
        const element = ref.current;
        if (!element) return;
        if (typeof IntersectionObserver === "undefined") {
            setShouldLoad(true);
            return;
        }
        const observer = new IntersectionObserver(
            ([entry]) => setShouldLoad(entry.isIntersecting),
            { rootMargin: PRELOAD_MARGIN, threshold: 0.01 },
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, [loading]);
    return (
        <div ref={ref} className="size-full" data-asset-preview-load={shouldLoad ? "requested" : "deferred"}>
            {shouldLoad ? <VisibleAssetMediaCover asset={asset} alt={alt} imageClassName={imageClassName} /> : <AssetPlaceholder kind={asset.kind} />}
        </div>
    );
}

function VisibleAssetMediaCover({ asset, alt, imageClassName }: {
    asset: Extract<Asset, { kind: "image" | "video" }>;
    alt: string;
    imageClassName: string;
}) {
    const scope = useUserStore((state) => state.user?.id || "local");
    const source = accountAssetCardPreviewSource(asset, scope)!;
    const preview = useCanvasMediaPreview(source, true);
    return preview.url ? <img src={preview.url} alt={alt} className={imageClassName} /> : <AssetPlaceholder kind={asset.kind} />;
}

export function AccountAssetDetailMedia({ asset }: { asset: Extract<Asset, { kind: "image" | "video" }> }) {
    return asset.kind === "image" ? <AccountAssetImagePreview asset={asset} /> : <AccountAssetVideoPreview asset={asset} />;
}

function AccountAssetImagePreview({ asset }: { asset: Extract<Asset, { kind: "image" }> }) {
    const scope = useUserStore((state) => state.user?.id || "local");
    const source = accountAssetCardPreviewSource(asset, scope)!;
    const preview = useCanvasMediaPreview(source, true, true);
    return preview.url
        ? <img src={preview.url} alt={asset.title} className="max-h-[70vh] w-full rounded-lg object-contain" />
        : <div className="aspect-[4/3] overflow-hidden rounded-lg"><AssetPlaceholder kind="image" /></div>;
}

function AccountAssetVideoPreview({ asset }: { asset: Extract<Asset, { kind: "video" }> }) {
    const scope = useUserStore((state) => state.user?.id || "local");
    const [localUrl, setLocalUrl] = useState(asset.data.url || "");
    const [failedUrl, setFailedUrl] = useState("");

    useEffect(() => {
        if (scope !== "local") return;
        let cancelled = false;
        let release = () => {};
        const fallback = asset.data.url || "";
        if (!asset.data.storageKey) {
            setLocalUrl(fallback);
            return;
        }
        void acquireMediaDisplayUrl(asset.data.storageKey, fallback)
            .then((handle) => {
                if (cancelled) {
                    handle.release();
                    return;
                }
                release = handle.release;
                setLocalUrl(handle.url);
            })
            .catch(() => {
                if (!cancelled) setLocalUrl(fallback);
            });
        return () => {
            cancelled = true;
            release();
        };
    }, [asset.data.storageKey, asset.data.url, scope]);

    const previewUrl = scope === "local" ? localUrl : canvasMediaPreviewPath(accountAssetContentPath(asset.id), "video-preview") || "";
    if (!previewUrl || failedUrl === previewUrl) {
        return <div className="aspect-video overflow-hidden rounded-lg"><AssetPlaceholder kind="video" /></div>;
    }
    return <video key={previewUrl} src={previewUrl} controls playsInline preload="metadata" onError={() => setFailedUrl(previewUrl)} className="aspect-video w-full rounded-lg bg-black object-contain" />;
}

function AssetPlaceholder({ kind }: { kind: Asset["kind"] }) {
    const Icon = kind === "video" ? Video : kind === "audio" ? Music2 : kind === "text" ? FileText : ImageIcon;
    return (
        <div className="flex size-full items-center justify-center bg-stone-100 text-stone-500 dark:bg-stone-900 dark:text-stone-400">
            <Icon className="size-6 opacity-60" />
        </div>
    );
}
