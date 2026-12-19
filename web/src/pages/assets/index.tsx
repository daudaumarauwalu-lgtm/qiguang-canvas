import { Check, CheckSquare2, Copy, Download, PencilLine, Search, SlidersHorizontal, Trash2, Upload, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Alert, App, Button, Card, Drawer, Dropdown, Empty, Form, Input, Modal, Pagination, Select, Space, Tag, Typography } from "antd";
import { saveAs } from "file-saver";
import { useTranslation } from "react-i18next";

import { useCopyText } from "@/hooks/use-copy-text";
import { AccountAssetCardCover, AccountAssetDetailMedia } from "@/components/assets/account-asset-media";
import { accountAssetContentPath } from "@/services/api/account-assets";
import { formatBytes, readFileAsDataUrl } from "@/lib/image-utils";
import { acquireMediaDisplayUrl, getMediaBlob } from "@/services/file-storage";
import { getImageBlob, uploadImage } from "@/services/image-storage";
import { recordDurableOutput } from "@/services/generation-history-producers";
import { cn } from "@/lib/utils";
import { isAssetWriteConflictError, migrateLegacyAssetsToActiveAccount, readLegacyAssetState, useAssetStore, type Asset, type AssetKind, type ImageAsset } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";
import { assetMediaFileExtension, exportAssets, readAssetPackage } from "./asset-transfer";

type AssetFormValues = {
    kind: AssetKind;
    title: string;
    coverUrl: string;
    tags: string[];
    source?: string;
    note?: string;
    content?: string;
};

type ImageDraft = ImageAsset["data"] | null;

const kindOptions = ["all", "text", "image", "video", "audio"] as const;

export default function AssetsPage() {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const copyText = useCopyText();
    const [form] = Form.useForm<AssetFormValues>();
    const coverInputRef = useRef<HTMLInputElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const assetInputRef = useRef<HTMLInputElement>(null);
    const assetSaveInFlight = useRef(new Set<number>());
    const assetFormRevision = useRef(0);
    const assets = useAssetStore((state) => state.assets);
    const accountId = useUserStore((state) => state.sessionStatus === "authenticated" ? state.user?.id || null : null);
    const addAssetPersisted = useAssetStore((state) => state.addAssetPersisted);
    const updateAssetPersisted = useAssetStore((state) => state.updateAssetPersisted);
    const removeAssetPersisted = useAssetStore((state) => state.removeAssetPersisted);
    const removeAssetsMatchingPersisted = useAssetStore((state) => state.removeAssetsMatchingPersisted);
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState<AssetKind | "all">("all");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
    const [isAssetOpen, setIsAssetOpen] = useState(false);
    const [isSavingAsset, setIsSavingAsset] = useState(false);
    const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
    const [deletingAsset, setDeletingAsset] = useState<Asset | null>(null);
    const [formKind, setFormKind] = useState<AssetKind>("text");
    const [imageDraft, setImageDraft] = useState<ImageDraft>(null);
    const [legacyAssetCount, setLegacyAssetCount] = useState(0);
    const [columns, setColumns] = useState<2 | 3 | 4>(() => readAssetColumns());
    const [selectionMode, setSelectionMode] = useState(false);
    const [selectedAssetIds, setSelectedAssetIds] = useState<Set<string>>(() => new Set());
    const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
    const coverUrl = Form.useWatch("coverUrl", form) || "";
    const title = Form.useWatch("title", form) || "";
    const tags = Form.useWatch("tags", form) || [];
    const content = Form.useWatch("content", form) || "";
    const validAssets = useMemo(() => assets.filter((asset) => asset.kind === "text" || asset.kind === "image" || asset.kind === "video" || asset.kind === "audio"), [assets]);

    const filteredAssets = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return validAssets.filter((asset) => {
            if (kindFilter !== "all" && asset.kind !== kindFilter) return false;
            if (!query) return true;
            return assetSearchText(asset).includes(query);
        });
    }, [validAssets, keyword, kindFilter]);

    const visibleAssets = useMemo(() => {
        const start = (page - 1) * pageSize;
        return filteredAssets.slice(start, start + pageSize);
    }, [filteredAssets, page, pageSize]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filteredAssets.length / pageSize));
        setPage((value) => Math.min(value, maxPage));
    }, [filteredAssets.length, pageSize]);

    useEffect(() => {
        setSelectedAssetIds(new Set());
    }, [keyword, kindFilter, page, pageSize]);

    useEffect(() => {
        let current = true;
        if (!accountId || isLegacyMigrationHidden(accountId)) {
            setLegacyAssetCount(0);
            return () => { current = false; };
        }
        void readLegacyAssetState().then(({ assets: legacyAssets }) => {
            if (current) setLegacyAssetCount(legacyAssets.length);
        }).catch(() => undefined);
        return () => { current = false; };
    }, [accountId]);

    const migrateLegacyAssets = async () => {
        if (!accountId) return;
        try {
            const count = await migrateLegacyAssetsToActiveAccount();
            rememberLegacyMigration(accountId);
            setLegacyAssetCount(0);
            message.success(t("assets.legacyMigrationDone", { count }));
        } catch {
            message.error(t("canvas.localSave.error"));
        }
    };

    const persistAssetDraft = async (draft: Parameters<typeof addAssetPersisted>[0]) => {
        if (!editingAsset) {
            await addAssetPersisted(draft).persisted;
            return;
        }
        if (requiresNewAssetIdentity(editingAsset, draft)) {
            await addAssetPersisted(draft).persisted;
            await removeAssetPersisted(editingAsset.id);
            return;
        }
        await updateAssetPersisted(editingAsset.id, draft, editingAsset);
    };

    const openCreate = () => {
        assetFormRevision.current += 1;
        setIsSavingAsset(false);
        setEditingAsset(null);
        setImageDraft(null);
        setFormKind("text");
        form.setFieldsValue({ kind: "text", title: "", coverUrl: "", tags: [], source: t("assets.manual"), note: "", content: "" });
        setIsAssetOpen(true);
    };

    const openEdit = (asset: Asset) => {
        assetFormRevision.current += 1;
        setIsSavingAsset(false);
        setEditingAsset(asset);
        setFormKind(asset.kind);
        setImageDraft(asset.kind === "image" ? asset.data : null);
        form.setFieldsValue({
            kind: asset.kind,
            title: asset.title,
            coverUrl: asset.coverUrl,
            tags: asset.tags || [],
            source: asset.source,
            note: asset.note,
            content: asset.kind === "text" ? asset.data.content : "",
        });
        setIsAssetOpen(true);
    };

    const closeAssetForm = () => {
        assetFormRevision.current += 1;
        setIsSavingAsset(false);
        setIsAssetOpen(false);
    };

    const closeAssetFormOnEscape = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
        event.stopPropagation();
        closeAssetForm();
    };

    const saveAsset = async () => {
        const formRevision = assetFormRevision.current;
        if (assetSaveInFlight.current.has(formRevision)) return;
        assetSaveInFlight.current.add(formRevision);
        setIsSavingAsset(true);
        try {
            const values = await form.validateFields();
            if (formRevision !== assetFormRevision.current) return;
            const base = {
                title: values.title.trim(),
                coverUrl: values.coverUrl?.trim() || (values.kind === "image" && imageDraft ? imageDraft.dataUrl || "" : ""),
                tags: values.tags || [],
                source: values.source?.trim(),
                note: values.note?.trim(),
                metadata: editingAsset?.metadata || { source: "manual" },
            };

            if (values.kind === "text") {
                const asset = { ...base, kind: "text" as const, data: { content: (values.content || "").trim() } };
                await persistAssetDraft(asset);
                const changedContent = !editingAsset || editingAsset.kind !== "text" || editingAsset.data.content !== asset.data.content;
                if (changedContent) await recordDurableOutput({ status: "success", kind: "text", origin: "upload", source: "assets-save", title: asset.title, text: asset.data.content });
            } else {
                if (!imageDraft) {
                    message.error(t("assets.selectImage"));
                    return;
                }
                const asset = { ...base, kind: "image" as const, data: imageDraft };
                await persistAssetDraft(asset);
                const changedContent = !editingAsset || editingAsset.kind !== "image" || editingAsset.data.storageKey !== imageDraft.storageKey;
                if (changedContent)
                    await recordDurableOutput({
                        status: "success",
                        kind: "image",
                        origin: "upload",
                        source: "assets-save",
                        title: asset.title,
                        storageKey: imageDraft.storageKey,
                        width: imageDraft.width,
                        height: imageDraft.height,
                        bytes: imageDraft.bytes,
                        mimeType: imageDraft.mimeType,
                    });
            }

            if (formRevision !== assetFormRevision.current) return;
            message.success(editingAsset ? t("assets.updated") : t("assets.saved"));
            closeAssetForm();
        } catch (error) {
            if (!isFormValidationError(error)) {
                console.error(error);
                message.error(isAssetWriteConflictError(error) && error instanceof Error ? error.message : t("canvas.localSave.error"));
            }
        } finally {
            assetSaveInFlight.current.delete(formRevision);
            if (formRevision === assetFormRevision.current) setIsSavingAsset(false);
        }
    };

    const readCoverFile = async (file?: File) => {
        if (!file) return;
        const dataUrl = await readFileAsDataUrl(file);
        form.setFieldValue("coverUrl", dataUrl);
    };

    const readImageFile = async (file?: File) => {
        if (!file || !file.type.startsWith("image/")) return;
        const image = await uploadImage(file);
        const draft = { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType };
        setImageDraft(draft);
        if (!form.getFieldValue("coverUrl")) form.setFieldValue("coverUrl", draft.dataUrl);
        if (!form.getFieldValue("title")) form.setFieldValue("title", file.name);
    };

    const copyAssetText = async (asset: Asset) => {
        if (asset.kind !== "text") return;
        copyText(asset.data.content, t("assets.textCopied"));
    };

    const downloadImage = async (asset: Asset) => {
        if (asset.kind === "text") return;
        try {
            const blob = await readAssetMediaBlob(asset, accountId);
            if (!blob) {
                message.error(t("assets.downloadFailed"));
                return;
            }
            const ext = assetMediaFileExtension(asset.data.mimeType || "", asset.kind);
            saveAs(blob, `${asset.title || "asset"}.${ext}`);
        } catch {
            message.error(t("assets.downloadFailed"));
        }
    };

    const exportAllAssets = async () => {
        if (!validAssets.length) {
            message.warning(t("assets.noneToExport"));
            return;
        }
        await exportAssets(validAssets, t("assets.packageName"));
    };

    const importAssetZip = async (file?: File) => {
        if (!file) return;
        try {
            const importedAssets = await readAssetPackage(file);
            for (const asset of importedAssets) {
                const payload = { ...asset } as Record<string, unknown>;
                delete payload.id;
                delete payload.createdAt;
                delete payload.updatedAt;
                await addAssetPersisted(payload as Parameters<typeof addAssetPersisted>[0]).persisted;
                if (asset.kind === "text") {
                    await recordDurableOutput({ status: "success", kind: "text", origin: "upload", source: "assets-import", title: asset.title, text: asset.data.content });
                } else {
                    await recordDurableOutput({
                        status: "success",
                        kind: asset.kind,
                        origin: "upload",
                        source: "assets-import",
                        title: asset.title,
                        storageKey: asset.data.storageKey,
                        width: asset.data.width,
                        height: asset.data.height,
                        bytes: asset.data.bytes,
                        mimeType: asset.data.mimeType,
                        durationMs: asset.kind === "audio" ? asset.data.durationMs : undefined,
                    });
                }
            }
            message.success(t("assets.imported", { count: importedAssets.length }));
        } catch {
            message.error(t("assets.importFailed"));
        } finally {
            if (assetInputRef.current) assetInputRef.current.value = "";
        }
    };

    const confirmDelete = async () => {
        if (!deletingAsset) return;
        try {
            await removeAssetPersisted(deletingAsset.id);
            message.success(t("assets.deleted"));
            setDeletingAsset(null);
        } catch (error) {
            console.error(error);
            message.error(t("canvas.localSave.error"));
        }
    };

    const confirmBatchDelete = async () => {
        const ids = new Set(selectedAssetIds);
        if (!ids.size) return;
        try {
            const removed = await removeAssetsMatchingPersisted((asset) => ids.has(asset.id));
            message.success(`已删除 ${removed} 项资产`);
            setSelectedAssetIds(new Set());
            setSelectionMode(false);
            setBatchDeleteOpen(false);
        } catch (error) {
            console.error(error);
            message.error(t("canvas.localSave.error"));
        }
    };

    const toggleAssetSelection = (assetId: string) => setSelectedAssetIds((current) => {
        const next = new Set(current);
        if (next.has(assetId)) next.delete(assetId);
        else next.add(assetId);
        return next;
    });

    const setAssetColumns = (value: 2 | 3 | 4) => {
        setColumns(value);
        try { localStorage.setItem("asset-library-columns", String(value)); } catch { /* optional display preference */ }
    };

    return (
        <div className="flex h-full flex-col overflow-hidden bg-background text-stone-900 dark:text-stone-100">
            <main className="min-h-0 flex-1 overflow-y-auto bg-[radial-gradient(#e5e7eb_1px,transparent_1px)] px-6 py-8 [background-size:16px_16px] dark:bg-[radial-gradient(rgba(245,245,244,.14)_1px,transparent_1px)]">
                <div className="pb-8">
                    <div className="mx-auto max-w-5xl text-center">
                        <h1 className="text-4xl font-semibold tracking-tight text-stone-950 dark:text-stone-100">{t("assets.title")}</h1>
                        <p className="mt-3 text-sm text-stone-500 dark:text-stone-400">{t("assets.description")}</p>
                    </div>

                    <div className="mx-auto mt-8 w-full max-w-2xl">
                        <Input.Search
                            className="w-full"
                            size="large"
                            allowClear
                            prefix={<Search className="size-4 text-stone-400" />}
                            value={keyword}
                            placeholder={t("assets.search")}
                            onChange={(event) => {
                                setPage(1);
                                setKeyword(event.target.value);
                            }}
                            onSearch={(value) => {
                                setPage(1);
                                setKeyword(value);
                            }}
                        />
                    </div>

                    <div className="mx-auto mt-6 grid max-w-6xl gap-3 text-left">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                            <div className="grid gap-2 sm:grid-cols-[56px_minmax(0,1fr)] sm:items-center">
                                <div className="text-xs font-medium text-stone-500 dark:text-stone-400">{t("assets.type")}</div>
                                <div className="flex flex-wrap gap-2">
                                    {kindOptions.map((option) => (
                                        <Tag.CheckableTag
                                            key={option}
                                            checked={kindFilter === option}
                                            className={cn("prompt-filter-tag", kindFilter === option && "is-active")}
                                            onChange={() => {
                                                setPage(1);
                                                setKindFilter(option);
                                            }}
                                        >
                                            {option === "all" ? t("common.all") : t(`assets.kinds.${option}`)}
                                        </Tag.CheckableTag>
                                    ))}
                                </div>
                            </div>
                            <div className="flex flex-wrap gap-4">
                                <button
                                    type="button"
                                    className="cursor-pointer text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:underline dark:text-stone-300"
                                    onClick={() => void exportAllAssets()}
                                >
                                    {t("assets.export")}
                                </button>
                                <button
                                    type="button"
                                    className="cursor-pointer text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:underline dark:text-stone-300"
                                    onClick={() => assetInputRef.current?.click()}
                                >
                                    {t("assets.import")}
                                </button>
                                <button type="button" className="cursor-pointer text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:underline dark:text-stone-300" onClick={openCreate}>
                                    {t("assets.add")}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>

                <div className="mx-auto flex max-w-7xl flex-col gap-5">
                    {legacyAssetCount > 0 ? (
                        <Alert
                            type="info"
                            showIcon
                            title={t("assets.legacyMigrationTitle")}
                            description={t("assets.legacyMigrationDescription", { count: legacyAssetCount })}
                            action={(
                                <Space>
                                    <Button size="small" type="primary" onClick={() => void migrateLegacyAssets()}>{t("assets.legacyMigrationAction")}</Button>
                                    <Button size="small" onClick={() => { hideLegacyMigrationForSession(accountId); setLegacyAssetCount(0); }}>{t("assets.legacyMigrationLater")}</Button>
                                </Space>
                            )}
                        />
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs text-stone-500 dark:text-stone-400">{selectionMode ? `已选择 ${selectedAssetIds.size} 项` : `共 ${filteredAssets.length} 项资产`}</div>
                        <div className="flex items-center gap-2">
                            {selectionMode ? <>
                                <Button size="small" onClick={() => setSelectedAssetIds(new Set(visibleAssets.map((asset) => asset.id)))}>全选本页</Button>
                                <Button size="small" danger disabled={!selectedAssetIds.size} icon={<Trash2 className="size-3.5" />} onClick={() => setBatchDeleteOpen(true)}>删除所选</Button>
                            </> : null}
                            <Dropdown trigger={["click"]} menu={{ items: ([2, 3, 4] as const).map((value) => ({ key: String(value), label: `${value}排`, icon: columns === value ? <Check className="size-3.5" /> : undefined })), onClick: ({ key }) => setAssetColumns(Number(key) as 2 | 3 | 4) }}>
                                <Button size="small" icon={<SlidersHorizontal className="size-3.5" />}>{columns}排</Button>
                            </Dropdown>
                            <Button size="small" icon={selectionMode ? <X className="size-3.5" /> : <CheckSquare2 className="size-3.5" />} onClick={() => { setSelectionMode((current) => !current); setSelectedAssetIds(new Set()); }}>{selectionMode ? "退出" : "批量"}</Button>
                        </div>
                    </div>
                    <div className={cn("grid gap-5", columns === 2 ? "sm:grid-cols-2" : columns === 3 ? "sm:grid-cols-2 lg:grid-cols-3" : "sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4")}>
                        {visibleAssets.map((asset) => (
                            <AssetCard key={asset.id} asset={asset} selectionMode={selectionMode} selected={selectedAssetIds.has(asset.id)} onOpen={() => selectionMode ? toggleAssetSelection(asset.id) : setPreviewAsset(asset)} onEdit={() => openEdit(asset)} onCopy={copyAssetText} onDownload={downloadImage} onDelete={() => setDeletingAsset(asset)} />
                        ))}
                    </div>

                    {!visibleAssets.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("assets.empty")} className="py-20" /> : null}

                    <div className="flex justify-center">
                        <Pagination
                            current={page}
                            pageSize={pageSize}
                            total={filteredAssets.length}
                            showSizeChanger
                            pageSizeOptions={[10, 20, 50, 100]}
                            onChange={(nextPage, nextPageSize) => {
                                setPage(nextPage);
                                setPageSize(nextPageSize);
                            }}
                        />
                    </div>
                </div>
            </main>

            <Modal
                title={editingAsset ? t("assets.edit") : t("assets.add")}
                open={isAssetOpen}
                width={980}
                keyboard={false}
                wrapProps={{ onKeyDown: closeAssetFormOnEscape }}
                onCancel={closeAssetForm}
                onOk={() => void saveAsset()}
                confirmLoading={isSavingAsset}
                okText={t("common.save")}
                cancelText={t("common.cancel")}
                destroyOnHidden
            >
                <div className="grid gap-6 pt-1 lg:grid-cols-[minmax(0,1fr)_320px]">
                    <Form form={form} layout="vertical" requiredMark={false} initialValues={{ kind: "text", tags: [] }}>
                        <Form.Item name="kind" label={t("assets.type")}>
                            <Select
                                options={[
                                    { label: t("assets.kinds.text"), value: "text" },
                                    { label: t("assets.kinds.image"), value: "image" },
                                ]}
                                onChange={(value) => setFormKind(value)}
                            />
                        </Form.Item>
                        <Form.Item name="title" label={t("assets.fields.title")} rules={[{ required: true, message: t("assets.fields.titleRequired") }]}>
                            <Input size="large" placeholder={t("assets.fields.titlePlaceholder")} />
                        </Form.Item>
                        <Form.Item name="coverUrl" label={t("assets.fields.coverUrl")}>
                            <Space.Compact className="w-full">
                                <Input placeholder={t("assets.fields.coverPlaceholder")} />
                                <Button icon={<Upload className="size-3.5" />} onClick={() => coverInputRef.current?.click()}>
                                    {t("common.upload")}
                                </Button>
                            </Space.Compact>
                        </Form.Item>
                        <Form.Item name="tags" label={t("assets.fields.tags")}>
                            <Select mode="tags" tokenSeparators={[",", "，"]} placeholder={t("assets.fields.tagsPlaceholder")} />
                        </Form.Item>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Form.Item name="source" label={t("assets.fields.source")}>
                                <Input placeholder={t("assets.fields.sourcePlaceholder")} />
                            </Form.Item>
                            <Form.Item name="note" label={t("assets.fields.note")}>
                                <Input placeholder={t("assets.fields.optional")} />
                            </Form.Item>
                        </div>
                        {formKind === "text" ? (
                            <Form.Item name="content" label={t("assets.fields.textContent")} rules={[{ required: true, message: t("assets.fields.textRequired") }]}>
                                <Input.TextArea rows={8} placeholder={t("assets.fields.textPlaceholder")} />
                            </Form.Item>
                        ) : (
                            <Form.Item label={t("assets.fields.imageContent")} required>
                                <div className="rounded-lg border border-dashed border-stone-300 p-4 dark:border-stone-700">
                                    <Button icon={<Upload className="size-4" />} onClick={() => imageInputRef.current?.click()}>
                                        {t("assets.selectImageFile")}
                                    </Button>
                                    {imageDraft ? (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {imageDraft.width && imageDraft.height ? `${imageDraft.width}x${imageDraft.height} · ` : ""}
                                            {formatBytes(imageDraft.bytes)}
                                        </Typography.Text>
                                    ) : (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {t("assets.noImageSelected")}
                                        </Typography.Text>
                                    )}
                                </div>
                            </Form.Item>
                        )}
                    </Form>
                    <div className="rounded-xl border border-stone-200 bg-stone-50 p-4 dark:border-stone-800 dark:bg-stone-950">
                        <Typography.Text strong>{t("assets.preview")}</Typography.Text>
                        <div className="mt-3 overflow-hidden rounded-lg border border-stone-200 bg-background dark:border-stone-800">
                            {coverUrl || imageDraft?.dataUrl ? (
                                <img src={coverUrl || imageDraft?.dataUrl} alt="" className="aspect-[4/3] w-full object-cover" />
                            ) : (
                                <div className="flex aspect-[4/3] items-center justify-center bg-stone-100 p-5 text-center text-sm text-stone-500 dark:bg-stone-900">{content || t("assets.noCover")}</div>
                            )}
                            <div className="p-4">
                                <Typography.Text strong ellipsis className="block">
                                    {title || t("assets.untitled")}
                                </Typography.Text>
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                    {tags.length ? (
                                        tags.map((tag) => (
                                            <Tag key={tag} className="m-0">
                                                {tag}
                                            </Tag>
                                        ))
                                    ) : (
                                        <Tag className="m-0">{t("assets.untagged")}</Tag>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readCoverFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
                <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readImageFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
            </Modal>

            <AssetDrawer asset={previewAsset} accountId={accountId} onClose={() => setPreviewAsset(null)} onCopy={copyAssetText} onDownload={downloadImage} />

            <input ref={assetInputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importAssetZip(event.target.files?.[0])} />

            <Modal title={t("assets.deleteTitle")} open={Boolean(deletingAsset)} onCancel={() => setDeletingAsset(null)} onOk={confirmDelete} okText={t("common.delete")} okButtonProps={{ danger: true }} cancelText={t("common.cancel")}>
                {t("assets.deleteConfirm", { name: deletingAsset?.title })}
            </Modal>
            <Modal title="批量删除资产" open={batchDeleteOpen} onCancel={() => setBatchDeleteOpen(false)} onOk={() => void confirmBatchDelete()} okText="删除所选" okButtonProps={{ danger: true }} cancelText={t("common.cancel")}>
                将删除已选择的 {selectedAssetIds.size} 项资产。此操作不会删除已经生成的画布节点，但引用这些资产的音频设置需要重新选择。
            </Modal>
        </div>
    );
}

function legacyMigrationKey(accountId: string) {
    return `infinite-canvas:asset_legacy_migration:${encodeURIComponent(accountId)}`;
}

function isLegacyMigrationHidden(accountId: string) {
    try { return localStorage.getItem(legacyMigrationKey(accountId)) === "1" || sessionStorage.getItem(legacyMigrationKey(accountId)) === "later"; }
    catch { return false; }
}

function rememberLegacyMigration(accountId: string) {
    try { localStorage.setItem(legacyMigrationKey(accountId), "1"); } catch { /* the copy itself is already durable */ }
}

function hideLegacyMigrationForSession(accountId: string | null) {
    if (!accountId) return;
    try { sessionStorage.setItem(legacyMigrationKey(accountId), "later"); } catch { /* non-blocking hint only */ }
}

function requiresNewAssetIdentity(current: Asset, next: Parameters<ReturnType<typeof useAssetStore.getState>["addAssetPersisted"]>[0]) {
    if (current.kind !== next.kind) return true;
    const nextStorageKey = "storageKey" in next.data ? next.data.storageKey : undefined;
    if (current.kind === "image") return current.data.storageKey !== nextStorageKey;
    if (current.kind === "video") return current.data.storageKey !== nextStorageKey;
    if (current.kind === "audio") return current.data.storageKey !== nextStorageKey;
    return false;
}

function AssetCard({ asset, selectionMode, selected, onOpen, onEdit, onCopy, onDownload, onDelete }: { asset: Asset; selectionMode: boolean; selected: boolean; onOpen: () => void; onEdit: () => void; onCopy: (asset: Asset) => void; onDownload: (asset: Asset) => void; onDelete: () => void }) {
    const { t } = useTranslation();
    const summary = assetSummary(asset);
    return (
        <Card
            hoverable
            className={cn("overflow-hidden", selected && "ring-2 ring-blue-500")}
            styles={{ body: { padding: 0 } }}
            cover={
                <button type="button" className="relative block w-full text-left" onClick={onOpen}>
                    <div className="aspect-[4/3] w-full">
                        <AccountAssetCardCover asset={asset} alt={asset.title} imageClassName="size-full object-cover" />
                    </div>
                    {selectionMode ? <span className={cn("absolute right-3 top-3 flex size-7 items-center justify-center rounded-full border bg-background/90", selected && "border-blue-500 bg-blue-500 text-white")}>{selected ? <Check className="size-4" /> : null}</span> : null}
                </button>
            }
        >
            <button type="button" className="block w-full text-left" onClick={onOpen}>
                <div className="p-4">
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <h2 className="line-clamp-1 text-sm font-semibold text-stone-950 dark:text-stone-100">{asset.title}</h2>
                            <Typography.Text type="secondary" className="mt-1 block text-xs">
                                {asset.source || t("assets.unknownSource")}
                            </Typography.Text>
                        </div>
                        <Tag className="m-0 shrink-0 text-[11px]">{t(`assets.kinds.${asset.kind}`)}</Tag>
                    </div>
                    <Typography.Paragraph type="secondary" ellipsis={{ rows: 3 }} className="!mb-0 !mt-2 !text-xs !leading-5">
                        {summary}
                    </Typography.Paragraph>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                        {(asset.tags || []).slice(0, 3).map((tag) => (
                            <Tag key={tag} className="m-0 text-[11px]">
                                {tag}
                            </Tag>
                        ))}
                        {!asset.tags?.length ? <Tag className="m-0 text-[11px]">{t("assets.noTags")}</Tag> : null}
                    </div>
                </div>
            </button>
            {!selectionMode ? <div className="flex items-center gap-2 px-4 pb-4">
                <Button size="small" onClick={onOpen}>
                    {t("common.view")}
                </Button>
                {asset.kind === "text" || asset.kind === "image" ? (
                    <Button size="small" icon={<PencilLine className="size-3.5" />} onClick={onEdit}>
                        {t("common.edit")}
                    </Button>
                ) : null}
                {asset.kind === "text" ? (
                    <Button size="small" icon={<Copy className="size-3.5" />} onClick={() => void onCopy(asset)}>
                        {t("common.copy")}
                    </Button>
                ) : null}
                {asset.kind === "image" || asset.kind === "video" || asset.kind === "audio" ? (
                    <Button size="small" icon={<Download className="size-3.5" />} onClick={() => onDownload(asset)}>
                        {t("common.download")}
                    </Button>
                ) : null}
                <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={onDelete}>
                    {t("common.delete")}
                </Button>
            </div> : null}
        </Card>
    );
}

function AssetDrawer({ asset, accountId, onClose, onCopy, onDownload }: { asset: Asset | null; accountId: string | null; onClose: () => void; onCopy: (asset: Asset) => void; onDownload: (asset: Asset) => void }) {
    const { t } = useTranslation();
    return (
        <Drawer title={t("assets.details")} open={Boolean(asset)} size="large" onClose={onClose}>
            {asset ? (
                <div className="space-y-5">
                    {asset.kind === "image" || asset.kind === "video" ? (
                        <AccountAssetDetailMedia asset={asset} />
                    ) : (
                        <div className="rounded-lg border border-stone-200 bg-stone-50 p-5 text-sm leading-6 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">
                            {asset.kind === "text" ? asset.data.content : t("assets.noCover")}
                        </div>
                    )}
                    <div>
                        <Typography.Title level={4} className="!mb-2">
                            {asset.title}
                        </Typography.Title>
                        <Space size={[4, 4]} wrap>
                            <Tag>{t(`assets.kinds.${asset.kind}`)}</Tag>
                            {(asset.tags || []).map((tag) => (
                                <Tag key={tag}>{tag}</Tag>
                            ))}
                        </Space>
                    </div>
                    <div className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
                        <Typography.Text type="secondary" className="block text-xs">
                            {t("assets.fields.textContent")}
                        </Typography.Text>
                        {asset.kind === "text" ? (
                            <Typography.Paragraph className="mt-2 whitespace-pre-wrap">{asset.data.content}</Typography.Paragraph>
                        ) : asset.kind === "audio" ? (
                            <AssetDrawerAudioPlayer asset={asset} accountId={accountId} />
                        ) : (
                            <Typography.Text className="mt-2 block">
                                {asset.data.width}x{asset.data.height} · {formatBytes(asset.data.bytes)} · {asset.data.mimeType}
                            </Typography.Text>
                        )}
                    </div>
                    {asset.note ? (
                        <div>
                            <Typography.Text type="secondary">{t("assets.fields.note")}</Typography.Text>
                            <Typography.Paragraph className="mt-1">{asset.note}</Typography.Paragraph>
                        </div>
                    ) : null}
                    <Space>
                        {asset.kind === "text" ? (
                            <Button type="primary" icon={<Copy className="size-4" />} onClick={() => onCopy(asset)}>
                                {t("assets.copyText")}
                            </Button>
                        ) : null}
                        {asset.kind === "image" || asset.kind === "video" || asset.kind === "audio" ? (
                            <Button type="primary" icon={<Download className="size-4" />} onClick={() => onDownload(asset)}>
                                {asset.kind === "audio" ? t("common.download") : asset.kind === "video" ? t("assets.downloadVideo") : t("assets.downloadImage")}
                            </Button>
                        ) : null}
                    </Space>
                </div>
            ) : null}
        </Drawer>
    );
}

function AssetDrawerAudioPlayer({ asset, accountId }: { asset: Extract<Asset, { kind: "audio" }>; accountId: string | null }) {
    const [localUrl, setLocalUrl] = useState(asset.data.url || "");
    useEffect(() => {
        if (accountId) return;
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
    }, [accountId, asset.data.storageKey, asset.data.url]);
    const src = accountId ? accountAssetContentPath(asset.id) : localUrl;
    return <audio src={src || undefined} controls preload="metadata" className="mt-2 w-full" />;
}

async function readAssetMediaBlob(asset: Extract<Asset, { kind: "image" | "video" | "audio" }>, accountId: string | null) {
    const storageKey = asset.data.storageKey;
    if (storageKey) {
        const stored = asset.kind === "image" ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
        if (stored) return stored;
    }
    const url = accountId ? accountAssetContentPath(asset.id) : asset.kind === "image" ? asset.data.dataUrl || asset.coverUrl : asset.data.url;
    if (!url) return null;
    const response = await fetch(url);
    return response.ok ? response.blob() : null;
}

function isFormValidationError(error: unknown) {
    return Boolean(error && typeof error === "object" && "errorFields" in error && Array.isArray((error as { errorFields?: unknown }).errorFields));
}

function assetSummary(asset: Asset) {
    if (asset.kind === "text") return asset.data.content;
    if (asset.kind === "audio") return `${formatBytes(asset.data.bytes)} · ${asset.data.mimeType}${asset.data.durationMs ? ` · ${(asset.data.durationMs / 1000).toFixed(1)} 秒` : ""}`;
    return `${asset.data.width}x${asset.data.height} · ${formatBytes(asset.data.bytes)} · ${asset.data.mimeType}`;
}

function assetSearchText(asset: Asset) {
    return [asset.title, asset.source || "", asset.note || "", (asset.tags || []).join(" "), asset.kind === "text" ? asset.data.content : asset.data.mimeType].join(" ").toLowerCase();
}

function readAssetColumns(): 2 | 3 | 4 {
    try {
        const value = Number(localStorage.getItem("asset-library-columns"));
        return value === 2 || value === 3 || value === 4 ? value : 4;
    } catch {
        return 4;
    }
}
