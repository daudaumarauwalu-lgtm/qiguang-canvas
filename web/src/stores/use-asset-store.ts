import localforage from "localforage";
import { nanoid } from "nanoid";
import { create } from "zustand";

import "@/lib/localforage-storage";
import { createAtomicLocalStore } from "@/lib/atomic-local-store";
import { publishLocalDataInvalidation, subscribeLocalDataInvalidation } from "@/lib/local-data-invalidation";
import { mirrorDesktopAssetsFromAppState } from "@/services/desktop-state-mirror";

export type AssetKind = "text" | "image" | "video" | "audio";
export type TextAsset = AssetBase<"text"> & { data: { content: string } };
export type ImageAsset = AssetBase<"image"> & { data: { dataUrl?: string; storageKey?: string; width?: number; height?: number; bytes: number; mimeType: string } };
export type VideoAsset = AssetBase<"video"> & { data: { url?: string; storageKey?: string; width?: number; height?: number; bytes: number; mimeType: string } };
export type AudioAsset = AssetBase<"audio"> & { data: { url?: string; storageKey?: string; width?: number; height?: number; bytes: number; mimeType: string; durationMs?: number } };
export type Asset = TextAsset | ImageAsset | VideoAsset | AudioAsset;
export type AssetDraft = Omit<Asset, "id" | "createdAt" | "updatedAt">;
export type AssetPersistenceConfirmation = { assetId: string; persisted: Promise<void> };

export function isAssetWriteConflictError(error: unknown) {
    return error instanceof Error && error.name === "AssetWriteConflictError";
}

type AssetBase<T extends AssetKind> = {
    id: string;
    kind: T;
    title: string;
    coverUrl: string;
    tags: string[];
    source?: string;
    note?: string;
    createdAt: string;
    updatedAt: string;
    metadata?: Record<string, unknown>;
};

type AssetStore = {
    hydrated: boolean;
    assets: Asset[];
    addAsset: (asset: AssetDraft, assetId?: string) => AssetPersistenceConfirmation;
    addAssetPersisted: (asset: AssetDraft, assetId?: string) => AssetPersistenceConfirmation;
    updateAssetPersisted: (id: string, patch: Partial<Omit<Asset, "id" | "createdAt">>, base?: Asset) => Promise<Asset | null>;
    removeAssetPersisted: (id: string) => Promise<boolean>;
    mergeAssetsPersisted: (base: Asset[], incoming: Asset[]) => Promise<Asset[]>;
    removeAssetsMatchingPersisted: (predicate: (asset: Asset) => boolean) => Promise<number>;
    cleanupImages: () => void;
};

type StoredAssetState = { state: { assets: Asset[] }; version: 0 };

const ASSET_STORE_KEY = "infinite-canvas:asset_store";
let activeAssetStoreKey = ASSET_STORE_KEY;
let activeAssetScopeRevision = 0;
const assetAtomicStore = createAtomicLocalStore({
    name: () => String(localforage.config("name") || "infinite-canvas"),
    storeName: () => String(localforage.config("storeName") || "app_state"),
    initialize: () => localforage.ready(),
});

export const useAssetLocalReadStatus = create<{ status: "pending" | "ready" | "error" }>()(() => ({ status: "pending" }));

let hydrationPromise: Promise<void> = Promise.resolve();
let pendingMutations = 0;
let mutationRevision = 0;
let refreshRevision = 0;
let ignoredLocalInvalidations = 0;
let committedMutationNeedsRefresh = false;

function parseStoredAssetState(value: unknown): StoredAssetState {
    if (value === null || value === undefined) return { state: { assets: [] }, version: 0 };
    const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
    if (!parsed || typeof parsed !== "object" || (parsed as Partial<StoredAssetState>).version !== 0) throw new Error("资产本机数据版本不受支持");
    const state = (parsed as Partial<StoredAssetState>).state;
    if (!state || !Array.isArray(state.assets)) throw new Error("资产本机数据已损坏");
    if (!state.assets.every(isStoredAsset)) throw new Error("资产本机数据已损坏");
    return { state: { assets: state.assets }, version: 0 };
}

function isStoredAsset(value: unknown): value is Asset {
    if (!value || typeof value !== "object") return false;
    const asset = value as Partial<Asset>;
    if (typeof asset.id !== "string" || !asset.id || !["text", "image", "video", "audio"].includes(asset.kind || "")) return false;
    if (typeof asset.title !== "string" || typeof asset.coverUrl !== "string" || !Array.isArray(asset.tags) || !asset.tags.every((tag) => typeof tag === "string")) return false;
    if (typeof asset.createdAt !== "string" || typeof asset.updatedAt !== "string" || !asset.data || typeof asset.data !== "object") return false;
    if (asset.kind === "text") return "content" in asset.data && typeof asset.data.content === "string";
    if (!("bytes" in asset.data) || typeof asset.data.bytes !== "number" || !Number.isFinite(asset.data.bytes) || asset.data.bytes < 0) return false;
    return "mimeType" in asset.data && typeof asset.data.mimeType === "string";
}

function serializeStoredAssets(assets: Asset[]) {
    return JSON.stringify({ state: { assets }, version: 0 } satisfies StoredAssetState);
}

export async function readAssetCanonicalState(options?: { allScopes?: boolean }): Promise<{ assets: Asset[] }> {
    if (options?.allScopes) {
        await localforage.ready();
        const assets: Asset[] = [];
        await localforage.iterate<unknown, void>((value, key) => {
            if (key !== ASSET_STORE_KEY && !key.startsWith(`${ASSET_STORE_KEY}:account:`)) return;
            assets.push(...parseStoredAssetState(value).state.assets);
        });
        return { assets };
    }
    const stored = await assetAtomicStore.getItem<unknown>(activeAssetStoreKey);
    return { assets: parseStoredAssetState(stored).state.assets };
}

export async function readLegacyAssetState(): Promise<{ assets: Asset[] }> {
    const stored = await assetAtomicStore.getItem<unknown>(ASSET_STORE_KEY);
    return { assets: parseStoredAssetState(stored).state.assets };
}

export function accountAssetStoreKey(accountId: string) {
    return `${ASSET_STORE_KEY}:account:${encodeURIComponent(accountId)}`;
}

export async function setAssetAccountScope(accountId: string | null) {
    const nextKey = accountId ? accountAssetStoreKey(accountId) : ASSET_STORE_KEY;
    if (nextKey === activeAssetStoreKey) return;
    activeAssetStoreKey = nextKey;
    activeAssetScopeRevision += 1;
    await rehydrateAssetStore();
}

export async function migrateLegacyAssetsToActiveAccount() {
    if (activeAssetStoreKey === ASSET_STORE_KEY) return 0;
    const legacy = await readLegacyAssetState();
    let imported = 0;
    await mutateAssets((current) => {
        const currentIds = new Set(current.map((asset) => asset.id));
        const additions = legacy.assets.filter((asset) => !currentIds.has(asset.id));
        imported = additions.length;
        return sortAssets([...current, ...additions]);
    });
    return imported;
}

async function refreshAssetMemory() {
    const requestedRefresh = ++refreshRevision;
    const startedAtMutation = mutationRevision;
    const requestedScope = activeAssetScopeRevision;
    if (pendingMutations) return false;
    const { assets } = await readAssetCanonicalState();
    if (requestedRefresh !== refreshRevision || startedAtMutation !== mutationRevision || pendingMutations || requestedScope !== activeAssetScopeRevision) return false;
    setAssetMemory(assets);
    return true;
}

export async function rehydrateAssetStore() {
    useAssetLocalReadStatus.setState({ status: "pending" });
    useAssetStore.setState({ hydrated: false });
    const attempt = (async () => {
        try {
            await refreshAssetMemory();
            useAssetLocalReadStatus.setState({ status: "ready" });
            useAssetStore.setState({ hydrated: true });
        } catch (error) {
            useAssetLocalReadStatus.setState({ status: "error" });
            useAssetStore.setState({ hydrated: false });
            throw error;
        }
    })();
    hydrationPromise = attempt;
    await attempt;
}

async function awaitAssetReadiness() {
    if (useAssetLocalReadStatus.getState().status === "pending") await hydrationPromise;
    if (useAssetLocalReadStatus.getState().status !== "ready") throw new Error("资产本机数据尚未成功读取，已暂停写入");
}

async function mutateAssets(update: (assets: Asset[]) => Asset[]) {
    await awaitAssetReadiness();
    const startedMutation = ++mutationRevision;
    pendingMutations += 1;
    let didCommit = false;
    let committedAssets: Asset[] = [];
    const mutationStoreKey = activeAssetStoreKey;
    const mutationScope = activeAssetScopeRevision;
    try {
        const stored = await assetAtomicStore.updateItem<string>(mutationStoreKey, (current) => {
            const { assets } = parseStoredAssetState(current).state;
            return serializeStoredAssets(update(assets));
        });
        committedAssets = parseStoredAssetState(stored).state.assets;
        void mirrorDesktopAssetsFromAppState();
        ignoredLocalInvalidations += 1;
        publishLocalDataInvalidation({ domain: "assets" });
        didCommit = true;
        committedMutationNeedsRefresh = true;
        return committedAssets;
    } finally {
        pendingMutations -= 1;
        if (!pendingMutations && committedMutationNeedsRefresh) {
            committedMutationNeedsRefresh = false;
            if (didCommit && startedMutation === mutationRevision && mutationScope === activeAssetScopeRevision) setAssetMemory(committedAssets);
            void reconcileAssetMemory();
        }
    }
}

function sortAssets(assets: Asset[]) {
    return [...assets].sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
}

function sameAsset(left: Asset | undefined, right: Asset | undefined) {
    return left === right || (Boolean(left) && Boolean(right) && JSON.stringify(left) === JSON.stringify(right));
}

function assetWithPreservedDisplayUrl(canonical: Asset, displayed: Asset | undefined): Asset {
    if (!displayed || canonical.kind !== displayed.kind) return canonical;
    if (canonical.kind === "image" && displayed.kind === "image" && canonical.data.storageKey && canonical.data.storageKey === displayed.data.storageKey) {
        const next = {
            ...canonical,
            coverUrl: canonical.coverUrl.startsWith("blob:") ? displayed.coverUrl : canonical.coverUrl,
            data: { ...canonical.data, dataUrl: displayed.data.dataUrl || canonical.data.dataUrl },
        };
        return sameAsset(next, displayed) ? displayed : next;
    }
    if (canonical.kind === "video" && displayed.kind === "video" && canonical.data.storageKey && canonical.data.storageKey === displayed.data.storageKey) {
        const next = { ...canonical, data: { ...canonical.data, url: displayed.data.url || canonical.data.url } };
        return sameAsset(next, displayed) ? displayed : next;
    }
    if (canonical.kind === "audio" && displayed.kind === "audio" && canonical.data.storageKey && canonical.data.storageKey === displayed.data.storageKey) {
        const next = { ...canonical, data: { ...canonical.data, url: displayed.data.url || canonical.data.url } } as Asset;
        return sameAsset(next, displayed) ? displayed : next;
    }
    return sameAsset(canonical, displayed) ? displayed : canonical;
}

function setAssetMemory(canonicalAssets: Asset[]) {
    useAssetStore.setState((state) => {
        const displayedById = new Map(state.assets.map((asset) => [asset.id, asset]));
        return { assets: canonicalAssets.map((asset) => assetWithPreservedDisplayUrl(asset, displayedById.get(asset.id))) };
    });
}

function matchesCanonicalBase(current: Asset, base: Asset) {
    return sameAsset(assetWithPreservedDisplayUrl(current, base), base);
}

function assetWriteConflictError() {
    return Object.assign(new Error("资产已在其他页面更新，本页编辑内容仍保留，请重新打开后再修改"), { name: "AssetWriteConflictError" });
}

// Applies a downloaded snapshot only where the local fact still matches the sync base.
function mergeAssetsAgainstCurrent(base: Asset[], incoming: Asset[], current: Asset[]) {
    const baseById = new Map(base.map((asset) => [asset.id, asset]));
    const currentById = new Map(current.map((asset) => [asset.id, asset]));
    const merged = new Map<string, Asset>();

    for (const asset of incoming) {
        const baseAsset = baseById.get(asset.id);
        const currentAsset = currentById.get(asset.id);
        if (baseAsset && !currentAsset) continue;
        if (currentAsset && (!baseAsset || !sameAsset(currentAsset, baseAsset))) merged.set(asset.id, currentAsset);
        else merged.set(asset.id, asset);
    }
    for (const currentAsset of current) {
        if (merged.has(currentAsset.id)) continue;
        const baseAsset = baseById.get(currentAsset.id);
        if (!baseAsset || !sameAsset(currentAsset, baseAsset)) merged.set(currentAsset.id, currentAsset);
    }
    return sortAssets([...merged.values()]);
}

export const useAssetStore = create<AssetStore>()((_set, get) => ({
    hydrated: false,
    assets: [],
    addAsset: (asset, assetId) => get().addAssetPersisted(asset, assetId),
    addAssetPersisted: (asset, requestedAssetId) => {
        const now = new Date().toISOString();
        const assetId = requestedAssetId || nanoid();
        const persisted = mutateAssets((assets) => {
            if (assets.some((existing) => existing.id === assetId)) return assets;
            return [{ ...asset, id: assetId, createdAt: now, updatedAt: now } as Asset, ...assets];
        }).then(() => undefined);
        return { assetId, persisted };
    },
    updateAssetPersisted: async (id, patch, base) => {
        const updatedAt = new Date().toISOString();
        const assets = await mutateAssets((current) => {
            if (base && !current.some((asset) => asset.id === id)) throw assetWriteConflictError();
            return current.map((asset) => {
                if (asset.id !== id) return asset;
                if (base && !matchesCanonicalBase(asset, base)) throw assetWriteConflictError();
                return { ...asset, ...patch, id: asset.id, createdAt: asset.createdAt, updatedAt } as Asset;
            });
        });
        return assets.find((asset) => asset.id === id) || null;
    },
    removeAssetPersisted: async (id) => {
        let removed = false;
        await mutateAssets((assets) => {
            removed = assets.some((asset) => asset.id === id);
            return removed ? assets.filter((asset) => asset.id !== id) : assets;
        });
        if (removed) get().cleanupImages();
        return removed;
    },
    mergeAssetsPersisted: (base, incoming) => mutateAssets((current) => mergeAssetsAgainstCurrent(base, incoming, current)),
    removeAssetsMatchingPersisted: async (predicate) => {
        let removed = 0;
        await mutateAssets((assets) => {
            const retained = assets.filter((asset) => !predicate(asset));
            removed = assets.length - retained.length;
            return retained;
        });
        return removed;
    },
    cleanupImages: () => {
        void import("@/services/generation-history-runtime").then(({ scheduleGenerationRetention }) => scheduleGenerationRetention());
    },
}));

subscribeLocalDataInvalidation((event) => {
    if (event.domain !== "assets") return;
    if (ignoredLocalInvalidations) {
        ignoredLocalInvalidations -= 1;
        return;
    }
    void reconcileAssetMemory();
});

async function reconcileAssetMemory() {
    try {
        if (!(await refreshAssetMemory())) return;
        useAssetLocalReadStatus.setState({ status: "ready" });
        useAssetStore.setState({ hydrated: true });
    } catch {
        useAssetLocalReadStatus.setState({ status: "error" });
        useAssetStore.setState({ hydrated: false });
    }
}

if (typeof window !== "undefined") {
    window.addEventListener("focus", () => void reconcileAssetMemory());
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") void reconcileAssetMemory();
    });
}

queueMicrotask(() => void rehydrateAssetStore().catch(() => undefined));
