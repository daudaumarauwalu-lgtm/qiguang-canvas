import { memo, useEffect, useMemo, useRef, useState } from "react";
import { App, Empty, Input, Tag } from "antd";
import { ChevronRight, FileText, Image as ImageIcon, Music2, Plus, Search, Square, Video } from "lucide-react";
import VirtualList from "@rc-component/virtual-list";
import { useTranslation } from "react-i18next";

import { AccountAssetCardCover } from "@/components/assets/account-asset-media";
import { CanvasLibraryCard } from "@/components/canvas/canvas-library-grid";
import { CanvasMediaPreview } from "@/components/canvas/canvas-media-preview";
import { accountAssetCardPreviewSource } from "@/services/account-assets/account-asset-card-preview";
import { toCanvasInsertPayload } from "@/lib/canvas/canvas-asset-insert";
import { cn } from "@/lib/utils";
import { uploadMediaFile } from "@/services/file-storage";
import { assertCanvasMediaUploadSize } from "@/services/api/canvas-project-media";
import { isDesktopMediaAvailable } from "@/services/desktop-media-storage";
import { isAudioFile, isImageFile, isVideoFile } from "@/lib/canvas/canvas-generation-helpers";
import { acquireImageDisplayUrl, uploadImage } from "@/services/image-storage";
import { recordDurableOutput } from "@/services/generation-history-producers";
import { useAssetStore, type Asset, type AssetKind } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { InsertAssetPayload } from "./asset-picker-modal";
import { useCanvasLayout } from "./canvas-layout-context";
import { useCanvasMediaPreview } from "./use-canvas-media-preview";
// ---------------------------------------------------------------------------
// Assets tab: collapsible type groups, tag filtering, and click-to-insert.
// ---------------------------------------------------------------------------

const ASSET_GROUPS: { kind: AssetKind; icon: typeof Square }[] = [
    { kind: "image", icon: ImageIcon },
    { kind: "video", icon: Video },
    { kind: "audio", icon: Music2 },
    { kind: "text", icon: FileText },
];

type AssetListRow = { key: string; kind: AssetKind; count?: number; items?: Asset[] };

function useAssetOriginalPreview(asset: Extract<Asset, { kind: "image" }> | null, scope: string, closing: boolean, session: number) {
    const storageKey = asset?.data.storageKey;
    const fallback = asset?.data.dataUrl || asset?.coverUrl || "";
    const identity = asset ? `${scope}\n${asset.id}\n${storageKey || ""}\n${fallback}\n${session}` : "";
    const [attempt, setAttempt] = useState(0);
    const [state, setState] = useState({ identity: "", url: "", error: false });
    const closingRef = useRef(closing);
    closingRef.current = closing;
    useEffect(() => {
        if (!asset) return;
        let active = true;
        let release: (() => void) | undefined;
        setState({ identity, url: "", error: false });
        void acquireImageDisplayUrl(storageKey, fallback).then((handle) => {
            if (!active || closingRef.current) { handle.release(); return; }
            release = handle.release;
            const missing = !handle.url || Boolean(storageKey && handle.url === fallback && fallback.startsWith("blob:"));
            setState({ identity, url: missing ? "" : handle.url, error: missing });
        }).catch(() => {
            if (active && !closingRef.current) setState({ identity, url: "", error: true });
        });
        return () => {
            active = false;
            release?.();
        };
    }, [identity, storageKey, fallback, attempt, session]);
    const current = state.identity === identity ? state : { url: "", error: false };
    return { ...current, loading: Boolean(asset && !current.url && !current.error), retry: () => setAttempt((value) => value + 1) };
}

function buildInsertPayload(asset: Asset): InsertAssetPayload {
    if (asset.kind === "text") return { kind: "text", content: asset.data.content, title: asset.title };
    return toCanvasInsertPayload(asset);
}

export const CanvasAssetsTab = memo(function CanvasAssetsTab({ onInsert, theme }: { onInsert: (payload: InsertAssetPayload) => void; theme: CanvasTheme }) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const assets = useAssetStore((state) => state.assets);
    const addAssetPersisted = useAssetStore((state) => state.addAssetPersisted);
    const removeAssetPersisted = useAssetStore((state) => state.removeAssetPersisted);
    const [keyword, setKeyword] = useState("");
    const [tagFilter, setTagFilter] = useState<string>("all");
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
    const [uploading, setUploading] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const listContainer = useRef<HTMLDivElement>(null);
    const focusedCard = useRef<HTMLElement | null>(null);
    // Mount only after measuring the real viewport, so the first row's lazy
    // covers are not initialized inside a temporary 1px clipped window.
    const [listHeight, setListHeight] = useState(0);
    const [selectedImage, setSelectedImage] = useState<Extract<Asset, { kind: "image" }> | null>(null);
    const [previewOpen, setPreviewOpen] = useState(false);
    const [previewSession, setPreviewSession] = useState(0);
    const previewOpenRef = useRef(previewOpen);
    previewOpenRef.current = previewOpen;
    const account = useUserStore((state) => state.user?.id || "local");
    const selectedScope = useRef(account);
    const { touch } = useCanvasLayout();

    useEffect(() => {
        if (selectedScope.current !== account) { setPreviewOpen(false); setSelectedImage(null); }
    }, [account]);

    useEffect(() => {
        const element = listContainer.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => {
            if (entry) setListHeight(Math.max(0, entry.contentRect.height));
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const previewAsset = selectedScope.current === account ? selectedImage : null;
    const original = useAssetOriginalPreview(previewAsset, account, !previewOpen, previewSession);
    const thumbnailSource = previewAsset ? accountAssetCardPreviewSource(previewAsset, account) : null;
    const thumbnail = useCanvasMediaPreview({ storageKey: thumbnailSource?.storageKey, previewKey: thumbnailSource?.previewKey, fallback: thumbnailSource?.fallback, kind: "image", scope: account }, Boolean(previewOpen && thumbnailSource));
    const closePreview = () => {
        setPreviewOpen(false);
    };
    const finishPreviewClose = () => {
        if (previewOpenRef.current) return;
        setSelectedImage(null);
        if (selectedScope.current !== account || !focusedCard.current?.isConnected) return;
        const active = document.activeElement;
        const modalFocus = active instanceof HTMLElement && Boolean(active.closest(".ant-modal, .ant-modal-wrap"));
        if (active !== document.body && !modalFocus) return;
        focusedCard.current.focus({ preventScroll: true });
    };
    const openPreview = (asset: Extract<Asset, { kind: "image" }>, card: HTMLElement) => {
        focusedCard.current = card;
        card.focus({ preventScroll: true });
        selectedScope.current = account;
        setSelectedImage(asset);
        setPreviewSession((value) => value + 1);
        setPreviewOpen(true);
    };

    const allTags = useMemo(() => Array.from(new Set(assets.flatMap((asset) => asset.tags || []))).slice(0, 20), [assets]);

    const filtered = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return assets.filter((asset) => (tagFilter === "all" || (asset.tags || []).includes(tagFilter)) && (!query || [asset.title, ...(asset.tags || [])].join(" ").toLowerCase().includes(query)));
    }, [assets, keyword, tagFilter]);

    const groups = useMemo(() => ASSET_GROUPS.map((group) => ({ ...group, items: filtered.filter((asset) => asset.kind === group.kind) })).filter((group) => group.items.length > 0), [filtered]);
    const rows = useMemo(() => groups.flatMap((group) => {
        const header: AssetListRow = { key: `header:${group.kind}`, kind: group.kind, count: group.items.length };
        if (collapsed[group.kind]) return [header];
        const pairs: AssetListRow[] = [];
        for (let index = 0; index < group.items.length; index += 2) {
            pairs.push({ key: `pair:${group.kind}:${group.items[index].id}`, kind: group.kind, items: group.items.slice(index, index + 2) });
        }
        return [header, ...pairs];
    }), [groups, collapsed]);

    const handleFiles = async (fileList: FileList | null) => {
        const files = Array.from(fileList || []);
        if (!files.length) return;
        setUploading(true);
        const hide = message.loading(t("canvas.sidePanel.addingAssets"), 0);
        let added = 0;
        const rejected: string[] = [];
        try {
            for (const file of files) {
                const currentUserId = useUserStore.getState().user?.id;
                if (!isDesktopMediaAvailable() && currentUserId && currentUserId !== "local") {
                    try { await assertCanvasMediaUploadSize(file); }
                    catch (error) {
                        if (error instanceof Error && "code" in error && error.code === "CANVAS_MEDIA_UPLOAD_TOO_LARGE") {
                            rejected.push(`${file.name}：${error.message}`);
                            continue;
                        }
                        throw error;
                    }
                }
                if (isImageFile(file)) {
                    const image = await uploadImage(file);
                    await addAssetPersisted({
                        kind: "image",
                        title: file.name || t("assets.kinds.image"),
                        coverUrl: image.url || "",
                        tags: [],
                        data: { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType },
                    }).persisted;
                    await recordDurableOutput({
                        status: "success",
                        kind: "image",
                        origin: "upload",
                        source: "assets-upload",
                        title: file.name,
                        storageKey: image.storageKey,
                        width: image.width,
                        height: image.height,
                        bytes: image.bytes,
                        mimeType: image.mimeType,
                    });
                    added += 1;
                } else if (isVideoFile(file)) {
                    const media = await uploadMediaFile(file, "video");
                    await addAssetPersisted({
                        kind: "video",
                        title: file.name || t("assets.kinds.video"),
                        coverUrl: "",
                        tags: [],
                        data: { url: media.url, storageKey: media.storageKey, width: media.width || 0, height: media.height || 0, bytes: media.bytes, mimeType: media.mimeType },
                    }).persisted;
                    await recordDurableOutput({
                        status: "success",
                        kind: "video",
                        origin: "upload",
                        source: "assets-upload",
                        title: file.name,
                        storageKey: media.storageKey,
                        width: media.width,
                        height: media.height,
                        bytes: media.bytes,
                        mimeType: media.mimeType,
                        durationMs: media.durationMs,
                    });
                    added += 1;
                } else if (isAudioFile(file)) {
                    const media = await uploadMediaFile(file, "audio");
                    await addAssetPersisted({
                        kind: "audio",
                        title: file.name || t("assets.kinds.audio"),
                        coverUrl: "",
                        tags: [],
                        data: { url: media.url, storageKey: media.storageKey, bytes: media.bytes, mimeType: media.mimeType, durationMs: media.durationMs },
                    }).persisted;
                    await recordDurableOutput({
                        status: "success",
                        kind: "audio",
                        origin: "upload",
                        source: "assets-upload",
                        title: file.name,
                        storageKey: media.storageKey,
                        bytes: media.bytes,
                        mimeType: media.mimeType,
                        durationMs: media.durationMs,
                    });
                    added += 1;
                }
            }
            if (added) message.success(t("canvas.sidePanel.addedAssets", { count: added }));
            else if (!rejected.length) message.warning(t("canvas.sidePanel.mediaOnly"));
            if (rejected.length) message.error(rejected.join("；"), 8);
        } catch (error) {
            console.error(error);
            message.error(t("canvas.sidePanel.addFailed"));
        } finally {
            hide();
            setUploading(false);
            if (fileInputRef.current) fileInputRef.current.value = "";
        }
    };

    const handleRemove = async (id: string) => {
        try {
            await removeAssetPersisted(id);
            if (selectedImage?.id === id) closePreview();
            message.success(t("canvas.sidePanel.assetRemoved"));
        } catch (error) {
            console.error(error);
            message.error(t("canvas.localSave.error"));
        }
    };

    return (
        <div className="flex h-full flex-col">
            <div className={`flex items-center gap-2 px-3 pt-1 ${touch ? "pb-1.5" : "pb-2"}`}>
                <Input size="small" allowClear prefix={<Search className="size-3.5 text-stone-400" />} placeholder={t("canvas.sidePanel.searchAssets")} value={keyword} onChange={(e) => setKeyword(e.target.value)} />
                <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10"
                    style={{ color: theme.node.text }}
                >
                    <Plus className="size-3.5" />
                    {t("canvas.sidePanel.add")}
                </button>
                <input ref={fileInputRef} type="file" accept="image/*,video/*,audio/*" multiple className="hidden" onChange={(e) => void handleFiles(e.target.files)} />
            </div>
            {allTags.length ? (
                <div className={`flex flex-wrap px-3 ${touch ? "gap-1 pb-1.5" : "gap-1.5 pb-2"}`}>
                    <Tag.CheckableTag checked={tagFilter === "all"} className={cn("prompt-filter-tag", tagFilter === "all" && "is-active")} onChange={() => setTagFilter("all")}>
                        {t("common.all")}
                    </Tag.CheckableTag>
                    {allTags.map((tag) => (
                        <Tag.CheckableTag key={tag} checked={tagFilter === tag} className={cn("prompt-filter-tag", tagFilter === tag && "is-active")} onChange={() => setTagFilter((prev) => (prev === tag ? "all" : tag))}>
                            {tag}
                        </Tag.CheckableTag>
                    ))}
                </div>
            ) : null}
            <div ref={listContainer} tabIndex={-1} data-canvas-asset-list className={`min-h-0 flex-1 overflow-hidden px-2 ${touch ? "pb-2" : "pb-3"}`}>
                {rows.length ? (listHeight > 0 && (
                    <VirtualList data={rows} height={listHeight} itemHeight={touch ? 130 : 150} itemKey={(row) => row.key}>
                        {(row) => {
                            if (row.count !== undefined) {
                                const group = ASSET_GROUPS.find((item) => item.kind === row.kind)!;
                                const isCollapsed = collapsed[row.kind];
                                return <button type="button" data-canvas-asset-group={row.kind} onClick={() => setCollapsed((prev) => ({ ...prev, [row.kind]: !prev[row.kind] }))} className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-xs font-semibold opacity-75 transition hover:opacity-100">
                                    <ChevronRight className={cn("size-3.5 transition-transform", !isCollapsed && "rotate-90")} />
                                    <group.icon className="size-3.5" />
                                    <span>{t(`assets.kinds.${row.kind}`)}</span>
                                    <span className="opacity-50">{row.count}</span>
                                </button>;
                            }
                            return <div className="grid grid-cols-2 gap-2 px-1 pb-2 pt-1">
                                {row.items?.map((asset) => <AssetCard key={asset.id} asset={asset} theme={theme} onInsert={() => onInsert(buildInsertPayload(asset))} onRemove={() => void handleRemove(asset.id)} onPreview={asset.kind === "image" ? (card) => openPreview(asset, card) : undefined} />)}
                            </div>;
                        }}
                    </VirtualList>
                )) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("canvas.sidePanel.noAssets")} className="pt-16" />
                )}
            </div>
            <CanvasMediaPreview key={previewSession} kind="image" url={original.url} previewUrl={thumbnail.url} title={previewAsset?.title} loading={original.loading} error={original.error} onRetry={original.retry} onClose={closePreview} open={Boolean(previewAsset && previewOpen)} afterClose={finishPreviewClose} focusTriggerAfterClose={false} />
        </div>
    );
});

function AssetCard({ asset, theme, onInsert, onRemove, onPreview }: { asset: Asset; theme: CanvasTheme; onInsert: () => void; onRemove: () => void; onPreview?: (card: HTMLElement) => void }) {
    const { t } = useTranslation();
    return (
        <div data-canvas-asset-card={asset.id} tabIndex={onPreview ? -1 : undefined} onDoubleClick={onPreview ? (event) => {
            if ((event.target as HTMLElement).closest("button")) return;
            onPreview(event.currentTarget);
        } : undefined}>
        <CanvasLibraryCard
            theme={theme}
            onInsert={onInsert}
            onRemove={onRemove}
            insertLabel={t("canvas.sidePanel.inserted")}
            removeLabel={t("canvas.sidePanel.removeAsset")}
            removeTitle={t("canvas.sidePanel.removeAssetTitle")}
            removeText={t("canvas.sidePanel.remove")}
            cancelText={t("common.cancel")}
        >
            <AccountAssetCardCover asset={asset} loading="mounted" />
        </CanvasLibraryCard>
        </div>
    );
}
